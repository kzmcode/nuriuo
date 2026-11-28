import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import type { ArtworkRecord } from '../../contracts/model';
import { beginBusy } from '../app/busy';
import { CameraBusyError } from '../camera/coordinator';
import { type CaptureCamera, type ProducedArtwork, grabFrame, imageFromFile, openCaptureCamera, produceArtwork } from '../capture/browser';
import { QUAD_PROBLEM_TEXT, type Quad, checkQuad } from '../capture/homography';
import type { RGBAImage } from '../capture/image-ops';
import { StorageQuotaError } from '../storage/db';
import { type RegistrableTemplate, definitionJson, definitionSha256 } from '../templates/templates';
import type { AppCtx } from './App';
import { ImageView, Screen, usePortrait } from './common';

type Step =
  | { s: 'camera' }
  | { s: 'quad'; photo: RGBAImage; quad: Quad }
  | { s: 'processing' }
  | { s: 'review'; photo: RGBAImage; quad: Quad; produced: ProducedArtwork }
  | { s: 'done'; artwork: ArtworkRecord; produced: ProducedArtwork };

const LABELS = ['ひだりうえ', 'みぎうえ', 'みぎした', 'ひだりした'];

export function CaptureFlow({ ctx, template }: { ctx: AppCtx; template: RegistrableTemplate }) {
  const [step, setStep] = useState<Step>({ s: 'camera' });
  /** 作品IDは撮影・確認の開始時に一度だけ発行し、再試行でも変えない。 */
  const artworkId = useRef(crypto.randomUUID());
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const leave = () => {
    if ((step.s === 'review' || step.s === 'quad') && !confirm('まだ登録していません。この写真をすてて、もどりますか？')) return;
    ctx.go({ name: 'home' });
  };

  const toQuad = (photo: RGBAImage) => {
    const m = 0.08;
    const w = photo.width, h = photo.height;
    setStep({
      s: 'quad',
      photo,
      quad: [
        { x: w * m, y: h * m },
        { x: w * (1 - m), y: h * m },
        { x: w * (1 - m), y: h * (1 - m) },
        { x: w * m, y: h * (1 - m) },
      ],
    });
  };

  const process = async (photo: RGBAImage, quad: Quad) => {
    const problem = checkQuad(quad);
    if (problem) return setMessage(QUAD_PROBLEM_TEXT[problem]);
    setMessage(null);
    setStep({ s: 'processing' });
    await new Promise((r) => setTimeout(r, 30)); // 処理中表示を先に描く
    try {
      const produced = await produceArtwork(photo, quad, template);
      setStep({ s: 'review', photo, quad, produced });
    } catch (e) {
      setMessage(`画像の処理に失敗しました。とりなおしてね（${(e as Error).message}）`);
      setStep({ s: 'quad', photo, quad });
    }
  };

  const save = async (st: Extract<Step, { s: 'review' }>) => {
    if (saving) return; // 二重押し防止
    setSaving(true);
    setSaveError(null);
    const end = beginBusy('registering');
    try {
      const r = await ctx.svc.repo.saveArtwork({
        artworkId: artworkId.current,
        templateId: template.templateId,
        templateVersion: template.templateVersion,
        texture: st.produced.texture,
        thumbnail: st.produced.thumbnail,
        template: { definitionJson: definitionJson(template), definitionSha256: await definitionSha256(template) },
      });
      // トランザクション完了後だけここへ来る。
      setStep({ s: 'done', artwork: r.artwork, produced: st.produced });
    } catch (e) {
      setSaveError(
        e instanceof StorageQuotaError
          ? '保存容量が足りないため、まだ登録できていません。スタッフ画面でバックアップと空き容量を確認してください。'
          : `まだほぞんできていないよ。もう一度おしてね（${(e as Error).message}）`,
      );
    } finally {
      end();
      setSaving(false);
    }
  };

  return (
    <Screen title={step.s === 'done' ? 'とうろくできたよ' : `${template.displayName}をとる`} onBack={step.s === 'done' ? undefined : leave} tone={template.readiness === 'dev-synthetic' ? 'dev' : undefined}
      className={step.s === 'camera' || step.s === 'quad' ? 'capture' : undefined}
    >
      {template.readiness === 'dev-synthetic' && <p className="dev-note">開発用の合成台紙です。児童館で配る台紙ではありません。</p>}
      {step.s === 'camera' && <CameraStep onPhoto={toQuad} guide={template.guideDescription} />}
      {step.s === 'quad' && (
        <QuadEditor
          photo={step.photo}
          quad={step.quad}
          onChange={(q) => setStep({ ...step, quad: q })}
          onRetake={() => setStep({ s: 'camera' })}
          onOk={() => process(step.photo, step.quad)}
          guide={template.guideDescription}
          message={message}
        />
      )}
      {step.s === 'processing' && <p className="center">さかなを きりぬいているよ…</p>}
      {step.s === 'review' && (
        <div className="review">
          <p>このさかなで いい？ しろいところも そのまま およぐよ。</p>
          <div className="fish-preview">
            <ImageView image={step.produced.preview} />
          </div>
          <details>
            <summary>スタッフ用：補正結果と透過の確認</summary>
            <div className="checker">
              <ImageView image={step.produced.preview} />
            </div>
            <ImageView image={step.produced.corrected} />
            <p className="muted">
              テクスチャ {step.produced.texture.width}×{step.produced.texture.height} PNG {Math.round(step.produced.texture.byteLength / 1024)}KB ／ サムネイル{' '}
              {step.produced.thumbnail.width}×{step.produced.thumbnail.height}
            </p>
          </details>
          {saveError && <p className="error">{saveError}</p>}
          <div className="row">
            <button onClick={() => setStep({ s: 'quad', photo: step.photo, quad: step.quad })} disabled={saving}>
              かどを なおす
            </button>
            <button onClick={() => setStep({ s: 'camera' })} disabled={saving}>
              とりなおす
            </button>
            <button className="primary" onClick={() => save(step)} disabled={saving}>
              {saving ? 'ほぞんちゅう…' : saveError ? 'もう一度 海にはなす' : '海にはなす'}
            </button>
          </div>
        </div>
      )}
      {step.s === 'done' && (
        <div className="done">
          <div className="fish-preview">
            <ImageView image={step.produced.preview} />
          </div>
          <p className="number">さかな {step.artwork.displayNumber} ばん</p>
          <div className="row">
            <button
              className="primary"
              onClick={() => {
                ctx.setSession({ selected: [step.artwork.artworkId] });
                ctx.go({ name: 'explore-prep' });
              }}
            >
              このさかなをさがす
            </button>
            <button onClick={() => ctx.go({ name: 'templates' })}>つぎのさかな</button>
          </div>
        </div>
      )}
    </Screen>
  );
}

function CameraStep({ onPhoto, guide }: { onPhoto: (p: RGBAImage) => void; guide: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const cam = useRef<CaptureCamera | null>(null);
  const [state, setState] = useState<'idle' | 'starting' | 'live' | 'error'>('idle');
  const [err, setErr] = useState<string | null>(null);
  const portrait = usePortrait();

  useEffect(() => {
    return () => {
      void cam.current?.stop();
    };
  }, []);

  const start = async () => {
    setState('starting');
    setErr(null);
    const end = beginBusy('capture');
    try {
      cam.current = await openCaptureCamera(video.current!);
      setState('live');
    } catch (e) {
      end();
      setState('error');
      setErr(
        e instanceof CameraBusyError
          ? 'ほかの画面がカメラを使っています。探索を終わってから撮影してください。'
          : (e as Error).name === 'NotAllowedError'
            ? 'カメラがつかえないよ。スタッフをよぼう（設定アプリでカメラの許可を確認）'
            : `カメラを開けませんでした（${(e as Error).message}）`,
      );
      return;
    }
    const c = cam.current;
    const origStop = c.stop.bind(c);
    c.stop = async () => {
      await origStop();
      end();
    };
  };

  const shoot = async () => {
    try {
      const img = grabFrame(video.current!);
      await cam.current?.stop(); // 静止画を取ったらすぐにカメラを解放
      cam.current = null;
      onPhoto(img);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const fromFile = async (f: File | undefined) => {
    if (!f) return;
    await cam.current?.stop();
    cam.current = null;
    try {
      onPhoto(await imageFromFile(f));
    } catch {
      setErr('写真を読み込めませんでした');
    }
  };

  return (
    <div className="camera-step">
      <p>
        スマホを よこにして、紙ぜんぶが わくに入るように撮ってね。<span className="muted">（合わせる場所: {guide}）</span>
      </p>
      <div className="video-wrap">
        <video ref={video} playsInline muted />
        {state === 'live' && <div className="paper-guide" aria-hidden />}
        {state !== 'live' && <div className="video-placeholder">{state === 'starting' ? 'カメラをじゅんびちゅう…' : 'カメラはまだ使っていません'}</div>}
        {portrait && <div className="rotate-hint">📱→ スマホを よこに してね</div>}
      </div>
      {err && <p className="error">{err}</p>}
      <div className="row">
        {state !== 'live' ? (
          <button className="primary" onClick={start} disabled={state === 'starting'}>
            カメラをつかう
          </button>
        ) : (
          <button className="primary big-shoot" onClick={shoot}>
            📷 しゃしんをとる
          </button>
        )}
        <label className="file-btn">
          写真をえらぶ
          <input type="file" accept="image/*" onChange={(e) => fromFile(e.target.files?.[0])} hidden />
        </label>
      </div>
    </div>
  );
}

function QuadEditor({
  photo,
  quad,
  onChange,
  onRetake,
  onOk,
  guide,
  message,
}: {
  photo: RGBAImage;
  quad: Quad;
  onChange: (q: Quad) => void;
  onRetake: () => void;
  onOk: () => void;
  guide: string;
  message: string | null;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const drag = useRef<number | null>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    // 写真を表示枠（横向きでは画面の左側いっぱい）に収める。枠の大きさは画面の向きで変わる。
    const el = wrap.current;
    if (!el) return;
    const fit = () => setScale(Math.min(el.clientWidth / photo.width, Math.max(160, el.clientHeight) / photo.height));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [photo]);

  const stage = useRef<HTMLDivElement>(null);
  /** 選択中の角（番号をタップで選び、写真をタップしてそこへ移す操作にも使う）。 */
  const [selected, setSelected] = useState<number | null>(null);

  // 表示上の点 → 実画素座標（表示サイズと実画像サイズは別）。基準は常に写真の表示領域。
  const place = (index: number, clientX: number, clientY: number) => {
    const r = stage.current?.getBoundingClientRect();
    if (!r) return;
    const x = Math.min(photo.width, Math.max(0, (clientX - r.left) / scale));
    const y = Math.min(photo.height, Math.max(0, (clientY - r.top) / scale));
    const q = [...quad] as [Quad[0], Quad[1], Quad[2], Quad[3]];
    q[index] = { x, y };
    onChange(q);
  };
  const endDrag = (e: RPointerEvent) => {
    drag.current = null;
    const el = e.currentTarget as HTMLElement;
    if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
  };
  const problem = checkQuad(quad);
  const pts = quad.map((p) => `${p.x * scale},${p.y * scale}`).join(' ');
  return (
    <div className="quad-step">
      <p>
        紙の4つのかどに ①〜④ をあわせてね。<span className="muted">（{guide}）</span>
      </p>
      <div ref={wrap} className="quad-wrap">
        <div
          ref={stage}
          className="quad-stage"
          style={{ width: photo.width * scale, height: photo.height * scale }}
          // 番号を選んでから写真をタップすると、その角をタップした位置へ移す
          onClick={(e) => {
            if (selected !== null) place(selected, e.clientX, e.clientY);
          }}
        >
          <ImageView image={photo} maxWidth={photo.width * scale} />
          <svg className="quad-overlay" width={photo.width * scale} height={photo.height * scale}>
            <polygon points={pts} className={problem ? 'bad' : 'good'} />
          </svg>
          {quad.map((p, i) => (
            <div
              key={i}
              className={`handle${selected === i ? ' selected' : ''}`}
              style={{ left: p.x * scale, top: p.y * scale }}
              // 指・マウスはハンドル自身が捕まえる（親で捕まえると境界イベントでドラッグが切れることがある）
              onPointerDown={(e) => {
                e.preventDefault();
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = i;
                setSelected(i);
              }}
              onPointerMove={(e) => {
                if (drag.current === i) place(i, e.clientX, e.clientY);
              }}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onClick={(e) => e.stopPropagation()}
              title={LABELS[i]}
            >
              {i + 1}
            </div>
          ))}
        </div>
      </div>
      <p className="muted">番号をひっぱるか、番号をタップしてから写真のかどをタップしてね。</p>
      {(message || problem) && <p className="error">{message ?? QUAD_PROBLEM_TEXT[problem!]}</p>}
      <div className="row">
        <button onClick={onRetake}>とりなおす</button>
        <button className="primary" onClick={onOk} disabled={!!problem}>
          これでOK
        </button>
      </div>
    </div>
  );
}

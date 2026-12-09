/**
 * U07/U08 AR探索とAR技術検証（docs/03 G1〜G5）。
 * - 静止テスト物体（ヒットテスト位置へ置く）で、平行移動に対する空間固定を評価する（魚の泳ぎと混ぜない）。
 * - 基準点A/Bのタップ → 二点＋重力の位置合わせ → 確認点C の誤差を記録する。
 * - リセット・停止・画面離脱で worldEpoch を更新し、旧位置合わせを使わない。
 * - この画面が動いたことは、館内でのAR成立（G1〜G4 合格）を意味しない。結果は診断画面で記録する。
 */
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import type { CameraLease } from '../../contracts/ar-adapter';
import type { FloorLandmark } from '../../contracts/facility';
import { checkPointError, computeTwoPointAlignment, type AlignmentReport } from '../alignment/alignment';
import { ArSessionModel, type SessionSnapshot } from '../ar/session-model';
import { FrameStats } from '../ar/frame-stats';
import { Xr8Adapter, toCanvasNormalized } from '../ar/xr8-adapter';
import type { XR8HitResult } from '../ar/xr8-loader';
import { Aquarium, type AquariumStats } from '../aquarium/aquarium';
import { ANCHORED_AREA_ID, PROVISIONAL_ANCHORED_SETTINGS, anchorAlignment, anchoredSpawnZone, anchoredZone, distanceOpacity, type AnchoredSettings } from '../aquarium/anchored';
import { requestMotionPermissions } from '../ar/permissions';

/** 実機検証専用。修正前の動き（アプリ側で許可を求めない）を再現する。通常の起動では false。 */
const SKIP_MOTION_PERMISSION_FOR_CHECK = new URLSearchParams(location.search).get('check') === 'skip-motion-permission';
import { beginBusy } from '../app/busy';
import { resolveFacility, type ResolvedFacility } from '../app/facility';
import { CameraBusyError, cameraCoordinator } from '../camera/coordinator';
import { buildInfo, downloadJson, probeCapabilities } from '../diagnostics/diagnostics';
import { disposeObject, makeTestMarker } from '../rendering/fish-renderer';
import { type Vec3, vec3 } from '../math/vec';
import type { AppCtx } from './App';

type TapMode = 'none' | 'test-object' | 'A' | 'B' | 'C' | 'floor';
/** anchored: 端末基準の簡易モード（開始位置に固定）。facility: 実測の施設設定＋基準点A/B。 */
type AreaMode = 'anchored' | 'facility';
interface Tap {
  readonly epoch: string;
  readonly world: Vec3;
  readonly type: string;
  readonly candidates: number;
}
interface LogEvent {
  readonly t: number;
  readonly at: string;
  readonly type: string;
  readonly data?: unknown;
}

const SCALE_MODE = 'absolute' as const; // 第一候補（docs/02 §5.3）。responsive へ黙って切り替えない。

export function ArScreen({ ctx }: { ctx: AppCtx }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const session = useRef(new ArSessionModel(SCALE_MODE));
  const adapter = useRef(new Xr8Adapter());
  const lease = useRef<CameraLease<'ar'> | null>(null);
  const endBusy = useRef<(() => void) | null>(null);
  const stats = useRef(new FrameStats());
  const scene = useRef<{ scene: THREE.Scene; buildingRoot: THREE.Group; world: THREE.Group } | null>(null);
  const aquarium = useRef<Aquarium | null>(null);
  const log = useRef<LogEvent[]>([]);
  const t0 = useRef(performance.now());
  const swimOn = useRef(true);
  const lastTracking = useRef<string | null>(null);
  const camera = useRef<THREE.Camera | null>(null);
  const fishPointer = useRef<HTMLDivElement>(null);
  const areaModeRef = useRef<AreaMode>('anchored');
  const anchoredSettings = useRef<AnchoredSettings>(PROVISIONAL_ANCHORED_SETTINGS);
  const anchorRevision = useRef(0);
  const anchorCenter = useRef<Vec3 | null>(null);
  const anchoring = useRef(false);

  const [snap, setSnap] = useState<SessionSnapshot>(session.current.snapshot);
  const [fac, setFac] = useState<ResolvedFacility | null>(null);
  const [mode, setMode] = useState<TapMode>('none');
  const [taps, setTaps] = useState<Partial<Record<'A' | 'B' | 'C', Tap>>>({});
  const [testObjects, setTestObjects] = useState<Tap[]>([]);
  const [report, setReport] = useState<AlignmentReport | null>(null);
  const [checkResult, setCheckResult] = useState<ReturnType<typeof checkPointError> | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [childMode, setChildMode] = useState(false);
  const [swim, setSwim] = useState(true);
  const [, force] = useState(0);
  const [aqStats, setAqStats] = useState<AquariumStats | null>(null);
  const [areaMode, setAreaModeState] = useState<AreaMode>('anchored');
  const [settings, setSettingsState] = useState<AnchoredSettings>(PROVISIONAL_ANCHORED_SETTINGS);
  const setAreaMode = (m: AreaMode) => {
    areaModeRef.current = m;
    setAreaModeState(m);
  };
  const setSettings = (p: Partial<AnchoredSettings>) => {
    anchoredSettings.current = { ...anchoredSettings.current, ...p };
    setSettingsState(anchoredSettings.current);
  };

  const addLog = (type: string, data?: unknown) => {
    log.current.push({ t: Math.round(performance.now() - t0.current), at: new Date().toISOString(), type, data });
    if (log.current.length > 5000) log.current.shift();
  };

  useEffect(() => {
    resolveFacility(ctx.svc.repo, ctx.session.demoFacility).then((f) => {
      setFac(f);
      setAreaMode(f.placeable ? 'facility' : 'anchored');
    });
    const unsub = session.current.subscribe((s) => setSnap(s));
    const tick = setInterval(() => {
      force((n) => n + 1);
      if (aquarium.current) setAqStats(aquarium.current.stats());
    }, 500);
    const onVis = () => {
      if (document.visibilityState === 'hidden' && adapter.current.isRunning) {
        addLog('visibility-hidden');
        void stop('resume-unverified');
        setMessage('画面を離れたため停止しました。もう一度はじめて、位置を合わせ直してください。');
      }
    };
    document.addEventListener('visibilitychange', onVis);
    // 検証用の観測: 8th Wall エンジンが自前の英語の許可画面（配布物 xr.js の .prompt-box-8w）を出したら記録する。
    const enginePrompt = new MutationObserver(() => {
      if (document.querySelector('.prompt-box-8w')) addLog('engine-motion-prompt-shown');
    });
    enginePrompt.observe(document.body, { childList: true });
    return () => {
      enginePrompt.disconnect();
      unsub();
      clearInterval(tick);
      document.removeEventListener('visibilitychange', onVis);
      void stop('stop');
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 世代が変わったら、その世代のタップ・静止物体を破棄する。
  useEffect(() => {
    setTaps((t) => Object.fromEntries(Object.entries(t).filter(([, v]) => v.epoch === snap.worldEpoch)));
    setTestObjects((o) => o.filter((x) => x.epoch === snap.worldEpoch));
    if (scene.current) {
      for (const c of [...scene.current.world.children]) {
        if (c.userData.epoch !== snap.worldEpoch) {
          scene.current.world.remove(c);
          disposeObject(c);
        }
      }
    }
    setReport((r) => (r?.alignment && r.alignment.worldEpoch !== snap.worldEpoch ? null : r));
    setCheckResult(null);
  }, [snap.worldEpoch]);

  const landmarks = (): { A: FloorLandmark; B: FloorLandmark; C: FloorLandmark | null } | null => {
    const c = fac?.config;
    if (areaModeRef.current !== 'facility' || !fac?.placeable || !c || c.status === 'unconfigured') return null;
    const find = (id: string) => c.landmarks.find((l) => l.id === id)!;
    const [a, b] = c.alignment.primaryLandmarkIds;
    const cid = c.alignment.checkLandmarkIds[0];
    return { A: find(a), B: find(b), C: cid ? find(cid) : null };
  };

  const resizeCanvas = () => {
    const c = canvasRef.current;
    if (!c) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    c.width = Math.round(c.clientWidth * dpr);
    c.height = Math.round(c.clientHeight * dpr);
  };

  const start = async () => {
    // タップ直後（await の前）に動きセンサーの許可を求める。iOS はユーザー操作の直後でないと許可画面を出さない。
    // 検証用: URL に ?check=skip-motion-permission があれば修正前の動き（エンジン任せ）を再現する。
    const motion = SKIP_MOTION_PERMISSION_FOR_CHECK ? Promise.resolve('skipped-for-check' as const) : requestMotionPermissions();
    setMessage(null);
    const canvas = canvasRef.current!;
    const motionResult = await motion;
    addLog('motion-permission', { result: motionResult });
    if (motionResult === 'denied' || motionResult === 'error') {
      // iOS 27.2.1 の設定アプリに該当のスイッチはない。拒否の記録はタブごとで、新しいタブでは未決定に戻ることを実機で確認した。
      // ホーム画面から起動した場合（PWA）にアプリの再起動で戻るかは未確認。
      setMessage('うごきセンサーがつかえないよ。スタッフをよぼう（このタブを閉じて新しいタブでページを開き直し、「AR をはじめる」のあとの確認で「許可」を選んでください。ホーム画面から起動している場合は、アプリを完全に終了してから開き直してください）');
      return;
    }
    try {
      lease.current = await cameraCoordinator.acquire('ar');
    } catch (e) {
      setMessage(e instanceof CameraBusyError ? '撮影がカメラを使っています。撮影画面を閉じてください。' : (e as Error).message);
      return;
    }
    endBusy.current = beginBusy('exploring');
    addLog('start-requested', { capabilities: probeCapabilities(), build: buildInfo(), scaleMode: SCALE_MODE });
    try {
      setMessage('AR エンジンを読み込んでいます…');
      await adapter.current.load();
      const compat = adapter.current.compatibility();
      addLog('compatibility', compat);
      if (!compat.compatible) {
        await releaseAll();
        session.current.failed('8th Wall の端末判定で非対応');
        setMessage(`この端末・ブラウザーは 8th Wall の判定で非対応です: ${JSON.stringify(compat.reasons)}`);
        return;
      }
      resizeCanvas();
      const epoch = session.current.beginStart();
      addLog('epoch', { epoch, reason: 'start' });
      stats.current.reset();
      adapter.current.start(canvas, SCALE_MODE, {
        onSceneReady: (s, cam) => void onSceneReady(s, cam),
        onFrame,
        onTrackingStatus: (status, reason) => {
          addLog('reality.trackingstatus', { status, reason });
          applyTracking(status, reason);
        },
        onCameraStatus: (status) => {
          addLog('camera-status', { status });
          if (status === 'hasVideo') session.current.engineRunning();
          if (status === 'failed') {
            setMessage('カメラがつかえないよ。スタッフをよぼう（カメラの許可を確認）');
            void stop('stop');
          }
        },
        onException: (m) => {
          addLog('exception', { message: m });
          setMessage(`AR が停止しました（診断ログに記録）`);
          session.current.failed(m);
          void stop('stop');
        },
      });
      setMessage(null);
    } catch (e) {
      addLog('start-failed', { message: (e as Error).message });
      session.current.failed((e as Error).message);
      setMessage(`AR を開始できませんでした: ${(e as Error).message}`);
      await releaseAll();
    }
  };

  const onSceneReady = async (s: THREE.Scene, cam: THREE.Camera) => {
    camera.current = cam;
    const buildingRoot = new THREE.Group();
    buildingRoot.name = 'buildingRoot';
    buildingRoot.matrixAutoUpdate = false;
    buildingRoot.visible = false;
    const world = new THREE.Group();
    world.name = 'world-test-objects';
    s.add(buildingRoot, world);
    scene.current = { scene: s, buildingRoot, world };
    const lm = landmarks();
    if (lm && fac?.config && fac.config.status !== 'unconfigured') {
      // 館内座標の目印（A赤・B青・C緑）と床の区画線。位置合わせの確認用。
      for (const [l, color] of [
        [lm.A, 0xe53935],
        [lm.B, 0x1e88e5],
        [lm.C, 0x43a047],
      ] as const) {
        if (!l) continue;
        const m = makeTestMarker(color, 0.12);
        m.position.set(l.position.x, l.position.y, l.position.z);
        buildingRoot.add(m);
      }
      buildingRoot.add(new THREE.AxesHelper(0.5));
      for (const z of fac.config.zones) {
        const pts = [...z.polygonXZ, z.polygonXZ[0]!].map((p) => new THREE.Vector3(p.x, z.floorY + 0.01, p.z));
        buildingRoot.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0xffffff })));
      }
      try {
        aquarium.current = await Aquarium.create({ repo: ctx.svc.repo, area: fac.config, selected: ctx.session.selected, root: buildingRoot });
        addLog('aquarium', aquarium.current.stats());
      } catch (e) {
        addLog('aquarium-failed', { message: (e as Error).message });
      }
    }
  };

  const applyTracking = (status: string, reason: string | null) => {
    const key = `${status}/${reason}`;
    if (key === lastTracking.current) return;
    lastTracking.current = key;
    session.current.observeTracking(status === 'NORMAL' ? 'normal' : status === 'LIMITED' ? 'limited' : 'unknown', reason);
  };

  const onFrame = (now: number, reality: { trackingStatus: string | null; trackingReason: string | null }) => {
    const dt = stats.current.tick(now);
    if (reality.trackingStatus) applyTracking(reality.trackingStatus, reality.trackingReason);
    const sc = scene.current;
    if (!sc) return;
    const snapNow = session.current.snapshot;
    const anchored = areaModeRef.current === 'anchored';
    // 端末基準モード: 追跡が NORMAL になった最初の時点の端末位置へ、遊泳範囲を固定する（以後は追従しない）。
    if (anchored && !snapNow.alignment && snapNow.phase === 'aligning' && snapNow.tracking === 'normal' && camera.current && !anchoring.current) {
      void anchorAt(null, null);
    }
    const f = fac?.config;
    const area = anchored ? { id: ANCHORED_AREA_ID, revision: anchorRevision.current } : f ? { id: f.facilityId, revision: f.revision } : null;
    const canRender = !!area && session.current.canRenderFish(area);
    sc.buildingRoot.visible = canRender;
    const aq = aquarium.current;
    if (aq) {
      if (swimOn.current && dt !== null) aq.step(dt / 1000); // 視界・表示に関係なく論理上は泳ぐ
      if (canRender && camera.current) {
        // 端末から遠い魚・近すぎる魚は見せない（位置は変えない）。カメラ位置を館内（アンカー）座標へ直して比べる。
        const camLocal = sc.buildingRoot.worldToLocal(camera.current.getWorldPosition(new THREE.Vector3()));
        const cs = anchoredSettings.current;
        aq.render((now - t0.current) / 1000, swimOn.current, (p) => distanceOpacity(p, camLocal, cs));
        pointToFish(aq.nearestShown(camLocal), sc.buildingRoot, camera.current);
      } else pointToFish(null, null, null);
    }
  };

  /**
   * いちばん近い魚が画面の外にいるとき、画面のふちに その方向を指す矢印を出す（探しやすくするため）。
   * 毎フレーム呼ぶので React の再描画を使わず、要素のスタイルを直接書きかえる。
   */
  const pointToFish = (fishLocal: THREE.Vector3 | null, root: THREE.Object3D | null, cam: THREE.Camera | null) => {
    const el = fishPointer.current;
    if (!el) return;
    if (!fishLocal || !root || !cam) {
      el.style.display = 'none';
      return;
    }
    const world = root.localToWorld(fishLocal);
    const inCam = world.clone().applyMatrix4(cam.matrixWorldInverse); // カメラ座標（前方が -Z）
    const ndc = world.clone().project(cam);
    const onScreen = inCam.z < 0 && Math.abs(ndc.x) < 0.85 && Math.abs(ndc.y) < 0.85;
    if (onScreen) {
      el.style.display = 'none';
      return;
    }
    // 画面上の向き（右が +x、上が +y）。真後ろで横成分がほぼない場合は下（ふり返る）を指す。
    let dx = inCam.x;
    let dy = inCam.y;
    if (Math.hypot(dx, dy) < 1e-3) dy = -1;
    const a = Math.atan2(dy, dx);
    const rx = 40, ry = 38; // 画面中心からの位置 [%]
    el.style.display = 'block';
    el.style.left = `${50 + Math.cos(a) * rx}%`;
    el.style.top = `${50 - Math.sin(a) * ry}%`;
    el.style.setProperty('--angle', `${-a}rad`);
  };

  /**
   * 遊泳範囲を固定する。center: エンジン座標の中心（null なら今の端末位置）。floorY: 床タップで得た高さ。
   * スタッフの「置き直す」でだけ呼び直す。端末の移動に合わせて自動で動かさない。
   */
  const anchorAt = async (center: Vec3 | null, floorY: number | null) => {
    const sc = scene.current;
    const cam = camera.current;
    const epoch = session.current.snapshot.worldEpoch;
    if (!sc || !cam || !epoch) return;
    anchoring.current = true;
    try {
      const p = cam.getWorldPosition(new THREE.Vector3());
      const c = center ?? vec3(p.x, p.y, p.z);
      anchorRevision.current += 1;
      const al = anchorAlignment({
        worldEpoch: epoch,
        devicePositionWorld: c,
        floorWorldY: floorY,
        settings: anchoredSettings.current,
        revision: anchorRevision.current,
        monotonicMs: performance.now(),
      });
      if (!session.current.acceptAlignment(al)) return;
      anchorCenter.current = c;
      sc.buildingRoot.matrix.fromArray([...al.worldFromBuilding]);
      sc.buildingRoot.matrixWorldNeedsUpdate = true;
      sc.buildingRoot.updateMatrixWorld(true);
      aquarium.current?.dispose();
      aquarium.current = await Aquarium.create({
        repo: ctx.svc.repo,
        area: { zones: [anchoredZone(anchoredSettings.current)], portals: [] },
        selected: ctx.session.selected,
        root: sc.buildingRoot,
        // 開始直後に見える距離へ置く（少数の魚が全部遠くにいて何も見えない状態を避ける）。
        spawnIn: { zoneId: ANCHORED_AREA_ID, area: anchoredSpawnZone(anchoredSettings.current) },
      });
      addLog('anchored', { epoch, center: c, floorY: al.worldFromBuilding[13], floorFromTap: floorY !== null, settings: anchoredSettings.current, aquarium: aquarium.current.stats() });
    } catch (e) {
      addLog('anchor-failed', { message: (e as Error).message });
      setMessage(`魚を置けませんでした: ${(e as Error).message}`);
    } finally {
      anchoring.current = false;
    }
  };

  const releaseAll = async () => {
    if (lease.current) {
      await cameraCoordinator.release(lease.current);
      lease.current = null;
    }
    endBusy.current?.();
    endBusy.current = null;
  };

  const stop = async (reason: 'stop' | 'resume-unverified' | 'camera-switch') => {
    if (lease.current) cameraCoordinator.markStopping(lease.current);
    await adapter.current.stop();
    aquarium.current?.dispose();
    aquarium.current = null;
    anchorCenter.current = null;
    camera.current = null;
    if (fishPointer.current) fishPointer.current.style.display = 'none';
    if (scene.current) {
      scene.current.scene.remove(scene.current.buildingRoot, scene.current.world);
      disposeObject(scene.current.buildingRoot);
      disposeObject(scene.current.world);
      scene.current = null;
    }
    session.current.stopped(reason);
    addLog('stopped', { reason, frameStats: stats.current.summary() });
    await releaseAll();
  };

  const onTap = (e: React.PointerEvent<HTMLDivElement>) => {
    if (mode === 'none' || !adapter.current.isRunning) return;
    const p = toCanvasNormalized(canvasRef.current!, e.clientX, e.clientY);
    if (!p) return;
    const epoch = session.current.snapshot.worldEpoch!;
    let hits: XR8HitResult[] = [];
    try {
      hits = adapter.current.hitTest(p.x, p.y);
    } catch (err) {
      addLog('hittest-error', { message: (err as Error).message });
    }
    addLog('hittest', { mode, point: p, epoch, results: hits.map((h) => ({ type: h.type, position: h.position, distance: h.distance })) });
    const h = hits[0];
    if (!h) {
      setMessage('その場所の点がとれませんでした。ゆっくり動かしてから、もう一度タップしてください。');
      return;
    }
    setMessage(null);
    const tap: Tap = { epoch, world: vec3(h.position.x, h.position.y, h.position.z), type: h.type, candidates: hits.length };
    if (mode === 'floor') {
      setMode('none');
      const c = anchorCenter.current;
      void anchorAt(c, tap.world.y);
      return;
    }
    if (mode === 'test-object') {
      const m = makeTestMarker(0xffb300, 0.15);
      m.position.set(tap.world.x, tap.world.y, tap.world.z);
      m.userData.epoch = epoch;
      scene.current?.world.add(m);
      setTestObjects((o) => [...o, tap]);
      return;
    }
    const next = { ...taps, [mode]: tap };
    setTaps(next);
    if (mode === 'A') setMode('B');
    else if (mode === 'B') {
      setMode('none');
      computeAlignment(next.A, tap);
    } else if (mode === 'C') {
      setMode('none');
      const al = session.current.snapshot.alignment;
      const lm = landmarks();
      if (al && lm?.C) {
        const r = checkPointError(al, vec3(lm.C.position.x, lm.C.position.y, lm.C.position.z), tap.world);
        setCheckResult(r);
        addLog('check-point', { landmark: lm.C.id, ...r });
      }
    }
  };

  const computeAlignment = (a: Tap | undefined, b: Tap) => {
    const lm = landmarks();
    const f = fac?.config;
    if (!a || !lm || !f || f.status === 'unconfigured') return;
    const snapNow = session.current.snapshot;
    const r = computeTwoPointAlignment({
      facilityId: f.facilityId,
      facilityRevision: f.revision,
      worldEpoch: snapNow.worldEpoch!,
      scaleMode: SCALE_MODE,
      b0: vec3(lm.A.position.x, lm.A.position.y, lm.A.position.z),
      b1: vec3(lm.B.position.x, lm.B.position.y, lm.B.position.z),
      w0: a.world,
      w1: b.world,
      w0Epoch: a.epoch,
      w1Epoch: b.epoch,
      primaryLandmarkIds: [lm.A.id, lm.B.id],
      baselineDistanceMeters: f.alignment.baselineDistanceMeters,
      monotonicMs: performance.now(),
    });
    setReport(r);
    addLog('alignment-computed', { ok: r.ok, rejections: r.rejections, baseline: r.buildingBaselineMeters, observed: r.observedDistanceWorldUnits, relErr: r.relativeScaleError, dy: r.worldHeightDifference, tapTypes: [a.type, b.type] });
  };

  const acceptAlignment = () => {
    const al = report?.alignment;
    if (!al || !scene.current) return;
    if (!session.current.acceptAlignment(al)) {
      setMessage('座標系が変わったため、この位置合わせは使えません。A・Bをやり直してください。');
      return;
    }
    scene.current.buildingRoot.matrix.fromArray([...al.worldFromBuilding]);
    scene.current.buildingRoot.matrixWorldNeedsUpdate = true;
    addLog('alignment-accepted', { epoch: al.worldEpoch, yaw: al.yawRadians });
  };

  const recenter = () => {
    adapter.current.recenter();
    const epoch = session.current.resetTracking('staff-reset');
    lastTracking.current = null;
    anchorCenter.current = null;
    aquarium.current?.dispose();
    aquarium.current = null;
    addLog('epoch', { epoch, reason: 'staff-reset (XR8.XrController.recenter)' });
    if (scene.current) scene.current.buildingRoot.visible = false;
  };

  const exportLog = async () => {
    const device = await ctx.svc.repo.getMeta('deviceRecord');
    downloadJson(`nuriuo-ar-log-${new Date().toISOString().replace(/[:.]/g, '-')}.json`, {
      note: 'ぬりうお AR 技術検証ログ。作品画像・カメラ映像は含まない。合否は診断画面で記録する。',
      build: buildInfo(),
      deviceRecord: device ?? null,
      facility: fac ? { source: fac.source, id: fac.config?.facilityId, revision: fac.config?.revision, status: fac.config?.status } : null,
      areaMode,
      anchoredSettings: areaMode === 'anchored' ? settings : null,
      session: { ...session.current.snapshot },
      frameStats: stats.current.summary(),
      aquarium: aquarium.current?.stats() ?? null,
      cameraLog: cameraCoordinator.log,
      testObjects,
      taps,
      checkResult,
      events: log.current,
    });
  };

  const running = adapter.current.isRunning;
  const lm = landmarks();
  const fs = stats.current.summary();
  const isDemo = areaMode === 'facility' && fac?.source === 'explicit-demo';

  const finish = async (next: 'home' | 'gallery') => {
    await stop('stop');
    if (next === 'gallery') ctx.setSession({ selected: [] });
    ctx.go({ name: next });
  };

  return (
    <div className="ar-screen">
      <canvas ref={canvasRef} className="ar-canvas" />
      <div className="ar-tap-layer" onPointerUp={onTap} />
      <div ref={fishPointer} className="fish-pointer" style={{ display: 'none' }} aria-hidden>
        <span className="fish-pointer-arrow">➤</span>
        <span className="fish-pointer-label">🐟</span>
      </div>
      {isDemo && <div className="ar-banner demo">架空デモ施設：現地の位置合わせではありません</div>}
      {running && snap.phase === 'recovering' && <div className="ar-banner">まわりをゆっくりうつしてね</div>}
      {running && snap.phase === 'aligning' && childMode && <div className="ar-banner">スタッフといっしょに、はじめのばしょにもどろう</div>}
      {message && <div className="ar-message">{message}</div>}
      {SKIP_MOTION_PERMISSION_FOR_CHECK && <div className="ar-message">検証モード：アプリ側のモーション許可を省いています（?check=skip-motion-permission）</div>}
      {running && aqStats && aqStats.logicalFish === 0 && (
        <div className="ar-message">
          {aqStats.storedArtworks === 0
            ? 'まだ さかな がいないよ。「さかなをつくる」で とうろくしてね'
            : `泳がせられる魚がいません（台紙定義がない作品 ${aqStats.missingTemplate} 件）`}
        </div>
      )}
      {running && childMode && aqStats && aqStats.logicalFish > 0 && aqStats.shown === 0 && <div className="ar-banner">まわりを さがしてみよう</div>}
      {running && !snap.alignment && snap.phase === 'aligning' && areaMode === 'anchored' && (
        <div className="ar-banner">まわりをゆっくりうつしてね</div>
      )}

      {childMode ? (
        <div className="ar-child">
          <button onClick={() => finish('gallery')}>つぎのひと</button>
          <button onClick={() => finish('home')}>おわる</button>
          <button className="ghost" onClick={() => setChildMode(false)}>
            スタッフ
          </button>
        </div>
      ) : (
        <div className="ar-panel">
          <div className="ar-panel-head">
            <strong>AR 技術検証（スタッフ）</strong>
            <span className="muted">実機での合否はこの画面だけでは決まりません</span>
          </div>
          <div className="ar-grid">
            <span>状態</span>
            <span>
              {snap.phase} / 追跡 {snap.tracking}
              {snap.trackingReason ? `(${snap.trackingReason})` : ''}
            </span>
            <span>世代</span>
            <span>
              {snap.worldEpoch ?? '—'}（{snap.epochChangeReason ?? '—'}、無効化した位置合わせ {snap.invalidatedAlignments}）
            </span>
            <span>尺度</span>
            <span>{SCALE_MODE}</span>
            <span>フレーム</span>
            <span>
              {fs.fps ? `${fs.fps.toFixed(1)}fps p50 ${fs.p50Ms!.toFixed(0)} / p95 ${fs.p95Ms!.toFixed(0)} / 最大 ${fs.maxMs!.toFixed(0)}ms・停止${fs.stalls}` : '—'}
            </span>
            <span>魚</span>
            <span>
              {aqStats
                ? `保存${aqStats.storedArtworks}・論理${aqStats.logicalFish}・描画${aqStats.meshes}・テクスチャ${aqStats.textures}${aqStats.missingTemplate ? `・台紙不足${aqStats.missingTemplate}` : ''}`
                : fac?.placeable
                  ? '—'
                  : '施設未設定のため魚は置きません'}
            </span>
            <span>範囲</span>
            <span>
              {areaMode === 'anchored'
                ? `端末基準（開始位置に固定）半径${settings.radiusMeters}m・表示${settings.visibleDistanceMeters}mまで・表示中${aqStats?.shown ?? 0}`
                : fac
                  ? fac.source === 'explicit-demo'
                    ? '施設設定: 架空デモ'
                    : `施設設定: ${fac.config?.status ?? 'エラー'}`
                  : '…'}
            </span>
          </div>
          {!running && (
            <div className="row wrap">
              <label className="inline">
                <input type="radio" checked={areaMode === 'anchored'} onChange={() => setAreaMode('anchored')} />
                端末基準の簡易モード
              </label>
              <label className="inline">
                <input type="radio" checked={areaMode === 'facility'} disabled={!fac?.placeable} onChange={() => setAreaMode('facility')} />
                施設設定＋基準点A/B{!fac?.placeable ? '（未設定）' : ''}
              </label>
            </div>
          )}
          {areaMode === 'anchored' && (
            <div className="row wrap">
              <label className="inline">
                遊泳範囲の半径 {settings.radiusMeters}m
                <input type="range" min={3} max={25} step={1} value={settings.radiusMeters} onChange={(e) => setSettings({ radiusMeters: Number(e.target.value) })} />
              </label>
              <label className="inline">
                表示する距離 {settings.visibleDistanceMeters}m
                <input
                  type="range"
                  min={2}
                  max={15}
                  step={0.5}
                  value={settings.visibleDistanceMeters}
                  onChange={(e) => setSettings({ visibleDistanceMeters: Number(e.target.value), fadeMeters: Math.min(1.5, Number(e.target.value) / 3) })}
                />
              </label>
              <button disabled={!running} onClick={() => void anchorAt(null, null)}>
                ここを中心に置き直す
              </button>
              <button disabled={!running || !snap.alignment} className={mode === 'floor' ? 'active' : ''} onClick={() => setMode(mode === 'floor' ? 'none' : 'floor')}>
                床をタップして高さを合わせる
              </button>
              <span className="muted">半径の変更は「置き直す」で反映。範囲は端末の移動に追従しません。</span>
            </div>
          )}
          <div className="row wrap">
            {!running ? (
              <>
                <button className="primary" onClick={start}>
                  AR をはじめる
                </button>
                <span className="muted">このあと、カメラと うごきセンサー の許可を求めます</span>
              </>
            ) : (
              <button onClick={() => stop('stop')}>停止（カメラ解放）</button>
            )}
            <button disabled={!running} className={mode === 'test-object' ? 'active' : ''} onClick={() => setMode(mode === 'test-object' ? 'none' : 'test-object')}>
              静止テスト物体を置く（{testObjects.length}）
            </button>
            <button disabled={!running} onClick={recenter}>
              位置を合わせ直す（recenter）
            </button>
            <label className="inline">
              <input
                type="checkbox"
                checked={swim}
                onChange={(e) => {
                  swimOn.current = e.target.checked;
                  setSwim(e.target.checked);
                }}
              />
              魚を泳がせる
            </label>
          </div>
          {areaMode === 'anchored' ? null : lm ? (
            <div className="row wrap">
              <button disabled={!running} className={mode === 'A' ? 'active' : ''} onClick={() => setMode('A')}>
                A: {lm.A.label}
                {taps.A ? ' ✓' : ''}
              </button>
              <button disabled={!running || !taps.A} className={mode === 'B' ? 'active' : ''} onClick={() => setMode('B')}>
                B: {lm.B.label}
                {taps.B ? ' ✓' : ''}
              </button>
              {lm.C && (
                <button disabled={!snap.alignment} className={mode === 'C' ? 'active' : ''} onClick={() => setMode('C')}>
                  C確認: {lm.C.label}
                </button>
              )}
            </div>
          ) : (
            <p className="muted">施設設定（実測）がないため、館内位置合わせはできません。静止テスト物体で追跡だけを確認できます。</p>
          )}
          {mode !== 'none' && <p className="hint">画面の {mode === 'test-object' ? '置きたい床' : mode === 'floor' ? '足もとの床' : `${mode} の目印`} をタップ</p>}
          {report && (
            <div className={`align-report ${report.ok ? 'ok' : 'ng'}`}>
              実測 {report.buildingBaselineMeters.toFixed(3)} m ／ 推定 {report.observedDistanceWorldUnits.toFixed(3)}
              {report.relativeScaleError !== null && `（差 ${(report.relativeScaleError * 100).toFixed(1)}%）`}・高さ差 {report.worldHeightDifference.toFixed(3)}
              {report.ok ? (
                snap.alignment?.worldEpoch === report.alignment?.worldEpoch && snap.alignment ? (
                  <span> ／ 採用済み</span>
                ) : (
                  <button className="primary" onClick={acceptAlignment}>
                    この位置合わせを使う
                  </button>
                )
              ) : (
                <span className="error"> ／ 確定しません: {report.rejections.join(', ')}</span>
              )}
            </div>
          )}
          {checkResult && (
            <div className="align-report">
              C点の誤差 {checkResult.errorMeters.toFixed(3)} m（水平 {checkResult.horizontalErrorMeters.toFixed(3)} / 高さ {checkResult.verticalErrorMeters.toFixed(3)}）
            </div>
          )}
          <div className="row wrap">
            <button onClick={exportLog}>検証ログを書き出す</button>
            <button disabled={!snap.alignment} onClick={() => setChildMode(true)}>
              子どもにわたす
            </button>
            <button onClick={() => finish('home')}>終了</button>
          </div>
        </div>
      )}
    </div>
  );
}

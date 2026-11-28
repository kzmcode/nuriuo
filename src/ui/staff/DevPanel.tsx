import { useRef, useState } from 'react';
import { isTestDb } from '../../app/services';
import { generateSyntheticArtworks, measureListing } from '../../diagnostics/loadtest';
import { storageStatus } from '../../diagnostics/diagnostics';
import { devTemplateSvg } from '../../templates/templates';
import type { AppCtx } from '../App';
import { fmtBytes } from '../common';

/** 開発・検証用の切替。初期状態はすべて無効。 */
export function DevPanel({ ctx }: { ctx: AppCtx }) {
  const [msg, setMsg] = useState<string | null>(null);
  const [lt, setLt] = useState<string[]>([]);
  const [count, setCount] = useState(240);
  const abort = useRef<AbortController | null>(null);
  const testDb = isTestDb();

  const setDev = async (on: boolean) => {
    await ctx.svc.repo.setMeta('devTemplatesEnabled', on);
    ctx.setSession({ devTemplates: on });
    setMsg(on ? '開発用台紙を表示します' : '開発用台紙を隠しました（登録済みの作品は残ります）');
  };
  const openPrint = () => {
    const w = window.open('', '_blank');
    if (!w) return setMsg('ポップアップが開けませんでした');
    w.document.write(`<!doctype html><meta charset="utf-8"><title>DEV-OVAL 開発用台紙</title><style>@page{size:A4 landscape;margin:0}body{margin:0}</style>${devTemplateSvg()}`);
    w.document.close();
  };
  const addLine = (s: string) => setLt((l) => [...l, `${new Date().toLocaleTimeString('ja-JP')} ${s}`]);

  const runGenerate = async () => {
    abort.current = new AbortController();
    const before = await storageStatus();
    addLine(`生成開始 ${count} 件（使用量 ${fmtBytes(before.usageBytes)}）`);
    try {
      await generateSyntheticArtworks(
        ctx.svc.repo,
        count,
        (p) => {
          if (p.done % 20 === 0 || p.done === p.total) setMsg(`${p.done}/${p.total} 件 ${(p.elapsedMs / 1000).toFixed(1)}秒`);
        },
        abort.current.signal,
      );
      const after = await storageStatus();
      addLine(`生成完了（使用量 ${fmtBytes(after.usageBytes)}、上限推定 ${fmtBytes(after.quotaBytes)}）`);
    } catch (e) {
      addLine(`生成失敗: ${(e as Error).name} ${(e as Error).message}（成功と扱いません）`);
    }
  };
  const runMeasure = async () => {
    const m = await measureListing(ctx.svc.repo);
    addLine(`一覧1ページ目 ${m.firstPageItems} 件 ${m.firstPageMs.toFixed(0)}ms・件数取得 ${m.count} 件 ${m.countMs.toFixed(0)}ms`);
  };

  return (
    <div className="panel">
      <section>
        <h2>開発用台紙（DEV-OVAL）</h2>
        <p>
          撮影 → 四点補正 → 輪郭切り抜き → 保存 → 表示 の経路を確かめるための合成台紙です。F01〜F04 の代わりではなく、児童館で配る台紙ではありません。
          これで登録した作品は「DEV-OVAL v0.0-dev」として残ります（作品整理で非表示・削除できます）。
        </p>
        <label className="inline">
          <input type="checkbox" checked={ctx.session.devTemplates} onChange={(e) => setDev(e.target.checked)} />
          台紙選択に開発用台紙を表示する
        </label>
        <div className="row">
          <button onClick={openPrint}>開発用台紙を印刷用に開く（A4横）</button>
        </div>
        {msg && <p className="note">{msg}</p>}
      </section>
      <section>
        <h2>負荷・容量試験（DATA-03 / G6）</h2>
        {!testDb ? (
          <>
            <p>本番の作品と混ぜないよう、別名の検証用データベースで行います。</p>
            <a href="?testdb=1">
              <button>検証用データベースで開き直す</button>
            </a>
          </>
        ) : (
          <>
            <p className="error">いまは検証用データベース（nuriuo-loadtest）を開いています。本番の作品は表示されません。</p>
            <div className="row">
              <label className="inline">
                件数
                <select value={count} onChange={(e) => setCount(Number(e.target.value))}>
                  {[20, 240, 720, 1200].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              <button className="primary" onClick={runGenerate}>
                合成作品を追加
              </button>
              <button onClick={() => abort.current?.abort()}>中止</button>
              <button onClick={runMeasure}>一覧の読込時間を測る</button>
            </div>
            <p className="muted">バックアップ・復元の所要時間はスタッフ画面の各タブで、探索の負荷は AR 画面のフレーム統計で測ります。</p>
            <a href="./">
              <button>本番データベースに戻る</button>
            </a>
          </>
        )}
        {lt.length > 0 && (
          <pre className="log">{lt.join('\n')}</pre>
        )}
      </section>
    </div>
  );
}

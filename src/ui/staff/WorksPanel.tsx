import { useCallback, useEffect, useState } from 'react';
import type { StoredArtworkRecord } from '../../../contracts/model';
import type { AppCtx } from '../App';
import { Thumb, fmtDate } from '../common';

const PAGE = 60;

/** F-11 / UI-06 作品整理。非表示を優先し、削除は対象と影響を確認する別操作。 */
export function WorksPanel({ ctx }: { ctx: AppCtx }) {
  const repo = ctx.svc.repo;
  const [items, setItems] = useState<StoredArtworkRecord[]>([]);
  const [done, setDone] = useState(false);
  const [confirming, setConfirming] = useState<StoredArtworkRecord | null>(null);
  const [typed, setTyped] = useState('');
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    const page = await repo.listArtworks({ limit: PAGE });
    setItems(page);
    setDone(page.length < PAGE);
  }, [repo]);
  useEffect(() => void load(), [load]);

  const more = async () => {
    const page = await repo.listArtworks({ limit: PAGE, afterDisplayNumber: items.at(-1)?.artwork.displayNumber ?? 0 });
    setItems([...items, ...page]);
    setDone(page.length < PAGE);
  };

  const toggle = async (r: StoredArtworkRecord) => {
    try {
      const a = await repo.setVisibility(r.artwork.artworkId, r.artwork.visibility === 'visible' ? 'hidden' : 'visible');
      setItems(items.map((x) => (x.artwork.artworkId === a.artworkId ? { ...x, artwork: a } : x)));
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const del = async () => {
    if (!confirming) return;
    try {
      await repo.deleteArtwork(confirming.artwork.artworkId, Number(typed));
      setMsg(`作品 ${confirming.artwork.displayNumber} を削除しました`);
      setItems(items.filter((x) => x.artwork.artworkId !== confirming.artwork.artworkId));
    } catch (e) {
      setMsg((e as Error).message);
    }
    setConfirming(null);
    setTyped('');
  };

  return (
    <div className="panel">
      <p className="muted">非表示にした作品はデータを残したまま、一覧とARの対象から外れます。期限による自動削除はありません。</p>
      {msg && <p className="note">{msg}</p>}
      <div className="works">
        {items.map((r) => (
          <div key={r.artwork.artworkId} className={`work ${r.artwork.visibility}`}>
            <Thumb repo={repo} artwork={r.artwork} size={88} />
            <div>
              <strong>{r.artwork.displayNumber} ばん</strong>
              <div className="muted">
                {r.artwork.templateId} v{r.artwork.templateVersion}・{fmtDate(r.artwork.createdAt)}
              </div>
              <div className="muted">{r.artwork.visibility === 'hidden' ? '非表示' : '表示中'}</div>
            </div>
            <div className="column">
              <button onClick={() => toggle(r)}>{r.artwork.visibility === 'visible' ? '非表示にする' : '再表示する'}</button>
              <button className="danger" onClick={() => setConfirming(r)}>
                削除…
              </button>
            </div>
          </div>
        ))}
      </div>
      {!done && <button onClick={more}>もっと読む</button>}
      {confirming && (
        <div className="modal">
          <div className="modal-body">
            <h3>作品 {confirming.artwork.displayNumber} を削除しますか？</h3>
            <Thumb repo={repo} artwork={confirming.artwork} size={140} />
            <p>対象: 1件（{confirming.artwork.templateId} v{confirming.artwork.templateVersion}、{fmtDate(confirming.artwork.createdAt)}）</p>
            <p className="error">この端末からは元に戻せません。バックアップに含まれていれば復元できます。ほかの作品は変更しません。</p>
            <label>
              確認のため作品番号を入力
              <input inputMode="numeric" value={typed} onChange={(e) => setTyped(e.target.value)} />
            </label>
            <div className="row">
              <button
                onClick={() => {
                  setConfirming(null);
                  setTyped('');
                }}
              >
                取り消す
              </button>
              <button className="danger" disabled={typed !== String(confirming.artwork.displayNumber)} onClick={del}>
                削除する
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

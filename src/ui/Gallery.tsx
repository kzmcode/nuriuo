import { useCallback, useEffect, useState } from 'react';
import type { StoredArtworkRecord } from '../../contracts/model';
import type { AppCtx } from './App';
import { Screen, Thumb } from './common';

const PAGE = 48;

/** U06 作品一覧。メタデータをページ単位で読み、サムネイルだけを表示する（原寸画像は展開しない）。 */
export function Gallery({ ctx }: { ctx: AppCtx }) {
  const [items, setItems] = useState<StoredArtworkRecord[]>([]);
  const [done, setDone] = useState(false);
  const [total, setTotal] = useState<number | null>(null);
  const repo = ctx.svc.repo;

  const more = useCallback(
    async (from: StoredArtworkRecord[]) => {
      const page = await repo.listArtworks({ limit: PAGE, afterDisplayNumber: from.at(-1)?.artwork.displayNumber ?? 0 });
      setItems([...from, ...page]);
      if (page.length < PAGE) setDone(true);
    },
    [repo],
  );

  useEffect(() => {
    void more([]);
    repo.countArtworks().then(setTotal);
  }, [more, repo]);

  const sel = new Set(ctx.session.selected);
  const toggle = (id: string) => {
    const next = new Set(sel);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    ctx.setSession({ selected: [...next] });
  };
  const visible = items.filter((r) => r.artwork.visibility === 'visible');

  return (
    <Screen title="さがすさかなをえらぶ" onBack={() => ctx.go({ name: 'home' })}>
      <p className="muted">ぜんぶで {total ?? '…'} ひき（かくしている さかな はスタッフ画面にだけ出ます）</p>
      {visible.length === 0 && done && <p>まだ さかな がいないよ。「さかなをつくる」からつくってね。</p>}
      <div className="gallery">
        {visible.map((r) => (
          <button key={r.artwork.artworkId} className={`gallery-item ${sel.has(r.artwork.artworkId) ? 'selected' : ''}`} onClick={() => toggle(r.artwork.artworkId)}>
            <Thumb repo={repo} artwork={r.artwork} />
            <span className="num">{r.artwork.displayNumber}</span>
            <span className="date">{new Date(r.artwork.createdAt).toLocaleDateString('ja-JP', { year: 'numeric', month: 'short' })}</span>
            {sel.has(r.artwork.artworkId) && <span className="check">✓</span>}
          </button>
        ))}
      </div>
      {!done && (
        <button className="wide" onClick={() => more(items)}>
          もっとみる
        </button>
      )}
      <div className="sticky-actions">
        <button disabled={sel.size === 0} onClick={() => ctx.setSession({ selected: [] })}>
          えらびなおす
        </button>
        <button className="primary" onClick={() => ctx.go({ name: 'explore-prep' })}>
          {sel.size > 0 ? `このさかなをさがす（${sel.size}）` : 'みんなのさかなを見る'}
        </button>
      </div>
    </Screen>
  );
}

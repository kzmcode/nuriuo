import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ArtworkRecord } from '../../contracts/model';
import type { Repository } from '../storage/repository';
import type { RGBAImage } from '../capture/image-ops';

/** サムネイル。表示中だけ Object URL を持ち、外れたら解放する。 */
export function Thumb({ repo, artwork, size = 120 }: { repo: Repository; artwork: ArtworkRecord; size?: number }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let u: string | null = null;
    let alive = true;
    repo
      .getBlob(artwork.thumbnail.sha256)
      .then((b) => {
        if (!alive) return;
        if (!b) return setFailed(true);
        u = URL.createObjectURL(b.blob);
        setUrl(u);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
      if (u) URL.revokeObjectURL(u);
    };
  }, [repo, artwork.thumbnail.sha256]);
  return (
    <div className="thumb" style={{ width: size, height: size }}>
      {url ? <img src={url} alt={`さかな ${artwork.displayNumber}`} /> : <span className="muted">{failed ? '画像なし' : '…'}</span>}
    </div>
  );
}

export function ImageView({ image, className, maxWidth }: { image: RGBAImage; className?: string; maxWidth?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    c.width = image.width;
    c.height = image.height;
    c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
  }, [image]);
  return <canvas ref={ref} className={className} style={{ maxWidth: maxWidth ?? '100%', height: 'auto' }} />;
}

export function Screen({ title, onBack, children, tone, className }: { title: string; onBack?: () => void; children: ReactNode; tone?: 'staff' | 'dev'; className?: string }) {
  return (
    <div className={`screen ${tone ?? ''} ${className ?? ''}`}>
      <header className="bar">
        {onBack ? (
          <button className="back" onClick={onBack} aria-label="もどる">
            ◀ もどる
          </button>
        ) : (
          <span />
        )}
        <h1>{title}</h1>
        <span className="badge-slot">{tone === 'staff' ? <span className="badge">スタッフ</span> : tone === 'dev' ? <span className="badge dev">開発・検証</span> : null}</span>
      </header>
      <main>{children}</main>
    </div>
  );
}

/** 子どもが誤って入らないよう、長押し（既定1.5秒）で反応するボタン。認証ではない。 */
export function LongPressButton({ onConfirm, children, ms = 1500, className }: { onConfirm: () => void; children: ReactNode; ms?: number; className?: string }) {
  const timer = useRef<number | null>(null);
  const [holding, setHolding] = useState(false);
  const start = () => {
    setHolding(true);
    timer.current = window.setTimeout(() => {
      setHolding(false);
      onConfirm();
    }, ms);
  };
  const cancel = () => {
    setHolding(false);
    if (timer.current) clearTimeout(timer.current);
  };
  return (
    <button
      className={`${className ?? ''} ${holding ? 'holding' : ''}`}
      onPointerDown={start}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
    </button>
  );
}

export const fmtBytes = (n: number | null | undefined) =>
  n == null ? '不明' : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(2)} GB`;

export const fmtDate = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString('ja-JP') : '—');

/** 端末が縦向きか（横向き前提の撮影画面で、横にするよう促すために使う）。 */
export function usePortrait(): boolean {
  const q = '(orientation: portrait)';
  const [portrait, setPortrait] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setPortrait(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return portrait;
}

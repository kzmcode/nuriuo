/**
 * 負荷・容量試験用の合成作品（DATA-03, G6）。検証用DB（?testdb=1）でだけ使う。
 * 作品画像は開発用台紙の形の合成画像で、実際の子どもの作品ではない。
 */
import { encodePng } from '../capture/browser';
import { applyMask, createImage } from '../capture/image-ops';
import type { Repository, StoredBlob } from '../storage/repository';
import { sha256Hex } from '../storage/hash';
import { DEV_OVAL_TEMPLATE, definitionJson, definitionSha256, rasterizeMask } from '../templates/templates';
import { downscale } from '../capture/image-ops';
import { TEXTURE_LONG_EDGE, THUMBNAIL_LONG_EDGE } from '../capture/browser';

async function toStored(img: ReturnType<typeof createImage>): Promise<StoredBlob> {
  const blob = await encodePng(img);
  return { sha256: await sha256Hex(blob), mimeType: 'image/png', byteLength: blob.size, width: img.width, height: img.height, blob };
}

/** 画素ごとに色が変わる模様（PNGが現実的な大きさになるよう単色にしない）。 */
function syntheticFish(seed: number) {
  const t = DEV_OVAL_TEMPLATE;
  const s = TEXTURE_LONG_EDGE / Math.max(t.fishRegion.width, t.fishRegion.height);
  const w = Math.round(t.fishRegion.width * s), h = Math.round(t.fishRegion.height * s);
  const img = createImage(w, h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const v = Math.sin((x + seed * 13) / 17) * Math.cos((y - seed * 7) / 23);
      const white = ((x >> 5) + (y >> 5) + seed) % 5 === 0; // 白い塗り残しも含める
      img.data[i] = white ? 255 : 128 + 120 * v;
      img.data[i + 1] = white ? 255 : (seed * 37 + x) % 256;
      img.data[i + 2] = white ? 255 : (seed * 91 + y) % 256;
      img.data[i + 3] = 255;
    }
  return applyMask(img, rasterizeMask(t, w, h));
}

export interface LoadTestProgress {
  done: number;
  total: number;
  elapsedMs: number;
}

export async function generateSyntheticArtworks(repo: Repository, count: number, onProgress: (p: LoadTestProgress) => void, signal?: AbortSignal) {
  const t = DEV_OVAL_TEMPLATE;
  const def = { definitionJson: definitionJson(t), definitionSha256: await definitionSha256(t) };
  const t0 = performance.now();
  const start = await repo.countArtworks();
  for (let i = 0; i < count; i++) {
    if (signal?.aborted) break;
    const fish = syntheticFish(start + i);
    const texture = await toStored(fish);
    const thumbnail = await toStored(downscale(fish, THUMBNAIL_LONG_EDGE));
    await repo.saveArtwork({ artworkId: crypto.randomUUID(), templateId: t.templateId, templateVersion: t.templateVersion, texture, thumbnail, template: def });
    onProgress({ done: i + 1, total: count, elapsedMs: performance.now() - t0 });
  }
}

export async function measureListing(repo: Repository) {
  const t0 = performance.now();
  const first = await repo.listArtworks({ limit: 48 });
  const t1 = performance.now();
  const n = await repo.countArtworks();
  const t2 = performance.now();
  return { firstPageMs: t1 - t0, firstPageItems: first.length, countMs: t2 - t1, count: n };
}

/**
 * 撮影画像の補正・切り抜き・縮小。DOM非依存（ImageData 互換の構造で処理）で自動試験できるようにする。
 * docs/05 §6.3: 出力RGB = 補正画像のRGB、出力alpha = 台紙の輪郭マスク。白色のキー抜きはしない。
 */
import { type Homography, type Quad, applyHomography, homographyFromQuads } from './homography';

export interface RGBAImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

export function createImage(width: number, height: number): RGBAImage {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

function sampleBilinear(img: RGBAImage, x: number, y: number, out: number[]) {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const w = img.width, h = img.height, d = img.data;
  for (let c = 0; c < 4; c++) out[c] = 0;
  const taps: [number, number, number][] = [
    [x0, y0, (1 - fx) * (1 - fy)],
    [x0 + 1, y0, fx * (1 - fy)],
    [x0, y0 + 1, (1 - fx) * fy],
    [x0 + 1, y0 + 1, fx * fy],
  ];
  for (const [tx, ty, wt] of taps) {
    const cx = Math.min(w - 1, Math.max(0, tx));
    const cy = Math.min(h - 1, Math.max(0, ty));
    const i = (cy * w + cx) * 4;
    for (let c = 0; c < 4; c++) out[c]! += d[i + c]! * wt;
  }
}

/**
 * 写真上の四点（紙の左上→右上→右下→左下）を、台紙定義の正規化画像の四点へ対応させ、
 * 正規化画像のうち rect の範囲を出力する。逆写像でサンプリングする。
 */
export function warpRegion(
  src: RGBAImage,
  photoQuad: Quad,
  canonicalQuad: Quad,
  rect: { x: number; y: number; width: number; height: number },
  outSize: { width: number; height: number } = rect,
): RGBAImage {
  const H: Homography = homographyFromQuads(canonicalQuad, photoQuad); // 正規化座標 → 写真
  const out = createImage(outSize.width, outSize.height);
  const sx = rect.width / outSize.width;
  const sy = rect.height / outSize.height;
  const px = [0, 0, 0, 0];
  for (let y = 0; y < outSize.height; y++) {
    for (let x = 0; x < outSize.width; x++) {
      const p = applyHomography(H, { x: rect.x + (x + 0.5) * sx - 0.5, y: rect.y + (y + 0.5) * sy - 0.5 });
      sampleBilinear(src, p.x, p.y, px);
      const i = (y * outSize.width + x) * 4;
      out.data[i] = px[0]!;
      out.data[i + 1] = px[1]!;
      out.data[i + 2] = px[2]!;
      out.data[i + 3] = 255;
    }
  }
  return out;
}

/** 輪郭マスクで外側だけを透明にする。RGBは変更しない（白い塗り残しも不透明のまま残る）。 */
export function applyMask(img: RGBAImage, mask: Uint8Array): RGBAImage {
  if (mask.length !== img.width * img.height) throw new Error('マスクの寸法が画像と一致しません');
  const data = new Uint8ClampedArray(img.data);
  for (let i = 0; i < mask.length; i++) data[i * 4 + 3] = mask[i]!;
  return { width: img.width, height: img.height, data };
}

/** 長辺を maxEdge 以下へ縮小（面積平均）。拡大はしない。透過の縁が黒ずまないよう alpha で重み付けする。 */
export function downscale(img: RGBAImage, maxEdge: number): RGBAImage {
  const s = Math.min(1, maxEdge / Math.max(img.width, img.height));
  if (s === 1) return img;
  const w = Math.max(1, Math.round(img.width * s));
  const h = Math.max(1, Math.round(img.height * s));
  const out = createImage(w, h);
  const fx = img.width / w, fy = img.height / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * fy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * fy));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * fx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * fx));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let yy = y0; yy < y1; yy++)
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * img.width + xx) * 4;
          const al = img.data[i + 3]!;
          r += img.data[i]! * al;
          g += img.data[i + 1]! * al;
          b += img.data[i + 2]! * al;
          a += al;
          n++;
        }
      const o = (y * w + x) * 4;
      if (a > 0) {
        out.data[o] = r / a;
        out.data[o + 1] = g / a;
        out.data[o + 2] = b / a;
      }
      out.data[o + 3] = a / n;
    }
  }
  return out;
}

/** 長辺を maxEdge 以下へ縮小した写真（補正前の作業用）。大きな写真をそのまま扱わない。 */
export const limitPhotoSize = downscale;

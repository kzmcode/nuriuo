import { describe, expect, it } from 'vitest';
import { applyHomography, checkQuad, homographyFromQuads, type Quad } from '../src/capture/homography';
import { applyMask, createImage, downscale, warpRegion, type RGBAImage } from '../src/capture/image-ops';
import { DEV_OVAL_TEMPLATE, F01_TEMPLATE, definitionJson, parseTemplateDefinition, rasterizeMask, templateChoices } from '../src/templates/templates';

const T = DEV_OVAL_TEMPLATE;
const px = (img: RGBAImage, x: number, y: number) => Array.from(img.data.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 4));

/** 正規化された台紙画像（紙は白、魚の左半分を赤く塗り、右半分は白い塗り残し）を作る。 */
function paintedSheet(): RGBAImage {
  const { width: W, height: H } = T.canonicalSize;
  const img = createImage(W, H);
  const r = T.fishRegion;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const inFishLeft = x >= r.x && x < r.x + r.width * 0.4 && y >= r.y && y < r.y + r.height;
      img.data.set(inFishLeft ? [220, 30, 40, 255] : [255, 255, 255, 255], i);
    }
  return img;
}

/** 正規化画像を、斜めから撮った写真に見立てて射影する。 */
function photograph(sheet: RGBAImage, photoQuad: Quad, size = { width: 1600, height: 1200 }): RGBAImage {
  const photo = createImage(size.width, size.height);
  photo.data.fill(60); // 机の色
  const Hinv = homographyFromQuads(photoQuad, T.guidePoints); // 写真 → 正規化
  for (let y = 0; y < size.height; y++)
    for (let x = 0; x < size.width; x++) {
      const p = applyHomography(Hinv, { x: x + 0.5, y: y + 0.5 });
      const sx = Math.floor(p.x), sy = Math.floor(p.y);
      if (sx < 0 || sy < 0 || sx >= sheet.width || sy >= sheet.height) continue;
      photo.data.set(px(sheet, sx, sy), (y * size.width + x) * 4);
    }
  return photo;
}

describe('四点補正と輪郭マスク', () => {
  it('射影変換は4点を正確に写す', () => {
    const src: Quad = [{ x: 10, y: 20 }, { x: 300, y: 40 }, { x: 280, y: 260 }, { x: 30, y: 240 }];
    const dst: Quad = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }, { x: 0, y: 80 }];
    const H = homographyFromQuads(src, dst);
    src.forEach((p, i) => {
      const q = applyHomography(H, p);
      expect(q.x).toBeCloseTo(dst[i]!.x, 6);
      expect(q.y).toBeCloseTo(dst[i]!.y, 6);
    });
  });

  it('交差・順序違い・近接・小さすぎる四角形を変換前に検出する', () => {
    const ok: Quad = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 150 }, { x: 0, y: 150 }];
    expect(checkQuad(ok)).toBeNull();
    expect(checkQuad([ok[0], ok[2], ok[1], ok[3]])).toBe('not-convex');
    expect(checkQuad([ok[0], ok[3], ok[2], ok[1]])).toBe('wrong-order');
    expect(checkQuad([ok[0], { x: 5, y: 2 }, ok[2], ok[3]])).toBe('too-close');
    expect(checkQuad([{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 30 }, { x: 0, y: 30 }])).toBe('too-small');
  });

  it('斜め撮影を補正し、輪郭内の白い塗り残しを不透明のまま残し、外側だけを透明にする', () => {
    const quad: Quad = [{ x: 180, y: 120 }, { x: 1450, y: 210 }, { x: 1380, y: 1080 }, { x: 120, y: 980 }];
    const photo = photograph(paintedSheet(), quad);
    const r = T.fishRegion;
    const outSize = { width: 500, height: 300 };
    const fish = applyMask(warpRegion(photo, quad, T.guidePoints, r, outSize), rasterizeMask(T, outSize.width, outSize.height));

    // 胴体の中心付近（右寄り＝白い塗り残し）: 白く、不透明
    const bx = Math.round(T.mask.body.cx * outSize.width + 40), by = Math.round(T.mask.body.cy * outSize.height);
    const white = px(fish, bx, by);
    expect(white[3]).toBe(255);
    expect(Math.min(white[0]!, white[1]!, white[2]!)).toBeGreaterThan(240);
    // 左側の塗った部分: 赤が保たれる
    const red = px(fish, Math.round(outSize.width * 0.2), by);
    expect(red[3]).toBe(255);
    expect(red[0]).toBeGreaterThan(200);
    expect(red[1]).toBeLessThan(60);
    // 魚の外（左上隅は紙の白）: 透明。白だから消したのではなく、マスクの外だから消えている
    expect(px(fish, 2, 2)[3]).toBe(0);
    // 机（写真の背景）は補正後の範囲に入らない
    for (let x = 0; x < outSize.width; x += 25) expect(px(fish, x, Math.round(outSize.height / 2))[0]).not.toBe(60);
  });

  it('マスクはRGBを変えない（white-keyでない）', () => {
    const img = createImage(4, 1);
    img.data.set([255, 255, 255, 255, 250, 250, 250, 255, 0, 0, 0, 255, 255, 255, 255, 255]);
    const out = applyMask(img, new Uint8Array([255, 255, 255, 0]));
    expect(Array.from(out.data)).toEqual([255, 255, 255, 255, 250, 250, 250, 255, 0, 0, 0, 255, 255, 255, 255, 0]);
  });

  it('縮小は長辺を上限に収め、透過の縁を黒ずませない', () => {
    const img = createImage(400, 200);
    for (let i = 0; i < 400 * 200; i++) img.data.set(i % 2 ? [255, 255, 255, 255] : [0, 0, 0, 0], i * 4);
    const s = downscale(img, 100);
    expect([s.width, s.height]).toEqual([100, 50]);
    const p = px(s, 10, 10);
    expect(p[0]).toBe(255); // 透明画素の黒が混ざらない
    expect(p[3]).toBeGreaterThan(100);
    expect(downscale(img, 1000)).toBe(img); // 拡大しない
  });

  it('試作台紙F01は登録できる。F02〜F04は提案段階のまま登録できず不足資産を示す。開発用台紙は明示時だけ出る', () => {
    const normal = templateChoices(false);
    expect(normal.map((c) => (c.kind === 'not-ready' ? c.entry.templateId : c.template.templateId))).toEqual(['F01', 'F02', 'F03', 'F04']);
    expect(normal[0]).toMatchObject({ kind: 'registrable', template: { templateId: 'F01', templateVersion: '0.1', readiness: 'trial' } });
    expect(normal.slice(1).every((c) => c.kind === 'not-ready')).toBe(true);
    const f02 = normal[1]!;
    if (f02.kind === 'not-ready') expect(f02.missing).toEqual(expect.arrayContaining(['mask', 'mesh', 'rig']));
    expect(normal.some((c) => c.kind === 'registrable' && c.template.templateId === 'DEV-OVAL')).toBe(false);
    expect(templateChoices(true).some((c) => c.kind === 'registrable' && c.template.templateId === 'DEV-OVAL')).toBe(true);
  });

  it('多角形マスク：内側は不透明、外側は透明、縁は中間値。台紙定義として保存・復元できる', () => {
    const square = { ...DEV_OVAL_TEMPLATE, mask: { kind: 'polygon-v1' as const, polygon: [[0.25, 0.25], [0.75, 0.25], [0.75, 0.75], [0.25, 0.75]] as [number, number][] } };
    const m = rasterizeMask(square, 8, 8);
    expect(m[4 * 8 + 4]).toBe(255);
    expect(m[0]).toBe(0);
    expect(m[7 * 8 + 7]).toBe(0);
    const edge = rasterizeMask(square, 10, 10)[5 * 10 + 2]!; // x=2..3 に縁（0.25*10=2.5）
    expect(edge).toBeGreaterThan(100);
    expect(edge).toBeLessThan(155);
    expect(parseTemplateDefinition(definitionJson(F01_TEMPLATE))?.mask.kind).toBe('polygon-v1');
  });

  it('F01のマスク：体の中心とひれは魚、四すみは透明。面積は魚らしい範囲', () => {
    const { width, height } = F01_TEMPLATE.fishRegion;
    const w = Math.round(width / 4), h = Math.round(height / 4);
    const m = rasterizeMask(F01_TEMPLATE, w, h);
    const at = (u: number, v: number) => m[Math.floor(v * h) * w + Math.floor(u * w)]!;
    expect(at(0.55, 0.5)).toBe(255); // 体
    expect(at(0.08, 0.5)).toBe(255); // 尾びれ（左）
    for (const [u, v] of [[0.01, 0.01], [0.99, 0.01], [0.01, 0.99], [0.99, 0.99]] as const) expect(at(u, v)).toBe(0);
    const area = m.reduce((a, x) => a + x / 255, 0) / (w * h);
    expect(area).toBeGreaterThan(0.45);
    expect(area).toBeLessThan(0.8);
    expect(F01_TEMPLATE.rig.tailSide).toBe('left');
  });
});

describe('撮影枠の中央切り出し（A4横）', () => {
  it('縦長の映像は上下を切り、幅いっぱいで A4横 の比率になる', async () => {
    const { centerCropRect, CAPTURE_ASPECT } = await import('../src/capture/browser');
    const r = centerCropRect(2160, 3840, CAPTURE_ASPECT);
    expect(r.width).toBe(2160);
    expect(r.height).toBe(Math.round(2160 / CAPTURE_ASPECT));
    expect(r.y).toBe(Math.round((3840 - r.height) / 2));
    expect(r.x).toBe(0);
  });
  it('横長すぎる映像は左右を切る', async () => {
    const { centerCropRect, CAPTURE_ASPECT } = await import('../src/capture/browser');
    const r = centerCropRect(3840, 2160, CAPTURE_ASPECT);
    expect(r.height).toBe(2160);
    expect(r.width).toBe(Math.round(2160 * CAPTURE_ASPECT));
    expect(r.x * 2 + r.width).toBeCloseTo(3840, -1);
  });
});

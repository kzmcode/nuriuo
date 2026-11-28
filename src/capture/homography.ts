/**
 * 四点による平面補正（射影変換）。docs/05 §6.2。
 * 点の順序は 左上 → 右上 → 右下 → 左下 に統一する。
 */
export interface Pt {
  readonly x: number;
  readonly y: number;
}
export type Quad = readonly [Pt, Pt, Pt, Pt];
/** 3x3 行優先。dst = H · src（同次座標）。 */
export type Homography = readonly [number, number, number, number, number, number, number, number, number];

export type QuadProblem = 'non-finite' | 'too-close' | 'not-convex' | 'wrong-order' | 'too-small';

/** 変換が成立しない四角形を実行前に検出する（交差・重なり・近接・順序違い）。 */
export function checkQuad(q: Quad, minSidePx = 20, minAreaPx = 2000): QuadProblem | null {
  if (!q.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) return 'non-finite';
  for (let i = 0; i < 4; i++)
    for (let j = i + 1; j < 4; j++) if (Math.hypot(q[i]!.x - q[j]!.x, q[i]!.y - q[j]!.y) < minSidePx) return 'too-close';
  const crosses = [0, 1, 2, 3].map((i) => {
    const a = q[i]!, b = q[(i + 1) % 4]!, c = q[(i + 2) % 4]!;
    return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
  });
  const allPos = crosses.every((c) => c > 0);
  const allNeg = crosses.every((c) => c < 0);
  if (!allPos && !allNeg) return 'not-convex';
  // 画像座標（y下向き）で 左上→右上→右下→左下 は時計回り＝外積が正。
  if (!allPos) return 'wrong-order';
  let area = 0;
  for (let i = 0; i < 4; i++) area += q[i]!.x * q[(i + 1) % 4]!.y - q[(i + 1) % 4]!.x * q[i]!.y;
  if (Math.abs(area / 2) < minAreaPx) return 'too-small';
  return null;
}

export const QUAD_PROBLEM_TEXT: Record<QuadProblem, string> = {
  'non-finite': '点の位置がわかりません',
  'too-close': '角どうしが近すぎます。紙の4つの角に合わせてね',
  'not-convex': '線が交差しています。紙の角を順番どおりに合わせてね',
  'wrong-order': '左上・右上・右下・左下の順になっていません',
  'too-small': '紙が小さすぎます。もう少し近づいて撮ってね',
};

/** src の4点を dst の4点へ写す H を求める（8元連立一次方程式、部分ピボット付き消去法）。 */
export function homographyFromQuads(src: Quad, dst: Quad): Homography {
  const A: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i]!;
    const { x: u, y: v } = dst[i]!;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  const n = 8;
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r]![c]!) > Math.abs(A[piv]![c]!)) piv = r;
    if (Math.abs(A[piv]![c]!) < 1e-12) throw new Error('四点から補正を計算できません（縮退）');
    [A[c], A[piv]] = [A[piv]!, A[c]!];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r]![c]! / A[c]![c]!;
      for (let k = c; k <= n; k++) A[r]![k]! -= f * A[c]![k]!;
    }
  }
  const h = A.map((row, i) => row[n]! / row[i]!);
  return [h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!, h[6]!, h[7]!, 1];
}

export function applyHomography(H: Homography, p: Pt): Pt {
  const w = H[6] * p.x + H[7] * p.y + H[8];
  return { x: (H[0] * p.x + H[1] * p.y + H[2]) / w, y: (H[3] * p.x + H[4] * p.y + H[5]) / w };
}

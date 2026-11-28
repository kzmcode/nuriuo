import type { PointXZ } from '../../contracts/facility';

const EPS = 1e-9;

export const cross = (o: PointXZ, a: PointXZ, b: PointXZ): number =>
  (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x);

export function polygonArea(poly: readonly PointXZ[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    s += a.x * b.z - b.x * a.z;
  }
  return s / 2;
}

/** 線分 p-q 上に r があるか（端点含む）。 */
export function onSegment(p: PointXZ, q: PointXZ, r: PointXZ, tol = 1e-6): boolean {
  const len = Math.hypot(q.x - p.x, q.z - p.z);
  if (len < EPS) return Math.hypot(r.x - p.x, r.z - p.z) <= tol;
  const distToLine = Math.abs(cross(p, q, r)) / len;
  if (distToLine > tol) return false;
  const dot = (r.x - p.x) * (q.x - p.x) + (r.z - p.z) * (q.z - p.z);
  return dot >= -tol * len && dot <= len * len + tol * len;
}

/** 端点を共有しない交差（接触を含む）を検出。 */
export function segmentsIntersect(a: PointXZ, b: PointXZ, c: PointXZ, d: PointXZ): boolean {
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  if (((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)) && ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS))) {
    return true;
  }
  return onSegment(c, d, a) || onSegment(c, d, b) || onSegment(a, b, c) || onSegment(a, b, d);
}

export function isSimplePolygon(poly: readonly PointXZ[]): boolean {
  const n = poly.length;
  if (n < 3) return false;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % n]!;
      const c = poly[j]!;
      const d = poly[(j + 1) % n]!;
      const adjacent = j === i + 1 || (i === 0 && j === n - 1);
      if (adjacent) {
        // 隣接辺は共有頂点以外で重ならないこと（折り返しの検出）。
        const shared = j === i + 1 ? b : a;
        const other1 = j === i + 1 ? a : b;
        const other2 = j === i + 1 ? d : c;
        if (Math.abs(cross(shared, other1, other2)) < EPS) {
          const dot = (other1.x - shared.x) * (other2.x - shared.x) + (other1.z - shared.z) * (other2.z - shared.z);
          if (dot > 0) return false;
        }
        continue;
      }
      if (segmentsIntersect(a, b, c, d)) return false;
    }
  }
  return Math.abs(polygonArea(poly)) > EPS;
}

/** 内部判定（境界上は true）。 */
export function pointInPolygon(p: PointXZ, poly: readonly PointXZ[]): boolean {
  for (let i = 0; i < poly.length; i++) {
    if (onSegment(poly[i]!, poly[(i + 1) % poly.length]!, p)) return true;
  }
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.z > p.z !== b.z > p.z && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

export function pointStrictlyInside(p: PointXZ, poly: readonly PointXZ[]): boolean {
  for (let i = 0; i < poly.length; i++) {
    if (onSegment(poly[i]!, poly[(i + 1) % poly.length]!, p)) return false;
  }
  return pointInPolygon(p, poly);
}

/** 線分が多角形の外に出ないか（境界との接触は可、壁を横切るのは不可）。 */
export function segmentInsidePolygon(a: PointXZ, b: PointXZ, poly: readonly PointXZ[]): boolean {
  if (!pointInPolygon(a, poly) || !pointInPolygon(b, poly)) return false;
  for (let i = 0; i < poly.length; i++) {
    const c = poly[i]!;
    const d = poly[(i + 1) % poly.length]!;
    const d1 = cross(c, d, a);
    const d2 = cross(c, d, b);
    const d3 = cross(a, b, c);
    const d4 = cross(a, b, d);
    if (((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)) && ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS))) {
      return false;
    }
  }
  // 凹多角形の頂点をかすめて外を通る場合に備え、細かく標本化して確認する。
  const steps = 16;
  for (let k = 1; k < steps; k++) {
    const t = k / steps;
    if (!pointInPolygon({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t }, poly)) return false;
  }
  return true;
}

/** 線分 a-b が多角形の境界上にあるか（開口部が部屋の壁に載っているかの確認）。 */
export function segmentOnBoundary(a: PointXZ, b: PointXZ, poly: readonly PointXZ[], tol = 1e-3): boolean {
  for (let i = 0; i < poly.length; i++) {
    const c = poly[i]!;
    const d = poly[(i + 1) % poly.length]!;
    if (onSegment(c, d, a, tol) && onSegment(c, d, b, tol)) return true;
  }
  return false;
}

export function bbox(poly: readonly PointXZ[]) {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const p of poly) {
    minX = Math.min(minX, p.x);
    minZ = Math.min(minZ, p.z);
    maxX = Math.max(maxX, p.x);
    maxZ = Math.max(maxZ, p.z);
  }
  return { minX, minZ, maxX, maxZ };
}

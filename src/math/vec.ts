/** 右手系・Y上の3次元ベクトルと列優先4x4行列の最小限の演算。Three.js に依存しない（試験可能にするため）。 */

export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export type Mat4 = readonly [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

export const vec3 = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
export const add = (a: Vec3, b: Vec3): Vec3 => vec3(a.x + b.x, a.y + b.y, a.z + b.z);
export const sub = (a: Vec3, b: Vec3): Vec3 => vec3(a.x - b.x, a.y - b.y, a.z - b.z);
export const scale = (a: Vec3, s: number): Vec3 => vec3(a.x * s, a.y * s, a.z * s);
export const length = (a: Vec3): number => Math.hypot(a.x, a.y, a.z);
export const distance = (a: Vec3, b: Vec3): number => length(sub(a, b));
/** 鉛直成分を除いた水平ベクトル P(v)。 */
export const horizontal = (a: Vec3): Vec3 => vec3(a.x, 0, a.z);
export const horizontalDistance = (a: Vec3, b: Vec3): number => Math.hypot(a.x - b.x, a.z - b.z);

export const isFiniteVec = (a: Vec3): boolean =>
  Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z);

/** Y軸まわりの回転角。R_y(θ) を (x,z) に掛けると atan2(x, z) が θ 増える定義。 */
export const yawOf = (v: Vec3): number => Math.atan2(v.x, v.z);

export function rotateY(v: Vec3, theta: number): Vec3 {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  return vec3(c * v.x + s * v.z, v.y, -s * v.x + c * v.z);
}

/** 一様スケール s、Y軸回転 θ、平行移動 t からなる変換（列優先）。 */
export function similarityMatrix(s: number, theta: number, t: Vec3): Mat4 {
  const c = Math.cos(theta) * s;
  const n = Math.sin(theta) * s;
  // 列0 = R·(1,0,0)·s = (c, 0, -n), 列1 = (0, s, 0), 列2 = R·(0,0,1)·s = (n, 0, c)
  return [c, 0, -n, 0, 0, s, 0, 0, n, 0, c, 0, t.x, t.y, t.z, 1];
}

export function transformPoint(m: Mat4, p: Vec3): Vec3 {
  return vec3(
    m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12],
    m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13],
    m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14],
  );
}

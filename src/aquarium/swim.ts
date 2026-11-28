/**
 * 館内座標での自動遊泳。カメラ・端末位置を一切入力に取らない（docs/02 §4.1, §7）。
 * - 部屋グラフ（区画＋開口部）上の経路を、同じ魚のIDを保ったまま連続移動する。
 * - 視界外でも論理状態を更新し続ける（描画対象の選択とは独立）。
 * - 1ステップの時間刻みに上限を設け、長い中断後に巨大な時間を一度に進めない。
 */
import type { FacilityPortal, FacilityZone, PointXZ } from '../../contracts/facility';
import { type Vec3, vec3 } from '../math/vec';
import { bbox, pointStrictlyInside, segmentInsidePolygon } from '../facility/geometry';

export interface SwimSettings {
  /** 水平速度 [m/s]。暫定値（docs/11 O08）。 */
  readonly speedMetersPerSecond: number;
  /** 1回の更新で進める時間の上限 [s]。 */
  readonly maxStepSeconds: number;
  /** 何部屋先まで目的地を選ぶか（1なら隣の部屋まで）。 */
  readonly maxHops: number;
  /** 部屋内で目的地に着いた後、次の部屋へ移るか同じ部屋の別地点へ向かうかの確率。 */
  readonly changeZoneProbability: number;
}

export const PROVISIONAL_SWIM_SETTINGS: SwimSettings = {
  speedMetersPerSecond: 0.25,
  maxStepSeconds: 0.1,
  maxHops: 3,
  changeZoneProbability: 0.6,
};

export interface SwimGraph {
  readonly zones: ReadonlyMap<string, FacilityZone>;
  readonly neighbors: ReadonlyMap<string, readonly { zoneId: string; portal: FacilityPortal }[]>;
}

export function buildSwimGraph(zones: readonly FacilityZone[], portals: readonly FacilityPortal[]): SwimGraph {
  const zm = new Map(zones.map((z) => [z.id, z]));
  const nb = new Map<string, { zoneId: string; portal: FacilityPortal }[]>();
  for (const z of zones) nb.set(z.id, []);
  for (const p of portals) {
    const [a, b] = p.zoneIds;
    nb.get(a)?.push({ zoneId: b, portal: p });
    nb.get(b)?.push({ zoneId: a, portal: p });
  }
  return { zones: zm, neighbors: nb };
}

/** 決定的な乱数（mulberry32）。同じシードなら同じ経路になり、試験と再現に使える。 */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function randomPointInZone(zone: FacilityZone, rng: () => number, marginMeters = 0.3): PointXZ {
  const b = bbox(zone.polygonXZ);
  for (let i = 0; i < 200; i++) {
    const p = { x: b.minX + rng() * (b.maxX - b.minX), z: b.minZ + rng() * (b.maxZ - b.minZ) };
    if (!pointStrictlyInside(p, zone.polygonXZ)) continue;
    // 壁から少し離す（4方向に margin だけずらした点も内部）。
    const ok = [
      { x: p.x + marginMeters, z: p.z },
      { x: p.x - marginMeters, z: p.z },
      { x: p.x, z: p.z + marginMeters },
      { x: p.x, z: p.z - marginMeters },
    ].every((q) => pointStrictlyInside(q, zone.polygonXZ));
    if (ok) return p;
  }
  throw new Error(`部屋 ${zone.id} の内部に遊泳点を取れません（部屋が狭すぎるか形状が不正）`);
}

function randomHeight(zone: FacilityZone, rng: () => number): number {
  const { min, max } = zone.swimHeightAboveFloor;
  return zone.floorY + min + rng() * (max - min);
}

/** 開口部の通過点。開口の内側寄り（端から20%以上）と、両部屋・開口の高さ範囲の共通部分を使う。 */
function portalCrossing(portal: FacilityPortal, from: FacilityZone, to: FacilityZone, rng: () => number): Vec3 | null {
  const t = 0.2 + rng() * 0.6;
  const x = portal.startXZ.x + (portal.endXZ.x - portal.startXZ.x) * t;
  const z = portal.startXZ.z + (portal.endXZ.z - portal.startXZ.z) * t;
  const lo = Math.max(from.floorY + from.swimHeightAboveFloor.min, to.floorY + to.swimHeightAboveFloor.min, portal.passageY.min);
  const hi = Math.min(from.floorY + from.swimHeightAboveFloor.max, to.floorY + to.swimHeightAboveFloor.max, portal.passageY.max);
  if (lo > hi) return null; // この開口は高さ的に通れない
  return vec3(x, lo + (hi - lo) * rng(), z);
}

export interface FishSwimState {
  readonly artworkId: string;
  zoneId: string;
  position: Vec3;
  /** 進行方向（水平の yaw、atan2(x,z)）。描画で魚の向きに使う。 */
  heading: number;
  /** 残りの経由点。各点は所属部屋を持つ。 */
  path: { point: Vec3; zoneId: string }[];
  /** 経過したセッション内時間 [s]（単調増加）。 */
  elapsed: number;
  readonly rng: () => number;
}

/**
 * spawnIn を渡すと、最初の位置だけその範囲（遊泳範囲の内側であること）から選ぶ。
 * 端末基準モードで、開始直後に魚が見える距離にいるようにするため。以後は遊泳範囲全体を泳ぐ。
 */
export function spawnFish(
  graph: SwimGraph,
  artworkId: string,
  sessionSeed: number,
  settings = PROVISIONAL_SWIM_SETTINGS,
  spawnIn?: { readonly zoneId: string; readonly area: FacilityZone },
): FishSwimState {
  const rng = createRng(hashSeed(artworkId) ^ sessionSeed);
  const zoneIds = [...graph.zones.keys()];
  if (zoneIds.length === 0) throw new Error('部屋がありません');
  const zoneId = spawnIn?.zoneId ?? zoneIds[Math.floor(rng() * zoneIds.length)]!;
  const zone = graph.zones.get(zoneId)!;
  const p = randomPointInZone(spawnIn?.area ?? zone, rng);
  const fish: FishSwimState = {
    artworkId,
    zoneId,
    position: vec3(p.x, randomHeight(zone, rng), p.z),
    heading: rng() * Math.PI * 2,
    path: [],
    elapsed: 0,
    rng,
  };
  planNext(graph, fish, settings);
  return fish;
}

/** 次の目的地までの経由点を作る。部屋の中は直線で壁を横切らないことを確認する。 */
export function planNext(graph: SwimGraph, fish: FishSwimState, settings = PROVISIONAL_SWIM_SETTINGS) {
  const rng = fish.rng;
  let current = graph.zones.get(fish.zoneId)!;
  let cursor = fish.position;
  const path: { point: Vec3; zoneId: string }[] = [];
  const hops = rng() < settings.changeZoneProbability ? 1 + Math.floor(rng() * settings.maxHops) : 0;
  let prevZone: string | null = null;
  for (let h = 0; h < hops; h++) {
    const options = (graph.neighbors.get(current.id) ?? []).filter((n) => n.zoneId !== prevZone);
    const choices = options.length > 0 ? options : graph.neighbors.get(current.id) ?? [];
    if (choices.length === 0) break;
    const pick = choices[Math.floor(rng() * choices.length)]!;
    const next = graph.zones.get(pick.zoneId)!;
    const crossing = portalCrossing(pick.portal, current, next, rng);
    if (!crossing || !segmentInsidePolygon(xz(cursor), xz(crossing), current.polygonXZ)) break;
    // 開口の通過点は両部屋の境界上。直前直後に部屋の内側の点を挟むと壁沿いを滑らない。
    path.push({ point: crossing, zoneId: next.id });
    prevZone = current.id;
    current = next;
    cursor = crossing;
  }
  for (let tries = 0; tries < 30; tries++) {
    const p = randomPointInZone(current, rng);
    const target = vec3(p.x, randomHeight(current, rng), p.z);
    if (segmentInsidePolygon(xz(cursor), p, current.polygonXZ)) {
      path.push({ point: target, zoneId: current.id });
      break;
    }
  }
  fish.path = path;
}

const xz = (v: Vec3): PointXZ => ({ x: v.x, z: v.z });

/** dt 秒進める。dt は maxStepSeconds で頭打ちにする（バックグラウンド復帰時の飛び越え防止）。 */
export function stepFish(graph: SwimGraph, fish: FishSwimState, dtSeconds: number, settings = PROVISIONAL_SWIM_SETTINGS) {
  if (!(dtSeconds > 0)) return;
  const dt = Math.min(dtSeconds, settings.maxStepSeconds);
  fish.elapsed += dt;
  let remaining = settings.speedMetersPerSecond * dt;
  let guard = 0;
  while (remaining > 0 && guard++ < 16) {
    if (fish.path.length === 0) planNext(graph, fish, settings);
    const next = fish.path[0];
    if (!next) return;
    const dx = next.point.x - fish.position.x;
    const dy = next.point.y - fish.position.y;
    const dz = next.point.z - fish.position.z;
    const d = Math.hypot(dx, dy, dz);
    if (Math.hypot(dx, dz) > 1e-6) fish.heading = Math.atan2(dx, dz);
    if (d <= remaining) {
      fish.position = next.point;
      fish.zoneId = next.zoneId;
      fish.path.shift();
      remaining -= d;
    } else {
      const k = remaining / d;
      fish.position = vec3(fish.position.x + dx * k, fish.position.y + dy * k, fish.position.z + dz * k);
      remaining = 0;
    }
  }
}

/** 魚の論理集合を選ぶ。選択作品は必ず含め、残りを上限まで加える（docs/02 §7.2）。 */
export function chooseParticipants(
  visibleArtworkIds: readonly string[],
  selected: readonly string[],
  limit: number,
  rng: () => number,
): string[] {
  const set = new Set<string>();
  // 選択作品は非表示設定や上限に関係なく含める（子どもが選んだ魚を探索から落とさない）。
  for (const id of selected) set.add(id);
  const rest = visibleArtworkIds.filter((id) => !set.has(id));
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [rest[i], rest[j]] = [rest[j]!, rest[i]!];
  }
  for (const id of rest) {
    if (set.size >= Math.max(limit, selected.length)) break;
    set.add(id);
  }
  return [...set];
}

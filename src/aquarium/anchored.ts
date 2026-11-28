/**
 * 端末基準の簡易モード（2026-11-28 ユーザー指示 D11）。
 *
 * - AR開始後、追跡が安定した時点の端末位置を中心に、広めの円形の遊泳範囲を「その場の空間に固定」する。
 *   範囲は以後の端末移動に追従しない（スタッフが明示的に「置き直す」ときだけ移す）。
 * - 実測した館内地図・基準点A/Bを使わない。壁・部屋は認識しないため、魚は壁の向こうにも行き得る。
 *   その破綻を目立たせないよう、端末から一定距離より遠い魚は徐々に消して非表示にする。
 * - 床の高さは推定（端末の高さ − 想定の持ち上げ高さ）。床をタップすれば実際の点で合わせ直せる。
 */
import type { FacilityZone } from '../../contracts/facility';
import type { BuildingAlignment } from '../alignment/alignment';
import { type Mat4, type Vec3, similarityMatrix, vec3 } from '../math/vec';

export interface AnchoredSettings {
  /** 遊泳範囲の半径 [m]。 */
  readonly radiusMeters: number;
  /** これより遠い魚は表示しない [m]（水平距離）。 */
  readonly visibleDistanceMeters: number;
  /** 表示距離の手前でこの幅だけかけて薄くする [m]。 */
  readonly fadeMeters: number;
  /** これより近い魚は表示しない [m]（画面いっぱいに破綻して見えるのを防ぐ）。 */
  readonly nearHideMeters: number;
  /** 床から見た端末の想定の高さ [m]（床タップがない場合）。 */
  readonly assumedDeviceHeightMeters: number;
  /** 床からの遊泳高さ [m]。 */
  readonly swimHeight: { readonly min: number; readonly max: number };
}

/** すべて暫定値。現地で見え方を確かめて調整する。 */
export const PROVISIONAL_ANCHORED_SETTINGS: AnchoredSettings = {
  radiusMeters: 10,
  visibleDistanceMeters: 6,
  fadeMeters: 1.5,
  nearHideMeters: 0.3,
  assumedDeviceHeightMeters: 1.2,
  swimHeight: { min: 0.4, max: 1.6 },
};

export const ANCHORED_AREA_ID = 'session-anchored';

/** 原点中心の円（正多角形で近似）の遊泳範囲。座標はアンカー座標（原点=開始位置の真下の床）。 */
export function anchoredZone(s: AnchoredSettings, sides = 24): FacilityZone {
  const polygonXZ = Array.from({ length: sides }, (_, i) => {
    const a = (i / sides) * Math.PI * 2;
    return { x: Math.cos(a) * s.radiusMeters, z: Math.sin(a) * s.radiusMeters };
  });
  return {
    id: ANCHORED_AREA_ID,
    label: '端末のまわり（開始位置に固定）',
    polygonXZ,
    floorY: 0,
    swimHeightAboveFloor: s.swimHeight,
  };
}

/**
 * 開始直後に見える距離へ魚を置くための範囲（表示距離の6割以内）。遊泳範囲の内側に収める。
 * 中心ちょうどは端末の位置なので、randomPointInZone の壁からの余白で極端に近い点が出にくい形にはせず、
 * 近すぎる魚は distanceOpacity の nearHide で隠れる。
 */
export function anchoredSpawnZone(s: AnchoredSettings): FacilityZone {
  const r = Math.max(1, Math.min(s.radiusMeters, s.visibleDistanceMeters * 0.6));
  return anchoredZone({ ...s, radiusMeters: r });
}

/**
 * 開始時の端末位置からアンカー変換（アンカー座標 → エンジン座標）を作る。平行移動だけで、尺度は absolute の 1。
 * floorWorldY が与えられれば（床タップ）それを床にし、なければ端末の高さから想定値を引く。
 */
export function anchorAlignment(args: {
  readonly worldEpoch: string;
  readonly devicePositionWorld: Vec3;
  readonly floorWorldY: number | null;
  readonly settings: AnchoredSettings;
  readonly revision: number;
  readonly monotonicMs: number;
}): BuildingAlignment {
  const floorY = args.floorWorldY ?? args.devicePositionWorld.y - args.settings.assumedDeviceHeightMeters;
  const m: Mat4 = similarityMatrix(1, 0, vec3(args.devicePositionWorld.x, floorY, args.devicePositionWorld.z));
  return {
    facilityId: ANCHORED_AREA_ID,
    facilityRevision: args.revision,
    worldEpoch: args.worldEpoch,
    scaleMode: 'absolute',
    worldFromBuilding: m,
    primaryLandmarkIds: ['start-pose', 'start-pose'],
    baselineDistanceMeters: 0,
    observedDistanceWorldUnits: 0,
    worldUnitsPerMeter: 1,
    yawRadians: 0,
    alignedAtMonotonicMs: args.monotonicMs,
  };
}

/**
 * 端末からの距離に応じた不透明度（0=非表示）。魚の位置は変えず、見せ方だけを決める。
 * 遠い: visibleDistance 以上で 0、その手前 fade の幅で 1→0。近い: nearHide 未満で 0。
 */
export function distanceOpacity(fish: Vec3, camera: Vec3, s: Pick<AnchoredSettings, 'visibleDistanceMeters' | 'fadeMeters' | 'nearHideMeters'>): number {
  const d = Math.hypot(fish.x - camera.x, fish.z - camera.z);
  const d3 = Math.hypot(fish.x - camera.x, fish.y - camera.y, fish.z - camera.z);
  if (d3 < s.nearHideMeters) return 0;
  if (d >= s.visibleDistanceMeters) return 0;
  const fadeStart = s.visibleDistanceMeters - Math.max(1e-6, s.fadeMeters);
  if (d <= fadeStart) return 1;
  return (s.visibleDistanceMeters - d) / (s.visibleDistanceMeters - fadeStart);
}

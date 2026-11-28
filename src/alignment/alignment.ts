/**
 * 館内座標 B → エンジン座標 W の位置合わせ（二点＋重力）。docs/02_AR_DESIGN.md §5.2〜5.3。
 *
 * 前提: アダプターが W の +Y を重力上向きに揃えている。この前提は 8th Wall の採用版で
 * 実機確認が必要（docs/11 O13）。前提が崩れると水平回転だけでは合わない。
 */
import {
  type Mat4,
  type Vec3,
  horizontal,
  isFiniteVec,
  length,
  rotateY,
  scale,
  similarityMatrix,
  sub,
  transformPoint,
  yawOf,
  distance,
} from '../math/vec';
import type { ScaleMode } from '../../contracts/ar-adapter';

/**
 * 判定の閾値。すべて docs/03 §5 の「初回検証で使う候補」に基づく暫定値で、受入値ではない。
 */
export interface AlignmentThresholds {
  /** 館内データ上のA/B水平距離の下限 [m]。これ未満は回転が不安定なので確定しない。 */
  readonly minBaselineMeters: number;
  /** absolute のとき、推定距離と実測距離の相対差の上限。 */
  readonly maxAbsoluteScaleRelativeError: number;
  /** タップ2点の高さの差の上限（館内メートル換算）。同一床面の確認用。 */
  readonly maxFloorHeightDifferenceMeters: number;
  /** 館内データ上のA/Bの床高差の上限 [m]。 */
  readonly maxBuildingHeightDifferenceMeters: number;
}

export const PROVISIONAL_ALIGNMENT_THRESHOLDS: AlignmentThresholds = {
  minBaselineMeters: 0.5,
  maxAbsoluteScaleRelativeError: 0.1,
  maxFloorHeightDifferenceMeters: 0.15,
  maxBuildingHeightDifferenceMeters: 0.01,
};

export interface AlignmentInput {
  readonly facilityId: string;
  readonly facilityRevision: number;
  readonly worldEpoch: string;
  readonly scaleMode: ScaleMode;
  /** 館内座標の基準点（実測）。 */
  readonly b0: Vec3;
  readonly b1: Vec3;
  /** 同じ worldEpoch のヒットテストで得たエンジン座標。 */
  readonly w0: Vec3;
  readonly w1: Vec3;
  readonly w0Epoch: string;
  readonly w1Epoch: string;
  readonly primaryLandmarkIds: readonly [string, string];
  readonly baselineDistanceMeters: number;
  readonly monotonicMs: number;
}

export type AlignmentRejection =
  | 'non-finite-input'
  | 'epoch-mismatch'
  | 'building-points-not-same-floor'
  | 'baseline-too-short'
  | 'baseline-config-mismatch'
  | 'world-points-too-close'
  | 'world-points-not-same-floor'
  | 'absolute-scale-mismatch';

export interface BuildingAlignment {
  readonly facilityId: string;
  readonly facilityRevision: number;
  readonly worldEpoch: string;
  readonly scaleMode: ScaleMode;
  readonly worldFromBuilding: Mat4;
  readonly primaryLandmarkIds: readonly [string, string];
  readonly baselineDistanceMeters: number;
  readonly observedDistanceWorldUnits: number;
  /** 館内1mがエンジン何単位か。absolute では常に1。 */
  readonly worldUnitsPerMeter: number;
  readonly yawRadians: number;
  readonly alignedAtMonotonicMs: number;
}

export interface AlignmentReport {
  readonly ok: boolean;
  readonly rejections: readonly AlignmentRejection[];
  readonly buildingBaselineMeters: number;
  readonly observedDistanceWorldUnits: number;
  /** absolute: (推定-実測)/実測。responsive では null（比率そのものを校正に使うため）。 */
  readonly relativeScaleError: number | null;
  readonly worldHeightDifference: number;
  readonly alignment: BuildingAlignment | null;
}

export function computeTwoPointAlignment(
  input: AlignmentInput,
  thresholds: AlignmentThresholds = PROVISIONAL_ALIGNMENT_THRESHOLDS,
): AlignmentReport {
  const rejections: AlignmentRejection[] = [];
  const { b0, b1, w0, w1 } = input;
  if (![b0, b1, w0, w1].every(isFiniteVec) || !Number.isFinite(input.baselineDistanceMeters)) {
    return {
      ok: false,
      rejections: ['non-finite-input'],
      buildingBaselineMeters: NaN,
      observedDistanceWorldUnits: NaN,
      relativeScaleError: null,
      worldHeightDifference: NaN,
      alignment: null,
    };
  }
  if (input.w0Epoch !== input.worldEpoch || input.w1Epoch !== input.worldEpoch) rejections.push('epoch-mismatch');

  const dB = horizontal(sub(b1, b0));
  const dW = horizontal(sub(w1, w0));
  const lenB = length(dB);
  const lenW = length(dW);

  if (Math.abs(b1.y - b0.y) > thresholds.maxBuildingHeightDifferenceMeters) rejections.push('building-points-not-same-floor');
  if (lenB < thresholds.minBaselineMeters) rejections.push('baseline-too-short');
  // 設定ファイルの baselineDistanceMeters と座標から計算した距離の整合（設定の誤記検出）。
  if (Math.abs(lenB - input.baselineDistanceMeters) > 0.01 * Math.max(1, input.baselineDistanceMeters)) {
    rejections.push('baseline-config-mismatch');
  }
  if (lenW < 1e-6) rejections.push('world-points-too-close');

  let s: number;
  let relativeScaleError: number | null = null;
  if (input.scaleMode === 'absolute') {
    // absolute では尺度を推定値で補正しない。差は検査として扱う（§5.3）。
    s = 1;
    relativeScaleError = lenB > 0 ? (lenW - lenB) / lenB : null;
    if (relativeScaleError !== null && Math.abs(relativeScaleError) > thresholds.maxAbsoluteScaleRelativeError) {
      rejections.push('absolute-scale-mismatch');
    }
  } else {
    s = lenB > 0 ? lenW / lenB : NaN;
  }

  const worldHeightDifference = Math.abs(w1.y - w0.y);
  const heightToleranceWorld = thresholds.maxFloorHeightDifferenceMeters * (Number.isFinite(s) && s > 0 ? s : 1);
  if (worldHeightDifference > heightToleranceWorld) rejections.push('world-points-not-same-floor');

  if (rejections.length > 0) {
    return {
      ok: false,
      rejections,
      buildingBaselineMeters: lenB,
      observedDistanceWorldUnits: lenW,
      relativeScaleError,
      worldHeightDifference,
      alignment: null,
    };
  }

  const theta = yawOf(dW) - yawOf(dB);
  // 平行移動 = w0 - s·R·b0。高さ（Y）も含めて合わせる。エンジンの Y=0 を館内床とみなさない。
  const rb0 = scale(rotateY(b0, theta), s);
  const t = sub(w0, rb0);
  const m = similarityMatrix(s, theta, t);
  return {
    ok: true,
    rejections: [],
    buildingBaselineMeters: lenB,
    observedDistanceWorldUnits: lenW,
    relativeScaleError,
    worldHeightDifference,
    alignment: {
      facilityId: input.facilityId,
      facilityRevision: input.facilityRevision,
      worldEpoch: input.worldEpoch,
      scaleMode: input.scaleMode,
      worldFromBuilding: m,
      primaryLandmarkIds: input.primaryLandmarkIds,
      baselineDistanceMeters: input.baselineDistanceMeters,
      observedDistanceWorldUnits: lenW,
      worldUnitsPerMeter: s,
      yawRadians: theta,
      alignedAtMonotonicMs: input.monotonicMs,
    },
  };
}

/** 確認点Cの誤差。予測位置（館内→W）と実際にタップした位置の距離を館内メートルで返す。 */
export function checkPointError(alignment: BuildingAlignment, bC: Vec3, observedW: Vec3) {
  const predicted = transformPoint(alignment.worldFromBuilding, bC);
  const errWorld = distance(predicted, observedW);
  const horizontalWorld = Math.hypot(predicted.x - observedW.x, predicted.z - observedW.z);
  const k = alignment.worldUnitsPerMeter;
  return {
    predictedWorld: predicted,
    errorMeters: errWorld / k,
    horizontalErrorMeters: horizontalWorld / k,
    verticalErrorMeters: Math.abs(predicted.y - observedW.y) / k,
  };
}

export type AlignmentUsability =
  | { readonly usable: true }
  | {
      readonly usable: false;
      readonly reason:
        | 'no-alignment'
        | 'epoch-changed'
        | 'facility-changed'
        | 'scale-mode-changed'
        | 'tracking-not-usable';
    };

/** 魚を描画してよいか。contracts/ar-adapter.ts BuildingAlignment の使用条件をそのまま検査する。 */
export function alignmentUsability(
  alignment: BuildingAlignment | null,
  ctx: {
    readonly worldEpoch: string;
    readonly facilityId: string;
    readonly facilityRevision: number;
    readonly scaleMode: ScaleMode;
    readonly trackingUsable: boolean;
  },
): AlignmentUsability {
  if (!alignment) return { usable: false, reason: 'no-alignment' };
  if (alignment.worldEpoch !== ctx.worldEpoch) return { usable: false, reason: 'epoch-changed' };
  if (alignment.facilityId !== ctx.facilityId || alignment.facilityRevision !== ctx.facilityRevision) {
    return { usable: false, reason: 'facility-changed' };
  }
  if (alignment.scaleMode !== ctx.scaleMode) return { usable: false, reason: 'scale-mode-changed' };
  if (!ctx.trackingUsable) return { usable: false, reason: 'tracking-not-usable' };
  return { usable: true };
}

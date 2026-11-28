import { describe, expect, it } from 'vitest';
import demo from '../config/facility.demo.json';
import { checkPointError, computeTwoPointAlignment, alignmentUsability } from '../src/alignment/alignment';
import { type Vec3, rotateY, scale, transformPoint, vec3, add } from '../src/math/vec';

const lm = (id: string): Vec3 => {
  const p = demo.landmarks.find((l) => l.id === id)!.position;
  return vec3(p.x, p.y, p.z);
};
const A = lm('demo-landmark-a');
const B = lm('demo-landmark-b');
const C = lm('demo-landmark-c');

/** 「真の」館内→エンジン変換を作り、そこから観測点を合成する。 */
function trueTransform(theta: number, s: number, t: Vec3) {
  return (b: Vec3) => add(scale(rotateY(b, theta), s), t);
}

const base = {
  facilityId: demo.facilityId,
  facilityRevision: demo.revision,
  worldEpoch: 'e1',
  w0Epoch: 'e1',
  w1Epoch: 'e1',
  primaryLandmarkIds: ['demo-landmark-a', 'demo-landmark-b'] as const,
  baselineDistanceMeters: demo.alignment.baselineDistanceMeters,
  monotonicMs: 0,
};

describe('二点＋重力の位置合わせ（架空デモの座標を計算入力として使用）', () => {
  it.each([
    [0, vec3(0, 0, 0)],
    [Math.PI / 2, vec3(1.5, -1.2, 3)],
    [-2.3, vec3(-4, 0.4, 7.5)],
    [Math.PI, vec3(10, -1.4, -2)],
  ])('absolute: 回転 %f と平行移動を復元し、確認点Cが一致する', (theta, t) => {
    const f = trueTransform(theta, 1, t);
    const r = computeTwoPointAlignment({ ...base, scaleMode: 'absolute', b0: A, b1: B, w0: f(A), w1: f(B) });
    expect(r.ok).toBe(true);
    const m = r.alignment!.worldFromBuilding;
    for (const p of [A, B, C, vec3(7, 1.2, 3.5)]) {
      const got = transformPoint(m, p);
      const want = f(p);
      expect(got.x).toBeCloseTo(want.x, 9);
      expect(got.y).toBeCloseTo(want.y, 9);
      expect(got.z).toBeCloseTo(want.z, 9);
    }
    // 反転（鏡像）していないこと: C は A→B の右手系で同じ側にある。
    expect(checkPointError(r.alignment!, C, f(C)).errorMeters).toBeLessThan(1e-9);
  });

  it('absolute では尺度を補正せず、距離差が大きければ確定しない', () => {
    const f = trueTransform(0.4, 1.3, vec3(1, 0, 1));
    const r = computeTwoPointAlignment({ ...base, scaleMode: 'absolute', b0: A, b1: B, w0: f(A), w1: f(B) });
    expect(r.ok).toBe(false);
    expect(r.rejections).toContain('absolute-scale-mismatch');
    expect(r.relativeScaleError).toBeCloseTo(0.3, 9);
  });

  it('absolute で差が閾値内なら s=1 のまま（魚や地図を拡縮しない）', () => {
    const f = trueTransform(0.4, 1.05, vec3(1, 0, 1));
    const r = computeTwoPointAlignment({ ...base, scaleMode: 'absolute', b0: A, b1: B, w0: f(A), w1: f(B) });
    expect(r.ok).toBe(true);
    expect(r.alignment!.worldUnitsPerMeter).toBe(1);
  });

  it('responsive では比率を明示計算し、高さも同じ尺度で変換する', () => {
    const f = trueTransform(1.1, 0.37, vec3(0.2, -0.5, 0.9));
    const r = computeTwoPointAlignment({ ...base, scaleMode: 'responsive', b0: A, b1: B, w0: f(A), w1: f(B) });
    expect(r.ok).toBe(true);
    expect(r.alignment!.worldUnitsPerMeter).toBeCloseTo(0.37, 12);
    const fishAt = vec3(6, 1.5, 2);
    const got = transformPoint(r.alignment!.worldFromBuilding, fishAt);
    expect(got.y).toBeCloseTo(f(fishAt).y, 9);
    expect(checkPointError(r.alignment!, C, f(C)).errorMeters).toBeLessThan(1e-9);
  });

  it('別の worldEpoch で得たタップ点は使わない', () => {
    const f = trueTransform(0, 1, vec3(0, 0, 0));
    const r = computeTwoPointAlignment({ ...base, scaleMode: 'absolute', b0: A, b1: B, w0: f(A), w1: f(B), w1Epoch: 'e0' });
    expect(r.rejections).toContain('epoch-mismatch');
  });

  it('同じ床面でない2点（高さ差あり）や近すぎる2点は確定しない', () => {
    const f = trueTransform(0, 1, vec3(0, 0, 0));
    const up = computeTwoPointAlignment({ ...base, scaleMode: 'absolute', b0: A, b1: B, w0: f(A), w1: add(f(B), vec3(0, 0.6, 0)) });
    expect(up.rejections).toContain('world-points-not-same-floor');
    const near = computeTwoPointAlignment({
      ...base,
      scaleMode: 'responsive',
      b0: A,
      b1: vec3(A.x + 0.2, 0, A.z),
      w0: A,
      w1: vec3(A.x + 0.2, 0, A.z),
      baselineDistanceMeters: 0.2,
    });
    expect(near.rejections).toContain('baseline-too-short');
  });

  it('確認点の誤差を水平・鉛直に分けて報告する', () => {
    const f = trueTransform(0.7, 1, vec3(2, 0, -1));
    const r = computeTwoPointAlignment({ ...base, scaleMode: 'absolute', b0: A, b1: B, w0: f(A), w1: f(B) });
    const e = checkPointError(r.alignment!, C, add(f(C), vec3(0.3, 0.4, 0)));
    expect(e.horizontalErrorMeters).toBeCloseTo(0.3, 9);
    expect(e.verticalErrorMeters).toBeCloseTo(0.4, 9);
    expect(e.errorMeters).toBeCloseTo(0.5, 9);
  });

  it('世代・施設版・スケールモード・追跡状態のどれかが違えば描画に使えない', () => {
    const f = trueTransform(0, 1, vec3(0, 0, 0));
    const al = computeTwoPointAlignment({ ...base, scaleMode: 'absolute', b0: A, b1: B, w0: f(A), w1: f(B) }).alignment!;
    const ctx = { worldEpoch: 'e1', facilityId: demo.facilityId, facilityRevision: demo.revision, scaleMode: 'absolute' as const, trackingUsable: true };
    expect(alignmentUsability(al, ctx).usable).toBe(true);
    expect(alignmentUsability(al, { ...ctx, worldEpoch: 'e2' })).toEqual({ usable: false, reason: 'epoch-changed' });
    expect(alignmentUsability(al, { ...ctx, facilityRevision: 2 })).toEqual({ usable: false, reason: 'facility-changed' });
    expect(alignmentUsability(al, { ...ctx, scaleMode: 'responsive' })).toEqual({ usable: false, reason: 'scale-mode-changed' });
    expect(alignmentUsability(al, { ...ctx, trackingUsable: false })).toEqual({ usable: false, reason: 'tracking-not-usable' });
    expect(alignmentUsability(null, ctx)).toEqual({ usable: false, reason: 'no-alignment' });
  });
});

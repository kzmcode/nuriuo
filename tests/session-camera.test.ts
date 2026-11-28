import { describe, expect, it } from 'vitest';
import { ArSessionModel } from '../src/ar/session-model';
import { CameraBusyError, CameraCoordinator } from '../src/camera/coordinator';
import type { BuildingAlignment } from '../src/alignment/alignment';

const facility = { id: 'f', revision: 1 };
const alignmentFor = (epoch: string, scaleMode: 'absolute' | 'responsive' = 'absolute'): BuildingAlignment => ({
  facilityId: 'f',
  facilityRevision: 1,
  worldEpoch: epoch,
  scaleMode,
  worldFromBuilding: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  primaryLandmarkIds: ['a', 'b'],
  baselineDistanceMeters: 2,
  observedDistanceWorldUnits: 2,
  worldUnitsPerMeter: 1,
  yawRadians: 0,
  alignedAtMonotonicMs: 0,
});

describe('ARセッションの座標系世代', () => {
  it('start→位置合わせ→探索。追跡LIMITEDで魚を隠し、NORMALで同じ世代なら戻す', () => {
    const s = new ArSessionModel('absolute', 'n');
    const e = s.beginStart();
    s.engineRunning();
    s.observeTracking('normal', null);
    expect(s.canRenderFish(facility)).toBe(false); // 位置合わせ前
    expect(s.acceptAlignment(alignmentFor(e))).toBe(true);
    expect(s.snapshot.phase).toBe('exploring');
    expect(s.canRenderFish(facility)).toBe(true);
    s.observeTracking('limited', 'INITIALIZING');
    expect(s.snapshot.phase).toBe('recovering');
    expect(s.canRenderFish(facility)).toBe(false);
    s.observeTracking('normal', null);
    expect(s.snapshot.phase).toBe('exploring');
    expect(s.canRenderFish(facility)).toBe(true);
  });

  it('リセットすると新しい世代になり、旧位置合わせでは描画できない', () => {
    const s = new ArSessionModel('absolute', 'n');
    const e1 = s.beginStart();
    s.engineRunning();
    s.observeTracking('normal', null);
    s.acceptAlignment(alignmentFor(e1));
    const e2 = s.resetTracking('staff-reset');
    expect(e2).not.toBe(e1);
    expect(s.snapshot.alignment).toBeNull();
    expect(s.snapshot.phase).toBe('aligning');
    expect(s.snapshot.invalidatedAlignments).toBe(1);
    s.observeTracking('normal', null);
    expect(s.canRenderFish(facility)).toBe(false);
    expect(s.acceptAlignment(alignmentFor(e1))).toBe(false); // 旧世代の位置合わせは採用しない
    expect(s.acceptAlignment(alignmentFor(e2))).toBe(true);
  });

  it('停止→再開始で世代が変わり、前回の位置合わせは残らない', () => {
    const s = new ArSessionModel('absolute', 'n');
    const e1 = s.beginStart();
    s.engineRunning();
    s.observeTracking('normal', null);
    s.acceptAlignment(alignmentFor(e1));
    s.stopped('stop');
    expect(s.snapshot.alignment).toBeNull();
    const e2 = s.beginStart();
    expect(e2).not.toBe(e1);
    expect(s.snapshot.alignment).toBeNull();
  });

  it('スケールモードの異なる位置合わせを拒否する', () => {
    const s = new ArSessionModel('absolute', 'n');
    const e = s.beginStart();
    s.engineRunning();
    expect(s.acceptAlignment(alignmentFor(e, 'responsive'))).toBe(false);
  });

  it('起動中の二重開始を拒否する', () => {
    const s = new ArSessionModel('absolute', 'n');
    s.beginStart();
    expect(() => s.beginStart()).toThrow();
  });
});

describe('カメラ所有権', () => {
  it('ARが所有中は撮影が取得できず、解放後に取得できる', async () => {
    const c = new CameraCoordinator(() => 0);
    const ar = await c.acquire('ar');
    await expect(c.acquire('capture')).rejects.toBeInstanceOf(CameraBusyError);
    expect(c.getOwnership().owner).toBe('ar');
    await c.release(ar);
    const cap = await c.acquire('capture');
    expect(c.getOwnership()).toMatchObject({ owner: 'capture', leaseId: cap.leaseId });
  });

  it('連打（同時要求）でも所有者は常に1つ', async () => {
    const c = new CameraCoordinator(() => 0);
    const results = await Promise.allSettled([c.acquire('ar'), c.acquire('ar'), c.acquire('capture')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  it('古いリースの解放は現在の所有者を解放しない', async () => {
    const c = new CameraCoordinator(() => 0);
    const first = await c.acquire('capture');
    await c.release(first);
    const second = await c.acquire('ar');
    await c.release(first); // 二重解放
    expect(c.getOwnership()).toMatchObject({ owner: 'ar', leaseId: second.leaseId });
    expect(c.log.some((l) => l.event === 'stale-release')).toBe(true);
  });
});

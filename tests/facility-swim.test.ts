import { describe, expect, it } from 'vitest';
import demo from '../config/facility.demo.json';
import unconfigured from '../config/facility.unconfigured.json';
import { validateFacility } from '../src/facility/validate';
import { buildSwimGraph, chooseParticipants, createRng, spawnFish, stepFish } from '../src/aquarium/swim';
import { pointInPolygon } from '../src/facility/geometry';
import type { FacilityPortal, FacilityZone } from '../contracts/facility';

const clone = <T>(v: T): T => structuredClone(v);

describe('施設設定の検証', () => {
  it('同梱の未設定・デモ設定は、それぞれの用途でだけ受け付ける', () => {
    expect(validateFacility(unconfigured, 'production').ok).toBe(true);
    expect(validateFacility(demo, 'explicit-demo').ok).toBe(true);
    const asProd = validateFacility(demo, 'production');
    expect(asProd.ok).toBe(false);
    expect(asProd.issues.map((i) => i.code)).toContain('demo-in-production');
    expect(validateFacility(unconfigured, 'explicit-demo').issues.map((i) => i.code)).toContain('not-demo');
  });

  it('自己交差・壁にない開口・基準距離の不一致・未知の参照を検出する', () => {
    const bad = clone(demo) as any;
    bad.zones[0].polygonXZ = [{ x: 0, z: 0 }, { x: 4, z: 4 }, { x: 4, z: 0 }, { x: 0, z: 4 }];
    bad.portals[0].startXZ = { x: 3, z: 1.3 };
    bad.alignment.baselineDistanceMeters = 2.5;
    bad.alignment.checkLandmarkIds = ['nope'];
    const codes = validateFacility(bad, 'explicit-demo').issues.map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(['self-intersecting', 'portal-not-on-boundary', 'distance-mismatch', 'unknown-landmark']));
  });

  it('A/Bの床高違い、部屋外の基準点、デモで measured を名乗る基準を検出する', () => {
    const bad = clone(demo) as any;
    bad.landmarks[1].position.y = 0.3;
    bad.landmarks[2].position = { x: 6, y: 0, z: 3 };
    bad.alignment.distanceSource = 'measured';
    const codes = validateFacility(bad, 'explicit-demo').issues.map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(['not-same-floor', 'not-on-floor', 'outside-zone', 'source-mismatch']));
  });

  it('未設定の施設に座標が混入していれば拒否する', () => {
    const bad = clone(unconfigured) as any;
    bad.zones = clone(demo.zones);
    expect(validateFacility(bad, 'production').issues.map((i) => i.code)).toContain('unconfigured-has-data');
  });
});

describe('館内座標での遊泳', () => {
  const zones = demo.zones as unknown as FacilityZone[];
  const portals = demo.portals as unknown as FacilityPortal[];
  const graph = buildSwimGraph(zones, portals);

  it('同じ魚が開口部を通って部屋間を連続移動し、壁を通らない', () => {
    const fish = spawnFish(graph, 'artwork-1', 42);
    const visited = new Set<string>([fish.zoneId]);
    let prev = fish.position;
    let crossedThroughPortal = 0;
    for (let i = 0; i < 20000; i++) {
      const prevZone = fish.zoneId;
      stepFish(graph, fish, 1 / 30);
      const step = Math.hypot(fish.position.x - prev.x, fish.position.y - prev.y, fish.position.z - prev.z);
      expect(step).toBeLessThanOrEqual(0.25 / 30 + 1e-9); // 瞬間移動しない
      const inSomeZone = zones.some((z) => pointInPolygon({ x: fish.position.x, z: fish.position.z }, z.polygonXZ));
      expect(inSomeZone).toBe(true);
      // x=4 の壁を越えるのは開口 z∈[1.3,2.7] の範囲だけ
      if ((prev.x - 4) * (fish.position.x - 4) < 0 || (fish.zoneId !== prevZone)) {
        const zAt = fish.position.z;
        expect(zAt).toBeGreaterThanOrEqual(1.3 - 1e-6);
        expect(zAt).toBeLessThanOrEqual(2.7 + 1e-6);
        crossedThroughPortal++;
      }
      // 高さは部屋の遊泳範囲内
      expect(fish.position.y).toBeGreaterThanOrEqual(0.7 - 1e-9);
      expect(fish.position.y).toBeLessThanOrEqual(1.7 + 1e-9);
      visited.add(fish.zoneId);
      prev = fish.position;
    }
    expect(visited).toEqual(new Set(['demo-a', 'demo-b']));
    expect(crossedThroughPortal).toBeGreaterThan(0);
  });

  it('長い中断後の巨大な時間刻みでも飛び越えない（上限付き）', () => {
    const fish = spawnFish(graph, 'artwork-2', 7);
    const before = fish.position;
    stepFish(graph, fish, 3600);
    const moved = Math.hypot(fish.position.x - before.x, fish.position.y - before.y, fish.position.z - before.z);
    expect(moved).toBeLessThanOrEqual(0.25 * 0.1 + 1e-9);
  });

  it('遊泳はカメラ位置を入力に取らず、同じシードなら同じ経路（視界外でも状態が連続）', () => {
    const a = spawnFish(graph, 'x', 1);
    const b = spawnFish(graph, 'x', 1);
    for (let i = 0; i < 500; i++) {
      stepFish(graph, a, 1 / 30);
      stepFish(graph, b, 1 / 30);
    }
    expect(a.position).toEqual(b.position);
  });

  it('選択した魚は上限を超えても参加させ、非選択は上限まで', () => {
    const ids = Array.from({ length: 50 }, (_, i) => `id${i}`);
    const p = chooseParticipants(ids, ['id49', 'hidden-but-selected'], 10, createRng(3));
    expect(p).toContain('id49');
    expect(p).toContain('hidden-but-selected');
    expect(p).toHaveLength(10);
    expect(chooseParticipants(ids, [], 20, createRng(3))).toHaveLength(20);
  });
});

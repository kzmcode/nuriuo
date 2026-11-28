import { describe, expect, it } from 'vitest';
import { PROVISIONAL_ANCHORED_SETTINGS as S, anchorAlignment, anchoredSpawnZone, anchoredZone, distanceOpacity } from '../src/aquarium/anchored';
import { buildSwimGraph, spawnFish, stepFish } from '../src/aquarium/swim';
import { ArSessionModel } from '../src/ar/session-model';
import { transformPoint, vec3 } from '../src/math/vec';
import { pointInPolygon } from '../src/facility/geometry';

describe('端末基準の簡易モード', () => {
  it('範囲は開始時の端末位置に固定され、床は端末の高さから想定値を引く（床タップがあればその高さ）', () => {
    const dev = vec3(3, 1.5, -2);
    const a = anchorAlignment({ worldEpoch: 'e1', devicePositionWorld: dev, floorWorldY: null, settings: S, revision: 1, monotonicMs: 0 });
    const origin = transformPoint(a.worldFromBuilding, vec3(0, 0, 0));
    expect(origin).toEqual(vec3(3, 1.5 - S.assumedDeviceHeightMeters, -2));
    const b = anchorAlignment({ worldEpoch: 'e1', devicePositionWorld: dev, floorWorldY: 0.05, settings: S, revision: 2, monotonicMs: 0 });
    expect(transformPoint(b.worldFromBuilding, vec3(0, 0, 0)).y).toBe(0.05);
  });

  it('遊泳範囲は端末が動いても変わらない（変換は開始時の値のまま。端末位置は入力に取らない）', () => {
    const zone = anchoredZone(S);
    const graph = buildSwimGraph([zone], []);
    const fish = spawnFish(graph, 'art', 9);
    for (let i = 0; i < 30 * 600; i++) {
      stepFish(graph, fish, 1 / 30);
      expect(pointInPolygon({ x: fish.position.x, z: fish.position.z }, zone.polygonXZ)).toBe(true);
      expect(fish.position.y).toBeGreaterThanOrEqual(S.swimHeight.min - 1e-9);
      expect(fish.position.y).toBeLessThanOrEqual(S.swimHeight.max + 1e-9);
    }
  });

  it('開始時は表示距離の内側に置き、その後は遊泳範囲全体を泳ぐ', () => {
    const zone = anchoredZone(S);
    const graph = buildSwimGraph([zone], []);
    const spawn = anchoredSpawnZone(S);
    let maxR = 0;
    for (let k = 0; k < 50; k++) {
      const fish = spawnFish(graph, `a${k}`, 3, undefined, { zoneId: zone.id, area: spawn });
      expect(Math.hypot(fish.position.x, fish.position.z)).toBeLessThanOrEqual(S.visibleDistanceMeters * 0.6 + 1e-9);
      for (let i = 0; i < 30 * 120; i++) stepFish(graph, fish, 1 / 30);
      maxR = Math.max(maxR, Math.hypot(fish.position.x, fish.position.z));
    }
    expect(maxR).toBeGreaterThan(S.visibleDistanceMeters * 0.6);
  });

  it('距離による表示: 近くは不透明、表示距離の手前で薄くなり、遠く・近すぎるものは非表示', () => {
    const cam = vec3(0, 1.2, 0);
    const at = (x: number) => distanceOpacity(vec3(x, 1.0, 0), cam, S);
    expect(at(2)).toBe(1);
    expect(at(S.visibleDistanceMeters - S.fadeMeters / 2)).toBeCloseTo(0.5, 6);
    expect(at(S.visibleDistanceMeters)).toBe(0);
    expect(at(S.visibleDistanceMeters + 3)).toBe(0);
    expect(distanceOpacity(vec3(0.1, 1.2, 0), cam, S)).toBe(0);
  });

  it('追跡リセットで新しい世代になると、前のアンカーでは描画しない', () => {
    const s = new ArSessionModel('absolute', 'n');
    const e1 = s.beginStart();
    s.engineRunning();
    s.observeTracking('normal', null);
    const area = { id: 'session-anchored', revision: 1 };
    expect(s.acceptAlignment(anchorAlignment({ worldEpoch: e1, devicePositionWorld: vec3(0, 1.2, 0), floorWorldY: null, settings: S, revision: 1, monotonicMs: 0 }))).toBe(true);
    expect(s.canRenderFish(area)).toBe(true);
    s.resetTracking('staff-reset');
    s.observeTracking('normal', null);
    expect(s.canRenderFish(area)).toBe(false);
    // 置き直し（revision 2）の後は、古い revision の範囲として扱わない
    const e2 = s.snapshot.worldEpoch!;
    s.acceptAlignment(anchorAlignment({ worldEpoch: e2, devicePositionWorld: vec3(5, 1.2, 0), floorWorldY: null, settings: S, revision: 2, monotonicMs: 0 }));
    expect(s.canRenderFish(area)).toBe(false);
    expect(s.canRenderFish({ id: 'session-anchored', revision: 2 })).toBe(true);
  });
});

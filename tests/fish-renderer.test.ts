import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { ArtworkRecord } from '../contracts/model';
import type { FishSwimState } from '../src/aquarium/swim';
import { FishRenderer } from '../src/rendering/fish-renderer';

const art = (id: string, n: number) =>
  ({ artworkId: id, displayNumber: n, texture: { width: 200, height: 100 } }) as unknown as ArtworkRecord;
const state = (id: string, x: number, z: number) =>
  ({ artworkId: id, zoneId: 'z', position: { x, y: 1, z }, heading: 0, path: [], elapsed: 0, rng: Math.random }) as FishSwimState;

describe('探す手がかり（いちばん近い魚）', () => {
  it('表示中の魚だけから、いちばん近い魚の位置を返す。距離で隠れた魚は選ばない', async () => {
    const root = new THREE.Group();
    const r = new FishRenderer(root, async () => ({ close() {} }) as unknown as ImageBitmap);
    r.sync([{ artwork: art('near', 1), template: null }, { artwork: art('far', 2), template: null }, { artwork: art('hidden', 3), template: null }]);
    await new Promise((res) => setTimeout(res, 0)); // テクスチャ読み込み完了を待つ
    const states = new Map([
      ['near', state('near', 1, 0)],
      ['far', state('far', 4, 0)],
      ['hidden', state('hidden', 0.5, 0)],
    ]);
    r.update(states, 0, false, (p) => (p.x === 0.5 ? 0 : 1)); // hidden は不透明度0（非表示）
    expect(r.nearestShown(new THREE.Vector3(0, 1, 0))?.toArray()).toEqual([1, 1, 0]);
    r.update(states, 0, false, () => 0);
    expect(r.nearestShown(new THREE.Vector3(0, 1, 0))).toBeNull();
    r.dispose();
  });
});

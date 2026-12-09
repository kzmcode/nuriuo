/**
 * 探索1回ぶんの水族館（論理集合・遊泳状態・描画）。作品データ・遊泳状態・AR座標を分離する。
 * 遊泳状態は保存しない（再起動で魚の居場所が変わってよい: C12）。
 */
import type * as THREE from 'three';
import type { FacilityConfig, FacilityPortal, FacilityZone } from '../../contracts/facility';
import type { Vec3 } from '../math/vec';
import type { ArtworkRecord } from '../../contracts/model';
import appConfig from '../../config/app.config.example.json';
import { FishRenderer, bitmapFromBlob, type FishVisual } from '../rendering/fish-renderer';
import type { Repository } from '../storage/repository';
import { parseTemplateDefinition, type RegistrableTemplate } from '../templates/templates';
import { type FishSwimState, type SwimGraph, buildSwimGraph, chooseParticipants, createRng, spawnFish, stepFish } from './swim';

/** 同時に泳がせる魚の数（暫定 20、docs/11 P09）。選択した魚はこれを超えても入れる。 */
export const PROVISIONAL_VISIBLE_FISH_LIMIT = appConfig.performanceProposals.initialVisibleFishLimit;

export interface AquariumStats {
  readonly storedArtworks: number;
  readonly logicalFish: number;
  readonly meshes: number;
  readonly textures: number;
  /** 直前のフレームで実際に見せた魚の数（距離による非表示を除いた数）。 */
  readonly shown: number;
  /** 台紙定義が端末にないため泳がせられない作品（別版で代用しない）。 */
  readonly missingTemplate: number;
}

export class Aquarium {
  private constructor(
    readonly graph: SwimGraph,
    readonly states: Map<string, FishSwimState>,
    private readonly renderer: FishRenderer,
    private readonly storedArtworks: number,
    private readonly missingTemplate: number,
  ) {}

  static async create(opts: {
    repo: Repository;
    /** 実測の施設設定、または端末基準モードの遊泳範囲（anchored.ts）。 */
    area: FacilityConfig | { readonly zones: readonly FacilityZone[]; readonly portals: readonly FacilityPortal[] };
    selected: readonly string[];
    root: THREE.Object3D;
    limit?: number;
    sessionSeed?: number;
    /** 最初の位置を選ぶ範囲（遊泳範囲の内側）。 */
    spawnIn?: { readonly zoneId: string; readonly area: FacilityZone };
  }): Promise<Aquarium> {
    const { repo, area } = opts;
    if ('status' in area && area.status === 'unconfigured') throw new Error('施設設定が未設定のため魚を館内に置けません');
    if (area.zones.length === 0) throw new Error('遊泳範囲がありません');
    const graph = buildSwimGraph(area.zones, area.portals);
    const records = (await repo.allArtworkRecords()).map((r) => r.artwork);
    const byId = new Map(records.map((a) => [a.artworkId, a]));
    const templates = new Map<string, RegistrableTemplate | null>();
    for (const t of await repo.allTemplateVersions()) templates.set(`${t.templateId}@${t.templateVersion}`, parseTemplateDefinition(t.definitionJson));
    const usable = (a: ArtworkRecord) => !!templates.get(`${a.templateId}@${a.templateVersion}`);
    const missingTemplate = records.filter((a) => !usable(a)).length;
    const visible = records.filter((a) => a.visibility === 'visible' && usable(a)).map((a) => a.artworkId);
    const selected = opts.selected.filter((id) => byId.has(id) && usable(byId.get(id)!));
    const seed = opts.sessionSeed ?? Math.floor(Math.random() * 2 ** 31);
    const ids = chooseParticipants(visible, selected, opts.limit ?? PROVISIONAL_VISIBLE_FISH_LIMIT, createRng(seed));
    const states = new Map<string, FishSwimState>();
    for (const id of ids) states.set(id, spawnFish(graph, id, seed, undefined, opts.spawnIn));
    const renderer = new FishRenderer(opts.root, async (a) => {
      const b = await repo.getBlob(a.texture.sha256);
      if (!b) throw new Error('画像がありません');
      return bitmapFromBlob(b.blob);
    });
    const visuals: FishVisual[] = ids.map((id) => {
      const a = byId.get(id)!;
      return { artwork: a, template: templates.get(`${a.templateId}@${a.templateVersion}`) ?? null };
    });
    renderer.sync(visuals);
    return new Aquarium(graph, states, renderer, records.length, missingTemplate);
  }

  /** 論理上の遊泳。視界の内外に関係なく全参加魚を進める。 */
  step(dtSeconds: number) {
    for (const s of this.states.values()) stepFish(this.graph, s, dtSeconds);
  }

  /** opacityOf を渡すと、魚ごとの不透明度（0で非表示）を決められる。位置は変えない。 */
  render(timeSeconds: number, animateTail: boolean, opacityOf?: (position: Vec3) => number) {
    this.renderer.update(this.states, timeSeconds, animateTail, opacityOf);
  }

  /** 表示中で point（館内座標）に最も近い魚の位置（館内座標）。探す手がかりの矢印に使う。 */
  nearestShown(point: THREE.Vector3): THREE.Vector3 | null {
    return this.renderer.nearestShown(point);
  }

  get shownCount(): number {
    return this.renderer.shownCount;
  }

  stats(): AquariumStats {
    return {
      storedArtworks: this.storedArtworks,
      logicalFish: this.states.size,
      meshes: this.renderer.meshCount,
      textures: this.renderer.textureCount,
      shown: this.renderer.shownCount,
      missingTemplate: this.missingTemplate,
    };
  }

  dispose() {
    this.renderer.dispose();
  }
}

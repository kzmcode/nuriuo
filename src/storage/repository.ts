/**
 * 作品の保存・一覧・表示状態。docs/04 §3〜4。
 * - 登録は1つの短い readwrite トランザクションで blobs / artworks / templateVersions / dataset.revision を確定する。
 * - complete を確認してから結果を返す。呼び出し側はこの戻り値を得てから「登録できたよ」を表示する。
 * - 同じ artworkId の再試行は重複を作らず、既存の確定結果を返す。
 */
import type { ArtworkRecord, DatasetRecord, ImageReference, StoredArtworkRecord } from '../../contracts/model';
import type { FacilityConfig } from '../../contracts/facility';
import { STORES, req, runTx } from './db';

export interface StoredDataset extends DatasetRecord {
  /** 次に割り当てる表示番号。作品の削除で戻さない。 */
  readonly nextDisplayNumber: number;
  readonly origin: 'initial' | { readonly restoredFromBackupIds: readonly string[]; readonly previousDatasetId: string };
}

export interface StoredBlob extends ImageReference {
  readonly blob: Blob;
}

/**
 * IndexedDB に実際に書く形。画像は Blob ではなく ArrayBuffer で持つ。
 * iOS Safari（特にホーム画面のPWA）では Blob の保存が「Error preparing Blob/File data to be stored in object store」等で
 * 失敗することがあるため。読み出し時に Blob へ戻す（getBlob）。以前の版で Blob のまま書いた行もそのまま読める。
 */
export interface BlobRow extends ImageReference {
  readonly bytes?: ArrayBuffer;
  readonly blob?: Blob;
}

/** トランザクションの外で呼ぶ（中で await すると自動確定してしまう）。 */
export async function toBlobRow(b: ImageReference & { readonly blob: Blob }): Promise<BlobRow> {
  const { blob, ...ref } = b;
  return { ...ref, bytes: await blob.arrayBuffer() };
}

function fromBlobRow(row: BlobRow | undefined): StoredBlob | undefined {
  if (!row) return undefined;
  if (row.blob) return row as StoredBlob;
  const { bytes, ...ref } = row;
  if (!bytes) return undefined;
  return { ...ref, blob: new Blob([bytes], { type: ref.mimeType }) };
}

export interface StoredTemplateVersion {
  readonly templateId: string;
  readonly templateVersion: string;
  readonly definitionSha256: string;
  /** 台紙定義の正規化JSON（UTF-8）。実行可能なコードを含めない。 */
  readonly definitionJson: string;
  readonly registeredAt: string;
}

export interface StoredFacilityConfig {
  readonly datasetId: string;
  readonly config: FacilityConfig;
  readonly savedAt: string;
}

export interface ArtworkDraft {
  readonly artworkId: string;
  readonly templateId: string;
  readonly templateVersion: string;
  readonly texture: StoredBlob;
  readonly thumbnail: StoredBlob;
  readonly template: { readonly definitionJson: string; readonly definitionSha256: string };
  readonly title?: string;
  readonly creatorLabel?: string;
}

export type SaveResult =
  | { readonly status: 'created'; readonly artwork: ArtworkRecord; readonly revision: number }
  | { readonly status: 'already-saved'; readonly artwork: ArtworkRecord; readonly revision: number };

export class ArtworkIdConflictError extends Error {
  constructor(id: string) {
    super(`作品ID ${id} は別の内容ですでに保存されています`);
    this.name = 'ArtworkIdConflictError';
  }
}
export class TemplateDefinitionConflictError extends Error {
  constructor(id: string, ver: string) {
    super(`台紙 ${id} v${ver} は異なる定義ですでに登録されています。同じ版のまま差し替えできません`);
    this.name = 'TemplateDefinitionConflictError';
  }
}
export class EditingLockedError extends Error {
  constructor(reason: string) {
    super(`${reason}のあいだは作品を追加・変更できません`);
    this.name = 'EditingLockedError';
  }
}

export interface RepositoryDeps {
  readonly now: () => Date;
  readonly uuid: () => string;
  /** 試験用の故障注入。指定段階で例外を投げるとトランザクションを中断する。 */
  readonly fault?: (stage: 'before-artwork-put' | 'before-commit') => void;
}

const defaultDeps: RepositoryDeps = {
  now: () => new Date(),
  uuid: () => crypto.randomUUID(),
};

export class Repository {
  private editLockReason: string | null = null;

  constructor(readonly db: IDBDatabase, private readonly deps: RepositoryDeps = defaultDeps) {}

  /** バックアップ・復元中は編集を止める（docs/04 §6, §7）。 */
  lockEditing(reason: string): () => void {
    if (this.editLockReason) throw new EditingLockedError(this.editLockReason);
    this.editLockReason = reason;
    return () => {
      if (this.editLockReason === reason) this.editLockReason = null;
    };
  }
  get editingLockedBy(): string | null {
    return this.editLockReason;
  }
  private assertEditable() {
    if (this.editLockReason) throw new EditingLockedError(this.editLockReason);
  }

  async getMeta<T>(key: string): Promise<T | undefined> {
    return runTx(this.db, [STORES.meta], 'readonly', async (tx) => {
      const r = await req(tx.objectStore(STORES.meta).get(key));
      return (r as { value: T } | undefined)?.value;
    });
  }

  async setMeta<T>(key: string, value: T): Promise<void> {
    if (key === 'activeDatasetId') throw new Error('activeDatasetId は専用の切替処理でだけ変更します');
    await runTx(this.db, [STORES.meta], 'readwrite', (tx) => {
      tx.objectStore(STORES.meta).put({ key, value });
    });
  }

  /** 有効なデータ集合を返す。初回起動時だけ空の集合と未設定の施設設定を作る。 */
  async ensureActiveDataset(initialFacility: FacilityConfig): Promise<StoredDataset> {
    return runTx(this.db, [STORES.meta, STORES.datasets, STORES.facilityConfigs], 'readwrite', async (tx) => {
      const meta = tx.objectStore(STORES.meta);
      const ptr = (await req(meta.get('activeDatasetId'))) as { value: string } | undefined;
      if (ptr) {
        const ds = (await req(tx.objectStore(STORES.datasets).get(ptr.value))) as StoredDataset | undefined;
        if (!ds) throw new Error('有効なデータ集合の記録が見つかりません。データを作り直さず、スタッフ診断で確認してください');
        return ds;
      }
      const now = this.deps.now().toISOString();
      const ds: StoredDataset = {
        schemaVersion: 1,
        datasetId: this.deps.uuid(),
        collectionId: this.deps.uuid(),
        revision: 0,
        createdAt: now,
        updatedAt: now,
        nextDisplayNumber: 1,
        origin: 'initial',
      };
      tx.objectStore(STORES.datasets).put(ds);
      tx.objectStore(STORES.facilityConfigs).put({ datasetId: ds.datasetId, config: initialFacility, savedAt: now } satisfies StoredFacilityConfig);
      meta.put({ key: 'activeDatasetId', value: ds.datasetId });
      return ds;
    });
  }

  async activeDataset(): Promise<StoredDataset> {
    return runTx(this.db, [STORES.meta, STORES.datasets], 'readonly', async (tx) => {
      const ptr = (await req(tx.objectStore(STORES.meta).get('activeDatasetId'))) as { value: string } | undefined;
      if (!ptr) throw new Error('有効なデータ集合がありません');
      const ds = (await req(tx.objectStore(STORES.datasets).get(ptr.value))) as StoredDataset | undefined;
      if (!ds) throw new Error('有効なデータ集合の記録が見つかりません');
      return ds;
    });
  }

  async saveArtwork(draft: ArtworkDraft): Promise<SaveResult> {
    this.assertEditable();
    // 重い処理（画像生成・hash・バイト列化）はトランザクションの前に済ませる。ここでは短いトランザクションのみ。
    const rows = await Promise.all([draft.texture, draft.thumbnail].map(toBlobRow));
    return runTx(
      this.db,
      [STORES.meta, STORES.datasets, STORES.artworks, STORES.blobs, STORES.templateVersions],
      'readwrite',
      async (tx) => {
        const ptr = (await req(tx.objectStore(STORES.meta).get('activeDatasetId'))) as { value: string } | undefined;
        if (!ptr) throw new Error('有効なデータ集合がありません');
        const dsStore = tx.objectStore(STORES.datasets);
        const ds = (await req(dsStore.get(ptr.value))) as StoredDataset;
        const artStore = tx.objectStore(STORES.artworks);
        const existing = (await req(artStore.get([ds.datasetId, draft.artworkId]))) as StoredArtworkRecord | undefined;
        if (existing) {
          const a = existing.artwork;
          const same =
            a.texture.sha256 === draft.texture.sha256 &&
            a.thumbnail.sha256 === draft.thumbnail.sha256 &&
            a.templateId === draft.templateId &&
            a.templateVersion === draft.templateVersion;
          if (!same) throw new ArtworkIdConflictError(draft.artworkId);
          return { status: 'already-saved', artwork: a, revision: ds.revision } as const;
        }

        const tvStore = tx.objectStore(STORES.templateVersions);
        const tv = (await req(tvStore.get([draft.templateId, draft.templateVersion]))) as StoredTemplateVersion | undefined;
        if (tv && tv.definitionSha256 !== draft.template.definitionSha256) {
          throw new TemplateDefinitionConflictError(draft.templateId, draft.templateVersion);
        }
        const now = this.deps.now().toISOString();
        if (!tv) {
          tvStore.put({
            templateId: draft.templateId,
            templateVersion: draft.templateVersion,
            definitionSha256: draft.template.definitionSha256,
            definitionJson: draft.template.definitionJson,
            registeredAt: now,
          } satisfies StoredTemplateVersion);
        }

        const blobStore = tx.objectStore(STORES.blobs);
        for (const row of rows) {
          const has = await req(blobStore.getKey(row.sha256));
          if (has === undefined) blobStore.put(row);
        }

        const artwork: ArtworkRecord = {
          artworkId: draft.artworkId,
          displayNumber: ds.nextDisplayNumber,
          templateId: draft.templateId,
          templateVersion: draft.templateVersion,
          createdAt: now,
          updatedAt: now,
          ...(draft.title ? { title: draft.title } : {}),
          ...(draft.creatorLabel ? { creatorLabel: draft.creatorLabel } : {}),
          visibility: 'visible',
          texture: imageRef(draft.texture),
          thumbnail: imageRef(draft.thumbnail),
        };
        this.deps.fault?.('before-artwork-put');
        artStore.put({ datasetId: ds.datasetId, artwork } satisfies StoredArtworkRecord);
        const revision = ds.revision + 1;
        dsStore.put({ ...ds, revision, updatedAt: now, nextDisplayNumber: ds.nextDisplayNumber + 1 } satisfies StoredDataset);
        this.deps.fault?.('before-commit');
        return { status: 'created', artwork, revision } as const;
      },
    );
  }

  /** 表示番号順にページ単位で読む。画像Blobは含めない（大量展開しない）。 */
  async listArtworks(opts: { afterDisplayNumber?: number; limit?: number; datasetId?: string } = {}): Promise<StoredArtworkRecord[]> {
    const ds = opts.datasetId ?? (await this.activeDataset()).datasetId;
    const limit = opts.limit ?? 60;
    return runTx(this.db, [STORES.artworks], 'readonly', (tx) => {
      const idx = tx.objectStore(STORES.artworks).index('byDatasetNumber');
      const range = IDBKeyRange.bound([ds, (opts.afterDisplayNumber ?? 0) + 1e-9], [ds, Number.MAX_SAFE_INTEGER]);
      const out: StoredArtworkRecord[] = [];
      return new Promise<StoredArtworkRecord[]>((resolve, reject) => {
        const c = idx.openCursor(range);
        c.onerror = () => reject(c.error);
        c.onsuccess = () => {
          const cur = c.result;
          if (!cur || out.length >= limit) return resolve(out);
          out.push(cur.value as StoredArtworkRecord);
          cur.continue();
        };
      });
    });
  }

  async allArtworkRecords(datasetId?: string): Promise<StoredArtworkRecord[]> {
    const ds = datasetId ?? (await this.activeDataset()).datasetId;
    return runTx(this.db, [STORES.artworks], 'readonly', (tx) =>
      req(tx.objectStore(STORES.artworks).index('byDataset').getAll(ds)) as Promise<StoredArtworkRecord[]>,
    );
  }

  async countArtworks(datasetId?: string): Promise<number> {
    const ds = datasetId ?? (await this.activeDataset()).datasetId;
    return runTx(this.db, [STORES.artworks], 'readonly', (tx) => req(tx.objectStore(STORES.artworks).index('byDataset').count(ds)));
  }

  async getArtwork(artworkId: string): Promise<ArtworkRecord | undefined> {
    const ds = (await this.activeDataset()).datasetId;
    return runTx(this.db, [STORES.artworks], 'readonly', async (tx) => {
      const r = (await req(tx.objectStore(STORES.artworks).get([ds, artworkId]))) as StoredArtworkRecord | undefined;
      return r?.artwork;
    });
  }

  async getBlob(sha256: string): Promise<StoredBlob | undefined> {
    return runTx(this.db, [STORES.blobs], 'readonly', async (tx) => fromBlobRow((await req(tx.objectStore(STORES.blobs).get(sha256))) as BlobRow | undefined));
  }

  async getTemplateVersion(id: string, ver: string): Promise<StoredTemplateVersion | undefined> {
    return runTx(this.db, [STORES.templateVersions], 'readonly', (tx) =>
      req(tx.objectStore(STORES.templateVersions).get([id, ver])) as Promise<StoredTemplateVersion | undefined>,
    );
  }

  async allTemplateVersions(): Promise<StoredTemplateVersion[]> {
    return runTx(this.db, [STORES.templateVersions], 'readonly', (tx) =>
      req(tx.objectStore(STORES.templateVersions).getAll()) as Promise<StoredTemplateVersion[]>,
    );
  }

  private async updateArtwork(artworkId: string, patch: (a: ArtworkRecord) => ArtworkRecord): Promise<ArtworkRecord> {
    this.assertEditable();
    return runTx(this.db, [STORES.meta, STORES.datasets, STORES.artworks], 'readwrite', async (tx) => {
      const ptr = (await req(tx.objectStore(STORES.meta).get('activeDatasetId'))) as { value: string };
      const ds = (await req(tx.objectStore(STORES.datasets).get(ptr.value))) as StoredDataset;
      const store = tx.objectStore(STORES.artworks);
      const rec = (await req(store.get([ds.datasetId, artworkId]))) as StoredArtworkRecord | undefined;
      if (!rec) throw new Error('作品が見つかりません');
      const now = this.deps.now().toISOString();
      const next = { ...patch(rec.artwork), updatedAt: now };
      store.put({ datasetId: ds.datasetId, artwork: next });
      tx.objectStore(STORES.datasets).put({ ...ds, revision: ds.revision + 1, updatedAt: now });
      return next;
    });
  }

  setVisibility(artworkId: string, visibility: 'visible' | 'hidden'): Promise<ArtworkRecord> {
    return this.updateArtwork(artworkId, (a) => ({ ...a, visibility }));
  }

  /**
   * スタッフが対象を確認したうえでの削除（F-11）。作品レコードだけを消し、Blobは残す
   * （旧データ集合や復元途中が参照し得るため。未参照Blobの整理は別操作）。
   */
  async deleteArtwork(artworkId: string, confirmDisplayNumber: number): Promise<void> {
    this.assertEditable();
    await runTx(this.db, [STORES.meta, STORES.datasets, STORES.artworks], 'readwrite', async (tx) => {
      const ptr = (await req(tx.objectStore(STORES.meta).get('activeDatasetId'))) as { value: string };
      const ds = (await req(tx.objectStore(STORES.datasets).get(ptr.value))) as StoredDataset;
      const store = tx.objectStore(STORES.artworks);
      const rec = (await req(store.get([ds.datasetId, artworkId]))) as StoredArtworkRecord | undefined;
      if (!rec) throw new Error('作品が見つかりません');
      if (rec.artwork.displayNumber !== confirmDisplayNumber) throw new Error('確認した作品番号と一致しません。削除を中止しました');
      store.delete([ds.datasetId, artworkId]);
      tx.objectStore(STORES.datasets).put({ ...ds, revision: ds.revision + 1, updatedAt: this.deps.now().toISOString() });
    });
  }

  async facilityConfig(datasetId?: string): Promise<StoredFacilityConfig | undefined> {
    const ds = datasetId ?? (await this.activeDataset()).datasetId;
    return runTx(this.db, [STORES.facilityConfigs], 'readonly', (tx) =>
      req(tx.objectStore(STORES.facilityConfigs).get(ds)) as Promise<StoredFacilityConfig | undefined>,
    );
  }

  /** 検証済みの実施設設定を保存する。デモ設定はここに保存しない（呼び出し側で validateFacility 済み）。 */
  async saveFacilityConfig(config: FacilityConfig): Promise<void> {
    this.assertEditable();
    if (config.purpose === 'synthetic-demo') throw new Error('架空デモ設定は施設設定として保存しません');
    await runTx(this.db, [STORES.meta, STORES.datasets, STORES.facilityConfigs], 'readwrite', async (tx) => {
      const ptr = (await req(tx.objectStore(STORES.meta).get('activeDatasetId'))) as { value: string };
      const ds = (await req(tx.objectStore(STORES.datasets).get(ptr.value))) as StoredDataset;
      const now = this.deps.now().toISOString();
      tx.objectStore(STORES.facilityConfigs).put({ datasetId: ds.datasetId, config, savedAt: now } satisfies StoredFacilityConfig);
      tx.objectStore(STORES.datasets).put({ ...ds, revision: ds.revision + 1, updatedAt: now });
    });
  }
}

export function imageRef(b: ImageReference): ImageReference {
  return { sha256: b.sha256, mimeType: b.mimeType, byteLength: b.byteLength, width: b.width, height: b.height };
}

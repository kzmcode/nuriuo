/**
 * バックアップZIPの書き出し。docs/04 §6。
 * - 開始時に revision を固定し、書き出し中は作品の追加・編集を止める。
 * - 画像は1件ずつ読み、デコードせず無圧縮（level 0）で格納する。
 * - 実データのSHA-256を確かめ、DB内の記録と違えば書き出しを失敗させる（壊れたコピーを作らない）。
 * - 最終ZIPは Blob として保持する。iOSでの容量・メモリ限界は実機計測が必要（docs/11 O15）。
 */
import { BlobReader, BlobWriter, Uint8ArrayReader, ZipWriter, configure } from '@zip.js/zip.js';
import type {
  ArtworkRecord,
  BackupArtworkDocumentV1,
  BackupFileEntry,
  BackupManifestV1,
  BackupReceipt,
  BackupTemplateReference,
  DatasetRecord,
} from '../../contracts/model';
import type { Repository, StoredDataset } from '../storage/repository';
import { sha256Hex, utf8 } from '../storage/hash';
import { BACKUP_FORMAT_VERSION, imagePath, templatePath } from './format';

configure({ useWebWorkers: false });

export interface ExportOptions {
  /** 1巻あたりの画像バイト数の目安。これを超えると分割する。暫定値（実機で決める）。 */
  readonly maxVolumeImageBytes?: number;
  readonly now?: () => Date;
  readonly uuid?: () => string;
  readonly onProgress?: (done: number, total: number) => void;
}

export interface ExportedVolume {
  readonly fileName: string;
  readonly blob: Blob;
  readonly manifest: BackupManifestV1;
}

export interface ExportResult {
  readonly volumes: readonly ExportedVolume[];
  readonly receipt: BackupReceipt;
  readonly artworkCount: number;
}

export const DEFAULT_MAX_VOLUME_IMAGE_BYTES = 400 * 1024 * 1024;

export function datasetRecordOf(ds: StoredDataset): DatasetRecord {
  return {
    schemaVersion: 1,
    datasetId: ds.datasetId,
    collectionId: ds.collectionId,
    revision: ds.revision,
    createdAt: ds.createdAt,
    updatedAt: ds.updatedAt,
  };
}

export async function exportBackup(repo: Repository, opts: ExportOptions = {}): Promise<ExportResult> {
  const now = opts.now ?? (() => new Date());
  const uuid = opts.uuid ?? (() => crypto.randomUUID());
  const unlock = repo.lockEditing('バックアップ作成');
  try {
    const ds = await repo.activeDataset();
    const records = (await repo.allArtworkRecords(ds.datasetId)).map((r) => r.artwork).sort((a, b) => a.displayNumber - b.displayNumber);
    const facility = await repo.facilityConfig(ds.datasetId);
    if (!facility) throw new Error('施設設定の記録がありません');
    const templates = await repo.allTemplateVersions();
    const templateByKey = new Map(templates.map((t) => [`${t.templateId}@${t.templateVersion}`, t]));

    // 巻の割り当て（作品を巻間で重複配分しない）。
    const max = opts.maxVolumeImageBytes ?? DEFAULT_MAX_VOLUME_IMAGE_BYTES;
    const volumesPlan: ArtworkRecord[][] = [[]];
    let current = 0;
    for (const a of records) {
      const size = a.texture.byteLength + a.thumbnail.byteLength;
      const last = volumesPlan[volumesPlan.length - 1]!;
      if (last.length > 0 && current + size > max) {
        volumesPlan.push([a]);
        current = size;
      } else {
        last.push(a);
        current += size;
      }
    }

    const groupId = volumesPlan.length > 1 ? uuid() : undefined;
    const createdAt = now().toISOString();
    const stamp = createdAt.slice(0, 10);
    const facilityBytes = utf8(JSON.stringify(facility.config, null, 2));
    const sourceDataset = datasetRecordOf(ds);
    const volumes: ExportedVolume[] = [];
    let done = 0;

    for (let vi = 0; vi < volumesPlan.length; vi++) {
      const arts = volumesPlan[vi]!;
      const backupId = uuid();
      const files: BackupFileEntry[] = [];
      const writer = new ZipWriter(new BlobWriter('application/zip'), { level: 0, useWebWorkers: false });
      const addBytes = async (path: string, kind: BackupFileEntry['kind'], bytes: Uint8Array) => {
        files.push({ path, kind, byteLength: bytes.byteLength, sha256: await sha256Hex(bytes) });
        await writer.add(path, new Uint8ArrayReader(bytes), { level: 0 });
      };

      const doc: BackupArtworkDocumentV1 = { schemaVersion: 1, sourceDataset, artworks: arts };
      await addBytes('artworks.json', 'artwork-records', utf8(JSON.stringify(doc, null, 2)));
      await addBytes('facility.json', 'facility-config', facilityBytes);

      const templateRefs: BackupTemplateReference[] = [];
      const usedTemplates = new Set(arts.map((a) => `${a.templateId}@${a.templateVersion}`));
      for (const key of [...usedTemplates].sort()) {
        const t = templateByKey.get(key);
        if (!t) continue; // 台紙定義がない作品も画像は書き出す（復元側で不足を表示）。
        templateRefs.push({ templateId: t.templateId, templateVersion: t.templateVersion, definitionSha256: t.definitionSha256 });
        const bytes = utf8(t.definitionJson);
        const sha = await sha256Hex(bytes);
        if (sha !== t.definitionSha256) throw new Error(`台紙 ${key} の定義が保存記録と一致しません（端末内データの破損の可能性）`);
        await addBytes(templatePath(t.templateId, t.templateVersion), 'template-definition', bytes);
      }

      const written = new Set<string>();
      for (const a of arts) {
        for (const ref of [a.texture, a.thumbnail]) {
          if (written.has(ref.sha256)) continue;
          const stored = await repo.getBlob(ref.sha256);
          if (!stored) throw new Error(`作品 ${a.displayNumber} の画像が端末内に見つかりません`);
          const actual = await sha256Hex(stored.blob);
          if (actual !== ref.sha256 || stored.blob.size !== ref.byteLength) {
            throw new Error(`作品 ${a.displayNumber} の画像が記録と一致しません（端末内データの破損の可能性）`);
          }
          const path = imagePath(ref);
          files.push({ path, kind: 'image', byteLength: ref.byteLength, sha256: ref.sha256 });
          await writer.add(path, new BlobReader(stored.blob), { level: 0 });
          written.add(ref.sha256);
        }
        opts.onProgress?.(++done, records.length);
      }

      const manifest: BackupManifestV1 = {
        application: 'nuriuo',
        formatVersion: BACKUP_FORMAT_VERSION,
        backupId,
        createdAt,
        sourceDatasetRevision: ds.revision,
        artworkCount: arts.length,
        files,
        templateReferences: templateRefs,
        ...(groupId ? { volume: { groupId, index: vi + 1, total: volumesPlan.length } } : {}),
      };
      await writer.add('manifest.json', new Uint8ArrayReader(utf8(JSON.stringify(manifest, null, 2))), { level: 0 });
      const blob = await writer.close();
      const suffix = groupId ? `-${vi + 1}of${volumesPlan.length}` : '';
      volumes.push({ fileName: `nuriuo-backup-${stamp}-${backupId.slice(0, 8)}${suffix}.zip`, blob, manifest });
    }

    const receipt: BackupReceipt = {
      backupId: volumes[0]!.manifest.backupId,
      ...(groupId ? { groupId } : {}),
      sourceDatasetRevision: ds.revision,
      generatedAt: createdAt,
    };
    return { volumes, receipt, artworkCount: records.length };
  } finally {
    unlock();
  }
}

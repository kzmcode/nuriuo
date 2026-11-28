/**
 * バックアップの検査・取込み計画・段階保存・確定。docs/04 §7。
 *
 * 1. readVolume: ZIP構造・パス・宣言・サイズ・hash・JSON・画像を検査（画像は1件ずつ読み、保持しない）。
 * 2. validateGroup: 分割巻の整合（全巻そろうまで確定しない）。
 * 3. planRestore: 追加・同一・競合、番号の再割当、台紙の有無・競合をプレビュー用に算出。
 * 4. applyRestore: 新しい datasetId へ段階保存し、最後の短いトランザクションで activeDatasetId を切り替える。
 *    途中で失敗・中断しても旧集合が有効なまま。中断ジョブは discardRestoreJob で片付けられる。
 */
import { BlobReader, Uint8ArrayWriter, ZipReader, configure, type Entry, type FileEntry } from '@zip.js/zip.js';
import type { ArtworkRecord, BackupArtworkDocumentV1, BackupManifestV1, ImageReference, StoredArtworkRecord } from '../../contracts/model';
import type { FacilityConfig } from '../../contracts/facility';
import { validateFacility } from '../facility/validate';
import { STORES, req, runTx } from '../storage/db';
import type { BlobRow, Repository, StoredDataset, StoredFacilityConfig, StoredTemplateVersion } from '../storage/repository';
import { sha256Hex } from '../storage/hash';
import {
  BackupValidationError,
  type BackupLimits,
  type Issue,
  PROVISIONAL_BACKUP_LIMITS,
  canonicalJson,
  imagePath,
  isSafeArchivePath,
  sameArtwork,
  templatePath,
  validateArtworkDocument,
  validateManifest,
} from './format';

configure({ useWebWorkers: false });

/** 画像として読み込めるかを確かめる（hash一致だけで形式を正常とみなさない）。 */
export type ImageProbe = (bytes: Uint8Array, mimeType: string) => Promise<{ width: number; height: number }>;

export interface ParsedVolume {
  readonly source: Blob;
  readonly fileLabel: string;
  readonly manifest: BackupManifestV1;
  readonly document: BackupArtworkDocumentV1;
  readonly facility: FacilityConfig;
  readonly facilitySha256: string;
  readonly templates: readonly StoredTemplateVersionInput[];
  /** 作品は画像がそろっているが、対応する台紙定義がバックアップにないもの（DATA-11）。 */
  readonly artworksMissingTemplate: readonly string[];
}

export interface StoredTemplateVersionInput {
  readonly templateId: string;
  readonly templateVersion: string;
  readonly definitionSha256: string;
  readonly definitionJson: string;
}

async function readEntryBytes(entry: FileEntry): Promise<Uint8Array> {
  return entry.getData(new Uint8ArrayWriter());
}

export async function readVolume(
  file: Blob,
  fileLabel: string,
  probe: ImageProbe,
  limits: BackupLimits = PROVISIONAL_BACKUP_LIMITS,
): Promise<ParsedVolume> {
  const issues: Issue[] = [];
  const fail = (code: string, message: string): never => {
    issues.push({ code, message });
    throw new BackupValidationError(issues);
  };
  let reader: ZipReader<Blob> | null = null;
  try {
    reader = new ZipReader(new BlobReader(file), { useWebWorkers: false });
    let entries: Entry[];
    try {
      entries = await reader.getEntries();
    } catch (e) {
      const msg = (e as Error).message;
      // zip.js は読み取り時点で危険なファイル名を拒否する。理由を取り違えないよう分けて示す。
      if (/unsafe filename/i.test(msg)) return fail('unsafe-path', '安全でないパス（親ディレクトリーへの遡り等）を含みます');
      return fail('not-zip', `ZIPとして読めません（${msg}）`);
    }
    if (entries.length > limits.maxEntries) fail('too-many-entries', `ファイル数が多すぎます（${entries.length}）`);
    const byPath = new Map<string, FileEntry>();
    let total = 0;
    for (const e of entries) {
      if (e.directory) continue;
      if (!isSafeArchivePath(e.filename)) fail('unsafe-path', `安全でないパスを含みます: ${e.filename}`);
      if (byPath.has(e.filename)) fail('duplicate-path', `同じパスが重複しています: ${e.filename}`);
      if (e.encrypted) fail('encrypted', '暗号化されたZIPには対応していません');
      total += e.uncompressedSize;
      if (e.uncompressedSize > limits.maxFileBytes) fail('file-too-large', `大きすぎるファイルがあります: ${e.filename}`);
      byPath.set(e.filename, e);
    }
    if (total > limits.maxTotalBytes) fail('too-large', '展開後の合計容量が上限を超えています');

    const manifestEntry = byPath.get('manifest.json') ?? fail('missing-manifest', 'manifest.json がありません');
    if (manifestEntry.uncompressedSize > limits.maxJsonBytes) fail('manifest-too-large', 'manifest.json が大きすぎます');
    let manifestRaw: unknown;
    try {
      manifestRaw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readEntryBytes(manifestEntry)));
    } catch {
      fail('manifest-invalid', 'manifest.json をJSONとして読めません');
    }
    const mv = validateManifest(manifestRaw);
    if (!mv.manifest) {
      issues.push(...mv.issues);
      throw new BackupValidationError(issues);
    }
    const manifest = mv.manifest;

    // 宣言と実体の一致（未宣言ファイル・欠落・サイズ違い）。
    const declared = new Map(manifest.files.map((f) => [f.path, f]));
    for (const p of byPath.keys()) {
      if (p !== 'manifest.json' && !declared.has(p)) issues.push({ code: 'undeclared-file', message: `宣言されていないファイルがあります: ${p}`, path: p });
    }
    for (const f of manifest.files) {
      const e = byPath.get(f.path);
      if (!e) issues.push({ code: 'missing-file', message: `ファイルが欠けています: ${f.path}`, path: f.path });
      else if (e.uncompressedSize !== f.byteLength) issues.push({ code: 'size-mismatch', message: `サイズが一致しません: ${f.path}`, path: f.path });
    }
    if (issues.length) throw new BackupValidationError(issues);

    // 内容の hash を1件ずつ確認（画像はここでデコード確認もし、保持しない）。
    const jsonFiles = new Map<string, Uint8Array>();
    for (const f of manifest.files) {
      const e = byPath.get(f.path)!;
      const bytes = await readEntryBytes(e);
      if ((await sha256Hex(bytes)) !== f.sha256) {
        issues.push({ code: 'hash-mismatch', message: `内容が壊れています: ${f.path}`, path: f.path });
        continue;
      }
      if (f.kind !== 'image') {
        if (bytes.byteLength > limits.maxJsonBytes) issues.push({ code: 'json-too-large', message: `大きすぎます: ${f.path}` });
        else jsonFiles.set(f.path, bytes);
      }
    }
    if (issues.length) throw new BackupValidationError(issues);

    const parseJson = (path: string): unknown => {
      try {
        return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(jsonFiles.get(path)!));
      } catch {
        return fail('json-invalid', `${path} をJSONとして読めません`);
      }
    };

    const dv = validateArtworkDocument(parseJson('artworks.json'));
    if (!dv.doc) {
      issues.push(...dv.issues);
      throw new BackupValidationError(issues);
    }
    const document = dv.doc;
    if (document.sourceDataset.revision !== manifest.sourceDatasetRevision) {
      issues.push({ code: 'revision-mismatch', message: 'artworks.json と manifest の revision が一致しません' });
    }
    if (document.artworks.length !== manifest.artworkCount) {
      issues.push({ code: 'count-mismatch', message: `作品数が一致しません（記録 ${document.artworks.length} / manifest ${manifest.artworkCount}）` });
    }

    const facilityRaw = parseJson('facility.json');
    const fv = validateFacility(facilityRaw, 'production');
    if (!fv.ok) issues.push({ code: 'facility-invalid', message: `施設設定が不正です: ${fv.issues.map((i) => i.message).join('、')}` });
    const facilitySha256 = manifest.files.find((f) => f.path === 'facility.json')!.sha256;

    // 画像参照の存在と、画像として読めること・寸法の一致。
    const checkedImages = new Set<string>();
    for (const a of document.artworks) {
      for (const ref of [a.texture, a.thumbnail]) {
        if (checkedImages.has(ref.sha256)) continue;
        checkedImages.add(ref.sha256);
        const path = imagePath(ref);
        const decl = declared.get(path);
        if (!decl || decl.kind !== 'image' || decl.sha256 !== ref.sha256 || decl.byteLength !== ref.byteLength) {
          issues.push({ code: 'missing-image', message: `作品 ${a.displayNumber} の画像がありません: ${path}`, path });
          continue;
        }
        if (ref.width > limits.maxImageDimension || ref.height > limits.maxImageDimension) {
          issues.push({ code: 'image-too-large', message: `作品 ${a.displayNumber} の画像寸法が大きすぎます` });
          continue;
        }
        try {
          const dim = await probe(await readEntryBytes(byPath.get(path)!), ref.mimeType);
          if (dim.width !== ref.width || dim.height !== ref.height) {
            issues.push({ code: 'image-dimension-mismatch', message: `作品 ${a.displayNumber} の画像寸法が記録と違います`, path });
          }
        } catch {
          issues.push({ code: 'image-undecodable', message: `作品 ${a.displayNumber} の画像を読み込めません`, path });
        }
      }
    }

    // 台紙定義。参照があればファイルとhashが一致すること。
    const templates: StoredTemplateVersionInput[] = [];
    const tkeys = new Set<string>();
    for (const t of manifest.templateReferences) {
      const path = templatePath(t.templateId, t.templateVersion);
      const decl = declared.get(path);
      if (!decl || decl.kind !== 'template-definition' || decl.sha256 !== t.definitionSha256) {
        issues.push({ code: 'template-missing', message: `台紙 ${t.templateId} v${t.templateVersion} の定義がないか一致しません` });
        continue;
      }
      templates.push({ ...t, definitionJson: new TextDecoder().decode(jsonFiles.get(path)!) });
      tkeys.add(`${t.templateId}@${t.templateVersion}`);
    }
    const artworksMissingTemplate = document.artworks
      .filter((a) => !tkeys.has(`${a.templateId}@${a.templateVersion}`))
      .map((a) => a.artworkId);

    if (issues.length) throw new BackupValidationError(issues);
    return { source: file, fileLabel, manifest, document, facility: fv.config!, facilitySha256, templates, artworksMissingTemplate };
  } finally {
    await reader?.close().catch(() => undefined);
  }
}

export interface ParsedGroup {
  readonly volumes: readonly ParsedVolume[];
  readonly groupId: string | null;
  readonly backupIds: readonly string[];
  readonly artworks: readonly { artwork: ArtworkRecord; volume: ParsedVolume }[];
  readonly facility: FacilityConfig;
  readonly templates: readonly StoredTemplateVersionInput[];
  readonly artworksMissingTemplate: readonly string[];
  readonly sourceDataset: BackupArtworkDocumentV1['sourceDataset'];
}

/** 全巻の整合。不足・重複・異なる操作の混在を拒否する。 */
export function validateGroup(volumes: readonly ParsedVolume[]): ParsedGroup {
  const issues: Issue[] = [];
  if (volumes.length === 0) throw new BackupValidationError([{ code: 'no-files', message: 'ファイルが選ばれていません' }]);
  const first = volumes[0]!;
  const vol = first.manifest.volume;
  if (!vol) {
    if (volumes.length > 1) issues.push({ code: 'mixed-backups', message: '分割されていないバックアップは1ファイルだけを選びます' });
  } else {
    const indices = new Set<number>();
    for (const v of volumes) {
      const m = v.manifest;
      if (!m.volume || m.volume.groupId !== vol.groupId || m.volume.total !== vol.total) {
        issues.push({ code: 'mixed-backups', message: `${v.fileLabel} は別のバックアップの巻です` });
        continue;
      }
      if (m.sourceDatasetRevision !== first.manifest.sourceDatasetRevision) issues.push({ code: 'mixed-revisions', message: '巻ごとに revision が違います' });
      if (canonicalJson(v.document.sourceDataset) !== canonicalJson(first.document.sourceDataset)) issues.push({ code: 'mixed-datasets', message: '巻ごとに元データ集合が違います' });
      if (v.facilitySha256 !== first.facilitySha256) issues.push({ code: 'mixed-facility', message: '巻ごとに施設設定が違います' });
      if (indices.has(m.volume.index)) issues.push({ code: 'duplicate-volume', message: `${m.volume.index}巻目が重複しています` });
      indices.add(m.volume.index);
    }
    const missing = [];
    for (let i = 1; i <= vol.total; i++) if (!indices.has(i)) missing.push(i);
    if (missing.length) issues.push({ code: 'missing-volume', message: `全${vol.total}巻のうち ${missing.join('、')} 巻目がありません。全巻そろうまで復元できません` });
  }
  const seen = new Map<string, ArtworkRecord>();
  const artworks: { artwork: ArtworkRecord; volume: ParsedVolume }[] = [];
  const templates = new Map<string, StoredTemplateVersionInput>();
  const missingTemplate = new Set<string>();
  for (const v of volumes) {
    for (const a of v.document.artworks) {
      if (seen.has(a.artworkId)) issues.push({ code: 'duplicate-across-volumes', message: `作品 ${a.artworkId} が複数の巻にあります` });
      seen.set(a.artworkId, a);
      artworks.push({ artwork: a, volume: v });
    }
    for (const t of v.templates) {
      const k = `${t.templateId}@${t.templateVersion}`;
      const prev = templates.get(k);
      if (prev && prev.definitionSha256 !== t.definitionSha256) issues.push({ code: 'template-conflict', message: `巻ごとに台紙 ${k} の定義が違います` });
      templates.set(k, t);
    }
    v.artworksMissingTemplate.forEach((id) => missingTemplate.add(id));
  }
  // 別の巻に台紙定義があれば不足扱いにしない。
  for (const id of [...missingTemplate]) {
    const a = seen.get(id)!;
    if (templates.has(`${a.templateId}@${a.templateVersion}`)) missingTemplate.delete(id);
  }
  if (issues.length) throw new BackupValidationError(issues);
  return {
    volumes,
    groupId: vol?.groupId ?? null,
    backupIds: volumes.map((v) => v.manifest.backupId),
    artworks,
    facility: first.facility,
    templates: [...templates.values()],
    artworksMissingTemplate: [...missingTemplate],
    sourceDataset: first.document.sourceDataset,
  };
}

export type PlanItem =
  | { readonly kind: 'new'; readonly incoming: ArtworkRecord; readonly assignedNumber: number }
  | { readonly kind: 'identical'; readonly incoming: ArtworkRecord; readonly existing: ArtworkRecord }
  | { readonly kind: 'conflict'; readonly incoming: ArtworkRecord; readonly existing: ArtworkRecord; readonly assignedNumberIfAdded: number };

export interface RestorePlan {
  readonly basedOnDatasetId: string;
  readonly basedOnRevision: number;
  readonly items: readonly PlanItem[];
  readonly counts: { readonly incoming: number; readonly new: number; readonly identical: number; readonly conflict: number; readonly existing: number; readonly renumbered: number };
  readonly templateStatus: readonly { templateId: string; templateVersion: string; status: 'already-present' | 'will-add' }[];
  readonly blockingIssues: readonly Issue[];
  readonly artworksMissingTemplate: readonly string[];
  readonly differentCollection: boolean;
  readonly facilityDiffers: boolean;
  /** 追加で必要になる画像バイト数（共有できるBlobを除く）。 */
  readonly additionalImageBytes: number;
  readonly period: { readonly from: string | null; readonly to: string | null };
}

export async function planRestore(repo: Repository, group: ParsedGroup): Promise<RestorePlan> {
  const ds = await repo.activeDataset();
  const existing = (await repo.allArtworkRecords(ds.datasetId)).map((r) => r.artwork);
  const byId = new Map(existing.map((a) => [a.artworkId, a]));
  const existingNumbers = new Set(existing.map((a) => a.displayNumber));
  const sorted = [...group.artworks].sort((a, b) => a.artwork.displayNumber - b.artwork.displayNumber);
  // 再割当は既存・取込みのどの番号より後ろから振る（後の登録と衝突させない）。
  let next = Math.max(ds.nextDisplayNumber, ...existing.map((a) => a.displayNumber + 1), ...sorted.map((x) => x.artwork.displayNumber + 1), 1);
  const items: PlanItem[] = [];
  let renumbered = 0;
  const claimed = new Set<number>();
  for (const { artwork } of sorted) {
    const ex = byId.get(artwork.artworkId);
    if (!ex) {
      // 新規作品は元の番号を優先し、衝突時だけ再割当する（元UUIDは保持）。
      let n = artwork.displayNumber;
      if (existingNumbers.has(n) || claimed.has(n)) {
        n = next++;
        renumbered++;
      }
      claimed.add(n);
      items.push({ kind: 'new', incoming: artwork, assignedNumber: n });
    } else if (sameArtwork(ex, artwork)) {
      items.push({ kind: 'identical', incoming: artwork, existing: ex });
    } else {
      items.push({ kind: 'conflict', incoming: artwork, existing: ex, assignedNumberIfAdded: next++ });
    }
  }

  const blockingIssues: Issue[] = [];
  const templateStatus: RestorePlan['templateStatus'][number][] = [];
  for (const t of group.templates) {
    const have = await repo.getTemplateVersion(t.templateId, t.templateVersion);
    if (!have) templateStatus.push({ templateId: t.templateId, templateVersion: t.templateVersion, status: 'will-add' });
    else if (have.definitionSha256 === t.definitionSha256) templateStatus.push({ templateId: t.templateId, templateVersion: t.templateVersion, status: 'already-present' });
    else blockingIssues.push({ code: 'template-conflict', message: `台紙 ${t.templateId} v${t.templateVersion} の定義が端末内のものと違います。同じ版のまま差し替えできません` });
  }

  let additionalImageBytes = 0;
  const counted = new Set<string>();
  for (const it of items) {
    if (it.kind === 'identical') continue;
    for (const ref of [it.incoming.texture, it.incoming.thumbnail]) {
      if (counted.has(ref.sha256)) continue;
      counted.add(ref.sha256);
      if (!(await repo.getBlob(ref.sha256))) additionalImageBytes += ref.byteLength;
    }
  }
  const current = await repo.facilityConfig(ds.datasetId);
  const dates = group.artworks.map((a) => a.artwork.createdAt).sort();
  return {
    basedOnDatasetId: ds.datasetId,
    basedOnRevision: ds.revision,
    items,
    counts: {
      incoming: items.length,
      new: items.filter((i) => i.kind === 'new').length,
      identical: items.filter((i) => i.kind === 'identical').length,
      conflict: items.filter((i) => i.kind === 'conflict').length,
      existing: existing.length,
      renumbered,
    },
    templateStatus,
    blockingIssues,
    artworksMissingTemplate: group.artworksMissingTemplate,
    differentCollection: group.sourceDataset.collectionId !== ds.collectionId,
    facilityDiffers: !current || canonicalJson(current.config) !== canonicalJson(group.facility),
    additionalImageBytes,
    period: { from: dates[0] ?? null, to: dates.at(-1) ?? null },
  };
}

export interface RestoreDecisions {
  /** 競合ごとの扱い。既定は「既存を残す」。日付の新しさで自動上書きしない。 */
  readonly conflicts: ReadonlyMap<string, 'keep-existing' | 'add-as-new'>;
  readonly facility: 'keep-current' | 'use-backup';
}

export interface RestoreJob {
  readonly jobId: string;
  readonly kind: 'restore';
  state: 'staging' | 'committed' | 'discarded';
  readonly createdAt: string;
  updatedAt: string;
  readonly previousDatasetId: string;
  readonly previousRevision: number;
  readonly stagingDatasetId: string;
  readonly backupIds: readonly string[];
  readonly expectedArtworkCount: number;
  /** add-as-new で新しいIDを付けた作品の対応（復元元IDの履歴）。 */
  readonly idMap: Record<string, string>;
  progress: number;
}

export interface ApplyOptions {
  readonly now?: () => Date;
  readonly uuid?: () => string;
  readonly chunkSize?: number;
  readonly onProgress?: (done: number, total: number) => void;
  /** 試験用の故障注入（段階保存の途中で例外）。 */
  readonly fault?: (stage: 'after-copy' | 'after-image' | 'before-switch', index: number) => void;
}

export class RestoreConflictError extends Error {}

export async function applyRestore(
  repo: Repository,
  group: ParsedGroup,
  plan: RestorePlan,
  decisions: RestoreDecisions,
  opts: ApplyOptions = {},
): Promise<{ datasetId: string; jobId: string; artworkCount: number }> {
  if (plan.blockingIssues.length) throw new BackupValidationError(plan.blockingIssues);
  const now = opts.now ?? (() => new Date());
  const uuid = opts.uuid ?? (() => crypto.randomUUID());
  const chunk = opts.chunkSize ?? 100;
  const db = repo.db;
  const unlock = repo.lockEditing('復元');
  try {
    const prev = await repo.activeDataset();
    if (prev.datasetId !== plan.basedOnDatasetId || prev.revision !== plan.basedOnRevision) {
      throw new RestoreConflictError('プレビュー後に作品が変更されました。もう一度確認してください');
    }
    const existingRecords = await repo.allArtworkRecords(prev.datasetId);
    const stagingId = uuid();
    const ts = () => now().toISOString();

    // 取り込む作品を確定（IDと番号）
    const idMap: Record<string, string> = {};
    const toAdd: { record: ArtworkRecord; source: ParsedVolume }[] = [];
    const volumeOf = new Map(group.artworks.map((x) => [x.artwork.artworkId, x.volume]));
    for (const it of plan.items) {
      if (it.kind === 'new') toAdd.push({ record: { ...it.incoming, displayNumber: it.assignedNumber }, source: volumeOf.get(it.incoming.artworkId)! });
      if (it.kind === 'conflict' && decisions.conflicts.get(it.incoming.artworkId) === 'add-as-new') {
        const newId = uuid();
        idMap[newId] = it.incoming.artworkId;
        toAdd.push({ record: { ...it.incoming, artworkId: newId, displayNumber: it.assignedNumberIfAdded }, source: volumeOf.get(it.incoming.artworkId)! });
      }
    }
    const expected = existingRecords.length + toAdd.length;
    const job: RestoreJob = {
      jobId: uuid(),
      kind: 'restore',
      state: 'staging',
      createdAt: ts(),
      updatedAt: ts(),
      previousDatasetId: prev.datasetId,
      previousRevision: prev.revision,
      stagingDatasetId: stagingId,
      backupIds: group.backupIds,
      expectedArtworkCount: expected,
      idMap,
      progress: 0,
    };
    const staging: StoredDataset = {
      schemaVersion: 1,
      datasetId: stagingId,
      collectionId: prev.collectionId,
      revision: prev.revision,
      createdAt: ts(),
      updatedAt: ts(),
      nextDisplayNumber: Math.max(prev.nextDisplayNumber, ...toAdd.map((a) => a.record.displayNumber + 1), 1),
      origin: { restoredFromBackupIds: group.backupIds, previousDatasetId: prev.datasetId },
    };
    await runTx(db, [STORES.jobs, STORES.datasets, STORES.facilityConfigs], 'readwrite', async (tx) => {
      tx.objectStore(STORES.jobs).put(job);
      tx.objectStore(STORES.datasets).put(staging);
      const cur = (await req(tx.objectStore(STORES.facilityConfigs).get(prev.datasetId))) as StoredFacilityConfig | undefined;
      const config = decisions.facility === 'use-backup' || !cur ? group.facility : cur.config;
      tx.objectStore(STORES.facilityConfigs).put({ datasetId: stagingId, config, savedAt: ts() } satisfies StoredFacilityConfig);
    });

    const total = existingRecords.length + toAdd.length;
    let done = 0;
    // 1) 既存作品のメタデータを新集合へコピー（Blobは共有）
    for (let i = 0; i < existingRecords.length; i += chunk) {
      const slice = existingRecords.slice(i, i + chunk);
      await runTx(db, [STORES.artworks], 'readwrite', (tx) => {
        for (const r of slice) tx.objectStore(STORES.artworks).put({ datasetId: stagingId, artwork: r.artwork } satisfies StoredArtworkRecord);
      });
      done += slice.length;
      opts.onProgress?.(done, total);
      opts.fault?.('after-copy', i);
    }

    // 2) 復元作品。画像はZIPから1件ずつ読み直し、hashを再確認してから書く。
    const readers = new Map<ParsedVolume, Promise<Map<string, FileEntry>>>();
    const entriesOf = (v: ParsedVolume) => {
      let p = readers.get(v);
      if (!p) {
        p = new ZipReader(new BlobReader(v.source), { useWebWorkers: false })
          .getEntries()
          .then((es) => new Map(es.filter((e): e is FileEntry => !e.directory).map((e) => [e.filename, e])));
        readers.set(v, p);
      }
      return p;
    };
    for (let i = 0; i < toAdd.length; i++) {
      const { record, source } = toAdd[i]!;
      const blobs: BlobRow[] = [];
      for (const ref of [record.texture, record.thumbnail]) {
        if (await repo.getBlob(ref.sha256)) continue;
        const entry = (await entriesOf(source)).get(imagePath(ref));
        if (!entry) throw new Error(`画像が見つかりません: ${imagePath(ref)}`);
        const bytes = await entry.getData(new Uint8ArrayWriter());
        if ((await sha256Hex(bytes)) !== ref.sha256) throw new Error(`画像の内容が検査時と違います: ${imagePath(ref)}`);
        // 保存形式は登録時と同じ ArrayBuffer（repository.ts BlobRow）。
        blobs.push({ ...ref, bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer });
      }
      await runTx(db, [STORES.blobs, STORES.artworks, STORES.jobs], 'readwrite', (tx) => {
        for (const b of blobs) tx.objectStore(STORES.blobs).put(b);
        tx.objectStore(STORES.artworks).put({ datasetId: stagingId, artwork: record } satisfies StoredArtworkRecord);
        job.progress = i + 1;
        job.updatedAt = ts();
        tx.objectStore(STORES.jobs).put(job);
      });
      opts.onProgress?.(++done, total);
      opts.fault?.('after-image', i);
    }

    // 3) 台紙定義（未登録のものだけ）
    await runTx(db, [STORES.templateVersions], 'readwrite', async (tx) => {
      const store = tx.objectStore(STORES.templateVersions);
      for (const t of group.templates) {
        const have = (await req(store.get([t.templateId, t.templateVersion]))) as StoredTemplateVersion | undefined;
        if (have && have.definitionSha256 !== t.definitionSha256) throw new BackupValidationError([{ code: 'template-conflict', message: `台紙 ${t.templateId} v${t.templateVersion} の定義が違います` }]);
        if (!have) store.put({ ...t, registeredAt: ts() } satisfies StoredTemplateVersion);
      }
    });
    opts.fault?.('before-switch', 0);

    // 4) 確定：短いトランザクションで件数を検査し、有効集合を切り替える。
    await runTx(db, [STORES.meta, STORES.datasets, STORES.artworks, STORES.jobs], 'readwrite', async (tx) => {
      const ptr = (await req(tx.objectStore(STORES.meta).get('activeDatasetId'))) as { value: string };
      if (ptr.value !== prev.datasetId) throw new RestoreConflictError('復元中に有効なデータ集合が変わりました');
      const curPrev = (await req(tx.objectStore(STORES.datasets).get(prev.datasetId))) as StoredDataset;
      if (curPrev.revision !== prev.revision) throw new RestoreConflictError('復元中に作品が変更されました');
      const count = await req(tx.objectStore(STORES.artworks).index('byDataset').count(stagingId));
      if (count !== expected) throw new Error(`段階保存の件数が一致しません（${count} / ${expected}）`);
      const t = ts();
      tx.objectStore(STORES.datasets).put({ ...staging, revision: prev.revision + 1, updatedAt: t } satisfies StoredDataset);
      tx.objectStore(STORES.meta).put({ key: 'activeDatasetId', value: stagingId });
      tx.objectStore(STORES.jobs).put({ ...job, state: 'committed', updatedAt: t });
    });
    return { datasetId: stagingId, jobId: job.jobId, artworkCount: expected };
  } finally {
    unlock();
  }
}

export async function listRestoreJobs(repo: Repository): Promise<RestoreJob[]> {
  return runTx(repo.db, [STORES.jobs], 'readonly', (tx) => req(tx.objectStore(STORES.jobs).getAll()) as Promise<RestoreJob[]>);
}

/**
 * 中断した復元ジョブを破棄する。段階保存先の作品記録だけを消し、有効集合・Blobには触れない。
 * 有効集合を指しているジョブ（確定済み）は破棄できない。
 */
export async function discardRestoreJob(repo: Repository, jobId: string): Promise<void> {
  const unlock = repo.lockEditing('復元ジョブの破棄');
  try {
    await runTx(repo.db, [STORES.meta, STORES.jobs, STORES.artworks, STORES.datasets, STORES.facilityConfigs], 'readwrite', async (tx) => {
      const job = (await req(tx.objectStore(STORES.jobs).get(jobId))) as RestoreJob | undefined;
      if (!job || job.state !== 'staging') throw new Error('破棄できる中断ジョブではありません');
      const ptr = (await req(tx.objectStore(STORES.meta).get('activeDatasetId'))) as { value: string };
      if (ptr.value === job.stagingDatasetId) throw new Error('有効なデータ集合は破棄できません');
      const keys = await req(tx.objectStore(STORES.artworks).index('byDataset').getAllKeys(job.stagingDatasetId));
      for (const k of keys) tx.objectStore(STORES.artworks).delete(k);
      tx.objectStore(STORES.datasets).delete(job.stagingDatasetId);
      tx.objectStore(STORES.facilityConfigs).delete(job.stagingDatasetId);
      tx.objectStore(STORES.jobs).put({ ...job, state: 'discarded', updatedAt: new Date().toISOString() });
    });
  } finally {
    unlock();
  }
}

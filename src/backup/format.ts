/**
 * バックアップ形式 v1 の検査。contracts/model.ts BackupManifestV1 と schemas/backup-manifest.schema.json に対応。
 * JSON Schema は構造の入口であり、ここでは構造＋相互関係（件数・参照・hash）を検査する。
 */
import type { ArtworkRecord, BackupArtworkDocumentV1, BackupFileKind, BackupManifestV1, DatasetRecord, ImageReference } from '../../contracts/model';

export const BACKUP_FORMAT_VERSION = 1;

/** 処理限界。説明できる設定値として置く（暫定。実機計測で見直す）。 */
export interface BackupLimits {
  readonly maxEntries: number;
  readonly maxTotalBytes: number;
  readonly maxFileBytes: number;
  readonly maxJsonBytes: number;
  readonly maxImageDimension: number;
}

export const PROVISIONAL_BACKUP_LIMITS: BackupLimits = {
  maxEntries: 50_000,
  maxTotalBytes: 2 * 1024 ** 3,
  maxFileBytes: 64 * 1024 ** 2,
  maxJsonBytes: 32 * 1024 ** 2,
  maxImageDimension: 4096,
};

export interface Issue {
  readonly code: string;
  readonly message: string;
  readonly path?: string;
}

export class BackupValidationError extends Error {
  constructor(readonly issues: readonly Issue[]) {
    super(`バックアップを取り込めません: ${issues.map((i) => i.message).join(' / ')}`);
    this.name = 'BackupValidationError';
  }
}

const SHA = /^[0-9a-f]{64}$/;
const KINDS: readonly BackupFileKind[] = ['artwork-records', 'facility-config', 'image', 'template-definition', 'template-asset'];
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNonNegInt = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isPosInt = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isDate = (v: unknown): v is string => typeof v === 'string' && !Number.isNaN(Date.parse(v));

/** ZIP内パスの安全性。絶対path・親への遡り・バックスラッシュ・空要素を拒否する。 */
export function isSafeArchivePath(p: string): boolean {
  if (!p || p.length > 512) return false;
  if (p.startsWith('/') || p.includes('\\') || p.includes('\0') || /^[a-zA-Z]:/.test(p)) return false;
  const parts = p.split('/');
  return parts.every((s) => s !== '' && s !== '.' && s !== '..');
}

export const imageExt = (mime: string) => (mime === 'image/webp' ? 'webp' : 'png');
export const imagePath = (ref: ImageReference) => `blobs/${ref.sha256}.${imageExt(ref.mimeType)}`;
export const templatePath = (id: string, ver: string) => `templates/${id}/${ver}/manifest.json`;

export function validateManifest(raw: unknown): { manifest: BackupManifestV1 | null; issues: Issue[] } {
  const issues: Issue[] = [];
  const add = (code: string, message: string, path?: string) => issues.push({ code, message, ...(path ? { path } : {}) });
  if (!isObj(raw)) return { manifest: null, issues: [{ code: 'manifest-invalid', message: 'manifest.json が不正です' }] };
  if (raw.application !== 'nuriuo') add('not-nuriuo', 'ぬりうおのバックアップではありません');
  if (raw.formatVersion !== BACKUP_FORMAT_VERSION) {
    add('unsupported-format', `対応していない形式版です（formatVersion=${String(raw.formatVersion)}）。新しい版のアプリで作られた可能性があります`);
    return { manifest: null, issues };
  }
  if (!isStr(raw.backupId)) add('manifest-invalid', 'backupId がありません');
  if (!isDate(raw.createdAt)) add('manifest-invalid', 'createdAt が不正です');
  if (!isNonNegInt(raw.sourceDatasetRevision)) add('manifest-invalid', 'sourceDatasetRevision が不正です');
  if (!isNonNegInt(raw.artworkCount)) add('manifest-invalid', 'artworkCount が不正です');
  if (!Array.isArray(raw.files)) add('manifest-invalid', 'files がありません');
  else {
    const seen = new Set<string>();
    raw.files.forEach((f, i) => {
      if (!isObj(f) || !isStr(f.path) || !KINDS.includes(f.kind as BackupFileKind) || !isNonNegInt(f.byteLength) || !isStr(f.sha256) || !SHA.test(f.sha256)) {
        return add('manifest-invalid', `files[${i}] が不正です`);
      }
      if (!isSafeArchivePath(f.path)) add('unsafe-path', `安全でないパスです: ${f.path}`, f.path);
      if (f.path === 'manifest.json') add('manifest-listed', 'manifest.json 自体は files に含めません');
      if (seen.has(f.path)) add('duplicate-path', `パスが重複しています: ${f.path}`, f.path);
      seen.add(f.path);
    });
    for (const required of ['artworks.json', 'facility.json']) {
      if (!seen.has(required)) add('missing-file', `${required} がありません`);
    }
  }
  if (!Array.isArray(raw.templateReferences)) add('manifest-invalid', 'templateReferences がありません');
  else
    raw.templateReferences.forEach((t, i) => {
      if (!isObj(t) || !isStr(t.templateId) || !isStr(t.templateVersion) || !isStr(t.definitionSha256) || !SHA.test(t.definitionSha256)) {
        add('manifest-invalid', `templateReferences[${i}] が不正です`);
      }
    });
  if (raw.volume !== undefined) {
    const v = raw.volume;
    if (!isObj(v) || !isStr(v.groupId) || !isPosInt(v.index) || !isPosInt(v.total) || (v.index as number) > (v.total as number)) {
      add('volume-invalid', 'volume（分割情報）が不正です');
    }
  }
  return { manifest: issues.length === 0 ? (raw as unknown as BackupManifestV1) : null, issues };
}

function validImageRef(v: unknown): v is ImageReference {
  return (
    isObj(v) &&
    isStr(v.sha256) &&
    SHA.test(v.sha256) &&
    (v.mimeType === 'image/png' || v.mimeType === 'image/webp') &&
    isNonNegInt(v.byteLength) &&
    isPosInt(v.width) &&
    isPosInt(v.height)
  );
}

export function validateDatasetRecord(v: unknown): v is DatasetRecord {
  return (
    isObj(v) &&
    v.schemaVersion === 1 &&
    isStr(v.datasetId) &&
    isStr(v.collectionId) &&
    isNonNegInt(v.revision) &&
    isDate(v.createdAt) &&
    isDate(v.updatedAt)
  );
}

export function validateArtworkRecord(v: unknown): v is ArtworkRecord {
  return (
    isObj(v) &&
    isStr(v.artworkId) &&
    isPosInt(v.displayNumber) &&
    isStr(v.templateId) &&
    isStr(v.templateVersion) &&
    isDate(v.createdAt) &&
    isDate(v.updatedAt) &&
    (v.title === undefined || typeof v.title === 'string') &&
    (v.creatorLabel === undefined || typeof v.creatorLabel === 'string') &&
    (v.visibility === 'visible' || v.visibility === 'hidden') &&
    validImageRef(v.texture) &&
    validImageRef(v.thumbnail)
  );
}

export function validateArtworkDocument(raw: unknown): { doc: BackupArtworkDocumentV1 | null; issues: Issue[] } {
  const issues: Issue[] = [];
  if (!isObj(raw) || raw.schemaVersion !== 1) return { doc: null, issues: [{ code: 'artworks-invalid', message: 'artworks.json の形式が不正です' }] };
  if (!validateDatasetRecord(raw.sourceDataset)) issues.push({ code: 'artworks-invalid', message: 'sourceDataset が不正です' });
  if (!Array.isArray(raw.artworks)) issues.push({ code: 'artworks-invalid', message: 'artworks がありません' });
  else {
    const ids = new Set<string>();
    raw.artworks.forEach((a, i) => {
      if (!validateArtworkRecord(a)) issues.push({ code: 'artwork-invalid', message: `作品 ${i + 1} 件目の記録が不正です` });
      else {
        if (ids.has(a.artworkId)) issues.push({ code: 'duplicate-artwork', message: `作品ID ${a.artworkId} が重複しています` });
        ids.add(a.artworkId);
      }
    });
  }
  return { doc: issues.length === 0 ? (raw as unknown as BackupArtworkDocumentV1) : null, issues };
}

/** 記録の比較（同一レコード判定）。キーの順序に依存しない。 */
export function sameArtwork(a: ArtworkRecord, b: ArtworkRecord): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (isObj(v)) {
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

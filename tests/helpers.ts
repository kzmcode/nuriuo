import { IDBFactory } from 'fake-indexeddb';
import unconfigured from '../config/facility.unconfigured.json';
import type { FacilityConfig } from '../contracts/facility';
import { openDatabase } from '../src/storage/db';
import { Repository, type ArtworkDraft, type RepositoryDeps, type StoredBlob } from '../src/storage/repository';
import { sha256Hex, utf8 } from '../src/storage/hash';

export const UNCONFIGURED = unconfigured as unknown as FacilityConfig;

export function seqUuid(prefix = 'u') {
  let n = 0;
  return () => `${prefix}-${String(++n).padStart(4, '0')}-0000-4000-8000-000000000000`;
}

export async function freshRepo(deps: Partial<RepositoryDeps> = {}, factory = new IDBFactory()) {
  const db = await openDatabase({ indexedDB: factory });
  const repo = new Repository(db, {
    now: () => new Date('2026-11-28T00:00:00.000Z'),
    uuid: seqUuid(),
    ...deps,
  });
  await repo.ensureActiveDataset(UNCONFIGURED);
  return { db, repo, factory };
}

/** 擬似PNG（中身は任意バイト）。画像として正しいかの検査は復元側の imageProbe で扱う。 */
export async function fakeImage(seed: string, w = 64, h = 32): Promise<StoredBlob> {
  const bytes = utf8(`\x89PNG-fake-${seed}`);
  const blob = new Blob([bytes as BlobPart], { type: 'image/png' });
  return { sha256: await sha256Hex(bytes), mimeType: 'image/png', byteLength: bytes.byteLength, width: w, height: h, blob };
}

export const TEMPLATE_JSON = JSON.stringify({ templateId: 'DEV', templateVersion: '0.0-dev', mask: 'ellipse' });

export async function draft(artworkId: string, seed = artworkId): Promise<ArtworkDraft> {
  return {
    artworkId,
    templateId: 'DEV',
    templateVersion: '0.0-dev',
    texture: await fakeImage(`${seed}-tex`, 1024, 724),
    thumbnail: await fakeImage(`${seed}-thumb`, 256, 181),
    template: { definitionJson: TEMPLATE_JSON, definitionSha256: await sha256Hex(utf8(TEMPLATE_JSON)) },
  };
}

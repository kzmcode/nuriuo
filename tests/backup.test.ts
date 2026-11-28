import { describe, expect, it } from 'vitest';
import { BlobReader, BlobWriter, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { exportBackup } from '../src/backup/export';
import { applyRestore, discardRestoreJob, listRestoreJobs, planRestore, readVolume, validateGroup, type ImageProbe } from '../src/backup/import';
import { BackupValidationError, isSafeArchivePath } from '../src/backup/format';
import { EditingLockedError } from '../src/storage/repository';
import { draft, freshRepo, seqUuid } from './helpers';

/** 試験用の画像検査。helpers.fakeImage が作る擬似PNGだけを受け付け、寸法は記録を信じず別表から返す。 */
const dims = new Map<string, { width: number; height: number }>();
const probe: ImageProbe = async (bytes) => {
  const text = new TextDecoder().decode(bytes);
  if (!text.startsWith('\x89PNG-fake-')) throw new Error('not an image');
  const d = dims.get(text);
  if (d) return d;
  return text.endsWith('-thumb') ? { width: 256, height: 181 } : { width: 1024, height: 724 };
};

async function repoWith(n: number, prefix = 'w', deps = {}) {
  const ctx = await freshRepo({ uuid: seqUuid(prefix), ...deps });
  for (let i = 0; i < n; i++) await ctx.repo.saveArtwork(await draft(`${prefix}-art-${i}`));
  return ctx;
}

/** ZIPの1ファイルを書き換えた複製を作る（破損バックアップの再現）。 */
async function mutateZip(src: Blob, mutate: (path: string, bytes: Uint8Array) => Uint8Array | null, extra?: [string, Uint8Array]) {
  const r = new ZipReader(new BlobReader(src));
  const w = new ZipWriter(new BlobWriter('application/zip'), { level: 0 });
  for (const e of await r.getEntries()) {
    if (e.directory) continue;
    const out = mutate(e.filename, await e.getData(new Uint8ArrayWriter()));
    if (out) await w.add(e.filename, new Uint8ArrayReader(out));
  }
  if (extra) await w.add(extra[0], new Uint8ArrayReader(extra[1]));
  await r.close();
  return w.close();
}

describe('バックアップの書き出しと復元', () => {
  it('作品・画像・ID・台紙版・施設設定が別環境（空のDB）へ往復する', async () => {
    const src = await repoWith(5);
    await src.repo.setVisibility('w-art-2', 'hidden');
    const out = await exportBackup(src.repo, { uuid: seqUuid('b') });
    expect(out.volumes).toHaveLength(1);
    expect(out.volumes[0]!.manifest.artworkCount).toBe(5);

    const dst = await freshRepo({ uuid: seqUuid('d') });
    const vol = await readVolume(out.volumes[0]!.blob, 'a.zip', probe);
    const group = validateGroup([vol]);
    const plan = await planRestore(dst.repo, group);
    expect(plan.counts).toMatchObject({ incoming: 5, new: 5, identical: 0, conflict: 0, existing: 0 });
    expect(plan.differentCollection).toBe(true);
    await applyRestore(dst.repo, group, plan, { conflicts: new Map(), facility: 'use-backup' }, { uuid: seqUuid('r') });

    const a = (await src.repo.allArtworkRecords()).map((r) => r.artwork).sort((x, y) => x.displayNumber - y.displayNumber);
    const b = (await dst.repo.allArtworkRecords()).map((r) => r.artwork).sort((x, y) => x.displayNumber - y.displayNumber);
    expect(b).toEqual(a); // 非表示を含む全メタデータが一致
    for (const r of b) {
      const blob = await dst.repo.getBlob(r.texture.sha256);
      expect(blob?.blob.size).toBe(r.texture.byteLength);
    }
    expect(await dst.repo.getTemplateVersion('DEV', '0.0-dev')).toBeTruthy();
    expect((await dst.repo.facilityConfig())?.config).toEqual((await src.repo.facilityConfig())?.config);
  });

  it('同じバックアップを再度取り込んでも作品が増えない（同一はスキップ）', async () => {
    const src = await repoWith(3);
    const out = await exportBackup(src.repo, { uuid: seqUuid('b') });
    const group = validateGroup([await readVolume(out.volumes[0]!.blob, 'a.zip', probe)]);
    const plan = await planRestore(src.repo, group);
    expect(plan.counts).toMatchObject({ identical: 3, new: 0, conflict: 0 });
    await applyRestore(src.repo, group, plan, { conflicts: new Map(), facility: 'keep-current' }, { uuid: seqUuid('r') });
    expect(await src.repo.countArtworks()).toBe(3);
  });

  it('同じIDで内容が違う作品は競合。既定は既存を残し、別作品として追加すると新IDで残る', async () => {
    const src = await repoWith(2);
    const out = await exportBackup(src.repo, { uuid: seqUuid('b') });
    await src.repo.setVisibility('w-art-0', 'hidden'); // バックアップ後に変更 → 内容が異なる
    const group = validateGroup([await readVolume(out.volumes[0]!.blob, 'a.zip', probe)]);
    const plan = await planRestore(src.repo, group);
    expect(plan.counts).toMatchObject({ conflict: 1, identical: 1 });

    await applyRestore(src.repo, group, plan, { conflicts: new Map(), facility: 'keep-current' }, { uuid: seqUuid('r1') });
    expect(await src.repo.countArtworks()).toBe(2);
    expect((await src.repo.getArtwork('w-art-0'))?.visibility).toBe('hidden'); // 無断で上書きしない

    const plan2 = await planRestore(src.repo, group);
    const res = await applyRestore(src.repo, group, plan2, { conflicts: new Map([['w-art-0', 'add-as-new']]), facility: 'keep-current' }, { uuid: seqUuid('r2') });
    const all = (await src.repo.allArtworkRecords()).map((r) => r.artwork);
    expect(all).toHaveLength(3);
    const added = all.find((a) => a.artworkId !== 'w-art-0' && a.artworkId !== 'w-art-1')!;
    expect(added.visibility).toBe('visible');
    expect(new Set(all.map((a) => a.displayNumber)).size).toBe(3); // 番号の衝突なし
    const job = (await listRestoreJobs(src.repo)).find((j) => j.jobId === res.jobId)!;
    expect(job.idMap[added.artworkId]).toBe('w-art-0'); // 復元元IDの履歴
  });

  it('表示番号が衝突する新規作品は再割当し、UUIDは保持する', async () => {
    const src = await repoWith(2, 's');
    const out = await exportBackup(src.repo, { uuid: seqUuid('b') });
    const dst = await repoWith(2, 'd'); // 番号1,2が既に使われている別端末
    const group = validateGroup([await readVolume(out.volumes[0]!.blob, 'a.zip', probe)]);
    const plan = await planRestore(dst.repo, group);
    expect(plan.counts.renumbered).toBe(2);
    await applyRestore(dst.repo, group, plan, { conflicts: new Map(), facility: 'keep-current' }, { uuid: seqUuid('r') });
    const all = (await dst.repo.allArtworkRecords()).map((r) => r.artwork);
    expect(all.map((a) => a.displayNumber).sort()).toEqual([1, 2, 3, 4]);
    expect(all.map((a) => a.artworkId)).toEqual(expect.arrayContaining(['s-art-0', 's-art-1']));
    expect((await dst.repo.saveArtwork(await draft('after'))).artwork.displayNumber).toBe(5);
  });

  it.each([
    ['画像の破損（hash不一致）', (p: string, b: Uint8Array) => (p.startsWith('blobs/') ? new Uint8Array([...b.slice(0, -1), 0]) : b), 'hash-mismatch'],
    ['画像の欠落', (p: string, b: Uint8Array) => (p.startsWith('blobs/') && p.endsWith('.png') ? null : b), 'missing-file'],
  ] as const)('%s では理由を示して拒否し、既存データを変えない', async (_l, mutate, code) => {
    const src = await repoWith(2);
    const out = await exportBackup(src.repo, { uuid: seqUuid('b') });
    const bad = await mutateZip(out.volumes[0]!.blob, mutate);
    const err = await readVolume(bad, 'bad.zip', probe).catch((e) => e);
    expect(err).toBeInstanceOf(BackupValidationError);
    expect((err as BackupValidationError).issues.map((i) => i.code)).toContain(code);
    expect(await src.repo.countArtworks()).toBe(2);
  });

  it('未宣言ファイル・危険なパス・対応外の形式版・ZIPでないファイルを拒否する', async () => {
    const src = await repoWith(1);
    const out = await exportBackup(src.repo, { uuid: seqUuid('b') });
    const blob = out.volumes[0]!.blob;
    const codes = async (b: Blob) => ((await readVolume(b, 'x', probe).catch((e) => e)) as BackupValidationError).issues.map((i) => i.code);

    expect(await codes(await mutateZip(blob, (_p, b) => b, ['extra/script.js', new Uint8Array([1])]))).toContain('undeclared-file');
    expect(await codes(await mutateZip(blob, (_p, b) => b, ['../evil.txt', new Uint8Array([1])]))).toContain('unsafe-path');
    const future = await mutateZip(blob, (p, b) => {
      if (p !== 'manifest.json') return b;
      const m = JSON.parse(new TextDecoder().decode(b));
      m.formatVersion = 2;
      return new TextEncoder().encode(JSON.stringify(m));
    });
    expect(await codes(future)).toContain('unsupported-format');
    expect(await codes(new Blob([new Uint8Array([1, 2, 3])]))).toContain('not-zip');
  });

  it('パス検査: 絶対パス・親への遡り・バックスラッシュ・空要素を拒否', () => {
    for (const p of ['/etc/x', '../a', 'a/../b', 'a\\b', 'a//b', './a', 'C:/x', '']) expect(isSafeArchivePath(p)).toBe(false);
    for (const p of ['manifest.json', 'blobs/abc.png', 'templates/F01/0.1/manifest.json']) expect(isSafeArchivePath(p)).toBe(true);
  });

  it('hashは正しいが画像として読めないファイルを拒否する', async () => {
    const src = await freshRepo({ uuid: seqUuid('x') });
    const d = await draft('broken');
    const notImage = new TextEncoder().encode('this is not a png');
    const { sha256Hex } = await import('../src/storage/hash');
    const tex = { ...d.texture, blob: new Blob([notImage]), sha256: await sha256Hex(notImage), byteLength: notImage.byteLength };
    await src.repo.saveArtwork({ ...d, texture: tex });
    const out = await exportBackup(src.repo, { uuid: seqUuid('b') });
    const err = (await readVolume(out.volumes[0]!.blob, 'x', probe).catch((e) => e)) as BackupValidationError;
    expect(err.issues.map((i) => i.code)).toContain('image-undecodable');
  });

  it('分割バックアップは全巻そろうまで復元しない。そろえば全件そろう', async () => {
    const src = await repoWith(6);
    const first = (await src.repo.listArtworks({ limit: 1 }))[0]!.artwork;
    const per = first.texture.byteLength + first.thumbnail.byteLength;
    const out = await exportBackup(src.repo, { uuid: seqUuid('b'), maxVolumeImageBytes: per * 2 + 1 });
    expect(out.volumes.length).toBe(3);
    const vols = await Promise.all(out.volumes.map((v) => readVolume(v.blob, v.fileName, probe)));
    expect(vols.reduce((s, v) => s + v.manifest.artworkCount, 0)).toBe(6);
    const err = (() => {
      try {
        validateGroup([vols[0]!, vols[2]!]);
      } catch (e) {
        return e as BackupValidationError;
      }
    })();
    expect(err?.issues.map((i) => i.code)).toContain('missing-volume');
    const dst = await freshRepo({ uuid: seqUuid('d') });
    const group = validateGroup(vols);
    await applyRestore(dst.repo, group, await planRestore(dst.repo, group), { conflicts: new Map(), facility: 'use-backup' }, { uuid: seqUuid('r') });
    expect(await dst.repo.countArtworks()).toBe(6);
  });

  it('復元が途中で中断しても旧データが有効なまま。中断ジョブを破棄して再試行できる', async () => {
    const src = await repoWith(4, 's');
    const out = await exportBackup(src.repo, { uuid: seqUuid('b') });
    const dst = await repoWith(2, 'd');
    const before = await dst.repo.activeDataset();
    const group = validateGroup([await readVolume(out.volumes[0]!.blob, 'a.zip', probe)]);
    const plan = await planRestore(dst.repo, group);
    await expect(
      applyRestore(dst.repo, group, plan, { conflicts: new Map(), facility: 'keep-current' }, {
        uuid: seqUuid('r'),
        fault: (stage, i) => {
          if (stage === 'after-image' && i === 1) throw new Error('アプリ終了を模擬');
        },
      }),
    ).rejects.toThrow('アプリ終了');
    expect((await dst.repo.activeDataset()).datasetId).toBe(before.datasetId);
    expect(await dst.repo.countArtworks()).toBe(2);
    expect(dst.repo.editingLockedBy).toBeNull(); // 失敗後に編集ロックが残らない

    const jobs = await listRestoreJobs(dst.repo);
    const staging = jobs.find((j) => j.state === 'staging')!;
    expect(staging.progress).toBe(2);
    await discardRestoreJob(dst.repo, staging.jobId);
    expect(await dst.repo.countArtworks(staging.stagingDatasetId)).toBe(0);
    expect(await dst.repo.countArtworks()).toBe(2);

    const plan2 = await planRestore(dst.repo, group);
    await applyRestore(dst.repo, group, plan2, { conflicts: new Map(), facility: 'keep-current' }, { uuid: seqUuid('r2') });
    expect(await dst.repo.countArtworks()).toBe(6);
    // 旧集合は確定後も残す（整理は別操作）
    expect(await dst.repo.countArtworks(before.datasetId)).toBe(2);
  });

  it('プレビュー後に作品が追加されたら復元を確定しない', async () => {
    const src = await repoWith(1, 's');
    const out = await exportBackup(src.repo, { uuid: seqUuid('b') });
    const dst = await repoWith(1, 'd');
    const group = validateGroup([await readVolume(out.volumes[0]!.blob, 'a.zip', probe)]);
    const plan = await planRestore(dst.repo, group);
    await dst.repo.saveArtwork(await draft('late'));
    await expect(applyRestore(dst.repo, group, plan, { conflicts: new Map(), facility: 'keep-current' })).rejects.toThrow('変更されました');
    expect(await dst.repo.countArtworks()).toBe(2);
  });

  it('書き出し中は作品を追加できない', async () => {
    const src = await repoWith(1);
    const p = exportBackup(src.repo, { uuid: seqUuid('b') });
    await expect(src.repo.saveArtwork(await draft('during'))).rejects.toBeInstanceOf(EditingLockedError);
    await p;
  });

  it('台紙定義が欠けたバックアップでも作品画像は復元し、不足を示す（別版を代用しない）', async () => {
    const src = await repoWith(2);
    const out = await exportBackup(src.repo, { uuid: seqUuid('b') });
    const noTemplate = await mutateZip(out.volumes[0]!.blob, (p, b) => {
      if (p.startsWith('templates/')) return null;
      if (p !== 'manifest.json') return b;
      const m = JSON.parse(new TextDecoder().decode(b));
      m.files = m.files.filter((f: { path: string }) => !f.path.startsWith('templates/'));
      m.templateReferences = [];
      return new TextEncoder().encode(JSON.stringify(m));
    });
    const vol = await readVolume(noTemplate, 'x', probe);
    expect(vol.artworksMissingTemplate).toHaveLength(2);
    const dst = await freshRepo({ uuid: seqUuid('d') });
    const group = validateGroup([vol]);
    const plan = await planRestore(dst.repo, group);
    expect(plan.artworksMissingTemplate).toHaveLength(2);
    await applyRestore(dst.repo, group, plan, { conflicts: new Map(), facility: 'keep-current' }, { uuid: seqUuid('r') });
    expect(await dst.repo.countArtworks()).toBe(2);
    expect(await dst.repo.getTemplateVersion('DEV', '0.0-dev')).toBeUndefined();
  });
});

import { describe, expect, it } from 'vitest';
import { exportBackup } from '../src/backup/export';
import { applyRestore, planRestore, readVolume, validateGroup } from '../src/backup/import';
import { draft, freshRepo, seqUuid } from './helpers';

/**
 * 1,200作品（月20匹×5年の試験規模。保存上限ではない）で、ID・番号・件数の整合が崩れないことを確かめる。
 * 画像は小さな擬似データ。所要時間・メモリ・容量は Node 上の値であり、iOS 実機の計測（DATA-03）の代わりにならない。
 */
describe('1,200作品規模の整合（論理のみ）', () => {
  it('登録・ページ一覧・分割バックアップ・別環境への復元で全件が一致する', async () => {
    const src = await freshRepo({ uuid: seqUuid('s') });
    for (let i = 0; i < 1200; i++) await src.repo.saveArtwork(await draft(`a${i}`));
    expect(await src.repo.countArtworks()).toBe(1200);

    let after = 0;
    let pages = 0;
    const seen = new Set<number>();
    for (;;) {
      const page = await src.repo.listArtworks({ limit: 48, afterDisplayNumber: after });
      if (page.length === 0) break;
      page.forEach((r) => seen.add(r.artwork.displayNumber));
      after = page.at(-1)!.artwork.displayNumber;
      pages++;
    }
    expect(seen.size).toBe(1200);
    expect(pages).toBe(25);

    const out = await exportBackup(src.repo, { uuid: seqUuid('b'), maxVolumeImageBytes: 20_000 });
    expect(out.volumes.length).toBeGreaterThan(1);
    const probe = async () => ({ width: 1, height: 1 });
    const vols = await Promise.all(out.volumes.map((v) => readVolume(v.blob, v.fileName, async (b) => {
      const t = new TextDecoder().decode(b);
      return t.endsWith('-thumb') ? { width: 256, height: 181 } : t.endsWith('-tex') ? { width: 1024, height: 724 } : probe();
    })));
    const dst = await freshRepo({ uuid: seqUuid('d') });
    const group = validateGroup(vols);
    await applyRestore(dst.repo, group, await planRestore(dst.repo, group), { conflicts: new Map(), facility: 'use-backup' }, { uuid: seqUuid('r') });
    const a = (await src.repo.allArtworkRecords()).map((r) => r.artwork.artworkId).sort();
    const b = (await dst.repo.allArtworkRecords()).map((r) => r.artwork.artworkId).sort();
    expect(b).toEqual(a);
  }, 120_000);
});

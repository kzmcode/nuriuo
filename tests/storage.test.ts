import { describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { openDatabase, STORES, StorageQuotaError, req, txDone } from '../src/storage/db';
import { ArtworkIdConflictError, EditingLockedError, Repository, TemplateDefinitionConflictError } from '../src/storage/repository';
import { draft, freshRepo, seqUuid, UNCONFIGURED } from './helpers';

describe('作品の登録と継続保存', () => {
  it('登録した作品は DB を開き直して（＝再起動・アプリ更新後）も同じIDと画像で残る', async () => {
    const factory = new IDBFactory();
    const { repo, db } = await freshRepo({}, factory);
    const r = await repo.saveArtwork(await draft('a1'));
    expect(r.status).toBe('created');
    db.close();

    const db2 = await openDatabase({ indexedDB: factory });
    const repo2 = new Repository(db2, { now: () => new Date(), uuid: seqUuid('x') });
    const ds = await repo2.ensureActiveDataset(UNCONFIGURED); // 既存集合を返し、作り直さない
    expect(ds.revision).toBe(1);
    const list = await repo2.listArtworks();
    expect(list).toHaveLength(1);
    expect(list[0]!.artwork).toMatchObject({ artworkId: 'a1', displayNumber: 1, templateId: 'DEV', templateVersion: '0.0-dev' });
    const blob = await repo2.getBlob(list[0]!.artwork.texture.sha256);
    expect(blob?.blob.size).toBe(list[0]!.artwork.texture.byteLength);
  });

  it('画像は Blob ではなく ArrayBuffer で DB に書き（iOS Safari 対策）、読むと同じバイト列の Blob に戻る', async () => {
    const { repo, db } = await freshRepo();
    const d = await draft('buf');
    await repo.saveArtwork(d);
    const tx = db.transaction([STORES.blobs], 'readonly');
    const row = (await req(tx.objectStore(STORES.blobs).get(d.texture.sha256))) as Record<string, unknown>;
    expect(row.blob).toBeUndefined();
    expect(row.bytes).toBeInstanceOf(ArrayBuffer);
    const back = await repo.getBlob(d.texture.sha256);
    expect(back?.blob.type).toBe('image/png');
    expect(new Uint8Array(await back!.blob.arrayBuffer())).toEqual(new Uint8Array(await d.texture.blob.arrayBuffer()));
  });

  it('以前の版で Blob のまま書いた画像も読める（アプリ更新で作品を失わない）', async () => {
    const { repo, db } = await freshRepo();
    const img = (await draft('old')).texture;
    const tx = db.transaction([STORES.blobs], 'readwrite');
    tx.objectStore(STORES.blobs).put(img);
    await txDone(tx);
    const back = await repo.getBlob(img.sha256);
    expect(back?.blob.size).toBe(img.byteLength);
  });

  it('同じ登録要求の再試行（連打）で作品が増えず、IDも番号も変わらない', async () => {
    const { repo } = await freshRepo();
    const d = await draft('same');
    const results = await Promise.all([repo.saveArtwork(d), repo.saveArtwork(d), repo.saveArtwork(d)]);
    expect(results.map((r) => r.status).sort()).toEqual(['already-saved', 'already-saved', 'created']);
    expect(await repo.countArtworks()).toBe(1);
    const again = await repo.saveArtwork(d);
    expect(again).toMatchObject({ status: 'already-saved', artwork: { artworkId: 'same', displayNumber: 1 } });
    expect((await repo.activeDataset()).revision).toBe(1);
  });

  it('同じIDで内容が異なる保存は上書きせず拒否する', async () => {
    const { repo } = await freshRepo();
    await repo.saveArtwork(await draft('id1', 'one'));
    await expect(repo.saveArtwork(await draft('id1', 'two'))).rejects.toBeInstanceOf(ArtworkIdConflictError);
    const [rec] = await repo.listArtworks();
    expect(rec!.artwork.texture.sha256).toBe((await draft('id1', 'one')).texture.sha256);
  });

  it('保存途中で失敗したら何も確定せず、既存作品・revision・番号を保つ。再試行で同じIDが登録できる', async () => {
    let failNext: 'before-artwork-put' | 'before-commit' | null = null;
    const { repo } = await freshRepo({
      fault: (stage) => {
        if (stage === failNext) {
          failNext = null;
          throw new Error('injected');
        }
      },
    });
    await repo.saveArtwork(await draft('keep'));
    failNext = 'before-commit';
    const d = await draft('retry-me');
    await expect(repo.saveArtwork(d)).rejects.toThrow('injected');
    expect(await repo.countArtworks()).toBe(1);
    expect((await repo.activeDataset()).revision).toBe(1);
    expect(await repo.getBlob(d.texture.sha256)).toBeUndefined(); // Blobも書かれていない
    const r = await repo.saveArtwork(d);
    expect(r).toMatchObject({ status: 'created', artwork: { artworkId: 'retry-me', displayNumber: 2 } });
  });

  it('同じ台紙ID・版で定義が異なる場合は差し替えない', async () => {
    const { repo } = await freshRepo();
    await repo.saveArtwork(await draft('t1'));
    const d = await draft('t2');
    await expect(
      repo.saveArtwork({ ...d, template: { definitionJson: '{"other":1}', definitionSha256: 'f'.repeat(64) } }),
    ).rejects.toBeInstanceOf(TemplateDefinitionConflictError);
  });

  it('非表示・再表示はデータを残し、削除は確認した番号の作品だけを消す', async () => {
    const { repo } = await freshRepo();
    await repo.saveArtwork(await draft('h1'));
    await repo.saveArtwork(await draft('h2'));
    await repo.setVisibility('h1', 'hidden');
    expect((await repo.getArtwork('h1'))?.visibility).toBe('hidden');
    await repo.setVisibility('h1', 'visible');
    expect((await repo.getArtwork('h1'))?.visibility).toBe('visible');
    await expect(repo.deleteArtwork('h2', 1)).rejects.toThrow('一致しません');
    expect(await repo.countArtworks()).toBe(2);
    await repo.deleteArtwork('h2', 2);
    expect((await repo.listArtworks()).map((r) => r.artwork.artworkId)).toEqual(['h1']);
    // 削除後も番号は再利用しない
    expect((await repo.saveArtwork(await draft('h3'))).artwork.displayNumber).toBe(3);
  });

  it('一覧はページ単位で読み、表示番号順に続きから取得できる', async () => {
    const { repo } = await freshRepo();
    for (let i = 0; i < 25; i++) await repo.saveArtwork(await draft(`p${i}`));
    const page1 = await repo.listArtworks({ limit: 10 });
    const page2 = await repo.listArtworks({ limit: 10, afterDisplayNumber: page1.at(-1)!.artwork.displayNumber });
    expect(page1.map((r) => r.artwork.displayNumber)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(page2[0]!.artwork.displayNumber).toBe(11);
  });

  it('バックアップ・復元中の編集を拒否する', async () => {
    const { repo } = await freshRepo();
    const unlock = repo.lockEditing('バックアップ作成');
    await expect(repo.saveArtwork(await draft('locked'))).rejects.toBeInstanceOf(EditingLockedError);
    unlock();
    expect((await repo.saveArtwork(await draft('locked'))).status).toBe('created');
  });

  it('架空デモ設定を施設設定として保存しない', async () => {
    const { repo } = await freshRepo();
    const demo = (await import('../config/facility.demo.json')).default;
    await expect(repo.saveFacilityConfig(demo as never)).rejects.toThrow('架空デモ');
  });

  it('トランザクションが容量不足で中断したら StorageQuotaError（成功扱いにしない）', async () => {
    const fakeTx = {} as IDBTransaction & { error: DOMException };
    const p = txDone(fakeTx);
    Object.defineProperty(fakeTx, 'error', { value: new DOMException('quota', 'QuotaExceededError') });
    (fakeTx.onabort as () => void)();
    await expect(p).rejects.toBeInstanceOf(StorageQuotaError);
  });
});

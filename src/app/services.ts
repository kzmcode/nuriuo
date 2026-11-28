/** アプリ全体のサービス（DB・リポジトリ）。起動時に1回だけ初期化する。 */
import unconfigured from '../../config/facility.unconfigured.json';
import type { FacilityConfig } from '../../contracts/facility';
import { DB_NAME, openDatabase } from '../storage/db';

/**
 * 検証用DB。URL に ?testdb=1 を付けたときだけ、本番とは別名の DB を開く。
 * 1,200作品などの負荷・容量試験を本番の作品と混ぜないため（docs/07 §1）。
 */
export const TEST_DB_NAME = `${DB_NAME}-loadtest`;
export const isTestDb = () => new URLSearchParams(location.search).get('testdb') === '1';
import { Repository } from '../storage/repository';

export interface Services {
  readonly repo: Repository;
}

let pending: Promise<Services> | null = null;
let versionChanged = false;
export const dbVersionChanged = () => versionChanged;

export function services(): Promise<Services> {
  if (!pending) {
    pending = (async () => {
      const db = await openDatabase({
        name: isTestDb() ? TEST_DB_NAME : DB_NAME,
        onVersionChange: () => {
          versionChanged = true;
          alert('新しい版のぬりうおが保存領域を更新しようとしています。このタブを再読み込みしてください。');
        },
      });
      const repo = new Repository(db);
      await repo.ensureActiveDataset(unconfigured as unknown as FacilityConfig);
      return { repo };
    })().catch((e) => {
      pending = null;
      throw e;
    });
  }
  return pending;
}

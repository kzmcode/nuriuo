/**
 * IndexedDB の開設と移行。docs/04_DATA_AND_BACKUP.md §3, §5。
 * - DB名 `nuriuo`。schema version は明示し、移行関数で旧版から順に上げる。
 * - deleteDatabase や全消去を復旧手段として使わない（このファイルに削除処理を置かない）。
 */
export const DB_NAME = 'nuriuo';
export const DB_VERSION = 1;

export const STORES = {
  meta: 'meta',
  datasets: 'datasets',
  artworks: 'artworks',
  blobs: 'blobs',
  templateVersions: 'templateVersions',
  facilityConfigs: 'facilityConfigs',
  jobs: 'jobs',
} as const;

type Migration = (db: IDBDatabase, tx: IDBTransaction) => void;

/** index = 移行後の版 - 1。既存の移行を書き換えない（旧端末のDBの意味が変わるため）。 */
const MIGRATIONS: readonly Migration[] = [
  // v1
  (db) => {
    db.createObjectStore(STORES.meta, { keyPath: 'key' });
    db.createObjectStore(STORES.datasets, { keyPath: 'datasetId' });
    const artworks = db.createObjectStore(STORES.artworks, { keyPath: ['datasetId', 'artwork.artworkId'] });
    artworks.createIndex('byDataset', 'datasetId');
    artworks.createIndex('byDatasetNumber', ['datasetId', 'artwork.displayNumber']);
    db.createObjectStore(STORES.blobs, { keyPath: 'sha256' });
    db.createObjectStore(STORES.templateVersions, { keyPath: ['templateId', 'templateVersion'] });
    db.createObjectStore(STORES.facilityConfigs, { keyPath: 'datasetId' });
    db.createObjectStore(STORES.jobs, { keyPath: 'jobId' });
  },
];

export class DatabaseBlockedError extends Error {
  constructor() {
    super('ほかのタブ・ウィンドウで古い版のぬりうおが開いているため、保存領域を更新できません。ほかのタブを閉じてください。');
    this.name = 'DatabaseBlockedError';
  }
}

export interface OpenOptions {
  readonly indexedDB?: IDBFactory;
  readonly name?: string;
  /** 新しい版のアプリが別タブで移行を要求したとき。保存を止めて再読込を案内する。 */
  readonly onVersionChange?: () => void;
}

export function openDatabase(opts: OpenOptions = {}): Promise<IDBDatabase> {
  const factory = opts.indexedDB ?? globalThis.indexedDB;
  return new Promise((resolve, reject) => {
    const req = factory.open(opts.name ?? DB_NAME, DB_VERSION);
    req.onupgradeneeded = (ev) => {
      const db = req.result;
      const tx = req.transaction!;
      const from = ev.oldVersion;
      for (let v = from; v < DB_VERSION; v++) MIGRATIONS[v]!(db, tx);
    };
    req.onblocked = () => reject(new DatabaseBlockedError());
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        // 新しいコードの移行を妨げないよう閉じる。古いコードが新DBに書き込むことを防ぐ。
        db.close();
        opts.onVersionChange?.();
      };
      resolve(db);
    };
  });
}

/** IDBRequest を Promise にする（トランザクション完了とは別。成功表示には txDone を使う）。 */
export function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export class StorageQuotaError extends Error {
  constructor(cause?: unknown) {
    super('保存容量が足りないため、まだ保存できていません');
    this.name = 'StorageQuotaError';
    this.cause = cause;
  }
}

export class TransactionAbortedError extends Error {
  constructor(cause?: unknown) {
    super('保存処理が中断されました（保存されていません）');
    this.name = 'TransactionAbortedError';
    this.cause = cause;
  }
}

/** トランザクションの complete を待つ。abort / error は保存失敗として投げる。 */
export function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    const fail = () => {
      const err = tx.error;
      if (err && err.name === 'QuotaExceededError') reject(new StorageQuotaError(err));
      else reject(new TransactionAbortedError(err));
    };
    tx.onabort = fail;
    tx.onerror = (ev) => {
      // 個々のリクエストの error は abort に続くので、ここでは伝播だけ止めない。
      void ev;
    };
  });
}

/**
 * 1つの readwrite トランザクションで fn を実行し、complete を確認してから結果を返す。
 * fn の中で await を挟んで別の非同期処理をしない（トランザクションが自動確定するため）。
 */
export async function runTx<T>(
  db: IDBDatabase,
  stores: readonly string[],
  mode: IDBTransactionMode,
  fn: (tx: IDBTransaction) => Promise<T> | T,
): Promise<T> {
  const tx = db.transaction(stores as string[], mode);
  const done = txDone(tx);
  let result: T;
  try {
    result = await fn(tx);
  } catch (e) {
    try {
      tx.abort();
    } catch {
      /* already finished */
    }
    await done.catch(() => undefined);
    throw e;
  }
  await done;
  return result;
}

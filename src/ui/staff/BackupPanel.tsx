import { useEffect, useState } from 'react';
import type { BackupReceipt } from '../../../contracts/model';
import { beginBusy } from '../../app/busy';
import { exportBackup, type ExportResult } from '../../backup/export';
import { downloadBlob } from '../../diagnostics/diagnostics';
import type { AppCtx } from '../App';
import { fmtBytes, fmtDate } from '../common';

/**
 * F-12 バックアップ。「ZIP生成」「共有・ダウンロードへ渡した」「端末外での保存確認」を区別する。
 * 共有シートが閉じたことだけで端末外保存済みにしない（docs/04 §6）。
 */
export function BackupPanel({ ctx }: { ctx: AppCtx }) {
  const repo = ctx.svc.repo;
  const [receipts, setReceipts] = useState<BackupReceipt[]>([]);
  const [revision, setRevision] = useState<number | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    setReceipts((await repo.getMeta<BackupReceipt[]>('backupReceipts')) ?? []);
    setRevision((await repo.activeDataset()).revision);
  };
  useEffect(() => void refresh(), []);

  const saveReceipts = async (list: BackupReceipt[]) => {
    await repo.setMeta('backupReceipts', list);
    setReceipts(list);
  };
  const patchReceipt = (id: string, patch: Partial<BackupReceipt>) => saveReceipts(receipts.map((r) => (r.backupId === id ? { ...r, ...patch } : r)));

  const run = async () => {
    setError(null);
    setResult(null);
    const end = beginBusy('backup');
    const t0 = performance.now();
    try {
      const r = await exportBackup(repo, { onProgress: (d, t) => setProgress(`${d} / ${t} 件`) });
      setResult(r);
      setProgress(`完了（${((performance.now() - t0) / 1000).toFixed(1)} 秒）`);
      await saveReceipts([r.receipt, ...((await repo.getMeta<BackupReceipt[]>('backupReceipts')) ?? [])].slice(0, 50));
    } catch (e) {
      setError(`バックアップを作れませんでした。作品は変更していません。（${(e as Error).message}）`);
      setProgress(null);
    } finally {
      end();
    }
  };

  const hand = async (fileName: string, blob: Blob, backupId: string) => {
    const file = new File([blob], fileName, { type: 'application/zip' });
    try {
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title: fileName });
      else downloadBlob(fileName, blob);
      await patchReceipt(backupId, { handedOffAt: new Date().toISOString() });
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError(`共有できませんでした: ${(e as Error).message}`);
    }
  };

  const lastConfirmed = receipts.find((r) => r.externalConfirmedAt);
  const unsaved = revision !== null && (!lastConfirmed || lastConfirmed.sourceDatasetRevision < revision);

  return (
    <div className="panel">
      <section>
        <h2>状況</h2>
        <p>
          端末外で確認した最後のバックアップ: {lastConfirmed ? `${fmtDate(lastConfirmed.externalConfirmedAt)}（revision ${lastConfirmed.sourceDatasetRevision}）` : 'なし'}
        </p>
        <p className={unsaved ? 'error' : ''}>{unsaved ? `未バックアップの変更があります（現在 revision ${revision}）` : '端末外で確認済みのバックアップが最新です'}</p>
        <p className="muted">保存先・担当・頻度は運用で決めます（未確定）。端末内の「ファイル」だけに置いたコピーは端末故障の対策になりません。</p>
      </section>
      <section>
        <button className="primary" onClick={run} disabled={progress !== null && !result && !error}>
          バックアップを作る（作品・画像・台紙定義・施設設定）
        </button>
        <p className="muted">作成中は作品の登録・変更を止めます。画像は無圧縮で格納し、大きい場合は約400MBごとに分割します（暫定）。</p>
        {progress && <p>{progress}</p>}
        {error && <p className="error">{error}</p>}
        {result && (
          <ul>
            {result.volumes.map((v) => (
              <li key={v.manifest.backupId}>
                {v.fileName}（{fmtBytes(v.blob.size)}、作品 {v.manifest.artworkCount} 件{v.manifest.volume ? `、${v.manifest.volume.index}/${v.manifest.volume.total} 巻` : ''}）
                <button onClick={() => hand(v.fileName, v.blob, result.receipt.backupId)}>共有・保存へ渡す</button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section>
        <h2>履歴</h2>
        <table className="kv">
          <tbody>
            {receipts.map((r) => (
              <tr key={r.backupId}>
                <td>
                  {fmtDate(r.generatedAt)}
                  <div className="muted">rev {r.sourceDatasetRevision}・{r.backupId.slice(0, 8)}{r.groupId ? '（分割）' : ''}</div>
                </td>
                <td>
                  生成 ✓ ／ 受け渡し {r.handedOffAt ? '✓' : '—'} ／ 端末外確認 {r.externalConfirmedAt ? `✓ ${fmtDate(r.externalConfirmedAt)}` : '—'}
                  {!r.externalConfirmedAt && (
                    <button
                      onClick={() => {
                        if (
                          confirm(
                            'PC・外部媒体など端末外の保存先で、次を確認しましたか？\n・ファイルが存在する（分割なら全巻）\n・作品数が合っている\n・別環境で復元プレビューを開き、代表画像が見える',
                          )
                        )
                          void patchReceipt(r.backupId, { externalConfirmedAt: new Date().toISOString() });
                      }}
                    >
                      端末外での保存を確認した
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { beginBusy } from '../../app/busy';
import { BackupValidationError } from '../../backup/format';
import {
  applyRestore,
  discardRestoreJob,
  listRestoreJobs,
  planRestore,
  readVolume,
  validateGroup,
  type ImageProbe,
  type ParsedGroup,
  type RestoreJob,
  type RestorePlan,
} from '../../backup/import';
import type { AppCtx } from '../App';
import { fmtBytes, fmtDate } from '../common';

/** ブラウザーで画像としてデコードできるかを確かめる。 */
const browserProbe: ImageProbe = async (bytes, mimeType) => {
  const bmp = await createImageBitmap(new Blob([bytes as BlobPart], { type: mimeType }));
  const r = { width: bmp.width, height: bmp.height };
  bmp.close();
  return r;
};

/** F-13 復元。検査 → プレビュー → 確定。既存作品を消す選択を初期値にしない。 */
export function RestorePanel({ ctx }: { ctx: AppCtx }) {
  const repo = ctx.svc.repo;
  const [group, setGroup] = useState<ParsedGroup | null>(null);
  const [plan, setPlan] = useState<RestorePlan | null>(null);
  const [issues, setIssues] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<Map<string, 'keep-existing' | 'add-as-new'>>(new Map());
  const [facility, setFacility] = useState<'keep-current' | 'use-backup'>('keep-current');
  const [jobs, setJobs] = useState<RestoreJob[]>([]);
  const [done, setDone] = useState<string | null>(null);

  const refreshJobs = () => listRestoreJobs(repo).then(setJobs);
  useEffect(() => void refreshJobs(), []);

  const pick = async (files: FileList | null) => {
    if (!files?.length) return;
    setIssues([]);
    setPlan(null);
    setGroup(null);
    setDone(null);
    setBusy('検査しています…');
    try {
      const vols = [];
      for (const f of Array.from(files)) {
        setBusy(`検査中: ${f.name}`);
        vols.push(await readVolume(f, f.name, browserProbe));
      }
      const g = validateGroup(vols);
      setGroup(g);
      setPlan(await planRestore(repo, g));
      setConflicts(new Map());
    } catch (e) {
      setIssues(e instanceof BackupValidationError ? e.issues.map((i) => i.message) : [(e as Error).message]);
    } finally {
      setBusy(null);
    }
  };

  const apply = async () => {
    if (!group || !plan) return;
    if (!confirm('この内容で復元しますか？ 確定するまで今の作品はそのまま使えます。')) return;
    const end = beginBusy('restore');
    try {
      const r = await applyRestore(repo, group, plan, { conflicts, facility }, { onProgress: (d, t) => setBusy(`段階保存 ${d} / ${t}`) });
      setDone(`復元を確定しました。作品 ${r.artworkCount} 件。一覧で確認してください（前のデータ集合は残しています）。`);
      setPlan(null);
      setGroup(null);
    } catch (e) {
      setIssues([`復元は確定していません。今の作品はそのままです。（${(e as Error).message}）`]);
    } finally {
      end();
      setBusy(null);
      void refreshJobs();
    }
  };

  const pending = jobs.filter((j) => j.state === 'staging');

  return (
    <div className="panel">
      {pending.length > 0 && (
        <section className="note">
          <h2>中断した復元</h2>
          {pending.map((j) => (
            <p key={j.jobId}>
              {fmtDate(j.createdAt)} 開始・{j.progress} 件まで段階保存（有効な作品には反映されていません）
              <button
                onClick={async () => {
                  await discardRestoreJob(repo, j.jobId);
                  void refreshJobs();
                }}
              >
                この途中データを破棄
              </button>
            </p>
          ))}
          <p className="muted">再試行するときは、同じバックアップをもう一度選んでください。</p>
        </section>
      )}
      <section>
        <h2>バックアップを選ぶ</h2>
        <p className="muted">分割されたバックアップは全巻をまとめて選びます。全巻そろうまで復元できません。</p>
        <input type="file" accept=".zip,application/zip" multiple onChange={(e) => pick(e.target.files)} disabled={!!busy} />
        {busy && <p>{busy}</p>}
        {issues.length > 0 && (
          <div className="error">
            <p>取り込めません（今の作品は変更していません）:</p>
            <ul>
              {issues.slice(0, 30).map((m, i) => (
                <li key={i}>{m}</li>
              ))}
            </ul>
          </div>
        )}
        {done && <p className="note">{done}</p>}
      </section>
      {plan && group && (
        <section>
          <h2>プレビュー</h2>
          <table className="kv">
            <tbody>
              <tr><td>バックアップ</td><td>{group.volumes.length} ファイル・作成 {fmtDate(group.volumes[0]!.manifest.createdAt)}・revision {group.sourceDataset.revision}</td></tr>
              <tr><td>作品の期間</td><td>{fmtDate(plan.period.from)} 〜 {fmtDate(plan.period.to)}</td></tr>
              <tr><td>件数</td><td>取込み {plan.counts.incoming}（追加 {plan.counts.new}・同一 {plan.counts.identical}・競合 {plan.counts.conflict}）／ 端末内 {plan.counts.existing}</td></tr>
              <tr><td>番号の再割当</td><td>{plan.counts.renumbered} 件</td></tr>
              <tr><td>台紙</td><td>{plan.templateStatus.map((t) => `${t.templateId} v${t.templateVersion}: ${t.status === 'will-add' ? '追加' : '登録済み'}`).join('、') || 'なし'}</td></tr>
              <tr><td>追加で必要な容量</td><td>画像 約 {fmtBytes(plan.additionalImageBytes)}（作業領域が別に必要）</td></tr>
              {plan.differentCollection && <tr><td>注意</td><td className="error">別の作品集合（別端末・別施設）から作られたバックアップです</td></tr>}
              {plan.artworksMissingTemplate.length > 0 && (
                <tr><td>台紙不足</td><td className="error">{plan.artworksMissingTemplate.length} 件は台紙定義がなく、画像と一覧だけ復元します（ARでは泳がせません。別の版を代用しません）</td></tr>
              )}
            </tbody>
          </table>
          {plan.blockingIssues.length > 0 && (
            <div className="error">
              {plan.blockingIssues.map((i) => (
                <p key={i.message}>{i.message}</p>
              ))}
            </div>
          )}
          {plan.counts.conflict > 0 && (
            <>
              <h3>競合（同じIDで内容が違う作品）</h3>
              {plan.items
                .filter((i) => i.kind === 'conflict')
                .map((i) =>
                  i.kind === 'conflict' ? (
                    <div key={i.incoming.artworkId} className="row">
                      <span>
                        端末内 {i.existing.displayNumber} ばん（更新 {fmtDate(i.existing.updatedAt)}）⇔ バックアップ（更新 {fmtDate(i.incoming.updatedAt)}）
                      </span>
                      <select
                        value={conflicts.get(i.incoming.artworkId) ?? 'keep-existing'}
                        onChange={(e) => setConflicts(new Map(conflicts).set(i.incoming.artworkId, e.target.value as 'keep-existing' | 'add-as-new'))}
                      >
                        <option value="keep-existing">端末内を残す</option>
                        <option value="add-as-new">別作品として追加（{i.assignedNumberIfAdded} ばん）</option>
                      </select>
                    </div>
                  ) : null,
                )}
            </>
          )}
          {plan.facilityDiffers && (
            <label className="inline">
              施設設定:
              <select value={facility} onChange={(e) => setFacility(e.target.value as 'keep-current' | 'use-backup')}>
                <option value="keep-current">端末内の施設設定を使う</option>
                <option value="use-backup">バックアップの施設設定を使う</option>
              </select>
            </label>
          )}
          <div className="row">
            <button onClick={() => (setPlan(null), setGroup(null))}>やめる</button>
            <button className="primary" disabled={plan.blockingIssues.length > 0 || !!busy} onClick={apply}>
              復元を確定する
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

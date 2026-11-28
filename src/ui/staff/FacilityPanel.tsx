import { useEffect, useState } from 'react';
import type { FacilityValidationIssue } from '../../../contracts/facility';
import { validateFacility } from '../../facility/validate';
import type { StoredFacilityConfig } from '../../storage/repository';
import type { AppCtx } from '../App';
import { fmtDate } from '../common';

/**
 * 施設設定。現地未設定とデモを区別して表示する。
 * 実測値は JSON（schemas/facility.schema.json 形式、status=measured）を取り込み、意味検証に通ったものだけ保存する。
 * 図面の画素をメートルとして扱う編集機能は持たない。
 */
export function FacilityPanel({ ctx }: { ctx: AppCtx }) {
  const repo = ctx.svc.repo;
  const [stored, setStored] = useState<StoredFacilityConfig | null>(null);
  const [issues, setIssues] = useState<FacilityValidationIssue[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = () => repo.facilityConfig().then((s) => setStored(s ?? null));
  useEffect(() => void load(), []);

  const importFile = async (f: File | undefined) => {
    if (!f) return;
    setMsg(null);
    let raw: unknown;
    try {
      raw = JSON.parse(await f.text());
    } catch {
      setIssues([{ path: '', code: 'json', message: 'JSONとして読めません' }]);
      return;
    }
    const v = validateFacility(raw, 'production');
    setIssues(v.issues as FacilityValidationIssue[]);
    if (!v.ok) return;
    if (v.config!.status !== 'measured') {
      setIssues([{ path: 'status', code: 'not-measured', message: '実測済み（status: measured）の設定だけを取り込みます' }]);
      return;
    }
    const cur = stored?.config;
    if (cur && cur.facilityId === v.config!.facilityId && v.config!.revision <= cur.revision && cur.status === 'measured') {
      setIssues([{ path: 'revision', code: 'revision-not-increased', message: `同じ施設の設定を更新するときは revision を ${cur.revision + 1} 以上にしてください（位置合わせを無効化するため）` }]);
      return;
    }
    if (!confirm(`施設設定 ${v.config!.facilityId} rev${v.config!.revision} を保存しますか？ 以前の位置合わせは使えなくなります。`)) return;
    try {
      await repo.saveFacilityConfig(v.config!);
      setMsg('保存しました。実機での位置合わせ・館内試験は別途必要です。');
      void load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const c = stored?.config;
  return (
    <div className="panel">
      <section>
        <h2>現在の施設設定</h2>
        {c ? (
          <table className="kv">
            <tbody>
              <tr><td>ID / revision</td><td>{c.facilityId} rev{c.revision}</td></tr>
              <tr><td>状態</td><td>{c.status === 'unconfigured' ? '現地未設定（実測値なし）' : c.status === 'measured' ? '実測値あり（実機AR合格とは別）' : c.status}</td></tr>
              <tr><td>区画 / 開口 / 基準点</td><td>{c.zones.length} / {c.portals.length} / {c.landmarks.length}</td></tr>
              {c.status === 'measured' && <tr><td>実測</td><td>{c.measurement.recordedAt}・{c.measurement.method}</td></tr>}
              <tr><td>保存日時</td><td>{fmtDate(stored?.savedAt)}</td></tr>
            </tbody>
          </table>
        ) : (
          <p>…</p>
        )}
        {c?.status === 'unconfigured' && (
          <p className="muted">建物全体を探索対象とする前提は変えていません。空の区画は「探索範囲が狭い」という決定ではありません。</p>
        )}
      </section>
      <section>
        <h2>実測した施設設定を取り込む</h2>
        <p className="muted">
          区画の輪郭（m）、開口部、床高、遊泳高さ、スタッフ席付近の既存の床の目印 A/B（＋確認点C）と A/B 間の実測距離を含む JSON。架空デモ設定は取り込めません。
        </p>
        <input type="file" accept="application/json,.json" onChange={(e) => importFile(e.target.files?.[0])} />
        {issues && issues.length > 0 && (
          <ul className="error">
            {issues.map((i, k) => (
              <li key={k}>
                {i.path && <code>{i.path}</code>} {i.message}
              </li>
            ))}
          </ul>
        )}
        {msg && <p className="note">{msg}</p>}
      </section>
      <section>
        <h2>架空デモ施設（計算確認用）</h2>
        <p>
          <label className="inline">
            <input type="checkbox" checked={ctx.session.demoFacility} onChange={(e) => ctx.setSession({ demoFacility: e.target.checked })} />
            この起動中だけ、探索・模擬表示で架空デモ施設を使う
          </label>
        </p>
        <p className="muted">デモA/Bは実際の部屋ではありません。保存されず、アプリを閉じると解除されます。デモでの表示はAR成功の根拠になりません。</p>
      </section>
    </div>
  );
}

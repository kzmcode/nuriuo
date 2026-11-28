import { useEffect, useState } from 'react';
import { resolveFacility, type ResolvedFacility } from '../../app/facility';
import {
  EMPTY_DEVICE_RECORD,
  TEST_ITEMS,
  buildInfo,
  downloadJson,
  probeCapabilities,
  requestPersistence,
  storageStatus,
  type CapabilityProbe,
  type DeviceRecord,
  type StorageStatus,
  type TestRecord,
  type TestResult,
} from '../../diagnostics/diagnostics';
import { checkForUpdate, currentBuildId, updateState } from '../../pwa/register';
import { catalog } from '../../templates/templates';
import type { AppCtx } from '../App';
import { fmtBytes, fmtDate } from '../common';

/** F-14 / ENV-05 診断。未実施の試験を合格と表示しない。カメラ映像は扱わない。 */
export function DiagnosticsPanel({ ctx }: { ctx: AppCtx }) {
  const repo = ctx.svc.repo;
  const [cap, setCap] = useState<CapabilityProbe | null>(null);
  const [st, setSt] = useState<StorageStatus | null>(null);
  const [device, setDevice] = useState<DeviceRecord>(EMPTY_DEVICE_RECORD);
  const [tests, setTests] = useState<Record<string, TestRecord>>({});
  const [count, setCount] = useState<number | null>(null);
  const [fac, setFac] = useState<ResolvedFacility | null>(null);
  const [swBuild, setSwBuild] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    setCap(probeCapabilities());
    storageStatus().then(setSt);
    repo.getMeta<DeviceRecord>('deviceRecord').then((d) => d && setDevice(d));
    repo.getMeta<Record<string, TestRecord>>('testRecords').then((t) => t && setTests(t));
    repo.countArtworks().then(setCount);
    resolveFacility(repo, false).then(setFac);
    currentBuildId().then(setSwBuild);
  }, [repo]);

  const saveDevice = async () => {
    const d = { ...device, updatedAt: new Date().toISOString() };
    await repo.setMeta('deviceRecord', d);
    setDevice(d);
    setSaved('端末情報を保存しました');
  };
  const setTest = async (id: string, patch: Partial<TestRecord>) => {
    const next = { ...tests, [id]: { result: '未実施' as TestResult, notes: '', ...tests[id], ...patch, updatedAt: new Date().toISOString() } };
    setTests(next);
    await repo.setMeta('testRecords', next);
  };
  const info = buildInfo();
  const u = updateState();

  const exportAll = () =>
    downloadJson(`nuriuo-diagnostics-${new Date().toISOString().replace(/[:.]/g, '-')}.json`, {
      note: '作品画像・カメラ映像は含まない',
      build: info,
      serviceWorker: { ...u, buildId: swBuild },
      capabilities: cap,
      storage: st,
      artworkCount: count,
      facility: fac && { id: fac.config?.facilityId, revision: fac.config?.revision, status: fac.config?.status, issues: fac.validation.issues },
      templateCatalogVersion: catalog.catalogVersion,
      deviceRecord: device,
      tests,
    });

  const rows: [string, string][] = cap
    ? [
        ['起動方法', cap.displayMode === 'standalone' ? 'ホーム画面PWA' : cap.displayMode === 'browser' ? 'ブラウザーのタブ' : '不明'],
        ['HTTPS（安全な接続）', cap.secureContext],
        ['WebGL / WebGL2', `${cap.webgl} / ${cap.webgl2}`],
        ['カメラAPI', cap.getUserMedia],
        ['向きセンサー / 許可API', `${cap.deviceOrientationEvent} / ${cap.orientationPermissionApi}`],
        ['WebAssembly / SIMD', `${cap.wasm} / ${cap.wasmSimd}`],
        ['IndexedDB', cap.indexedDB],
        ['Service Worker', cap.serviceWorker],
        ['ファイル共有API', cap.webShareFiles],
        ['navigator.xr（参考。8th Wallの可否判断には使わない）', cap.navigatorXr],
        ['画面 / DPR / CPU数', `${cap.screen} / ${cap.devicePixelRatio} / ${cap.hardwareConcurrency ?? '不明'}`],
        ['User-Agent（機種の断定には使わない）', cap.userAgent],
      ]
    : [];

  return (
    <div className="panel">
      <section>
        <h2>版</h2>
        <table className="kv">
          <tbody>
            <tr><td>アプリ</td><td>ぬりうお {info.appVersion}（{info.mode}、ビルド {fmtDate(info.buildTime)}）</td></tr>
            <tr><td>Service Worker</td><td>{u.state}{swBuild ? `（${swBuild}）` : ''} <button onClick={() => checkForUpdate()}>更新を確認</button></td></tr>
            <tr><td>ARエンジン</td><td>{info.enginePackage}（AR開始時に読込）</td></tr>
            <tr><td>描画</td><td>{info.threePackage}</td></tr>
            <tr><td>施設設定</td><td>{fac ? `${fac.config?.facilityId ?? '—'} rev${fac.config?.revision ?? '—'}（${fac.config?.status ?? 'エラー'}）` : '…'}</td></tr>
            <tr><td>台紙カタログ</td><td>v{catalog.catalogVersion}（すべて proposal）</td></tr>
            <tr><td>作品数</td><td>{count ?? '…'}</td></tr>
          </tbody>
        </table>
      </section>
      <section>
        <h2>保存領域</h2>
        <p>
          使用量 {fmtBytes(st?.usageBytes)} ／ 上限の推定 {fmtBytes(st?.quotaBytes)} ／ 永続化 {st?.persisted == null ? '不明' : st.persisted ? '許可済み' : '未許可'}
        </p>
        <p className="muted">推定値は参考です。永続化が許可されても、端末故障・消去に備えた端末外バックアップは必要です。</p>
        <button
          onClick={async () => {
            const r = await requestPersistence();
            setSaved(`永続化の要求結果: ${r == null ? '不明・未対応' : r ? '許可' : '不許可'}`);
            storageStatus().then(setSt);
          }}
        >
          永続化を要求する
        </button>
      </section>
      <section>
        <h2>端末の機能（権限は要求しません）</h2>
        <table className="kv">
          <tbody>
            {rows.map(([k, v]) => (
              <tr key={k}>
                <td>{k}</td>
                <td>{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section>
        <h2>端末情報（スタッフが記入）</h2>
        <p className="muted">設定アプリ →「一般」→「情報」で確認した機種名・OS版を記入してください。自動推定はしません。</p>
        <div className="form">
          {(
            [
              ['model', '機種名（例: 設定アプリの「機種名」）'],
              ['osVersion', 'iOS / iPadOS のバージョン'],
              ['safariVersion', 'Safari のバージョン（分かる範囲）'],
              ['freeStorage', '空き容量（設定アプリの表示）'],
              ['notes', 'メモ'],
            ] as const
          ).map(([k, label]) => (
            <label key={k}>
              {label}
              <input value={device[k]} onChange={(e) => setDevice({ ...device, [k]: e.target.value })} />
            </label>
          ))}
          <button onClick={saveDevice}>保存</button> <span className="muted">最終更新 {fmtDate(device.updatedAt)}</span>
        </div>
      </section>
      <section>
        <h2>実機・現地試験の記録</h2>
        <p className="muted">結果は実施者が記入します。初期値はすべて「未実施」です。自動試験の結果ではありません。</p>
        <table className="tests">
          <tbody>
            {TEST_ITEMS.map((t) => {
              const r = tests[t.id];
              return (
                <tr key={t.id} className={`res-${r?.result ?? '未実施'}`}>
                  <td>{t.id}</td>
                  <td>{t.title}</td>
                  <td>
                    <select value={r?.result ?? '未実施'} onChange={(e) => setTest(t.id, { result: e.target.value as TestResult })}>
                      {t.allowed.map((a) => (
                        <option key={a}>{a}</option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <input placeholder="条件・観測値" defaultValue={r?.notes ?? ''} onBlur={(e) => e.target.value !== (r?.notes ?? '') && setTest(t.id, { notes: e.target.value })} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
      <div className="row">
        <button className="primary" onClick={exportAll}>
          診断ログを書き出す（JSON）
        </button>
        {saved && <span className="muted">{saved}</span>}
      </div>
    </div>
  );
}

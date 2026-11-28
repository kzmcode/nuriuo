/**
 * スタッフ向け診断（F-14, ENV-05, docs/03 §3.2）。
 * - 権限を要求しない能力確認だけを行う。
 * - 機種・OSは User-Agent から断定せず、スタッフの手入力欄で記録する。
 * - 取得できない値は「不明」とし、ダミー値を入れない。カメラ映像・作品画像はログに含めない。
 */
import type { Capability } from '../../contracts/ar-adapter';

export interface CapabilityProbe {
  readonly secureContext: Capability;
  readonly displayMode: 'standalone' | 'browser' | 'unknown';
  readonly webgl: Capability;
  readonly webgl2: Capability;
  readonly getUserMedia: Capability;
  readonly deviceOrientationEvent: Capability;
  /** iOS 13+ の DeviceOrientationEvent.requestPermission の有無（あれば許可操作が必要）。 */
  readonly orientationPermissionApi: Capability;
  readonly wasm: Capability;
  readonly wasmSimd: Capability;
  readonly indexedDB: Capability;
  readonly storageEstimate: Capability;
  readonly storagePersist: Capability;
  readonly serviceWorker: Capability;
  readonly webShareFiles: Capability;
  readonly navigatorXr: Capability;
  readonly userAgent: string;
  readonly screen: string;
  readonly devicePixelRatio: number;
  readonly hardwareConcurrency: number | null;
}

const yn = (b: boolean): Capability => (b ? 'supported' : 'unsupported');

/** WebAssembly SIMD の検出用最小モジュール（v128 命令を含む）。validate だけで実行しない。 */
const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);

export function probeCapabilities(): CapabilityProbe {
  const canvas = document.createElement('canvas');
  let webgl: Capability = 'unknown';
  let webgl2: Capability = 'unknown';
  try {
    webgl2 = yn(!!canvas.getContext('webgl2'));
    webgl = webgl2 === 'supported' ? 'supported' : yn(!!document.createElement('canvas').getContext('webgl'));
  } catch {
    /* unknown のまま */
  }
  const standalone =
    (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches) || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  let wasmSimd: Capability = 'unknown';
  try {
    wasmSimd = typeof WebAssembly === 'object' ? yn(WebAssembly.validate(SIMD_PROBE)) : 'unsupported';
  } catch {
    wasmSimd = 'unknown';
  }
  const DOE = (window as unknown as { DeviceOrientationEvent?: { requestPermission?: unknown } }).DeviceOrientationEvent;
  return {
    secureContext: yn(window.isSecureContext),
    displayMode: typeof window.matchMedia === 'function' ? (standalone ? 'standalone' : 'browser') : 'unknown',
    webgl,
    webgl2,
    getUserMedia: yn(!!navigator.mediaDevices?.getUserMedia),
    deviceOrientationEvent: yn(!!DOE),
    orientationPermissionApi: yn(typeof DOE?.requestPermission === 'function'),
    wasm: yn(typeof WebAssembly === 'object'),
    wasmSimd,
    indexedDB: yn(typeof indexedDB !== 'undefined'),
    storageEstimate: yn(!!navigator.storage?.estimate),
    storagePersist: yn(!!navigator.storage?.persist),
    serviceWorker: yn('serviceWorker' in navigator),
    webShareFiles: yn(typeof navigator.canShare === 'function'),
    navigatorXr: yn('xr' in navigator),
    userAgent: navigator.userAgent,
    screen: `${screen.width}x${screen.height}`,
    devicePixelRatio: window.devicePixelRatio,
    hardwareConcurrency: navigator.hardwareConcurrency ?? null,
  };
}

export interface StorageStatus {
  readonly usageBytes: number | null;
  readonly quotaBytes: number | null;
  readonly persisted: boolean | null;
}

export async function storageStatus(): Promise<StorageStatus> {
  let usageBytes: number | null = null, quotaBytes: number | null = null, persisted: boolean | null = null;
  try {
    const e = await navigator.storage?.estimate?.();
    usageBytes = e?.usage ?? null;
    quotaBytes = e?.quota ?? null;
  } catch {
    /* 不明 */
  }
  try {
    persisted = (await navigator.storage?.persisted?.()) ?? null;
  } catch {
    /* 不明 */
  }
  return { usageBytes, quotaBytes, persisted };
}

/** 永続化を要求する。拒否・未対応でも作品の利用は止めない。結果は参考値。 */
export async function requestPersistence(): Promise<boolean | null> {
  try {
    return (await navigator.storage?.persist?.()) ?? null;
  } catch {
    return null;
  }
}

/** スタッフが手で記録する端末情報。 */
export interface DeviceRecord {
  model: string;
  osVersion: string;
  safariVersion: string;
  freeStorage: string;
  notes: string;
  updatedAt: string | null;
}

export const EMPTY_DEVICE_RECORD: DeviceRecord = { model: '', osVersion: '', safariVersion: '', freeStorage: '', notes: '', updatedAt: null };

export type TestResult = '未実施' | '合格' | '条件付き' | '未達' | '不合格' | '対象外';

export interface TestItem {
  readonly id: string;
  readonly title: string;
  readonly kind: 'gate' | 'acceptance';
  readonly allowed: readonly TestResult[];
}

const GATE: TestResult[] = ['未実施', '合格', '条件付き', '未達'];
const ACC: TestResult[] = ['未実施', '合格', '不合格', '対象外'];

/** docs/03 G0〜G7 と docs/07 の実機・現地試験。初期値はすべて未実施。 */
export const TEST_ITEMS: readonly TestItem[] = [
  ...[
    ['G0', '実機・配布条件を記録する'],
    ['G1', 'Safariとホーム画面PWAで平行移動を追跡できる'],
    ['G2', '既存の目印で館内座標を合わせる'],
    ['G3', '建物全体を一周して戻れる'],
    ['G4', '魚が部屋の間を泳ぎ、端末は独立して動ける'],
    ['G5', '撮影・画面ロック・追跡リセットから復帰できる'],
    ['G6', '作品数が増えても探索の応答性を保てる'],
    ['G7', '初回起動・再訪・ネットワーク断を区別する'],
  ].map(([id, title]) => ({ id: id!, title: title!, kind: 'gate' as const, allowed: GATE })),
  ...[
    ['ENV-01', 'Safariで起動し診断を確認'],
    ['ENV-02', 'ホーム画面PWAで起動'],
    ['ENV-03', 'カメラ許可を拒否して再試行'],
    ['ENV-04', '公開先・AR配布物・外部通信先と利用条件'],
    ['ENV-05', 'スタッフ診断画面の確認'],
    ['CAM-01', '撮影→確認→AR→撮影の切替'],
    ['CAM-02', 'AR中の画面ロック・アプリ切替'],
    ['CAM-03', '探索終了でカメラ停止'],
    ['CAP-01', 'F01〜F04の印刷・撮影'],
    ['CAP-02', '白い塗り残し・薄い色の保持'],
    ['CAP-03', '傾き撮影の補正'],
    ['CAP-04', '台紙の手動選択'],
    ['CAP-05', '台紙名・目印の混入なし'],
    ['CAP-06', '保存の連打・再試行'],
    ['CAP-07', '画像処理・保存の失敗'],
    ['CAP-08', '未準備台紙の選択不可'],
    ['CAP-09', '背面カメラで撮影し手動四点補正'],
    ['DATA-01', '再起動・端末再起動後の保持'],
    ['DATA-02', 'アプリ更新後の保持'],
    ['DATA-03', '1,200作品での一覧・再起動・更新'],
    ['DATA-04', '別環境への書出し・復元'],
    ['DATA-05', '同じバックアップの再取込み'],
    ['DATA-06', '壊れたバックアップの拒否'],
    ['DATA-07', '保存容量不足'],
    ['DATA-08', '台紙の新版追加後の旧作品'],
    ['DATA-09', 'SafariタブとPWAそれぞれの保存'],
    ['DATA-10', '復元の中断と再試行'],
    ['DATA-11', '台紙資産だけ不足するバックアップ'],
    ['UPD-01', '処理中のアプリ更新の延期'],
    ['AR-01', '既存基準点による位置合わせ'],
    ['AR-02', '静止基準の空間固定'],
    ['AR-03', '建物内一周'],
    ['AR-04', '小上がりと土間の往復'],
    ['AR-05', '追跡喪失からの復帰'],
    ['AR-06', '終了・再開後の再位置合わせ'],
    ['VIS-01', '4種の塗り絵の遊泳表示'],
    ['VIS-02', '魚は自動で泳ぎ端末に追従しない'],
    ['VIS-03', '部屋間の連続移動'],
    ['VIS-04', '画面外の魚が経路上にいる'],
    ['VIS-05', '多数保存時に選択魚を表示'],
    ['VIS-06', '壁越しの遮蔽'],
    ['VIS-07', '初期版は鑑賞・探索のみ'],
    ['UI-01', '低学年・高学年の操作'],
    ['UI-02', 'スタッフ・子どもの登録'],
    ['UI-03', '「つぎのひと」での交代'],
    ['UI-04', '子ども画面と管理画面の分離'],
    ['UI-05', '表示名・識別子'],
    ['UI-06', '非表示・再表示・削除確認'],
    ['NET-01', '館内Wi-Fiで初回起動と更新'],
    ['NET-02', '読込後の通信断'],
    ['NET-03', '完全オフラインでの新規起動'],
    ['PERF-01', '表示数ごとの描画速度'],
    ['PERF-02', '連続利用後の発熱・メモリ'],
  ].map(([id, title]) => ({ id: id!, title: title!, kind: 'acceptance' as const, allowed: ACC })),
];

export interface TestRecord {
  result: TestResult;
  notes: string;
  updatedAt: string | null;
}

export function buildInfo() {
  return {
    appVersion: __APP_VERSION__,
    buildTime: __BUILD_TIME__,
    enginePackage: __ENGINE_PACKAGE__,
    threePackage: `three@${__THREE_PACKAGE_VERSION__}`,
    mode: import.meta.env.MODE,
  };
}

export function downloadJson(fileName: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  downloadBlob(fileName, blob);
}

export function downloadBlob(fileName: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

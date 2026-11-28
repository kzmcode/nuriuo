/**
 * ぬりうおの設計契約。SDKの実装・モック・動作確認済みコードではない。
 *
 * 本ファイルに8th Wallの未確認APIを実在するように追加しない。
 * 実際のSDK呼出しは、採用した配布版の公式例を確認したアダプターが実装する。
 * 依存パッケージなし。HTMLCanvasElementはブラウザー標準のDOM型を利用する。
 */

export type WorldEpoch = string;
export type ScaleMode = "absolute" | "responsive";
export type Capability = "supported" | "unsupported" | "unknown";

/** 右手系、Y上向き。単位は同じフレームのscaleStatusで判断する。 */
export interface WorldVector3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** 正規化された回転。成分順はx,y,z,w。 */
export interface Quaternion {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
}

/** WebGL/Three.jsと同じ列優先。ベクトルは列ベクトルとして右から掛ける。 */
export type Matrix4ColumnMajor = readonly [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

/** カメラの世界内姿勢。回転はカメラ座標から世界座標への向き。 */
export interface CameraPose {
  readonly position: WorldVector3;
  readonly orientation: Quaternion;
}

export type TrackingStatus =
  | "not-started"
  | "initializing"
  | "tracking"
  | "limited"
  | "lost"
  | "unknown"
  | "stopped"
  | "error";

/**
 * readyはアプリが採用条件を確認した状態。架空のSDK完了イベントではない。
 * baseline-onlyは実測基準距離を使ったアプリ側の判断であり、SDKの保証ではない。
 * absoluteのreadyでworldUnitsPerMeterは必ず1。
 * responsiveのcalibratedでのみ実測校正による比率を使う。
 */
export type ScaleStatus =
  | {
      readonly mode: "absolute";
      readonly state: "unknown" | "estimating";
      readonly worldUnitsPerMeter: null;
      readonly evidence: "none";
    }
  | {
      readonly mode: "absolute";
      readonly state: "ready";
      readonly worldUnitsPerMeter: 1;
      readonly evidence: "sdk-and-baseline" | "baseline-only";
    }
  | {
      readonly mode: "responsive";
      readonly state: "uncalibrated";
      readonly worldUnitsPerMeter: null;
      readonly evidence: "none";
    }
  | {
      readonly mode: "responsive";
      readonly state: "calibrated";
      /** 正の有限数。推定水平距離 / 館内の実測水平距離。 */
      readonly worldUnitsPerMeter: number;
      readonly evidence: "measured-baseline";
    };

export interface ARFrame {
  /** 座標リセット・停止・再起動で変わる。以前の値を再利用しない。 */
  readonly worldEpoch: WorldEpoch;
  /** 単調増加のフレーム時刻。作品の作成日時とは異なる。 */
  readonly timestampMs: number;
  /** 利用できない時はnull。直前の値を新しい実測値として返さない。 */
  readonly pose: CameraPose | null;
  readonly projection: Matrix4ColumnMajor | null;
  readonly trackingStatus: TrackingStatus;
  readonly scaleStatus: ScaleStatus;
}

export type CameraActiveOwner = "capture" | "ar";
export type CameraOwner = "none" | CameraActiveOwner;

export interface CameraLease<Owner extends CameraActiveOwner = CameraActiveOwner> {
  /** アプリ内の不透明な取得識別子。権限トークン・SDKのキーではない。 */
  readonly leaseId: string;
  readonly owner: Owner;
}

export type CameraOwnership =
  | { readonly owner: "none"; readonly phase: "idle"; readonly leaseId: null }
  | {
      readonly owner: CameraActiveOwner;
      readonly phase: "starting" | "running" | "stopping";
      readonly leaseId: string;
    };

/**
 * 登録撮影とARの両方が利用するアプリ共通の調停役。
 * acquire / releaseを直列化し、競合中は拒否または待機させる。
 * 他の所有者のカメラを勝手に奪わない。
 * releaseはSDK停止または撮影MediaStreamTrack停止の完了後に行う。
 */
export interface CameraAccessCoordinator {
  acquire<Owner extends CameraActiveOwner>(owner: Owner): Promise<CameraLease<Owner>>;
  release(lease: CameraLease): Promise<void>;
  getOwnership(): CameraOwnership;
}

export interface CapabilityReport {
  readonly secureContext: Capability;
  readonly webgl: Capability;
  readonly camera: Capability;
  readonly deviceOrientation: Capability;
  readonly wasmSimd: Capability;
  readonly displayMode: "browser" | "standalone" | "unknown";
  /** 8th Wall経由の可否をWebXRの有無だけで決めない。 */
  readonly nativeWebXR: Capability;
  /** 機種やOSをUAから推測した場合は実機確認済みとしない。 */
  readonly notes: readonly string[];
}

export interface ARStartOptions {
  readonly canvas: HTMLCanvasElement;
  readonly cameraLease: CameraLease<"ar">;
  readonly scaleMode: ScaleMode;
  readonly cameraFacing: "environment";
}

/** カメラが実際に描画されている領域で正規化した座標。各値は0〜1。 */
export interface CameraViewportPoint {
  readonly x: number;
  readonly y: number;
}

export interface HitCandidate {
  readonly worldEpoch: WorldEpoch;
  readonly position: WorldVector3;
  readonly orientation: Quaternion | null;
  readonly source:
    | "feature-point"
    | "estimated-surface"
    | "detected-surface"
    | "unspecified"
    | "unknown";
  /** エンジン座標の単位。メートルへ無条件に読み替えない。 */
  readonly distanceWorldUnits: number | null;
}

export type EpochChangeReason =
  | "start"
  | "stop"
  | "staff-reset"
  | "tracking-reset"
  | "resume-unverified"
  | "camera-switch"
  | "coordinate-discontinuity";

export interface ARStatusSnapshot {
  readonly worldEpoch: WorldEpoch;
  readonly trackingStatus: TrackingStatus;
  readonly scaleStatus: ScaleStatus;
  readonly epochChangeReason: EpochChangeReason | null;
  /** 診断用。子ども向け画面にSDK例外を直接表示しない。 */
  readonly diagnosticMessage: string | null;
}

export interface ARDiagnostics {
  readonly adapterName: string;
  readonly engineDistribution: string | null;
  readonly engineVersion: string | null;
  readonly rendererVersion: string | null;
  readonly currentStatus: ARStatusSnapshot;
  readonly lastFrameTimeMs: number | null;
  readonly resetCount: number;
}

/**
 * 建物座標Bから世界座標Wへの変換。魚はこの下に置き、カメラの子にしない。
 * 使用条件:
 *  - alignment.worldEpoch === frame.worldEpoch
 *  - 館内設定のID・revisionが一致
 *  - スケールモードが一致し、同一モードで校正済み
 *  - 追跡が表示に使える状態
 * reset/stop/start/不明な復帰時は必ず破棄。作品保存とは切り離す。
 */
export interface BuildingAlignment {
  readonly facilityId: string;
  readonly facilityRevision: number;
  readonly worldEpoch: WorldEpoch;
  readonly scaleMode: ScaleMode;
  readonly worldFromBuilding: Matrix4ColumnMajor;
  readonly primaryLandmarkIds: readonly [string, string];
  readonly baselineDistanceMeters: number;
  readonly observedDistanceWorldUnits: number;
  readonly alignedAtMonotonicMs: number;
}

export interface ARAdapter {
  /** 権限要求は行わない。診断可能な事実だけを返す。 */
  probeCapabilities(): Promise<CapabilityReport>;
  /** ユーザー操作から呼ぶ。カメラleaseの取得後にだけ実行する。 */
  start(options: ARStartOptions): Promise<{ readonly worldEpoch: WorldEpoch }>;
  /**
   * カメラを閉じ、イベント・描画を停止。複数回呼んでも安全に完了する。
   * 完了後に呼出し側がcameraLeaseを解放する。旧alignmentは無効。
   */
  stop(): Promise<void>;
  /** 画面座標変換はUI層で行う。候補なしは空配列。床点を保証しない。 */
  hitTest(point: CameraViewportPoint): Promise<readonly HitCandidate[]>;
  subscribeFrame(listener: (frame: ARFrame) => void): () => void;
  subscribeStatus(listener: (status: ARStatusSnapshot) => void): () => void;
  /** 新しいworldEpochを発行し、旧位置合わせを必ず無効にする。 */
  resetTracking(reason: EpochChangeReason): Promise<WorldEpoch>;
  getDiagnostics(): ARDiagnostics;
}

/**
 * ぬりうおの館内データ設計契約。描画・測量・ルート探索の実装ではない。
 * 対応スキーマ: schemas/facility.schema.json (JSON Schema 2020-12)
 *
 * 実寸未入力の間取り画像をメートルに見せない。
 * synthetic-demoを本番の未設定状態への自動フォールバックに使わない。
 */

export interface PointXZ {
  readonly x: number;
  readonly z: number;
}

export interface PositionMeters {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface CoordinateSystem {
  readonly units: "m";
  readonly handedness: "right";
  readonly up: "+Y";
  readonly planRight: "+X";
  readonly planDown: "+Z";
}

export interface ReferencePlan {
  readonly path: string;
  readonly usage: "reference-only";
  readonly measurementsProvided: false;
  readonly note: string;
}

export interface FacilityZone {
  readonly id: string;
  readonly label: string;
  /**
   * 3点以上の単純多角形。最後から最初へ暗黙に閉じる。
   * 終点として最初の点を重複させない。自己交差を許さない。
   */
  readonly polygonXZ: readonly PointXZ[];
  /** 館内原点に対する実測床高。エンジンの推定Y=0とは独立。 */
  readonly floorY: number;
  /** floorYを基準とした高さ。0 <= min < max。 */
  readonly swimHeightAboveFloor: {
    readonly min: number;
    readonly max: number;
  };
}

export interface FacilityPortal {
  readonly id: string;
  readonly label: string;
  /** 異なる、存在する2つの部屋ID。 */
  readonly zoneIds: readonly [string, string];
  /** 通過できる開口の水平区間。始点と終点は異なる。 */
  readonly startXZ: PointXZ;
  readonly endXZ: PointXZ;
  /** 開口が通過可能な館内絶対Y範囲。min < max。 */
  readonly passageY: {
    readonly min: number;
    readonly max: number;
  };
}

export interface FloorLandmark {
  readonly id: string;
  readonly label: string;
  readonly zoneId: string;
  readonly kind: "existing-floor-feature" | "synthetic";
  readonly position: PositionMeters;
  readonly description: string;
}

export interface FloorAlignmentConfig {
  readonly mode: "two-floor-landmarks-plus-gravity";
  readonly primaryLandmarkIds: readonly [string, string];
  readonly checkLandmarkIds: readonly string[];
  /** 実際のA/B水平距離。デモの場合だけ人工的な数値。正の有限数。 */
  readonly baselineDistanceMeters: number;
  readonly distanceSource: "measured" | "synthetic";
}

export interface MeasurementRecord {
  readonly recordedAt: string;
  readonly method: string;
  readonly notes: string;
}

interface FacilityCommon {
  readonly $schema: string;
  readonly schemaVersion: 1;
  readonly facilityId: string;
  /** 館内形状や基準点変更で増やし、既存alignmentを無効にする。 */
  readonly revision: number;
  readonly displayName: string;
  readonly coordinateSystem: CoordinateSystem;
  readonly referencePlan: ReferencePlan | null;
  readonly notes: readonly string[];
}

export interface UnconfiguredFacility extends FacilityCommon {
  readonly purpose: "real-facility";
  readonly status: "unconfigured";
  readonly measurement: null;
  readonly zones: readonly [];
  readonly portals: readonly [];
  readonly landmarks: readonly [];
  readonly alignment: null;
}

export interface SyntheticDemoFacility extends FacilityCommon {
  readonly purpose: "synthetic-demo";
  readonly status: "demo";
  readonly referencePlan: null;
  readonly measurement: null;
  readonly zones: readonly FacilityZone[];
  readonly portals: readonly FacilityPortal[];
  readonly landmarks: readonly (FloorLandmark & { readonly kind: "synthetic" })[];
  readonly alignment: FloorAlignmentConfig & { readonly distanceSource: "synthetic" };
}

/** measuredは寸法データが入力済みという意味。実機AR合格を意味しない。 */
export interface MeasuredFacility extends FacilityCommon {
  readonly purpose: "real-facility";
  readonly status: "measured";
  readonly measurement: MeasurementRecord;
  readonly zones: readonly FacilityZone[];
  readonly portals: readonly FacilityPortal[];
  readonly landmarks: readonly (FloorLandmark & { readonly kind: "existing-floor-feature" })[];
  readonly alignment: FloorAlignmentConfig & { readonly distanceSource: "measured" };
}

export type FacilityConfig =
  | UnconfiguredFacility
  | SyntheticDemoFacility
  | MeasuredFacility;

/**
 * JSON Schemaの構造検証に加えて、読込時に必要な意味検証:
 * - IDの一意性と参照先の存在
 * - 多角形の自己交差、開口の非ゼロ幅、min/maxの大小
 * - 開口が両方の接続部屋の境界に対応していること
 * - ランドマーク位置が所属部屋・床高と一致すること
 * - primaryの2点が同一床高で、水平距離がbaselineDistanceMetersと整合すること
 * - check点がprimary点と別であること
 * - 本番運用でpurpose=synthetic-demoを受け付けないこと
 * 許容誤差は検証した測量精度に合わせて定め、図面から推測しない。
 */
export interface FacilityValidationIssue {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

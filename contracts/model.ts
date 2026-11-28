/**
 * ぬりうお: 永続作品・データ集合・バックアップの初期契約。
 * 依存ライブラリー・ブラウザーAPIへの依存なし。実装コードではない。
 * string aliasは検証を行わない。境界でschema・実体・相互関係を検査する。
 */

export type UUID = string;
export type ISODateTime = string;
export type Sha256Hex = string;
export type RepositoryRelativePath = string;
export type ArchiveRelativePath = string;
export type TemplateId = string;
export type TemplateVersion = string;
export type DatasetId = UUID;
export type CollectionId = UUID;

export type ImageMimeType = 'image/png' | 'image/webp';

export interface ImageReference {
  readonly sha256: Sha256Hex;
  readonly mimeType: ImageMimeType;
  readonly byteLength: number;
  readonly width: number;
  readonly height: number;
}

/** 作品そのもの。実行中のAR座標・遊泳状態・原寸撮影写真は含めない。 */
export interface ArtworkRecord {
  readonly artworkId: UUID;
  readonly displayNumber: number;
  readonly templateId: TemplateId;
  readonly templateVersion: TemplateVersion;
  readonly createdAt: ISODateTime;
  readonly updatedAt: ISODateTime;
  readonly title?: string;
  readonly creatorLabel?: string;
  readonly visibility: 'visible' | 'hidden';
  readonly texture: ImageReference;
  readonly thumbnail: ImageReference;
}

/** IndexedDBのartworksキーは[datasetId, artwork.artworkId]。 */
export interface StoredArtworkRecord {
  readonly datasetId: DatasetId;
  readonly artwork: ArtworkRecord;
}

/** collectionIdは施設の作品集合の識別子。作者や子どものアカウントではない。 */
export interface DatasetRecord {
  readonly schemaVersion: 1;
  readonly datasetId: DatasetId;
  readonly collectionId: CollectionId;
  readonly revision: number;
  readonly createdAt: ISODateTime;
  readonly updatedAt: ISODateTime;
}

/** 短いDBトランザクションで切り替える唯一の有効集合ポインター。 */
export interface ActiveDatasetPointer {
  readonly key: 'activeDatasetId';
  readonly value: DatasetId;
}

export type BackupFileKind =
  | 'artwork-records'
  | 'facility-config'
  | 'image'
  | 'template-definition'
  | 'template-asset';

export interface BackupFileEntry {
  readonly path: ArchiveRelativePath;
  readonly kind: BackupFileKind;
  readonly byteLength: number;
  readonly sha256: Sha256Hex;
}

export interface BackupTemplateReference {
  readonly templateId: TemplateId;
  readonly templateVersion: TemplateVersion;
  readonly definitionSha256: Sha256Hex;
}

export interface BackupVolume {
  readonly groupId: UUID;
  /** 1から始まる巻番号。index <= totalを実行時検査する。 */
  readonly index: number;
  readonly total: number;
}

/** schemas/backup-manifest.schema.jsonと対応。manifest自体はfilesに含めない。 */
export interface BackupManifestV1 {
  readonly application: 'nuriuo';
  readonly formatVersion: 1;
  /** ZIPごとに一意。分割時はvolume.groupIdで同一バックアップ操作を結ぶ。 */
  readonly backupId: UUID;
  readonly createdAt: ISODateTime;
  readonly sourceDatasetRevision: number;
  /** 分割時は当該巻の作品数。全巻の合計をグループ総数とする。 */
  readonly artworkCount: number;
  readonly files: readonly BackupFileEntry[];
  readonly templateReferences: readonly BackupTemplateReference[];
  readonly volume?: BackupVolume;
}

/** artworks.json。sourceDatasetを復元先の有効集合として直接採用しない。 */
export interface BackupArtworkDocumentV1 {
  readonly schemaVersion: 1;
  readonly sourceDataset: DatasetRecord;
  readonly artworks: readonly ArtworkRecord[];
}

/** 端末外保存の確認はshare()完了だけで自動記録しない。 */
export interface BackupReceipt {
  readonly backupId: UUID;
  readonly groupId?: UUID;
  readonly sourceDatasetRevision: number;
  readonly generatedAt: ISODateTime;
  readonly handedOffAt?: ISODateTime;
  readonly externalConfirmedAt?: ISODateTime;
}

export interface PixelSize {
  readonly width: number;
  readonly height: number;
}

export interface PixelPoint {
  readonly x: number;
  readonly y: number;
}

export interface PixelRect extends PixelPoint, PixelSize {}

export interface TemplateGuidePoints {
  readonly topLeft: PixelPoint;
  readonly topRight: PixelPoint;
  readonly bottomRight: PixelPoint;
  readonly bottomLeft: PixelPoint;
}

export interface TemplateAssetReference {
  readonly path: RepositoryRelativePath;
  readonly sha256: Sha256Hex;
}

interface TemplateCatalogEntryBase {
  readonly templateId: TemplateId;
  readonly templateVersion: TemplateVersion;
  readonly displayName: string;
  /** 元の4候補PNGにおける参考領域。補正用の確定座標ではない。 */
  readonly sourceCrop: PixelRect;
  /** 1から始まるPDFページ番号。 */
  readonly printablePage: number;
  readonly autoCaptureReady: boolean;
}

export interface ProposedTemplateEntry extends TemplateCatalogEntryBase {
  readonly readiness: 'proposal';
  readonly autoCaptureReady: false;
  readonly canonicalSize: null;
  readonly guidePoints: null;
  readonly fishRegion: null;
  readonly normalizedImage: null;
  readonly mask: null;
  readonly mesh: null;
  readonly rig: null;
}

/** ファイル参照がそろうだけではreadyにならず、台紙ごとの目視確認も必要。 */
export interface ReadyTemplateEntry extends TemplateCatalogEntryBase {
  readonly readiness: 'ready';
  readonly canonicalSize: PixelSize;
  readonly guidePoints: TemplateGuidePoints;
  readonly fishRegion: PixelRect;
  readonly normalizedImage: TemplateAssetReference;
  readonly mask: TemplateAssetReference;
  readonly mesh: TemplateAssetReference;
  readonly rig: TemplateAssetReference;
}

export type TemplateCatalogEntry = ProposedTemplateEntry | ReadyTemplateEntry;

export interface TemplateCatalogV1 {
  readonly $schema?: string;
  readonly schemaVersion: 1;
  readonly catalogVersion: string;
  readonly pathBase: 'repository-root';
  readonly coordinateOrigin: 'top-left';
  readonly sourceSheet: PixelSize & { readonly path: RepositoryRelativePath };
  readonly printablePdf: {
    readonly path: RepositoryRelativePath;
    readonly pageCount: number;
    readonly paper: 'A4';
    readonly orientation: 'landscape';
  };
  readonly templates: readonly TemplateCatalogEntry[];
}

# 型の設計契約

このフォルダーはTypeScriptによる境界の設計案です。完成したDB実装、ZIP入出力、SDK連携ではありません。

| ファイル | 対応する内容 |
| --- | --- |
| [model.ts](model.ts) | 作品、データ集合、バックアップ、台紙カタログ |
| [facility.ts](facility.ts) | 現地未設定・架空デモ・実測済みの区別、区画・開口部・床の基準点 |
| [ar-adapter.ts](ar-adapter.ts) | カメラ所有権、追跡、尺度、座標系の世代、位置合わせとSDKの境界 |

外部パッケージへの依存はありません。`ar-adapter.ts` の `HTMLCanvasElement` はブラウザーの標準DOM型です。AR側は [02_AR_DESIGN.md](../docs/02_AR_DESIGN.md)、施設例は [config/README.md](../config/README.md) も参照してください。

## 正本と識別子

- `ArtworkRecord` は作品の内容です。原寸撮影写真、AR原点、魚の現在位置は含めません。
- `StoredArtworkRecord` は保存時の包みで、IndexedDBのキーは `[datasetId, artwork.artworkId]` です。Blobは画像hashをキーに共用できます。
- `DatasetRecord.collectionId` は施設の作品集合を識別し、復元時の由来の確認に使います。作者のアカウントではありません。復元用の新しい `datasetId` を作っても、同じ施設の集合は同じ `collectionId` を引き継ぐ案です。別集合を取り込むときは確認結果に従います。
- 有効な集合を決めるのは `ActiveDatasetPointer` です。復元途中にこの値を変えません。
- `revision` は保存内容が確定するたびに増やす安全な整数です。追加だけでなく改名・非表示化なども対象です。時刻だけで変更を判断しません。

`UUID`、`Sha256Hex` などは可読性のためのstring aliasであり、TypeScriptだけでは入力を検証できません。数値は有限値として検査し、サイズ・件数・revisionは適切な非負整数、画像幅・高さと表示番号は正の整数として扱います。

## バックアップ形式v1

[`../schemas/backup-manifest.schema.json`](../schemas/backup-manifest.schema.json) が `BackupManifestV1` のJSON Schemaです。`artworks.json` は `BackupArtworkDocumentV1` の形にし、`sourceDataset` のrevisionとマニフェストを一致させます。復元先は新しいdatasetIdを作り、書き出し元IDを有効集合へ直接差し込みません。`facility.json` の内容は施設設定の契約に従います。

ファイル一覧には `artworks.json` と `facility.json` を各1件含めます。`manifest.json` 自体は一覧に含めず、その他のすべての収録ファイルについて実際のバイト列のSHA-256を記録します。画像は `blobs/<sha256>.png` または `.webp` とし、対応する作品参照と一致させます。

分割を採用する場合の追加規則:

- ZIPごとに一意の `backupId` を発行し、同じ操作の全巻へ同じ `volume.groupId`、`volume.total`、`sourceDatasetRevision` を記録します。
- `volume.index` は1から始まり、`total` 以下です。全巻がそろうまで復元を確定しません。
- `artworkCount` はその巻の作品数です。`artworks.json` は当該巻の作品のみを持ち、同じ作品を複数巻へ分配しません。グループ全体の作品数は各巻の合計です。
- 各巻は必要な画像、台紙データ、同一内容の `facility.json` を含みます。同じ画像が巻をまたいで必要なら重複収録できます。取り込み時にはhashで再利用します。
- `sourceDataset` は全巻で同じです。異なるrevision・施設設定・総巻数などを持つ巻を混在して復元しません。

Schemaは構造の入口です。別途、未知形式の扱い、重複path、画像参照の存在、hash、実画像形式・寸法、総容量、同一IDの競合、必要な台紙版の有無、全巻整合を確認します。最大値を満たすことは実機で扱える容量の保証ではありません。検査途中のファイルを既存作品へ上書きしません。

`BackupReceipt` は生成・共有への受渡し・端末外保存確認を分けます。ユーザーが保存先で確認するまで `externalConfirmedAt` を自動で設定しません。

## 台紙カタログ

[`../config/template-catalog.proposal.json`](../config/template-catalog.proposal.json) は4種類の試作の所在を示します。`pathBase` はリポジトリルートであり、資産pathはカタログJSONがある `config/` からの相対pathではありません。例外として `$schema` は通常のJSON Schema参照で、カタログファイルからの相対pathです。

元PNGの `sourceCrop` は左上原点・ピクセル単位の四象限です。印刷用PDFでの配置座標や補正後の座標ではありません。`canonicalSize` などは未確定なのでnullです。

カタログを使う側は、台紙IDと版の組の重複、sourceCropが元画像内に収まること、PDFのページ範囲、資産の存在とhashも検査します。これらの相互関係はJSON Schemaだけでは完結しません。

`readiness: "proposal"` ではmask・mesh・rigをnullに保ち、実用登録を許可しません。資産を作成し、`05_CAPTURE_AND_TEMPLATES.md` の確認が済んだら、別の実用カタログまたは記録付きの更新として `ready` を使用できます。`autoCaptureReady` はその時点でもfalseで構いません。手動選択と四点補正での完成と、自動認識の完成は別です。

## 対応する設計書

- [`../docs/04_DATA_AND_BACKUP.md`](../docs/04_DATA_AND_BACKUP.md)
- [`../docs/05_CAPTURE_AND_TEMPLATES.md`](../docs/05_CAPTURE_AND_TEMPLATES.md)

各ファイルは開発開始用の契約案です。変更した場合は型・JSON Schema・サンプル・対応設計書を同時に整合させてください。

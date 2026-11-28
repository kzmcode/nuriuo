# 設定例の使い方

これらはClaude Codeが実装時に取り込むための設計例です。現在、読み込んで動作するアプリはありません。相互参照、値の意味、現地の実測条件を守って実装してください。

| ファイル | 状態・用途 |
| --- | --- |
| [app.config.example.json](app.config.example.json) | アプリ設定の提案。30fps等は仮の目標。配信先未選定 |
| [facility.unconfigured.json](facility.unconfigured.json) | 実施設の現状。座標・実寸・基準点は未設定 |
| [facility.demo.json](facility.demo.json) | 架空の2区画を使う計算確認用。「デモA/B」は実際の部屋ではない |
| [template-catalog.proposal.json](template-catalog.proposal.json) | 台紙4案と資産の準備状況。輪郭マスク・メッシュ・変形定義は未作成 |

## 本番へ進める条件

`demoMode: false` のまま現地設定が空なら、スタッフ向けに施設設定未完了を案内します。デモへ暗黙に切り替えません。実測値の登録後に `measured` の施設設定として検証します。測定済みであることと、実機ARで合格したことは別です。

台紙の `readiness: proposal` は、画像とPDFがある状態です。アプリ用マスクや変形資産が完成し整合を確認するまで新規作品登録に使いません。旧版で登録した作品の画像は保全し、対応する資産が足りないときに別版を無断代用しません。

`app.config.example.json` 内の `facilityConfigPath` と `templateCatalogPath` は、この設定ファイルからの相対パスです。施設設定の `referencePlan.path` も施設設定ファイルからの相対パスです。台紙カタログは独自の `pathBase` を明示しています。これらの開発用ファイルパスを、そのまま公開URLと仮定しないでください。配信先のbase、PWA scope、SDK資産URLを実装時に解決します。

## スキーマ

`schemas/` はJSON Schema Draft 2020-12形式です。`$schema` は文書の検証用参照であり、アプリが毎回インターネットからschemaを取得する設計ではありません。実装で検証する場合はスキーマをビルドに含め、実行時の必要な検証を追加します。

形だけでは検証できない項目があります。区画の自己交差、開口部の接続、床高の整合、基準点の距離、ID参照、マスク画像寸法、内容hash、実測の出典などは別途検査します。詳しくは各設計文書と `contracts/` を参照してください。

アプリ設定のschemaはこの初期案に対応し、将来のあらゆる構成を受け入れる汎用仕様ではありません。設定の形式を変えたら、対応する型・schema・実装・試験を一緒に更新します。台紙版やバックアップ版の意味も変えないでください。

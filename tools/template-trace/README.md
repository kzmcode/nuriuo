# 台紙の輪郭マスク生成

印刷用PDFの1ページから、魚の外周（輪郭線の外側）をなぞった多角形を作る。結果は `src/templates/*.json` の `mask.polygon`（`polygon-v1`）と `fishRegion`、`canonicalSize` に使う。

```sh
pdftoppm -f 1 -l 1 -r 150 -gray assets/templates/fish_templates_v0.1.pdf $TMPDIR/g
# 引数: PGM 出力JSON 確認PNG  L字の印の角（左上x 左上y 右下x 右下y、150dpi の画素）  正規化画像の幅
node tools/template-trace/trace.mjs $TMPDIR/g-1.pgm $TMPDIR/f01.json $TMPDIR/check.png 146 128 1607 1111 1400
```

- 確認PNGで、水色（魚として残す範囲）に体・ひれ・尾が入り、外側が入っていないことを目で確かめる。
- F01 v0.1 は上の値で生成した。L字の印の位置はページごとに確認する。
- 公開済みの版（templateId + templateVersion）の中身は差し替えない。直すときは版を上げる。

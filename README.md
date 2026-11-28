# ぬりうお

紙の塗り絵を撮影すると、その魚が AR でまわりの空間を泳ぐ iPhone 向け PWA です（開発版 0.1.0）。

- 作品（撮影した魚）は端末内の IndexedDB にだけ保存します。サーバーへは送りません。スタッフ画面から ZIP でバックアップ・復元できます。
- AR は [8th Wall](https://8thwall.org/) の Distributed Engine Binary（SLAM 入り）を使います。
- 実機での動作は検証中です。

## 開発

Node 24 以上。

```sh
npm ci
npm test          # 自動試験
npm run build     # dist/ を生成
npm run dev       # 開発サーバー
```

`main` への push で GitHub Pages に配信します（`.github/workflows/pages.yml`）。カメラと AR には HTTPS が必要です。

## ライセンス表示

This product includes the XR Engine software developed by Niantic Spatial, Inc.
Copyright © 2026 Niantic Spatial, Inc. All rights reserved.
License: https://github.com/8thwall/engine/blob/main/LICENSE

8th Wall エンジンは改変せずに配信しています（`node_modules/@8thwall/engine-binary/dist` → `external/xr/`）。そのほか three.js・React（MIT）、zip.js（BSD-3-Clause）を使用しています。

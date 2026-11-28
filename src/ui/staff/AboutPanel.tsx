import { buildInfo } from '../../diagnostics/diagnostics';

/** 表示義務のあるライセンス通知（8th Wall Engine License 1.3、公式ライセンスページの通知文）。 */
export function AboutPanel() {
  const info = buildInfo();
  const licenseUrl = `${import.meta.env.BASE_URL}${__ENGINE_PUBLIC_DIR__}/LICENSE`;
  return (
    <div className="panel">
      <section>
        <h2>ぬりうお</h2>
        <p>
          版 {info.appVersion}・プロジェクト識別子 <code>nuriuo</code>
        </p>
        <p className="muted">正式なアプリアイコン・配色は未確定です（開発中の表示）。</p>
      </section>
      <section>
        <h2>第三者ソフトウェア</h2>
        <h3>8th Wall XR Engine（{info.enginePackage}）</h3>
        <p>This product includes the XR Engine software developed by Niantic Spatial, Inc.</p>
        <p>Copyright © 2026 Niantic Spatial, Inc. All rights reserved.</p>
        <p>
          License: <a href="https://github.com/8thwall/engine/blob/main/LICENSE">https://github.com/8thwall/engine/blob/main/LICENSE</a>（同梱:{' '}
          <a href={licenseUrl}>LICENSE</a>）
        </p>
        <p className="muted">The Software is provided under the XR Engine License Agreement, including its disclaimer of warranties. ぬりうおは Niantic Spatial の公式製品・提携製品ではありません。</p>
        <h3>その他</h3>
        <ul>
          <li>three.js（MIT License）</li>
          <li>React / React DOM（MIT License）</li>
          <li>zip.js（BSD-3-Clause License）</li>
        </ul>
      </section>
    </div>
  );
}

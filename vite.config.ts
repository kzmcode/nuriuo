import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const root = import.meta.dirname;
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
const enginePkgDir = join(root, 'node_modules', '@8thwall', 'engine-binary');
const engineDist = join(enginePkgDir, 'dist');
const enginePkg = JSON.parse(readFileSync(join(enginePkgDir, 'package.json'), 'utf8')) as { version: string };
const threePkg = JSON.parse(readFileSync(join(root, 'node_modules', 'three', 'package.json'), 'utf8')) as { version: string };

/** 公開URL上の8th Wall配布物の置き場所（READMEの例 `external/xr` に合わせる）。 */
const ENGINE_PUBLIC_DIR = 'external/xr';

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listFiles(full));
    else out.push(full);
  }
  return out;
}

/**
 * 8th Wall の dist を改変せずそのまま配信する。
 * ライセンス 1.1 は「Niantic Spatial が配布した元の形のまま」の配布だけを許可するため、
 * バンドル・圧縮・書き換えをしない（Vite の処理対象に入れない）。
 */
function eighthWallEngine(): Plugin {
  const mime: Record<string, string> = {
    '.js': 'text/javascript',
    '.svg': 'image/svg+xml',
    '.glb': 'model/gltf-binary',
    '.tflite': 'application/octet-stream',
  };
  return {
    name: 'nuriuo-8thwall-engine',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0] ?? '';
        const prefix = `/${ENGINE_PUBLIC_DIR}/`;
        if (!url.startsWith(prefix)) return next();
        const rel = decodeURIComponent(url.slice(prefix.length));
        const file = resolve(engineDist, rel);
        if (!file.startsWith(engineDist + sep)) return next();
        try {
          if (!statSync(file).isFile()) return next();
        } catch {
          return next();
        }
        const ext = file.slice(file.lastIndexOf('.'));
        res.setHeader('Content-Type', mime[ext] ?? 'application/octet-stream');
        createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const file of listFiles(engineDist)) {
        const rel = relative(engineDist, file).split(sep).join('/');
        this.emitFile({ type: 'asset', fileName: `${ENGINE_PUBLIC_DIR}/${rel}`, source: readFileSync(file) });
      }
    },
  };
}

/**
 * Service Worker をビルドごとに生成する。
 * - アプリ本体（JS/CSS/HTML/manifest）だけを事前キャッシュする。
 * - 8th Wall 配布物は初回取得時に実行時キャッシュ（必要ファイルを推測で列挙しない）。
 * - skipWaiting は画面側が「作業中でない」ことを確認してから要求する。
 */
function serviceWorker(): Plugin {
  return {
    name: 'nuriuo-service-worker',
    apply: 'build',
    generateBundle(_options, bundle) {
      const appFiles = Object.keys(bundle).filter(
        (f) => !f.startsWith(`${ENGINE_PUBLIC_DIR}/`) && !f.endsWith('.map') && f !== 'sw.js',
      );
      // public/ のファイルは bundle に含まれないので明示する。
      const precache = ['./', './manifest.webmanifest', ...appFiles.filter((f) => f !== 'index.html').map((f) => `./${f}`)];
      const hash = createHash('sha256');
      for (const f of appFiles.sort()) {
        const item = bundle[f];
        if (!item) continue;
        hash.update(f);
        hash.update(item.type === 'chunk' ? item.code : typeof item.source === 'string' ? item.source : Buffer.from(item.source));
      }
      const buildId = `${pkg.version}-${hash.digest('hex').slice(0, 12)}`;
      const template = readFileSync(join(root, 'src', 'pwa', 'sw-template.js'), 'utf8');
      const source = template
        .replace('__NURIUO_BUILD_ID__', JSON.stringify(buildId))
        .replace('__NURIUO_PRECACHE__', JSON.stringify(precache))
        .replace('__NURIUO_ENGINE_PREFIX__', JSON.stringify(`./${ENGINE_PUBLIC_DIR}/`))
        .replace('__NURIUO_ENGINE_CACHE__', JSON.stringify(`nuriuo-engine-${enginePkg.version}`));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

export default defineConfig({
  // GitHub Pages のプロジェクトURL等、配信パスが未確定でも動くよう相対 base にする。
  base: './',
  plugins: [react(), eighthWallEngine(), serviceWorker()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __ENGINE_PACKAGE__: JSON.stringify(`@8thwall/engine-binary@${enginePkg.version}`),
    __ENGINE_PUBLIC_DIR__: JSON.stringify(ENGINE_PUBLIC_DIR),
    __THREE_PACKAGE_VERSION__: JSON.stringify(threePkg.version),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    chunkSizeWarningLimit: 1500,
  },
});

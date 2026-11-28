/**
 * 8th Wall エンジン（@8thwall/engine-binary）の読込み。
 * 根拠: 同パッケージ README・https://8thwall.org/docs/engine/overview（2026-11-28確認）
 *  - dist をビルド出力へそのまま複製し、<script src=".../xr.js" async data-preload-chunks="slam"> で読む。
 *  - 読込後 window.XR8 が入り、'xrloaded' イベントが発火する。
 * ここでは CDN（jsdelivr）を使わず、同一オリジンから配信する（vite.config.ts の nuriuo-8thwall-engine）。
 */

/**
 * 実際に呼ぶ API だけを型にする。公式リファレンスで存在を確認したもののみ。
 * 戻り値の詳細が資料にないものは unknown のまま扱い、推測で型を広げない。
 */
export interface XR8Like {
  addCameraPipelineModules(modules: unknown[]): void;
  clearCameraPipelineModules(): void;
  run(opts: { canvas: HTMLCanvasElement; allowedDevices?: string }): void;
  stop(): void;
  XrConfig: { device(): { MOBILE: string; MOBILE_AND_HEADSETS: string; ANY: string } };
  XrDevice: {
    isDeviceBrowserCompatible(opts?: { allowedDevices?: string }): boolean;
    incompatibleReasons(opts?: { allowedDevices?: string }): unknown;
  };
  XrController: {
    configure(opts: { scale?: 'absolute' | 'responsive'; disableWorldTracking?: boolean; enableWorldPoints?: boolean }): void;
    pipelineModule(): unknown;
    hitTest(x: number, y: number, includedTypes?: string[]): XR8HitResult[];
    recenter(): void;
  };
  GlTextureRenderer: { pipelineModule(): unknown };
  Threejs: {
    pipelineModule(): unknown;
    xrScene(): { scene: unknown; camera: unknown; renderer: unknown };
  };
}

export interface XR8HitResult {
  type: 'FEATURE_POINT' | 'ESTIMATED_SURFACE' | 'DETECTED_SURFACE' | 'UNSPECIFIED' | string;
  position: { x: number; y: number; z: number };
  rotation: { x: number; y: number; z: number; w: number };
  distance: number;
}

declare global {
  interface Window {
    XR8?: XR8Like;
    THREE?: unknown;
  }
}

export const ENGINE_SCRIPT_URL = `${import.meta.env.BASE_URL}${__ENGINE_PUBLIC_DIR__}/xr.js`;

let loading: Promise<XR8Like> | null = null;

export function loadXr8(timeoutMs = 60_000): Promise<XR8Like> {
  if (window.XR8) return Promise.resolve(window.XR8);
  if (loading) return loading;
  loading = new Promise<XR8Like>((resolve, reject) => {
    const timer = setTimeout(() => {
      loading = null;
      reject(new Error(`8th Wall エンジンの読込みが ${timeoutMs / 1000} 秒以内に完了しませんでした`));
    }, timeoutMs);
    window.addEventListener(
      'xrloaded',
      () => {
        clearTimeout(timer);
        if (window.XR8) resolve(window.XR8);
        else reject(new Error('xrloaded は発火したが window.XR8 がありません'));
      },
      { once: true },
    );
    const s = document.createElement('script');
    s.src = ENGINE_SCRIPT_URL;
    s.async = true;
    s.dataset.preloadChunks = 'slam';
    s.onerror = () => {
      clearTimeout(timer);
      loading = null;
      s.remove();
      reject(new Error(`8th Wall エンジンを取得できません: ${ENGINE_SCRIPT_URL}`));
    };
    document.head.appendChild(s);
  });
  return loading;
}

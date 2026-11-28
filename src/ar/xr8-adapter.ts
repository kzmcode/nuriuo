/**
 * 8th Wall を閉じ込めるアダプター。アプリの他の部分は XR8 を直接呼ばない（docs/02 §3）。
 *
 * 使っている公式API（2026-11-28 に 8thwall.org/docs で確認）:
 *   XR8.XrDevice.isDeviceBrowserCompatible / incompatibleReasons
 *   XR8.XrController.configure({ scale, disableWorldTracking }) / pipelineModule() / hitTest(x, y, types) / recenter()
 *   XR8.GlTextureRenderer.pipelineModule(), XR8.Threejs.pipelineModule() / xrScene()
 *   XR8.addCameraPipelineModules([...]), XR8.run({ canvas, allowedDevices }), XR8.stop(), XR8.clearCameraPipelineModules()
 *   パイプラインモジュール: name, onStart, onUpdate, onCameraStatusChange, onException, listeners['reality.trackingstatus']
 *
 * 実機未確認の前提（docs/11 O12〜O14）:
 *   - XR8.Threejs が window.THREE を参照するか。参照する場合に備えて npm の three を window.THREE に置く。
 *   - エンジン座標の +Y が重力上向きであること（位置合わせの前提）。
 *   - onUpdate の引数に processCpuResult.reality が入ること（XrController.pipelineModule の説明に基づく）。
 *   - 描画キャンバス全体にカメラ映像が描かれ、hitTest の 0..1 がキャンバス基準で一致すること。
 */
import * as THREE from 'three';
import type { ScaleMode } from '../../contracts/ar-adapter';
import { type XR8HitResult, type XR8Like, loadXr8 } from './xr8-loader';

export interface RealityFrame {
  readonly position: { x: number; y: number; z: number } | null;
  readonly rotation: { x: number; y: number; z: number; w: number } | null;
  readonly trackingStatus: string | null;
  readonly trackingReason: string | null;
}

export interface Xr8Callbacks {
  onSceneReady(scene: THREE.Scene, camera: THREE.Camera, renderer: THREE.WebGLRenderer): void;
  /** SDKのフレームごとに1回。描画ループの所有者はSDK（ownRunLoop 既定 true）。 */
  onFrame(nowMs: number, reality: RealityFrame): void;
  onTrackingStatus(status: string, reason: string | null): void;
  onCameraStatus(status: string): void;
  onException(message: string): void;
}

export interface CompatibilityResult {
  readonly compatible: boolean;
  readonly reasons: unknown;
}

const MODULE_NAME = 'nuriuo-session';

export class Xr8Adapter {
  private xr: XR8Like | null = null;
  private running = false;
  private stopping: Promise<void> | null = null;

  async load(): Promise<XR8Like> {
    if (!window.THREE) window.THREE = THREE;
    this.xr = await loadXr8();
    return this.xr;
  }

  compatibility(): CompatibilityResult {
    const xr = this.mustXr();
    const allowedDevices = xr.XrConfig.device().MOBILE_AND_HEADSETS;
    const compatible = xr.XrDevice.isDeviceBrowserCompatible({ allowedDevices });
    return { compatible, reasons: compatible ? null : xr.XrDevice.incompatibleReasons({ allowedDevices }) };
  }

  /** ユーザー操作から呼ぶ。カメラのリース取得後に限る（呼び出し側で保証）。 */
  start(canvas: HTMLCanvasElement, scaleMode: ScaleMode, cb: Xr8Callbacks): void {
    const xr = this.mustXr();
    if (this.running) throw new Error('ARはすでに動作中です');
    xr.XrController.configure({ scale: scaleMode, disableWorldTracking: false });
    const module = {
      name: MODULE_NAME,
      onStart: () => {
        const s = xr.Threejs.xrScene();
        cb.onSceneReady(s.scene as THREE.Scene, s.camera as THREE.Camera, s.renderer as THREE.WebGLRenderer);
      },
      onUpdate: (args: { processCpuResult?: { reality?: Record<string, unknown> } }) => {
        const r = args?.processCpuResult?.reality;
        cb.onFrame(performance.now(), {
          position: (r?.position as RealityFrame['position']) ?? null,
          rotation: (r?.rotation as RealityFrame['rotation']) ?? null,
          trackingStatus: typeof r?.trackingStatus === 'string' ? r.trackingStatus : null,
          trackingReason: typeof r?.trackingReason === 'string' ? r.trackingReason : null,
        });
      },
      onCameraStatusChange: ({ status }: { status: string }) => cb.onCameraStatus(status),
      onException: (error: unknown) => cb.onException(error instanceof Error ? error.message : String(error)),
      listeners: [
        {
          event: 'reality.trackingstatus',
          process: ({ detail }: { detail?: { status?: string; reason?: string } }) =>
            cb.onTrackingStatus(detail?.status ?? 'unknown', detail?.reason ?? null),
        },
      ],
    };
    xr.addCameraPipelineModules([
      xr.GlTextureRenderer.pipelineModule(), // カメラ映像の描画（Threejs モジュールの前に置く）
      xr.Threejs.pipelineModule(),
      xr.XrController.pipelineModule(),
      module,
    ]);
    this.running = true;
    try {
      xr.run({ canvas, allowedDevices: xr.XrConfig.device().MOBILE_AND_HEADSETS });
    } catch (e) {
      this.running = false;
      xr.clearCameraPipelineModules();
      throw e;
    }
  }

  /**
   * 停止とカメラ解放。XR8.stop() は「カメラを閉じ追跡を止める。再開は XR8.run()」と記載。
   * 解放完了イベントは資料にないため、stop() の同期完了をもって停止とみなす（実機で黒画面等を確認: G5）。
   * 連続で呼んでも安全。
   */
  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    if (!this.running || !this.xr) return Promise.resolve();
    const xr = this.xr;
    this.stopping = (async () => {
      try {
        xr.stop();
      } finally {
        xr.clearCameraPipelineModules(); // 再開始時のモジュール重複登録を防ぐ
        this.running = false;
        this.stopping = null;
      }
    })();
    return this.stopping;
  }

  /** x, y はカメラ映像（＝キャンバス）基準の 0..1。候補なしは空配列。床点を保証しない。 */
  hitTest(x: number, y: number): XR8HitResult[] {
    if (!this.running) return [];
    return this.mustXr().XrController.hitTest(x, y, ['FEATURE_POINT']);
  }

  /** 追跡原点の再設定。呼び出し側は必ず新しい worldEpoch を発行し、位置合わせを破棄する。 */
  recenter(): void {
    if (!this.running) return;
    this.mustXr().XrController.recenter();
  }

  get isRunning(): boolean {
    return this.running;
  }

  private mustXr(): XR8Like {
    if (!this.xr) throw new Error('8th Wall エンジンが未読込です');
    return this.xr;
  }
}

/** 画面上のタップを、キャンバスの描画領域に対する 0..1 へ変換する（window 全体で割らない）。 */
export function toCanvasNormalized(canvas: HTMLCanvasElement, clientX: number, clientY: number): { x: number; y: number } | null {
  const r = canvas.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  const x = (clientX - r.left) / r.width;
  const y = (clientY - r.top) / r.height;
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  return { x, y };
}

/**
 * ブラウザー側の撮影・画像入出力。カメラは CameraCoordinator のリースを取ってから使い、
 * 静止画を取ったらすぐ停止・解放する（docs/05 §8）。
 */
import type { CameraLease } from '../../contracts/ar-adapter';
import { cameraCoordinator } from '../camera/coordinator';
import type { StoredBlob } from '../storage/repository';
import { sha256Hex } from '../storage/hash';
import type { RegistrableTemplate } from '../templates/templates';
import { rasterizeMask } from '../templates/templates';
import type { Quad } from './homography';
import { type RGBAImage, applyMask, downscale, warpRegion } from './image-ops';
import appConfig from '../../config/app.config.example.json';

/** 補正前の作業用写真の長辺上限。4K写真をそのまま処理・保存しない。暫定値。 */
export const WORKING_PHOTO_LONG_EDGE = 2048;
export const TEXTURE_LONG_EDGE = appConfig.performanceProposals.textureLongEdgePx; // 暫定 1024
export const THUMBNAIL_LONG_EDGE = appConfig.performanceProposals.thumbnailLongEdgePx; // 暫定 256

export interface CaptureCamera {
  readonly stream: MediaStream;
  readonly lease: CameraLease<'capture'>;
  readonly trackSettings: MediaTrackSettings | null;
  stop(): Promise<void>;
}

export async function openCaptureCamera(video: HTMLVideoElement): Promise<CaptureCamera> {
  const lease = await cameraCoordinator.acquire('capture');
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } },
    });
  } catch (e) {
    await cameraCoordinator.release(lease);
    throw e;
  }
  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  await video.play().catch(() => undefined);
  let stopped = false;
  return {
    stream,
    lease,
    trackSettings: stream.getVideoTracks()[0]?.getSettings() ?? null,
    async stop() {
      if (stopped) return;
      stopped = true;
      cameraCoordinator.markStopping(lease);
      stream.getTracks().forEach((t) => t.stop());
      video.srcObject = null;
      await cameraCoordinator.release(lease);
    },
  };
}

function toRGBA(source: CanvasImageSource, w: number, h: number, crop: CropRect = { x: 0, y: 0, width: w, height: h }): RGBAImage {
  w = crop.width;
  h = crop.height;
  const s = Math.min(1, WORKING_PHOTO_LONG_EDGE / Math.max(w, h));
  const cw = Math.round(w * s), ch = Math.round(h * s);
  const c = document.createElement('canvas');
  c.width = cw;
  c.height = ch;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(source, crop.x, crop.y, crop.width, crop.height, 0, 0, cw, ch);
  const d = ctx.getImageData(0, 0, cw, ch);
  return { width: cw, height: ch, data: d.data };
}

export interface CropRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 撮影枠の縦横比（A4横）。画面の撮影枠と、静止画として切り出す範囲を同じにする。 */
export const CAPTURE_ASPECT = 297 / 210;

/**
 * 映像の中央から、縦横比 aspect（幅/高さ）の最大の範囲を切り出す矩形。
 * 画面は object-fit: cover で同じ縦横比の枠に表示するので、見えている範囲と一致する。
 */
export function centerCropRect(w: number, h: number, aspect: number): CropRect {
  if (w / h > aspect) {
    const cw = Math.round(h * aspect);
    return { x: Math.round((w - cw) / 2), y: 0, width: cw, height: h };
  }
  const ch = Math.round(w / aspect);
  return { x: 0, y: Math.round((h - ch) / 2), width: w, height: ch };
}

/** 動画の現在フレームのうち、画面の撮影枠に見えている中央部分だけを静止画にする（実際の映像寸法を使う）。 */
export function grabFrame(video: HTMLVideoElement): RGBAImage {
  if (!video.videoWidth) throw new Error('カメラ映像がまだありません');
  const crop = centerCropRect(video.videoWidth, video.videoHeight, CAPTURE_ASPECT);
  return toRGBA(video, video.videoWidth, video.videoHeight, crop);
}

/** 写真ファイルから読む。EXIF の向きはデコーダーに適用させ、以後は一つの向きで扱う。 */
export async function imageFromFile(file: Blob): Promise<RGBAImage> {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    return toRGBA(bmp, bmp.width, bmp.height);
  } finally {
    bmp.close();
  }
}

export function rgbaToCanvas(img: RGBAImage): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  return c;
}

export function encodePng(img: RGBAImage): Promise<Blob> {
  return new Promise((resolve, reject) =>
    rgbaToCanvas(img).toBlob((b) => (b ? resolve(b) : reject(new Error('PNGへの変換に失敗しました'))), 'image/png'),
  );
}

async function storedBlob(img: RGBAImage): Promise<StoredBlob> {
  const blob = await encodePng(img);
  return { sha256: await sha256Hex(blob), mimeType: 'image/png', byteLength: blob.size, width: img.width, height: img.height, blob };
}

export interface ProducedArtwork {
  readonly texture: StoredBlob;
  readonly thumbnail: StoredBlob;
  readonly preview: RGBAImage;
  readonly corrected: RGBAImage;
}

/** 補正 → 輪郭マスク → 縮小 → PNG化 → hash。重い処理は保存トランザクションの前に済ませる。 */
export async function produceArtwork(photo: RGBAImage, quad: Quad, t: RegistrableTemplate): Promise<ProducedArtwork> {
  const r = t.fishRegion;
  const s = Math.min(1, TEXTURE_LONG_EDGE / Math.max(r.width, r.height));
  const out = { width: Math.round(r.width * s), height: Math.round(r.height * s) };
  const corrected = warpRegion(photo, quad, t.guidePoints, r, out);
  const fish = applyMask(corrected, rasterizeMask(t, out.width, out.height));
  const thumb = downscale(fish, THUMBNAIL_LONG_EDGE);
  const [texture, thumbnail] = [await storedBlob(fish), await storedBlob(thumb)];
  return { texture, thumbnail, preview: fish, corrected };
}

/** 補正前の紙全体のプレビュー（台紙が未準備でも確認用に使える。登録はしない）。 */
export function correctedSheet(photo: RGBAImage, quad: Quad, size = { width: 707, height: 500 }): RGBAImage {
  const W = 1414, H = 1000;
  return warpRegion(
    photo,
    quad,
    [
      { x: 0, y: 0 },
      { x: W, y: 0 },
      { x: W, y: H },
      { x: 0, y: H },
    ],
    { x: 0, y: 0, width: W, height: H },
    size,
  );
}

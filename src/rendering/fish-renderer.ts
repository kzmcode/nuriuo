/**
 * 魚の2.5D描画。buildingRoot（館内座標 B）の子として置き、カメラの子にしない（docs/02 §4.1）。
 * - 論理上の遊泳状態（aquarium）と描画対象を分ける。GPUに載せるのは参加魚の作品テクスチャだけ。
 * - 尾の揺れは台紙定義の rig に従う。現在の rig は開発用の暫定一律パラメーターであり、台紙別 rig ではない。
 */
import * as THREE from 'three';
import type { ArtworkRecord } from '../../contracts/model';
import type { FishSwimState } from '../aquarium/swim';
import type { RegistrableTemplate } from '../templates/templates';
import { Sparkles } from './sparkles';

export interface FishVisual {
  readonly artwork: ArtworkRecord;
  readonly template: RegistrableTemplate | null;
}

/** 魚の長さ [m]。暫定値（docs/11 O08）。 */
export const PROVISIONAL_FISH_LENGTH_METERS = 0.45;

const SEG_X = 16;
const SEG_Y = 4;

/** 魚の後ろに出す光の輪（探しやすくするため）。大きさは魚の長さに対する倍率。暫定値。 */
export const GLOW = { sizeRatio: 2.4, pulseSeconds: 1.4, color: 0x7fe9ff } as const;

/** 光の輪のテクスチャ（中心が明るい放射状のぼかし）。全魚で1枚を共有する。 */
function makeGlowTexture(): THREE.Texture | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  if (!g) return null;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, 'rgba(255,255,255,.75)');
  grad.addColorStop(0.6, 'rgba(255,255,255,.22)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

interface Entry {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  base: Float32Array;
  texture: THREE.Texture | null;
  bitmap: ImageBitmap | null;
  phase: number;
  rig: RegistrableTemplate['rig'] | null;
  length: number;
  glow: THREE.Sprite | null;
}

export class FishRenderer {
  private readonly entries = new Map<string, Entry>();
  private disposed = false;
  private glowTexture: THREE.Texture | null | undefined;
  /** キラキラと軌跡の粒（ブラウザ以外では null）。 */
  private sparkles: Sparkles | null | undefined;
  private readonly tmpTail = new THREE.Vector3();

  constructor(
    private readonly root: THREE.Object3D,
    private readonly loadBitmap: (artwork: ArtworkRecord) => Promise<ImageBitmap>,
  ) {}

  get textureCount(): number {
    let n = 0;
    for (const e of this.entries.values()) if (e.texture) n++;
    return n;
  }
  /** 直前の update で表示した魚の数。 */
  shownCount = 0;

  get meshCount(): number {
    return this.entries.size;
  }

  /** 参加魚の集合を合わせる。外れた魚のGPU資源を解放する（作品データは消さない）。 */
  sync(visuals: readonly FishVisual[]) {
    const want = new Set(visuals.map((v) => v.artwork.artworkId));
    for (const [id, e] of this.entries) if (!want.has(id)) this.release(id, e);
    for (const v of visuals) {
      if (this.entries.has(v.artwork.artworkId)) continue;
      const aspect = v.artwork.texture.height / v.artwork.texture.width;
      const length = PROVISIONAL_FISH_LENGTH_METERS;
      const geo = new THREE.PlaneGeometry(length, length * aspect, SEG_X, SEG_Y);
      const mat = new THREE.MeshBasicMaterial({ transparent: true, side: THREE.DoubleSide, alphaTest: 0.02, color: 0xffffff });
      mat.visible = false; // テクスチャが読み込まれるまで出さない
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = `fish:${v.artwork.artworkId}`;
      this.root.add(mesh);
      const glow = this.makeGlow(length);
      const entry: Entry = {
        mesh,
        base: Float32Array.from(geo.attributes.position!.array as ArrayLike<number>),
        texture: null,
        bitmap: null,
        phase: (v.artwork.displayNumber * 1.37) % (Math.PI * 2),
        rig: v.template?.rig ?? null,
        length,
        glow,
      };
      this.entries.set(v.artwork.artworkId, entry);
      this.loadBitmap(v.artwork)
        .then((bmp) => {
          if (this.disposed || this.entries.get(v.artwork.artworkId) !== entry) return bmp.close();
          const tex = new THREE.Texture(bmp as unknown as HTMLImageElement);
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.flipY = false; // ImageBitmap は imageOrientation:'flipY' で生成済み
          tex.needsUpdate = true;
          entry.texture = tex;
          entry.bitmap = bmp;
          mat.map = tex;
          mat.visible = true;
          mat.needsUpdate = true;
        })
        .catch(() => {
          // 読めない画像は表示しない（作品データは保持）。診断に件数が出る。
        });
    }
  }

  /** 遊泳状態を描画へ反映。fish は館内座標。heading は atan2(dx, dz)。 */
  update(
    states: ReadonlyMap<string, FishSwimState>,
    timeSeconds: number,
    animate: boolean,
    opacityOf?: (position: FishSwimState['position']) => number,
  ) {
    let shown = 0;
    for (const [id, e] of this.entries) {
      const s = states.get(id);
      if (!s) continue;
      const opacity = opacityOf ? opacityOf(s.position) : 1;
      e.mesh.visible = opacity > 0.01;
      if (e.glow) e.glow.visible = e.mesh.visible && !!e.texture;
      if (!e.mesh.visible) continue;
      if (e.glow) {
        // ゆっくり脈打つ光。距離で薄くなる魚と一緒に薄くする。
        const pulse = 0.5 + 0.5 * Math.sin((2 * Math.PI * timeSeconds) / GLOW.pulseSeconds + e.phase);
        const size = e.length * GLOW.sizeRatio * (0.9 + 0.2 * pulse);
        e.glow.scale.set(size, size, 1);
        e.glow.position.set(s.position.x, s.position.y, s.position.z);
        e.glow.material.opacity = opacity * (0.25 + 0.3 * pulse);
      }
      if (e.texture) shown++;
      e.mesh.material.opacity = opacity;
      e.mesh.position.set(s.position.x, s.position.y, s.position.z);
      // 頭はローカル -X 側（尾が右）。-X を進行方向へ向ける回転は heading + π/2。
      e.mesh.rotation.set(0, s.heading + Math.PI / 2, 0);
      if (e.rig?.tailSide === 'left') e.mesh.rotation.y += Math.PI;
      const pos = e.mesh.geometry.attributes.position!;
      const arr = pos.array as Float32Array;
      const amp = animate && e.rig ? e.rig.amplitude * e.length : 0;
      const w = (2 * Math.PI) / (e.rig?.periodSeconds ?? 1.6);
      for (let i = 0; i < arr.length; i += 3) {
        const x = e.base[i]!;
        // 0=頭側, 1=尾側。尾が画像の左にある台紙（tailSide=left）は、メッシュのローカル -X が尾。
        const t = e.rig?.tailSide === 'left' ? 0.5 - x / e.length : x / e.length + 0.5;
        const k = Math.max(0, t - 0.35) / 0.65;
        arr[i + 2] = amp * k * k * Math.sin(w * timeSeconds + e.phase - t * 2.5);
      }
      pos.needsUpdate = true;
      if (e.texture) {
        // 尾のあたり（ローカル +X 側）から軌跡、体のまわりにキラキラ
        if (this.sparkles === undefined) this.sparkles = Sparkles.create(this.root);
        const tailX = e.rig?.tailSide === 'left' ? -0.45 : 0.45;
        const tail = this.tmpTail.set(e.length * tailX, 0, 0).applyEuler(e.mesh.rotation).add(e.mesh.position);
        this.sparkles?.emit(id, timeSeconds, e.mesh.position, tail, e.length * 0.6, opacity);
      }
    }
    this.sparkles?.update(timeSeconds);
    this.shownCount = shown;
  }

  /** 表示中の魚のうち、point（root の座標）に最も近い魚の root 座標。なければ null。 */
  nearestShown(point: THREE.Vector3): THREE.Vector3 | null {
    let best: THREE.Vector3 | null = null;
    let bestD = Infinity;
    for (const e of this.entries.values()) {
      if (!e.mesh.visible || !e.texture) continue;
      const d = e.mesh.position.distanceToSquared(point);
      if (d < bestD) {
        bestD = d;
        best = e.mesh.position;
      }
    }
    return best ? best.clone() : null;
  }

  private makeGlow(length: number): THREE.Sprite | null {
    if (this.glowTexture === undefined) this.glowTexture = makeGlowTexture();
    if (!this.glowTexture) return null;
    const mat = new THREE.SpriteMaterial({
      map: this.glowTexture,
      color: GLOW.color,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const sp = new THREE.Sprite(mat);
    sp.scale.set(length * GLOW.sizeRatio, length * GLOW.sizeRatio, 1);
    sp.renderOrder = -1; // 魚より先に描き、魚の後ろで光らせる
    sp.visible = false;
    this.root.add(sp);
    return sp;
  }

  private release(id: string, e: Entry) {
    this.sparkles?.forget(id);
    if (e.glow) {
      this.root.remove(e.glow);
      e.glow.material.dispose();
    }
    this.root.remove(e.mesh);
    e.mesh.geometry.dispose();
    e.mesh.material.dispose();
    e.texture?.dispose();
    e.bitmap?.close();
    this.entries.delete(id);
  }

  dispose() {
    this.disposed = true;
    for (const [id, e] of [...this.entries]) this.release(id, e);
    this.glowTexture?.dispose();
    this.glowTexture = null;
    this.sparkles?.dispose();
    this.sparkles = null;
  }
}

/** 作品画像 Blob から GPU 用の ImageBitmap を作る。上下反転して生成し、テクスチャ側で反転しない。 */
export function bitmapFromBlob(blob: Blob): Promise<ImageBitmap> {
  return createImageBitmap(blob, { imageOrientation: 'flipY', premultiplyAlpha: 'none' });
}

/** 静止テスト物体（追跡だけを評価するための目印）。魚の泳ぎとは混ぜない。 */
export function makeTestMarker(color: number, size = 0.15): THREE.Object3D {
  const g = new THREE.Group();
  const box = new THREE.Mesh(new THREE.BoxGeometry(size, size, size), new THREE.MeshBasicMaterial({ color, wireframe: false }));
  box.position.y = size / 2;
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 1.2, 8), new THREE.MeshBasicMaterial({ color }));
  pole.position.y = 0.6;
  g.add(box, pole);
  return g;
}

export function disposeObject(o: THREE.Object3D) {
  o.traverse((c) => {
    const m = c as THREE.Mesh;
    m.geometry?.dispose();
    const mat = m.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
    else mat?.dispose();
  });
}

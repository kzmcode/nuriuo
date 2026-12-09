/**
 * 魚のまわりのキラキラと、泳いだ跡の光る軌跡（探しやすさのための演出）。
 * - 全魚で1つの THREE.Points を共有し、決まった数の粒を使い回す（毎フレームの生成・破棄をしない）。
 * - 加算合成なので、色を暗くすることを「薄くする」の代わりに使う（PointsMaterial は粒ごとの透明度を持たない）。
 * - 粒は魚と同じ root（館内座標）に置く。カメラの子にしない。
 * 数値はすべて暫定値。実機で見え方を見て調整する。
 */
import * as THREE from 'three';

export const SPARKLE = {
  /** 粒の最大数（全魚合計）。超えたら古い粒から上書きする。 */
  capacity: 900,
  /** 粒の大きさ [m]（遠近で小さくなる）。 */
  sizeMeters: 0.09,
  /** 軌跡の粒を出す間隔 [s] と寿命 [s]。 */
  trailEverySeconds: 0.05,
  trailLifeSeconds: 1.8,
  /** 魚のまわりのキラキラを出す間隔 [s] と寿命 [s]。 */
  aroundEverySeconds: 0.07,
  aroundLifeSeconds: 0.6,
} as const;

/** とがった星形と中心の光。星がきらっと光る形。 */
function makeSparkleTexture(): THREE.Texture | null {
  if (typeof document === 'undefined') return null;
  const n = 64;
  const c = document.createElement('canvas');
  c.width = c.height = n;
  const g = c.getContext('2d');
  if (!g) return null;
  const h = n / 2;
  const core = g.createRadialGradient(h, h, 0, h, h, h * 0.5);
  core.addColorStop(0, 'rgba(255,255,255,1)');
  core.addColorStop(0.4, 'rgba(255,255,255,.6)');
  core.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = core;
  g.fillRect(0, 0, n, n);
  // とがった星形（4本の長い光芒 ＋ 斜めの短い光芒）。夜空の星がきらっと光る形。
  const star = (len: number, width: number, rot: number, alpha: number) => {
    g.save();
    g.translate(h, h);
    g.rotate(rot);
    g.fillStyle = `rgba(255,255,255,${alpha})`;
    g.beginPath();
    for (let k = 0; k < 4; k++) {
      const a = (k * Math.PI) / 2;
      const a2 = a + Math.PI / 4;
      g.lineTo(Math.cos(a) * len, Math.sin(a) * len);
      g.lineTo(Math.cos(a2) * width, Math.sin(a2) * width);
    }
    g.closePath();
    g.fill();
    g.restore();
  };
  star(h * 0.98, h * 0.12, 0, 1);
  star(h * 0.45, h * 0.08, Math.PI / 4, 0.7);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** 粒の色（白・金を中心に、水色を少し）。 */
const PALETTE = [new THREE.Color(0xffffff), new THREE.Color(0xfff3a0), new THREE.Color(0xffe066), new THREE.Color(0x9ff3ff)];

export class Sparkles {
  readonly points: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private readonly pos: Float32Array;
  private readonly col: Float32Array;
  private readonly born = new Float32Array(SPARKLE.capacity);
  private readonly life = new Float32Array(SPARKLE.capacity);
  private readonly strength = new Float32Array(SPARKLE.capacity);
  private readonly twinkle = new Float32Array(SPARKLE.capacity);
  private readonly base: THREE.Color[] = [];
  private next = 0;
  /** 魚ごとの、次に粒を出す時刻。 */
  private readonly due = new Map<string, { trail: number; around: number }>();

  static create(root: THREE.Object3D): Sparkles | null {
    const tex = makeSparkleTexture();
    return tex ? new Sparkles(root, tex) : null;
  }

  private constructor(
    private readonly root: THREE.Object3D,
    private readonly texture: THREE.Texture,
  ) {
    const n = SPARKLE.capacity;
    this.pos = new Float32Array(n * 3);
    this.col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      this.life[i] = 0;
      this.base.push(PALETTE[i % PALETTE.length]!);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.PointsMaterial({
      map: texture,
      size: SPARKLE.sizeMeters,
      sizeAttenuation: true,
      vertexColors: true,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false; // 粒が範囲全体に散るため、境界球の更新を省く
    this.points.renderOrder = 1;
    root.add(this.points);
  }

  /**
   * 表示中の魚から粒を出す。tail は尾のあたり（軌跡の出どころ）、center は魚の中心、opacity は魚の見え方。
   */
  emit(id: string, now: number, center: THREE.Vector3, tail: THREE.Vector3, radius: number, opacity: number) {
    let d = this.due.get(id);
    if (!d) {
      d = { trail: now, around: now };
      this.due.set(id, d);
    }
    // 長い中断の後に一度に大量に出さない
    if (now - d.trail > 1) d.trail = now;
    if (now - d.around > 1) d.around = now;
    while (d.trail <= now) {
      this.spawn(now, tail, 0.04, SPARKLE.trailLifeSeconds, opacity);
      d.trail += SPARKLE.trailEverySeconds;
    }
    while (d.around <= now) {
      this.spawn(now, center, radius, SPARKLE.aroundLifeSeconds, opacity);
      d.around += SPARKLE.aroundEverySeconds;
    }
  }

  /** 参加から外れた魚の記録を消す（出した粒は寿命まで残る）。 */
  forget(id: string) {
    this.due.delete(id);
  }

  /** 毎フレーム、粒の明るさを寿命とまたたきで更新する。 */
  update(now: number) {
    for (let i = 0; i < SPARKLE.capacity; i++) {
      const age = now - this.born[i]!;
      const life = this.life[i]!;
      let k = 0;
      if (life > 0 && age >= 0 && age < life) {
        const fade = 1 - age / life;
        // ふっと現れて、ちらちらまたたきながら消える
        const appear = Math.min(1, age / 0.08);
        // 星のまたたき：ときどき強く光る
        const sn = Math.sin(age * 14 + this.twinkle[i]!);
        const tw = 0.35 + 0.65 * sn * sn * sn * sn;
        k = this.strength[i]! * appear * fade * fade * tw;
      }
      const c = this.base[i]!;
      this.col[i * 3] = c.r * k;
      this.col[i * 3 + 1] = c.g * k;
      this.col[i * 3 + 2] = c.b * k;
    }
    this.points.geometry.attributes.color!.needsUpdate = true;
    this.points.geometry.attributes.position!.needsUpdate = true;
  }

  dispose() {
    this.root.remove(this.points);
    this.points.geometry.dispose();
    this.points.material.dispose();
    this.texture.dispose();
  }

  private spawn(now: number, at: THREE.Vector3, radius: number, life: number, opacity: number) {
    const i = this.next;
    this.next = (this.next + 1) % SPARKLE.capacity;
    // 半径 radius の球の中のランダムな点
    let x = 0, y = 0, z = 0;
    do {
      x = Math.random() * 2 - 1;
      y = Math.random() * 2 - 1;
      z = Math.random() * 2 - 1;
    } while (x * x + y * y + z * z > 1);
    this.pos[i * 3] = at.x + x * radius;
    this.pos[i * 3 + 1] = at.y + y * radius;
    this.pos[i * 3 + 2] = at.z + z * radius;
    this.born[i] = now;
    this.life[i] = life * (0.7 + 0.6 * Math.random());
    this.strength[i] = opacity;
    this.twinkle[i] = Math.random() * Math.PI * 2;
  }
}

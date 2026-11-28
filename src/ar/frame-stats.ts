/** フレーム時間の分布（平均だけでなく p95・最大・停止回数を見る: docs/03 §5）。 */
export class FrameStats {
  private readonly buf: number[] = [];
  private last: number | null = null;
  stalls = 0;
  frames = 0;
  constructor(private readonly size = 600, private readonly stallMs = 100) {}

  /** 前回からの経過 [ms] を返す。初回は null。 */
  tick(nowMs: number): number | null {
    const dt = this.last === null ? null : nowMs - this.last;
    this.last = nowMs;
    if (dt !== null) {
      this.frames++;
      if (dt > this.stallMs) this.stalls++;
      this.buf.push(dt);
      if (this.buf.length > this.size) this.buf.shift();
    }
    return dt;
  }

  reset() {
    this.buf.length = 0;
    this.last = null;
    this.stalls = 0;
    this.frames = 0;
  }

  summary() {
    if (this.buf.length === 0) return { samples: 0, meanMs: null, p50Ms: null, p95Ms: null, maxMs: null, fps: null, stalls: this.stalls, frames: this.frames };
    const s = [...this.buf].sort((a, b) => a - b);
    const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
    const mean = s.reduce((a, b) => a + b, 0) / s.length;
    return { samples: s.length, meanMs: mean, p50Ms: q(0.5), p95Ms: q(0.95), maxMs: s[s.length - 1]!, fps: 1000 / mean, stalls: this.stalls, frames: this.frames };
  }
}

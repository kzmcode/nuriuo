/**
 * ARセッションの状態と座標系の世代（worldEpoch）。SDK非依存の純粋ロジック。
 * docs/02_AR_DESIGN.md §6.1, docs/09_UX_SPEC.md §5。
 *
 * 方針:
 * - start / stop / recenter / 未確認の復帰 / カメラ切替 のたびに新しい世代を発行し、位置合わせを破棄する。
 * - SDKが信頼度やリセット識別子を出さない部分は推定で埋めない。
 */
import type { EpochChangeReason, ScaleMode } from '../../contracts/ar-adapter';
import { type BuildingAlignment, alignmentUsability } from '../alignment/alignment';

export type SessionPhase =
  | 'idle'
  | 'starting'
  | 'aligning'
  | 'exploring'
  | 'recovering'
  | 'stopped'
  | 'error';

/** SDKから観測した追跡状態。8th Wall の reality.trackingstatus は NORMAL / LIMITED。 */
export type ObservedTracking = 'unknown' | 'normal' | 'limited';

export interface SessionSnapshot {
  readonly phase: SessionPhase;
  readonly worldEpoch: string | null;
  readonly epochChangeReason: EpochChangeReason | null;
  readonly epochCount: number;
  readonly tracking: ObservedTracking;
  readonly trackingReason: string | null;
  readonly alignment: BuildingAlignment | null;
  readonly invalidatedAlignments: number;
  readonly lastError: string | null;
  readonly scaleMode: ScaleMode;
}

export class ArSessionModel {
  private snap: SessionSnapshot;
  private readonly nonce: string;
  private readonly listeners = new Set<(s: SessionSnapshot) => void>();

  constructor(scaleMode: ScaleMode, nonce: string = randomNonce()) {
    this.nonce = nonce;
    this.snap = {
      phase: 'idle',
      worldEpoch: null,
      epochChangeReason: null,
      epochCount: 0,
      tracking: 'unknown',
      trackingReason: null,
      alignment: null,
      invalidatedAlignments: 0,
      lastError: null,
      scaleMode,
    };
  }

  get snapshot(): SessionSnapshot {
    return this.snap;
  }

  subscribe(listener: (s: SessionSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(patch: Partial<SessionSnapshot>) {
    this.snap = { ...this.snap, ...patch };
    for (const l of this.listeners) l(this.snap);
  }

  private newEpoch(reason: EpochChangeReason): string {
    const count = this.snap.epochCount + 1;
    const epoch = `${this.nonce}-${count}`;
    this.set({
      worldEpoch: epoch,
      epochCount: count,
      epochChangeReason: reason,
      alignment: null,
      invalidatedAlignments: this.snap.invalidatedAlignments + (this.snap.alignment ? 1 : 0),
      tracking: 'unknown',
      trackingReason: null,
    });
    return epoch;
  }

  beginStart(): string {
    if (this.snap.phase === 'starting' || this.snap.phase === 'aligning' || this.snap.phase === 'exploring' || this.snap.phase === 'recovering') {
      throw new Error(`ARはすでに${this.snap.phase}です`);
    }
    const epoch = this.newEpoch('start');
    this.set({ phase: 'starting', lastError: null });
    return epoch;
  }

  /** エンジンが起動し、カメラ映像と追跡処理が動き始めた。まだ位置合わせはない。 */
  engineRunning() {
    if (this.snap.phase !== 'starting') return;
    this.set({ phase: 'aligning' });
  }

  observeTracking(status: ObservedTracking, reason: string | null) {
    this.set({ tracking: status, trackingReason: reason });
    if (this.snap.phase === 'exploring' && status !== 'normal') this.set({ phase: 'recovering' });
    else if (this.snap.phase === 'recovering' && status === 'normal') {
      // 同じ worldEpoch のまま NORMAL へ戻った。SDKから座標系の不連続が通知される仕組みは未確認のため、
      // 再表示はするが、スタッフ確認（C点など）を促す表示は UI 側で残す。
      this.set({ phase: this.snap.alignment ? 'exploring' : 'aligning' });
    }
  }

  /** 位置合わせを採用。worldEpoch が現在と違えば拒否する。 */
  acceptAlignment(alignment: BuildingAlignment): boolean {
    if (!this.snap.worldEpoch || alignment.worldEpoch !== this.snap.worldEpoch) return false;
    if (alignment.scaleMode !== this.snap.scaleMode) return false;
    if (this.snap.phase !== 'aligning' && this.snap.phase !== 'exploring' && this.snap.phase !== 'recovering') return false;
    this.set({ alignment, phase: this.snap.tracking === 'normal' ? 'exploring' : 'recovering' });
    return true;
  }

  /** スタッフの「位置を合わせ直す」や recenter。座標系が変わり得るので必ず新世代。 */
  resetTracking(reason: EpochChangeReason = 'staff-reset'): string {
    const epoch = this.newEpoch(reason);
    if (this.snap.phase !== 'stopped' && this.snap.phase !== 'idle' && this.snap.phase !== 'error') this.set({ phase: 'aligning' });
    return epoch;
  }

  /** 停止（終了・撮影への切替・画面離脱）。位置合わせは保持しない。 */
  stopped(reason: EpochChangeReason = 'stop') {
    if (this.snap.phase === 'idle' || this.snap.phase === 'stopped') {
      this.set({ phase: 'stopped' });
      return;
    }
    this.newEpoch(reason);
    this.set({ phase: 'stopped' });
  }

  failed(message: string) {
    if (this.snap.worldEpoch) this.newEpoch('stop');
    this.set({ phase: 'error', lastError: message });
  }

  /** 現在の位置合わせで魚を描画してよいか。 */
  canRenderFish(facility: { id: string; revision: number }): boolean {
    if (!this.snap.worldEpoch) return false;
    return alignmentUsability(this.snap.alignment, {
      worldEpoch: this.snap.worldEpoch,
      facilityId: facility.id,
      facilityRevision: facility.revision,
      scaleMode: this.snap.scaleMode,
      trackingUsable: this.snap.tracking === 'normal',
    }).usable;
  }
}

function randomNonce(): string {
  const a = new Uint32Array(2);
  crypto.getRandomValues(a);
  return Array.from(a, (n) => n.toString(36)).join('');
}

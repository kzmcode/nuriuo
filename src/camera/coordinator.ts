/**
 * カメラ所有権の調停（none / capture / ar）。contracts/ar-adapter.ts CameraAccessCoordinator の実装。
 * - acquire / release を直列化する。
 * - 他の所有者が持っている間は奪わず CameraBusyError を投げる（呼び出し側が先に停止する）。
 * - release は実際の停止完了後に呼ぶ。重複 release は無視する。
 */
import type {
  CameraAccessCoordinator,
  CameraActiveOwner,
  CameraLease,
  CameraOwnership,
} from '../../contracts/ar-adapter';

export class CameraBusyError extends Error {
  constructor(readonly currentOwner: CameraActiveOwner, readonly requested: CameraActiveOwner) {
    super(`カメラは ${currentOwner} が使用中です（要求: ${requested}）`);
    this.name = 'CameraBusyError';
  }
}

export interface CameraLogEntry {
  readonly at: number;
  readonly event: 'acquire' | 'release' | 'rejected' | 'stale-release';
  readonly owner: CameraActiveOwner;
  readonly leaseId: string | null;
}

export class CameraCoordinator implements CameraAccessCoordinator {
  private state: CameraOwnership = { owner: 'none', phase: 'idle', leaseId: null };
  private queue: Promise<unknown> = Promise.resolve();
  private seq = 0;
  readonly log: CameraLogEntry[] = [];
  private readonly listeners = new Set<(s: CameraOwnership) => void>();

  constructor(private readonly now: () => number = () => performance.now()) {}

  private serial<T>(fn: () => T | Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private setState(s: CameraOwnership) {
    this.state = s;
    for (const l of this.listeners) l(s);
  }

  subscribe(l: (s: CameraOwnership) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  acquire<Owner extends CameraActiveOwner>(owner: Owner): Promise<CameraLease<Owner>> {
    return this.serial(() => {
      if (this.state.owner !== 'none') {
        this.log.push({ at: this.now(), event: 'rejected', owner, leaseId: null });
        throw new CameraBusyError(this.state.owner, owner);
      }
      const leaseId = `${owner}-${++this.seq}`;
      this.setState({ owner, phase: 'running', leaseId });
      this.log.push({ at: this.now(), event: 'acquire', owner, leaseId });
      return { leaseId, owner };
    });
  }

  /** 所有者が停止処理を始めたことを記録する（その間は他者も取得できない）。 */
  markStopping(lease: CameraLease): void {
    if (this.state.owner !== 'none' && this.state.leaseId === lease.leaseId) {
      this.setState({ owner: this.state.owner, phase: 'stopping', leaseId: lease.leaseId });
    }
  }

  release(lease: CameraLease): Promise<void> {
    return this.serial(() => {
      if (this.state.owner === 'none' || this.state.leaseId !== lease.leaseId) {
        this.log.push({ at: this.now(), event: 'stale-release', owner: lease.owner, leaseId: lease.leaseId });
        return;
      }
      this.setState({ owner: 'none', phase: 'idle', leaseId: null });
      this.log.push({ at: this.now(), event: 'release', owner: lease.owner, leaseId: lease.leaseId });
    });
  }

  getOwnership(): CameraOwnership {
    return this.state;
  }
}

/** アプリ全体で1つ。 */
export const cameraCoordinator = new CameraCoordinator();

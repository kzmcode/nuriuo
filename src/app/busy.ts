/**
 * 進行中の処理の登録。登録・探索・バックアップ・復元の最中はアプリ更新（SW切替＋再読込）を適用しない（F-15, UPD-01）。
 */
export type BusyKind = 'registering' | 'exploring' | 'backup' | 'restore' | 'capture';

const active = new Map<number, BusyKind>();
let seq = 0;
const listeners = new Set<() => void>();

export function beginBusy(kind: BusyKind): () => void {
  const id = ++seq;
  active.set(id, kind);
  listeners.forEach((l) => l());
  return () => {
    if (active.delete(id)) listeners.forEach((l) => l());
  };
}

export function busyKinds(): BusyKind[] {
  return [...new Set(active.values())];
}

export function subscribeBusy(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export const BUSY_LABEL: Record<BusyKind, string> = {
  registering: '作品の登録',
  exploring: 'AR探索',
  backup: 'バックアップ作成',
  restore: '復元',
  capture: '撮影',
};

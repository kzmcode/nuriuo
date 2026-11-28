/**
 * Service Worker の登録と、作業を中断しない更新。
 * - 新版は waiting のまま待機。作業中（busy）でなければスタッフ・利用者の操作で適用する。
 * - 自動で skipWaiting / 再読込しない。作品DBには触れない。
 */
import { busyKinds, type BusyKind } from '../app/busy';

export type UpdateState = 'unsupported' | 'dev' | 'idle' | 'update-ready' | 'applying' | 'error';

let state: UpdateState = 'idle';
let registration: ServiceWorkerRegistration | null = null;
let lastError: string | null = null;
const listeners = new Set<() => void>();
const set = (s: UpdateState) => {
  state = s;
  listeners.forEach((l) => l());
};

export function updateState() {
  return { state, lastError, scope: registration?.scope ?? null };
}
export function subscribeUpdate(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export async function registerServiceWorker(): Promise<void> {
  if (import.meta.env.DEV) return set('dev'); // 開発サーバーでは SW を使わない（古いキャッシュとの混在を避ける）
  if (!('serviceWorker' in navigator)) return set('unsupported');
  try {
    registration = await navigator.serviceWorker.register('./sw.js', { scope: './' });
    const watch = (sw: ServiceWorker | null) => {
      if (!sw) return;
      sw.addEventListener('statechange', () => {
        if (sw.state === 'installed' && navigator.serviceWorker.controller) set('update-ready');
      });
    };
    if (registration.waiting && navigator.serviceWorker.controller) set('update-ready');
    registration.addEventListener('updatefound', () => watch(registration!.installing));
    // 定期的に更新を確認（Wi-Fi接続時）。適用はしない。
    setInterval(() => registration?.update().catch(() => undefined), 30 * 60 * 1000);
  } catch (e) {
    lastError = (e as Error).message;
    set('error');
  }
}

export function checkForUpdate() {
  return registration?.update();
}

/** 作業中なら適用せず、その理由を返す。 */
export function applyUpdate(): { applied: boolean; blockedBy: BusyKind[] } {
  const busy = busyKinds();
  if (busy.length) return { applied: false, blockedBy: busy };
  const waiting = registration?.waiting;
  if (!waiting) return { applied: false, blockedBy: [] };
  set('applying');
  navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true });
  waiting.postMessage({ type: 'SKIP_WAITING' });
  return { applied: true, blockedBy: [] };
}

export async function currentBuildId(): Promise<string | null> {
  const ctl = navigator.serviceWorker?.controller;
  if (!ctl) return null;
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    const t = setTimeout(() => resolve(null), 1000);
    ch.port1.onmessage = (ev) => {
      clearTimeout(t);
      resolve((ev.data as { buildId?: string }).buildId ?? null);
    };
    ctl.postMessage({ type: 'GET_BUILD_ID' }, [ch.port2]);
  });
}

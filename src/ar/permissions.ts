/**
 * iOS Safari の動きセンサー許可（DeviceMotionEvent / DeviceOrientationEvent.requestPermission）。
 * ボタンのタップ処理の最初で、await を挟まずに呼ぶ必要がある（ユーザー操作の直後でないと拒否される）。
 * 先にアプリ側で許可を得ておき、8th Wall エンジンが英語の許可画面を出さずに済むようにする（実機で要確認）。
 */
export type MotionPermission = 'granted' | 'denied' | 'not-required' | 'error';

type PermissionApi = { requestPermission?: () => Promise<'granted' | 'denied' | 'default'> };

export function requestMotionPermissions(): Promise<MotionPermission> {
  const dme = (window as unknown as { DeviceMotionEvent?: PermissionApi }).DeviceMotionEvent;
  const doe = (window as unknown as { DeviceOrientationEvent?: PermissionApi }).DeviceOrientationEvent;
  const calls = [dme, doe].filter((x): x is Required<PermissionApi> => typeof x?.requestPermission === 'function').map((x) => x.requestPermission());
  if (calls.length === 0) return Promise.resolve('not-required'); // iOS 以外・古い iOS
  return Promise.all(calls)
    .then((r) => (r.every((v) => v === 'granted') ? 'granted' : 'denied'))
    .catch(() => 'error' as const);
}

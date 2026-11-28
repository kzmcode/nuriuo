import { useEffect, useState } from 'react';
import { resolveFacility, type ResolvedFacility } from '../app/facility';
import { probeCapabilities, type CapabilityProbe } from '../diagnostics/diagnostics';
import type { AppCtx } from './App';
import { Screen } from './common';

const mark = (c: string) => (c === 'supported' ? '✅' : c === 'unsupported' ? '❌' : '❔');

/** U07 探索準備（スタッフ）。条件を順に示し、未完了ならその操作へ案内する。 */
export function ExplorePrep({ ctx }: { ctx: AppCtx }) {
  const [cap, setCap] = useState<CapabilityProbe | null>(null);
  const [fac, setFac] = useState<ResolvedFacility | null>(null);
  useEffect(() => {
    setCap(probeCapabilities());
    resolveFacility(ctx.svc.repo, ctx.session.demoFacility).then(setFac);
  }, [ctx.svc.repo, ctx.session.demoFacility]);

  const facilityText = !fac
    ? '…'
    : fac.source === 'explicit-demo'
      ? '架空デモ施設（計算確認用・現地ではない）'
      : !fac.validation.ok
        ? `施設設定にエラー（${fac.validation.issues.length}件）`
        : fac.config!.status === 'unconfigured'
          ? '現地未設定（実測した区画・基準点がまだありません）'
          : `実測設定 ${fac.config!.facilityId} rev${fac.config!.revision}`;

  return (
    <Screen title="水族館にはいる準備" onBack={() => ctx.go({ name: 'home' })} tone="staff">
      <ol className="checklist">
        <li>
          端末の対応（権限は要求していません）:
          {cap && (
            <ul>
              <li>{mark(cap.secureContext)} HTTPS（安全な接続）</li>
              <li>{mark(cap.webgl)} WebGL</li>
              <li>{mark(cap.getUserMedia)} カメラAPI</li>
              <li>{mark(cap.deviceOrientationEvent)} 端末の向きセンサー（SLAMに必要）</li>
              <li>{mark(cap.wasmSimd)} WebAssembly SIMD</li>
              <li>起動方法: {cap.displayMode === 'standalone' ? 'ホーム画面PWA' : cap.displayMode === 'browser' ? 'Safari等のタブ' : '不明'}</li>
            </ul>
          )}
          <span className="muted">8th Wall エンジン側の判定は AR 開始時に行います。</span>
        </li>
        <li>
          施設設定: {facilityText}
          {fac?.source === 'stored' && fac.config?.status === 'unconfigured' && (
            <div className="muted">
              実測なしで使える「端末基準の簡易モード」で始めます。AR開始後、追跡が安定した位置を中心に広めの範囲へ魚を置き、その場に固定します（端末には追従しません）。
              壁は認識しないため、離れた魚は表示しません。
            </div>
          )}
        </li>
        <li>選んだ魚: {ctx.session.selected.length > 0 ? `${ctx.session.selected.length}ひき（必ず参加させます）` : 'なし（みんなの魚）'}</li>
        <li>
          位置合わせ: 簡易モードは開始位置で自動。施設設定モードではスタッフが基準点A・Bを順にタップします（どちらも館内にカードは置きません）。
        </li>
      </ol>
      <div className="column">
        <button className="primary" onClick={() => ctx.go({ name: 'ar' })} disabled={!cap || cap.secureContext !== 'supported'}>
          AR をはじめる（技術検証）
        </button>
        {cap?.secureContext !== 'supported' && <p className="error">HTTPS でないためカメラ・ARを使えません。</p>}
        <button onClick={() => ctx.go({ name: 'simulation' })} disabled={!fac?.placeable}>
          模擬表示で泳ぎを確認（実機ARではありません）
        </button>
      </div>
    </Screen>
  );
}

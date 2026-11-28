import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import type { ArtworkRecord } from '../../contracts/model';
import { isTestDb, services, type Services } from '../app/services';
import { subscribeUpdate, updateState, applyUpdate } from '../pwa/register';
import { busyKinds, BUSY_LABEL } from '../app/busy';
import type { RegistrableTemplate } from '../templates/templates';
import { Home } from './Home';
import { TemplateSelect } from './TemplateSelect';
import { CaptureFlow } from './CaptureFlow';
import { Gallery } from './Gallery';
import { ExplorePrep } from './ExplorePrep';
const ArScreen = lazy(() => import('./ArScreen').then((m) => ({ default: m.ArScreen })));
const Simulation = lazy(() => import('./Simulation').then((m) => ({ default: m.Simulation })));
import { StaffHome } from './staff/StaffHome';

export type Route =
  | { name: 'home' }
  | { name: 'templates' }
  | { name: 'capture'; template: RegistrableTemplate }
  | { name: 'gallery' }
  | { name: 'explore-prep' }
  | { name: 'ar' }
  | { name: 'simulation' }
  | { name: 'staff' };

/** 画面をまたいで持つ一時状態。作品データではない（再起動で消えてよい）。 */
export interface SessionState {
  selected: string[];
  /** 架空デモ施設を明示的に使う（スタッフ・開発用）。保存しない。 */
  demoFacility: boolean;
  devTemplates: boolean;
}

export interface AppCtx {
  readonly svc: Services;
  readonly go: (r: Route) => void;
  readonly session: SessionState;
  readonly setSession: (p: Partial<SessionState>) => void;
  readonly onSaved: (a: ArtworkRecord) => void;
}

export function App() {
  const [svc, setSvc] = useState<Services | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [route, setRoute] = useState<Route>({ name: 'home' });
  const [session, setSessionState] = useState<SessionState>({ selected: [], demoFacility: false, devTemplates: false });
  const [upd, setUpd] = useState(updateState());

  useEffect(() => {
    services()
      .then(async (s) => {
        setSvc(s);
        const dev = await s.repo.getMeta<boolean>('devTemplatesEnabled');
        setSessionState((p) => ({ ...p, devTemplates: dev === true }));
      })
      .catch((e: Error) => setError(e.message));
    const unsub = subscribeUpdate(() => setUpd(updateState()));
    return () => {
      unsub();
    };
  }, []);

  const setSession = useCallback((p: Partial<SessionState>) => setSessionState((s) => ({ ...s, ...p })), []);
  const go = useCallback((r: Route) => {
    setRoute(r);
    window.scrollTo(0, 0);
  }, []);

  if (error) {
    return (
      <div className="screen">
        <main>
          <h1>ぬりうお</h1>
          <p className="error">保存領域を開けませんでした。作品は消していません。</p>
          <p className="muted">{error}</p>
          <button onClick={() => location.reload()}>もう一度ひらく</button>
        </main>
      </div>
    );
  }
  if (!svc) return <div className="loading">ぬりうお をひらいています…</div>;

  const ctx: AppCtx = { svc, go, session, setSession, onSaved: () => undefined };
  const showUpdate = upd.state === 'update-ready' && route.name !== 'ar' && route.name !== 'capture';

  return (
    <>
      {isTestDb() && <div className="testdb-banner">検証用データベース（本番の作品ではありません）</div>}
      {showUpdate && (
        <div className="update-banner">
          あたらしい版があります。
          <button
            onClick={() => {
              const r = applyUpdate();
              if (!r.applied && r.blockedBy.length) alert(`${r.blockedBy.map((b) => BUSY_LABEL[b]).join('・')}が終わってから更新してください`);
            }}
            disabled={busyKinds().length > 0}
          >
            更新する
          </button>
        </div>
      )}
      {route.name === 'home' && <Home ctx={ctx} />}
      {route.name === 'templates' && <TemplateSelect ctx={ctx} />}
      {route.name === 'capture' && <CaptureFlow ctx={ctx} template={route.template} />}
      {route.name === 'gallery' && <Gallery ctx={ctx} />}
      {route.name === 'explore-prep' && <ExplorePrep ctx={ctx} />}
      <Suspense fallback={<div className="loading">よみこみちゅう…</div>}>
        {route.name === 'ar' && <ArScreen ctx={ctx} />}
        {route.name === 'simulation' && <Simulation ctx={ctx} />}
      </Suspense>
      {route.name === 'staff' && <StaffHome ctx={ctx} />}
    </>
  );
}

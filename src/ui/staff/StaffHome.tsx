import { useState } from 'react';
import type { AppCtx } from '../App';
import { Screen } from '../common';
import { DiagnosticsPanel } from './DiagnosticsPanel';
import { WorksPanel } from './WorksPanel';
import { BackupPanel } from './BackupPanel';
import { RestorePanel } from './RestorePanel';
import { FacilityPanel } from './FacilityPanel';
import { DevPanel } from './DevPanel';
import { AboutPanel } from './AboutPanel';

const TABS = [
  ['diag', '診断'],
  ['works', '作品整理'],
  ['backup', 'バックアップ'],
  ['restore', '復元'],
  ['facility', '施設設定'],
  ['dev', '開発・検証'],
  ['about', 'このアプリについて'],
] as const;
type Tab = (typeof TABS)[number][0];

/** U10 スタッフ管理。子ども向けの通常操作とは分ける（UI-04）。 */
export function StaffHome({ ctx }: { ctx: AppCtx }) {
  const [tab, setTab] = useState<Tab>('diag');
  return (
    <Screen title="スタッフ管理" onBack={() => ctx.go({ name: 'home' })} tone="staff">
      <nav className="tabs">
        {TABS.map(([id, label]) => (
          <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </nav>
      {tab === 'diag' && <DiagnosticsPanel ctx={ctx} />}
      {tab === 'works' && <WorksPanel ctx={ctx} />}
      {tab === 'backup' && <BackupPanel ctx={ctx} />}
      {tab === 'restore' && <RestorePanel ctx={ctx} />}
      {tab === 'facility' && <FacilityPanel ctx={ctx} />}
      {tab === 'dev' && <DevPanel ctx={ctx} />}
      {tab === 'about' && <AboutPanel />}
    </Screen>
  );
}

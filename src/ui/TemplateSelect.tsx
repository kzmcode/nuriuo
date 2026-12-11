import proposalSheetUrl from '../../assets/templates/proposal_sheet.png?url';
import { catalog, templateChoices } from '../templates/templates';
import type { AppCtx } from './App';
import { Screen } from './common';

/** U02 台紙選択。proposal の台紙は見本を出すが「じゅんびちゅう」で選べない（CAP-08）。 */
export function TemplateSelect({ ctx }: { ctx: AppCtx }) {
  const choices = templateChoices(ctx.session.devTemplates);
  return (
    <Screen title="どのさかなにぬった？" onBack={() => ctx.go({ name: 'home' })}>
      <div className="template-grid">
        {choices.map((c) => {
          if (c.kind === 'not-ready') {
            const e = c.entry;
            return (
              <div key={`${e.templateId}@${e.templateVersion}`} className="template-card disabled" aria-disabled>
                <SheetImage crop={e.sourceCrop} />
                <strong>{e.displayName}</strong>
                <span className="muted">
                  {e.templateId} v{e.templateVersion}・じゅんびちゅう
                </span>
                <small className="muted">未作成: {c.missing.join(', ')}</small>
              </div>
            );
          }
          if (c.entry) {
            const t = c.template;
            return (
              <button key={`${t.templateId}@${t.templateVersion}`} className="template-card" onClick={() => ctx.go({ name: 'capture', template: t })}>
                <SheetImage crop={c.entry.sourceCrop} />
                <strong>{t.displayName}</strong>
                <span className="muted">
                  {t.templateId} v{t.templateVersion}{t.readiness === 'trial' ? '・試作版' : ''}
                </span>
              </button>
            );
          }
          const t = c.template;
          return (
            <button key={t.templateId} className="template-card dev" onClick={() => ctx.go({ name: 'capture', template: t })}>
              <div className="template-img dev-oval" />
              <strong>{t.displayName}</strong>
              <span className="muted">
                {t.templateId} v{t.templateVersion}・開発用の合成台紙
              </span>
            </button>
          );
        })}
      </div>
      <p className="note">
        F01 は試作版の台紙です（採用前）。F02〜F04 は輪郭データを作成中です。
      </p>
    </Screen>
  );
}

/** 提案原画から台紙1枚ぶんを切り出して見せる。 */
function SheetImage({ crop }: { crop: { x: number; y: number; width: number; height: number } }) {
  const sheet = catalog.sourceSheet;
  const scale = 220 / crop.width;
  return (
    <div
      className="template-img"
      style={{
        width: crop.width * scale,
        height: crop.height * scale,
        backgroundImage: `url(${proposalSheetUrl})`,
        backgroundSize: `${sheet.width * scale}px ${sheet.height * scale}px`,
        backgroundPosition: `-${crop.x * scale}px -${crop.y * scale}px`,
      }}
    />
  );
}

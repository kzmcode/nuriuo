import proposalSheetUrl from '../../assets/templates/proposal_sheet.png?url';
import { catalog, templateChoices } from '../templates/templates';
import type { AppCtx } from './App';
import { Screen } from './common';

/** U02 台紙選択。proposal の台紙は見本を出すが「じゅんびちゅう」で選べない（CAP-08）。 */
export function TemplateSelect({ ctx }: { ctx: AppCtx }) {
  const choices = templateChoices(ctx.session.devTemplates);
  const sheet = catalog.sourceSheet;
  return (
    <Screen title="どのさかなにぬった？" onBack={() => ctx.go({ name: 'home' })}>
      <div className="template-grid">
        {choices.map((c) => {
          if (c.kind === 'not-ready') {
            const e = c.entry;
            const scale = 220 / e.sourceCrop.width;
            return (
              <div key={`${e.templateId}@${e.templateVersion}`} className="template-card disabled" aria-disabled>
                <div
                  className="template-img"
                  style={{
                    width: e.sourceCrop.width * scale,
                    height: e.sourceCrop.height * scale,
                    backgroundImage: `url(${proposalSheetUrl})`,
                    backgroundSize: `${sheet.width * scale}px ${sheet.height * scale}px`,
                    backgroundPosition: `-${e.sourceCrop.x * scale}px -${e.sourceCrop.y * scale}px`,
                  }}
                />
                <strong>{e.displayName}</strong>
                <span className="muted">
                  {e.templateId} v{e.templateVersion}・じゅんびちゅう
                </span>
                <small className="muted">未作成: {c.missing.join(', ')}</small>
              </div>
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
      {!ctx.session.devTemplates && (
        <p className="note">
          いまは登録できる台紙がありません。台紙 F01〜F04 は提案段階で、輪郭マスク・メッシュ・変形データが未作成です。
          撮影処理の検証はスタッフ画面で「開発用台紙」を有効にすると行えます。
        </p>
      )}
    </Screen>
  );
}

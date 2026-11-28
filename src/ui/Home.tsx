import type { AppCtx } from './App';
import { LongPressButton } from './common';

export function Home({ ctx }: { ctx: AppCtx }) {
  const n = ctx.session.selected.length;
  return (
    <div className="screen home">
      <main>
        <h1 className="title">ぬりうお</h1>
        <div className="big-buttons">
          <button className="big make" onClick={() => ctx.go({ name: 'templates' })}>
            🎨 さかなをつくる
          </button>
          <button className="big pick" onClick={() => ctx.go({ name: 'gallery' })}>
            🔍 さがすさかなをえらぶ
            {n > 0 && <small>（{n}ぴき えらんだよ）</small>}
          </button>
          <button className="big enter" onClick={() => ctx.go({ name: 'explore-prep' })}>
            🐟 水族館にはいる
          </button>
        </div>
        {n > 0 && (
          <button className="link" onClick={() => ctx.setSession({ selected: [] })}>
            つぎのひと（えらんださかなをもどす）
          </button>
        )}
      </main>
      <footer className="home-foot">
        <LongPressButton className="staff-entry" onConfirm={() => ctx.go({ name: 'staff' })}>
          スタッフ（ながおし）
        </LongPressButton>
      </footer>
    </div>
  );
}

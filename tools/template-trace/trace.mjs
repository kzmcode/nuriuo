import { readPgm } from './pgm.mjs';
import { writeRgbPng } from './png.mjs';
import { writeFileSync } from 'node:fs';
const [, , pgm, outJson, outPng, gx0, gy0, gx1, gy1, canonW] = process.argv;
const { w, h, d } = readPgm(pgm);
const G = { x0: +gx0, y0: +gy0, x1: +gx1, y1: +gy1 };
// 1) 線（暗い画素）を少し太らせて、細い切れ目から背景が流れ込まないようにする
const dark = new Uint8Array(w * h);
for (let i = 0; i < w * h; i++) dark[i] = d[i] < 140 ? 1 : 0;
const R = 2, thick = new Uint8Array(w * h);
for (let y = R; y < h - R; y++) for (let x = R; x < w - R; x++) { if (!dark[y * w + x]) continue; for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) thick[(y + dy) * w + x + dx] = 1; }
// 2) ガイド枠の内側（L字の印から少し内側）で、枠のふちから背景を塗りつぶす
const m = 12, X0 = G.x0 + m, Y0 = G.y0 + m, X1 = G.x1 - m, Y1 = G.y1 - m;
const bg = new Uint8Array(w * h), st = [];
const push = (x, y) => { if (x < X0 || y < Y0 || x > X1 || y > Y1) return; const i = y * w + x; if (bg[i] || thick[i]) return; bg[i] = 1; st.push(i); };
for (let x = X0; x <= X1; x++) { push(x, Y0); push(x, Y1); }
for (let y = Y0; y <= Y1; y++) { push(X0, y); push(X1, y); }
while (st.length) { const i = st.pop(), x = i % w, y = (i / w) | 0; push(x + 1, y); push(x - 1, y); push(x, y + 1); push(x, y - 1); }
const inside = (x, y) => x >= X0 && y >= Y0 && x <= X1 && y <= Y1 && !bg[y * w + x];
// 3) 外周をたどる（Moore 近傍）。最初の内側画素から
let sx = -1, sy = -1;
outer: for (let y = Y0; y <= Y1; y++) for (let x = X0; x <= X1; x++) if (inside(x, y)) { sx = x; sy = y; break outer; }
const dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const pts = [[sx, sy]]; let cx = sx, cy = sy, dir = 7;
for (let guard = 0; guard < 1e6; guard++) {
  let found = false;
  for (let k = 0; k < 8; k++) { const nd = (dir + 6 + k) % 8; const nx = cx + dirs[nd][0], ny = cy + dirs[nd][1]; if (inside(nx, ny)) { cx = nx; cy = ny; dir = nd; found = true; break; } }
  if (!found || (cx === sx && cy === sy)) break;
  pts.push([cx, cy]);
}
// 4) 単純化（Douglas-Peucker）
const dp = (p, eps) => { if (p.length < 3) return p; const [a, b] = [p[0], p[p.length - 1]]; let md = 0, mi = 0; for (let i = 1; i < p.length - 1; i++) { const q = p[i]; const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; const dd = Math.abs((b[0] - a[0]) * (a[1] - q[1]) - (a[0] - q[0]) * (b[1] - a[1])) / L; if (dd > md) { md = dd; mi = i; } } return md > eps ? [...dp(p.slice(0, mi + 1), eps).slice(0, -1), ...dp(p.slice(mi), eps)] : [a, b]; };
const half = pts.length >> 1;
const simp = [...dp(pts.slice(0, half + 1), 1.2).slice(0, -1), ...dp([...pts.slice(half), pts[0]], 1.2).slice(0, -1)];
// 5) 正規化画像（ガイド枠＝canonical）座標へ
const s = +canonW / (G.x1 - G.x0);
const cw = +canonW, ch = Math.round((G.y1 - G.y0) * s);
const cp = simp.map(([x, y]) => [(x - G.x0) * s, (y - G.y0) * s]);
const xs = cp.map((p) => p[0]), ys = cp.map((p) => p[1]);
const pad = 12;
const fr = { x: Math.floor(Math.min(...xs) - pad), y: Math.floor(Math.min(...ys) - pad) };
fr.width = Math.ceil(Math.max(...xs) + pad) - fr.x; fr.height = Math.ceil(Math.max(...ys) + pad) - fr.y;
const poly = cp.map(([x, y]) => [+((x - fr.x) / fr.width).toFixed(4), +((y - fr.y) / fr.height).toFixed(4)]);
writeFileSync(outJson, JSON.stringify({ canonicalSize: { width: cw, height: ch }, fishRegion: fr, polygon: poly, tracedPoints: pts.length }, null, 1));
// 確認画像：元画像の上に、内側＝水色、輪郭点＝赤
const rgb = Buffer.alloc(w * h * 3);
for (let i = 0; i < w * h; i++) { const v = d[i]; const x = i % w, y = (i / w) | 0; const inn = inside(x, y); rgb[i * 3] = inn ? v * 0.6 : v; rgb[i * 3 + 1] = inn ? Math.min(255, v * 0.8 + 50) : v; rgb[i * 3 + 2] = inn ? 255 : v; }
for (const [x, y] of simp) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const i = (y + dy) * w + x + dx; rgb[i * 3] = 255; rgb[i * 3 + 1] = 0; rgb[i * 3 + 2] = 0; }
writeRgbPng(outPng, w, h, rgb);
console.log({ points: pts.length, simplified: simp.length, canonical: [cw, ch], fishRegion: fr });

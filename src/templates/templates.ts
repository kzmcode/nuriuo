/**
 * 台紙レジストリー。docs/05 §4。
 * - config/template-catalog.proposal.json の F01〜F04 は readiness=proposal（mask/mesh/rig 未作成）→ 新規登録不可。
 * - 開発用台紙 DEV-OVAL は、撮影→補正→切り抜き→保存→表示の経路を検証するための合成台紙。
 *   スタッフ設定で明示的に有効化したときだけ選択肢に出る。児童館で配る台紙ではない。
 */
import catalogJson from '../../config/template-catalog.proposal.json';
import f01Json from './f01-v0.1.json';
import type { TemplateCatalogEntry, TemplateCatalogV1 } from '../../contracts/model';
import type { Quad } from '../capture/homography';
import { canonicalJson } from '../backup/format';
import { sha256Hex, utf8 } from '../storage/hash';

export const catalog = catalogJson as unknown as TemplateCatalogV1;

/** 登録に使える台紙定義（JSONで保存・バックアップできるデータだけを持つ。コードを含めない）。 */
export interface RegistrableTemplate {
  readonly templateId: string;
  readonly templateVersion: string;
  readonly displayName: string;
  /** ready: 採用済み。trial: 試作台紙（採用判断の前、docs/11 O07）。dev-synthetic: 開発用の合成台紙。 */
  readonly readiness: 'ready' | 'trial' | 'dev-synthetic';
  /** 補正後の正規化画像の寸法（px）。 */
  readonly canonicalSize: { readonly width: number; readonly height: number };
  /** 撮影時に合わせる4点の、正規化画像上の座標。左上→右上→右下→左下。 */
  readonly guidePoints: Quad;
  /** 撮影時に何を合わせるかの説明（紙の角か、印の中心か）。 */
  readonly guideDescription: string;
  /** 正規化画像上の魚の切り抜き矩形。マスク・UV はこの矩形を基準にする。 */
  readonly fishRegion: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly mask: DevOvalMask | PolygonMask;
  /** 揺らしの定義。dev では暫定の一律パラメーターで、台紙別 rig ではない。 */
  readonly rig: { readonly kind: 'provisional-uniform-sway'; readonly tailSide: 'right' | 'left'; readonly amplitude: number; readonly periodSeconds: number };
}

/**
 * 印刷台紙の外周（輪郭線の外側）をなぞった多角形。fishRegion を 0..1 に正規化した座標。
 * 内側は線も白い塗り残しもすべて作品として残す。台紙PDFから tools で生成し、手で書かない。
 */
export interface PolygonMask {
  readonly kind: 'polygon-v1';
  readonly polygon: readonly (readonly [number, number])[];
}

/** 開発用の合成マスク。fishRegion を 0..1 に正規化した座標で、楕円の胴体＋三角の尾。 */
export interface DevOvalMask {
  readonly kind: 'dev-oval-v1';
  readonly body: { readonly cx: number; readonly cy: number; readonly rx: number; readonly ry: number };
  readonly tail: readonly [readonly [number, number], readonly [number, number], readonly [number, number]];
  /** 輪郭線を含むよう外側へ広げる量（fishRegion の高さ比）。 */
  readonly outlineAllowance: number;
}

export const DEV_OVAL_TEMPLATE: RegistrableTemplate & { readonly mask: DevOvalMask } = {
  templateId: 'DEV-OVAL',
  templateVersion: '0.0-dev',
  displayName: '開発用（だえん）',
  readiness: 'dev-synthetic',
  canonicalSize: { width: 1414, height: 1000 },
  guidePoints: [
    { x: 0, y: 0 },
    { x: 1414, y: 0 },
    { x: 1414, y: 1000 },
    { x: 0, y: 1000 },
  ],
  guideDescription: '開発用台紙の外枠（印刷した黒い枠線の外側の角）',
  fishRegion: { x: 207, y: 200, width: 1000, height: 600 },
  mask: {
    kind: 'dev-oval-v1',
    body: { cx: 0.42, cy: 0.5, rx: 0.38, ry: 0.42 },
    tail: [
      [0.72, 0.5],
      [0.98, 0.12],
      [0.98, 0.88],
    ],
    outlineAllowance: 0.012,
  },
  rig: { kind: 'provisional-uniform-sway', tailSide: 'right', amplitude: 0.06, periodSeconds: 1.6 },
};

export const DEV_TEMPLATES: readonly RegistrableTemplate[] = [DEV_OVAL_TEMPLATE];

/**
 * 試作台紙 F01 v0.1（まるいさかな）。fish_templates_v0.1.pdf の1ページ目から生成（tools/trace-template.mjs）。
 * ガイドは紙の四すみの L字の印の外側の角。採用判断（O07）の前の試作であり、版を変えずに中身を差し替えない。
 */
export const F01_TEMPLATE = f01Json as unknown as RegistrableTemplate;

/** 台紙選択に通常どおり出す、登録できる印刷台紙。 */
export const PRINT_TEMPLATES: readonly RegistrableTemplate[] = [F01_TEMPLATE];

export function definitionJson(t: RegistrableTemplate): string {
  return canonicalJson(t);
}

export async function definitionSha256(t: RegistrableTemplate): Promise<string> {
  return sha256Hex(utf8(definitionJson(t)));
}

export function parseTemplateDefinition(json: string): RegistrableTemplate | null {
  try {
    const v = JSON.parse(json) as RegistrableTemplate;
    if (v.mask?.kind !== 'dev-oval-v1' && v.mask?.kind !== 'polygon-v1') return null; // 未知のマスク形式は描画に使わない（別版で代用しない）
    return v;
  } catch {
    return null;
  }
}

export type TemplateAvailability =
  | { readonly kind: 'registrable'; readonly template: RegistrableTemplate; readonly entry?: TemplateCatalogEntry }
  | { readonly kind: 'not-ready'; readonly entry: TemplateCatalogEntry; readonly missing: readonly string[] };

/** 台紙選択画面の一覧。proposal は「準備中」として見せるが登録へ進めない（CAP-08）。 */
export function templateChoices(includeDev: boolean): TemplateAvailability[] {
  const out: TemplateAvailability[] = catalog.templates.map((entry) => {
    const printable = PRINT_TEMPLATES.find((t) => t.templateId === entry.templateId && t.templateVersion === entry.templateVersion);
    if (printable) return { kind: 'registrable', template: printable, entry };
    if (entry.readiness === 'ready') {
      // 実用カタログで ready が追加されたら、ここで mask 画像等を読む実装を追加する（現在は該当なし）。
      return { kind: 'not-ready', entry, missing: ['ready台紙の読込処理が未実装'] };
    }
    const missing = (['canonicalSize', 'guidePoints', 'fishRegion', 'normalizedImage', 'mask', 'mesh', 'rig'] as const).filter(
      (k) => entry[k] === null,
    );
    return { kind: 'not-ready', entry, missing };
  });
  if (includeDev) for (const t of DEV_TEMPLATES) out.push({ kind: 'registrable', template: t });
  return out;
}

const insideTriangle = (px: number, py: number, t: DevOvalMask['tail']) => {
  const [a, b, c] = t;
  const s = (p: readonly [number, number], q: readonly [number, number]) => (q[0] - p[0]) * (py - p[1]) - (q[1] - p[1]) * (px - p[0]);
  const d1 = s(a, b), d2 = s(b, c), d3 = s(c, a);
  return (d1 >= 0 && d2 >= 0 && d3 >= 0) || (d1 <= 0 && d2 <= 0 && d3 <= 0);
};

/** fishRegion を width×height に縮尺した輪郭マスク（0..255、4x4 の超標本化で縁を滑らかにする）。 */
export function rasterizeMask(t: RegistrableTemplate, width: number, height: number): Uint8Array {
  const m = t.mask;
  if (m.kind === 'polygon-v1') return rasterizePolygon(m.polygon, width, height);
  const out = new Uint8Array(width * height);
  const grow = m.outlineAllowance;
  const SS = 4;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let hit = 0;
      for (let sy = 0; sy < SS; sy++)
        for (let sx = 0; sx < SS; sx++) {
          const u = (x + (sx + 0.5) / SS) / width;
          const v = (y + (sy + 0.5) / SS) / height;
          const ex = (u - m.body.cx) / (m.body.rx + grow);
          const ey = (v - m.body.cy) / (m.body.ry + grow);
          if (ex * ex + ey * ey <= 1 || insideTriangle(u, v, m.tail)) hit++;
        }
      out[y * width + x] = Math.round((hit / (SS * SS)) * 255);
    }
  }
  return out;
}

/**
 * 多角形（0..1 座標）の塗りつぶし。走査線ごとに辺との交点を求めて区間を塗る（偶奇規則）。
 * 縦4本・横は交点の端数で覆う割合を足し、縁を滑らかにする。画素ごとに全辺を調べないので大きな画像でも速い。
 */
function rasterizePolygon(poly: PolygonMask['polygon'], width: number, height: number): Uint8Array {
  const SS = 4;
  const acc = new Float32Array(width * height);
  const pts = poly.map(([u, v]) => [u * width, v * height] as const);
  const xs: number[] = [];
  for (let y = 0; y < height; y++) {
    for (let sy = 0; sy < SS; sy++) {
      const py = y + (sy + 0.5) / SS;
      xs.length = 0;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i]!;
        const [xj, yj] = pts[j]!;
        if (yi > py !== yj > py) xs.push(xi + ((py - yi) / (yj - yi)) * (xj - xi));
      }
      xs.sort((a, b) => a - b);
      const row = y * width;
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const x0 = Math.max(0, xs[k]!), x1 = Math.min(width, xs[k + 1]!);
        if (x1 <= x0) continue;
        const i0 = Math.floor(x0), i1 = Math.floor(x1);
        if (i0 === i1) {
          acc[row + i0]! += x1 - x0;
          continue;
        }
        acc[row + i0]! += i0 + 1 - x0;
        for (let x = i0 + 1; x < i1; x++) acc[row + x]! += 1;
        if (i1 < width) acc[row + i1]! += x1 - i1;
      }
    }
  }
  const out = new Uint8Array(width * height);
  for (let i = 0; i < out.length; i++) out[i] = Math.round(Math.min(1, acc[i]! / SS) * 255);
  return out;
}

/** 開発用台紙の印刷用SVG（A4横、外枠＝補正の基準）。 */
export function devTemplateSvg(t: typeof DEV_OVAL_TEMPLATE = DEV_OVAL_TEMPLATE): string {
  const { width: W, height: H } = t.canonicalSize;
  const r = t.fishRegion;
  const m = t.mask;
  const X = (u: number) => r.x + u * r.width;
  const Y = (v: number) => r.y + v * r.height;
  const tail = m.tail.map(([u, v]) => `${X(u)},${Y(v)}`).join(' ');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="297mm" height="210mm">
  <rect x="4" y="4" width="${W - 8}" height="${H - 8}" fill="#fff" stroke="#000" stroke-width="8"/>
  <polygon points="${tail}" fill="none" stroke="#000" stroke-width="10" stroke-linejoin="round"/>
  <ellipse cx="${X(m.body.cx)}" cy="${Y(m.body.cy)}" rx="${m.body.rx * r.width}" ry="${m.body.ry * r.height}" fill="#fff" stroke="#000" stroke-width="10"/>
  <circle cx="${X(m.body.cx - m.body.rx * 0.6)}" cy="${Y(m.body.cy - 0.08)}" r="22" fill="none" stroke="#000" stroke-width="8"/>
  <text x="${W - 30}" y="${H - 30}" font-size="28" text-anchor="end" font-family="sans-serif">${t.templateId} v${t.templateVersion}（開発用・児童館配布用ではありません）</text>
</svg>`;
}

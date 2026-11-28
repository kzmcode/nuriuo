/**
 * 施設設定の意味検証。contracts/facility.ts 末尾のコメントに列挙された検査を実装する。
 * JSON Schema の構造検証の代用ではなく、読込時に最低限の構造も確かめる。
 */
import type {
  FacilityConfig,
  FacilityValidationIssue,
  FacilityZone,
  PointXZ,
} from '../../contracts/facility';
import { isSimplePolygon, pointInPolygon, segmentOnBoundary } from './geometry';

export type FacilityUsage = 'production' | 'explicit-demo';

export interface FacilityValidationResult {
  readonly ok: boolean;
  readonly config: FacilityConfig | null;
  readonly issues: readonly FacilityValidationIssue[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isPt = (v: unknown): v is PointXZ => isObj(v) && isNum(v.x) && isNum(v.z);

export function validateFacility(raw: unknown, usage: FacilityUsage): FacilityValidationResult {
  const issues: FacilityValidationIssue[] = [];
  const add = (path: string, code: string, message: string) => issues.push({ path, code, message });

  if (!isObj(raw)) return { ok: false, config: null, issues: [{ path: '', code: 'not-object', message: 'JSONオブジェクトではありません' }] };
  if (raw.schemaVersion !== 1) add('schemaVersion', 'unsupported-schema', '対応していない schemaVersion です');
  if (typeof raw.facilityId !== 'string' || raw.facilityId === '') add('facilityId', 'required', 'facilityId が必要です');
  if (!Number.isSafeInteger(raw.revision) || (raw.revision as number) < 1) add('revision', 'invalid', 'revision は1以上の整数です');
  const cs = raw.coordinateSystem;
  if (!isObj(cs) || cs.units !== 'm' || cs.handedness !== 'right' || cs.up !== '+Y' || cs.planRight !== '+X' || cs.planDown !== '+Z') {
    add('coordinateSystem', 'invalid', '座標系は m / 右手系 / +Y上 / 図面右+X / 図面下+Z に統一します');
  }

  const combo = `${String(raw.purpose)}/${String(raw.status)}`;
  if (!['real-facility/unconfigured', 'real-facility/measured', 'synthetic-demo/demo'].includes(combo)) {
    add('purpose', 'invalid-combination', `purpose/status の組合せ ${combo} は受け付けません`);
  }
  if (usage === 'production' && raw.purpose === 'synthetic-demo') {
    add('purpose', 'demo-in-production', '架空デモ設定は本番の施設設定として使えません（明示的なデモモードだけで使用）');
  }
  if (usage === 'explicit-demo' && raw.purpose !== 'synthetic-demo') {
    add('purpose', 'not-demo', 'デモモードには synthetic-demo の設定だけを読み込みます');
  }

  const zones = Array.isArray(raw.zones) ? raw.zones : null;
  const portals = Array.isArray(raw.portals) ? raw.portals : null;
  const landmarks = Array.isArray(raw.landmarks) ? raw.landmarks : null;
  if (!zones || !portals || !landmarks) add('', 'missing-arrays', 'zones / portals / landmarks が必要です');

  if (raw.status === 'unconfigured') {
    if ((zones?.length ?? 0) > 0 || (portals?.length ?? 0) > 0 || (landmarks?.length ?? 0) > 0 || raw.alignment !== null) {
      add('status', 'unconfigured-has-data', '未設定の施設に座標データがあります。measured として登録してください');
    }
    return finish();
  }

  if (raw.status === 'measured') {
    const m = raw.measurement;
    if (!isObj(m) || typeof m.recordedAt !== 'string' || typeof m.method !== 'string') {
      add('measurement', 'required', '実測の記録（日時・方法）が必要です');
    }
  }

  const zoneById = new Map<string, FacilityZone>();
  zones?.forEach((z, i) => {
    const p = `zones[${i}]`;
    if (!isObj(z) || typeof z.id !== 'string') return add(p, 'invalid', '部屋の形式が不正です');
    if (zoneById.has(z.id)) add(`${p}.id`, 'duplicate-id', `部屋ID ${z.id} が重複しています`);
    const poly = Array.isArray(z.polygonXZ) ? z.polygonXZ : [];
    if (poly.length < 3 || !poly.every(isPt)) add(`${p}.polygonXZ`, 'invalid-polygon', '3点以上の座標が必要です');
    else if (!isSimplePolygon(poly as PointXZ[])) add(`${p}.polygonXZ`, 'self-intersecting', '輪郭が自己交差しているか面積がありません');
    if (!isNum(z.floorY)) add(`${p}.floorY`, 'required', '床高が必要です');
    const sh = z.swimHeightAboveFloor;
    if (!isObj(sh) || !isNum(sh.min) || !isNum(sh.max) || sh.min < 0 || sh.min >= sh.max) {
      add(`${p}.swimHeightAboveFloor`, 'invalid-range', '遊泳高さは 0 <= min < max');
    }
    zoneById.set(z.id, z as unknown as FacilityZone);
  });

  const portalIds = new Set<string>();
  portals?.forEach((pt, i) => {
    const p = `portals[${i}]`;
    if (!isObj(pt) || typeof pt.id !== 'string') return add(p, 'invalid', '開口部の形式が不正です');
    if (portalIds.has(pt.id) || zoneById.has(pt.id)) add(`${p}.id`, 'duplicate-id', `ID ${pt.id} が重複しています`);
    portalIds.add(pt.id);
    const ids = pt.zoneIds;
    if (!Array.isArray(ids) || ids.length !== 2 || ids[0] === ids[1]) return add(`${p}.zoneIds`, 'invalid', '異なる2部屋を指定します');
    if (!isPt(pt.startXZ) || !isPt(pt.endXZ)) return add(p, 'invalid', '開口の始点・終点が必要です');
    if (Math.hypot(pt.startXZ.x - pt.endXZ.x, pt.startXZ.z - pt.endXZ.z) < 1e-3) add(p, 'zero-width', '開口の幅がゼロです');
    const py = pt.passageY;
    if (!isObj(py) || !isNum(py.min) || !isNum(py.max) || py.min >= py.max) add(`${p}.passageY`, 'invalid-range', '通過高さは min < max');
    for (const zid of ids as unknown[]) {
      const z = typeof zid === 'string' ? zoneById.get(zid) : undefined;
      if (!z) {
        add(`${p}.zoneIds`, 'unknown-zone', `部屋 ${String(zid)} がありません`);
        continue;
      }
      if (Array.isArray(z.polygonXZ) && z.polygonXZ.every(isPt) && !segmentOnBoundary(pt.startXZ, pt.endXZ, z.polygonXZ)) {
        add(p, 'portal-not-on-boundary', `開口が部屋 ${z.id} の壁の上にありません`);
      }
    }
  });

  const landmarkById = new Map<string, Record<string, unknown>>();
  landmarks?.forEach((l, i) => {
    const p = `landmarks[${i}]`;
    if (!isObj(l) || typeof l.id !== 'string') return add(p, 'invalid', '基準点の形式が不正です');
    if (landmarkById.has(l.id)) add(`${p}.id`, 'duplicate-id', `基準点ID ${l.id} が重複しています`);
    landmarkById.set(l.id, l);
    const expectedKind = raw.purpose === 'synthetic-demo' ? 'synthetic' : 'existing-floor-feature';
    if (l.kind !== expectedKind) add(`${p}.kind`, 'kind-mismatch', `基準点の種類は ${expectedKind} である必要があります`);
    const pos = l.position;
    if (!isObj(pos) || !isNum(pos.x) || !isNum(pos.y) || !isNum(pos.z)) return add(`${p}.position`, 'invalid', '位置が必要です');
    const z = typeof l.zoneId === 'string' ? zoneById.get(l.zoneId) : undefined;
    if (!z) return add(`${p}.zoneId`, 'unknown-zone', '所属部屋がありません');
    if (Array.isArray(z.polygonXZ) && !pointInPolygon({ x: pos.x, z: pos.z }, z.polygonXZ)) add(p, 'outside-zone', '基準点が所属部屋の外です');
    if (isNum(z.floorY) && Math.abs(pos.y - z.floorY) > 0.005) add(p, 'not-on-floor', '基準点の高さが所属部屋の床高と一致しません');
  });

  const a = raw.alignment;
  if (!isObj(a)) {
    add('alignment', 'required', '位置合わせの設定が必要です');
  } else {
    if (a.mode !== 'two-floor-landmarks-plus-gravity') add('alignment.mode', 'unsupported', '対応していない位置合わせ方式です');
    const expectedSource = raw.purpose === 'synthetic-demo' ? 'synthetic' : 'measured';
    if (a.distanceSource !== expectedSource) add('alignment.distanceSource', 'source-mismatch', `distanceSource は ${expectedSource} である必要があります`);
    const ids = a.primaryLandmarkIds;
    const lA = Array.isArray(ids) ? landmarkById.get(String(ids[0])) : undefined;
    const lB = Array.isArray(ids) ? landmarkById.get(String(ids[1])) : undefined;
    if (!Array.isArray(ids) || ids.length !== 2 || ids[0] === ids[1] || !lA || !lB) {
      add('alignment.primaryLandmarkIds', 'invalid', '存在する異なる2点を指定します');
    } else {
      const pa = lA.position as { x: number; y: number; z: number };
      const pb = lB.position as { x: number; y: number; z: number };
      if (Math.abs(pa.y - pb.y) > 0.005) add('alignment.primaryLandmarkIds', 'not-same-floor', 'A/Bは同じ床高にある必要があります');
      const d = Math.hypot(pa.x - pb.x, pa.z - pb.z);
      if (!isNum(a.baselineDistanceMeters) || a.baselineDistanceMeters <= 0) add('alignment.baselineDistanceMeters', 'invalid', '正の距離が必要です');
      else if (Math.abs(d - a.baselineDistanceMeters) > 0.01 * Math.max(1, a.baselineDistanceMeters)) {
        add('alignment.baselineDistanceMeters', 'distance-mismatch', `A/Bの座標から求めた距離 ${d.toFixed(3)}m と基準距離が一致しません`);
      }
    }
    const checks = Array.isArray(a.checkLandmarkIds) ? a.checkLandmarkIds : [];
    for (const c of checks) {
      if (!landmarkById.has(String(c))) add('alignment.checkLandmarkIds', 'unknown-landmark', `確認点 ${String(c)} がありません`);
      if (Array.isArray(ids) && ids.includes(c)) add('alignment.checkLandmarkIds', 'same-as-primary', '確認点はA/Bと別の点にします');
    }
  }

  // 部屋グラフの連結性（離れた部屋は魚が到達できない）。エラーではなく警告的に扱う。
  if (zones && portals && zoneById.size > 1) {
    const adj = new Map<string, string[]>();
    for (const z of zoneById.keys()) adj.set(z, []);
    for (const pt of portals as { zoneIds?: unknown }[]) {
      const ids = pt.zoneIds as string[] | undefined;
      if (ids && adj.has(ids[0]!) && adj.has(ids[1]!)) {
        adj.get(ids[0]!)!.push(ids[1]!);
        adj.get(ids[1]!)!.push(ids[0]!);
      }
    }
    const start = zoneById.keys().next().value as string;
    const seen = new Set([start]);
    const stack = [start];
    while (stack.length) for (const n of adj.get(stack.pop()!) ?? []) if (!seen.has(n)) (seen.add(n), stack.push(n));
    if (seen.size !== zoneById.size) add('portals', 'disconnected-zones', '開口でつながっていない部屋があります');
  }

  return finish();

  function finish(): FacilityValidationResult {
    const ok = issues.length === 0;
    return { ok, config: ok ? (raw as unknown as FacilityConfig) : null, issues };
  }
}

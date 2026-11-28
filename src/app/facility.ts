/** 探索で使う施設設定の決定。デモは明示選択時だけ。未設定時にデモへ自動で切り替えない。 */
import demo from '../../config/facility.demo.json';
import type { FacilityConfig } from '../../contracts/facility';
import { validateFacility, type FacilityValidationResult } from '../facility/validate';
import type { Repository } from '../storage/repository';

export interface ResolvedFacility {
  readonly source: 'stored' | 'explicit-demo';
  readonly config: FacilityConfig | null;
  readonly validation: FacilityValidationResult;
  /** 魚を館内座標に置けるか（部屋・開口・基準点がある）。 */
  readonly placeable: boolean;
}

export async function resolveFacility(repo: Repository, useDemo: boolean): Promise<ResolvedFacility> {
  if (useDemo) {
    const v = validateFacility(demo, 'explicit-demo');
    return { source: 'explicit-demo', config: v.config, validation: v, placeable: v.ok };
  }
  const stored = await repo.facilityConfig();
  const v = validateFacility(stored?.config ?? null, 'production');
  const placeable = v.ok && v.config!.status === 'measured';
  return { source: 'stored', config: v.config, validation: v, placeable };
}

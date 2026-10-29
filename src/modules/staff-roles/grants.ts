// Grant validation (permissions.md §3): a grant may never exceed the ceiling (tenant envelope ∩ role envelope,
// or the reseller's effective permissions for assistant toggles). 400 GRANT_ABOVE_ENVELOPE otherwise.
import { IsBoolean, IsString, MaxLength } from 'class-validator';
import { atLeast, MODULE_KEYS, type Level } from '../../config/permission-catalogue';
import { ValidationError } from '../../common/utils/errors';

export class GrantDto {
  @IsString() @MaxLength(40) module!: string;
  @IsBoolean() canView!: boolean;
  @IsBoolean() canManage!: boolean;
}

export interface CleanGrant {
  module: string;
  canView: boolean;
  canManage: boolean;
}

export function validateGrants(grants: readonly GrantDto[], ceiling: Readonly<Record<string, Level>>, forbidden: readonly string[] = []): CleanGrant[] {
  const seen = new Set<string>();
  const problems: string[] = [];
  const out: CleanGrant[] = [];
  for (const g of grants) {
    if (!MODULE_KEYS.has(g.module) || forbidden.includes(g.module)) {
      problems.push(`${g.module}: unknown or not grantable`);
      continue;
    }
    if (seen.has(g.module)) {
      problems.push(`${g.module}: listed twice`);
      continue;
    }
    seen.add(g.module);
    const canView = g.canView || g.canManage; // manage implies view
    const want: Level = g.canManage ? 'manage' : canView ? 'view' : 'none';
    if (want !== 'none' && !atLeast(ceiling[g.module] ?? 'none', want)) problems.push(`${g.module}: ${want} is above the allowed ${ceiling[g.module] ?? 'none'}`);
    if (want !== 'none') out.push({ module: g.module, canView, canManage: g.canManage });
  }
  if (problems.length) throw new ValidationError('GRANT_ABOVE_ENVELOPE', 'Some permissions cannot be granted', problems);
  return out;
}

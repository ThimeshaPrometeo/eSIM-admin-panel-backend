import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { ScopeService } from '../../common/scope/scope.service';
import type { AuthUser, Scope } from '../../common/scope/scope.types';
import { ForbiddenError, ValidationError } from '../../common/utils/errors';
import type { Tx } from '../../prisma/tenant-client';
import { TenantDb } from '../../prisma/tenant-db.service';
import { Invalid, SETTINGS, SETTINGS_BY_KEY, type SettingValue } from './settings.catalogue';
import { SettingsRepository } from './settings.repository';

@Injectable()
export class SettingsService {
  constructor(
    private readonly repo: SettingsRepository,
    private readonly tenantDb: TenantDb,
    private readonly scopes: ScopeService,
    private readonly audit: AuditService,
  ) {}

  /** Every known key, stored value or default. */
  async values(scope: Scope, tx?: Tx): Promise<Record<string, SettingValue>> {
    const stored = await this.repo.all(scope, tx);
    const out: Record<string, SettingValue> = {};
    for (const s of SETTINGS) out[s.key] = stored.has(s.key) ? (stored.get(s.key) as SettingValue) : s.default;
    return out;
  }

  async value<T extends SettingValue>(scope: Scope, key: string, tx?: Tx): Promise<T> {
    if (!SETTINGS_BY_KEY.has(key)) throw new Error(`Unknown setting ${key}`);
    return (await this.values(scope, tx))[key] as T;
  }

  get(user: AuthUser) {
    return this.values(this.scopes.forUser(user));
  }

  async update(user: AuthUser, patch: Record<string, unknown>) {
    const scope = this.scopes.forUser(user);
    const problems: string[] = [];
    const clean: Record<string, SettingValue> = {};
    for (const [key, raw] of Object.entries(patch)) {
      const def = SETTINGS_BY_KEY.get(key);
      if (!def) {
        problems.push(`${key}: unknown setting`);
        continue;
      }
      if (def.adminOnly && user.role !== 'admin') throw new ForbiddenError('ADMIN_ONLY', `${key} can only be changed by an admin`);
      const parsed = def.parse(raw);
      if (parsed instanceof Invalid) problems.push(`${key}: must be ${parsed.expected}`);
      else clean[key] = parsed;
    }
    if (problems.length || Object.keys(clean).length === 0) {
      throw new ValidationError('INVALID_SETTINGS', 'Invalid settings', problems.length ? problems : ['nothing to update']);
    }
    await this.tenantDb.runInTx(scope, async (tx) => {
      const before = await this.values(scope, tx);
      for (const [k, v] of Object.entries(clean)) await this.repo.put(scope, k, v, scope.kind === 'system' ? null : scope.userId, tx);
      await this.audit.record(scope, {
        action: 'settings.updated', entityType: 'settings',
        before: Object.fromEntries(Object.keys(clean).map((k) => [k, before[k]])), after: clean,
      }, tx);
    });
    return this.values(scope);
  }
}

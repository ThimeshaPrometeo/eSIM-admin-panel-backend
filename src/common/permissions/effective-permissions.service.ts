// Effective permission = tenant envelope ∩ role envelope ∩ grants (D23; permissions.md §3). Computed, never
// stored. In-memory cache keyed by the four permission versions, 60 s backstop (D55).
import { Injectable } from '@nestjs/common';
import { atLeast, minLevel, type EnvelopeRole, type Level } from '../../config/permission-catalogue';
import { ScopeService } from '../scope/scope.service';
import type { AuthUser, TenantAuthUser } from '../scope/scope.types';
import { EnvelopesRepository } from './envelopes.repository';
import { GrantsRepository, type GrantRow } from './grants.repository';

export type PermissionMap = Readonly<Record<string, Level>>;

interface CacheEntry {
  key: string;
  at: number;
  value: PermissionMap;
}

const TTL_MS = 60_000;

function grantLevel(row: GrantRow | undefined): Level {
  if (!row) return 'none';
  if (row.canManage) return 'manage';
  return row.canView ? 'view' : 'none';
}

@Injectable()
export class EffectivePermissionsService {
  private readonly cache = new Map<string, CacheEntry>();

  constructor(
    private readonly envelopes: EnvelopesRepository,
    private readonly grants: GrantsRepository,
    private readonly scopes: ScopeService,
  ) {}

  async forUser(user: AuthUser): Promise<PermissionMap> {
    if (user.kind !== 'tenant') return {}; // platform owners have no tenant permissions (D22)
    const versions = await this.envelopes.versions(user.tenantId);
    const key = [user.role, user.staffRoleId, user.resellerId, user.permissionsVersion, user.grantsVersion, versions.features, versions.roleEnvelopes].join(':');
    const cacheKey = `${user.tenantId}:${user.id}`;
    const hit = this.cache.get(cacheKey);
    if (hit && hit.key === key && Date.now() - hit.at < TTL_MS) return hit.value;
    const value = Object.freeze(await this.compute(user));
    this.cache.set(cacheKey, { key, at: Date.now(), value });
    return value;
  }

  async has(user: AuthUser, modules: readonly string[], level: 'view' | 'manage'): Promise<boolean> {
    const perms = await this.forUser(user);
    return modules.some((m) => atLeast(perms[m] ?? 'none', level));
  }

  /** What a role can ever get in this tenant: tenant envelope ∩ role envelope. Used to validate grants. */
  async ceiling(tenantId: number, role: EnvelopeRole): Promise<PermissionMap> {
    const [modules, tenant, roleEnv] = await Promise.all([
      this.envelopes.activeModules(), this.envelopes.tenantEnvelope(tenantId), this.envelopes.roleEnvelope(role),
    ]);
    const out: Record<string, Level> = {};
    for (const m of modules) out[m] = minLevel(tenant.get(m) ?? 'none', roleEnv.get(m) ?? 'none');
    return out;
  }

  private async compute(user: TenantAuthUser): Promise<Record<string, Level>> {
    const scope = this.scopes.system(user.tenantId, 'permission grants');
    const own = await this.ceiling(user.tenantId, user.role);
    const out: Record<string, Level> = {};
    if (user.role === 'admin' || user.role === 'reseller') return { ...own }; // implicit full grants
    if (user.role === 'staff') {
      const rows = user.staffRoleId ? await this.grants.staffRoleGrants(scope, user.staffRoleId) : [];
      const byModule = new Map(rows.map((r) => [r.module, r]));
      for (const [m, ceil] of Object.entries(own)) out[m] = minLevel(ceil, grantLevel(byModule.get(m)));
      return out;
    }
    // assistant: min(toggle, effective(reseller)); the assistant envelope already excludes `team`.
    const reseller = await this.ceiling(user.tenantId, 'reseller');
    const rows = await this.grants.userGrants(scope, user.id);
    const byModule = new Map(rows.map((r) => [r.module, r]));
    for (const [m, ceil] of Object.entries(own)) out[m] = minLevel(ceil, reseller[m] ?? 'none', grantLevel(byModule.get(m)));
    return out;
  }
}

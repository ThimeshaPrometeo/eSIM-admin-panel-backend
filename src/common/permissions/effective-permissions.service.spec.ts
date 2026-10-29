import type { Level } from '../../config/permission-catalogue';
import type { ScopeService } from '../scope/scope.service';
import type { AuthUser } from '../scope/scope.types';
import { EffectivePermissionsService } from './effective-permissions.service';
import type { EnvelopesRepository } from './envelopes.repository';
import type { GrantRow, GrantsRepository } from './grants.repository';

const MODULES = ['users', 'esims', 'team', 'customers'];

function service(o: { tenant: Record<string, Level>; roles: Record<string, Record<string, Level>>; staff?: GrantRow[]; toggles?: GrantRow[]; versions?: { features: number; roleEnvelopes: number } }) {
  const versions = o.versions ?? { features: 0, roleEnvelopes: 0 };
  const envelopes = {
    activeModules: jest.fn(async () => MODULES),
    tenantEnvelope: jest.fn(async () => new Map(Object.entries(o.tenant))),
    roleEnvelope: jest.fn(async (r: string) => new Map(Object.entries(o.roles[r] ?? {}))),
    versions: jest.fn(async () => versions),
  } as unknown as EnvelopesRepository;
  const grants = {
    staffRoleGrants: jest.fn(async () => o.staff ?? []),
    userGrants: jest.fn(async () => o.toggles ?? []),
  } as unknown as GrantsRepository;
  const scopes = { system: (tenantId: number) => ({ kind: 'system', tenantId, job: 't' }) } as unknown as ScopeService;
  return { svc: new EffectivePermissionsService(envelopes, grants, scopes), envelopes, versions };
}

const user = (role: 'admin' | 'staff' | 'reseller' | 'assistant', pv = 0): AuthUser => ({
  kind: 'tenant', id: 9, tenantId: 1, role, resellerId: role === 'reseller' || role === 'assistant' ? 3 : null, staffRoleId: role === 'staff' ? 4 : null,
  mustChangePassword: false, mfaEnrolled: true, permissionsVersion: pv, grantsVersion: 0,
});

describe('effective permission = tenant ∩ role ∩ grants (D23)', () => {
  const tenant: Record<string, Level> = { users: 'manage', esims: 'manage', team: 'manage', customers: 'view' };
  const roles = {
    admin: { users: 'manage', esims: 'manage', customers: 'manage' } as Record<string, Level>,
    staff: { users: 'manage', esims: 'view', customers: 'manage' } as Record<string, Level>,
    reseller: { esims: 'manage', team: 'manage', customers: 'manage' } as Record<string, Level>,
    assistant: { esims: 'manage', customers: 'manage' } as Record<string, Level>,
  };

  it('admin and reseller have implicit grants, limited by both envelopes', async () => {
    const { svc } = service({ tenant, roles });
    expect(await svc.forUser(user('admin'))).toEqual({ users: 'manage', esims: 'manage', team: 'none', customers: 'view' });
    expect(await svc.forUser(user('reseller'))).toEqual({ users: 'none', esims: 'manage', team: 'manage', customers: 'view' });
  });

  it('staff get only their role grants, never above the envelopes', async () => {
    const { svc } = service({ tenant, roles, staff: [{ module: 'users', canView: true, canManage: false }, { module: 'esims', canView: true, canManage: true }] });
    expect(await svc.forUser(user('staff'))).toEqual({ users: 'view', esims: 'view', team: 'none', customers: 'none' });
  });

  it('assistants never exceed their reseller or get team', async () => {
    const { svc } = service({ tenant, roles, toggles: [
      { module: 'esims', canView: true, canManage: true }, { module: 'customers', canView: true, canManage: true }, { module: 'team', canView: true, canManage: true },
    ] });
    expect(await svc.forUser(user('assistant'))).toEqual({ users: 'none', esims: 'manage', team: 'none', customers: 'view' });
  });

  it('recomputes when any version changes, and caches otherwise (D55)', async () => {
    const { svc, envelopes, versions } = service({ tenant, roles });
    await svc.forUser(user('admin'));
    await svc.forUser(user('admin'));
    expect(envelopes.tenantEnvelope).toHaveBeenCalledTimes(1);
    versions.features = 1;
    await svc.forUser(user('admin'));
    expect(envelopes.tenantEnvelope).toHaveBeenCalledTimes(2);
    await svc.forUser(user('admin', 1));
    expect(envelopes.tenantEnvelope).toHaveBeenCalledTimes(3);
  });

  it('platform owners have no tenant permissions', async () => {
    const { svc } = service({ tenant, roles });
    expect(await svc.forUser({ kind: 'platform', id: 1, role: 'platform_owner', mustChangePassword: false, mfaEnrolled: true })).toEqual({});
  });
});

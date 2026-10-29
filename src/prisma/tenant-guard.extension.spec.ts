import { assertTenantArgs, TenantGuardError } from './tenant-guard.extension';

describe('tenant guard (architecture §10 layer 4)', () => {
  const ok = (model: string, op: string, args: unknown) => expect(() => assertTenantArgs(1, model, op, args)).not.toThrow();
  const bad = (model: string, op: string, args: unknown) => expect(() => assertTenantArgs(1, model, op, args)).toThrow(TenantGuardError);

  it('requires where.tenantId equal to the client tenant on reads, updates and deletes', () => {
    ok('User', 'findMany', { where: { tenantId: 1, role: 'admin' } });
    bad('User', 'findMany', { where: { role: 'admin' } });
    bad('User', 'findMany', {});
    bad('User', 'findFirst', { where: { tenantId: 2 } });
    bad('User', 'count', undefined);
    bad('User', 'updateMany', { where: { id: 1 }, data: {} });
    bad('User', 'deleteMany', { where: { tenantId: '1' } });
  });

  it('requires data.tenantId on creates, and never another tenant in update data', () => {
    ok('Setting', 'create', { data: { tenantId: 1, key: 'k' } });
    bad('Setting', 'create', { data: { key: 'k' } });
    ok('Setting', 'createMany', { data: [{ tenantId: 1 }, { tenantId: 1 }] });
    bad('Setting', 'createMany', { data: [{ tenantId: 1 }, { tenantId: 2 }] });
    bad('Setting', 'updateMany', { where: { tenantId: 1 }, data: { tenantId: 2 } });
    ok('Setting', 'upsert', { where: { tenantId: 1, id: 3 }, create: { tenantId: 1 }, update: {} });
    bad('Setting', 'upsert', { where: { tenantId: 1, id: 3 }, create: { tenantId: 2 }, update: {} });
  });

  it('exempts the singleton tenant row and job locks', () => {
    ok('Tenant', 'findFirst', {});
    ok('JobLock', 'create', { data: { lockKey: 'x' } });
  });
});

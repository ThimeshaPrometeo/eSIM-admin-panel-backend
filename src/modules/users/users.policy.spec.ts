import type { User } from '../../generated/tenant/client';
import type { Scope } from '../../common/scope/scope.types';
import { userPolicy } from './users.policy';

const admin: Scope = { kind: 'tenant', tenantId: 1, userId: 1, role: 'admin' };
const staff: Scope = { kind: 'tenant', tenantId: 1, userId: 2, role: 'staff' };
const target = (o: Partial<User>) => ({ id: 5, role: 'admin', status: 'active', ...o }) as User;

describe('userPolicy', () => {
  it('only an admin edits an admin', () => {
    expect(userPolicy.canEdit(staff, target({}))).toMatchObject({ code: 'ADMIN_ONLY' });
    expect(userPolicy.canEdit(admin, target({}))).toBeNull();
    expect(userPolicy.canEdit(staff, target({ role: 'staff' }))).toBeNull();
  });

  it('never disables yourself or the last active admin', () => {
    expect(userPolicy.canSetStatus(admin, target({ id: 1 }), 'disabled', 2)).toMatchObject({ code: 'CANNOT_DISABLE_SELF' });
    expect(userPolicy.canSetStatus(admin, target({}), 'disabled', 1)).toMatchObject({ code: 'LAST_ADMIN', conflict: true });
    expect(userPolicy.canSetStatus(admin, target({}), 'disabled', 2)).toBeNull();
    expect(userPolicy.canSetStatus(admin, target({ status: 'disabled' }), 'active', 1)).toBeNull();
  });

  it('2FA reset: another admin only (D61)', () => {
    expect(userPolicy.canResetMfa(admin, target({ id: 1 }))).toMatchObject({ code: 'CANNOT_RESET_OWN_MFA' });
    expect(userPolicy.canResetMfa(admin, target({}))).toBeNull();
  });
});

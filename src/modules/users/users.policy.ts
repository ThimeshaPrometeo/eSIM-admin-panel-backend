// userPolicy (permissions.md §6). Pure functions; the service throws on a denial.
import type { User } from '../../generated/tenant/client';
import type { Scope } from '../../common/scope/scope.types';

export type Denial = { code: string; message: string; conflict?: boolean } | null;

export const userPolicy = {
  /** Only an admin edits an admin. */
  canEdit(scope: Scope, target: User): Denial {
    if (target.role === 'admin' && !(scope.kind === 'tenant' && scope.role === 'admin')) {
      return { code: 'ADMIN_ONLY', message: 'Only an admin can change an admin' };
    }
    return null;
  },

  /** Nobody disables themselves or the last active admin. */
  canSetStatus(scope: Scope, target: User, status: 'active' | 'disabled', activeAdmins: number): Denial {
    const edit = userPolicy.canEdit(scope, target);
    if (edit) return edit;
    if (status === 'disabled' && scope.kind !== 'system' && target.id === scope.userId) {
      return { code: 'CANNOT_DISABLE_SELF', message: 'You cannot disable your own account' };
    }
    if (status === 'disabled' && target.role === 'admin' && target.status === 'active' && activeAdmins <= 1) {
      return { code: 'LAST_ADMIN', message: 'The last admin cannot be disabled', conflict: true };
    }
    return null;
  },

  /** Another admin; never their own (D61). */
  canResetMfa(scope: Scope, target: User): Denial {
    if (scope.kind === 'system' || scope.userId === target.id) {
      return { code: 'CANNOT_RESET_OWN_MFA', message: 'Another admin must reset your two-factor authentication' };
    }
    return null;
  },
};

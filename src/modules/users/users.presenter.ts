// Whitelisted user output: never hashes, secrets or tokens.
import type { User } from '../../generated/tenant/client';

export function presentUser(u: User) {
  return {
    id: u.id, role: u.role, username: u.username, email: u.email, fullName: u.fullName, phone: u.phone, status: u.status,
    resellerId: u.resellerId, staffRoleId: u.staffRoleId, mustChangePassword: u.mustChangePassword,
    mfaEnabled: u.twoFactorEnabled, lastLoginAt: u.lastLoginAt?.toISOString() ?? null, createdAt: u.createdAt.toISOString(),
  };
}

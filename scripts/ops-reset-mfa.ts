// npm run ops:reset-mfa -- --tenant N --user U --reason "..."  (D61): the platform owner resets the 2FA of a
// tenant's only admin. Logged in the tenant's audit log and in platform_audit_logs.
import { open } from '../src/common/crypto/aes-gcm';
import { mysqlTls } from '../src/prisma/db-tls';
import { createTenantClient } from '../src/prisma/tenant-client';
import { args, kit, main, str } from './lib/kit';

void main(async () => {
  const a = args();
  const tenantId = Number(str(a, 'tenant'));
  const userId = Number(str(a, 'user'));
  const reason = str(a, 'reason');
  if (reason.trim().length < 3) throw new Error('--reason is required');
  const k = kit();
  try {
    const row = await k.platform().tenantDatabase.findUniqueOrThrow({ where: { tenantId } });
    const password = open(k.env.db.tenantDbKeys, { ciphertext: Buffer.from(row.passwordCiphertext), iv: Buffer.from(row.passwordIv), tag: Buffer.from(row.passwordTag), keyId: row.encKeyId }).toString('utf8');
    const client = createTenantClient(tenantId, { host: row.host, port: row.port, user: row.dbUser, password, database: row.dbName, poolSize: 1, tls: mysqlTls(k.env.db.tlsCaFile) });
    try {
      await client.$transaction(async (tx) => {
        const user = await tx.user.findFirst({ where: { id: userId, tenantId } });
        if (!user) throw new Error(`No user ${userId} in tenant ${tenantId}`);
        await tx.mfaRecoveryCode.deleteMany({ where: { tenantId, userId } });
        await tx.webauthnCredential.deleteMany({ where: { tenantId, userId } });
        await tx.user.updateMany({ where: { id: userId, tenantId }, data: { twoFactorEnabled: false, twoFactorSecret: null, mfaEnrolledAt: null, tokenVersion: { increment: 1 } } });
        await tx.auditLog.create({ data: { tenantId, actorType: 'system', action: 'user.mfa_reset_by_platform', entityType: 'user', entityId: String(userId), afterJson: { reason } } });
      });
    } finally {
      await client.$disconnect();
    }
    await k.platform().platformAuditLog.create({ data: { actorType: 'script', tenantId, action: 'ops.reset_mfa', entityType: 'user', entityId: String(userId), afterJson: { reason } } });
    console.log(`2FA reset for user ${userId} in tenant ${tenantId}. They must enrol again.`);
  } finally {
    await k.close();
  }
});

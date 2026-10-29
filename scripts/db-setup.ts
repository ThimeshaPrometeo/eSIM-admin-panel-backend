// npm run db:setup (architecture §14.6): local setup. Platform database + migrations + permission catalogue,
// then tenant 1 from the SEED_* settings if no tenant exists yet. Yesim connection rows come in Phase 2.
import { syncPermissions } from '../src/platform/permissions-sync';
import { provisionTenant } from '../src/platform/provisioning/provisioner';
import { ensurePlatformDatabase, migratePlatform } from '../src/platform/provisioning/platform-setup';
import { kit, main } from './lib/kit';

void main(async () => {
  const k = kit();
  try {
    const db = await ensurePlatformDatabase(await k.admin(), k.env.db.platformUrl);
    await migratePlatform(k.migrator.root, k.provisionerUrl, db);
    console.log(`Platform database ${db} migrated`);
    await syncPermissions(k.platform());
    console.log('Permission catalogue synced');
    if ((await k.platform().tenant.count()) > 0) {
      console.log('Tenants already exist: nothing provisioned. Use npm run tenant:provision for more.');
      return;
    }
    const { seed } = k.env;
    if (!seed.tenantName || !seed.adminEmail) throw new Error('Set SEED_TENANT_NAME and SEED_ADMIN_EMAIL to provision tenant 1');
    const result = await provisionTenant(await k.provisionDeps(), {
      slug: 'tenant-1', name: seed.tenantName, currency: seed.tenantCurrency, adminUsername: seed.adminUsername, adminEmail: seed.adminEmail,
    });
    console.log(`Tenant ${result.tenantId} active. Admin: ${result.adminUsername}`);
    if (result.oneTimePassword) console.log(`One-time admin password (shown once, must be changed at first login): ${result.oneTimePassword}`);
  } finally {
    await k.close();
  }
});

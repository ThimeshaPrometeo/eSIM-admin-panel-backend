// npm run migrate:tenants [-- --tenant N] [--dry-run] [--resume]  (architecture §14.5)
import os from 'node:os';
import { runTenantMigrations } from '../src/platform/migrations/migration-runner';
import { args, kit, main } from './lib/kit';

void main(async () => {
  const a = args();
  const k = kit();
  try {
    const tenant = a.get('tenant');
    const report = await runTenantMigrations(k.platform(), k.migrator, {
      ...(typeof tenant === 'string' ? { tenantId: Number(tenant) } : {}),
      dryRun: a.has('dry-run'), startedBy: os.userInfo().username, log: (l) => console.log(l),
    });
    console.log(`Run ${report.runId ?? '-'}: ${report.status}`);
    return report.status === 'succeeded' || report.status === 'dry_run' ? 0 : 1;
  } finally {
    await k.close();
  }
});

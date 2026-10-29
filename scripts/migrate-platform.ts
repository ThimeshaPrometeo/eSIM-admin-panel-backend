// npm run migrate:platform: create the platform database and its runtime user if missing, then migrate.
import { ensurePlatformDatabase, migratePlatform } from '../src/platform/provisioning/platform-setup';
import { kit, main } from './lib/kit';

void main(async () => {
  const k = kit();
  try {
    const db = await ensurePlatformDatabase(await k.admin(), k.env.db.platformUrl);
    await migratePlatform(k.migrator.root, k.provisionerUrl, db);
    console.log(`Platform database ${db} is up to date`);
  } finally {
    await k.close();
  }
});

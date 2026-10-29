// npm run permissions:sync (D23): deploy step after migrate:platform, before the new code starts.
import { syncPermissions } from '../src/platform/permissions-sync';
import { kit, main } from './lib/kit';

void main(async () => {
  const k = kit();
  try {
    const { added, retired } = await syncPermissions(k.platform());
    console.log(`Permission catalogue synced. Added: ${added.join(', ') || 'none'}. Retired: ${retired.join(', ') || 'none'}.`);
  } finally {
    await k.close();
  }
});

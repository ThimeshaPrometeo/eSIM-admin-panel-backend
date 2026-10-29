// npm run tenant:provision -- --slug acme --name "Acme Ltd" --currency EUR --admin-username acme.admin --admin-email ops@acme.example
//                          -- --resume 7 --admin-username ... --admin-email ...
//                          -- --abort 7
import { abortTenant, provisionTenant, resumeTenant } from '../src/platform/provisioning/provisioner';
import { args, kit, main, str } from './lib/kit';

void main(async () => {
  const a = args();
  const k = kit();
  try {
    const deps = await k.provisionDeps();
    const features = a.get('features');
    const featureList = typeof features === 'string' ? features.split(',').map((s) => s.trim()) : undefined;
    if (a.has('abort')) {
      await abortTenant(deps, Number(str(a, 'abort')));
      console.log('Aborted.');
      return;
    }
    const admin = { adminUsername: str(a, 'admin-username'), adminEmail: str(a, 'admin-email'), ...(featureList ? { features: featureList } : {}) };
    const result = a.has('resume')
      ? await resumeTenant(deps, Number(str(a, 'resume')), admin)
      : await provisionTenant(deps, { slug: str(a, 'slug'), name: str(a, 'name'), currency: str(a, 'currency'), ...admin });
    console.log(`Tenant ${result.tenantId} is active. Admin: ${result.adminUsername}`);
    if (result.oneTimePassword) console.log(`One-time admin password (shown once, must be changed at first login): ${result.oneTimePassword}`);
  } finally {
    await k.close();
  }
});

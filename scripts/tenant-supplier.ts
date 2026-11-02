// npm run tenant:supplier -- --tenant 1 --from-env [--reseller <id>] [--account <id>] [--network-profile <id>] [--refresh]
//                            [--rotate-webhook-secret] [--public-url <url>]
// Reads YESIM_URL and YESIM_TOKEN, discovers the rest read-only from Yesim (office network, D100), and stores the tenant's
// supplier connection: token encrypted (D44), webhook secret generated and stored as a hash (D98).
import { setupSupplierConnection } from '../src/platform/supplier/supplier-connection';
import { ChoiceRequiredError, discover } from '../src/suppliers/yesim/discovery';
import { YesimClient } from '../src/suppliers/yesim/yesim.client';
import { args, kit, main, str } from './lib/kit';

void main(async () => {
  const a = args();
  if (!a.has('from-env')) throw new Error('Only --from-env is supported: put YESIM_URL and YESIM_TOKEN in .env');
  const tenantId = Number(str(a, 'tenant'));
  const optNum = (name: string) => (a.has(name) ? Number(str(a, name)) : undefined);
  const k = kit();
  try {
    const { url, token } = k.env.yesim;
    if (!url || !token) throw new Error('Set YESIM_URL and YESIM_TOKEN in .env (Yesim section)');
    console.log('Discovering the Yesim account (read-only; needs the office network)...');
    const client = new YesimClient({ url, token, timeoutMs: k.env.yesim.timeoutMs, debug: k.env.yesim.debug });
    let discovery;
    try {
      const chosen = { resellerId: optNum('reseller'), accountId: optNum('account'), networkProfileId: optNum('network-profile') };
      discovery = await discover(client, Object.fromEntries(Object.entries(chosen).filter(([, v]) => v !== undefined)));
    } catch (err) {
      if (err instanceof ChoiceRequiredError) {
        console.error(err.message);
        return 2;
      }
      throw err;
    }
    const d = discovery;
    console.log(`  reseller         ${d.reseller.id}  ${d.reseller.name ?? ''}`);
    console.log(`  account          ${d.account.id}  ${d.account.name ?? ''}${d.accounts.length > 1 ? `  (chosen from ${d.accounts.length})` : ''}`);
    console.log(`  sponsor          ${d.sponsor ? `${d.sponsor.id}  ${d.sponsor.name ?? ''}` : '(none found)'}`);
    console.log(`  network profile  ${d.networkProfile ? `${d.networkProfile.id}  ${d.networkProfile.name ?? ''}` : '(none found)'}`);
    const publicUrl = typeof a.get('public-url') === 'string' ? String(a.get('public-url')) : `http://localhost:${k.env.port}`;
    const result = await setupSupplierConnection(k.platform(), k.env.yesim.tokenKeys, {
      tenantId, url, token, accountLabel: k.env.yesim.accountLabel, discovery: d,
      refresh: a.has('refresh'), rotateWebhookSecret: a.has('rotate-webhook-secret'), publicApiUrl: publicUrl,
    });
    console.log(`Tenant ${tenantId}: Yesim connection ${result.created ? 'created' : 'refreshed'} (token encrypted, writes off).`);
    if (result.webhookUrls) {
      console.log('\nWebhook URLs for the Yesim web interface. Shown ONCE: only a hash of the secret is stored.');
      console.log(`  usage:        ${result.webhookUrls.usage}`);
      console.log(`  eSIM status:  ${result.webhookUrls.esimStatus}`);
      if (publicUrl.includes('localhost')) console.log('  (localhost: replace the start with your tunnel\'s public URL, or rerun with --public-url)');
    } else {
      console.log('Webhook secret unchanged (add --rotate-webhook-secret for a new one and new URLs).');
    }
  } finally {
    await k.close();
  }
});

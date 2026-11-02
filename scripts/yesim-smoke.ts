// npm run yesim:smoke [-- --reseller <id>] [--account <id>] [--network-profile <id>] [--json]
// Read-only check of the Yesim test account (live-test-plan Stage 1). Needs only YESIM_URL and YESIM_TOKEN in
// .env, from the office network (D100). Uses the same discovery as tenant:supplier (D98). Never prints the token,
// activation codes, LPA strings, PIN or PUK, and can't send a write: YesimClient only allows read commands.
import { loadDotEnv } from '../src/config/env';
import { ChoiceRequiredError, discover, type Discovery } from '../src/suppliers/yesim/discovery';
import { YesimClient } from '../src/suppliers/yesim/yesim.client';
import { args } from './lib/kit';

const MB = 1024 * 1024;
const arr = <T>(v: T | T[] | null | undefined): T[] => (Array.isArray(v) ? v : v === null || v === undefined ? [] : [v]);
const num = (v: unknown): number | null => {
  const n = Number(String(v ?? '').replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};

interface Step {
  command: string;
  ok: boolean;
  ms?: number;
  summary?: unknown;
  error?: string;
}

async function timed(steps: Step[], command: string, fn: () => Promise<unknown>): Promise<void> {
  const started = Date.now();
  try {
    const summary = await fn();
    steps.push({ command, ok: true, ms: Date.now() - started, summary });
  } catch (err) {
    steps.push({ command, ok: false, error: (err as Error).message });
  }
}

async function run(): Promise<number> {
  if (process.env.NODE_ENV === 'test') throw new Error('Refusing to run with NODE_ENV=test: tests must never reach Yesim');
  loadDotEnv('script');
  const a = args();
  const real = (v: string | undefined) => (v && !/^<.*>$/.test(v.trim()) ? v.trim() : undefined);
  const url = real(process.env.YESIM_URL);
  const token = real(process.env.YESIM_TOKEN);
  const missing = [!url && 'YESIM_URL', !token && 'YESIM_TOKEN'].filter(Boolean);
  if (missing.length) throw new Error(`Missing env: ${missing.join(', ')} (Yesim section of .env)`);
  const client = new YesimClient({ url: url!, token: token!, timeoutMs: Number(process.env.YESIM_TIMEOUT_MS) || 30_000, debug: process.env.YESIM_DEBUG === 'true' });

  const steps: Step[] = [];
  let d: Discovery | undefined;
  const started = Date.now();
  try {
    const keys = { reseller: 'resellerId', account: 'accountId', 'network-profile': 'networkProfileId' } as const;
    d = await discover(client, Object.fromEntries(Object.entries(keys).filter(([flag]) => a.has(flag)).map(([flag, key]) => [key, Number(a.get(flag))])));
    steps.push({ command: 'discovery (listResellerAccount, getResellerInfo, listSponsor, listNetworkProfile)', ok: true, ms: Date.now() - started, summary: {
      reseller: d.reseller, account: d.account, accounts: d.accounts.length, sponsor: d.sponsor, networkProfile: d.networkProfile,
    } });
  } catch (err) {
    if (err instanceof ChoiceRequiredError) {
      console.error(err.message);
      return 2;
    }
    steps.push({ command: 'discovery', ok: false, error: (err as Error).message });
  }
  if (d) {
    const disc = d;
    await timed(steps, 'getResellerInfo (balance)', async () => ({ balance: num((await client.read<{ balance?: unknown }>('getResellerInfo', { id: disc.reseller.id }))?.balance) }));
    await timed(steps, 'esimStatusPerAccount', async () => {
      const counts: Record<string, number> = {};
      const answer = await client.read<{ account?: unknown }>('esimStatusPerAccount', { accountId: disc.account.id });
      for (const acc of arr(answer?.account as Array<{ sponsor?: unknown }>)) {
        for (const sp of arr(acc.sponsor as Array<{ esim?: { status?: unknown } }>)) {
          for (const s of arr(sp.esim?.status as Array<{ statusStr?: string; count?: unknown }>)) {
            counts[String(s.statusStr)] = (counts[String(s.statusStr)] ?? 0) + (Number(s.count) || 0);
          }
        }
      }
      return { esimCountsByStatus: counts };
    });
    await timed(steps, 'listPrepaidPackageTemplate', async () => {
      const templates = arr((await client.read<{ template?: unknown }>('listPrepaidPackageTemplate', {}))?.template as Array<Record<string, unknown>>);
      const live = templates.filter((t) => !t.deleted);
      const smallest = live.filter((t) => Number(t.databyte) > 0)
        .sort((x, y) => Number(x.databyte) - Number(y.databyte) || Number(x.perioddays) - Number(y.perioddays)).slice(0, 5)
        .map((t) => ({ templateId: t.prepaidpackagetemplateid, name: t.prepaidpackagetemplatename, dataMB: Math.round((Number(t.databyte) / MB) * 10) / 10, days: t.perioddays }));
      return { templates: templates.length, notDeleted: live.length, smallestFive: smallest };
    });
    await timed(steps, 'listDetailedLocationZone', async () => {
      const zones = arr(await client.read<unknown>('listDetailedLocationZone', disc.reseller.id) as Array<{ operators?: unknown }>);
      const countries = new Set<string>();
      for (const z of zones) for (const op of arr(z.operators as Array<{ countryIso2?: string }>)) if (op.countryIso2) countries.add(op.countryIso2);
      return { zones: zones.length, countries: countries.size };
    });
    await timed(steps, 'listSubscriber', async () => {
      const subs = arr((await client.read<{ subscriberList?: unknown }>('listSubscriber', { accountId: disc.account.id }))?.subscriberList as Array<{ sim?: { status?: string } }>);
      const bySimStatus: Record<string, number> = {};
      for (const s of subs) bySimStatus[s.sim?.status ?? 'UNKNOWN'] = (bySimStatus[s.sim?.status ?? 'UNKNOWN'] ?? 0) + 1;
      return { subscribers: subs.length, bySimStatus };
    });
  }

  const failed = steps.filter((s) => !s.ok).length;
  if (a.has('json')) {
    console.log(JSON.stringify({ endpoint: new URL(url!).host, steps }, null, 2));
  } else {
    console.log(`Yesim smoke test against ${new URL(url!).host}. Read-only: no write command can be sent.\n`);
    for (const s of steps) {
      console.log(s.ok ? `  OK    ${s.command.padEnd(28)} ${String(s.ms).padStart(6)} ms  ${JSON.stringify(s.summary)}` : `  FAIL  ${s.command.padEnd(28)}            ${s.error}`);
    }
    console.log(`\n${steps.length - failed}/${steps.length} steps succeeded.`);
  }
  return failed ? 1 : 0;
}

run().then((code) => { process.exitCode = code; }, (err: unknown) => {
  console.error(`yesim-smoke: ${(err as Error).message}`);
  process.exitCode = 2;
});

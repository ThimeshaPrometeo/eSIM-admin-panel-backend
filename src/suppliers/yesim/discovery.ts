// Discovers everything about the Yesim account from the token alone (D98): our reseller, its account, sponsor
// and network profile. Read-only; needs the VPN (D90).
import type { YesimClient } from './yesim.client';

export interface Named {
  id: number;
  name: string | null;
}

export interface Discovery {
  reseller: Named;
  accounts: Named[];
  account: Named;
  sponsor: Named | null;
  networkProfile: (Named & { sponsorId: number | null }) | null;
  sponsors: Named[];
  networkProfiles: Array<Named & { sponsorId: number | null }>;
}

/** Several candidates and no choice given: the caller lists them and asks for a flag. */
export class ChoiceRequiredError extends Error {
  constructor(readonly what: 'account' | 'network profile', readonly flag: string, readonly options: Named[]) {
    super(`Several ${what}s: choose one with ${flag} <id>:\n${options.map((o) => `  ${o.id}  ${o.name ?? ''}`).join('\n')}`);
  }
}

const arr = <T>(v: T | T[] | null | undefined): T[] => (Array.isArray(v) ? v : v === null || v === undefined ? [] : [v]);
const num = (v: unknown): number | null => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const named = (o: { id?: unknown; name?: unknown }): Named => ({ id: Number(o.id), name: o.name === undefined || o.name === null ? null : String(o.name) });

export async function discover(client: YesimClient, choice: { accountId?: number; networkProfileId?: number } = {}): Promise<Discovery> {
  const info = await client.read<{ id?: number; name?: string }>('getResellerInfo', {});
  if (!info?.id) throw new Error('getResellerInfo returned no reseller ID');
  const reseller = named(info);

  const accountsAnswer = await client.read<{ reseller?: unknown }>('listResellerAccount', { resellerId: reseller.id });
  const accounts = arr(accountsAnswer?.reseller as Array<{ id?: unknown; account?: unknown }> | undefined)
    .filter((r) => Number(r.id) === reseller.id)
    .flatMap((r) => arr(r.account as Array<{ id?: unknown; name?: unknown }>))
    .map(named);
  if (accounts.length === 0) throw new Error(`No account found for reseller ${reseller.id}`);
  let account: Named;
  if (choice.accountId !== undefined) {
    const found = accounts.find((a) => a.id === choice.accountId);
    if (!found) throw new ChoiceRequiredError('account', '--account', accounts);
    account = found;
  } else if (accounts.length === 1) account = accounts[0]!;
  else throw new ChoiceRequiredError('account', '--account', accounts);

  const sponsors = arr((await client.read<{ sponsor?: unknown }>('listSponsor', reseller.id))?.sponsor as Array<{ id?: unknown; name?: unknown }>).map(named);
  const networkProfiles = arr(await client.read<unknown>('listNetworkProfile', { resellerId: reseller.id }) as Array<Record<string, unknown>>)
    .map((p) => ({ ...named(p), sponsorId: num(p.sponsorId) }));
  let networkProfile: Discovery['networkProfile'] = null;
  if (choice.networkProfileId !== undefined) {
    networkProfile = networkProfiles.find((p) => p.id === choice.networkProfileId) ?? null;
    if (!networkProfile) throw new ChoiceRequiredError('network profile', '--network-profile', networkProfiles);
  } else if (networkProfiles.length === 1) networkProfile = networkProfiles[0]!;
  else if (networkProfiles.length > 1) throw new ChoiceRequiredError('network profile', '--network-profile', networkProfiles);

  const sponsorId = networkProfile?.sponsorId ?? (sponsors.length === 1 ? sponsors[0]!.id : null);
  const sponsor = sponsorId === null ? null : sponsors.find((s) => s.id === sponsorId) ?? { id: sponsorId, name: null };
  return { reseller, accounts, account, sponsor, networkProfile, sponsors, networkProfiles };
}

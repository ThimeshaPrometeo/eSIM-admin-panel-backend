// A fake Yesim endpoint for tests: answers per command, records calls. Tests never reach Yesim (D90).
import type { FetchLike } from './yesim.client';

export type FakeAnswers = Record<string, unknown | ((payload: unknown) => unknown)>;

export function fakeYesim(answers: FakeAnswers): { fetch: FetchLike; calls: Array<{ url: string; command: string; payload: unknown }> } {
  const calls: Array<{ url: string; command: string; payload: unknown }> = [];
  const fetch: FetchLike = async (url, init) => {
    const body = JSON.parse(init.body) as Record<string, unknown>;
    const command = Object.keys(body)[0]!;
    calls.push({ url, command, payload: body[command] });
    const answer = answers[command];
    if (answer === undefined) return { status: 200, text: async () => JSON.stringify({ status: { code: 1, msg: `unknown command ${command}` } }) };
    const value = typeof answer === 'function' ? (answer as (p: unknown) => unknown)(body[command]) : answer;
    if (value && typeof value === 'object' && 'status' in (value as object)) return { status: 200, text: async () => JSON.stringify(value) };
    return { status: 200, text: async () => JSON.stringify({ status: { code: 0, msg: 'OK' }, [command]: value }) };
  };
  return { fetch, calls };
}

/** Answers shaped like the Yesim API docs, for one reseller with the given accounts and network profiles. */
export function accountAnswers(o: { accounts?: Array<{ id: number; name: string }>; profiles?: Array<{ id: number; name: string; sponsorId: number }> } = {}): FakeAnswers {
  return {
    getResellerInfo: { id: 10, name: 'B2B_TEST', parentId: -1, balance: '8870,59' },
    listResellerAccount: { reseller: [{ id: 10, name: 'B2B_TEST', account: o.accounts ?? [{ id: 4, name: 'Test account' }] }, { id: 99, name: 'Other', account: [{ id: 7, name: 'Not ours' }] }] },
    listSponsor: { sponsor: [{ id: 108, prefix: 11122, name: 'SP05' }, { id: 109, prefix: 33322, name: 'SP06' }] },
    listNetworkProfile: o.profiles ?? [{ id: 587, name: 'SP05_YESEN01', sponsorId: 108, sponsorName: 'SP05 (ID=108)', resellerId: 10 }],
  };
}

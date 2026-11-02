import { ChoiceRequiredError, discover } from './discovery';
import { NETWORK_HINT, YesimStatusError, YesimTransportError } from './errors';
import { accountAnswers, fakeYesim } from './fake-yesim';
import { requestBody, YesimClient, type FetchLike } from './yesim.client';

const URL_ = 'https://ocs.example.test:7443/ocs-custo/as/v1';
const TOKEN = 'secret-token-123';

describe('YesimClient (read-only core)', () => {
  it('posts { command: payload } to YESIM_URL with ?token= and returns the answer', async () => {
    const yesim = fakeYesim({ getResellerInfo: { id: 10, name: 'B2B' } });
    const client = new YesimClient({ url: URL_, token: TOKEN, fetch: yesim.fetch });
    expect(await client.read('getResellerInfo')).toEqual({ id: 10, name: 'B2B' });
    expect(yesim.calls[0]).toEqual({ url: `${URL_}?token=${TOKEN}`, command: 'getResellerInfo', payload: {} });
  });

  it('sends exactly {"<command>": <data>} as JSON for getResellerInfo and listResellerAccount', async () => {
    const sent: Array<{ url: string; method: string; headers: Record<string, string>; body: string }> = [];
    const fetch: FetchLike = async (url, init) => {
      sent.push({ url, method: init.method, headers: init.headers, body: init.body });
      return { status: 200, text: async () => JSON.stringify({ status: { code: 0, msg: 'OK' }, [Object.keys(JSON.parse(init.body) as object)[0]!]: {} }) };
    };
    const client = new YesimClient({ url: URL_, token: TOKEN, fetch });
    await client.read('getResellerInfo');
    await client.read('getResellerInfo', { id: 10 });
    await client.read('listResellerAccount', {});
    await client.read('listResellerAccount', { resellerId: 10n });
    expect(sent.map((r) => r.body)).toEqual([
      '{"getResellerInfo":{}}',
      '{"getResellerInfo":{"id":10}}',
      '{"listResellerAccount":{}}',
      '{"listResellerAccount":{"resellerId":10}}',
    ]);
    for (const r of sent) {
      expect(r.method).toBe('POST');
      expect(r.headers).toEqual({ 'Content-Type': 'application/json' });
      expect(r.url).toBe(`${URL_}?token=${TOKEN}`);
    }
  });

  it('never sends undefined/null data or an unsafe BigInt', () => {
    expect(requestBody('getResellerInfo', undefined)).toBe('{"getResellerInfo":{}}');
    expect(requestBody('getResellerInfo', null)).toBe('{"getResellerInfo":{}}');
    expect(requestBody('listSponsor', 10)).toBe('{"listSponsor":10}');
    expect(requestBody('listResellerAccount', { resellerId: undefined })).toBe('{"listResellerAccount":{}}');
    expect(() => requestBody('getResellerInfo', { id: 2n ** 60n })).toThrow(/too large/);
  });

  it('YESIM_DEBUG prints the request and an error answer, never the token', async () => {
    const lines: string[] = [];
    const yesim = fakeYesim({ getResellerInfo: { status: { code: 2, msg: `Unrecognized content ${TOKEN}` } } });
    const client = new YesimClient({ url: URL_, token: TOKEN, fetch: yesim.fetch, debug: true, log: (l) => lines.push(l) });
    await client.read('getResellerInfo').catch(() => undefined);
    expect(lines).toEqual([
      `[yesim debug] POST ${URL_}?token=***`,
      '[yesim debug]   Content-Type: application/json',
      '[yesim debug]   body (22 bytes): {"getResellerInfo":{}}',
      '[yesim debug]   <- HTTP 200: {"status":{"code":2,"msg":"Unrecognized content ***"}}',
    ]);
    expect(lines.join('\n')).not.toContain(TOKEN);
  });

  it('debug is off by default', async () => {
    const lines: string[] = [];
    const client = new YesimClient({ url: URL_, token: TOKEN, fetch: fakeYesim({ getResellerInfo: { id: 1 } }).fetch, log: (l) => lines.push(l) });
    await client.read('getResellerInfo');
    expect(lines).toEqual([]);
  });

  it('refuses writes and unknown commands before any network call', async () => {
    const yesim = fakeYesim({});
    const client = new YesimClient({ url: URL_, token: TOKEN, fetch: yesim.fetch });
    await expect(client.read('affectPackageToSubscriber', {})).rejects.toThrow(/only read commands/);
    await expect(client.read('moveSubscriberRangeToAccount', {})).rejects.toThrow(/only read commands/);
    await expect(client.read('somethingNew', {})).rejects.toThrow(/only read commands/);
    expect(yesim.calls).toHaveLength(0);
  });

  it('maps error 9 to the network hint, and never puts the token in a message', async () => {
    const yesim = fakeYesim({ getResellerInfo: { status: { code: 9, msg: `SRC_IP_NOT_AUTHORISED for ${TOKEN}` } } });
    const err = await new YesimClient({ url: URL_, token: TOKEN, fetch: yesim.fetch }).read('getResellerInfo').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(YesimStatusError);
    expect((err as Error).message).toContain(NETWORK_HINT);
    expect((err as Error).message).not.toContain(TOKEN);
  });

  it('a connection failure is "no answer" with the network hint', async () => {
    const refused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    const client = new YesimClient({ url: URL_, token: TOKEN, fetch: async () => { throw refused; } });
    const err = await client.read('getResellerInfo').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(YesimTransportError);
    expect((err as YesimTransportError).noAnswer).toBe(true);
    expect((err as Error).message).toMatch(/ECONNREFUSED.*office network/);
  });

  it('needs the full endpoint and a token', () => {
    expect(() => new YesimClient({ url: 'https://ocs.example.test:7443', token: TOKEN })).toThrow(/full endpoint/);
    expect(() => new YesimClient({ url: URL_, token: '' })).toThrow(/YESIM_TOKEN/);
  });

  it('refuses the real network under NODE_ENV=test', async () => {
    await expect(new YesimClient({ url: URL_, token: TOKEN }).read('getResellerInfo')).rejects.toThrow(/never reach Yesim/);
  });
});

describe('discover (D98)', () => {
  const client = (answers: Parameters<typeof fakeYesim>[0]) => new YesimClient({ url: URL_, token: TOKEN, fetch: fakeYesim(answers).fetch });

  it('finds our reseller, its only account, the network profile and its sponsor', async () => {
    const d = await discover(client(accountAnswers()));
    expect(d.reseller).toEqual({ id: 10, name: 'B2B_TEST' });
    expect(d.account).toEqual({ id: 4, name: 'Test account' });
    expect(d.networkProfile).toEqual({ id: 587, name: 'SP05_YESEN01', sponsorId: 108 });
    expect(d.sponsor).toEqual({ id: 108, name: 'SP05' });
  });

  it('starts with listResellerAccount {} and takes the accounts from it', async () => {
    const yesim = fakeYesim(accountAnswers());
    await discover(new YesimClient({ url: URL_, token: TOKEN, fetch: yesim.fetch }));
    expect(yesim.calls.slice(0, 2).map((c) => [c.command, c.payload])).toEqual([['listResellerAccount', {}], ['getResellerInfo', {}]]);
    expect(yesim.calls.filter((c) => c.command === 'listResellerAccount')).toHaveLength(1);
  });

  it('if getResellerInfo {} is rejected with code 2, asks again with {"id": <resellerId>}', async () => {
    const base = accountAnswers();
    const answers = {
      ...base,
      listResellerAccount: { reseller: [{ id: 10, name: 'B2B_TEST', account: [{ id: 4, name: 'Test account' }] }] },
      getResellerInfo: (p: unknown) => ((p as { id?: number }).id === 10
        ? { id: 10, name: 'B2B_TEST' }
        : { status: { code: 2, msg: 'Unrecognized content' } }),
    };
    const yesim = fakeYesim(answers);
    const d = await discover(new YesimClient({ url: URL_, token: TOKEN, fetch: yesim.fetch }));
    expect(d.reseller).toEqual({ id: 10, name: 'B2B_TEST' });
    expect(yesim.calls.filter((c) => c.command === 'getResellerInfo').map((c) => c.payload)).toEqual([{}, { id: 10 }]);
  });

  it('with several resellers and getResellerInfo {} rejected, it needs --reseller', async () => {
    const answers = {
      ...accountAnswers(),
      getResellerInfo: (p: unknown) => ((p as { id?: number }).id
        ? { id: (p as { id: number }).id, name: 'chosen' }
        : { status: { code: 2, msg: 'Unrecognized content' } }),
    };
    await expect(discover(client(answers))).rejects.toThrow(/--reseller[\s\S]*10  B2B_TEST[\s\S]*99  Other/);
    const d = await discover(client(answers), { resellerId: 10 });
    expect(d.reseller.id).toBe(10);
    expect(d.account).toEqual({ id: 4, name: 'Test account' });
  });

  it('other Yesim errors are not retried', async () => {
    const answers = { ...accountAnswers(), getResellerInfo: { status: { code: 9, msg: 'SRC_IP_NOT_AUTHORISED' } } };
    await expect(discover(client(answers))).rejects.toThrow(/code 9/);
  });

  it('with several accounts it lists them and needs --account', async () => {
    const answers = accountAnswers({ accounts: [{ id: 4, name: 'A' }, { id: 5, name: 'B' }] });
    const err = await discover(client(answers)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ChoiceRequiredError);
    expect((err as Error).message).toMatch(/--account[\s\S]*4  A[\s\S]*5  B/);
    expect((await discover(client(answers), { accountId: 5 })).account).toEqual({ id: 5, name: 'B' });
    await expect(discover(client(answers), { accountId: 7 })).rejects.toBeInstanceOf(ChoiceRequiredError); // another reseller's
  });

  it('with several network profiles it needs --network-profile', async () => {
    const answers = accountAnswers({ profiles: [{ id: 587, name: 'P1', sponsorId: 108 }, { id: 588, name: 'P2', sponsorId: 109 }] });
    await expect(discover(client(answers))).rejects.toThrow(/--network-profile/);
    const d = await discover(client(answers), { networkProfileId: 588 });
    expect(d.sponsor).toEqual({ id: 109, name: 'SP06' });
  });
});

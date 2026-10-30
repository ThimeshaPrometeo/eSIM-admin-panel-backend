import { ChoiceRequiredError, discover } from './discovery';
import { VPN_HINT, YesimStatusError, YesimTransportError } from './errors';
import { accountAnswers, fakeYesim } from './fake-yesim';
import { YesimClient } from './yesim.client';

const URL_ = 'https://ocs.example.test:7443/ocs-custo/as/v1';
const TOKEN = 'secret-token-123';

describe('YesimClient (read-only core)', () => {
  it('posts { command: payload } to YESIM_URL with ?token= and returns the answer', async () => {
    const yesim = fakeYesim({ getResellerInfo: { id: 10, name: 'B2B' } });
    const client = new YesimClient({ url: URL_, token: TOKEN, fetch: yesim.fetch });
    expect(await client.read('getResellerInfo')).toEqual({ id: 10, name: 'B2B' });
    expect(yesim.calls[0]).toEqual({ url: `${URL_}?token=${TOKEN}`, command: 'getResellerInfo', payload: {} });
  });

  it('refuses writes and unknown commands before any network call', async () => {
    const yesim = fakeYesim({});
    const client = new YesimClient({ url: URL_, token: TOKEN, fetch: yesim.fetch });
    await expect(client.read('affectPackageToSubscriber', {})).rejects.toThrow(/only read commands/);
    await expect(client.read('moveSubscriberRangeToAccount', {})).rejects.toThrow(/only read commands/);
    await expect(client.read('somethingNew', {})).rejects.toThrow(/only read commands/);
    expect(yesim.calls).toHaveLength(0);
  });

  it('maps error 9 to the VPN hint, and never puts the token in a message', async () => {
    const yesim = fakeYesim({ getResellerInfo: { status: { code: 9, msg: `SRC_IP_NOT_AUTHORISED for ${TOKEN}` } } });
    const err = await new YesimClient({ url: URL_, token: TOKEN, fetch: yesim.fetch }).read('getResellerInfo').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(YesimStatusError);
    expect((err as Error).message).toContain(VPN_HINT);
    expect((err as Error).message).not.toContain(TOKEN);
  });

  it('a connection failure is "no answer" with the VPN hint', async () => {
    const refused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    const client = new YesimClient({ url: URL_, token: TOKEN, fetch: async () => { throw refused; } });
    const err = await client.read('getResellerInfo').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(YesimTransportError);
    expect((err as YesimTransportError).noAnswer).toBe(true);
    expect((err as Error).message).toMatch(/ECONNREFUSED.*check the VPN connection/);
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

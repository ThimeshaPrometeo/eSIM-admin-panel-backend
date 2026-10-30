// tenant:supplier's storage (D44, D98) against the test platform database, with a fake Yesim (never the real one).
import { open } from '../../src/common/crypto/aes-gcm';
import { sha256Hex } from '../../src/common/crypto/tokens';
import { parseEnv } from '../../src/config/env';
import { setupSupplierConnection } from '../../src/platform/supplier/supplier-connection';
import { createPlatformClient } from '../../src/prisma/platform-prisma.service';
import { discover } from '../../src/suppliers/yesim/discovery';
import { accountAnswers, fakeYesim } from '../../src/suppliers/yesim/fake-yesim';
import { YesimClient } from '../../src/suppliers/yesim/yesim.client';
import { E2E_ENV } from '../support/e2e-env';

const URL_ = 'https://ocs.example.test:7443/ocs-custo/as/v1';
const keys = { keys: new Map([['k1', Buffer.alloc(32, 9)]]), currentKeyId: 'k1' };

describe('tenant:supplier storage', () => {
  const env = parseEnv(E2E_ENV, 'api');
  const db = createPlatformClient(env.db.platformUrl, 2, undefined);
  const discovery = (accounts?: Array<{ id: number; name: string }>) =>
    discover(new YesimClient({ url: URL_, token: 't', fetch: fakeYesim(accountAnswers(accounts ? { accounts } : {})).fetch }));
  const input = async (over: Partial<Parameters<typeof setupSupplierConnection>[2]> = {}) => ({
    tenantId: 1, url: URL_, token: 'token-one', accountLabel: 'live-test', discovery: await discovery(), refresh: false,
    rotateWebhookSecret: false, publicApiUrl: 'http://localhost:4000', ...over,
  });

  beforeAll(async () => db.tenantSupplierConnection.deleteMany({}));
  afterAll(async () => {
    await db.tenantSupplierConnection.deleteMany({});
    await db.$disconnect();
  });

  it('stores the discovered IDs, the token encrypted and only a hash of the generated webhook secret', async () => {
    const res = await setupSupplierConnection(db, keys, await input());
    expect(res.created).toBe(true);
    const secret = /\/webhooks\/yesim\/1\/([^/]+)\/usage$/.exec(res.webhookUrls!.usage)![1]!;
    expect(res.webhookUrls!.esimStatus).toBe(`http://localhost:4000/webhooks/yesim/1/${secret}/esim-status`);
    const row = await db.tenantSupplierConnection.findFirstOrThrow({ where: { tenantId: 1 } });
    expect(row).toMatchObject({
      url: URL_, yesimResellerId: 10, yesimResellerName: 'B2B_TEST', yesimAccountId: 4, yesimSponsorId: 108, yesimSponsorName: 'SP05',
      yesimNetworkProfileId: 587, yesimNetworkProfileName: 'SP05_YESEN01', allowWrites: false, webhookSecretHash: sha256Hex(secret),
    });
    expect(Buffer.from(row.tokenCiphertext).toString()).not.toContain('token-one');
    const token = open(keys, { ciphertext: Buffer.from(row.tokenCiphertext), iv: Buffer.from(row.tokenIv), tag: Buffer.from(row.tokenTag), keyId: row.tokenEncKeyId });
    expect(token.toString()).toBe('token-one');
  });

  it('a second run needs --refresh; refresh updates the token and keeps the secret unless rotated', async () => {
    await expect(setupSupplierConnection(db, keys, await input())).rejects.toThrow(/--refresh/);
    const before = await db.tenantSupplierConnection.findFirstOrThrow({ where: { tenantId: 1 } });
    const refreshed = await setupSupplierConnection(db, keys, await input({ refresh: true, token: 'token-two' }));
    expect(refreshed).toEqual({ created: false, webhookUrls: null });
    const after = await db.tenantSupplierConnection.findFirstOrThrow({ where: { tenantId: 1 } });
    expect(after.webhookSecretHash).toBe(before.webhookSecretHash);
    expect(open(keys, { ciphertext: Buffer.from(after.tokenCiphertext), iv: Buffer.from(after.tokenIv), tag: Buffer.from(after.tokenTag), keyId: after.tokenEncKeyId }).toString()).toBe('token-two');
    const rotated = await setupSupplierConnection(db, keys, await input({ refresh: true, rotateWebhookSecret: true }));
    expect(rotated.webhookUrls).not.toBeNull();
    expect((await db.tenantSupplierConnection.findFirstOrThrow({ where: { tenantId: 1 } })).webhookSecretHash).not.toBe(before.webhookSecretHash);
  });

  it('a Yesim account serves one tenant only, and the encryption key is required', async () => {
    await expect(setupSupplierConnection(db, keys, await input({ tenantId: 2 }))).rejects.toThrow(/already belongs to another tenant/);
    await expect(setupSupplierConnection(db, { keys: new Map(), currentKeyId: 'k1' }, await input({ tenantId: 2 }))).rejects.toThrow(/SUPPLIER_TOKEN_ENC_KEYS/);
  });
});

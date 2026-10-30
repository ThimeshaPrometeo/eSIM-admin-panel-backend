// Writes a tenant's Yesim connection to the platform DB (D44, D98): URL, token encrypted (AES-256-GCM), the
// discovered IDs, and a generated webhook secret stored only as SHA-256. Scripts only (tenant:supplier).
import type { KeyRing } from '../../config/env';
import { seal } from '../../common/crypto/aes-gcm';
import { randomToken, sha256Hex } from '../../common/crypto/tokens';
import { Prisma, type PrismaClient } from '../../generated/platform/client';
import type { Discovery } from '../../suppliers/yesim/discovery';

export interface SupplierSetupInput {
  tenantId: number;
  url: string;
  token: string;
  accountLabel: string;
  discovery: Discovery;
  refresh: boolean;
  rotateWebhookSecret: boolean;
  publicApiUrl: string;
}

export interface SupplierSetupResult {
  created: boolean;
  /** Only when a new secret was generated: the URLs to give Yesim, shown once (only the hash is stored). */
  webhookUrls: { usage: string; esimStatus: string } | null;
}

export function webhookUrls(publicApiUrl: string, tenantId: number, secret: string) {
  const base = `${publicApiUrl.replace(/\/+$/, '')}/webhooks/yesim/${tenantId}/${secret}`;
  return { usage: `${base}/usage`, esimStatus: `${base}/esim-status` };
}

export async function setupSupplierConnection(db: PrismaClient, keys: KeyRing, input: SupplierSetupInput): Promise<SupplierSetupResult> {
  if (keys.keys.size === 0) {
    throw new Error('SUPPLIER_TOKEN_ENC_KEYS is not set: generate one with node -e "console.log(\'k1:\' + require(\'crypto\').randomBytes(32).toString(\'base64\'))"');
  }
  const tenant = await db.tenant.findUnique({ where: { id: input.tenantId } });
  if (!tenant || tenant.status === 'archived') throw new Error(`Tenant ${input.tenantId} not found`);
  const existing = await db.tenantSupplierConnection.findUnique({ where: { tenantId_supplier: { tenantId: input.tenantId, supplier: 'yesim' } } });
  if (existing && !input.refresh) {
    throw new Error(`Tenant ${input.tenantId} already has a Yesim connection: run again with --refresh to re-run discovery (add --rotate-webhook-secret for a new webhook secret)`);
  }
  const secret = !existing || input.rotateWebhookSecret ? randomToken(32) : null;
  const sealed = seal(keys, input.token);
  const d = input.discovery;
  const data = {
    accountLabel: input.accountLabel.slice(0, 20),
    url: input.url,
    yesimAccountId: d.account.id, yesimAccountName: d.account.name,
    yesimResellerId: d.reseller.id, yesimResellerName: d.reseller.name,
    yesimSponsorId: d.sponsor?.id ?? null, yesimSponsorName: d.sponsor?.name ?? null,
    yesimNetworkProfileId: d.networkProfile?.id ?? null, yesimNetworkProfileName: d.networkProfile?.name ?? null,
    discoveredAt: new Date(),
    tokenCiphertext: new Uint8Array(sealed.ciphertext), tokenIv: new Uint8Array(sealed.iv), tokenTag: new Uint8Array(sealed.tag),
    tokenEncKeyId: sealed.keyId, tokenUpdatedAt: new Date(),
    ...(secret ? { webhookSecretHash: sha256Hex(secret) } : {}),
  };
  try {
    if (existing) {
      await db.tenantSupplierConnection.update({ where: { id: existing.id }, data }); // allowWrites stays as it is (D92)
    } else {
      await db.tenantSupplierConnection.create({ data: { ...data, tenantId: input.tenantId, supplier: 'yesim', allowWrites: false } });
    }
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw new Error(`Yesim account ${d.account.id} already belongs to another tenant (a Yesim account serves one tenant, A50)`);
    }
    throw err;
  }
  await db.platformAuditLog.create({
    data: {
      actorType: 'script', tenantId: input.tenantId, action: existing ? 'supplier.refreshed' : 'supplier.connected',
      entityType: 'tenant_supplier_connection', entityId: String(input.tenantId),
      afterJson: {
        url: input.url, accountId: d.account.id, resellerId: d.reseller.id, sponsorId: d.sponsor?.id ?? null,
        networkProfileId: d.networkProfile?.id ?? null, tokenUpdated: true, webhookSecretRotated: Boolean(secret && existing),
      },
    },
  });
  return { created: !existing, webhookUrls: secret ? webhookUrls(input.publicApiUrl, input.tenantId, secret) : null };
}

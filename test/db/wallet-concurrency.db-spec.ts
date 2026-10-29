// D43: many parallel holds, charges, releases and credits on ONE wallet, using only single conditional updates
// inside interactive transactions (D42, architecture §7). Afterwards every billing invariant must hold
// (billing.md §2), no CHECK may ever have fired, and no deadlock or lock timeout may have happened.
import fs from 'node:fs';
import path from 'node:path';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { Prisma, PrismaClient } from '../generated/tenant-full/client';
import { execScript, parseMysqlUrl, provisionerUrl, recreateDatabase, dropDatabase, ROOT, TEST_TLS } from '../support/mysql';

jest.setTimeout(300_000);

const DB_NAME = 'esimverify_wallet';
const TENANT = 1;
const OPS = 1200;
const CONCURRENCY = 24;
const D = (v: number | string) => new Prisma.Decimal(v);
const ZERO = D(0);

type Tx = Prisma.TransactionClient;
type Outcome = 'ok' | 'insufficient' | 'lost_race' | 'nothing_to_do';

class LostRace extends Error {}

// Deterministic pseudo-random sequence, so a failure can be replayed.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe('parallel holds and charges on one wallet (D43)', () => {
  let db: PrismaClient;
  let walletId: number;
  let orderIds: number[];
  let nextOrder = 0;
  const random = rng(20261029);
  const money = (min: number, max: number) => D(min + Math.floor(random() * (max - min) * 100) / 100).toDecimalPlaces(2);

  // Expected effect of every committed operation, computed independently of the database.
  let expectedBalance = ZERO;
  const outcomes: Record<string, Record<Outcome, number>> = {};
  const unexpected: string[] = [];

  async function ledger(tx: Tx, type: 'topup' | 'usage_charge' | 'adjustment', amount: Prisma.Decimal) {
    // The wallet row is already locked by this transaction's conditional update, so this read is current.
    const wallet = await tx.wallet.findFirstOrThrow({ where: { id: walletId, tenantId: TENANT } });
    await tx.walletLedger.create({
      data: { tenantId: TENANT, walletId, type, amount, balanceAfter: wallet.balance, currency: 'EUR' },
    });
  }

  const ops = {
    // Wallet top-up approval / admin credit: an unconditional increment can't go negative.
    async credit(tx: Tx): Promise<[Outcome, Prisma.Decimal]> {
      const x = money(5, 60);
      await tx.wallet.update({
        where: { id: walletId, tenantId: TENANT },
        data: { balance: { increment: x }, availableAmount: { increment: x } },
      });
      await ledger(tx, 'topup', x);
      return ['ok', x];
    },

    // Assign a plan: reserve the hold, or queue it as waiting (billing §6).
    async reserve(tx: Tx): Promise<[Outcome, Prisma.Decimal]> {
      const x = money(10, 90);
      const orderId = orderIds[nextOrder++ % orderIds.length]!;
      const { count } = await tx.wallet.updateMany({
        where: { id: walletId, tenantId: TENANT, availableAmount: { gte: x } },
        data: { availableAmount: { decrement: x }, reservedAmount: { increment: x } },
      });
      const sequence = (await tx.walletHold.count({ where: { tenantId: TENANT, orderId } })) + 1;
      await tx.walletHold.create({
        data: {
          tenantId: TENANT, walletId, orderId, sequence, currency: 'EUR', amount: x, basisPricePerMb: D('0.01'),
          sizedBy: 'zone_max', queuedAt: new Date(), status: count === 1 ? 'active' : 'waiting',
          ...(count === 1 ? { activatedAt: new Date() } : {}),
        },
      });
      return [count === 1 ? 'ok' : 'insufficient', ZERO];
    },

    // Daily posting within a hold (billing §9.1): order wallet -> hold.
    async post(tx: Tx): Promise<[Outcome, Prisma.Decimal]> {
      const hold = await pick(tx, 'active');
      if (!hold) return ['nothing_to_do', ZERO];
      const room = hold.amount.minus(hold.postedAmount);
      if (room.lte(0)) return ['nothing_to_do', ZERO];
      const x = Prisma.Decimal.min(room, money(1, 40));
      const w = await tx.wallet.updateMany({
        where: { id: walletId, tenantId: TENANT, reservedAmount: { gte: x } },
        data: { balance: { decrement: x }, reservedAmount: { decrement: x } },
      });
      if (w.count !== 1) await staleOrBroken(tx, hold);
      const h = await tx.walletHold.updateMany({
        where: { id: hold.id, tenantId: TENANT, status: 'active', postedAmount: hold.postedAmount, consumedAmount: hold.consumedAmount },
        data: { postedAmount: { increment: x }, consumedAmount: { increment: x } },
      });
      if (h.count !== 1) throw new LostRace();
      await ledger(tx, 'usage_charge', x.negated());
      return ['ok', x.negated()];
    },

    // Plan end: release the rest of the hold (billing §11).
    async release(tx: Tx): Promise<[Outcome, Prisma.Decimal]> {
      const hold = await pick(tx, 'active');
      if (!hold) return ['nothing_to_do', ZERO];
      const r = hold.amount.minus(hold.postedAmount);
      const w = await tx.wallet.updateMany({
        where: { id: walletId, tenantId: TENANT, reservedAmount: { gte: r } },
        data: { reservedAmount: { decrement: r }, availableAmount: { increment: r } },
      });
      if (w.count !== 1) await staleOrBroken(tx, hold);
      const h = await tx.walletHold.updateMany({
        where: { id: hold.id, tenantId: TENANT, status: 'active', postedAmount: hold.postedAmount },
        data: { status: 'settled', releasedAmount: r, endedAt: new Date(), endReason: 'expired' },
      });
      if (h.count !== 1) throw new LostRace();
      return ['ok', ZERO];
    },

    // Funding queue: a waiting hold becomes active when the wallet can cover it (billing §7).
    async fund(tx: Tx): Promise<[Outcome, Prisma.Decimal]> {
      const hold = await pick(tx, 'waiting');
      if (!hold) return ['nothing_to_do', ZERO];
      const w = await tx.wallet.updateMany({
        where: { id: walletId, tenantId: TENANT, availableAmount: { gte: hold.amount } },
        data: { availableAmount: { decrement: hold.amount }, reservedAmount: { increment: hold.amount } },
      });
      if (w.count !== 1) return ['insufficient', ZERO];
      const h = await tx.walletHold.updateMany({
        where: { id: hold.id, tenantId: TENANT, status: 'waiting' },
        data: { status: 'active', activatedAt: new Date() },
      });
      if (h.count !== 1) throw new LostRace();
      return ['ok', ZERO];
    },

    // Overshoot or a negative admin adjustment: only from available (billing §9.2, §14).
    async debit(tx: Tx): Promise<[Outcome, Prisma.Decimal]> {
      const y = money(1, 30);
      const { count } = await tx.wallet.updateMany({
        where: { id: walletId, tenantId: TENANT, availableAmount: { gte: y } },
        data: { balance: { decrement: y }, availableAmount: { decrement: y } },
      });
      if (count !== 1) return ['insufficient', ZERO];
      await ledger(tx, 'adjustment', y.negated());
      return ['ok', y.negated()];
    },
  };

  // A wallet update that finds too little reserved money means the hold read earlier has since been posted or
  // settled by another transaction (a lost race). If the hold is unchanged, the invariant itself is broken.
  async function staleOrBroken(tx: Tx, seen: { id: number; status: string; postedAmount: Prisma.Decimal }): Promise<never> {
    const now = await tx.walletHold.findFirstOrThrow({ where: { id: seen.id, tenantId: TENANT } });
    if (now.status !== seen.status || !now.postedAmount.equals(seen.postedAmount)) throw new LostRace();
    throw new Error('reserved_amount lower than an unchanged active hold allows');
  }

  // Candidates are read without a lock; the conditional update decides who wins.
  async function pick(tx: Tx, status: 'active' | 'waiting') {
    const candidates = await tx.walletHold.findMany({
      where: { tenantId: TENANT, walletId, status }, orderBy: [{ queuedAt: 'asc' }, { id: 'asc' }], take: 8,
    });
    if (candidates.length === 0) return undefined;
    return candidates[Math.floor(random() * candidates.length)];
  }

  async function run(name: keyof typeof ops) {
    outcomes[name] ??= { ok: 0, insufficient: 0, lost_race: 0, nothing_to_do: 0 };
    try {
      const [outcome, balanceDelta] = await db.$transaction((tx) => ops[name](tx), {
        isolationLevel: 'ReadCommitted', timeout: 30_000, maxWait: 30_000,
      });
      outcomes[name]![outcome] += 1;
      expectedBalance = expectedBalance.plus(balanceDelta);
    } catch (err) {
      if (err instanceof LostRace) {
        outcomes[name]!.lost_race += 1;
        return;
      }
      unexpected.push(`${name}: ${(err as Error).message.split('\n').slice(-3).join(' ')}`);
    }
  }

  beforeAll(async () => {
    await recreateDatabase(DB_NAME);
    await execScript(DB_NAME, fs.readFileSync(path.join(ROOT, 'test/generated/full.sql'), 'utf8'));
    for (const f of ['phase1_core', 'phase3_money_selling']) {
      await execScript(DB_NAME, fs.readFileSync(path.join(ROOT, `prisma/tenant/raw-sql/${f}.sql`), 'utf8'));
    }
    db = new PrismaClient({
      adapter: new PrismaMariaDb({ ...parseMysqlUrl(provisionerUrl()), database: DB_NAME, connectionLimit: CONCURRENCY, ssl: TEST_TLS }),
    });
    await db.tenant.create({ data: { id: TENANT, name: 'Wallet test' } });
    const plan = await db.plan.create({
      data: { tenantId: TENANT, yesimTemplateId: 1, yesimName: 'p', periodDays: 1, displayName: 'p', currency: 'EUR' },
    });
    walletId = (await db.wallet.create({ data: { tenantId: TENANT, ownerType: 'tenant', ownerKey: 0, currency: 'EUR' } })).id;
    await db.order.createMany({
      data: Array.from({ length: 400 }, (_, i) => ({
        tenantId: TENANT, createdByUserId: 1, planId: plan.id, walletId, yesimTemplateId: 1, yesimAccountId: 1,
        selectionMode: 'account' as const, currency: 'EUR', idempotencyKey: `k${i}`, requestHash: 'h'.repeat(64),
        type: 'add_plan' as const, status: 'pending' as const, channel: 'direct' as const,
      })),
    });
    orderIds = (await db.order.findMany({ select: { id: true }, orderBy: { id: 'asc' } })).map((o) => o.id);
  });

  afterAll(async () => {
    await db.$disconnect();
    await dropDatabase(DB_NAME);
  });

  it('keeps every invariant under contention', async () => {
    const mix: Array<keyof typeof ops> = [
      'credit', 'credit', 'reserve', 'reserve', 'reserve', 'post', 'post', 'post', 'post', 'release', 'fund', 'fund', 'debit',
    ];
    const queue = Array.from({ length: OPS }, () => mix[Math.floor(random() * mix.length)]!);
    await run('credit');
    await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
      for (let op = queue.shift(); op; op = queue.shift()) await run(op);
    }));

    const wallet = await db.wallet.findUniqueOrThrow({ where: { id: walletId } });
    const ledgerSum = (await db.walletLedger.aggregate({ where: { walletId }, _sum: { amount: true } }))._sum.amount ?? ZERO;
    const active = await db.walletHold.findMany({ where: { walletId, status: 'active' } });
    const reservedFromHolds = active.reduce((s, h) => s.plus(h.amount.minus(h.postedAmount)), ZERO);
    const badHolds = await db.walletHold.count({
      where: { walletId, OR: [{ postedAmount: { gt: db.walletHold.fields.amount } }, { postedAmount: { gt: db.walletHold.fields.consumedAmount } }] },
    });

    fs.writeFileSync(path.join(ROOT, 'test/generated/wallet-concurrency.json'), JSON.stringify({
      ops: OPS + 1, concurrency: CONCURRENCY, outcomes, unexpected,
      wallet: { balance: wallet.balance, reserved: wallet.reservedAmount, available: wallet.availableAmount },
      activeHolds: active.length, ledgerRows: await db.walletLedger.count({ where: { walletId } }),
    }, null, 2));

    expect(unexpected).toEqual([]); // no CHECK violation, deadlock, lock timeout or transaction timeout
    expect(wallet.balance.equals(ledgerSum)).toBe(true); // balance = Σ ledger
    expect(wallet.balance.equals(expectedBalance)).toBe(true); // exactly the committed operations
    expect(wallet.reservedAmount.equals(reservedFromHolds)).toBe(true); // reserved = Σ (amount − posted) of active holds
    expect(wallet.availableAmount.equals(wallet.balance.minus(wallet.reservedAmount))).toBe(true);
    for (const v of [wallet.balance, wallet.reservedAmount, wallet.availableAmount, wallet.outstandingAmount]) {
      expect(v.gte(0)).toBe(true);
    }
    expect(badHolds).toBe(0);
    // The run must have done real work under real contention: every operation committed many times, and
    // conditional updates both refused money (insufficient) and decided races (lost_race).
    for (const [name, o] of Object.entries(outcomes)) expect([name, o.ok >= 20]).toEqual([name, true]);
    const all = Object.values(outcomes);
    expect(all.reduce((s, o) => s + o.insufficient, 0)).toBeGreaterThan(0);
    expect(all.reduce((s, o) => s + o.lost_race, 0)).toBeGreaterThan(0);
  });
});

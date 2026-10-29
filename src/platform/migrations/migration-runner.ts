// npm run migrate:tenants (architecture §14.5): platform lock, pre-flight on every tenant (changes nothing),
// then one tenant at a time; stop at the first failure; every tenant's outcome recorded and printed.
import type { PrismaClient } from '../../generated/platform/client';
import { withPlatformLock } from '../platform-lock';
import type { TenantMigrator } from './tenant-migrator';

export const MIGRATE_LOCK = 'migrate:tenants';

export interface RunnerOptions {
  tenantId?: number;
  dryRun?: boolean;
  startedBy?: string;
  log?: (line: string) => void;
}

export interface RunnerReport {
  runId: number | null;
  status: 'succeeded' | 'failed' | 'aborted' | 'dry_run';
  lines: Array<{ tenantId: number; from: string | null; to: string | null; outcome: string; durationMs?: number; error?: string }>;
}

export async function runTenantMigrations(db: PrismaClient, migrator: TenantMigrator, opts: RunnerOptions = {}): Promise<RunnerReport> {
  const log = opts.log ?? (() => undefined);
  return withPlatformLock(db, MIGRATE_LOCK, 600, async () => {
    const target = migrator.target();
    const tenants = await db.tenantDatabase.findMany({
      where: { ...(opts.tenantId ? { tenantId: opts.tenantId } : {}), tenant: { status: { not: 'archived' } } },
      orderBy: { tenantId: 'asc' },
    });
    const preflight = await Promise.all(tenants.map(async (t) => ({ t, s: await migrator.status(t.dbName) })));
    const broken = preflight.filter((p) => !p.s.ok);
    if (opts.dryRun) {
      const lines = preflight.map(({ t, s }) => ({
        tenantId: t.tenantId, from: s.applied.at(-1) ?? null, to: target,
        outcome: s.ok ? `pending: ${migrator.migrationNames().filter((n) => !s.applied.includes(n)).join(', ') || 'none'}` : `blocked: ${s.problem}`,
      }));
      lines.forEach((l) => log(`tenant ${l.tenantId}: ${l.outcome}`));
      return { runId: null, status: 'dry_run', lines };
    }
    const run = await db.tenantMigrationRun.create({ data: { targetVersion: target, startedBy: opts.startedBy ?? null } });
    if (broken.length) {
      for (const { t, s } of preflight) {
        await db.tenantMigrationResult.create({ data: { runId: run.id, tenantId: t.tenantId, fromVersion: s.applied.at(-1) ?? null, outcome: 'not_attempted', error: s.problem ?? null } });
      }
      await db.tenantMigrationRun.update({ where: { id: run.id }, data: { status: 'aborted', finishedAt: new Date(), summary: { aborted: broken.map((b) => b.t.tenantId) } } });
      const lines = preflight.map(({ t, s }) => ({ tenantId: t.tenantId, from: s.applied.at(-1) ?? null, to: null, outcome: 'not_attempted', ...(s.problem ? { error: s.problem } : {}) }));
      lines.forEach((l) => log(`tenant ${l.tenantId}: not attempted${l.error ? ` (${l.error})` : ''}`));
      log('Pre-flight failed: nothing was changed.');
      return { runId: run.id, status: 'aborted', lines };
    }
    const lines: RunnerReport['lines'] = [];
    let failed = false;
    for (const { t, s } of preflight) {
      const from = s.applied.at(-1) ?? null;
      if (failed) {
        await db.tenantMigrationResult.create({ data: { runId: run.id, tenantId: t.tenantId, fromVersion: from, outcome: 'not_attempted' } });
        lines.push({ tenantId: t.tenantId, from, to: null, outcome: 'not_attempted' });
        continue;
      }
      const started = Date.now();
      await db.tenantDatabase.update({ where: { tenantId: t.tenantId }, data: { schemaStatus: 'migrating' } });
      try {
        const { applied } = await migrator.deploy(t.dbName);
        const durationMs = Date.now() - started;
        await db.tenantDatabase.update({ where: { tenantId: t.tenantId }, data: { schemaStatus: 'ok', schemaVersion: target, lastMigratedAt: new Date(), lastMigrationError: null } });
        const outcome = applied.length ? 'applied' : 'up_to_date';
        await db.tenantMigrationResult.create({ data: { runId: run.id, tenantId: t.tenantId, fromVersion: from, toVersion: target, outcome, applied, durationMs } });
        lines.push({ tenantId: t.tenantId, from, to: target, outcome, durationMs });
      } catch (err) {
        failed = true;
        const error = (err as Error).message.slice(0, 2000);
        await db.tenantDatabase.update({ where: { tenantId: t.tenantId }, data: { schemaStatus: 'failed', lastMigrationError: error } });
        await db.tenantMigrationResult.create({ data: { runId: run.id, tenantId: t.tenantId, fromVersion: from, outcome: 'failed', error, durationMs: Date.now() - started } });
        lines.push({ tenantId: t.tenantId, from, to: null, outcome: 'failed', error });
      }
    }
    const count = (o: string) => lines.filter((l) => l.outcome === o).length;
    await db.tenantMigrationRun.update({
      where: { id: run.id },
      data: { status: failed ? 'failed' : 'succeeded', finishedAt: new Date(),
        summary: { applied: count('applied'), upToDate: count('up_to_date'), failed: count('failed'), notAttempted: count('not_attempted') } },
    });
    lines.forEach((l) => log(`tenant ${l.tenantId}: ${l.from ?? '(empty)'} -> ${l.to ?? '-'} ${l.outcome}${l.durationMs !== undefined ? ` ${l.durationMs}ms` : ''}${l.error ? ` ERROR ${l.error}` : ''}`));
    return { runId: run.id, status: failed ? 'failed' : 'succeeded', lines };
  });
}

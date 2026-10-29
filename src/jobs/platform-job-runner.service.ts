// Platform-wide jobs (architecture §8, §14.7): a lease lock in platform_job_locks so a job never runs twice in
// parallel, and a platform_job_runs row per run.
import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../generated/platform/client';
import { APP_ENV } from '../config/config.module';
import type { AppEnv } from '../config/env';
import { newContext, runInContext } from '../common/context/request-context';
import { PlatformAccess } from '../platform/platform-access';

export type JobStats = Record<string, number>;

@Injectable()
export class PlatformJobRunner {
  private readonly logger = new Logger('PlatformJobs');
  private readonly owner = randomUUID();

  constructor(private readonly access: PlatformAccess, @Inject(APP_ENV) private readonly env: AppEnv) {}

  async run(jobName: string, fn: () => Promise<JobStats>): Promise<{ status: 'succeeded' | 'failed' | 'skipped'; stats?: JobStats }> {
    const db = this.access.crossTenant(`platform job ${jobName}`);
    const lockKey = `platform:${jobName}`;
    const lease = () => new Date(Date.now() + this.env.jobs.lockLeaseSeconds * 1000);
    let owned = false;
    try {
      await db.platformJobLock.create({ data: { lockKey, ownerId: this.owner, lockedUntil: lease() } });
      owned = true;
    } catch (err) {
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) throw err;
      const { count } = await db.platformJobLock.updateMany({ where: { lockKey, lockedUntil: { lt: new Date() } }, data: { ownerId: this.owner, lockedUntil: lease() } });
      owned = count === 1;
    }
    const startedAt = new Date();
    if (!owned) {
      await db.platformJobRun.create({ data: { jobName, status: 'skipped', startedAt, finishedAt: startedAt } });
      return { status: 'skipped' };
    }
    const run = await db.platformJobRun.create({ data: { jobName, status: 'running', startedAt } });
    const heartbeat = setInterval(() => {
      void db.platformJobLock.updateMany({ where: { lockKey, ownerId: this.owner }, data: { lockedUntil: lease() } });
    }, this.env.jobs.lockHeartbeatSeconds * 1000);
    heartbeat.unref();
    try {
      const stats = await runInContext(newContext({ actor: { type: 'job', label: jobName } }), fn);
      await db.platformJobRun.update({ where: { id: run.id }, data: { status: 'succeeded', stats, finishedAt: new Date() } });
      return { status: 'succeeded', stats };
    } catch (err) {
      this.logger.error(`${jobName} failed: ${(err as Error).message}`);
      await db.platformJobRun.update({ where: { id: run.id }, data: { status: 'failed', errorMessage: (err as Error).message.slice(0, 5000), finishedAt: new Date() } });
      return { status: 'failed' };
    } finally {
      clearInterval(heartbeat);
      await db.platformJobLock.deleteMany({ where: { lockKey, ownerId: this.owner } });
    }
  }
}

// Lease lock in platform_job_locks, for scripts that must not overlap (migrate:tenants; provisioning waits on it).
import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '../generated/platform/client';

export class LockBusyError extends Error {}

export async function withPlatformLock<T>(db: PrismaClient, lockKey: string, leaseSeconds: number, fn: () => Promise<T>): Promise<T> {
  const owner = randomUUID();
  const until = () => new Date(Date.now() + leaseSeconds * 1000);
  let owned = false;
  try {
    await db.platformJobLock.create({ data: { lockKey, ownerId: owner, lockedUntil: until() } });
    owned = true;
  } catch (err) {
    if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) throw err;
    owned = (await db.platformJobLock.updateMany({ where: { lockKey, lockedUntil: { lt: new Date() } }, data: { ownerId: owner, lockedUntil: until() } })).count === 1;
  }
  if (!owned) throw new LockBusyError(`${lockKey} is held by another process`);
  const beat = setInterval(() => void db.platformJobLock.updateMany({ where: { lockKey, ownerId: owner }, data: { lockedUntil: until() } }), Math.max(1000, (leaseSeconds * 1000) / 4));
  beat.unref();
  try {
    return await fn();
  } finally {
    clearInterval(beat);
    await db.platformJobLock.deleteMany({ where: { lockKey, ownerId: owner } });
  }
}

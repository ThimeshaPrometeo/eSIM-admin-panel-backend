// platformHousekeeping (D40): only temporary platform data: used or expired platform password resets and auth
// challenges. Nothing else.
import { Injectable } from '@nestjs/common';
import { PlatformAccess } from '../platform/platform-access';
import type { JobStats } from './platform-job-runner.service';

@Injectable()
export class PlatformHousekeepingService {
  constructor(private readonly access: PlatformAccess) {}

  async run(now = new Date()): Promise<JobStats> {
    const db = this.access.crossTenant('platform housekeeping');
    const resets = await db.platformPasswordReset.deleteMany({ where: { OR: [{ usedAt: { not: null } }, { expiresAt: { lt: now } }] } });
    const challenges = await db.authChallenge.deleteMany({ where: { OR: [{ usedAt: { not: null } }, { expiresAt: { lt: now } }] } });
    return { platformPasswordResets: resets.count, authChallenges: challenges.count };
  }
}

// Platform jobs. Cron is registered only when RUN_JOBS=true, so only one instance runs them (architecture §8).
import { Injectable, Module, type DynamicModule } from '@nestjs/common';
import { Cron, ScheduleModule } from '@nestjs/schedule';
import { DirectoryReconcileService } from './directory-reconcile.service';
import { PlatformHousekeepingService } from './platform-housekeeping.service';
import { PlatformJobRunner } from './platform-job-runner.service';

@Injectable()
class PlatformJobSchedule {
  constructor(
    private readonly runner: PlatformJobRunner,
    private readonly directory: DirectoryReconcileService,
    private readonly housekeeping: PlatformHousekeepingService,
  ) {}

  @Cron('*/10 * * * *', { timeZone: 'UTC' })
  directoryQuick() {
    return this.runner.run('directoryReconcile', () => this.directory.stale());
  }

  @Cron('45 0 * * *', { timeZone: 'UTC' })
  directoryFull() {
    return this.runner.run('directoryReconcileFull', () => this.directory.full());
  }

  @Cron('40 0 * * *', { timeZone: 'UTC' })
  platformHousekeeping() {
    return this.runner.run('platformHousekeeping', () => this.housekeeping.run());
  }
}

const services = [PlatformJobRunner, DirectoryReconcileService, PlatformHousekeepingService];

@Module({})
export class PlatformJobsModule {
  static register(runJobs = /^(true|1)$/i.test(process.env.RUN_JOBS ?? '')): DynamicModule {
    return {
      module: PlatformJobsModule,
      imports: runJobs ? [ScheduleModule.forRoot()] : [],
      providers: [...services, ...(runJobs ? [PlatformJobSchedule] : [])],
      exports: services,
    };
  }
}

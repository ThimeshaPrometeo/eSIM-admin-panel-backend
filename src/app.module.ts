import { Module, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { APP_ENV, AppConfigModule } from './config/config.module';
import type { AppEnv } from './config/env';
import { RequestContextMiddleware } from './common/context/request-context.middleware';
import { AppExceptionFilter } from './common/filters/app-exception.filter';
import { PermissionsGuard, PrincipalKindGuard, RolesGuard } from './common/guards/authorization.guards';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { OriginGuard } from './common/guards/origin.guard';
import { throttlerOptions } from './common/guards/throttle.config';
import { AuditLogInterceptor } from './common/interceptors/audit-log.interceptor';
import { RequestLoggingInterceptor } from './common/interceptors/request-logging.interceptor';
import { CoreModule } from './core/core.module';
import { AssistantsModule } from './modules/assistants/assistants.module';
import { AuditLogModule } from './modules/audit-log/audit-log.module';
import { AuthModule } from './modules/auth/auth.module';
import { HealthModule } from './modules/health/health.module';
import { ResellersModule } from './modules/resellers/resellers.module';
import { SettingsModule } from './modules/settings/settings.module';
import { StaffRolesModule } from './modules/staff-roles/staff-roles.module';
import { TenantsModule } from './modules/tenants/tenants.module';
import { UsersModule } from './modules/users/users.module';
import { BootChecks } from './platform/boot-checks';
import { PlatformJobsModule } from './jobs/platform-jobs.module';

@Module({
  imports: [
    AppConfigModule,
    ThrottlerModule.forRootAsync({ inject: [APP_ENV], useFactory: (env: AppEnv) => throttlerOptions(env.throttle.webhookPerMinute) }),
    CoreModule,
    AuthModule,
    HealthModule,
    UsersModule,
    StaffRolesModule,
    ResellersModule,
    AssistantsModule,
    SettingsModule,
    AuditLogModule,
    TenantsModule,
    PlatformJobsModule.register(),
  ],
  providers: [
    BootChecks,
    // Global guards, in this order (architecture §5).
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: OriginGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PrincipalKindGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_INTERCEPTOR, useClass: RequestLoggingInterceptor },
    { provide: APP_INTERCEPTOR, useClass: AuditLogInterceptor },
    { provide: APP_FILTER, useClass: AppExceptionFilter },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestContextMiddleware).forRoutes('*path');
  }
}

// Global infrastructure: databases, tenant connections, scope, permissions, audit, directory, mail.
import { Global, Module } from '@nestjs/common';
import { AuditService } from '../common/audit/audit.service';
import { MailService } from '../common/mail/mail.service';
import { EffectivePermissionsService } from '../common/permissions/effective-permissions.service';
import { EnvelopesRepository } from '../common/permissions/envelopes.repository';
import { GrantsRepository } from '../common/permissions/grants.repository';
import { ScopeService } from '../common/scope/scope.service';
import { LoginDirectoryService } from '../platform/login-directory.service';
import { PlatformAccess } from '../platform/platform-access';
import { PlatformAuditService } from '../platform/platform-audit.service';
import { TenantRegistryService } from '../platform/tenant-registry.service';
import { PlatformPrismaService } from '../prisma/platform-prisma.service';
import { createTenantClient } from '../prisma/tenant-client';
import { TENANT_CLIENT_FACTORY, TenantConnectionManager } from '../prisma/tenant-connection-manager';
import { TenantDb } from '../prisma/tenant-db.service';

const providers = [
  PlatformPrismaService, TenantRegistryService, TenantConnectionManager, TenantDb, ScopeService, PlatformAccess,
  PlatformAuditService, AuditService, EnvelopesRepository, GrantsRepository, EffectivePermissionsService,
  LoginDirectoryService, MailService,
];

@Global()
@Module({
  providers: [...providers, { provide: TENANT_CLIENT_FACTORY, useValue: createTenantClient }],
  exports: [...providers, TENANT_CLIENT_FACTORY],
})
export class CoreModule {}

// GET /audit-logs (endpoints.md "audit-log"): tenant scope, filters, before/after JSON on the detail.
import { Controller, Get, Injectable, Module, Param, Query } from '@nestjs/common';
import { ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDateString, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import type { Prisma } from '../../generated/tenant/client';
import { CurrentUser, RequirePermission } from '../../common/decorators';
import { ScopeService } from '../../common/scope/scope.service';
import type { AuthUser, Scope } from '../../common/scope/scope.types';
import { NotFoundError } from '../../common/utils/errors';
import { ListQueryDto, paging } from '../../common/utils/pagination';
import { TenantDb } from '../../prisma/tenant-db.service';
import { ApiOk, ApiPagedResponse, AuditEntryDetailView, AuditEntryView } from '../../docs/api-models';

class AuditQueryDto extends ListQueryDto {
  @ApiPropertyOptional({ type: 'integer', minimum: 1, description: 'Actor user ID' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) actor?: number;
  @ApiPropertyOptional({ type: String, maxLength: 40, example: 'user' })
  @IsOptional() @IsString() @MaxLength(40) entityType?: string;
  @ApiPropertyOptional({ type: String, maxLength: 64, example: '12' })
  @IsOptional() @IsString() @MaxLength(64) entityId?: string;
  @ApiPropertyOptional({ type: String, maxLength: 80, example: 'user.created' })
  @IsOptional() @IsString() @MaxLength(80) action?: string;
  @ApiPropertyOptional({ type: String, format: 'date-time', description: 'From (inclusive, UTC)' })
  @IsOptional() @IsDateString() from?: string;
  @ApiPropertyOptional({ type: String, format: 'date-time', description: 'To (inclusive, UTC)' })
  @IsOptional() @IsDateString() to?: string;
}

type Row = Prisma.AuditLogGetPayload<object>;

function present(r: Row, detail: boolean) {
  return {
    id: r.id.toString(), actorUserId: r.actorUserId, actorRole: r.actorRole, actorType: r.actorType, action: r.action,
    entityType: r.entityType, entityId: r.entityId, resellerId: r.resellerId, ip: r.ip, requestId: r.requestId,
    createdAt: r.createdAt.toISOString(), ...(detail ? { before: r.beforeJson, after: r.afterJson, userAgent: r.userAgent } : {}),
  };
}

@Injectable()
export class AuditLogRepository {
  constructor(private readonly tenantDb: TenantDb) {}

  async list(scope: Scope, q: AuditQueryDto) {
    const where: Prisma.AuditLogWhereInput = {
      tenantId: scope.tenantId,
      ...(q.actor ? { actorUserId: q.actor } : {}), ...(q.entityType ? { entityType: q.entityType } : {}),
      ...(q.entityId ? { entityId: q.entityId } : {}), ...(q.action ? { action: q.action } : {}),
      ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {}),
    };
    const db = this.tenantDb.client(scope);
    const { skip, take } = paging(q);
    const [data, total] = await Promise.all([db.auditLog.findMany({ where, skip, take, orderBy: { id: q.order } }), db.auditLog.count({ where })]);
    return { data, total };
  }

  find(scope: Scope, id: bigint) {
    return this.tenantDb.client(scope).auditLog.findFirst({ where: { id, tenantId: scope.tenantId } });
  }
}

@Controller('audit-logs')
@ApiTags('audit log')
export class AuditLogController {
  constructor(private readonly repo: AuditLogRepository, private readonly scopes: ScopeService) {}

  @ApiOperation({ summary: 'Search the audit log' })
  @ApiPagedResponse(AuditEntryView)
  @Get()
  @RequirePermission('audit_log', 'view')
  async list(@CurrentUser() user: AuthUser, @Query() q: AuditQueryDto) {
    const { data, total } = await this.repo.list(this.scopes.forUser(user), q);
    return { data: data.map((r) => present(r, false)), page: q.page, pageSize: q.pageSize, total };
  }

  @ApiOperation({ summary: 'One audit entry with before/after (secrets masked)' })
  @ApiOk(AuditEntryDetailView)
  @Get(':id')
  @RequirePermission('audit_log', 'view')
  async get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    if (!/^\d{1,19}$/.test(id)) throw new NotFoundError();
    const r = await this.repo.find(this.scopes.forUser(user), BigInt(id));
    if (!r) throw new NotFoundError();
    return present(r, true);
  }
}

@Module({ controllers: [AuditLogController], providers: [AuditLogRepository] })
export class AuditLogModule {}

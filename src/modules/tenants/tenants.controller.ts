import { ApiConflictResponse, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { ApiListResponse, ApiOk, EnvelopeEntryView, MigrationRunDetailView, MigrationRunView, PlatformModuleView, RoleEnvelopesView, TenantDetailView, TenantView } from '../../docs/api-models';
import { Body, Controller, Get, Param, ParseIntPipe, Patch, Put } from '@nestjs/common';
import { CurrentUser, PlatformApi, Roles } from '../../common/decorators';
import type { AuthUser } from '../../common/scope/scope.types';
import { EnvelopeDto, UpdateTenantDto } from './dto/tenants.dto';
import { TenantsService } from './tenants.service';

@Controller('platform')
@ApiTags('platform')
@PlatformApi()
@Roles('platform_owner')
export class TenantsController {
  constructor(private readonly tenants: TenantsService) {}

  @ApiOperation({ summary: 'List tenants' })
  @ApiListResponse(TenantView)
  @Get('tenants')
  list() {
    return this.tenants.list();
  }

  @ApiOperation({ summary: 'Get a tenant (database name and host, never credentials)' })
  @ApiOk(TenantDetailView)
  @Get('tenants/:id')
  get(@Param('id', ParseIntPipe) id: number) {
    return this.tenants.get(id);
  }

  @ApiOperation({ summary: 'Rename, suspend or reactivate a tenant' })
  @ApiOk(TenantDetailView)
  @ApiConflictResponse({ description: 'TENANT_NOT_READY' })
  @Patch('tenants/:id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateTenantDto) {
    return this.tenants.update(user, id, dto);
  }

  @ApiOperation({ summary: 'The permission catalogue' })
  @ApiListResponse(PlatformModuleView)
  @Get('permission-modules')
  modules() {
    return this.tenants.modules();
  }

  @ApiOperation({ summary: "A tenant's envelope" })
  @ApiListResponse(EnvelopeEntryView)
  @Get('tenants/:id/features')
  features(@Param('id', ParseIntPipe) id: number) {
    return this.tenants.features(id);
  }

  @ApiOperation({ summary: "Replace a tenant's envelope (takes effect on the next request)" })
  @ApiListResponse(EnvelopeEntryView)
  @Put('tenants/:id/features')
  setFeatures(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: EnvelopeDto) {
    return this.tenants.setFeatures(user, id, dto.entries);
  }

  @ApiOperation({ summary: 'All role envelopes' })
  @ApiOk(RoleEnvelopesView)
  @Get('role-envelopes')
  roleEnvelopes() {
    return this.tenants.roleEnvelopes();
  }

  @ApiOperation({ summary: "Replace one role's envelope (admin keeps users, staff_roles, settings)" })
  @ApiParam({ name: 'role', enum: ['admin', 'staff', 'reseller', 'assistant'] })
  @ApiOkResponse({ type: [EnvelopeEntryView] })
  @Put('role-envelopes/:role')
  setRoleEnvelope(@CurrentUser() user: AuthUser, @Param('role') role: string, @Body() dto: EnvelopeDto) {
    return this.tenants.setRoleEnvelope(user, role, dto.entries);
  }

  @ApiOperation({ summary: 'Tenant migration runs' })
  @ApiListResponse(MigrationRunView)
  @Get('migration-runs')
  runs() {
    return this.tenants.migrationRuns();
  }

  @ApiOperation({ summary: "One migration run with every tenant's result" })
  @ApiOk(MigrationRunDetailView)
  @Get('migration-runs/:id')
  run(@Param('id', ParseIntPipe) id: number) {
    return this.tenants.migrationRun(id);
  }
}

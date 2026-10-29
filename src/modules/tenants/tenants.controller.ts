import { Body, Controller, Get, Param, ParseIntPipe, Patch, Put } from '@nestjs/common';
import { CurrentUser, PlatformApi, Roles } from '../../common/decorators';
import type { AuthUser } from '../../common/scope/scope.types';
import { EnvelopeDto, UpdateTenantDto } from './dto/tenants.dto';
import { TenantsService } from './tenants.service';

@Controller('platform')
@PlatformApi()
@Roles('platform_owner')
export class TenantsController {
  constructor(private readonly tenants: TenantsService) {}

  @Get('tenants')
  list() {
    return this.tenants.list();
  }

  @Get('tenants/:id')
  get(@Param('id', ParseIntPipe) id: number) {
    return this.tenants.get(id);
  }

  @Patch('tenants/:id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateTenantDto) {
    return this.tenants.update(user, id, dto);
  }

  @Get('permission-modules')
  modules() {
    return this.tenants.modules();
  }

  @Get('tenants/:id/features')
  features(@Param('id', ParseIntPipe) id: number) {
    return this.tenants.features(id);
  }

  @Put('tenants/:id/features')
  setFeatures(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: EnvelopeDto) {
    return this.tenants.setFeatures(user, id, dto.entries);
  }

  @Get('role-envelopes')
  roleEnvelopes() {
    return this.tenants.roleEnvelopes();
  }

  @Put('role-envelopes/:role')
  setRoleEnvelope(@CurrentUser() user: AuthUser, @Param('role') role: string, @Body() dto: EnvelopeDto) {
    return this.tenants.setRoleEnvelope(user, role, dto.entries);
  }

  @Get('migration-runs')
  runs() {
    return this.tenants.migrationRuns();
  }

  @Get('migration-runs/:id')
  run(@Param('id', ParseIntPipe) id: number) {
    return this.tenants.migrationRun(id);
  }
}

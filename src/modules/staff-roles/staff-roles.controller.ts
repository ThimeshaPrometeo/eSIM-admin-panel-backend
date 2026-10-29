import { ApiConflictResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCreated, ApiListResponse, ApiOk, OkResponse, PermissionModulesView, StaffRoleView } from '../../docs/api-models';
import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Put } from '@nestjs/common';
import { CurrentUser, RequirePermission } from '../../common/decorators';
import type { AuthUser } from '../../common/scope/scope.types';
import { CreateStaffRoleDto, ReplaceGrantsDto, UpdateStaffRoleDto } from './dto/staff-roles.dto';
import { StaffRolesService } from './staff-roles.service';

@Controller('staff-roles')
@ApiTags('staff-roles')
export class StaffRolesController {
  constructor(private readonly roles: StaffRolesService) {}

  @ApiOperation({ summary: 'List staff roles with their grants' })
  @ApiListResponse(StaffRoleView)
  @Get()
  @RequirePermission('staff_roles', 'view')
  list(@CurrentUser() user: AuthUser) {
    return this.roles.list(user);
  }

  @ApiOperation({ summary: 'Create a staff role with grants' })
  @ApiCreated(StaffRoleView)
  @ApiConflictResponse({ description: 'STAFF_ROLE_NAME_TAKEN' })
  @Post()
  @RequirePermission('staff_roles', 'manage')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateStaffRoleDto) {
    return this.roles.create(user, dto);
  }

  @ApiOperation({ summary: 'Get a staff role' })
  @ApiOk(StaffRoleView)
  @Get(':id')
  @RequirePermission('staff_roles', 'view')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.roles.get(user, id);
  }

  @ApiOperation({ summary: 'Rename or describe a staff role' })
  @ApiOk(StaffRoleView)
  @ApiConflictResponse({ description: 'STAFF_ROLE_NAME_TAKEN' })
  @Patch(':id')
  @RequirePermission('staff_roles', 'manage')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateStaffRoleDto) {
    return this.roles.update(user, id, dto);
  }

  @ApiOperation({ summary: "Replace a staff role's grants" })
  @ApiOk(StaffRoleView)
  @Put(':id/permissions')
  @RequirePermission('staff_roles', 'manage')
  replace(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: ReplaceGrantsDto) {
    return this.roles.replaceGrants(user, id, dto.permissions);
  }

  @ApiOperation({ summary: 'Delete an unused staff role' })
  @ApiOk(OkResponse)
  @ApiConflictResponse({ description: 'STAFF_ROLE_IN_USE' })
  @Delete(':id')
  @RequirePermission('staff_roles', 'manage')
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.roles.remove(user, id);
  }
}

@Controller('permissions')
@ApiTags('permissions')
export class PermissionsController {
  constructor(private readonly roles: StaffRolesService) {}

  @ApiOperation({ summary: 'Permission modules, your effective permissions and (for editors) the envelopes' })
  @ApiOk(PermissionModulesView)
  @Get('modules')
  modules(@CurrentUser() user: AuthUser) {
    return this.roles.modules(user);
  }
}

import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Put } from '@nestjs/common';
import { CurrentUser, RequirePermission } from '../../common/decorators';
import type { AuthUser } from '../../common/scope/scope.types';
import { CreateStaffRoleDto, ReplaceGrantsDto, UpdateStaffRoleDto } from './dto/staff-roles.dto';
import { StaffRolesService } from './staff-roles.service';

@Controller('staff-roles')
export class StaffRolesController {
  constructor(private readonly roles: StaffRolesService) {}

  @Get()
  @RequirePermission('staff_roles', 'view')
  list(@CurrentUser() user: AuthUser) {
    return this.roles.list(user);
  }

  @Post()
  @RequirePermission('staff_roles', 'manage')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateStaffRoleDto) {
    return this.roles.create(user, dto);
  }

  @Get(':id')
  @RequirePermission('staff_roles', 'view')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.roles.get(user, id);
  }

  @Patch(':id')
  @RequirePermission('staff_roles', 'manage')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateStaffRoleDto) {
    return this.roles.update(user, id, dto);
  }

  @Put(':id/permissions')
  @RequirePermission('staff_roles', 'manage')
  replace(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: ReplaceGrantsDto) {
    return this.roles.replaceGrants(user, id, dto.permissions);
  }

  @Delete(':id')
  @RequirePermission('staff_roles', 'manage')
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.roles.remove(user, id);
  }
}

@Controller('permissions')
export class PermissionsController {
  constructor(private readonly roles: StaffRolesService) {}

  @Get('modules')
  modules(@CurrentUser() user: AuthUser) {
    return this.roles.modules(user);
  }
}

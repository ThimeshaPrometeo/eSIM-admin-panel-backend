import { Module } from '@nestjs/common';
import { PermissionsController, StaffRolesController } from './staff-roles.controller';
import { StaffRolesRepository } from './staff-roles.repository';
import { StaffRolesService } from './staff-roles.service';

@Module({ controllers: [StaffRolesController, PermissionsController], providers: [StaffRolesService, StaffRolesRepository] })
export class StaffRolesModule {}

import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { CurrentUser, RequirePermission, Roles } from '../../common/decorators';
import type { AuthUser } from '../../common/scope/scope.types';
import { AssistantListQueryDto, AssistantPermissionsDto, AssistantStatusDto, CreateAssistantDto, UpdateAssistantDto } from './dto/assistants.dto';
import { AssistantsService } from './assistants.service';

@Controller('assistants')
export class AssistantsController {
  constructor(private readonly assistants: AssistantsService) {}

  @Get()
  @RequirePermission(['assistants', 'team'], 'view')
  list(@CurrentUser() user: AuthUser, @Query() q: AssistantListQueryDto) {
    return this.assistants.list(user, q);
  }

  @Post()
  @Roles('reseller')
  @RequirePermission('team', 'manage')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateAssistantDto) {
    return this.assistants.create(user, dto);
  }

  @Get(':id')
  @RequirePermission(['assistants', 'team'], 'view')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.assistants.get(user, id);
  }

  @Patch(':id')
  @Roles('reseller')
  @RequirePermission('team', 'manage')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateAssistantDto) {
    return this.assistants.update(user, id, dto);
  }

  @Put(':id/permissions')
  @Roles('reseller')
  @RequirePermission('team', 'manage')
  permissions(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: AssistantPermissionsDto) {
    return this.assistants.replacePermissions(user, id, dto.permissions);
  }

  /** Resellers: own assistants (team:manage). Admins: any assistant, immediately (D94). */
  @Patch(':id/status')
  @Roles('reseller', 'admin')
  @RequirePermission(['team', 'assistants'], 'view')
  status(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: AssistantStatusDto) {
    return this.assistants.setStatus(user, id, dto.status);
  }
}

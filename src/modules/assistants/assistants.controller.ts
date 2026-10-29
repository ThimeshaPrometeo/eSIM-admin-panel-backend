import { ApiConflictResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCreated, ApiOk, ApiPagedResponse, AssistantView } from '../../docs/api-models';
import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { CurrentUser, RequirePermission, Roles } from '../../common/decorators';
import type { AuthUser } from '../../common/scope/scope.types';
import { AssistantListQueryDto, AssistantPermissionsDto, AssistantStatusDto, CreateAssistantDto, UpdateAssistantDto } from './dto/assistants.dto';
import { AssistantsService } from './assistants.service';

@Controller('assistants')
@ApiTags('assistants')
export class AssistantsController {
  constructor(private readonly assistants: AssistantsService) {}

  @ApiOperation({ summary: 'List assistants (yours, or all for admin/staff)' })
  @ApiPagedResponse(AssistantView)
  @Get()
  @RequirePermission(['assistants', 'team'], 'view')
  list(@CurrentUser() user: AuthUser, @Query() q: AssistantListQueryDto) {
    return this.assistants.list(user, q);
  }

  @ApiOperation({ summary: 'Create an assistant with permission toggles (resellers)' })
  @ApiCreated(AssistantView)
  @ApiConflictResponse({ description: 'USERNAME_TAKEN, EMAIL_TAKEN' })
  @Post()
  @Roles('reseller')
  @RequirePermission('team', 'manage')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateAssistantDto) {
    return this.assistants.create(user, dto);
  }

  @ApiOperation({ summary: 'Get an assistant' })
  @ApiOk(AssistantView)
  @Get(':id')
  @RequirePermission(['assistants', 'team'], 'view')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.assistants.get(user, id);
  }

  @ApiOperation({ summary: "Update an assistant's name, email or phone (resellers)" })
  @ApiOk(AssistantView)
  @ApiConflictResponse({ description: 'EMAIL_TAKEN' })
  @Patch(':id')
  @Roles('reseller')
  @RequirePermission('team', 'manage')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateAssistantDto) {
    return this.assistants.update(user, id, dto);
  }

  @ApiOperation({ summary: "Replace an assistant's permission toggles (resellers)" })
  @ApiOk(AssistantView)
  @Put(':id/permissions')
  @Roles('reseller')
  @RequirePermission('team', 'manage')
  permissions(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: AssistantPermissionsDto) {
    return this.assistants.replacePermissions(user, id, dto.permissions);
  }

  /** Resellers: own assistants (team:manage). Admins: any assistant, immediately (D94). */
  @ApiOperation({ summary: 'Enable or disable an assistant (resellers: own; admins: any, D94)' })
  @ApiOk(AssistantView)
  @Patch(':id/status')
  @Roles('reseller', 'admin')
  @RequirePermission(['team', 'assistants'], 'view')
  status(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: AssistantStatusDto) {
    return this.assistants.setStatus(user, id, dto.status);
  }
}

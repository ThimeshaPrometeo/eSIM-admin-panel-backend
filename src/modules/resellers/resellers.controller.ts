import { ApiConflictResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCreated, ApiOk, ApiPagedResponse, ResellerProfileView, ResellerView } from '../../docs/api-models';
import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, RequirePermission, Roles } from '../../common/decorators';
import type { AuthUser } from '../../common/scope/scope.types';
import { CreateResellerDto, MarkupDto, ResellerContactDto, ResellerListQueryDto, ResellerStatusDto, UpdateResellerDto } from './dto/resellers.dto';
import { ResellersService } from './resellers.service';

@Controller('resellers')
@ApiTags('resellers')
export class ResellersController {
  constructor(private readonly resellers: ResellersService) {}

  @ApiOperation({ summary: 'List resellers' })
  @ApiPagedResponse(ResellerView)
  @Get()
  @RequirePermission('resellers', 'view')
  list(@CurrentUser() user: AuthUser, @Query() q: ResellerListQueryDto) {
    return this.resellers.list(user, q);
  }

  @ApiOperation({ summary: 'Create a reseller and its owner account; emails a set-password link' })
  @ApiCreated(ResellerView)
  @ApiConflictResponse({ description: 'USERNAME_TAKEN, EMAIL_TAKEN' })
  @Post()
  @RequirePermission('resellers', 'manage')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateResellerDto) {
    return this.resellers.create(user, dto);
  }

  @ApiOperation({ summary: 'Get a reseller' })
  @ApiOk(ResellerView)
  @Get(':id')
  @RequirePermission('resellers', 'view')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.resellers.get(user, id);
  }

  @ApiOperation({ summary: 'Update company and contact details' })
  @ApiOk(ResellerView)
  @Patch(':id')
  @RequirePermission('resellers', 'manage')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateResellerDto) {
    return this.resellers.update(user, id, dto);
  }

  @ApiOperation({ summary: 'Suspend or reactivate a reseller (the whole team loses access)' })
  @ApiOk(ResellerView)
  @Patch(':id/status')
  @RequirePermission('resellers', 'manage')
  status(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: ResellerStatusDto) {
    return this.resellers.setStatus(user, id, dto.status);
  }

  @ApiOperation({ summary: "Change a reseller's markup (admins only, D76)" })
  @ApiOk(ResellerView)
  @Patch(':id/markup')
  @Roles('admin')
  @RequirePermission('resellers', 'manage')
  markup(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: MarkupDto) {
    return this.resellers.setMarkup(user, id, dto.markupPercent, dto.reason);
  }
}

@Controller('reseller/profile')
@ApiTags('reseller profile')
export class ResellerProfileController {
  constructor(private readonly resellers: ResellersService) {}

  @ApiOperation({ summary: 'Your own reseller profile' })
  @ApiOk(ResellerProfileView)
  @Get()
  @Roles('reseller', 'assistant')
  get(@CurrentUser() user: AuthUser) {
    return this.resellers.ownProfile(user);
  }

  @ApiOperation({ summary: 'Update your contact details (resellers)' })
  @ApiOk(ResellerProfileView)
  @Patch()
  @Roles('reseller')
  update(@CurrentUser() user: AuthUser, @Body() dto: ResellerContactDto) {
    return this.resellers.updateOwnProfile(user, dto);
  }
}

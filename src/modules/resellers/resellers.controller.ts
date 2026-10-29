import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, RequirePermission, Roles } from '../../common/decorators';
import type { AuthUser } from '../../common/scope/scope.types';
import { CreateResellerDto, MarkupDto, ResellerContactDto, ResellerListQueryDto, ResellerStatusDto, UpdateResellerDto } from './dto/resellers.dto';
import { ResellersService } from './resellers.service';

@Controller('resellers')
export class ResellersController {
  constructor(private readonly resellers: ResellersService) {}

  @Get()
  @RequirePermission('resellers', 'view')
  list(@CurrentUser() user: AuthUser, @Query() q: ResellerListQueryDto) {
    return this.resellers.list(user, q);
  }

  @Post()
  @RequirePermission('resellers', 'manage')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateResellerDto) {
    return this.resellers.create(user, dto);
  }

  @Get(':id')
  @RequirePermission('resellers', 'view')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.resellers.get(user, id);
  }

  @Patch(':id')
  @RequirePermission('resellers', 'manage')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateResellerDto) {
    return this.resellers.update(user, id, dto);
  }

  @Patch(':id/status')
  @RequirePermission('resellers', 'manage')
  status(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: ResellerStatusDto) {
    return this.resellers.setStatus(user, id, dto.status);
  }

  @Patch(':id/markup')
  @Roles('admin')
  @RequirePermission('resellers', 'manage')
  markup(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: MarkupDto) {
    return this.resellers.setMarkup(user, id, dto.markupPercent, dto.reason);
  }
}

@Controller('reseller/profile')
export class ResellerProfileController {
  constructor(private readonly resellers: ResellersService) {}

  @Get()
  @Roles('reseller', 'assistant')
  get(@CurrentUser() user: AuthUser) {
    return this.resellers.ownProfile(user);
  }

  @Patch()
  @Roles('reseller')
  update(@CurrentUser() user: AuthUser, @Body() dto: ResellerContactDto) {
    return this.resellers.updateOwnProfile(user, dto);
  }
}

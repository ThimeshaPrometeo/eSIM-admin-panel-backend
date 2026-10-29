import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, RequirePermission, Roles } from '../../common/decorators';
import type { AuthUser } from '../../common/scope/scope.types';
import { ChangeUsernameDto, CreateUserDto, ReasonDto, SetStatusDto, UpdateUserDto, UserListQueryDto } from './dto/users.dto';
import { UsersService } from './users.service';

@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @RequirePermission('users', 'view')
  list(@CurrentUser() user: AuthUser, @Query() q: UserListQueryDto) {
    return this.users.list(user, q);
  }

  @Post()
  @RequirePermission('users', 'manage')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateUserDto) {
    return this.users.create(user, dto);
  }

  @Get(':id')
  @RequirePermission('users', 'view')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.users.get(user, id);
  }

  @Patch(':id')
  @RequirePermission('users', 'manage')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateUserDto) {
    return this.users.update(user, id, dto);
  }

  @Patch(':id/username')
  @Roles('admin')
  username(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: ChangeUsernameDto) {
    return this.users.changeUsername(user, id, dto.username);
  }

  @Patch(':id/status')
  @RequirePermission('users', 'manage')
  status(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: SetStatusDto) {
    return this.users.setStatus(user, id, dto.status);
  }

  @Post(':id/password-reset')
  @RequirePermission('users', 'manage')
  @HttpCode(200)
  passwordReset(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.users.sendPasswordReset(user, id);
  }

  @Post(':id/mfa/reset')
  @Roles('admin')
  @HttpCode(200)
  resetMfa(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: ReasonDto) {
    return this.users.resetMfa(user, id, dto.reason);
  }
}

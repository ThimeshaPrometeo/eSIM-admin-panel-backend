import { ApiConflictResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCreated, ApiOk, ApiPagedResponse, OkResponse, UserView } from '../../docs/api-models';
import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, RequirePermission, Roles } from '../../common/decorators';
import type { AuthUser } from '../../common/scope/scope.types';
import { ChangeUsernameDto, CreateUserDto, ReasonDto, SetStatusDto, UpdateUserDto, UserListQueryDto } from './dto/users.dto';
import { UsersService } from './users.service';

@Controller('users')
@ApiTags('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @ApiOperation({ summary: 'List admin and staff accounts' })
  @ApiPagedResponse(UserView)
  @Get()
  @RequirePermission('users', 'view')
  list(@CurrentUser() user: AuthUser, @Query() q: UserListQueryDto) {
    return this.users.list(user, q);
  }

  @ApiOperation({ summary: 'Create an admin (admins only) or staff user; emails a set-password link' })
  @ApiCreated(UserView)
  @ApiConflictResponse({ description: 'USERNAME_TAKEN, EMAIL_TAKEN' })
  @Post()
  @RequirePermission('users', 'manage')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateUserDto) {
    return this.users.create(user, dto);
  }

  @ApiOperation({ summary: 'Get an admin or staff account' })
  @ApiOk(UserView)
  @Get(':id')
  @RequirePermission('users', 'view')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.users.get(user, id);
  }

  @ApiOperation({ summary: 'Update name, email, phone or staff role' })
  @ApiOk(UserView)
  @ApiConflictResponse({ description: 'EMAIL_TAKEN' })
  @Patch(':id')
  @RequirePermission('users', 'manage')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateUserDto) {
    return this.users.update(user, id, dto);
  }

  @ApiOperation({ summary: "Change any account's username (admins only)" })
  @ApiOk(UserView)
  @ApiConflictResponse({ description: 'USERNAME_TAKEN' })
  @Patch(':id/username')
  @Roles('admin')
  username(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: ChangeUsernameDto) {
    return this.users.changeUsername(user, id, dto.username);
  }

  @ApiOperation({ summary: 'Enable or disable an account (ends its sessions)' })
  @ApiOk(UserView)
  @ApiConflictResponse({ description: 'LAST_ADMIN' })
  @Patch(':id/status')
  @RequirePermission('users', 'manage')
  status(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: SetStatusDto) {
    return this.users.setStatus(user, id, dto.status);
  }

  @ApiOperation({ summary: 'Email the user a password reset link' })
  @ApiOk(OkResponse)
  @ApiConflictResponse({ description: 'USER_DISABLED' })
  @Post(':id/password-reset')
  @RequirePermission('users', 'manage')
  @HttpCode(200)
  passwordReset(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.users.sendPasswordReset(user, id);
  }

  @ApiOperation({ summary: "Reset another user's 2FA (reason required, D61)" })
  @ApiOk(OkResponse)
  @Post(':id/mfa/reset')
  @Roles('admin')
  @HttpCode(200)
  resetMfa(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: ReasonDto) {
    return this.users.resetMfa(user, id, dto.reason);
  }
}

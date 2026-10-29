import { ApiBody, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Body, Controller, Get, Patch } from '@nestjs/common';
import { CurrentUser, RequirePermission } from '../../common/decorators';
import type { AuthUser } from '../../common/scope/scope.types';
import { ValidationError } from '../../common/utils/errors';
import { SettingsService } from './settings.service';

@Controller('settings')
@ApiTags('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @ApiOperation({ summary: 'All tenant settings (stored value or default)' })
  @ApiOkResponse({ schema: { $ref: '#/components/schemas/Settings' } })
  @Get()
  @RequirePermission('settings', 'view')
  get(@CurrentUser() user: AuthUser) {
    return this.settings.get(user);
  }

  /** Partial update, validated per key in SettingsService (the body is a map of known keys). */
  @ApiOperation({ summary: 'Change some settings (each validated; pricing keys admin-only)' })
  @ApiBody({ schema: { $ref: '#/components/schemas/Settings' } })
  @ApiOkResponse({ schema: { $ref: '#/components/schemas/Settings' } })
  @Patch()
  @RequirePermission('settings', 'manage')
  update(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ValidationError('INVALID_SETTINGS', 'Send an object of settings');
    return this.settings.update(user, body as Record<string, unknown>);
  }
}

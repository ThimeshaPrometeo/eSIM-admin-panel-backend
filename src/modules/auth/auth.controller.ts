import { ApiConflictResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiOk, LoginResponse, MeView, OkResponse, RecoveryCodesView, TotpSetupView } from '../../docs/api-models';
import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  AllowMfaEnrolmentOnly, AllowPasswordChangeOnly, AnyPrincipal, CurrentUser, Public, SkipAuditCheck, Throttle,
} from '../../common/decorators';
import type { AuthUser } from '../../common/scope/scope.types';
import { AuthService } from './auth.service';
import { ChangePasswordDto, DisableTotpDto, ForgotPasswordDto, LoginDto, MfaCodeDto, PasswordConfirmDto, ResetPasswordDto } from './dto/auth.dto';
import { MfaService } from './mfa.service';
import { SessionService } from './session.service';
import { MFA_COOKIE } from './session.types';

@Controller('auth')
@ApiTags('auth')
@AnyPrincipal()
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly mfa: MfaService, private readonly sessions: SessionService) {}

  @ApiOperation({ summary: 'Log in with username or email and password' })
  @ApiOk(LoginResponse, 'Either the session cookie is set, or (2FA on) mfaRequired: true and the esim_mfa cookie')
  @Post('login')
  @Public()
  @Throttle('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Res({ passthrough: true }) res: Response) {
    const outcome = await this.auth.login(dto.username, dto.password);
    if (outcome.kind === 'mfa') {
      this.sessions.setMfaStep(res, outcome.token);
      return { mfaRequired: true, methods: ['totp', 'recovery'] };
    }
    this.sessions.issue(res, outcome.claims);
    return { mfaRequired: false };
  }

  @ApiOperation({ summary: 'Second login step: TOTP code or recovery code' })
  @ApiOk(OkResponse, 'Session cookie set')
  @Post('mfa/verify')
  @Public()
  @Throttle('login')
  @HttpCode(200)
  async verifyMfa(@Body() dto: MfaCodeDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const step = (req.cookies as Record<string, string> | undefined)?.[MFA_COOKIE];
    this.sessions.issue(res, await this.auth.verifyMfa(step, dto.code));
    return { ok: true };
  }

  @ApiOperation({ summary: 'Log out (clears the cookie)' })
  @ApiOk(OkResponse)
  @Post('logout')
  @AllowPasswordChangeOnly()
  @AllowMfaEnrolmentOnly()
  @HttpCode(200)
  async logout(@CurrentUser() user: AuthUser, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(user);
    this.sessions.clear(res);
    return { ok: true };
  }

  @ApiOperation({ summary: 'Log out everywhere (ends every session)' })
  @ApiOk(OkResponse)
  @Post('logout-all')
  @HttpCode(200)
  async logoutAll(@CurrentUser() user: AuthUser, @Res({ passthrough: true }) res: Response) {
    await this.auth.logoutAll(user);
    this.sessions.clear(res);
    return { ok: true };
  }

  @ApiOperation({ summary: 'The signed-in user, tenant, reseller and effective permissions' })
  @ApiOk(MeView)
  @Get('me')
  @AllowPasswordChangeOnly()
  @AllowMfaEnrolmentOnly()
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user);
  }

  @ApiOperation({ summary: 'Change your own password (re-issues the cookie)' })
  @ApiOk(OkResponse)
  @Post('change-password')
  @Throttle('password')
  @AllowPasswordChangeOnly()
  @AllowMfaEnrolmentOnly()
  @HttpCode(200)
  async changePassword(@CurrentUser() user: AuthUser, @Body() dto: ChangePasswordDto, @Res({ passthrough: true }) res: Response) {
    this.sessions.issue(res, await this.auth.changePassword(user, dto.currentPassword, dto.newPassword));
    return { ok: true };
  }

  @ApiOperation({ summary: 'Request a password reset link (always 200)' })
  @ApiOk(OkResponse)
  @Post('forgot-password')
  @Public()
  @Throttle('forgot')
  @HttpCode(200)
  @SkipAuditCheck('no account may exist for the email; audited when a link is sent')
  async forgot(@Body() dto: ForgotPasswordDto) {
    await this.auth.forgotPassword(dto.email);
    return { ok: true };
  }

  @ApiOperation({ summary: 'Set a new password with the emailed token' })
  @ApiOk(OkResponse)
  @Post('reset-password')
  @Public()
  @Throttle('forgot')
  @HttpCode(200)
  async reset(@Body() dto: ResetPasswordDto) {
    await this.auth.resetPassword(dto.token, dto.newPassword);
    return { ok: true };
  }

  @ApiOperation({ summary: 'Start TOTP setup: secret and QR code' })
  @ApiOk(TotpSetupView)
  @ApiConflictResponse({ description: 'MFA_ALREADY_ENABLED' })
  @Post('mfa/totp/setup')
  @AllowMfaEnrolmentOnly()
  @HttpCode(200)
  setupTotp(@CurrentUser() user: AuthUser) {
    return this.mfa.setupTotp(user);
  }

  @ApiOperation({ summary: 'Confirm TOTP with a code; returns 10 recovery codes once' })
  @ApiOk(RecoveryCodesView)
  @ApiConflictResponse({ description: 'MFA_ALREADY_ENABLED or MFA_SETUP_REQUIRED' })
  @Post('mfa/totp/enable')
  @AllowMfaEnrolmentOnly()
  @HttpCode(200)
  enableTotp(@CurrentUser() user: AuthUser, @Body() dto: MfaCodeDto) {
    return this.mfa.enableTotp(user, dto.code);
  }

  @ApiOperation({ summary: 'Turn TOTP off (password + code)' })
  @ApiOk(OkResponse)
  @ApiConflictResponse({ description: 'MFA_NOT_ENABLED, or MFA_REQUIRED once 2FA is enforced' })
  @Post('mfa/totp/disable')
  @Throttle('password')
  @HttpCode(200)
  async disableTotp(@CurrentUser() user: AuthUser, @Body() dto: DisableTotpDto) {
    await this.mfa.disableTotp(user, dto.password, dto.code);
    return { ok: true };
  }

  @ApiOperation({ summary: 'Replace the recovery codes' })
  @ApiOk(RecoveryCodesView)
  @ApiConflictResponse({ description: 'MFA_NOT_ENABLED' })
  @Post('mfa/recovery-codes')
  @Throttle('password')
  @HttpCode(200)
  recoveryCodes(@CurrentUser() user: AuthUser, @Body() dto: PasswordConfirmDto) {
    return this.mfa.regenerateRecoveryCodes(user, dto.password);
  }
}

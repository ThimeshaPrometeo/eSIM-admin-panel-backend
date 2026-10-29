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
@AnyPrincipal()
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly mfa: MfaService, private readonly sessions: SessionService) {}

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

  @Post('mfa/verify')
  @Public()
  @Throttle('login')
  @HttpCode(200)
  async verifyMfa(@Body() dto: MfaCodeDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const step = (req.cookies as Record<string, string> | undefined)?.[MFA_COOKIE];
    this.sessions.issue(res, await this.auth.verifyMfa(step, dto.code));
    return { ok: true };
  }

  @Post('logout')
  @AllowPasswordChangeOnly()
  @AllowMfaEnrolmentOnly()
  @HttpCode(200)
  async logout(@CurrentUser() user: AuthUser, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(user);
    this.sessions.clear(res);
    return { ok: true };
  }

  @Post('logout-all')
  @HttpCode(200)
  async logoutAll(@CurrentUser() user: AuthUser, @Res({ passthrough: true }) res: Response) {
    await this.auth.logoutAll(user);
    this.sessions.clear(res);
    return { ok: true };
  }

  @Get('me')
  @AllowPasswordChangeOnly()
  @AllowMfaEnrolmentOnly()
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user);
  }

  @Post('change-password')
  @Throttle('password')
  @AllowPasswordChangeOnly()
  @AllowMfaEnrolmentOnly()
  @HttpCode(200)
  async changePassword(@CurrentUser() user: AuthUser, @Body() dto: ChangePasswordDto, @Res({ passthrough: true }) res: Response) {
    this.sessions.issue(res, await this.auth.changePassword(user, dto.currentPassword, dto.newPassword));
    return { ok: true };
  }

  @Post('forgot-password')
  @Public()
  @Throttle('forgot')
  @HttpCode(200)
  @SkipAuditCheck('no account may exist for the email; audited when a link is sent')
  async forgot(@Body() dto: ForgotPasswordDto) {
    await this.auth.forgotPassword(dto.email);
    return { ok: true };
  }

  @Post('reset-password')
  @Public()
  @Throttle('forgot')
  @HttpCode(200)
  async reset(@Body() dto: ResetPasswordDto) {
    await this.auth.resetPassword(dto.token, dto.newPassword);
    return { ok: true };
  }

  @Post('mfa/totp/setup')
  @AllowMfaEnrolmentOnly()
  @HttpCode(200)
  setupTotp(@CurrentUser() user: AuthUser) {
    return this.mfa.setupTotp(user);
  }

  @Post('mfa/totp/enable')
  @AllowMfaEnrolmentOnly()
  @HttpCode(200)
  enableTotp(@CurrentUser() user: AuthUser, @Body() dto: MfaCodeDto) {
    return this.mfa.enableTotp(user, dto.code);
  }

  @Post('mfa/totp/disable')
  @Throttle('password')
  @HttpCode(200)
  async disableTotp(@CurrentUser() user: AuthUser, @Body() dto: DisableTotpDto) {
    await this.mfa.disableTotp(user, dto.password, dto.code);
    return { ok: true };
  }

  @Post('mfa/recovery-codes')
  @Throttle('password')
  @HttpCode(200)
  recoveryCodes(@CurrentUser() user: AuthUser, @Body() dto: PasswordConfirmDto) {
    return this.mfa.regenerateRecoveryCodes(user, dto.password);
  }
}

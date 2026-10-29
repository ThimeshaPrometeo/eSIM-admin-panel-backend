// TOTP enrolment, disable and recovery codes for the signed-in user (D32, D60, D61, D86). Required for every
// account from go-live (MFA_REQUIRED_ENFORCED); passkeys arrive before go-live.
import { Inject, Injectable } from '@nestjs/common';
import QRCode from 'qrcode';
import { APP_ENV } from '../../config/config.module';
import type { AppEnv } from '../../config/env';
import { openFromBytes, sealToBytes } from '../../common/crypto/aes-gcm';
import type { AuthUser } from '../../common/scope/scope.types';
import { ConflictError, ValidationError } from '../../common/utils/errors';
import { AccountStores } from './account-stores.service';
import { verifyPassword } from './password';
import { newRecoveryCodes, newTotpSecret, recoveryCodeHash, totpUri, totpValid } from './totp';

@Injectable()
export class MfaService {
  constructor(private readonly stores: AccountStores, @Inject(APP_ENV) private readonly env: AppEnv) {}

  async setupTotp(user: AuthUser): Promise<{ otpauthUrl: string; qrDataUrl: string; secret: string }> {
    const store = this.stores.forUser(user);
    const acct = await store.load(user.id);
    if (!acct) throw new ConflictError('ACCOUNT_GONE', 'Account not found');
    if (acct.twoFactorEnabled) throw new ConflictError('MFA_ALREADY_ENABLED', 'Two-factor authentication is already on');
    const secret = newTotpSecret();
    await store.setTotp(user.id, sealToBytes(this.env.auth.mfaKeys, secret), false);
    await store.audit(user.id, { action: 'mfa.totp_setup_started' });
    const otpauthUrl = totpUri(acct.username, secret);
    return { otpauthUrl, qrDataUrl: await QRCode.toDataURL(otpauthUrl), secret };
  }

  /** Returns the one-time recovery codes; they are shown once and stored only as hashes (D61). */
  async enableTotp(user: AuthUser, code: string): Promise<{ recoveryCodes: string[] }> {
    const store = this.stores.forUser(user);
    const acct = await store.load(user.id);
    if (!acct) throw new ConflictError('ACCOUNT_GONE', 'Account not found');
    if (acct.twoFactorEnabled) throw new ConflictError('MFA_ALREADY_ENABLED', 'Two-factor authentication is already on');
    if (!acct.twoFactorSecret) throw new ConflictError('MFA_SETUP_REQUIRED', 'Start the setup first');
    const secret = openFromBytes(this.env.auth.mfaKeys, acct.twoFactorSecret);
    if (!(await totpValid(secret, code.trim()))) throw new ValidationError('INVALID_CODE', 'The code is wrong or expired');
    await store.setTotp(user.id, acct.twoFactorSecret, true);
    const codes = newRecoveryCodes();
    await store.replaceRecoveryCodes(user.id, codes.map(recoveryCodeHash));
    await store.audit(user.id, { action: 'mfa.totp_enabled' });
    return { recoveryCodes: codes };
  }

  async disableTotp(user: AuthUser, password: string, code: string): Promise<void> {
    const store = this.stores.forUser(user);
    const acct = await store.load(user.id);
    if (!acct || !acct.twoFactorEnabled || !acct.twoFactorSecret) throw new ConflictError('MFA_NOT_ENABLED', 'Two-factor authentication is off');
    // Passkeys are the only other method and arrive later, so TOTP is always the last method today (D86).
    if (this.env.auth.mfaRequiredEnforced) throw new ConflictError('MFA_REQUIRED', 'Two-factor authentication is required');
    if (!(await verifyPassword(password, acct.passwordHash))) throw new ValidationError('INVALID_PASSWORD', 'The password is wrong');
    if (!(await totpValid(openFromBytes(this.env.auth.mfaKeys, acct.twoFactorSecret), code.trim()))) {
      throw new ValidationError('INVALID_CODE', 'The code is wrong or expired');
    }
    await store.setTotp(user.id, null, false);
    await store.replaceRecoveryCodes(user.id, []);
    await store.audit(user.id, { action: 'mfa.totp_disabled' });
  }

  async regenerateRecoveryCodes(user: AuthUser, password: string): Promise<{ recoveryCodes: string[] }> {
    const store = this.stores.forUser(user);
    const acct = await store.load(user.id);
    if (!acct || !acct.twoFactorEnabled) throw new ConflictError('MFA_NOT_ENABLED', 'Two-factor authentication is off');
    if (!(await verifyPassword(password, acct.passwordHash))) throw new ValidationError('INVALID_PASSWORD', 'The password is wrong');
    const codes = newRecoveryCodes();
    await store.replaceRecoveryCodes(user.id, codes.map(recoveryCodeHash));
    await store.audit(user.id, { action: 'mfa.recovery_codes_regenerated' });
    return { recoveryCodes: codes };
  }
}

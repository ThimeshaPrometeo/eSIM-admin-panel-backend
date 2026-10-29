import { IsEmail, IsString, Length, MaxLength, MinLength } from 'class-validator';
import { PASSWORD_MIN_LENGTH } from '../password';

export class LoginDto {
  @IsString() @Length(1, 190) username!: string; // username or email (no tenant field)
  @IsString() @Length(1, 200) password!: string;
}

export class MfaCodeDto {
  @IsString() @Length(6, 20) code!: string;
}

export class ChangePasswordDto {
  @IsString() @Length(1, 200) currentPassword!: string;
  @IsString() @MinLength(PASSWORD_MIN_LENGTH) @MaxLength(200) newPassword!: string;
}

export class ForgotPasswordDto {
  @IsEmail() @MaxLength(190) email!: string;
}

export class ResetPasswordDto {
  @IsString() @Length(10, 200) token!: string;
  @IsString() @MinLength(PASSWORD_MIN_LENGTH) @MaxLength(200) newPassword!: string;
}

export class DisableTotpDto {
  @IsString() @Length(1, 200) password!: string;
  @IsString() @Length(6, 6) code!: string;
}

export class PasswordConfirmDto {
  @IsString() @Length(1, 200) password!: string;
}

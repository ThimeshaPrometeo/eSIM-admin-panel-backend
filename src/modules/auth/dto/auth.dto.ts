import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, Length, MaxLength, MinLength } from 'class-validator';
import { PASSWORD_MIN_LENGTH } from '../password';

export class LoginDto {
  @ApiProperty({ type: String, minLength: 1, maxLength: 190, example: '{{username}}', description: 'Username or email (no tenant field: the platform directory finds the tenant)' })
  @IsString() @Length(1, 190) username!: string; // username or email (no tenant field)
  @ApiProperty({ type: String, minLength: 1, maxLength: 200, example: '{{password}}' })
  @IsString() @Length(1, 200) password!: string;
}

export class MfaCodeDto {
  @ApiProperty({ type: String, minLength: 6, maxLength: 20, example: '{{totpCode}}', description: '6-digit code from the authenticator app, or a recovery code (xxxxx-xxxxx)' })
  @IsString() @Length(6, 20) code!: string;
}

export class ChangePasswordDto {
  @ApiProperty({ type: String, minLength: 1, maxLength: 200, example: 'Old-password-1' })
  @IsString() @Length(1, 200) currentPassword!: string;
  @ApiProperty({ type: String, minLength: 10, maxLength: 200, example: 'New-password-12', description: 'At least 10 characters' })
  @IsString() @MinLength(PASSWORD_MIN_LENGTH) @MaxLength(200) newPassword!: string;
}

export class ForgotPasswordDto {
  @ApiProperty({ type: String, maxLength: 190, format: 'email', example: 'jane@example.com', description: 'Always answered with 200, whether or not an account exists' })
  @IsEmail() @MaxLength(190) email!: string;
}

export class ResetPasswordDto {
  @ApiProperty({ type: String, minLength: 10, maxLength: 200, example: '1.Zm9vYmFyYmF6cXV4cXV1eA', description: 'The token from the emailed link: <tenantId>.<random> (p.<random> for platform owners)' })
  @IsString() @Length(10, 200) token!: string;
  @ApiProperty({ type: String, minLength: 10, maxLength: 200, example: 'New-password-12', description: 'At least 10 characters' })
  @IsString() @MinLength(PASSWORD_MIN_LENGTH) @MaxLength(200) newPassword!: string;
}

export class DisableTotpDto {
  @ApiProperty({ type: String, minLength: 1, maxLength: 200, example: 'Correct-horse-1' })
  @IsString() @Length(1, 200) password!: string;
  @ApiProperty({ type: String, minLength: 6, maxLength: 6, example: '123456' })
  @IsString() @Length(6, 6) code!: string;
}

export class PasswordConfirmDto {
  @ApiProperty({ type: String, minLength: 1, maxLength: 200, example: 'Correct-horse-1' })
  @IsString() @Length(1, 200) password!: string;
}

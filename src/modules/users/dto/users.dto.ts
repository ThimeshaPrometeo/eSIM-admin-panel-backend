import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsInt, IsOptional, IsString, Length, Matches, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { ListQueryDto } from '../../../common/utils/pagination';

export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,59}$/;
const trimLower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class UsernameField {
  @ApiProperty({ type: String, pattern: '^[a-z0-9][a-z0-9._-]{2,59}$', example: 'jane.doe', description: '3-60 characters a-z 0-9 . _ -, no @; unique across the whole platform (stored lower-case)' })
  @Transform(trimLower) @IsString() @Matches(USERNAME_PATTERN, { message: 'username: 3-60 characters a-z 0-9 . _ -, no @' })
  username!: string;
}

export class CreateUserDto extends UsernameField {
  @ApiProperty({ enum: ['admin', 'staff'] })
  @IsIn(['admin', 'staff']) role!: 'admin' | 'staff';
  @ApiProperty({ type: String, maxLength: 190, format: 'email', example: 'jane@example.com', description: 'Unique across the whole platform' })
  @Transform(trimLower) @IsEmail() @MaxLength(190) email!: string;
  @ApiPropertyOptional({ type: String, maxLength: 150, example: 'Jane Doe' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(150) fullName?: string;
  @ApiPropertyOptional({ type: String, maxLength: 40, example: '+94 77 123 4567' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(40) phone?: string;
  @ApiPropertyOptional({ type: 'integer', minimum: 1, example: 2, description: 'Required for staff' })
  @ValidateIf((o: CreateUserDto) => o.role === 'staff') @IsInt() @Min(1) staffRoleId?: number;
}

export class UpdateUserDto {
  @ApiPropertyOptional({ type: String, maxLength: 150, example: 'Jane Doe' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(150) fullName?: string;
  @ApiPropertyOptional({ type: String, maxLength: 190, format: 'email', example: 'jane@example.com', description: 'Unique across the whole platform' })
  @IsOptional() @Transform(trimLower) @IsEmail() @MaxLength(190) email?: string;
  @ApiPropertyOptional({ type: String, maxLength: 40, example: '+94 77 123 4567' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(40) phone?: string;
  @ApiPropertyOptional({ type: 'integer', minimum: 1, example: 2, description: 'Required for staff' })
  @IsOptional() @IsInt() @Min(1) staffRoleId?: number;
}

export class ChangeUsernameDto extends UsernameField {}

export class SetStatusDto {
  @ApiProperty({ enum: ['active', 'disabled'] })
  @IsIn(['active', 'disabled']) status!: 'active' | 'disabled';
}

export class ReasonDto {
  @ApiProperty({ type: String, minLength: 3, maxLength: 500, example: 'Lost phone', description: 'Stored in the audit log' })
  @Transform(trim) @IsString() @MinLength(3) @MaxLength(500) reason!: string;
}

export class UserListQueryDto extends ListQueryDto {
  @ApiPropertyOptional({ enum: ['admin', 'staff'] })
  @IsOptional() @IsIn(['admin', 'staff']) role?: 'admin' | 'staff';
  @ApiPropertyOptional({ enum: ['active', 'disabled'] })
  @IsOptional() @IsIn(['active', 'disabled']) status?: 'active' | 'disabled';
}

export class OptionalReasonDto {
  @ApiPropertyOptional({ type: String, minLength: 0, maxLength: 500, example: 'Lost phone', description: 'Stored in the audit log' })
  @IsOptional() @Transform(trim) @IsString() @Length(0, 500) reason?: string;
}

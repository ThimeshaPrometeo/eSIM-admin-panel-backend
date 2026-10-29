import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsInt, IsOptional, IsString, Length, Matches, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { ListQueryDto } from '../../../common/utils/pagination';

export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,59}$/;
const trimLower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class UsernameField {
  @Transform(trimLower) @IsString() @Matches(USERNAME_PATTERN, { message: 'username: 3-60 characters a-z 0-9 . _ -, no @' })
  username!: string;
}

export class CreateUserDto extends UsernameField {
  @IsIn(['admin', 'staff']) role!: 'admin' | 'staff';
  @Transform(trimLower) @IsEmail() @MaxLength(190) email!: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(150) fullName?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(40) phone?: string;
  @ValidateIf((o: CreateUserDto) => o.role === 'staff') @IsInt() @Min(1) staffRoleId?: number;
}

export class UpdateUserDto {
  @IsOptional() @Transform(trim) @IsString() @MaxLength(150) fullName?: string;
  @IsOptional() @Transform(trimLower) @IsEmail() @MaxLength(190) email?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(40) phone?: string;
  @IsOptional() @IsInt() @Min(1) staffRoleId?: number;
}

export class ChangeUsernameDto extends UsernameField {}

export class SetStatusDto {
  @IsIn(['active', 'disabled']) status!: 'active' | 'disabled';
}

export class ReasonDto {
  @Transform(trim) @IsString() @MinLength(3) @MaxLength(500) reason!: string;
}

export class UserListQueryDto extends ListQueryDto {
  @IsOptional() @IsIn(['admin', 'staff']) role?: 'admin' | 'staff';
  @IsOptional() @IsIn(['active', 'disabled']) status?: 'active' | 'disabled';
}

export class OptionalReasonDto {
  @IsOptional() @Transform(trim) @IsString() @Length(0, 500) reason?: string;
}

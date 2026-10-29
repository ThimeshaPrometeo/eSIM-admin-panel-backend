import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsEmail, IsIn, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import { ListQueryDto } from '../../../common/utils/pagination';
import { GrantDto } from '../../staff-roles/grants';
import { UsernameField } from '../../users/dto/users.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const trimLower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);

export class CreateAssistantDto extends UsernameField {
  @Transform(trimLower) @IsEmail() @MaxLength(190) email!: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(150) fullName?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(40) phone?: string;
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => GrantDto) permissions!: GrantDto[];
}

export class UpdateAssistantDto {
  @IsOptional() @Transform(trim) @IsString() @MaxLength(150) fullName?: string;
  @IsOptional() @Transform(trimLower) @IsEmail() @MaxLength(190) email?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(40) phone?: string;
}

export class AssistantPermissionsDto {
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => GrantDto) permissions!: GrantDto[];
}

export class AssistantStatusDto {
  @IsIn(['active', 'disabled']) status!: 'active' | 'disabled';
}

export class AssistantListQueryDto extends ListQueryDto {
  @IsOptional() @IsIn(['active', 'disabled']) status?: 'active' | 'disabled';
}

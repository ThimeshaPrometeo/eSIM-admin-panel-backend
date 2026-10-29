import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsOptional, IsString, Length, MaxLength, ValidateNested } from 'class-validator';
import { GrantDto } from '../grants';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateStaffRoleDto {
  @Transform(trim) @IsString() @Length(2, 80) name!: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(255) description?: string;
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => GrantDto) permissions!: GrantDto[];
}

export class UpdateStaffRoleDto {
  @IsOptional() @Transform(trim) @IsString() @Length(2, 80) name?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(255) description?: string;
}

export class ReplaceGrantsDto {
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => GrantDto) permissions!: GrantDto[];
}

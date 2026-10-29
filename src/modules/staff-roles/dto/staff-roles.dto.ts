import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsOptional, IsString, Length, MaxLength, ValidateNested } from 'class-validator';
import { GrantDto } from '../grants';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateStaffRoleDto {
  @ApiProperty({ type: String, minLength: 2, maxLength: 80, example: 'Support' })
  @Transform(trim) @IsString() @Length(2, 80) name!: string;
  @ApiPropertyOptional({ type: String, maxLength: 255, example: 'Front-line support' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(255) description?: string;
  @ApiProperty({ type: [GrantDto], description: 'Grants; must stay within the allowed envelope (400 GRANT_ABOVE_ENVELOPE)' })
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => GrantDto) permissions!: GrantDto[];
}

export class UpdateStaffRoleDto {
  @ApiPropertyOptional({ type: String, minLength: 2, maxLength: 80, example: 'Support' })
  @IsOptional() @Transform(trim) @IsString() @Length(2, 80) name?: string;
  @ApiPropertyOptional({ type: String, maxLength: 255, example: 'Front-line support' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(255) description?: string;
}

export class ReplaceGrantsDto {
  @ApiProperty({ type: [GrantDto], description: 'Grants; must stay within the allowed envelope (400 GRANT_ABOVE_ENVELOPE)' })
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => GrantDto) permissions!: GrantDto[];
}

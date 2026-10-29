import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsEmail, IsIn, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import { ListQueryDto } from '../../../common/utils/pagination';
import { GrantDto } from '../../staff-roles/grants';
import { UsernameField } from '../../users/dto/users.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const trimLower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);

export class CreateAssistantDto extends UsernameField {
  @ApiProperty({ type: String, maxLength: 190, format: 'email', example: 'jane@example.com', description: 'Unique across the whole platform' })
  @Transform(trimLower) @IsEmail() @MaxLength(190) email!: string;
  @ApiPropertyOptional({ type: String, maxLength: 150, example: 'Jane Doe' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(150) fullName?: string;
  @ApiPropertyOptional({ type: String, maxLength: 40, example: '+94 77 123 4567' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(40) phone?: string;
  @ApiProperty({ type: [GrantDto], description: 'Grants; must stay within the allowed envelope (400 GRANT_ABOVE_ENVELOPE)' })
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => GrantDto) permissions!: GrantDto[];
}

export class UpdateAssistantDto {
  @ApiPropertyOptional({ type: String, maxLength: 150, example: 'Jane Doe' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(150) fullName?: string;
  @ApiPropertyOptional({ type: String, maxLength: 190, format: 'email', example: 'jane@example.com', description: 'Unique across the whole platform' })
  @IsOptional() @Transform(trimLower) @IsEmail() @MaxLength(190) email?: string;
  @ApiPropertyOptional({ type: String, maxLength: 40, example: '+94 77 123 4567' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(40) phone?: string;
}

export class AssistantPermissionsDto {
  @ApiProperty({ type: [GrantDto], description: 'Grants; must stay within the allowed envelope (400 GRANT_ABOVE_ENVELOPE)' })
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => GrantDto) permissions!: GrantDto[];
}

export class AssistantStatusDto {
  @ApiProperty({ enum: ['active', 'disabled'] })
  @IsIn(['active', 'disabled']) status!: 'active' | 'disabled';
}

export class AssistantListQueryDto extends ListQueryDto {
  @ApiPropertyOptional({ enum: ['active', 'disabled'] })
  @IsOptional() @IsIn(['active', 'disabled']) status?: 'active' | 'disabled';
}

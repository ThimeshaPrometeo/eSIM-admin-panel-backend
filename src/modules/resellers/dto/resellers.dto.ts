import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import { ListQueryDto } from '../../../common/utils/pagination';
import { UsernameField } from '../../users/dto/users.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const trimLower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);

export class ResellerContactDto {
  @ApiPropertyOptional({ type: String, maxLength: 150, example: 'Jane Doe' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(150) contactName?: string;
  @ApiPropertyOptional({ type: String, maxLength: 190, format: 'email', example: 'billing@acme.example' })
  @IsOptional() @Transform(trimLower) @IsEmail() @MaxLength(190) contactEmail?: string;
  @ApiPropertyOptional({ type: String, maxLength: 40, example: '+94 77 123 4567' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(40) contactPhone?: string;
  @ApiPropertyOptional({ type: String, maxLength: 500, example: '1 Main St, Colombo' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(500) billingAddress?: string;
}

export class UpdateResellerDto extends ResellerContactDto {
  @ApiPropertyOptional({ type: String, minLength: 2, maxLength: 150, example: 'Acme Mobile' })
  @IsOptional() @Transform(trim) @IsString() @Length(2, 150) companyName?: string;
  @ApiPropertyOptional({ type: String, pattern: '^[a-z]{2}$', example: 'lk' })
  @IsOptional() @Transform(trimLower) @Matches(/^[a-z]{2}$/) countryIso2?: string;
  @ApiPropertyOptional({ type: String, maxLength: 60, example: 'VAT-123' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(60) taxId?: string;
  @ApiPropertyOptional({ type: String, maxLength: 5000, example: 'Signed 2026-10' })
  @IsOptional() @IsString() @MaxLength(5000) notes?: string;
}

export class CreateResellerDto extends UsernameField {
  @ApiProperty({ type: String, minLength: 2, maxLength: 150, example: 'Acme Mobile' })
  @Transform(trim) @IsString() @Length(2, 150) companyName!: string;
  @ApiProperty({ type: String, maxLength: 190, format: 'email', example: 'jane@example.com', description: 'Unique across the whole platform' })
  @Transform(trimLower) @IsEmail() @MaxLength(190) email!: string;
  @ApiPropertyOptional({ type: String, maxLength: 150, example: 'Jane Doe' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(150) fullName?: string;
  @ApiPropertyOptional({ type: String, maxLength: 150, example: 'Jane Doe' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(150) contactName?: string;
  @ApiPropertyOptional({ type: String, maxLength: 190, format: 'email', example: 'billing@acme.example' })
  @IsOptional() @Transform(trimLower) @IsEmail() @MaxLength(190) contactEmail?: string;
  @ApiPropertyOptional({ type: String, maxLength: 40, example: '+94 77 123 4567' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(40) contactPhone?: string;
  @ApiPropertyOptional({ type: String, maxLength: 500, example: '1 Main St, Colombo' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(500) billingAddress?: string;
  @ApiPropertyOptional({ type: String, pattern: '^[a-z]{2}$', example: 'lk' })
  @IsOptional() @Transform(trimLower) @Matches(/^[a-z]{2}$/) countryIso2?: string;
  @ApiPropertyOptional({ type: String, maxLength: 60, example: 'VAT-123' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(60) taxId?: string;
  @ApiPropertyOptional({ type: String, maxLength: 5000, example: 'Signed 2026-10' })
  @IsOptional() @IsString() @MaxLength(5000) notes?: string;
}

export class ResellerStatusDto {
  @ApiProperty({ enum: ['active', 'suspended'] })
  @IsIn(['active', 'suspended']) status!: 'active' | 'suspended';
}

export class MarkupDto {
  @ApiProperty({ type: String, pattern: '^\\d{1,4}(\\.\\d{1,2})?$', example: '12.50', description: '0-1000 %, two decimals (D76)' })
  @Matches(/^\d{1,4}(\.\d{1,2})?$/) markupPercent!: string;
  @ApiPropertyOptional({ type: String, maxLength: 500, example: 'Lost phone', description: 'Stored in the audit log' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(500) reason?: string;
}

export class ResellerListQueryDto extends ListQueryDto {
  @ApiPropertyOptional({ enum: ['active', 'suspended'] })
  @IsOptional() @IsIn(['active', 'suspended']) status?: 'active' | 'suspended';
}

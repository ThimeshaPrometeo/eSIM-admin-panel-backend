import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, Length, MaxLength, ValidateNested } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class UpdateTenantDto {
  @ApiPropertyOptional({ type: String, minLength: 2, maxLength: 150, example: 'Support' })
  @IsOptional() @Transform(trim) @IsString() @Length(2, 150) name?: string;
  @ApiPropertyOptional({ enum: ['active', 'suspended'] })
  @IsOptional() @IsIn(['active', 'suspended']) status?: 'active' | 'suspended';
}

export class EnvelopeEntryDto {
  @ApiProperty({ type: String, maxLength: 40, example: 'esims' })
  @IsString() @MaxLength(40) module!: string;
  @ApiProperty({ enum: ['none', 'view', 'manage'] })
  @IsIn(['none', 'view', 'manage']) maxLevel!: 'none' | 'view' | 'manage';
}

export class EnvelopeDto {
  @ApiProperty({ type: [EnvelopeEntryDto], description: 'The complete envelope; modules not listed (or with maxLevel none) are removed' })
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => EnvelopeEntryDto) entries!: EnvelopeEntryDto[];
}

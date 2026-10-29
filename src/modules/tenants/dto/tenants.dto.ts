import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, Length, MaxLength, ValidateNested } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class UpdateTenantDto {
  @IsOptional() @Transform(trim) @IsString() @Length(2, 150) name?: string;
  @IsOptional() @IsIn(['active', 'suspended']) status?: 'active' | 'suspended';
}

export class EnvelopeEntryDto {
  @IsString() @MaxLength(40) module!: string;
  @IsIn(['none', 'view', 'manage']) maxLevel!: 'none' | 'view' | 'manage';
}

export class EnvelopeDto {
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => EnvelopeEntryDto) entries!: EnvelopeEntryDto[];
}

import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import { ListQueryDto } from '../../../common/utils/pagination';
import { UsernameField } from '../../users/dto/users.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const trimLower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);

export class ResellerContactDto {
  @IsOptional() @Transform(trim) @IsString() @MaxLength(150) contactName?: string;
  @IsOptional() @Transform(trimLower) @IsEmail() @MaxLength(190) contactEmail?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(40) contactPhone?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(500) billingAddress?: string;
}

export class UpdateResellerDto extends ResellerContactDto {
  @IsOptional() @Transform(trim) @IsString() @Length(2, 150) companyName?: string;
  @IsOptional() @Transform(trimLower) @Matches(/^[a-z]{2}$/) countryIso2?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(60) taxId?: string;
  @IsOptional() @IsString() @MaxLength(5000) notes?: string;
}

export class CreateResellerDto extends UsernameField {
  @Transform(trim) @IsString() @Length(2, 150) companyName!: string;
  @Transform(trimLower) @IsEmail() @MaxLength(190) email!: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(150) fullName?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(150) contactName?: string;
  @IsOptional() @Transform(trimLower) @IsEmail() @MaxLength(190) contactEmail?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(40) contactPhone?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(500) billingAddress?: string;
  @IsOptional() @Transform(trimLower) @Matches(/^[a-z]{2}$/) countryIso2?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(60) taxId?: string;
  @IsOptional() @IsString() @MaxLength(5000) notes?: string;
}

export class ResellerStatusDto {
  @IsIn(['active', 'suspended']) status!: 'active' | 'suspended';
}

export class MarkupDto {
  @Matches(/^\d{1,4}(\.\d{1,2})?$/) markupPercent!: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(500) reason?: string;
}

export class ResellerListQueryDto extends ListQueryDto {
  @IsOptional() @IsIn(['active', 'suspended']) status?: 'active' | 'suspended';
}

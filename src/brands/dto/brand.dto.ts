import {
  IsEmail,
  IsISO4217CurrencyCode,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  ValidateIf,
} from 'class-validator';
import { Transform } from 'class-transformer';

export class CreateBrandDto {
  @IsNotEmpty()
  @IsString()
  brandName: string;

  @IsOptional()
  @ValidateIf((o) => o.contactEmail !== '' && o.contactEmail !== null)
  @IsEmail()
  contactEmail?: string;

  @IsNotEmpty()
  @IsString()
  phone: string;

  @IsUrl()
  @IsNotEmpty()
  websiteUrl: string;

  @IsNotEmpty()
  @IsString()
  address: string;

  @IsNotEmpty()
  @IsString()
  country: string;

  // ISO 4217 code (e.g. USD, GBP, CAD). Normalized to uppercase and validated
  // so a typo can't break PayPal/EasyPay order creation or USD conversion.
  @IsNotEmpty()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsISO4217CurrencyCode()
  currency: string;

}

export class UpdateBrandDto {
  @IsOptional() @IsString() brandName?: string;
  @IsOptional()
  @ValidateIf((o) => o.contactEmail !== '' && o.contactEmail !== null)
  @IsEmail()
  contactEmail?: string;
  @IsOptional() @IsString() phone?: string;
  @IsOptional() @IsUrl() websiteUrl?: string;
  @IsOptional() @IsString() address?: string;
  @IsOptional() @IsString() country?: string;
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsISO4217CurrencyCode()
  currency?: string;
  @IsOptional() @IsString() brandLogo?: string;
}

import {
  IsEmail,
  IsInt,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';

export class CreateClientDto {
  @IsNotEmpty()
  @IsString()
  firstName: string;

  @IsNotEmpty()
  @IsString()
  lastName: string;

  @IsNotEmpty()
  @IsEmail()
  email: string;

  @IsNotEmpty()
  @IsString()
  phone: string;

  @IsNotEmpty()
  @IsMongoId()
  brandId: string;
}

export class AssignClientDto {
  @IsNotEmpty()
  @IsMongoId()
  assignedTo: string;
}

/**
 * Query for the Clients-page account stat cards (New Accounts / Accounts Value /
 * Remaining Payments). All optional: teamId omitted = All Teams; month/year
 * omitted = current month/year.
 */
export class AccountStatsQueryDto {
  @IsOptional()
  @IsMongoId()
  teamId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  month?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(2000)
  year?: number;
}

export class UpdateClientDto {
  @IsString()
  @IsOptional()
  firstName?: string;

  @IsString()
  @IsOptional()
  lastName?: string;

  @IsEmail()
  @IsOptional()
  email?: string;

  @IsString()
  @IsOptional()
  phone?: string;

  @IsMongoId()
  @IsOptional()
  brandId?: string;
}

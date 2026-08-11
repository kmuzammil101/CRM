import {
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Min,
} from 'class-validator';

export class CreateBudgetDto {
  @IsMongoId()
  brandId: string;

  /** Format: YYYY-MM */
  @IsString()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month must be in YYYY-MM format' })
  month: string;

  @IsNumber()
  @Min(0)
  assignedAmount: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  chargeAmount?: number;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class UpdateBudgetDto {
  @IsOptional()
  @IsNumber()
  @Min(0)
  assignedAmount?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  chargeAmount?: number;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class UpdateUsageDto {
  @IsNumber()
  @Min(0)
  usedAmount: number;
}

export class QueryBudgetsDto {
  @IsOptional()
  @IsMongoId()
  brandId?: string;

  /** Filter by full month: YYYY-MM */
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month must be in YYYY-MM format' })
  month?: string;

  /** Filter all months of a year: YYYY */
  @IsOptional()
  @Matches(/^\d{4}$/, { message: 'year must be in YYYY format' })
  year?: string;

  @IsOptional()
  page?: number;

  @IsOptional()
  limit?: number;
}

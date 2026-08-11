import {
  IsIn,
  IsMongoId,
  IsNumber,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';
import { SplitMode } from '../schemas/commission-split.schema';

export class CreateCommissionSplitDto {
  @IsMongoId()
  invoiceId: string;

  /** Rep A is auto = invoice creator; only Rep B is chosen. */
  @IsMongoId()
  repB: string;

  @IsIn([SplitMode.PERCENTAGE, SplitMode.FIXED])
  mode: SplitMode;

  /** Percent (0–100) when mode=percentage, else USD amount when mode=fixed. */
  @IsNumber()
  @Min(0)
  repAShare: number;

  @IsNumber()
  @Min(0)
  repBShare: number;
}

export class UpdateCommissionSplitDto {
  @IsOptional()
  @IsMongoId()
  repB?: string;

  @IsOptional()
  @IsIn([SplitMode.PERCENTAGE, SplitMode.FIXED])
  mode?: SplitMode;

  @IsOptional()
  @IsNumber()
  @Min(0)
  repAShare?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  repBShare?: number;
}

export class QueryCommissionSplitsDto {
  @IsOptional()
  @IsString()
  page?: string;

  @IsOptional()
  @IsString()
  limit?: string;

  @IsOptional()
  @IsMongoId()
  invoiceId?: string;

  /** Filter to splits where this user is repA or repB (by id). */
  @IsOptional()
  @IsMongoId()
  repId?: string;

  /** Substring match on the invoice number, e.g. "INV-9872" or "9872". */
  @IsOptional()
  @IsString()
  search?: string;

  /** Substring match on either rep's name (repA or repB). */
  @IsOptional()
  @IsString()
  repName?: string;
}

export class EligibleInvoicesQueryDto {
  @IsOptional()
  @IsString()
  page?: string;

  @IsOptional()
  @IsString()
  limit?: string;

  /** Matches invoiceNumber (and is applied client-side friendly). */
  @IsOptional()
  @IsString()
  search?: string;
}

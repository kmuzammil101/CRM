import {
  IsIn,
  IsMongoId,
  IsNumber,
  IsOptional,
  Matches,
  Min,
  ValidateIf,
} from 'class-validator';
import { DeductionMode } from '../schemas/dispute.constants';
import { SplitMode } from '../../commission-splits/schemas/commission-split.schema';

/**
 * Applies the money deduction after a refund is REFUNDED / a chargeback is LOST.
 * `full` pulls the whole amount from the invoice creator (repA). `split` divides
 * it between repA and repB (percentage or fixed USD, like a commission split).
 * `invoiceId` is required only for client-target chargebacks (admin picks which
 * of the client's paid invoices to charge).
 */
export class ApplyDeductionDto {
  @IsIn([DeductionMode.FULL, DeductionMode.SPLIT])
  mode: DeductionMode;

  /** Required for client-target chargebacks; ignored otherwise. */
  @IsOptional()
  @IsMongoId()
  invoiceId?: string;

  @ValidateIf((o) => o.mode === DeductionMode.SPLIT)
  @IsMongoId()
  repB?: string;

  @ValidateIf((o) => o.mode === DeductionMode.SPLIT)
  @IsIn([SplitMode.PERCENTAGE, SplitMode.FIXED])
  splitMode?: SplitMode;

  @ValidateIf((o) => o.mode === DeductionMode.SPLIT)
  @IsNumber()
  @Min(0)
  repAShare?: number;

  @ValidateIf((o) => o.mode === DeductionMode.SPLIT)
  @IsNumber()
  @Min(0)
  repBShare?: number;
}

export class QueryDisputesDto {
  @IsOptional()
  page?: string;

  @IsOptional()
  limit?: string;

  @IsOptional()
  status?: string;

  @IsOptional()
  @IsMongoId()
  invoiceId?: string;

  /** Substring match on invoice number. */
  @IsOptional()
  search?: string;

  /** Substring match on a rep's name (creator or deduction reps). */
  @IsOptional()
  repName?: string;

  /**
   * Month-wise filter, format "YYYY-MM" (e.g. "2026-06"). Filters by the date
   * the refund/chargeback was filed (createdAt). Applies to every role.
   */
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, {
    message: 'month must be in YYYY-MM format (e.g. 2026-06)',
  })
  month?: string;
}

import {
  IsIn,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  ValidateIf,
} from 'class-validator';
import {
  OTHER_REASON,
  REFUND_REASONS,
  RefundStatus,
} from '../schemas/dispute.constants';

export class CreateRefundDto {
  @IsMongoId()
  invoiceId: string;

  @IsNumber()
  @IsPositive()
  amount: number;

  @IsIn(REFUND_REASONS as unknown as string[])
  reason: string;

  /** Required when reason is "Other". */
  @ValidateIf((o) => o.reason === OTHER_REASON)
  @IsNotEmpty()
  @IsString()
  notes?: string;
}

export class UpdateRefundStatusDto {
  /** Billing may only move an INITIATED refund to refunded or rejected. */
  @IsIn([RefundStatus.REFUNDED, RefundStatus.REJECTED])
  status: RefundStatus;
}

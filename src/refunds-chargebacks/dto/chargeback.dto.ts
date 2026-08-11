import {
  IsIn,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsPositive,
  IsString,
  ValidateIf,
} from 'class-validator';
import {
  CHARGEBACK_REASONS,
  ChargebackStatus,
  ChargebackTarget,
  OTHER_REASON,
} from '../schemas/dispute.constants';

export class CreateChargebackDto {
  @IsIn([ChargebackTarget.INVOICE, ChargebackTarget.CLIENT])
  target: ChargebackTarget;

  /** Required when target = invoice. */
  @ValidateIf((o) => o.target === ChargebackTarget.INVOICE)
  @IsMongoId()
  invoiceId?: string;

  /** Required when target = client. */
  @ValidateIf((o) => o.target === ChargebackTarget.CLIENT)
  @IsMongoId()
  clientId?: string;

  @IsNumber()
  @IsPositive()
  amount: number;

  @IsIn(CHARGEBACK_REASONS as unknown as string[])
  reason: string;

  @ValidateIf((o) => o.reason === OTHER_REASON)
  @IsNotEmpty()
  @IsString()
  notes?: string;
}

export class UpdateChargebackStatusDto {
  /** Billing may only resolve a SUBMITTED chargeback to won or lost. */
  @IsIn([ChargebackStatus.WON, ChargebackStatus.LOST])
  status: ChargebackStatus;
}

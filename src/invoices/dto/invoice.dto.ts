import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsISO4217CurrencyCode,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  Min,
  Max,
  MaxLength,
  ValidateIf,
  ValidateNested,
  ArrayMinSize,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';

// Canonical enum lives in common/ so brands + invoices share one source of truth.
export { PaymentProvider } from '../../common/enums/payment-provider.enum';
import { PaymentProvider } from '../../common/enums/payment-provider.enum';

// ─── Nested DTO ───────────────────────────────────────────────────────────────

export class ServiceItemDto {
  @IsOptional()
  @IsString()
  description?: string;

  @IsNotEmpty()
  @IsNumber()
  @Min(0)
  rate: number;

  @IsNotEmpty()
  @IsNumber()
  @Min(1)
  quantity: number;
}

// ─── Create Invoice DTO ───────────────────────────────────────────────────────

export class CreateInvoiceDto {
  @IsNotEmpty()
  @IsMongoId()
  clientId: string;

  @IsNotEmpty()
  @IsMongoId()
  brandId: string;

  /**
   * Currency to bill this invoice in (ISO 4217, e.g. 'USD', 'GBP', 'CAD').
   * Optional — if omitted, the brand's configured currency is used.
   * Normalized to uppercase and validated so it can't break order creation.
   */
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsISO4217CurrencyCode()
  currency?: string;

  /**
   * Date the invoice was issued.
   * Accepts an ISO-8601 date string (e.g. "2024-05-01").
   */
  @IsNotEmpty()
  @IsDateString()
  dateOfIssue: string;

  /**
   * Payment due date.
   * Must be a valid ISO-8601 date string.
   */
  @IsNotEmpty()
  @IsDateString()
  dueDate: string;

  /**
   * At least one service line-item is required.
   */
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ServiceItemDto)
  services: ServiceItemDto[];

  /**
   * Discount percentage (e.g. 10 for 10%) applied to the computed subtotal.
   * Defaults to 0.
   */
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  discount?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  tax?: number;

  @IsOptional()
  @IsBoolean()
  isPartialPayment?: boolean;

  /**
   * If isPartialPayment is true, specify the exact amount to charge immediately.
   */
  @ValidateIf((o) => o.isPartialPayment === true)
  @IsNotEmpty()
  @IsNumber()
  @Min(0.01)
  partialAmount?: number;

  /**
   * Payment provider to use for this invoice.
   * Defaults to 'paypal' if not specified.
   */
  @IsOptional()
  @IsEnum(PaymentProvider)
  type?: PaymentProvider;

  @IsOptional()
  @IsString()
  termsAndCondition?: string;

  @IsOptional()
  @IsString()
  termsText?: string;

  @IsOptional()
  @IsString()
  termsUrl?: string;

  @IsOptional()
  @IsString()
  notes?: string;
}

// ─── Pay Invoice DTO ──────────────────────────────────────────────────────────

export class PayInvoiceDto {
  /**
   * If partial payment is allowed, frontend can send the exact amount they want to pay.
   * If not provided, it assumes the remaining balance.
   */
  @IsOptional()
  @IsNumber()
  @Min(0.01)
  amount?: number;

  /**
   * Payment provider to use for generating the payment link.
   * Defaults to 'paypal' if not specified.
   */
  @IsOptional()
  @IsEnum(PaymentProvider)
  type?: PaymentProvider;
}

// ─── Update Invoice DTO ───────────────────────────────────────────────────────

export class UpdateInvoiceDto {
  @IsOptional()
  @IsMongoId()
  clientId?: string;

  @IsOptional()
  @IsMongoId()
  brandId?: string;

  /**
   * Change the billing currency (ISO 4217). Same normalization/validation as
   * create. Only allowed before any payment has been made on the invoice.
   */
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsISO4217CurrencyCode()
  currency?: string;

  @IsOptional()
  @IsDateString()
  dateOfIssue?: string;

  @IsOptional()
  @IsDateString()
  dueDate?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ServiceItemDto)
  services?: ServiceItemDto[];

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  discount?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  tax?: number;

  @IsOptional()
  @IsBoolean()
  isPartialPayment?: boolean;

  @ValidateIf((o) => o.isPartialPayment === true)
  @IsNotEmpty()
  @IsNumber()
  @Min(0.01)
  partialAmount?: number;

  @IsOptional()
  @IsEnum(PaymentProvider)
  type?: PaymentProvider;

  @IsOptional()
  @IsString()
  termsAndCondition?: string;

  @IsOptional()
  @IsString()
  termsText?: string;

  @IsOptional()
  @IsString()
  termsUrl?: string;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class UpdateInvoiceStatusDto {
  @IsNotEmpty()
  @IsEnum([
    'draft',
    'sent',
    'paid',
    'partially_paid',
    'overdue',
    'cancelled',
    'failed',
  ])
  status: string;

  /**
   * Optional reference for a MANUAL "mark as paid". When the biller has a real
   * transaction/reference number they can pass it here and it's stored verbatim.
   * When omitted (e.g. the "no transaction id" checkbox), the system falls back
   * to the auto-generated `manual-<timestamp>` id, exactly as before.
   * Only used when status = 'paid'.
   */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(100)
  transactionId?: string;
}

/**
 * Query for the invoices Excel export. Dates are ISO `YYYY-MM-DD`; `to` is
 * inclusive (expanded to end-of-day by the service). Both omitted → current month.
 */
export class ExportInvoicesQueryDto {
  @IsOptional()
  @IsDateString({ strict: false }, { message: 'from must be an ISO date (YYYY-MM-DD)' })
  from?: string;

  @IsOptional()
  @IsDateString({ strict: false }, { message: 'to must be an ISO date (YYYY-MM-DD)' })
  to?: string;
}

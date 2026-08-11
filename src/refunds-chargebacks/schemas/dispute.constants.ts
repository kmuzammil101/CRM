import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Types } from 'mongoose';

// ─── Statuses ───────────────────────────────────────────────────────────────

export enum RefundStatus {
  INITIATED = 'initiated', // Admin/SubAdmin created it
  REFUNDED = 'refunded', // Billing approved → deduction unlocked
  REJECTED = 'rejected', // Billing declined → closed, no money moved
  SETTLED = 'settled', // Admin applied the money deduction
}

export enum ChargebackStatus {
  INITIATED = 'initiated', // Billing created it; Admin can deduct + upload docs
  SUBMITTED = 'submitted', // Admin uploaded docs + submitted to Billing
  WON = 'won',             // Bank sided with us → auto-reverts deduction if any → SETTLED
  LOST = 'lost',           // We lost → if deducted → SETTLED; else notify Admin to deduct
  SETTLED = 'settled',     // Final: deduction applied (and possibly reverted if won)
}

export enum DeductionMode {
  FULL = 'full', // whole amount from the invoice creator (repA)
  SPLIT = 'split', // between repA and repB
}

export enum ChargebackTarget {
  INVOICE = 'invoice',
  CLIENT = 'client',
}

// ─── Reason lists (validated with @IsIn; OTHER requires notes) ───────────────

export const OTHER_REASON = 'Other';

export const REFUND_REASONS = [
  'Quality Issues',
  'Deadline Issues',
  'Instructions Missed',
  'Communication Issues',
  'Incorrect Sale',
  'Unauthorized Charge',
  'Billing Descriptor',
  'Budget Constraints',
  'Unrealistic Expectations',
  'Payment Issues',
  'Change of Mind',
  'Information Gathering',
  'Against Our Ethical Policies',
  'Company Legitimacy Concern',
  "Can't Deliver",
  'Third-party Concerns',
  'Pending RF Installment',
  'Duplicate Payment',
  'Client MIA Despite Followup',
  'Partial Refund',
  OTHER_REASON,
] as const;

export const CHARGEBACK_REASONS = [
  'Fraudulent',
  'Services Unacceptable',
  'Services Not Received',
  'Credit Not Processed',
  'Unauthorized Transaction',
  'Not as described',
  'General',
  OTHER_REASON,
] as const;

// ─── Embedded deduction snapshot (set when SETTLED) ──────────────────────────

/**
 * Records how the refunded/charged-back money was pulled from reps. `repA` is
 * always the target invoice's creator. In split mode `repB` shares the hit.
 * Amounts are USD; percentages are canonical (sum 100).
 */
@Schema({ _id: false })
export class Deduction {
  /** The invoice the money was pulled from (for client-target chargebacks this is chosen at deduct time). */
  @Prop({ type: Types.ObjectId, ref: 'Invoice', required: true })
  invoiceId: Types.ObjectId;

  @Prop({ required: true, enum: DeductionMode })
  mode: DeductionMode;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  repA: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  repB: Types.ObjectId | null;

  @Prop({ required: true, min: 0 })
  repAPercent: number;

  @Prop({ required: true, min: 0 })
  repBPercent: number;

  @Prop({ required: true, min: 0 })
  repAAmountUsd: number;

  @Prop({ required: true, min: 0 })
  repBAmountUsd: number;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  appliedBy: Types.ObjectId;

  @Prop({ type: Date, default: Date.now })
  appliedAt: Date;
}

export const DeductionSchema = SchemaFactory.createForClass(Deduction);

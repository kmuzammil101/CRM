import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { Deduction, DeductionSchema, RefundStatus } from './dispute.constants';

export type RefundDocument = HydratedDocument<Refund>;

/**
 * A refund against a PAID invoice. Admin/SubAdmin initiate; Billing marks it
 * REFUNDED (or REJECTED); then Admin/SubAdmin apply the money deduction, which
 * records the `deduction` snapshot and moves the record to SETTLED.
 */
@Schema({ timestamps: true })
export class Refund {
  @Prop({ type: Types.ObjectId, ref: 'Invoice', required: true })
  invoiceId: Types.ObjectId;

  /** USD amount to refund (must be > 0 and ≤ the invoice's received USD). */
  @Prop({ required: true, min: 0 })
  amount: number;

  @Prop({ required: true })
  reason: string;

  @Prop({ trim: true, default: null })
  notes: string | null;

  @Prop({ required: true, enum: RefundStatus, default: RefundStatus.INITIATED })
  status: RefundStatus;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  initiatedBy: Types.ObjectId;

  /** Billing user who set REFUNDED/REJECTED. */
  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  statusBy: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  statusAt: Date | null;

  /** Set once the money deduction is applied (status → SETTLED). */
  @Prop({ type: DeductionSchema, default: null })
  deduction: Deduction | null;

  @Prop({ default: false })
  isDeleted: boolean;

  @Prop({ type: Date, default: null })
  deletedAt: Date | null;
}

export const RefundSchema = SchemaFactory.createForClass(Refund);

RefundSchema.index({ invoiceId: 1, isDeleted: 1 });
RefundSchema.index({ status: 1, isDeleted: 1, createdAt: -1 });

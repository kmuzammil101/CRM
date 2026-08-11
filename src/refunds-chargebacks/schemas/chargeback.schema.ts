import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import {
  ChargebackStatus,
  ChargebackTarget,
  Deduction,
  DeductionSchema,
} from './dispute.constants';

export type ChargebackDocument = HydratedDocument<Chargeback>;

@Schema({ _id: false })
export class ChargebackDocumentFile {
  @Prop({ required: true })
  path: string;

  @Prop({ required: true })
  originalName: string;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  uploadedBy: Types.ObjectId;

  @Prop({ type: Date, default: Date.now })
  uploadedAt: Date;
}
export const ChargebackDocumentFileSchema = SchemaFactory.createForClass(
  ChargebackDocumentFile,
);

/**
 * A chargeback filed against an invoice OR a client. Billing initiates;
 * Admin/SubAdmin upload documents + submit; Billing resolves WON/LOST; then on
 * LOST, Admin/SubAdmin apply the money deduction (choosing the invoice for
 * client-target cases) → SETTLED.
 */
@Schema({ timestamps: true })
export class Chargeback {
  @Prop({ required: true, enum: ChargebackTarget })
  target: ChargebackTarget;

  /** Set for invoice-target immediately; for client-target, chosen at deduct time. */
  @Prop({ type: Types.ObjectId, ref: 'Invoice', default: null })
  invoiceId: Types.ObjectId | null;

  /** Set for client-target. */
  @Prop({ type: Types.ObjectId, ref: 'Client', default: null })
  clientId: Types.ObjectId | null;

  @Prop({ required: true, min: 0 })
  amount: number;

  @Prop({ required: true })
  reason: string;

  @Prop({ trim: true, default: null })
  notes: string | null;

  @Prop({
    required: true,
    enum: ChargebackStatus,
    default: ChargebackStatus.INITIATED,
  })
  status: ChargebackStatus;

  /** Billing user who initiated. */
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  initiatedBy: Types.ObjectId;

  @Prop({ type: [ChargebackDocumentFileSchema], default: [] })
  documents: ChargebackDocumentFile[];

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  submittedBy: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  submittedAt: Date | null;

  /** Billing user who set WON/LOST. */
  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  statusBy: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  statusAt: Date | null;

  @Prop({ type: DeductionSchema, default: null })
  deduction: Deduction | null;

  @Prop({ default: false })
  isDeleted: boolean;

  @Prop({ type: Date, default: null })
  deletedAt: Date | null;

  /** True when a WON chargeback's deduction was auto-reverted (prevents double-revert). */
  @Prop({ default: false })
  deductionReverted: boolean;
}

export const ChargebackSchema = SchemaFactory.createForClass(Chargeback);

ChargebackSchema.index({ invoiceId: 1, isDeleted: 1 });
ChargebackSchema.index({ clientId: 1, isDeleted: 1 });
ChargebackSchema.index({ status: 1, isDeleted: 1, createdAt: -1 });

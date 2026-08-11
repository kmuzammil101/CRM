import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type PaymentLogDocument = HydratedDocument<PaymentLog>;

/**
 * Persistent audit trail of payment-lifecycle events (PayPal webhooks, captures,
 * and reconciliation outcomes). Mirrors what's logged to stdout so the history
 * survives process restarts and is queryable.
 */
@Schema({ timestamps: true })
export class PaymentLog {
  /** 'info' | 'warn' | 'error' */
  @Prop({ required: true })
  level: string;

  /** Machine-readable event key, e.g. 'webhook.received', 'reconcile.captured' */
  @Prop({ required: true })
  event: string;

  @Prop()
  message: string;

  @Prop({ type: Types.ObjectId, ref: 'Invoice', default: null })
  invoiceId: Types.ObjectId | null;

  @Prop({ default: null })
  paypalOrderId: string | null;

  @Prop({ default: null })
  transactionId: string | null;

  /** Free-form extra context (amount, status, PayPal error payload, etc.) */
  @Prop({ type: Object, default: null })
  meta: Record<string, any> | null;
}

export const PaymentLogSchema = SchemaFactory.createForClass(PaymentLog);

// Auto-purge entries after 180 days to keep the collection bounded.
PaymentLogSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: 180 * 24 * 60 * 60 },
);
PaymentLogSchema.index({ invoiceId: 1, createdAt: -1 });
PaymentLogSchema.index({ paypalOrderId: 1 });

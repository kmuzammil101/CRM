import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export enum NotificationType {
  INVOICE_PAYMENT = 'invoice_payment',
  LEAD_ASSIGNED = 'lead_assigned',
  LEADS_BULK_ASSIGNED = 'leads_bulk_assigned',
  BROADCAST = 'broadcast',
  REFUND = 'refund',
  CHARGEBACK = 'chargeback',
  COMMISSION_SPLIT = 'commission_split',
}

export type NotificationDocument = HydratedDocument<Notification>;

/**
 * One row per recipient per notification. This is the persistent in-app feed
 * that backs the GET/read/read-all endpoints. FCM push is fired separately and
 * is best-effort; this collection is the source of truth for the bell/feed.
 */
@Schema({ timestamps: true })
export class Notification {
  /** The user who should see this notification. */
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  recipient: Types.ObjectId;

  @Prop({ required: true })
  title: string;

  @Prop({ required: true })
  body: string;

  @Prop({ required: true, enum: NotificationType })
  type: NotificationType;

  /** Extra context for deep-linking (invoiceId, leadId, etc.). */
  @Prop({ type: Object, default: null })
  data: Record<string, string> | null;

  @Prop({ default: false })
  read: boolean;

  @Prop({ type: Date, default: null })
  readAt: Date | null;

  /** For broadcasts: the admin who sent it (null for system notifications). */
  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  sentBy: Types.ObjectId | null;

  @Prop({ default: false })
  isDeleted: boolean;

  @Prop({ type: Date, default: null })
  deletedAt: Date | null;
}

export const NotificationSchema = SchemaFactory.createForClass(Notification);

// Fast "my notifications, newest first" and unread-count lookups.
NotificationSchema.index({ recipient: 1, isDeleted: 1, createdAt: -1 });
NotificationSchema.index({ recipient: 1, read: 1, isDeleted: 1 });

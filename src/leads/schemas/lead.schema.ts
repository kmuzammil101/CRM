import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export enum LeadSource {
  GOOGLE = 'google',
  META = 'meta',
  WEBSITE = 'website',
  SEO = 'seo',
  BING = 'bing'
}

/** System statuses (set by PPC/Admin) */
export enum LeadStatus {
  NEW = 'new',
  ASSIGN_TO_LEAD = 'assign_to_lead',
  ASSIGNED = 'assigned',
  OVERDUE = 'overdue',
  SUBMITTED = 'submitted',
  /** CRM statuses — set by frontsell users after assignment */
  PAID = 'paid',
  SCHEDULE = 'schedule',
  NO_CONTACT = 'noContact',
  CONTACT_LOST = 'contactLost',
  NOT_INTERESTED = 'notInterested',
  INVALID = 'invalid',
  CONTACT_INITIATED = 'contactInitiated',
  DUPLICATE = 'duplicate',
  IN_CONTACT = 'inContact',
  STRONG_FOLLOWUP = 'strongFollowup',
  LOST = 'lost',
  ON_HOLD = 'onHold',
  UNCONTACTED = 'unContacted',
  OPEN_FOR_ALL = 'openForAll',
  CONNECTED = 'connected',
  NOT_CONNECTED = 'notConnected',
  REFUNDED = 'refunded',
  UNABLE_TO_CATER = 'unableToCater',
  INFORMATION_ONLY = 'informationOnly',
  EMAIL_ONLY = 'emailOnly',
  STATUS_UNKNOWN = 'statusUnknown',
  INCORRECT_NO_EMAIL_ONLY = 'incorrectNoEmailOnly',
  LANGUAGE_BARRIER = 'languageBarrier',
  FAKE_LEAD = 'fakeLead',
}

/** Statuses that only frontsell users can set */
export const FRONTSELL_STATUSES: LeadStatus[] = [
  LeadStatus.PAID,
  LeadStatus.SCHEDULE,
  LeadStatus.NO_CONTACT,
  LeadStatus.CONTACT_LOST,
  LeadStatus.NOT_INTERESTED,
  LeadStatus.INVALID,
  LeadStatus.CONTACT_INITIATED,
  LeadStatus.DUPLICATE,
  LeadStatus.IN_CONTACT,
  LeadStatus.STRONG_FOLLOWUP,
  LeadStatus.LOST,
  LeadStatus.ON_HOLD,
  LeadStatus.UNCONTACTED,
  LeadStatus.OPEN_FOR_ALL,
  LeadStatus.CONNECTED,
  LeadStatus.NOT_CONNECTED,
  LeadStatus.REFUNDED,
  LeadStatus.UNABLE_TO_CATER,
  LeadStatus.INFORMATION_ONLY,
  LeadStatus.EMAIL_ONLY,
  LeadStatus.STATUS_UNKNOWN,
  LeadStatus.INCORRECT_NO_EMAIL_ONLY,
  LeadStatus.LANGUAGE_BARRIER,
  LeadStatus.FAKE_LEAD,
];

export type LeadDocument = HydratedDocument<Lead>;

@Schema({ _id: false })
export class StatusHistoryEntry {
  @Prop({ required: true, enum: LeadStatus })
  status: LeadStatus;

  @Prop({ required: true, trim: true })
  comment: string;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  changedBy: Types.ObjectId;

  @Prop({ required: true })
  changedAt: Date;
}

export const StatusHistoryEntrySchema = SchemaFactory.createForClass(StatusHistoryEntry);

@Schema({ timestamps: true })
export class Lead {
  @Prop({ required: true, trim: true })
  fullName: string;

  @Prop({ required: true })
  phone: string;

  @Prop({ required: true, lowercase: true, trim: true })
  email: string;

  @Prop({ type: Types.ObjectId, ref: 'Brand', required: true, index: true })
  brandId: Types.ObjectId;

  @Prop({ required: true, enum: LeadSource, index: true })
  source: LeadSource;

  @Prop({ trim: true })
  serviceArea?: string;

  @Prop({ trim: true })
  country?: string;

  @Prop({ trim: true })
  state?: string;

  @Prop({ trim: true })
  city?: string;

  @Prop({ trim: true })
  message?: string;

  @Prop({ required: true, enum: LeadStatus, default: LeadStatus.NEW, index: true })
  status: LeadStatus;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  assignedTo?: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  createdBy: Types.ObjectId;

  @Prop({ default: null })
  followUpDate?: Date | null;

  @Prop({ default: null })
  assignedAt?: Date | null;

  @Prop({ default: 0 })
  revenue: number;

  @Prop({ type: [StatusHistoryEntrySchema], default: [] })
  statusHistory: StatusHistoryEntry[];

  @Prop({ default: false })
  isDeleted: boolean;

  @Prop()
  deletedAt?: Date;
}

export const LeadSchema = SchemaFactory.createForClass(Lead);

LeadSchema.index({ createdBy: 1, status: 1 });
LeadSchema.index({ brandId: 1, source: 1 });
LeadSchema.index({ createdAt: -1 });

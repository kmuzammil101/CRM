import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export enum TeamMonthStatus {
  OPEN = 'open',
  CLOSED = 'closed',
}

/** Per-member target assigned for this period (snapshotted at open time) */
@Schema({ _id: false })
export class UserTargetEntry {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  userId: Types.ObjectId;

  @Prop({ required: true, min: 0 })
  amount: number;
}

export const UserTargetEntrySchema =
  SchemaFactory.createForClass(UserTargetEntry);

/** Per-member result snapshotted when the month is closed */
@Schema({ _id: false })
export class UserResultEntry {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  userId: Types.ObjectId;

  @Prop()
  name?: string;

  @Prop({ required: true, min: 0 })
  target: number;

  @Prop({ required: true, min: 0 })
  revenue: number;

  @Prop({ required: true })
  achievedPercentage: number;

  @Prop({ required: true })
  targetAchieved: boolean;
}

export const UserResultEntrySchema =
  SchemaFactory.createForClass(UserResultEntry);

export type TeamMonthDocument = HydratedDocument<TeamMonth>;

/**
 * A flexible "month" for a team. Unlike a calendar month, the Admin decides
 * when it closes — e.g. May runs 1 May → 10 June so late sales still count
 * toward May's target. Periods are continuous: the next one starts the day
 * after the previous one is closed.
 */
@Schema({ timestamps: true })
export class TeamMonth {
  @Prop({ type: Types.ObjectId, ref: 'Team', required: true, index: true })
  teamId: Types.ObjectId;

  /** The month this period counts as, e.g. "2026-05" */
  @Prop({ required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ })
  label: string;

  @Prop({ required: true })
  startDate: Date;

  /** Null while the period is open — set to the close date (end of day) */
  @Prop({ type: Date, default: null })
  endDate: Date | null;

  @Prop({ required: true, enum: TeamMonthStatus, default: TeamMonthStatus.OPEN })
  status: TeamMonthStatus;

  @Prop({ required: true, min: 0 })
  teamTarget: number;

  @Prop({ type: [UserTargetEntrySchema], default: [] })
  userTargets: UserTargetEntry[];

  // ── Close snapshot (immutable history of how the month ended) ─────────────

  @Prop({ type: Number, default: null })
  teamRevenue: number | null;

  @Prop({ type: [UserResultEntrySchema], default: [] })
  userResults: UserResultEntry[];

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  closedBy: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  closedAt: Date | null;

  @Prop({ default: false })
  isDeleted: boolean;

  @Prop({ type: Date, default: null })
  deletedAt: Date | null;
}

export const TeamMonthSchema = SchemaFactory.createForClass(TeamMonth);

// One period per team per month label
TeamMonthSchema.index(
  { teamId: 1, label: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);
TeamMonthSchema.index({ teamId: 1, status: 1 });
TeamMonthSchema.index({ teamId: 1, startDate: -1 });

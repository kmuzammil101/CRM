import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

/** Which leaderboard(s) an announcement is broadcast to. */
export enum AnnouncementBoard {
  FRONTSELL = 'frontsell',
  UPSELL = 'upsell',
  BOTH = 'both',
}

export type AnnouncementDocument = HydratedDocument<Announcement>;

/**
 * History of announcements pushed to the live leaderboards. The real-time
 * emit (socket) is best-effort; this collection is the source of truth so the
 * boards can re-fetch recent announcements on (re)connect.
 */
@Schema({ timestamps: true })
export class Announcement {
  @Prop({ required: true })
  title: string;

  @Prop({ required: true })
  message: string;

  @Prop({ required: true, enum: AnnouncementBoard })
  board: AnnouncementBoard;

  /** The admin who sent it (null for system announcements). */
  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  sentBy: Types.ObjectId | null;

  @Prop({ default: false })
  isDeleted: boolean;

  @Prop({ type: Date, default: null })
  deletedAt: Date | null;
}

export const AnnouncementSchema = SchemaFactory.createForClass(Announcement);

// Fast "recent announcements per board, newest first" lookups.
AnnouncementSchema.index({ board: 1, isDeleted: 1, createdAt: -1 });

import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { User } from '../../users/schemas/user.schema';

export type TeamDocument = HydratedDocument<Team>;

@Schema({ timestamps: true })
export class Team {
  @Prop({ required: true, unique: true })
  teamName: string;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  assignTeamLead: User;

  @Prop({ required: true })
  target: number;

  @Prop({ required: true })
  startDate: Date;

  @Prop({ required: true })
  endDate: Date;

  @Prop({ type: [{ type: Types.ObjectId, ref: 'User' }], default: [] })
  users: User[];

  @Prop({ type: [{ type: Types.ObjectId, ref: 'Brand' }], default: [] })
  brands: Types.ObjectId[];

  @Prop({ default: false })
  isDeleted: boolean;

  @Prop({ default: null })
  deletedAt: Date | null;
}

export const TeamSchema = SchemaFactory.createForClass(Team);

// ─── Indexes ──────────────────────────────────────────────────────────────────
// Membership/leadership lookups (user detail, deletion cleanup, my-team) hit
// these fields independently via an $or, so single-field indexes (not compound)
// are the right fit — Mongo OR-optimizes across them. `teamName` stays the only
// unique index (declared inline). Speed-only, no effect on results.
TeamSchema.index({ users: 1 }); // "teams this user is a member of" (multikey)
TeamSchema.index({ assignTeamLead: 1 }); // "team this user leads"

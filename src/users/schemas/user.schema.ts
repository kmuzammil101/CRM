import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export enum UserRole {
  ADMIN = 'Admin',
  SUB_ADMIN = 'SubAdmin',
  TEAMLEAD = 'TeamLead',
  USER = 'User',
  BILLING = 'Billing',
  PPC = 'PPC',
  /**
   * Read-only "view everything" role. Management can GET any endpoint (all
   * dashboards, revenue, budgets, ROI, PPC, invoices, refunds, etc.) but cannot
   * create/edit/delete anything — enforced in RolesGuard (GET-only bypass).
   */
  MANAGEMENT = 'Management',
}

export enum JobRole {
  FRONTSELL = 'frontsell',
  UPSELL = 'upsell',
  PM = 'pm',
  SUB_ADMIN = 'SubAdmin',
  PPC = 'ppc',
  BILLING = 'billing',
  SEOPPC = 'seoPpc'
}

/** A user's position. Extend this enum when more positions are needed. */
export enum Position {
  PPC = 'ppc',
  SEO = 'seo',
}

// ✅ Target as embedded object (NOT array)
@Schema({ _id: false }) // no separate _id needed
export class Target {
  @Prop({ required: true })
  amount: number;

  @Prop({ required: true })
  fromDate: Date;

  @Prop({ required: true })
  toDate: Date;
}

export const TargetSchema = SchemaFactory.createForClass(Target);

export type UserDocument = HydratedDocument<User>;

@Schema({ timestamps: true })
export class User {
  @Prop({ required: true })
  name: string;

  @Prop({ required: true, unique: true })
  email: string;

  @Prop({ required: true })
  password: string;

  @Prop({ required: true, enum: UserRole, default: UserRole.USER })
  role: UserRole;

  @Prop({ enum: JobRole, required: false })
  job?: JobRole;

  @Prop({ enum: Position, required: false })
  position?: Position;

  @Prop({ default: true })
  isPasswordUpdateRequired: boolean;

  // ✅ Replace monthlyTarget with structured target
  @Prop({ type: TargetSchema, required: false })
  target?: Target;

  @Prop({ default: false })
  isDeleted: boolean;

  @Prop({ required: false })
  deletedAt?: Date;

  @Prop({ required: false })
  resetPasswordOtp?: string;

  @Prop({ required: false })
  resetPasswordOtpExpires?: Date;

  @Prop({ type: [String], default: [] })
  fcmTokens: string[];
}

export const UserSchema = SchemaFactory.createForClass(User);

// ─── Indexes ──────────────────────────────────────────────────────────────────
// The user list filters isDeleted + role together. `email` stays the only unique
// index (declared inline). Speed-only change, no effect on results.
UserSchema.index({ isDeleted: 1, role: 1 });

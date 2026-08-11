import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type BudgetDocument = HydratedDocument<Budget>;

@Schema({ timestamps: true })
export class Budget {
  @Prop({ type: Types.ObjectId, ref: 'Brand', required: true })
  brandId: Types.ObjectId;

  /** Format: "YYYY-MM" e.g. "2026-05" */
  @Prop({ required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ })
  month: string;

  @Prop({ required: true, min: 0 })
  assignedAmount: number;

  @Prop({ default: 0, min: 0 })
  usedAmount: number;

  /** Amount charged for this allocation. Stored as-is; not derived. */
  @Prop({ default: 0, min: 0 })
  chargeAmount: number;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  assignedBy: Types.ObjectId;

  @Prop({ trim: true })
  notes?: string;

  @Prop({ default: false })
  isDeleted: boolean;

  @Prop()
  deletedAt?: Date;
}

export const BudgetSchema = SchemaFactory.createForClass(Budget);

// One allocation per brand per month
BudgetSchema.index({ brandId: 1, month: 1 }, { unique: true, sparse: false });
BudgetSchema.index({ month: -1 });

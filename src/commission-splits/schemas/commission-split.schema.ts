import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export enum SplitMode {
  PERCENTAGE = 'percentage',
  FIXED = 'fixed',
}

export type CommissionSplitDocument = HydratedDocument<CommissionSplit>;

/**
 * A commission split moves a share of a PAID invoice's received revenue (in USD)
 * from its creator (repA) to another rep (repB). The canonical source of truth is
 * the pair of percentages (repAPercent + repBPercent = 100) — even in "fixed"
 * mode the entered USD amounts are converted to percentages at save time. Every
 * revenue aggregation applies these percentages per payment event, so the split
 * is FX-proof and "follows the money" automatically.
 *
 * At most one non-deleted split per invoice (enforced by a partial unique index).
 */
@Schema({ timestamps: true })
export class CommissionSplit {
  @Prop({ type: Types.ObjectId, ref: 'Invoice', required: true })
  invoiceId: Types.ObjectId;

  /** The invoice creator — snapshotted; always equals invoice.createdBy at create. */
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  repA: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  repB: Types.ObjectId;

  @Prop({ required: true, enum: SplitMode })
  mode: SplitMode;

  /** Canonical shares (sum = 100). Reattribution uses only these. */
  @Prop({ required: true, min: 0, max: 100 })
  repAPercent: number;

  @Prop({ required: true, min: 0, max: 100 })
  repBPercent: number;

  /** What the user typed (percent or USD depending on mode) — for edit round-trip. */
  @Prop({ required: true, min: 0 })
  repAInput: number;

  @Prop({ required: true, min: 0 })
  repBInput: number;

  /** Total received USD the split was based on at create time (reference/audit). */
  @Prop({ required: true, min: 0 })
  basisAmountUsd: number;

  /** Team the split belongs to (invoice creator's team) — for scoping. */
  @Prop({ type: Types.ObjectId, ref: 'Team', default: null })
  teamId: Types.ObjectId | null;

  /** The TeamLead/Admin who created the split. */
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  createdBy: Types.ObjectId;

  @Prop({ default: false })
  isDeleted: boolean;

  @Prop({ type: Date, default: null })
  deletedAt: Date | null;
}

export const CommissionSplitSchema =
  SchemaFactory.createForClass(CommissionSplit);

// At most one active split per invoice.
CommissionSplitSchema.index(
  { invoiceId: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);
// Fast lookups by either rep (used by reattribution + list filters).
CommissionSplitSchema.index({ repA: 1, isDeleted: 1 });
CommissionSplitSchema.index({ repB: 1, isDeleted: 1 });

import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { Brand } from '../../brands/schemas/brand.schema';

export type ClientDocument = HydratedDocument<Client>;

@Schema({ timestamps: true })
export class Client {
  @Prop({ required: true })
  firstName: string;

  @Prop({ required: true })
  lastName: string;

  @Prop({ required: true, unique: true, sparse: true })
  email: string;

  @Prop({ required: true })
  phone: string;

  /**
   * Primary brand this client was first created under. Kept for backward
   * compatibility (existing data + existing brand filters/UI). New brands the
   * same client is created against are accumulated in `brandIds` below.
   */
  @Prop({ type: Types.ObjectId, ref: 'Brand', required: true })
  brandId: Brand;

  /**
   * All brands this client belongs to (a client can span multiple brands).
   * Always includes the primary `brandId`. Populated alongside `brandId`.
   */
  @Prop({ type: [{ type: Types.ObjectId, ref: 'Brand' }], default: [] })
  brandIds: Types.ObjectId[];

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  userId: Types.ObjectId;

  /**
   * Assignment layer (separate from `userId`, which stays the creator).
   * Admin assigns a client to a TeamLead; the TeamLead re-assigns to a User in
   * their team. `null` = unassigned. See `assignedBy`/`assignedAt` for audit.
   */
  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  assignedTo: Types.ObjectId | null;

  /** Who performed the most recent assignment (Admin/SubAdmin or TeamLead). */
  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  assignedBy: Types.ObjectId | null;

  @Prop({ default: null })
  assignedAt: Date | null;

  @Prop({ default: false })
  isDeleted: boolean;

  @Prop({ default: null })
  deletedAt: Date | null;
}

export const ClientSchema = SchemaFactory.createForClass(Client);

// ─── Indexes ──────────────────────────────────────────────────────────────────
// Non-unique compound indexes matched to the clients list hot paths. Every list
// query filters `isDeleted: false` first, then one of these. `email` stays the
// only unique index (declared inline on the field). These change query speed
// only, never results. Un-anchored name/search regexes can't use an index —
// that's inherent to substring search, so we don't pretend to cover them.
ClientSchema.index({ isDeleted: 1, userId: 1 }); // my-clients, my-team (creator scoping)
ClientSchema.index({ isDeleted: 1, brandId: 1 }); // brand filter (primary brand)
ClientSchema.index({ isDeleted: 1, brandIds: 1 }); // brand filter (multi-brand, multikey)
ClientSchema.index({ isDeleted: 1, assignedTo: 1 }); // assigned/unassigned tabs + teamlead view

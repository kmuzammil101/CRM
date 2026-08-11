import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type PackageDocument = HydratedDocument<Package>;

/** One line item inside a package. `description` is rich-text HTML. */
@Schema({ _id: false })
export class PackageItem {
  @Prop({ required: true, trim: true })
  name: string;

  @Prop({ default: '' })
  description: string;

  @Prop({ required: true, min: 0, default: 0 })
  rate: number;
}
export const PackageItemSchema = SchemaFactory.createForClass(PackageItem);

@Schema({ timestamps: true })
export class Package {
  @Prop({ required: true, trim: true })
  packageName: string;

  @Prop({ type: Types.ObjectId, ref: 'Category', required: true })
  categoryId: Types.ObjectId;

  @Prop({ type: [PackageItemSchema], default: [] })
  items: PackageItem[];

  /** Sum of item rates — recomputed on every create/update. */
  @Prop({ required: true, min: 0, default: 0 })
  total: number;

  @Prop({ default: false })
  isDeleted: boolean;

  @Prop({ type: Date, default: null })
  deletedAt: Date | null;
}

export const PackageSchema = SchemaFactory.createForClass(Package);

PackageSchema.index({ categoryId: 1, isDeleted: 1 });
PackageSchema.index({ isDeleted: 1, createdAt: -1 });

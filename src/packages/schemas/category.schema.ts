import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type CategoryDocument = HydratedDocument<Category>;

/** A package category, e.g. "SEO", "Social Media", "Web Design". */
@Schema({ timestamps: true })
export class Category {
  @Prop({ required: true, trim: true })
  name: string;

  @Prop({ default: false })
  isDeleted: boolean;

  @Prop({ type: Date, default: null })
  deletedAt: Date | null;
}

export const CategorySchema = SchemaFactory.createForClass(Category);

// One active category per name (case handled in the service).
CategorySchema.index(
  { name: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);

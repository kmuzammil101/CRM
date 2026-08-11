import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type BrandDocument = HydratedDocument<Brand>;

@Schema({ timestamps: true })
export class Brand {
  @Prop({ required: true, unique: true })
  brandName: string;

  @Prop({ default: null })
  contactEmail?: string;

  @Prop({ required: true })
  phone: string;

  @Prop({ required: true })
  websiteUrl: string;

  @Prop({ required: true })
  brandLogo: string;

  @Prop({ required: true })
  address: string;

  @Prop({ required: true })
  country: string;

  @Prop({ required: true })
  currency: string;

  /**
   * Payment merchants (provider codes) this brand may use when creating invoices.
   * `null` = unconfigured → all merchants allowed (backward compatible). An empty
   * array = configured with none enabled. Set by Billing/Admin.
   */
  @Prop({ type: [String], default: null })
  enabledMerchants: string[] | null;

  @Prop({ default: false })
  isDeleted: boolean;

  @Prop({ default: null })
  deletedAt: Date | null;
}

export const BrandSchema = SchemaFactory.createForClass(Brand);

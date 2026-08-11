import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type TokenBlacklistDocument = HydratedDocument<TokenBlacklist>;

@Schema()
export class TokenBlacklist {
  @Prop({ required: true, unique: true, index: true })
  token: string;

  // TTL index — MongoDB auto-deletes the document once this date passes
  @Prop({ required: true })
  expiresAt: Date;
}

export const TokenBlacklistSchema = SchemaFactory.createForClass(TokenBlacklist);

TokenBlacklistSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

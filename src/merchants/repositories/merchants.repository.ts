import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Merchant, MerchantDocument } from '../schemas/merchant.schema';

@Injectable()
export class MerchantsRepository {
  constructor(
    @InjectModel(Merchant.name) private merchantModel: Model<MerchantDocument>,
  ) {}

  async create(merchantData: Partial<Merchant>): Promise<MerchantDocument> {
    const merchant = new this.merchantModel(merchantData);
    return merchant.save();
  }

  async findAll(query: any): Promise<MerchantDocument[]> {
    return this.merchantModel.find(query).exec();
  }

  async findById(id: string): Promise<MerchantDocument | null> {
    return this.merchantModel.findById(id).exec();
  }

  async update(
    id: string,
    updateData: Partial<Merchant>,
  ): Promise<MerchantDocument | null> {
    return this.merchantModel
      .findByIdAndUpdate(id, updateData, { returnDocument: 'after' })
      .exec();
  }
}

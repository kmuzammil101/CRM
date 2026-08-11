import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Brand, BrandDocument } from '../schemas/brand.schema';

@Injectable()
export class BrandsRepository {
  constructor(
    @InjectModel(Brand.name) private brandModel: Model<BrandDocument>,
  ) {}

  async create(data: Partial<Brand>): Promise<BrandDocument> {
    return new this.brandModel(data).save();
  }

  async findAll(
    query: any,
    skip: number,
    limit: number,
  ): Promise<{ data: BrandDocument[]; total: number }> {
    const total = await this.brandModel.countDocuments({
      ...query,
      isDeleted: false,
    });
    const data = await this.brandModel
      .find({ ...query, isDeleted: false })
      .skip(skip)
      .limit(limit)
      .exec();
    return { data, total };
  }

  async findById(id: string): Promise<BrandDocument | null> {
    return this.brandModel.findOne({ _id: id, isDeleted: false }).exec();
  }

  /**
   * Paginated brands projected to just the fields the merchants-overview needs
   * (name, logo, enabledMerchants). Lean + projected + sorted by name so the
   * screen stays cheap regardless of brand count. Count runs in parallel.
   */
  async findMerchantsPage(
    query: Record<string, any>,
    skip: number,
    limit: number,
  ): Promise<{
    data: Array<
      Pick<Brand, 'brandName' | 'brandLogo' | 'enabledMerchants'> & {
        _id: any;
      }
    >;
    total: number;
  }> {
    const filter = { ...query, isDeleted: false };
    const [data, total] = await Promise.all([
      this.brandModel
        .find(filter)
        .select('brandName brandLogo enabledMerchants')
        .sort({ brandName: 1 })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.brandModel.countDocuments(filter),
    ]);
    return { data: data as any, total };
  }

  async update(
    id: string,
    data: Partial<Brand>,
  ): Promise<BrandDocument | null> {
    return this.brandModel.findByIdAndUpdate(id, data, { returnDocument: 'after' }).exec();
  }

  async softDelete(id: string): Promise<BrandDocument | null> {
    return this.brandModel
      .findByIdAndUpdate(
        id,
        { isDeleted: true, deletedAt: new Date() },
        { returnDocument: 'after' },
      )
      .exec();
  }
}

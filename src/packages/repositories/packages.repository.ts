import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Package, PackageDocument } from '../schemas/package.schema';

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

@Injectable()
export class PackagesRepository {
  constructor(
    @InjectModel(Package.name)
    private readonly packageModel: Model<PackageDocument>,
  ) {}

  /** Create a new package and auto-compute the total from items. */
  async create(data: Partial<Package>): Promise<PackageDocument> {
    const total = (data.items ?? []).reduce((sum, i) => sum + (i.rate ?? 0), 0);
    return new this.packageModel({ ...data, total }).save();
  }

  /** Paginated list with optional categoryId / search filters. */
  async findAll(
    query: { categoryId?: string; search?: string },
    skip: number,
    limit: number,
  ): Promise<{ data: PackageDocument[]; total: number }> {
    const filter: Record<string, any> = { isDeleted: false };

    if (query.categoryId) {
      filter.categoryId = new Types.ObjectId(query.categoryId);
    }
    if (query.search?.trim()) {
      filter.packageName = {
        $regex: escapeRegex(query.search.trim()),
        $options: 'i',
      };
    }

    const [data, total] = await Promise.all([
      this.packageModel
        .find(filter)
        .populate('categoryId', 'name')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .exec(),
      this.packageModel.countDocuments(filter),
    ]);

    return { data, total };
  }

  /** Single active package by ID, with populated category. */
  findByIdActive(id: string): Promise<PackageDocument | null> {
    return this.packageModel
      .findOne({ _id: id, isDeleted: false })
      .populate('categoryId', 'name')
      .exec();
  }

  /** Update a package and recompute total if items are provided. */
  async update(
    id: string,
    data: Partial<Package>,
  ): Promise<PackageDocument | null> {
    if (data.items) {
      data.total = data.items.reduce((sum, i) => sum + (i.rate ?? 0), 0);
    }
    return this.packageModel
      .findOneAndUpdate({ _id: id, isDeleted: false }, data, {
        returnDocument: 'after',
      })
      .populate('categoryId', 'name')
      .exec();
  }

  /** Soft-delete a package. */
  softDelete(id: string): Promise<PackageDocument | null> {
    return this.packageModel
      .findByIdAndUpdate(
        id,
        { isDeleted: true, deletedAt: new Date() },
        { returnDocument: 'after' },
      )
      .exec();
  }
}

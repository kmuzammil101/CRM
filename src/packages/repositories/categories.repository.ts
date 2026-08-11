import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Category, CategoryDocument } from '../schemas/category.schema';
import { Package, PackageDocument } from '../schemas/package.schema';

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

@Injectable()
export class CategoriesRepository {
  constructor(
    @InjectModel(Category.name)
    private readonly categoryModel: Model<CategoryDocument>,
    @InjectModel(Package.name)
    private readonly packageModel: Model<PackageDocument>,
  ) {}

  create(name: string): Promise<CategoryDocument> {
    return new this.categoryModel({ name }).save();
  }

  findByIdActive(id: string): Promise<CategoryDocument | null> {
    return this.categoryModel.findOne({ _id: id, isDeleted: false }).exec();
  }

  /** Case-insensitive exact-name match among active categories (uniqueness check). */
  findByName(name: string): Promise<CategoryDocument | null> {
    return this.categoryModel
      .findOne({
        name: { $regex: `^${escapeRegex(name)}$`, $options: 'i' },
        isDeleted: false,
      })
      .exec();
  }

  update(id: string, name: string): Promise<CategoryDocument | null> {
    return this.categoryModel
      .findByIdAndUpdate(id, { name }, { returnDocument: 'after' })
      .exec();
  }

  softDelete(id: string): Promise<CategoryDocument | null> {
    return this.categoryModel
      .findByIdAndUpdate(
        id,
        { isDeleted: true, deletedAt: new Date() },
        { returnDocument: 'after' },
      )
      .exec();
  }

  /** Active packages count for a category (used to block deletion). */
  countPackages(categoryId: string): Promise<number> {
    return this.packageModel.countDocuments({
      categoryId: new Types.ObjectId(categoryId),
      isDeleted: false,
    });
  }

  /** All active categories (optionally name-filtered) with their package counts. */
  async findAllWithCounts(
    search?: string,
  ): Promise<{ _id: Types.ObjectId; name: string; packageCount: number }[]> {
    const match: Record<string, any> = { isDeleted: false };
    if (search?.trim()) {
      match.name = { $regex: escapeRegex(search.trim()), $options: 'i' };
    }
    return this.categoryModel.aggregate([
      { $match: match },
      { $sort: { name: 1 } },
      {
        $lookup: {
          from: 'packages',
          let: { catId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ['$categoryId', '$$catId'] },
                    { $eq: ['$isDeleted', false] },
                  ],
                },
              },
            },
            { $count: 'n' },
          ],
          as: '_pkg',
        },
      },
      {
        $project: {
          name: 1,
          createdAt: 1,
          packageCount: { $ifNull: [{ $arrayElemAt: ['$_pkg.n', 0] }, 0] },
        },
      },
    ]);
  }
}

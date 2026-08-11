import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Budget, BudgetDocument } from '../schemas/budget.schema';

@Injectable()
export class BudgetsRepository {
  constructor(@InjectModel(Budget.name) private budgetModel: Model<BudgetDocument>) {}

  async create(data: Partial<Budget>): Promise<BudgetDocument> {
    return new this.budgetModel(data).save();
  }

  async findAll(
    query: Record<string, any>,
    skip: number,
    limit: number,
  ): Promise<{ data: BudgetDocument[]; total: number }> {
    const filter = { ...query, isDeleted: false };
    const [data, total] = await Promise.all([
      this.budgetModel
        .find(filter)
        .populate('brandId', 'brandName currency country')
        .populate('assignedBy', 'name email')
        .sort({ month: -1, createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .exec(),
      this.budgetModel.countDocuments(filter),
    ]);
    return { data, total };
  }

  async findById(id: string): Promise<BudgetDocument | null> {
    return this.budgetModel
      .findOne({ _id: id, isDeleted: false })
      .populate('brandId', 'brandName currency country')
      .populate('assignedBy', 'name email')
      .exec();
  }

  async findByBrandAndMonth(
    brandId: Types.ObjectId,
    month: string,
  ): Promise<BudgetDocument | null> {
    return this.budgetModel.findOne({ brandId, month, isDeleted: false }).exec();
  }

  async update(id: string, data: Partial<Budget>): Promise<BudgetDocument | null> {
    return this.budgetModel.findByIdAndUpdate(id, data, { returnDocument: 'after' }).exec();
  }

  async softDelete(id: string): Promise<BudgetDocument | null> {
    return this.budgetModel
      .findByIdAndUpdate(id, { isDeleted: true, deletedAt: new Date() }, { returnDocument: 'after' })
      .exec();
  }

  /**
   * Overview aggregation — single round trip for:
   *  - Global KPI totals
   *  - Chart data grouped by month → brands (assigned / used / remaining)
   */
  async getOverview(filter: Record<string, any>): Promise<{
    totalAssigned: number;
    totalUsed: number;
    totalRemaining: number;
    chartData: {
      month: string;
      brands: {
        brandId: string;
        brandName: string;
        assigned: number;
        used: number;
        remaining: number;
        chargeAmount: number;
      }[];
    }[];
  }> {
    const baseMatch = { ...filter, isDeleted: false };

    const result = await this.budgetModel.aggregate([
      { $match: baseMatch },
      {
        $lookup: {
          from: 'brands',
          localField: 'brandId',
          foreignField: '_id',
          as: 'brand',
        },
      },
      { $unwind: { path: '$brand', preserveNullAndEmptyArrays: true } },
      {
        $addFields: {
          remaining: { $subtract: ['$assignedAmount', '$usedAmount'] },
          brandName: '$brand.brandName',
        },
      },
      {
        $facet: {
          totals: [
            {
              $group: {
                _id: null,
                totalAssigned: { $sum: '$assignedAmount' },
                totalUsed: { $sum: '$usedAmount' },
                totalRemaining: { $sum: { $subtract: ['$assignedAmount', '$usedAmount'] } },
              },
            },
          ],
          byMonth: [
            {
              $group: {
                _id: '$month',
                brands: {
                  $push: {
                    brandId: { $toString: '$brandId' },
                    brandName: '$brandName',
                    assigned: '$assignedAmount',
                    used: '$usedAmount',
                    remaining: '$remaining',
                    chargeAmount: '$chargeAmount',
                  },
                },
              },
            },
            { $sort: { _id: 1 } },
            { $project: { _id: 0, month: '$_id', brands: 1 } },
          ],
        },
      },
    ]);

    const r = result[0];
    const totals = r.totals[0] ?? { totalAssigned: 0, totalUsed: 0, totalRemaining: 0 };

    return {
      totalAssigned: totals.totalAssigned,
      totalUsed: totals.totalUsed,
      totalRemaining: totals.totalRemaining,
      chartData: r.byMonth,
    };
  }
}

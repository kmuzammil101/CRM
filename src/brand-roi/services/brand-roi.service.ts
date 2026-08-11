import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Brand, BrandDocument } from '../../brands/schemas/brand.schema';
import { Lead, LeadDocument, LeadStatus } from '../../leads/schemas/lead.schema';
import { Budget, BudgetDocument } from '../../budgets/schemas/budget.schema';
import { Invoice, InvoiceDocument, InvoiceStatus } from '../../invoices/schemas/invoice.schema';
import { User, UserDocument, JobRole } from '../../users/schemas/user.schema';
import {
  revenueEventStages,
  revenueDateMatch,
} from '../../common/utils/revenue-attribution';

@Injectable()
export class BrandRoiService {
  constructor(
    @InjectModel(Brand.name) private brandModel: Model<BrandDocument>,
    @InjectModel(Lead.name) private leadModel: Model<LeadDocument>,
    @InjectModel(Budget.name) private budgetModel: Model<BudgetDocument>,
    @InjectModel(Invoice.name) private invoiceModel: Model<InvoiceDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
  ) {}

  async getOverview(brandId?: string, month?: string, year?: string) {
    // ── 1. Fetch brands ────────────────────────────────────────────────────
    const brandFilter: Record<string, any> = { isDeleted: false };
    if (brandId) brandFilter._id = new Types.ObjectId(brandId);

    const brands = await this.brandModel
      .find(brandFilter)
      .select('_id brandName brandLogo')
      .lean()
      .exec();

    if (!brands.length) return this.emptyOverview();

    const brandIds = brands.map((b) => b._id as Types.ObjectId);

    // ── 2. Get frontsell user IDs (small set, fetch once) ──────────────────
    const frontsellUsers = await this.userModel
      .find({ job: JobRole.FRONTSELL, isDeleted: false })
      .select('_id')
      .lean()
      .exec();
    const frontsellIds = frontsellUsers.map((u) => u._id as Types.ObjectId);

    // ── 3. Aggregate lead stats per brand ──────────────────────────────────
    const leadStats = await this.aggregateLeadStats(
      brandIds,
      this.buildLeadDateFilter(month, year),
    );

    // ── 4. Aggregate converted leads + return per brand ───────────────────
    const leadDateFilter = this.buildLeadDateFilter(month, year);
    const invoiceDateFilter = this.buildInvoiceDateFilter(month, year);

    const [convertedStats, returnStats] = await Promise.all([
      this.aggregateConvertedStats(brandIds, leadDateFilter),
      this.aggregateReturnStats(brandIds, frontsellIds, invoiceDateFilter),
    ]);

    // ── 5. Aggregate budget stats per brand ────────────────────────────────
    const budgetStats = await this.aggregateBudgetStats(
      brandIds,
      this.buildBudgetMonthFilter(month, year),
    );

    // ── 6. Join and compute per-brand metrics ──────────────────────────────
    let globalTotalLeads = 0;
    let globalConverted = 0;
    let globalBudgetUsed = 0;
    let globalTotalReturn = 0;

    const brandBreakdowns = brands.map((brand) => {
      const id = (brand._id as Types.ObjectId).toString();
      const ls = leadStats[id] ?? { totalLeads: 0 };
      const conv = convertedStats[id] ?? { converted: 0 };
      const inv = returnStats[id] ?? { totalReturn: 0 };
      const bs = budgetStats[id] ?? {
        budgetUsed: 0,
        budgetAssigned: 0,
        chargeAmount: 0,
      };

      const convRate =
        ls.totalLeads > 0
          ? Math.round((conv.converted / ls.totalLeads) * 100)
          : 0;

      const roi =
        bs.budgetUsed > 0
          ? Math.round(((inv.totalReturn - bs.budgetUsed) / bs.budgetUsed) * 100)
          : 0;

      const budgetPercent =
        bs.budgetAssigned > 0
          ? Math.round((bs.budgetUsed / bs.budgetAssigned) * 100)
          : 0;

      globalTotalLeads += ls.totalLeads;
      globalConverted += conv.converted;
      globalBudgetUsed += bs.budgetUsed;
      globalTotalReturn += inv.totalReturn;

      return {
        brandId: id,
        brandName: brand.brandName,
        brandLogo: brand.brandLogo,
        totalLeads: ls.totalLeads,
        converted: conv.converted,
        convRate,
        totalReturn: inv.totalReturn,
        budgetUsed: bs.budgetUsed,
        budgetAssigned: bs.budgetAssigned,
        chargeAmount: bs.chargeAmount,
        budgetPercent,
        roi,
      };
    });

    // Overall (pooled) conversion rate across all brands — same formula as the
    // per-brand convRate, so the total stays consistent with the breakdown.
    const convRate =
      globalTotalLeads > 0
        ? Math.round((globalConverted / globalTotalLeads) * 100)
        : 0;

    return {
      totalLeads: globalTotalLeads,
      converted: globalConverted,
      convRate,
      budgetUsed: globalBudgetUsed,
      totalReturn: globalTotalReturn,
      brandsShown: brands.length,
      brands: brandBreakdowns,
      chartData: brandBreakdowns.map((b) => ({
        brandName: b.brandName,
        budgetUsed: b.budgetUsed,
        totalReturn: b.totalReturn,
      })),
    };
  }

  // ─── Private aggregations ───────────────────────────────────────────────

  private async aggregateLeadStats(
    brandIds: Types.ObjectId[],
    dateFilter: Record<string, any>,
  ): Promise<Record<string, { totalLeads: number }>> {
    const rows = await this.leadModel.aggregate([
      { $match: { isDeleted: false, brandId: { $in: brandIds }, ...dateFilter } },
      { $group: { _id: { $toString: '$brandId' }, totalLeads: { $sum: 1 } } },
    ]);
    return Object.fromEntries(rows.map((r) => [r._id, { totalLeads: r.totalLeads }]));
  }

  /** Converted = leads with status paid per brand */
  private async aggregateConvertedStats(
    brandIds: Types.ObjectId[],
    dateFilter: Record<string, any>,
  ): Promise<Record<string, { converted: number }>> {
    const rows = await this.leadModel.aggregate([
      {
        $match: {
          isDeleted: false,
          brandId: { $in: brandIds },
          status: LeadStatus.PAID,
          ...dateFilter,
        },
      },
      { $group: { _id: { $toString: '$brandId' }, converted: { $sum: 1 } } },
    ]);
    return Object.fromEntries(rows.map((r) => [r._id, { converted: r.converted }]));
  }

  /** Return = sum of amountPaid from paid invoices created by frontsell users per brand */
  private async aggregateReturnStats(
    brandIds: Types.ObjectId[],
    frontsellIds: Types.ObjectId[],
    dateFilter: Record<string, any>,
  ): Promise<Record<string, { totalReturn: number }>> {
    // Attribute return by payment date (revenueDate), not dateOfIssue.
    const { dateOfIssue: dateRange } = dateFilter;
    const rows = await this.invoiceModel.aggregate([
      {
        $match: {
          isDeleted: false,
          brandId: { $in: brandIds },
          createdBy: { $in: frontsellIds },
          status: { $in: [InvoiceStatus.PAID, InvoiceStatus.PARTIALLY_PAID] },
        },
      },
      ...revenueEventStages(),
      ...revenueDateMatch(dateRange),
      {
        $group: {
          _id: { $toString: '$brandId' },
          totalReturn: { $sum: '$revenueAmount' },
        },
      },
    ]);
    return Object.fromEntries(rows.map((r) => [r._id, { totalReturn: r.totalReturn }]));
  }

  private async aggregateBudgetStats(
    brandIds: Types.ObjectId[],
    monthFilter: Record<string, any>,
  ): Promise<
    Record<
      string,
      { budgetUsed: number; budgetAssigned: number; chargeAmount: number }
    >
  > {
    const rows = await this.budgetModel.aggregate([
      { $match: { isDeleted: false, brandId: { $in: brandIds }, ...monthFilter } },
      {
        $group: {
          _id: { $toString: '$brandId' },
          budgetUsed: { $sum: '$usedAmount' },
          budgetAssigned: { $sum: '$assignedAmount' },
          chargeAmount: { $sum: '$chargeAmount' },
        },
      },
    ]);
    return Object.fromEntries(
      rows.map((r) => [
        r._id,
        {
          budgetUsed: r.budgetUsed,
          budgetAssigned: r.budgetAssigned,
          chargeAmount: r.chargeAmount,
        },
      ]),
    );
  }

  // ─── Date filter builders ────────────────────────────────────────────────

  private buildLeadDateFilter(month?: string, year?: string): Record<string, any> {
    if (month) {
      const [y, m] = month.split('-').map(Number);
      return { createdAt: { $gte: new Date(y, m - 1, 1), $lt: new Date(y, m, 1) } };
    }
    if (year) {
      const y = parseInt(year);
      return { createdAt: { $gte: new Date(y, 0, 1), $lt: new Date(y + 1, 0, 1) } };
    }
    return {};
  }

  private buildInvoiceDateFilter(month?: string, year?: string): Record<string, any> {
    if (month) {
      const [y, m] = month.split('-').map(Number);
      return { dateOfIssue: { $gte: new Date(y, m - 1, 1), $lt: new Date(y, m, 1) } };
    }
    if (year) {
      const y = parseInt(year);
      return { dateOfIssue: { $gte: new Date(y, 0, 1), $lt: new Date(y + 1, 0, 1) } };
    }
    return {};
  }

  private buildBudgetMonthFilter(month?: string, year?: string): Record<string, any> {
    if (month) return { month };
    if (year) return { month: { $regex: `^${year}-` } };
    return {};
  }

  private emptyOverview() {
    return {
      totalLeads: 0,
      converted: 0,
      budgetUsed: 0,
      totalReturn: 0,
      brandsShown: 0,
      brands: [],
      chartData: [],
    };
  }
}

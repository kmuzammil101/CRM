import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  Invoice,
  InvoiceDocument,
} from '../../invoices/schemas/invoice.schema';
import { InvoiceStatus } from '../../invoices/schemas/invoice.schema';
import {
  revenueEventStages,
  revenueDateMatch,
} from '../../common/utils/revenue-attribution';
import { toUsdExpr } from '../../common/utils/currency-aggregation';
import { splitAttributionStages } from '../../common/utils/split-attribution';

@Injectable()
export class DashboardRepository {
  constructor(
    @InjectModel(Invoice.name)
    private readonly invoiceModel: Model<InvoiceDocument>,
  ) {}

  // ─── Shared Date Range Builder ────────────────────────────────────────────

  buildDateRange(
    year?: number,
    quarter?: string,
    month?: number,
    from?: string,
    to?: string,
  ): { $gte: Date; $lte: Date } | null {
    // Explicit date range takes priority over year/quarter/month
    if (from || to) {
      const gte = from ? new Date(`${from}T00:00:00.000Z`) : new Date(0);
      const lte = to ? new Date(`${to}T23:59:59.999Z`) : new Date();
      return { $gte: gte, $lte: lte };
    }

    if (!year && !quarter && !month) return null; // All-time

    const y = year || new Date().getFullYear();

    if (quarter) {
      const qMap: Record<string, [number, number]> = {
        Q1: [0, 2], // Jan–Mar
        Q2: [3, 5], // Apr–Jun
        Q3: [6, 8], // Jul–Sep
        Q4: [9, 11], // Oct–Dec
      };
      const [startMonth, endMonth] = qMap[quarter.toUpperCase()];
      return {
        // Use UTC dates to match how dateOfIssue is stored (parsed from ISO string = UTC)
        $gte: new Date(Date.UTC(y, startMonth, 1)),
        $lte: new Date(Date.UTC(y, endMonth + 1, 0, 23, 59, 59, 999)),
      };
    }

    if (month) {
      return {
        $gte: new Date(Date.UTC(y, month - 1, 1)),
        $lte: new Date(Date.UTC(y, month, 0, 23, 59, 59, 999)),
      };
    }

    // Full year
    return {
      $gte: new Date(Date.UTC(y, 0, 1)),
      $lte: new Date(Date.UTC(y, 11, 31, 23, 59, 59, 999)),
    };
  }

  // ─── Incoming (gross) revenue per calendar day ────────────────────────────

  /**
   * Sums the actual money that CAME IN per day within [from, to] (both
   * inclusive), attributed by payment date (`paymentHistory.createdAt`).
   *
   * "Money in" = real customer payments only. Refund, chargeback and revert
   * entries are excluded, so this is GROSS incoming revenue — not net. Legacy
   * payment entries without a `kind` field are treated as payments (they
   * predate refunds/chargebacks). Amounts are summed in USD (`amountUsd`, with
   * a fallback to `amount` for legacy USD-only entries).
   *
   * Returns one row per day: { date: 'YYYY-MM-DD', revenue, count }, sorted.
   */
  async getIncomingRevenueByDay(
    from: Date,
    to: Date,
  ): Promise<{ date: string; revenue: number; count: number }[]> {
    const rows = await this.invoiceModel.aggregate([
      { $match: { isDeleted: false } },
      { $unwind: '$paymentHistory' },
      {
        $match: {
          // Exclude deductions/reversals → keep only real incoming payments
          // (payment kind, or legacy entries with no kind field at all).
          'paymentHistory.kind': { $nin: ['refund', 'chargeback', 'revert'] },
          'paymentHistory.createdAt': { $gte: from, $lte: to },
        },
      },
      {
        $group: {
          _id: {
            $dateToString: {
              format: '%Y-%m-%d',
              date: '$paymentHistory.createdAt',
              timezone: 'UTC',
            },
          },
          revenue: {
            $sum: {
              $ifNull: ['$paymentHistory.amountUsd', '$paymentHistory.amount'],
            },
          },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
      { $project: { _id: 0, date: '$_id', revenue: 1, count: 1 } },
    ]);
    return rows;
  }

  // ─── KPI: Total Revenue ───────────────────────────────────────────────────

  async getTotalRevenue(filter: Record<string, any>): Promise<number> {
    // Date range is applied to the payment date (revenueDate), not dateOfIssue.
    const { dateOfIssue: dateRange, ...rest } = filter;
    const result = await this.invoiceModel.aggregate([
      { $match: { ...rest, isDeleted: false } },
      ...revenueEventStages(),
      ...revenueDateMatch(dateRange),
      { $group: { _id: null, total: { $sum: '$revenueAmount' } } },
    ]);
    return result[0]?.total ?? 0;
  }

  /**
   * Revenue *attributed to a single user* after commission splits. Unlike
   * getTotalRevenue (which pre-filters by createdBy), this considers ALL invoices
   * so that revenue split TO this user (on invoices they didn't create) is
   * included, and revenue they split AWAY is excluded. `createdBy` in `filter`
   * is ignored — the user is applied after reattribution.
   */
  async getRevenueAttributedToUser(
    userId: string,
    filter: Record<string, any>,
  ): Promise<number> {
    const { dateOfIssue: dateRange, createdBy: _ignored, ...rest } = filter;
    const result = await this.invoiceModel.aggregate([
      { $match: { ...rest, isDeleted: false } },
      ...revenueEventStages(),
      ...revenueDateMatch(dateRange),
      // Reattribute each revenue event to its split reps, then keep this user's.
      ...splitAttributionStages('revenueAmount', 'createdBy', 'attributedTo'),
      { $match: { createdBy: new Types.ObjectId(userId) } },
      { $group: { _id: null, total: { $sum: '$revenueAmount' } } },
    ]);
    return result[0]?.total ?? 0;
  }

  // ─── KPI: Total Invoices ──────────────────────────────────────────────────

  async getInvoiceCounts(
    filter: Record<string, any>,
  ): Promise<{ total: number; pending: number }> {
    // Use aggregation instead of countDocuments to bypass Mongoose schema auto-casting.
    // countDocuments auto-casts brandId string → ObjectId, which won't match legacy string-stored values.
    const result = await this.invoiceModel.aggregate([
      { $match: { ...filter, isDeleted: false } },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          pending: {
            $sum: {
              $cond: [
                {
                  $in: [
                    '$status',
                    [InvoiceStatus.SENT, InvoiceStatus.PARTIALLY_PAID],
                  ],
                },
                1,
                0,
              ],
            },
          },
        },
      },
    ]);
    return {
      total: result[0]?.total ?? 0,
      pending: result[0]?.pending ?? 0,
    };
  }

  // ─── Billing KPIs ─────────────────────────────────────────────────────────

  /**
   * Returns billing-specific *count* KPIs in a single aggregation pass. These
   * are invoice-level and keyed off `dateOfIssue` (when the invoice was created):
   *  - paidInvoicesCount   — count where status = 'paid'
   *  - pendingCount        — count where status IN sent | partially_paid | overdue | draft
   *  - outstandingBalance  — sum of (totalAmount - amountPaid) for unpaid invoices
   *
   * Revenue (totalRevenue) is attributed by payment date and computed separately
   * via `getTotalRevenue`.
   */
  async getBillingKpis(
    filter: Record<string, any>,
    rates: Record<string, number> | null = null,
  ): Promise<{
    paidInvoicesCount: number;
    pendingCount: number;
    outstandingBalance: number;
  }> {
    const result = await this.invoiceModel.aggregate([
      { $match: { ...filter, isDeleted: false } },
      {
        $group: {
          _id: null,
          paidInvoicesCount: {
            $sum: { $cond: [{ $eq: ['$status', InvoiceStatus.PAID] }, 1, 0] },
          },
          pendingCount: {
            $sum: {
              $cond: [
                {
                  $in: [
                    '$status',
                    [
                      InvoiceStatus.SENT,
                      InvoiceStatus.PARTIALLY_PAID,
                      InvoiceStatus.OVERDUE,
                      InvoiceStatus.DRAFT,
                    ],
                  ],
                },
                1,
                0,
              ],
            },
          },
          outstandingBalance: {
            $sum: {
              $cond: [
                { $ne: ['$status', InvoiceStatus.PAID] },
                // Convert the unpaid balance to USD at today's live rate.
                toUsdExpr(
                  { $subtract: ['$totalAmount', '$amountPaid'] },
                  rates,
                ),
                0,
              ],
            },
          },
        },
      },
    ]);

    return {
      paidInvoicesCount: result[0]?.paidInvoicesCount ?? 0,
      pendingCount: result[0]?.pendingCount ?? 0,
      outstandingBalance: result[0]?.outstandingBalance ?? 0,
    };
  }

  // ─── Revenue Flow: Monthly amountPaid for a year ──────────────────────────

  async getMonthlyRevenue(
    year: number,
    brandFilter?: string,
  ): Promise<{ month: number; revenue: number }[]> {
    const matchStage: Record<string, any> = { isDeleted: false };
    // Match both string-stored (legacy) and ObjectId-stored brandIds
    if (brandFilter)
      matchStage.brandId = {
        $in: [brandFilter, new Types.ObjectId(brandFilter)],
      };

    const yearRange = {
      $gte: new Date(Date.UTC(year, 0, 1)),
      $lte: new Date(Date.UTC(year, 11, 31, 23, 59, 59, 999)),
    };

    // Group by the month money was received (revenueDate), not dateOfIssue.
    const result = await this.invoiceModel.aggregate([
      { $match: matchStage },
      ...revenueEventStages(),
      { $match: { revenueDate: yearRange } },
      {
        $group: {
          _id: { $month: '$revenueDate' },
          revenue: { $sum: '$revenueAmount' },
        },
      },
      { $sort: { _id: 1 } },
    ]);

    // Fill all 12 months with 0 if no data
    const map = new Map(result.map((r) => [r._id, r.revenue]));
    return Array.from({ length: 12 }, (_, i) => ({
      month: i + 1,
      revenue: map.get(i + 1) ?? 0,
    }));
  }

  // ─── Role Contribution ────────────────────────────────────────────────────

  async getRoleContribution(
    filter: Record<string, any>,
  ): Promise<{ role: string; revenue: number }[]> {
    const { dateOfIssue: dateRange, ...rest } = filter;
    return this.invoiceModel.aggregate([
      { $match: { ...rest, isDeleted: false } },
      ...revenueEventStages(),
      ...revenueDateMatch(dateRange),
      // Reattribute to split reps so revenue lands on the rep's job, not the creator's.
      ...splitAttributionStages('revenueAmount', 'createdBy', 'attributedTo'),
      {
        $lookup: {
          from: 'users',
          localField: 'createdBy',
          foreignField: '_id',
          as: 'creator',
        },
      },
      { $unwind: '$creator' },
      {
        $group: {
          _id: '$creator.job',
          revenue: { $sum: '$revenueAmount' },
        },
      },
      { $project: { _id: 0, role: '$_id', revenue: 1 } },
      { $sort: { revenue: -1 } },
    ]);
  }

  // ─── Top Performers ───────────────────────────────────────────────────────

  async getTopPerformers(
    filter: Record<string, any>,
    userIds?: Types.ObjectId[],
    limit = 5,
  ): Promise<{ userId: string; name: string; job: string; revenue: number }[]> {
    const { dateOfIssue: dateRange, ...rest } = filter;
    // Note: no createdBy pre-filter — reattribute first, then restrict to the
    // requested reps, so revenue split TO a rep (on others' invoices) is included.
    const matchStage: Record<string, any> = { ...rest, isDeleted: false };

    return this.invoiceModel.aggregate([
      { $match: matchStage },
      ...revenueEventStages(),
      ...revenueDateMatch(dateRange),
      ...splitAttributionStages('revenueAmount', 'createdBy', 'attributedTo'),
      ...(userIds?.length
        ? [{ $match: { createdBy: { $in: userIds } } }]
        : []),
      {
        $group: {
          _id: '$createdBy',
          revenue: { $sum: '$revenueAmount' },
        },
      },
      { $sort: { revenue: -1 } },
      { $limit: limit },
      {
        $lookup: {
          from: 'users',
          localField: '_id',
          foreignField: '_id',
          as: 'user',
        },
      },
      { $unwind: '$user' },
      {
        $project: {
          _id: 0,
          userId: '$_id',
          name: '$user.name',
          job: '$user.job',
          revenue: 1,
        },
      },
    ]);
  }

  // ─── Recent Invoices ──────────────────────────────────────────────────────

  async getRecentInvoices(
    filter: Record<string, any>,
    limit = 5,
  ): Promise<any[]> {
    // Strip date range from filter for recent invoices — we want the latest invoices
    // for the selected brand regardless of the selected time period
    const { dateOfIssue: _ignored, ...baseFilter } = filter;
    return this.invoiceModel
      .find({ ...baseFilter, isDeleted: false })
      .sort({ dateOfIssue: -1 })
      .limit(limit)
      .populate('clientId', 'firstName lastName')
      .populate('brandId', 'brandName')
      .select('invoiceNumber dateOfIssue totalAmount amountPaid status brandId')
      .lean()
      .exec();
  }

  // ─── Team Performance: per-user current sales in a date range ────────────

  async getUserSalesInPeriod(
    userIds: Types.ObjectId[],
    dateRange: { $gte: Date; $lte: Date } | null,
    brandFilter?: Types.ObjectId,
  ): Promise<{ userId: string; revenue: number }[]> {
    // Reattribute before restricting to the reps, so split-in revenue counts.
    const matchStage: Record<string, any> = { isDeleted: false };
    if (brandFilter) matchStage.brandId = brandFilter;

    return this.invoiceModel.aggregate([
      { $match: matchStage },
      ...revenueEventStages(),
      ...revenueDateMatch(dateRange),
      ...splitAttributionStages('revenueAmount', 'createdBy', 'attributedTo'),
      { $match: { createdBy: { $in: userIds } } },
      {
        $group: {
          _id: '$createdBy',
          revenue: { $sum: '$revenueAmount' },
        },
      },
      { $project: { _id: 0, userId: { $toString: '$_id' }, revenue: 1 } },
    ]);
  }

  // ─── Contributor Deep Dive: monthly revenue for one user in a year ────────

  async getContributorMonthlyRevenue(
    userId: string,
    year: number,
  ): Promise<{ month: number; revenue: number }[]> {
    const yearRange = {
      $gte: new Date(Date.UTC(year, 0, 1)),
      $lte: new Date(Date.UTC(year, 11, 31, 23, 59, 59, 999)),
    };
    const result = await this.invoiceModel.aggregate([
      { $match: { isDeleted: false } },
      ...revenueEventStages(),
      { $match: { revenueDate: yearRange } },
      ...splitAttributionStages('revenueAmount', 'createdBy', 'attributedTo'),
      { $match: { createdBy: new Types.ObjectId(userId) } },
      {
        $group: {
          _id: { $month: '$revenueDate' },
          revenue: { $sum: '$revenueAmount' },
        },
      },
      { $sort: { _id: 1 } },
    ]);

    const map = new Map(result.map((r) => [r._id, r.revenue]));
    return Array.from({ length: 12 }, (_, i) => ({
      month: i + 1,
      revenue: map.get(i + 1) ?? 0,
    }));
  }

  // ─── Contributor year-to-date total ──────────────────────────────────────

  async getContributorYearToDate(
    userId: string,
    year: number,
    dateRange?: { $gte: Date; $lte: Date } | null,
  ): Promise<number> {
    const range = dateRange ?? {
      $gte: new Date(Date.UTC(year, 0, 1)),
      $lte: new Date(Date.UTC(year, 11, 31, 23, 59, 59, 999)),
    };
    const result = await this.invoiceModel.aggregate([
      { $match: { isDeleted: false } },
      ...revenueEventStages(),
      { $match: { revenueDate: range } },
      ...splitAttributionStages('revenueAmount', 'createdBy', 'attributedTo'),
      { $match: { createdBy: new Types.ObjectId(userId) } },
      { $group: { _id: null, total: { $sum: '$revenueAmount' } } },
    ]);
    return result[0]?.total ?? 0;
  }

  // ─── User Dashboard: Weekly revenue for a month ──────────────────────────

  async getUserWeeklyRevenue(
    userId: string,
    year: number,
    month: number,
  ): Promise<{ week: number; revenue: number }[]> {
    const startOfMonth = new Date(Date.UTC(year, month - 1, 1));
    const endOfMonth = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999));

    const result = await this.invoiceModel.aggregate([
      { $match: { isDeleted: false } },
      ...revenueEventStages(),
      { $match: { revenueDate: { $gte: startOfMonth, $lte: endOfMonth } } },
      ...splitAttributionStages('revenueAmount', 'createdBy', 'attributedTo'),
      { $match: { createdBy: new Types.ObjectId(userId) } },
      {
        $group: {
          _id: { $ceil: { $divide: [{ $dayOfMonth: '$revenueDate' }, 7] } },
          revenue: { $sum: '$revenueAmount' },
        },
      },
      { $sort: { _id: 1 } },
    ]);

    const map = new Map(result.map((r) => [r._id, r.revenue]));
    // Return 4 weeks as per screenshot W1-W4
    return Array.from({ length: 4 }, (_, i) => ({
      week: i + 1,
      label: `W${i + 1}`,
      revenue: map.get(i + 1) ?? 0,
    }));
  }
}

import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Lead, LeadDocument, LeadStatus } from '../../leads/schemas/lead.schema';
import { Budget, BudgetDocument } from '../../budgets/schemas/budget.schema';
import { Invoice, InvoiceDocument, InvoiceStatus } from '../../invoices/schemas/invoice.schema';
import { User, UserDocument, JobRole, UserRole } from '../../users/schemas/user.schema';

// ─── Status group definitions ────────────────────────────────────────────────

const NEW_STATUSES = [LeadStatus.NEW];

const IN_PROGRESS_STATUSES = [
  LeadStatus.ASSIGNED,
  LeadStatus.IN_CONTACT,
  LeadStatus.SCHEDULE,
  LeadStatus.CONTACT_INITIATED,
  LeadStatus.STRONG_FOLLOWUP,
  LeadStatus.CONNECTED,
  LeadStatus.ON_HOLD,
  LeadStatus.UNCONTACTED,
  LeadStatus.OPEN_FOR_ALL,
  LeadStatus.EMAIL_ONLY,
  LeadStatus.INFORMATION_ONLY,
];

const CLOSED_STATUSES = [LeadStatus.PAID];

const FAILED_STATUSES = [
  LeadStatus.NOT_INTERESTED,
  LeadStatus.LOST,
  LeadStatus.CONTACT_LOST,
  LeadStatus.DUPLICATE,
  LeadStatus.INVALID,
  LeadStatus.FAKE_LEAD,
  LeadStatus.LANGUAGE_BARRIER,
  LeadStatus.NO_CONTACT,
  LeadStatus.NOT_CONNECTED,
  LeadStatus.REFUNDED,
  LeadStatus.UNABLE_TO_CATER,
  LeadStatus.INCORRECT_NO_EMAIL_ONLY,
  LeadStatus.STATUS_UNKNOWN,
  LeadStatus.OVERDUE,
];

// Admin view: Overdue is its own category (not merged into Failed)
const ADMIN_FAILED_STATUSES = FAILED_STATUSES.filter(
  (s) => s !== LeadStatus.OVERDUE,
);
const OVERDUE_STATUSES = [LeadStatus.OVERDUE];

// Map raw status → display group label
const STATUS_GROUP_MAP: Record<string, string> = {};
NEW_STATUSES.forEach((s) => (STATUS_GROUP_MAP[s] = 'New'));
IN_PROGRESS_STATUSES.forEach((s) => (STATUS_GROUP_MAP[s] = 'In Progress'));
CLOSED_STATUSES.forEach((s) => (STATUS_GROUP_MAP[s] = 'Closed'));
ADMIN_FAILED_STATUSES.forEach((s) => (STATUS_GROUP_MAP[s] = 'Failed'));
OVERDUE_STATUSES.forEach((s) => (STATUS_GROUP_MAP[s] = 'Overdue'));

@Injectable()
export class PpcDashboardService {
  constructor(
    @InjectModel(Lead.name) private leadModel: Model<LeadDocument>,
    @InjectModel(Budget.name) private budgetModel: Model<BudgetDocument>,
    @InjectModel(Invoice.name) private invoiceModel: Model<InvoiceDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
  ) {}

  async getOverview(
    user: { _id: string; role: UserRole; job?: JobRole },
    month?: string,
    year?: string,
    from?: string,
    to?: string,
  ) {
    const dateFilter = this.buildDateFilter(month, year, from, to);
    // PPC visibility partition by lead creator's job (Admin sees everything)
    Object.assign(dateFilter, await this.buildPpcVisibilityFilter(user));
    const budgetMonthFilter = this.buildBudgetMonthFilter(month, year, from, to);

    // Determine which month to use for weekly trend
    const trendMonth = month ?? this.currentMonthStr();

    // ── Run all 3 queries in parallel ──────────────────────────────────────
    const [leadData, budgetData, convertedCount] = await Promise.all([
      this.runLeadAggregation(dateFilter, trendMonth),
      this.runBudgetAggregation(budgetMonthFilter),
      this.getConvertedCount(dateFilter),
    ]);

    const kpis = leadData.kpis[0] ?? {
      totalLeads: 0,
      newLeads: 0,
      assigned: 0,
      failed: 0,
      unassigned: 0,
    };

    // Status breakdown → map to named groups
    const statusBreakdown = this.mapStatusBreakdown(leadData.statusBreakdown);

    // Weekly trend → ensure all 4 weeks present
    const weeklyTrend = this.normalizeWeeks(leadData.weeklyTrend);

    // Leads by source → ensure all 3 sources present
    const bySource = this.normalizeBySource(leadData.bySource);

    // Leads by brand
    const byBrand = leadData.byBrand.map((b: any) => ({
      brandId: b._id?.toString(),
      brandName: b.brandName ?? 'Unknown',
      total: b.total,
      assigned: b.assigned,
    }));

    return {
      month: trendMonth,
      kpis: {
        totalLeads: kpis.totalLeads,
        newLeads: kpis.newLeads,
        assigned: kpis.assigned,
        converted: convertedCount,
        failed: kpis.failed,
        unassigned: kpis.unassigned,
      },
      weeklyTrend,
      statusBreakdown,
      bySource,
      byBrand,
      budget: {
        totalAssigned: budgetData.totalAssigned,
        totalUsed: budgetData.totalUsed,
        totalCharge: budgetData.totalCharge,
      },
    };
  }

  /**
   * PPC visibility partition by lead creator's job, applied to the overview stats:
   *  - seoPpc user → only leads created by seoPpc users
   *  - regular PPC user → all leads except those created by seoPpc users
   * Admin (or any non-PPC role) → no restriction.
   */
  private async buildPpcVisibilityFilter(user: {
    role: UserRole;
    job?: JobRole;
  }): Promise<Record<string, any>> {
    if (user.role !== UserRole.PPC) return {};
    const seoPpcUsers = await this.userModel
      .find({ job: JobRole.SEOPPC, isDeleted: false })
      .select('_id')
      .exec();
    const seoPpcIds = seoPpcUsers.map((u) => new Types.ObjectId((u._id as any).toString()));
    if (user.job === JobRole.SEOPPC) {
      return { createdBy: { $in: seoPpcIds } };
    }
    return seoPpcIds.length ? { createdBy: { $nin: seoPpcIds } } : {};
  }

  // ─── Lead mega-aggregation (single round trip) ────────────────────────────

  private async runLeadAggregation(
    dateFilter: Record<string, any>,
    trendMonth: string,
  ) {
    const [y, m] = trendMonth.split('-').map(Number);
    const monthStart = new Date(y, m - 1, 1);
    const monthEnd = new Date(y, m, 1);

    const result = await this.leadModel.aggregate([
      { $match: { isDeleted: false, ...dateFilter } },
      {
        $facet: {
          // ── KPI counts ──────────────────────────────────────────────────
          kpis: [
            {
              $group: {
                _id: null,
                totalLeads: { $sum: 1 },
                newLeads: {
                  $sum: { $cond: [{ $in: ['$status', NEW_STATUSES] }, 1, 0] },
                },
                assigned: {
                  $sum: { $cond: [{ $ne: ['$assignedTo', null] }, 1, 0] },
                },
                failed: {
                  $sum: { $cond: [{ $in: ['$status', FAILED_STATUSES] }, 1, 0] },
                },
                unassigned: {
                  $sum: { $cond: [{ $eq: ['$assignedTo', null] }, 1, 0] },
                },
              },
            },
          ],

          // ── Status breakdown (donut) ─────────────────────────────────────
          statusBreakdown: [
            {
              $group: {
                _id: {
                  $switch: {
                    branches: [
                      { case: { $in: ['$status', NEW_STATUSES] }, then: 'new' },
                      { case: { $in: ['$status', IN_PROGRESS_STATUSES] }, then: 'inProgress' },
                      { case: { $in: ['$status', CLOSED_STATUSES] }, then: 'closed' },
                      { case: { $in: ['$status', FAILED_STATUSES] }, then: 'failed' },
                    ],
                    default: 'other',
                  },
                },
                count: { $sum: 1 },
              },
            },
          ],

          // ── Leads by source (bar chart) ──────────────────────────────────
          bySource: [
            { $group: { _id: '$source', count: { $sum: 1 } } },
          ],

          // ── Leads by brand (grouped bar: total vs assigned) ──────────────
          byBrand: [
            {
              $group: {
                _id: '$brandId',
                total: { $sum: 1 },
                assigned: {
                  $sum: { $cond: [{ $ne: ['$assignedTo', null] }, 1, 0] },
                },
              },
            },
            {
              $lookup: {
                from: 'brands',
                localField: '_id',
                foreignField: '_id',
                as: 'brand',
              },
            },
            { $unwind: { path: '$brand', preserveNullAndEmptyArrays: true } },
            {
              $project: {
                _id: 1,
                brandName: '$brand.brandName',
                total: 1,
                assigned: 1,
              },
            },
            { $sort: { brandName: 1 } },
          ],

          // ── Weekly trend (only for the specific month) ────────────────────
          weeklyTrend: [
            {
              $match: { createdAt: { $gte: monthStart, $lt: monthEnd } },
            },
            {
              $group: {
                _id: {
                  $switch: {
                    branches: [
                      {
                        case: { $lte: [{ $dayOfMonth: '$createdAt' }, 7] },
                        then: 'W1',
                      },
                      {
                        case: { $lte: [{ $dayOfMonth: '$createdAt' }, 14] },
                        then: 'W2',
                      },
                      {
                        case: { $lte: [{ $dayOfMonth: '$createdAt' }, 21] },
                        then: 'W3',
                      },
                    ],
                    default: 'W4',
                  },
                },
                count: { $sum: 1 },
              },
            },
            { $sort: { _id: 1 } },
          ],
        },
      },
    ]);

    return result[0];
  }

  // ─── Budget aggregation ───────────────────────────────────────────────────

  private async runBudgetAggregation(monthFilter: Record<string, any>) {
    const result = await this.budgetModel.aggregate([
      { $match: { isDeleted: false, ...monthFilter } },
      {
        $group: {
          _id: null,
          totalAssigned: { $sum: '$assignedAmount' },
          totalUsed: { $sum: '$usedAmount' },
          totalCharge: { $sum: '$chargeAmount' },
        },
      },
    ]);
    return result[0] ?? { totalAssigned: 0, totalUsed: 0, totalCharge: 0 };
  }

  // ─── Converted count (frontsell invoices paid/partially_paid) ─────────────

  private async getConvertedCount(dateFilter: Record<string, any>): Promise<number> {
    return this.leadModel.countDocuments({
      isDeleted: false,
      status: LeadStatus.PAID,
      ...dateFilter,
    });
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private mapStatusBreakdown(raw: { _id: string; count: number }[]) {
    const map: Record<string, number> = {};
    for (const r of raw) map[r._id] = r.count;
    return {
      new: map['new'] ?? 0,
      inProgress: map['inProgress'] ?? 0,
      closed: map['closed'] ?? 0,
      failed: map['failed'] ?? 0,
    };
  }

  private normalizeWeeks(raw: { _id: string; count: number }[]) {
    const map: Record<string, number> = {};
    for (const r of raw) map[r._id] = r.count;
    return [
      { week: 'W1', count: map['W1'] ?? 0 },
      { week: 'W2', count: map['W2'] ?? 0 },
      { week: 'W3', count: map['W3'] ?? 0 },
      { week: 'W4', count: map['W4'] ?? 0 },
    ];
  }

  private normalizeBySource(raw: { _id: string; count: number }[]) {
    const map: Record<string, number> = {};
    for (const r of raw) map[r._id] = r.count;
    return [
      { source: 'google', count: map['google'] ?? 0 },
      { source: 'meta', count: map['meta'] ?? 0 },
      { source: 'website', count: map['website'] ?? 0 },
    ];
  }

  private buildDateFilter(month?: string, year?: string, from?: string, to?: string): Record<string, any> {
    // Explicit date range takes priority
    if (from || to) {
      const gte = from ? new Date(`${from}T00:00:00.000Z`) : new Date(0);
      const lte = to ? new Date(`${to}T23:59:59.999Z`) : new Date();
      return { createdAt: { $gte: gte, $lte: lte } };
    }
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

  private buildBudgetMonthFilter(month?: string, year?: string, from?: string, to?: string): Record<string, any> {
    // When from/to provided, filter budgets whose month falls in range (YYYY-MM string comparison)
    if (from || to) {
      const filter: Record<string, any> = {};
      if (from) filter.$gte = from.slice(0, 7);
      if (to) filter.$lte = to.slice(0, 7);
      return { month: filter };
    }
    if (month) return { month };
    if (year) return { month: { $regex: `^${year}-` } };
    return {};
  }

  private currentMonthStr(): string {
    const now = new Date();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    return `${now.getFullYear()}-${m}`;
  }

  // ══════════════════════════════════════════════════════════════════════════
  // ADMIN — PPC Leads Overview stats
  // ══════════════════════════════════════════════════════════════════════════

  async getAdminOverview(month?: string, year?: string, brandId?: string, from?: string, to?: string) {
    const dateFilter = this.buildDateFilter(month, year, from, to);
    if (brandId) dateFilter['brandId'] = new Types.ObjectId(brandId);

    const budgetMonthFilter = this.buildBudgetMonthFilter(month, year, from, to);
    if (brandId) budgetMonthFilter['brandId'] = new Types.ObjectId(brandId);

    const [leadData, budgetData, convertedCount] = await Promise.all([
      this.runAdminLeadAggregation(dateFilter),
      this.runBudgetAggregation(budgetMonthFilter),
      this.getConvertedCount(
        brandId
          ? { ...dateFilter, brandId: new Types.ObjectId(brandId) }
          : dateFilter,
      ),
    ]);

    const kpis = leadData.kpis[0] ?? {
      totalLeads: 0,
      newLeads: 0,
      assigned: 0,
    };

    return {
      kpis: {
        totalLeads: kpis.totalLeads,
        new: kpis.newLeads,
        assigned: kpis.assigned,
        converted: convertedCount,
        budget: budgetData.totalAssigned,
        used: budgetData.totalUsed,
        charge: budgetData.totalCharge,
      },
      statusBreakdown: this.mapAdminStatusBreakdown(leadData.statusBreakdown),
      bySource: this.normalizeBySource(leadData.bySource),
      byBrand: leadData.byBrand.map((b: any) => ({
        brandId: b._id?.toString(),
        brandName: b.brandName ?? 'Unknown',
        total: b.total,
        assigned: b.assigned,
      })),
    };
  }

  private async runAdminLeadAggregation(filter: Record<string, any>) {
    const result = await this.leadModel.aggregate([
      { $match: { isDeleted: false, ...filter } },
      {
        $facet: {
          kpis: [
            {
              $group: {
                _id: null,
                totalLeads: { $sum: 1 },
                newLeads: {
                  $sum: { $cond: [{ $in: ['$status', NEW_STATUSES] }, 1, 0] },
                },
                assigned: {
                  $sum: { $cond: [{ $ne: ['$assignedTo', null] }, 1, 0] },
                },
              },
            },
          ],
          statusBreakdown: [
            {
              $group: {
                _id: {
                  $switch: {
                    branches: [
                      { case: { $in: ['$status', NEW_STATUSES] }, then: 'new' },
                      { case: { $in: ['$status', IN_PROGRESS_STATUSES] }, then: 'inProgress' },
                      { case: { $in: ['$status', CLOSED_STATUSES] }, then: 'closed' },
                      { case: { $in: ['$status', ADMIN_FAILED_STATUSES] }, then: 'failed' },
                      { case: { $in: ['$status', OVERDUE_STATUSES] }, then: 'overdue' },
                    ],
                    default: 'other',
                  },
                },
                count: { $sum: 1 },
              },
            },
          ],
          bySource: [
            { $group: { _id: '$source', count: { $sum: 1 } } },
          ],
          byBrand: [
            {
              $group: {
                _id: '$brandId',
                total: { $sum: 1 },
                assigned: {
                  $sum: { $cond: [{ $ne: ['$assignedTo', null] }, 1, 0] },
                },
              },
            },
            {
              $lookup: {
                from: 'brands',
                localField: '_id',
                foreignField: '_id',
                as: 'brand',
              },
            },
            { $unwind: { path: '$brand', preserveNullAndEmptyArrays: true } },
            {
              $project: {
                _id: 1,
                brandName: '$brand.brandName',
                total: 1,
                assigned: 1,
              },
            },
            { $sort: { brandName: 1 } },
          ],
        },
      },
    ]);
    return result[0];
  }

  private mapAdminStatusBreakdown(raw: { _id: string; count: number }[]) {
    const map: Record<string, number> = {};
    for (const r of raw) map[r._id] = r.count;
    return {
      new: map['new'] ?? 0,
      inProgress: map['inProgress'] ?? 0,
      closed: map['closed'] ?? 0,
      failed: map['failed'] ?? 0,
      overdue: map['overdue'] ?? 0,
    };
  }

  // ══════════════════════════════════════════════════════════════════════════
  // ADMIN — Paginated records table
  // ══════════════════════════════════════════════════════════════════════════

  async getAdminRecords(
    month?: string,
    year?: string,
    brandId?: string,
    source?: string,
    status?: string,
    search?: string,
    page = 1,
    limit = 20,
    from?: string,
    to?: string,
  ) {
    const filter: Record<string, any> = { isDeleted: false };

    const dateFilter = this.buildDateFilter(month, year, from, to);
    Object.assign(filter, dateFilter);

    if (brandId) filter.brandId = new Types.ObjectId(brandId);
    if (source) filter.source = source;
    if (status) filter.status = status;
    if (search) {
      const regex = new RegExp(search, 'i');
      filter.$or = [{ fullName: regex }, { email: regex }, { phone: regex }];
    }

    const skip = (+page - 1) * +limit;

    const [data, total] = await Promise.all([
      this.leadModel
        .find(filter)
        .populate('brandId', 'brandName')
        .populate('assignedTo', 'name email')
        .populate('createdBy', 'name email')
        .select('fullName phone email source status assignedTo brandId createdBy createdAt')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(+limit)
        .lean()
        .exec(),
      this.leadModel.countDocuments(filter),
    ]);

    // Attach grouped status label for the Status column
    const records = data.map((lead: any) => ({
      _id: lead._id,
      fullName: lead.fullName,
      phone: lead.phone,
      email: lead.email,
      brand: lead.brandId,
      source: lead.source,
      status: lead.status,
      statusGroup: STATUS_GROUP_MAP[lead.status] ?? 'Other',
      assignedTo: lead.assignedTo ?? null,
      createdBy: lead.createdBy,
      date: lead.createdAt,
    }));

    const totalPages = Math.ceil(total / +limit);
    return {
      data: records,
      totalDocuments: total,
      totalPages,
      previousPage: +page > 1 ? +page - 1 : null,
      nextPage: +page < totalPages ? +page + 1 : null,
    };
  }
}

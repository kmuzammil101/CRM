import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Lead, LeadDocument, LeadStatus } from '../schemas/lead.schema';
import { User, UserDocument, JobRole, UserRole } from '../../users/schemas/user.schema';

@Injectable()
export class LeadsRepository {
  constructor(
    @InjectModel(Lead.name) private leadModel: Model<LeadDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
  ) {}

  async create(data: Partial<Lead>): Promise<LeadDocument> {
    return new this.leadModel(data).save();
  }

  /**
   * Insert many leads in one round-trip. `ordered: false` so a failure on one
   * document doesn't abort the rest — the caller has already validated each row,
   * so this mainly guards against unexpected DB-level errors.
   */
  async createMany(data: Partial<Lead>[]): Promise<LeadDocument[]> {
    return this.leadModel.insertMany(data, { ordered: false });
  }

  async findAll(
    query: Record<string, any>,
    skip: number,
    limit: number,
    sortOrder: 'asc' | 'desc' = 'desc',
  ): Promise<{ data: LeadDocument[]; total: number }> {
    const filter = { ...query, isDeleted: false };
    const [data, total] = await Promise.all([
      this.leadModel
        .find(filter)
        .populate('brandId', 'brandName')
        .populate('createdBy', 'name email')
        .populate('assignedTo', 'name email role job')
        .sort({ createdAt: sortOrder === 'asc' ? 1 : -1 })
        .skip(skip)
        .limit(limit)
        .exec(),
      this.leadModel.countDocuments(filter),
    ]);
    return { data, total };
  }

  async findById(id: string): Promise<LeadDocument | null> {
    return this.leadModel
      .findOne({ _id: id, isDeleted: false })
      .populate('brandId', 'brandName currency country')
      .populate('createdBy', 'name email')
      .populate('assignedTo', 'name email role job')
      .exec();
  }

  async update(id: string, data: Record<string, any>): Promise<LeadDocument | null> {
    return this.leadModel.findByIdAndUpdate(id, data, { returnDocument: 'after' }).exec();
  }

  async updateStatus(
    id: string,
    data: { status: LeadStatus; followUpDate?: Date; historyEntry?: Record<string, any> },
  ): Promise<LeadDocument | null> {
    const { historyEntry, ...fields } = data;
    const update: Record<string, any> = { $set: fields };
    if (historyEntry) {
      update.$push = { statusHistory: historyEntry };
    }
    return this.leadModel.findByIdAndUpdate(id, update, { returnDocument: 'after' }).exec();
  }

  async softDelete(id: string): Promise<LeadDocument | null> {
    return this.leadModel
      .findByIdAndUpdate(id, { isDeleted: true, deletedAt: new Date() }, { returnDocument: 'after' })
      .exec();
  }

  async markOverdueAssigned(): Promise<number> {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const result = await this.leadModel.updateMany(
      {
        status: LeadStatus.ASSIGNED,
        assignedAt: { $lte: cutoff },
        isDeleted: false,
      },
      { status: LeadStatus.OVERDUE },
    ).exec();
    return result.modifiedCount;
  }

  /** Bulk assign multiple leads — status is ASSIGNED (frontsell) or ASSIGN_TO_LEAD (teamlead) */
  async bulkAssign(
    leadIds: Types.ObjectId[],
    assignedTo: Types.ObjectId,
    status: LeadStatus = LeadStatus.ASSIGNED,
    extraFilter: Record<string, any> = {},
  ): Promise<number> {
    const result = await this.leadModel.updateMany(
      { _id: { $in: leadIds }, isDeleted: false, ...extraFilter },
      {
        assignedTo,
        status,
        ...(status === LeadStatus.ASSIGNED ? { assignedAt: new Date() } : {}),
      },
    );
    return result.modifiedCount;
  }

  /** Single-query tab counts — total, unassigned, and per-status breakdown */
  async getTabCounts(baseFilter: Record<string, any>): Promise<Record<string, number>> {
    const result = await this.leadModel.aggregate([
      { $match: { ...baseFilter, isDeleted: false } },
      {
        $facet: {
          all: [{ $count: 'count' }],
          unassigned: [{ $match: { assignedTo: null } }, { $count: 'count' }],
          byStatus: [{ $group: { _id: '$status', count: { $sum: 1 } } }],
        },
      },
    ]);

    const r = result[0];
    const counts: Record<string, number> = {
      all: r.all[0]?.count ?? 0,
      unassigned: r.unassigned[0]?.count ?? 0,
    };
    for (const entry of r.byStatus) {
      counts[entry._id] = entry.count;
    }
    return counts;
  }

  /** Today's sidebar stats: count, yesterday delta, breakdown by source */
  async getTodayStats(createdByFilter?: Types.ObjectId): Promise<{
    todayCount: number;
    yesterdayCount: number;
    bySource: Record<string, number>;
  }> {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const yesterdayStart = new Date(todayStart);
    yesterdayStart.setDate(yesterdayStart.getDate() - 1);

    const baseMatch: Record<string, any> = { isDeleted: false };
    if (createdByFilter) baseMatch.createdBy = createdByFilter;

    const result = await this.leadModel.aggregate([
      { $match: baseMatch },
      {
        $facet: {
          today: [
            { $match: { createdAt: { $gte: todayStart } } },
            { $count: 'count' },
          ],
          yesterday: [
            { $match: { createdAt: { $gte: yesterdayStart, $lt: todayStart } } },
            { $count: 'count' },
          ],
          bySource: [
            { $match: { createdAt: { $gte: todayStart } } },
            { $group: { _id: '$source', count: { $sum: 1 } } },
          ],
        },
      },
    ]);

    const r = result[0];
    const bySource: Record<string, number> = {};
    for (const s of r.bySource) bySource[s._id] = s.count;

    return {
      todayCount: r.today[0]?.count ?? 0,
      yesterdayCount: r.yesterday[0]?.count ?? 0,
      bySource,
    };
  }

  async getUserById(userId: string): Promise<UserDocument | null> {
    return this.userModel.findOne({ _id: userId, isDeleted: false }).exec();
  }

  /**
   * IDs of all users whose job is seoPpc.
   * Used to partition PPC visibility: seoPpc users see only seoPpc-created leads,
   * while regular PPC users see everything except seoPpc-created leads.
   */
  async getSeoPpcUserIds(): Promise<Types.ObjectId[]> {
    const users = await this.userModel
      .find({ job: JobRole.SEOPPC, isDeleted: false })
      .select('_id')
      .exec();
    return users.map((u) => new Types.ObjectId((u._id as any).toString()));
  }

  async getDistinctLocations(): Promise<{ countries: string[]; states: string[]; cities: string[] }> {
    const [countries, states, cities] = await Promise.all([
      this.leadModel.distinct('country', { isDeleted: false, country: { $nin: [null, ''] } }),
      this.leadModel.distinct('state', { isDeleted: false, state: { $nin: [null, ''] } }),
      this.leadModel.distinct('city', { isDeleted: false, city: { $nin: [null, ''] } }),
    ]);
    return {
      countries: (countries as string[]).sort(),
      states: (states as string[]).sort(),
      cities: (cities as string[]).sort(),
    };
  }

  async updateLeadPaidByEmail(email: string, revenueToAdd: number): Promise<void> {
    const lead = await this.leadModel
      .findOne({ email: email.toLowerCase(), isDeleted: false })
      .sort({ createdAt: -1 })
      .exec();
    if (!lead) return;
    await this.leadModel
      .findByIdAndUpdate(lead._id, {
        status: LeadStatus.PAID,
        $inc: { revenue: revenueToAdd },
      })
      .exec();
  }

  /**
   * Reverses a payment sync when a paid invoice is deleted. On the latest lead
   * for this email: subtracts the invoice's revenue (never below 0) and, if the
   * lead is still marked PAID, reverts it to its previous (pre-payment) status so
   * it no longer counts as a conversion. Mirrors updateLeadPaidByEmail.
   */
  async revertLeadPaidByEmail(
    email: string,
    revenueToSubtract: number,
  ): Promise<void> {
    const lead = await this.leadModel
      .findOne({ email: email.toLowerCase(), isDeleted: false })
      .sort({ createdAt: -1 })
      .exec();
    if (!lead) return;

    const update: Record<string, any> = {
      revenue: Math.max(0, (lead.revenue ?? 0) - revenueToSubtract),
    };

    // Only revert status if it's still PAID — don't stomp a later manual change.
    if (lead.status === LeadStatus.PAID) {
      // The auto-payment sync doesn't record a history entry, so the most recent
      // non-PAID history status is what the lead was before it was paid.
      const prior = [...(lead.statusHistory ?? [])]
        .reverse()
        .find((h) => h.status !== LeadStatus.PAID);
      update.status = prior?.status ?? LeadStatus.SUBMITTED;
    }

    await this.leadModel.findByIdAndUpdate(lead._id, update).exec();
  }

  /**
   * Adjusts the latest lead for an email after a refund/chargeback deduction:
   * subtracts `amount` from its revenue (never below 0) and, only when
   * `revertStatus` is true (the invoice is now fully refunded) and the lead is
   * still PAID, reverts it to its previous status. Partial refunds keep PAID.
   */
  async adjustLeadForRefund(
    email: string,
    amount: number,
    revertStatus: boolean,
  ): Promise<void> {
    const lead = await this.leadModel
      .findOne({ email: email.toLowerCase(), isDeleted: false })
      .sort({ createdAt: -1 })
      .exec();
    if (!lead) return;

    const update: Record<string, any> = {
      revenue: Math.max(0, (lead.revenue ?? 0) - amount),
    };
    if (revertStatus && lead.status === LeadStatus.PAID) {
      const prior = [...(lead.statusHistory ?? [])]
        .reverse()
        .find((h) => h.status !== LeadStatus.PAID);
      update.status = prior?.status ?? LeadStatus.SUBMITTED;
    }
    await this.leadModel.findByIdAndUpdate(lead._id, update).exec();
  }

  /** Adds revenue back to the lead (reverses adjustLeadForRefund — used when chargeback WON). */
  async adjustLeadForRevert(email: string, amount: number): Promise<void> {
    const lead = await this.leadModel
      .findOne({ email: email.toLowerCase(), isDeleted: false })
      .sort({ createdAt: -1 })
      .exec();
    if (!lead) return;

    await this.leadModel
      .findByIdAndUpdate(lead._id, {
        revenue: (lead.revenue ?? 0) + amount,
      })
      .exec();
  }

  /** Get frontsell users for the assign dropdown */
  async getFrontsellUsers(): Promise<UserDocument[]> {
    return this.userModel
      .find({ job: JobRole.FRONTSELL, isDeleted: false })
      .select('_id name email job')
      .sort({ name: 1 })
      .exec();
  }

  /** Get all TeamLead users for PPC assign dropdown */
  async getTeamLeads(): Promise<UserDocument[]> {
    return this.userModel
      .find({ role: UserRole.TEAMLEAD, isDeleted: false })
      .select('_id name email role')
      .sort({ name: 1 })
      .exec();
  }

  /** Get frontsell users filtered to a specific set of IDs (for TeamLead scoping) */
  async getFrontsellUsersByIds(ids: Types.ObjectId[]): Promise<UserDocument[]> {
    if (!ids.length) return [];
    return this.userModel
      .find({ _id: { $in: ids }, job: JobRole.FRONTSELL, isDeleted: false })
      .select('_id name email job')
      .sort({ name: 1 })
      .exec();
  }

  /** TeamLead dashboard — all stats scoped to their frontsell team members */
  async getTeamLeadDashboard(frontsellUserIds: Types.ObjectId[]): Promise<{
    totalLeads: number;
    unassigned: number;
    assigned: number;
    conversions: number;
    weeklyTrend: { label: string; count: number }[];
    statusBreakdown: { status: string; count: number }[];
    sourceBreakdown: { source: string; count: number }[];
    recentLeads: LeadDocument[];
  }> {
    if (!frontsellUserIds.length) {
      return {
        totalLeads: 0,
        unassigned: await this.leadModel.countDocuments({ assignedTo: null, status: LeadStatus.NEW, isDeleted: false }),
        assigned: 0,
        conversions: 0,
        weeklyTrend: [],
        statusBreakdown: [],
        sourceBreakdown: [],
        recentLeads: [],
      };
    }

    const teamMatch = { assignedTo: { $in: frontsellUserIds }, isDeleted: false };
    const eightWeeksAgo = new Date();
    eightWeeksAgo.setDate(eightWeeksAgo.getDate() - 56);

    const [statResult, weeklyTrend, statusBreakdown, sourceBreakdown, recentLeads, unassignedCount] =
      await Promise.all([
        this.leadModel.aggregate([
          { $match: teamMatch },
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              conversions: { $sum: { $cond: [{ $eq: ['$status', LeadStatus.PAID] }, 1, 0] } },
            },
          },
        ]),
        this.leadModel.aggregate([
          { $match: { ...teamMatch, createdAt: { $gte: eightWeeksAgo } } },
          {
            $group: {
              _id: { year: { $isoWeekYear: '$createdAt' }, week: { $isoWeek: '$createdAt' } },
              count: { $sum: 1 },
            },
          },
          { $sort: { '_id.year': 1, '_id.week': 1 } },
        ]),
        this.leadModel.aggregate([
          { $match: teamMatch },
          { $group: { _id: '$status', count: { $sum: 1 } } },
          { $sort: { count: -1 } },
          { $limit: 10 },
        ]),
        this.leadModel.aggregate([
          { $match: teamMatch },
          { $group: { _id: '$source', count: { $sum: 1 } } },
          { $sort: { count: -1 } },
        ]),
        this.leadModel
          .find(teamMatch)
          .populate('brandId', 'brandName')
          .populate('assignedTo', 'name email')
          .populate('createdBy', 'name')
          .sort({ createdAt: -1 })
          .limit(10)
          .exec(),
        this.leadModel.countDocuments({ assignedTo: null, status: LeadStatus.NEW, isDeleted: false }),
      ]);

    const s = statResult[0] ?? { total: 0, conversions: 0 };

    return {
      totalLeads: s.total,
      unassigned: unassignedCount,
      assigned: s.total,
      conversions: s.conversions,
      weeklyTrend: (weeklyTrend as any[]).map((w) => ({
        label: `${w._id.year}-W${String(w._id.week).padStart(2, '0')}`,
        count: w.count,
      })),
      statusBreakdown: (statusBreakdown as any[]).map((s) => ({ status: s._id, count: s.count })),
      sourceBreakdown: (sourceBreakdown as any[]).map((s) => ({ source: s._id, count: s.count })),
      recentLeads,
    };
  }
}

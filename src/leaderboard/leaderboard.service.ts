import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Invoice, InvoiceDocument } from '../invoices/schemas/invoice.schema';
import { InvoiceStatus } from '../invoices/schemas/invoice.schema';
import { JobRole } from '../users/schemas/user.schema';
import { Team, TeamDocument } from '../teams/schemas/team.schema';
import { TeamMonthsRepository } from '../team-months/repositories/team-months.repository';
import { splitAttributionStages } from '../common/utils/split-attribution';

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  value: number;
}

/** One team with its single best rep (of the board's job) for the month. */
export interface TeamTopRep {
  rank: number;
  teamId: string;
  teamName: string;
  topRep: { userId: string; name: string; value: number };
}

export interface LeaderboardData {
  day: LeaderboardEntry[];
  month: LeaderboardEntry[];
  teams: TeamTopRep[];
}

const PAID_STATUSES = [InvoiceStatus.PAID, InvoiceStatus.PARTIALLY_PAID];

@Injectable()
export class LeaderboardService {
  constructor(
    @InjectModel(Invoice.name) private readonly invoiceModel: Model<InvoiceDocument>,
    @InjectModel(Team.name) private readonly teamModel: Model<TeamDocument>,
    private readonly teamMonthsRepository: TeamMonthsRepository,
  ) {}

  async compute(): Promise<LeaderboardData> {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const userStartMap = await this.getUserPeriodStartMap();
    const enrolledIds = this.enrolledIdsFrom(userStartMap);

    const [day, month, teams] = await Promise.all([
      this.topByRevenue(todayStart, JobRole.FRONTSELL, enrolledIds),
      this.topByUniqueClients(userStartMap, monthStart, enrolledIds),
      this.topRepPerTeam(
        userStartMap,
        monthStart,
        JobRole.FRONTSELL,
        enrolledIds,
      ),
    ]);

    return { day, month, teams };
  }

  /**
   * User ids enrolled in an open team-month (the keys of the period-start map),
   * or null when none are open — signalling "no restriction" so the boards fall
   * back to showing everyone. Boards pass this to hide non-enrolled users.
   */
  enrolledIdsFrom(userStartMap: Map<string, Date>): string[] | null {
    return userStartMap.size ? Array.from(userStartMap.keys()) : null;
  }

  /**
   * Per-user month start: a user whose team has an OPEN custom month counts
   * from that period's startDate; everyone else falls back to the calendar
   * month start. Shared with the upsell board.
   */
  getUserPeriodStartMap(): Promise<Map<string, Date>> {
    return this.teamMonthsRepository.getOpenPeriodStartByUser();
  }

  /**
   * Restricts the ranked user (`_id` after the group-by-createdBy) to those
   * enrolled in an open team-month. Empty/null enrolledIds → no restriction, so
   * when NO period is open the board safely falls back to showing everyone.
   * Compared via $toString to tolerate legacy string-stored createdBy refs.
   */
  private enrolledMatch(enrolledIds: string[] | null): any[] {
    if (!enrolledIds || enrolledIds.length === 0) return [];
    return [{ $match: { $expr: { $in: [{ $toString: '$_id' }, enrolledIds] } } }];
  }

  /**
   * Builds an aggregation expression that resolves, per invoice, the month
   * "since" date for its creator — their team's open-period start when present,
   * otherwise the calendar fallback.
   */
  private buildUserSinceExpr(
    userStartMap: Map<string, Date>,
    fallback: Date,
  ): any {
    if (userStartMap.size === 0) return fallback;
    const branches = Array.from(userStartMap.entries()).map(
      ([userId, start]) => ({
        case: { $eq: [{ $toString: '$createdBy' }, userId] },
        then: start,
      }),
    );
    return { $switch: { branches, default: fallback } };
  }

  /**
   * Explodes each invoice's in-window payments into per-rep revenue events,
   * honoring refund/chargeback attribution (negative, direct-to-rep) and
   * commission splits. Legacy invoices (no paymentHistory) fall back to a single
   * event using amountPaid. After these stages each doc has `_rev` (USD, may be
   * negative) keyed on the effective `createdBy`. `since` is a Date or the field
   * ref '$userSince'.
   */
  private revenueEventStages(since: Date | string): any[] {
    return [
      {
        $addFields: {
          _events: {
            $cond: [
              { $gt: [{ $size: { $ifNull: ['$paymentHistory', []] } }, 0] },
              {
                $map: {
                  input: {
                    $filter: {
                      input: '$paymentHistory',
                      as: 'p',
                      cond: { $gte: ['$$p.createdAt', since] },
                    },
                  },
                  as: 'p',
                  in: {
                    amt: { $ifNull: ['$$p.amountUsd', '$$p.amount'] },
                    attributedTo: '$$p.attributedTo',
                  },
                },
              },
              {
                $cond: [
                  { $gte: ['$updatedAt', since] },
                  [{ amt: '$amountPaid', attributedTo: null }],
                  [],
                ],
              },
            ],
          },
        },
      },
      { $unwind: '$_events' },
      { $set: { _rev: '$_events.amt', attributedTo: '$_events.attributedTo' } },
      { $match: { _rev: { $ne: 0 } } },
      ...splitAttributionStages('_rev', 'createdBy', 'attributedTo'),
    ];
  }

  /**
   * Hybrid revenue aggregation:
   * - Invoices WITH paymentHistory → sum entries where paymentHistory.createdAt >= since
   * - Invoices WITHOUT paymentHistory (legacy) → use amountPaid if updatedAt >= since
   */
  async topByRevenue(
    since: Date,
    job: JobRole,
    enrolledIds: string[] | null = null,
  ): Promise<LeaderboardEntry[]> {
    const results = await this.invoiceModel.aggregate([
      {
        $match: {
          isDeleted: false,
          status: { $in: PAID_STATUSES },
          amountPaid: { $gt: 0 },
        },
      },
      ...this.revenueEventStages(since),
      { $group: { _id: '$createdBy', value: { $sum: '$_rev' } } },
      { $match: { value: { $gt: 0 } } },
      ...this.enrolledMatch(enrolledIds),
      {
        $lookup: {
          from: 'users',
          localField: '_id',
          foreignField: '_id',
          as: 'user',
        },
      },
      { $unwind: '$user' },
      { $match: { 'user.job': job, 'user.isDeleted': false } },
      { $sort: { value: -1 } },
      { $limit: 5 },
      { $project: { _id: 0, userId: '$_id', name: '$user.name', value: 1 } },
    ]);

    return results.map((entry, i) => ({ rank: i + 1, ...entry }));
  }

  /**
   * Total revenue per user over the month period, ranked by raw amount (USD).
   * Like topByRevenue but uses each user's custom-month start (open team period)
   * instead of a single fallback date.
   */
  async topByRevenueForPeriod(
    userStartMap: Map<string, Date>,
    fallback: Date,
    job: JobRole,
    enrolledIds: string[] | null = null,
  ): Promise<LeaderboardEntry[]> {
    const userSinceExpr = this.buildUserSinceExpr(userStartMap, fallback);
    const results = await this.invoiceModel.aggregate([
      {
        $match: {
          isDeleted: false,
          status: { $in: PAID_STATUSES },
          amountPaid: { $gt: 0 },
        },
      },
      { $addFields: { userSince: userSinceExpr } },
      ...this.revenueEventStages('$userSince'),
      { $group: { _id: '$createdBy', value: { $sum: '$_rev' } } },
      { $match: { value: { $gt: 0 } } },
      ...this.enrolledMatch(enrolledIds),
      {
        $lookup: {
          from: 'users',
          localField: '_id',
          foreignField: '_id',
          as: 'user',
        },
      },
      { $unwind: '$user' },
      { $match: { 'user.job': job, 'user.isDeleted': false } },
      { $sort: { value: -1 } },
      { $limit: 5 },
      { $project: { _id: 0, userId: '$_id', name: '$user.name', value: 1 } },
    ]);

    return results.map((entry, i) => ({ rank: i + 1, ...entry }));
  }

  async topByRevenueTargetProgress(
    userStartMap: Map<string, Date>,
    fallback: Date,
    job: JobRole,
    enrolledIds: string[] | null = null,
  ): Promise<LeaderboardEntry[]> {
    const userSinceExpr = this.buildUserSinceExpr(userStartMap, fallback);
    const results = await this.invoiceModel.aggregate([
      {
        $match: {
          isDeleted: false,
          status: { $in: PAID_STATUSES },
          amountPaid: { $gt: 0 },
        },
      },
      { $addFields: { userSince: userSinceExpr } },
      ...this.revenueEventStages('$userSince'),
      { $group: { _id: '$createdBy', revenue: { $sum: '$_rev' } } },
      { $match: { revenue: { $gt: 0 } } },
      ...this.enrolledMatch(enrolledIds),
      {
        $lookup: {
          from: 'users',
          localField: '_id',
          foreignField: '_id',
          as: 'user',
        },
      },
      { $unwind: '$user' },
      { $match: { 'user.job': job, 'user.isDeleted': false } },
      {
        $project: {
          _id: 0,
          userId: '$_id',
          name: '$user.name',
          revenue: 1,
          targetAmount: { $ifNull: ['$user.target.amount', 0] },
        },
      },
      {
        $addFields: {
          value: {
            $cond: {
              if: { $gt: ['$targetAmount', 0] },
              then: {
                $min: [
                  { $round: [{ $multiply: [{ $divide: ['$revenue', '$targetAmount'] }, 100] }, 0] },
                  100,
                ],
              },
              else: 0,
            },
          },
        },
      },
      { $sort: { value: -1 } },
      { $limit: 5 },
      { $project: { userId: 1, name: 1, value: 1 } },
    ]);

    return results.map((entry, i) => ({ rank: i + 1, ...entry }));
  }

  /**
   * Per-user month revenue (USD) for a job, for ALL users (no top-5 cut).
   * Same pipeline as topByRevenueForPeriod minus the limit — used to derive the
   * best rep of each team.
   */
  private async revenueByUserForPeriod(
    userStartMap: Map<string, Date>,
    fallback: Date,
    job: JobRole,
    enrolledIds: string[] | null = null,
  ): Promise<Array<{ userId: any; name: string; value: number }>> {
    const userSinceExpr = this.buildUserSinceExpr(userStartMap, fallback);
    return this.invoiceModel.aggregate([
      {
        $match: {
          isDeleted: false,
          status: { $in: PAID_STATUSES },
          amountPaid: { $gt: 0 },
        },
      },
      { $addFields: { userSince: userSinceExpr } },
      ...this.revenueEventStages('$userSince'),
      { $group: { _id: '$createdBy', value: { $sum: '$_rev' } } },
      { $match: { value: { $gt: 0 } } },
      ...this.enrolledMatch(enrolledIds),
      {
        $lookup: {
          from: 'users',
          localField: '_id',
          foreignField: '_id',
          as: 'user',
        },
      },
      { $unwind: '$user' },
      { $match: { 'user.job': job, 'user.isDeleted': false } },
      { $project: { _id: 0, userId: '$_id', name: '$user.name', value: 1 } },
    ]);
  }

  /**
   * For every team, the single best rep of `job` this month by revenue (USD),
   * with teams ranked by their top rep's revenue. A team contributes only if it
   * has at least one qualifying member/lead who earned revenue in the window.
   * Candidates are the team's members plus its lead; the same enrollment +
   * per-user period rules as the individual boards apply.
   *
   * Note: this uses REVENUE for both boards (the natural "top performer"), even
   * though the frontsell month board itself ranks individuals by unique clients.
   */
  async topRepPerTeam(
    userStartMap: Map<string, Date>,
    fallback: Date,
    job: JobRole,
    enrolledIds: string[] | null = null,
  ): Promise<TeamTopRep[]> {
    const [revByUser, teams] = await Promise.all([
      this.revenueByUserForPeriod(userStartMap, fallback, job, enrolledIds),
      this.teamModel
        .find({ isDeleted: false })
        .select('teamName users assignTeamLead')
        .lean()
        .exec(),
    ]);

    const revMap = new Map(
      revByUser.map((r) => [r.userId.toString(), r]),
    );

    const teamTops: Omit<TeamTopRep, 'rank'>[] = [];
    for (const team of teams as any[]) {
      // Candidates: members + the team lead (a lead who sells can be the top rep).
      const candidateIds = new Set<string>();
      for (const u of team.users ?? []) {
        candidateIds.add((u?._id ? u._id : u).toString());
      }
      if (team.assignTeamLead) {
        candidateIds.add(team.assignTeamLead.toString());
      }

      let top: { userId: string; name: string; value: number } | null = null;
      for (const id of candidateIds) {
        const entry = revMap.get(id);
        if (entry && (!top || entry.value > top.value)) {
          top = { userId: id, name: entry.name, value: entry.value };
        }
      }

      if (top) {
        teamTops.push({
          teamId: team._id.toString(),
          teamName: team.teamName,
          topRep: top,
        });
      }
    }

    teamTops.sort((a, b) => b.topRep.value - a.topRep.value);
    return teamTops.map((t, i) => ({ rank: i + 1, ...t }));
  }

  private async topByUniqueClients(
    userStartMap: Map<string, Date>,
    fallback: Date,
    enrolledIds: string[] | null = null,
  ): Promise<LeaderboardEntry[]> {
    const userSinceExpr = this.buildUserSinceExpr(userStartMap, fallback);
    const results = await this.invoiceModel.aggregate([
      {
        $match: {
          isDeleted: false,
          status: { $in: PAID_STATUSES },
          amountPaid: { $gt: 0 },
        },
      },
      { $addFields: { userSince: userSinceExpr } },
      {
        $project: {
          createdBy: 1,
          clientId: 1,
          paidInRange: {
            $cond: {
              if: { $gt: [{ $size: '$paymentHistory' }, 0] },
              then: {
                $gt: [
                  {
                    $size: {
                      $filter: {
                        input: '$paymentHistory',
                        cond: { $gte: ['$$this.createdAt', '$userSince'] },
                      },
                    },
                  },
                  0,
                ],
              },
              else: { $gte: ['$updatedAt', '$userSince'] },
            },
          },
        },
      },
      { $match: { paidInRange: true } },
      {
        $group: {
          _id: '$createdBy',
          clients: { $addToSet: '$clientId' },
        },
      },
      ...this.enrolledMatch(enrolledIds),
      { $project: { value: { $size: '$clients' } } },
      {
        $lookup: {
          from: 'users',
          localField: '_id',
          foreignField: '_id',
          as: 'user',
        },
      },
      { $unwind: '$user' },
      { $match: { 'user.job': JobRole.FRONTSELL, 'user.isDeleted': false } },
      { $sort: { value: -1 } },
      { $limit: 5 },
      { $project: { _id: 0, userId: '$_id', name: '$user.name', value: 1 } },
    ]);

    return results.map((entry, i) => ({ rank: i + 1, ...entry }));
  }
}

import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  TeamMonth,
  TeamMonthDocument,
  TeamMonthStatus,
} from '../schemas/team-month.schema';
import {
  Invoice,
  InvoiceDocument,
} from '../../invoices/schemas/invoice.schema';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { splitAttributionStages } from '../../common/utils/split-attribution';

@Injectable()
export class TeamMonthsRepository {
  constructor(
    @InjectModel(TeamMonth.name)
    private readonly teamMonthModel: Model<TeamMonthDocument>,
    @InjectModel(Invoice.name)
    private readonly invoiceModel: Model<InvoiceDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
  ) {}

  async create(data: Partial<TeamMonth>): Promise<TeamMonthDocument> {
    return new this.teamMonthModel(data).save();
  }

  async findOpenByTeam(teamId: string): Promise<TeamMonthDocument | null> {
    return this.teamMonthModel
      .findOne({
        teamId: new Types.ObjectId(teamId),
        status: TeamMonthStatus.OPEN,
        isDeleted: false,
      })
      .exec();
  }

  /**
   * Maps each user who belongs to a team with an OPEN custom month to that
   * period's startDate. Used by the leaderboard so a user's monthly value
   * follows their team's flexible month instead of the calendar month.
   */
  async getOpenPeriodStartByUser(): Promise<Map<string, Date>> {
    const open = await this.teamMonthModel
      .find({ status: TeamMonthStatus.OPEN, isDeleted: false })
      .select('startDate userTargets.userId')
      .lean()
      .exec();

    const map = new Map<string, Date>();
    for (const period of open) {
      for (const t of period.userTargets ?? []) {
        map.set(t.userId.toString(), period.startDate);
      }
    }
    return map;
  }

  async findByTeamAndLabel(
    teamId: string,
    label: string,
  ): Promise<TeamMonthDocument | null> {
    return this.teamMonthModel
      .findOne({
        teamId: new Types.ObjectId(teamId),
        label,
        isDeleted: false,
      })
      .exec();
  }

  /** Every team's period carrying this "YYYY-MM" label (one per team at most). */
  async findAllByLabel(label: string): Promise<TeamMonthDocument[]> {
    return this.teamMonthModel.find({ label, isDeleted: false }).exec();
  }

  async findAllByTeam(
    teamId: string,
    skip: number,
    limit: number,
  ): Promise<{ data: TeamMonthDocument[]; total: number }> {
    const filter = { teamId: new Types.ObjectId(teamId), isDeleted: false };
    const [data, total] = await Promise.all([
      this.teamMonthModel
        .find(filter)
        .sort({ startDate: -1 })
        .skip(skip)
        .limit(limit)
        .populate('closedBy', 'name email')
        .exec(),
      this.teamMonthModel.countDocuments(filter),
    ]);
    return { data, total };
  }

  async findByTeamAndYear(
    teamId: string,
    year: number,
  ): Promise<TeamMonthDocument[]> {
    return this.teamMonthModel
      .find({
        teamId: new Types.ObjectId(teamId),
        label: new RegExp(`^${year}-`),
        isDeleted: false,
      })
      .sort({ label: 1 })
      .exec();
  }

  async update(
    id: string,
    data: Record<string, any>,
  ): Promise<TeamMonthDocument | null> {
    return this.teamMonthModel
      .findByIdAndUpdate(id, data, { returnDocument: 'after' })
      .exec();
  }

  async bulkUpdateUserTargets(
    updates: { userId: string; target: any }[],
  ): Promise<void> {
    const bulkOps = updates.map((update) => ({
      updateOne: {
        filter: { _id: update.userId },
        update: { $set: { target: update.target } },
      },
    }));

    if (bulkOps.length > 0) {
      await this.userModel.bulkWrite(bulkOps);
    }
  }

  /**
   * Closed periods that (a) include the given user as a member and (b) whose
   * [startDate, endDate] window covers at least one of the given dates. Used to
   * find which closed snapshot(s) a deleted invoice's payments fell into so
   * they can be recomputed.
   */
  async findClosedCoveringUserDates(
    userId: Types.ObjectId,
    dates: Date[],
  ): Promise<TeamMonthDocument[]> {
    if (!dates.length) return [];
    return this.teamMonthModel
      .find({
        status: TeamMonthStatus.CLOSED,
        isDeleted: false,
        'userTargets.userId': userId,
        startDate: { $lte: new Date(Math.max(...dates.map((d) => d.getTime()))) },
        endDate: { $gte: new Date(Math.min(...dates.map((d) => d.getTime()))) },
      })
      .exec();
  }

  /**
   * Revenue per user based on actual payment dates (paymentHistory.createdAt)
   * within [from, to]. This is what makes the flexible month work: a payment
   * captured on 10 June still counts toward May if May closes on 10 June.
   */
  async getRevenueByUsersInRange(
    userIds: Types.ObjectId[],
    from: Date,
    to: Date,
  ): Promise<{ userId: string; revenue: number }[]> {
    if (!userIds.length) return [];
    return this.invoiceModel.aggregate([
      // Consider ALL invoices with a payment in range (not just these users'),
      // so commission-split revenue moved INTO a member is counted too.
      {
        $match: {
          isDeleted: false,
          paymentHistory: { $elemMatch: { createdAt: { $gte: from, $lte: to } } },
        },
      },
      { $unwind: '$paymentHistory' },
      {
        $match: {
          'paymentHistory.createdAt': { $gte: from, $lte: to },
        },
      },
      {
        // Sum the USD-converted value (locked at payment time) so multi-currency
        // payments aren't mixed. Legacy entries without amountUsd were all USD.
        $addFields: {
          _amt: { $ifNull: ['$paymentHistory.amountUsd', '$paymentHistory.amount'] },
          _attributedTo: '$paymentHistory.attributedTo',
        },
      },
      // Reattribute each payment to its split reps (or the refund/chargeback rep),
      // then keep the requested users.
      ...splitAttributionStages('_amt', 'createdBy', '_attributedTo'),
      { $match: { createdBy: { $in: userIds } } },
      {
        $group: {
          _id: '$createdBy',
          revenue: { $sum: '$_amt' },
        },
      },
      { $project: { _id: 0, userId: { $toString: '$_id' }, revenue: 1 } },
    ]);
  }

  /**
   * Invoices (created by the given users) that received at least one payment
   * inside [from, to] — i.e. the live "paid in this madeable month" list.
   */
  async findInvoicesPaidInRange(
    creatorIds: Types.ObjectId[],
    from: Date,
    to: Date,
    skip: number,
    limit: number,
  ): Promise<{ data: any[]; total: number }> {
    if (!creatorIds.length) return { data: [], total: 0 };
    const filter = {
      isDeleted: false,
      createdBy: { $in: creatorIds },
      paymentHistory: {
        $elemMatch: { createdAt: { $gte: from, $lte: to } },
      },
    };
    const [data, total] = await Promise.all([
      this.invoiceModel
        .find(filter)
        .populate('clientId', 'firstName lastName email')
        .populate('brandId', 'brandName currency')
        .populate('createdBy', 'name email job')
        .select(
          'invoiceNumber clientId brandId createdBy dateOfIssue dueDate totalAmount amountPaid status type paymentHistory',
        )
        .sort({ updatedAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.invoiceModel.countDocuments(filter),
    ]);
    return { data, total };
  }

  async getUserNames(
    userIds: Types.ObjectId[],
  ): Promise<Map<string, string>> {
    if (!userIds.length) return new Map();
    const users = await this.userModel
      .find({ _id: { $in: userIds } })
      .select('name')
      .lean()
      .exec();
    return new Map(
      users.map((u) => [(u._id as Types.ObjectId).toString(), u.name]),
    );
  }

  /** Maps each user id to their job (frontsell / upsell / …) for breakdowns. */
  async getUserJobs(
    userIds: Types.ObjectId[],
  ): Promise<Map<string, string | undefined>> {
    if (!userIds.length) return new Map();
    const users = await this.userModel
      .find({ _id: { $in: userIds } })
      .select('job')
      .lean()
      .exec();
    return new Map(
      users.map((u) => [
        (u._id as Types.ObjectId).toString(),
        (u as any).job as string | undefined,
      ]),
    );
  }
}

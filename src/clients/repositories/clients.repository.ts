import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Client, ClientDocument } from '../schemas/client.schema';
import {
  Invoice,
  InvoiceDocument,
} from '../../invoices/schemas/invoice.schema';
import { User, UserDocument, UserRole } from '../../users/schemas/user.schema';

@Injectable()
export class ClientsRepository {
  constructor(
    @InjectModel(Client.name) private clientModel: Model<ClientDocument>,
    @InjectModel(Invoice.name) private invoiceModel: Model<InvoiceDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
  ) {}

  async create(data: Partial<Client>): Promise<ClientDocument> {
    const client = new this.clientModel(data);
    return client.save();
  }

  /** Raw (unpopulated) lookup by email among non-deleted clients. */
  async findByEmail(email: string): Promise<ClientDocument | null> {
    return this.clientModel.findOne({ email, isDeleted: false }).exec();
  }

  async findAll(
    query: any,
    skip: number,
    limit: number,
  ): Promise<{ data: ClientDocument[]; total: number }> {
    const total = await this.clientModel.countDocuments({
      ...query,
      isDeleted: false,
    });
    const data = await this.clientModel
      .find({ ...query, isDeleted: false })
      .populate('brandId', 'brandName contactEmail')
      .populate('brandIds', 'brandName contactEmail')
      .populate('userId', 'firstName lastName email role')
      .populate('assignedTo', 'name email role job')
      .skip(skip)
      .limit(limit)
      .exec();
    return { data, total };
  }

  async findById(id: string): Promise<ClientDocument | null> {
    return this.clientModel
      .findOne({ _id: id, isDeleted: false })
      .populate('brandId', 'brandName contactEmail')
      .populate('brandIds', 'brandName contactEmail')
      .populate('userId', 'firstName lastName email role')
      .populate('assignedTo', 'name email role job')
      .exec();
  }

  async softDelete(id: string): Promise<ClientDocument | null> {
    return this.clientModel
      .findByIdAndUpdate(
        id,
        { isDeleted: true, deletedAt: new Date() },
        { returnDocument: 'after' },
      )
      .exec();
  }

  async update(
    id: string,
    data: Partial<Client>,
  ): Promise<ClientDocument | null> {
    return this.clientModel.findByIdAndUpdate(id, data, { returnDocument: 'after' }).exec();
  }

  // ─── Revenue Stats per Client ─────────────────────────────────────────────

  async getRevenueStats(clientIds: string[]): Promise<
    Map<
      string,
      {
        totalRevenue: number;
        amountPaid: number;
        amountRemaining: number;
        invoiceCount: number;
      }
    >
  > {
    const objectIds = clientIds.map((id) => {
      try {
        return new Types.ObjectId(id);
      } catch {
        return id;
      }
    });

    const result = await this.invoiceModel.aggregate([
      {
        // Match both ObjectId and string stored clientIds (legacy data support)
        $match: {
          isDeleted: false,
          clientId: { $in: [...objectIds, ...clientIds] },
        },
      },
      {
        $group: {
          _id: { $toString: '$clientId' },
          totalRevenue: { $sum: '$totalAmount' },
          amountPaid: { $sum: '$amountPaid' },
          invoiceCount: { $sum: 1 },
        },
      },
    ]);

    const map = new Map<
      string,
      {
        totalRevenue: number;
        amountPaid: number;
        amountRemaining: number;
        invoiceCount: number;
      }
    >();
    for (const row of result) {
      map.set(row._id, {
        totalRevenue: row.totalRevenue,
        amountPaid: row.amountPaid,
        amountRemaining: row.totalRevenue - row.amountPaid,
        invoiceCount: row.invoiceCount,
      });
    }
    return map;
  }

  // ─── Assignment ───────────────────────────────────────────────────────────

  /** Sets/overwrites a client's assignee and returns the populated document. */
  async assign(
    id: string,
    assignedTo: Types.ObjectId,
    assignedBy: Types.ObjectId,
  ): Promise<ClientDocument | null> {
    return this.clientModel
      .findByIdAndUpdate(
        id,
        { assignedTo, assignedBy, assignedAt: new Date() },
        { returnDocument: 'after' },
      )
      .populate('brandId', 'brandName contactEmail')
      .populate('brandIds', 'brandName contactEmail')
      .populate('userId', 'firstName lastName email role')
      .populate('assignedTo', 'name email role job')
      .exec();
  }

  /**
   * IDs (as strings) of all non-deleted clients who have paid at least one
   * invoice (sum of amountPaid across their invoices > 0). Used to gate the
   * "Unassigned" tab, which only shows clients that have paid.
   */
  async getPaidClientIds(): Promise<string[]> {
    const rows = await this.invoiceModel.aggregate([
      { $match: { isDeleted: false } },
      {
        $group: {
          _id: { $toString: '$clientId' },
          amountPaid: { $sum: '$amountPaid' },
        },
      },
      { $match: { amountPaid: { $gt: 0 } } },
      { $project: { _id: 1 } },
    ]);
    return rows.map((r) => r._id);
  }

  // ─── Account-stats helpers (Clients dashboard cards) ─────────────────────

  /** Ids (strings) of non-deleted clients created by OR assigned to any member. */
  async findClientIdsByMembers(
    memberIds: Types.ObjectId[],
  ): Promise<string[]> {
    if (memberIds.length === 0) return [];
    const docs = await this.clientModel
      .find({
        isDeleted: false,
        $or: [{ userId: { $in: memberIds } }, { assignedTo: { $in: memberIds } }],
      })
      .select('_id')
      .lean()
      .exec();
    return docs.map((d) => (d._id as any).toString());
  }

  /**
   * Ids (strings) of clients whose FIRST invoice payment landed within
   * [start, end] — i.e. "new accounts" that activated in the period. Refund /
   * chargeback entries (negative) are excluded so they can't count as a payment.
   * `clientIdFilter` (string ids) optionally restricts to a team's clients.
   */
  async getNewAccountClientIds(
    start: Date,
    end: Date,
    clientIdFilter: string[] | null,
  ): Promise<string[]> {
    const pipeline: any[] = [{ $match: { isDeleted: false } }];
    if (clientIdFilter) {
      if (clientIdFilter.length === 0) return [];
      pipeline.push({
        $match: { $expr: { $in: [{ $toString: '$clientId' }, clientIdFilter] } },
      });
    }
    pipeline.push(
      { $unwind: '$paymentHistory' },
      {
        $match: {
          'paymentHistory.kind': { $nin: ['refund', 'chargeback'] },
          'paymentHistory.amount': { $gt: 0 },
        },
      },
      {
        $group: {
          _id: { $toString: '$clientId' },
          firstPaymentAt: { $min: '$paymentHistory.createdAt' },
        },
      },
      { $match: { firstPaymentAt: { $gte: start, $lte: end } } },
      { $project: { _id: 1 } },
    );
    const rows = await this.invoiceModel.aggregate(pipeline);
    return rows.map((r) => r._id);
  }

  /** Sum amountPaid and totalAmount across the given clients' invoices. */
  async sumInvoiceTotalsForClients(
    clientIdStrings: string[],
  ): Promise<{ paid: number; total: number }> {
    if (clientIdStrings.length === 0) return { paid: 0, total: 0 };
    const [row] = await this.invoiceModel.aggregate([
      { $match: { isDeleted: false } },
      { $match: { $expr: { $in: [{ $toString: '$clientId' }, clientIdStrings] } } },
      {
        $group: {
          _id: null,
          paid: { $sum: '$amountPaid' },
          total: { $sum: '$totalAmount' },
        },
      },
    ]);
    return { paid: row?.paid ?? 0, total: row?.total ?? 0 };
  }

  // ─── User lookups (for assignment validation + dropdown) ─────────────────

  async findUserById(
    id: string,
  ): Promise<Pick<UserDocument, 'role' | 'job'> | null> {
    if (!Types.ObjectId.isValid(id)) return null;
    return this.userModel
      .findOne({ _id: id, isDeleted: false })
      .select('role job')
      .lean()
      .exec() as any;
  }

  /** Non-deleted users matching the given roles (optionally restricted to ids). */
  async findAssignableUsers(
    roles: UserRole[],
    restrictToIds?: Types.ObjectId[],
  ): Promise<UserDocument[]> {
    const filter: any = { isDeleted: false, role: { $in: roles } };
    if (restrictToIds) filter._id = { $in: restrictToIds };
    return this.userModel
      .find(filter)
      .select('name email role job')
      .sort({ name: 1 })
      .lean()
      .exec() as any;
  }

}

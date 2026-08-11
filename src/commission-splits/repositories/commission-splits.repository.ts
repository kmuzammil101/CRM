import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  CommissionSplit,
  CommissionSplitDocument,
} from '../schemas/commission-split.schema';
import {
  Invoice,
  InvoiceDocument,
  InvoiceStatus,
} from '../../invoices/schemas/invoice.schema';
import { User, UserDocument } from '../../users/schemas/user.schema';

const REP_FIELDS = 'name email role job';

/** Escapes regex metacharacters so user input is matched literally. */
function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

@Injectable()
export class CommissionSplitsRepository {
  constructor(
    @InjectModel(CommissionSplit.name)
    private readonly splitModel: Model<CommissionSplitDocument>,
    @InjectModel(Invoice.name)
    private readonly invoiceModel: Model<InvoiceDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
  ) {}

  async create(data: Partial<CommissionSplit>): Promise<CommissionSplitDocument> {
    return new this.splitModel(data).save();
  }

  async findActiveByInvoice(
    invoiceId: string,
  ): Promise<CommissionSplitDocument | null> {
    return this.splitModel
      .findOne({ invoiceId: new Types.ObjectId(invoiceId), isDeleted: false })
      .exec();
  }

  async findByIdActive(id: string): Promise<CommissionSplitDocument | null> {
    return this.splitModel.findOne({ _id: id, isDeleted: false }).exec();
  }

  async findByIdPopulated(id: string): Promise<CommissionSplitDocument | null> {
    return this.splitModel
      .findOne({ _id: id, isDeleted: false })
      .populate('repA', REP_FIELDS)
      .populate('repB', REP_FIELDS)
      .populate('createdBy', REP_FIELDS)
      .populate('invoiceId', 'invoiceNumber totalAmount currency status createdBy')
      .exec();
  }

  async update(
    id: string,
    data: Partial<CommissionSplit>,
  ): Promise<CommissionSplitDocument | null> {
    return this.splitModel
      .findByIdAndUpdate(id, data, { returnDocument: 'after' })
      .exec();
  }

  async softDelete(id: string): Promise<CommissionSplitDocument | null> {
    return this.splitModel
      .findByIdAndUpdate(
        id,
        { isDeleted: true, deletedAt: new Date() },
        { returnDocument: 'after' },
      )
      .exec();
  }

  async findAll(
    filter: Record<string, any>,
    skip: number,
    limit: number,
  ): Promise<{ data: CommissionSplitDocument[]; total: number }> {
    const base = { ...filter, isDeleted: false };
    const [data, total] = await Promise.all([
      this.splitModel
        .find(base)
        .populate('repA', REP_FIELDS)
        .populate('repB', REP_FIELDS)
        .populate('createdBy', REP_FIELDS)
        .populate('invoiceId', 'invoiceNumber totalAmount currency status')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .exec(),
      this.splitModel.countDocuments(base),
    ]);
    return { data, total };
  }

  /** Invoice ids that already have an active split (to exclude from eligibility). */
  async getSplitInvoiceIds(): Promise<Types.ObjectId[]> {
    return this.splitModel.distinct('invoiceId', { isDeleted: false });
  }

  /**
   * PAID invoices eligible to be split: optionally restricted to a set of
   * creators (team scoping) and excluding invoices that already have a split.
   */
  async findEligibleInvoices(
    creatorIds: Types.ObjectId[] | null,
    search: string | undefined,
    skip: number,
    limit: number,
  ): Promise<{ data: InvoiceDocument[]; total: number }> {
    const splitIds = await this.getSplitInvoiceIds();
    const filter: Record<string, any> = {
      isDeleted: false,
      status: InvoiceStatus.PAID,
      _id: { $nin: splitIds },
    };
    if (creatorIds) filter.createdBy = { $in: creatorIds };
    if (search) filter.invoiceNumber = { $regex: search, $options: 'i' };

    const [data, total] = await Promise.all([
      this.invoiceModel
        .find(filter)
        .populate('clientId', 'firstName lastName email')
        .populate('brandId', 'brandName currency')
        .populate('createdBy', REP_FIELDS)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .exec(),
      this.invoiceModel.countDocuments(filter),
    ]);
    return { data, total };
  }

  async findInvoiceById(id: string): Promise<InvoiceDocument | null> {
    return this.invoiceModel
      .findOne({ _id: id, isDeleted: false })
      .populate('createdBy', REP_FIELDS)
      .exec();
  }

  async findUsersByIds(ids: Types.ObjectId[]): Promise<UserDocument[]> {
    if (!ids.length) return [];
    return this.userModel
      .find({ _id: { $in: ids }, isDeleted: false })
      .select(REP_FIELDS)
      .sort({ name: 1 })
      .exec();
  }

  async findUserById(id: string): Promise<UserDocument | null> {
    return this.userModel
      .findOne({ _id: id, isDeleted: false })
      .select(REP_FIELDS)
      .exec();
  }

  /** Invoice ids whose number matches `search` (case-insensitive substring). */
  async findInvoiceIdsByNumber(search: string): Promise<Types.ObjectId[]> {
    return this.invoiceModel.distinct('_id', {
      isDeleted: false,
      invoiceNumber: { $regex: escapeRegex(search), $options: 'i' },
    });
  }

  /** User ids whose name matches `name` (case-insensitive substring). */
  async findUserIdsByName(name: string): Promise<Types.ObjectId[]> {
    return this.userModel.distinct('_id', {
      isDeleted: false,
      name: { $regex: escapeRegex(name), $options: 'i' },
    });
  }

  /** All active users except one — Rep B candidates for Admin (unscoped). */
  async findActiveUsersExcept(excludeId: string): Promise<UserDocument[]> {
    return this.userModel
      .find({ _id: { $ne: new Types.ObjectId(excludeId) }, isDeleted: false })
      .select(REP_FIELDS)
      .sort({ name: 1 })
      .exec();
  }
}

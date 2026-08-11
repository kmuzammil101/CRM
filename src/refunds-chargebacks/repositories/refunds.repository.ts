import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Refund, RefundDocument } from '../schemas/refund.schema';

const INV = 'invoiceNumber totalAmount currency status createdBy';
const USER = 'name email role job';
const CLIENT = 'firstName lastName email';

// Populate the invoice AND, nested inside it, the client — so the refund row
// can surface the client's name (refunds reference the client only via invoice).
const INVOICE_WITH_CLIENT = {
  path: 'invoiceId',
  select: `${INV} clientId`,
  populate: { path: 'clientId', select: CLIENT },
};

@Injectable()
export class RefundsRepository {
  constructor(
    @InjectModel(Refund.name) private readonly refundModel: Model<RefundDocument>,
  ) {}

  create(data: Partial<Refund>): Promise<RefundDocument> {
    return new this.refundModel(data).save();
  }

  findByIdActive(id: string): Promise<RefundDocument | null> {
    return this.refundModel.findOne({ _id: id, isDeleted: false }).exec();
  }

  findByIdPopulated(id: string): Promise<RefundDocument | null> {
    return this.refundModel
      .findOne({ _id: id, isDeleted: false })
      .populate(INVOICE_WITH_CLIENT)
      .populate('initiatedBy', USER)
      .populate('statusBy', USER)
      .populate('deduction.repA', USER)
      .populate('deduction.repB', USER)
      .exec();
  }

  update(id: string, data: Partial<Refund>): Promise<RefundDocument | null> {
    return this.refundModel
      .findByIdAndUpdate(id, data, { returnDocument: 'after' })
      .exec();
  }

  softDelete(id: string): Promise<RefundDocument | null> {
    return this.refundModel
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
  ): Promise<{ data: RefundDocument[]; total: number }> {
    const base = { ...filter, isDeleted: false };
    const [data, total] = await Promise.all([
      this.refundModel
        .find(base)
        .populate(INVOICE_WITH_CLIENT)
        .populate('initiatedBy', USER)
        .populate('statusBy', USER)
        .populate('deduction.repA', USER)
        .populate('deduction.repB', USER)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .exec(),
      this.refundModel.countDocuments(base),
    ]);
    return { data, total };
  }
}

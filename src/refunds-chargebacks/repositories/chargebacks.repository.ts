import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  Chargeback,
  ChargebackDocument,
} from '../schemas/chargeback.schema';

const INV = 'invoiceNumber totalAmount currency status createdBy';
const USER = 'name email role job';
const CLIENT = 'firstName lastName email';

// Populate the invoice AND its client, so a chargeback that targets an invoice
// (clientId null) can still surface the client's name via the invoice.
const INVOICE_WITH_CLIENT = {
  path: 'invoiceId',
  select: `${INV} clientId`,
  populate: { path: 'clientId', select: CLIENT },
};

@Injectable()
export class ChargebacksRepository {
  constructor(
    @InjectModel(Chargeback.name)
    private readonly chargebackModel: Model<ChargebackDocument>,
  ) {}

  create(data: Partial<Chargeback>): Promise<ChargebackDocument> {
    return new this.chargebackModel(data).save();
  }

  findByIdActive(id: string): Promise<ChargebackDocument | null> {
    return this.chargebackModel.findOne({ _id: id, isDeleted: false }).exec();
  }

  findByIdPopulated(id: string): Promise<ChargebackDocument | null> {
    return this.chargebackModel
      .findOne({ _id: id, isDeleted: false })
      .populate(INVOICE_WITH_CLIENT)
      .populate('clientId', CLIENT)
      .populate('initiatedBy', USER)
      .populate('submittedBy', USER)
      .populate('statusBy', USER)
      .populate('deduction.repA', USER)
      .populate('deduction.repB', USER)
      .exec();
  }

  update(
    id: string,
    data: Partial<Chargeback>,
  ): Promise<ChargebackDocument | null> {
    return this.chargebackModel
      .findByIdAndUpdate(id, data, { returnDocument: 'after' })
      .exec();
  }

  softDelete(id: string): Promise<ChargebackDocument | null> {
    return this.chargebackModel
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
  ): Promise<{ data: ChargebackDocument[]; total: number }> {
    const base = { ...filter, isDeleted: false };
    const [data, total] = await Promise.all([
      this.chargebackModel
        .find(base)
        .populate(INVOICE_WITH_CLIENT)
        .populate('clientId', CLIENT)
        .populate('initiatedBy', USER)
        .populate('submittedBy', USER)
        .populate('statusBy', USER)
        .populate('deduction.repA', USER)
        .populate('deduction.repB', USER)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .exec(),
      this.chargebackModel.countDocuments(base),
    ]);
    return { data, total };
  }
}

import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Invoice, InvoiceDocument, InvoiceStatus } from '../schemas/invoice.schema';
import {
  revenueEventStages,
  revenueDateMatch,
} from '../../common/utils/revenue-attribution';

@Injectable()
export class InvoicesRepository {
  constructor(
    @InjectModel(Invoice.name)
    private readonly invoiceModel: Model<InvoiceDocument>,
  ) {}

  // ─── Write ────────────────────────────────────────────────────────────────

  async create(data: Partial<Invoice>): Promise<InvoiceDocument> {
    const invoice = new this.invoiceModel(data);
    return invoice.save();
  }

  // ─── Auto-increment invoice number ────────────────────────────────────────

  /**
   * Finds the highest numeric suffix across all invoices (including soft-deleted
   * ones) so that the auto-increment is always monotonically increasing and
   * never re-uses a previously issued number.
   */
  async getLastInvoiceNumber(): Promise<string | null> {
    const result = await this.invoiceModel.aggregate([
      {
        $project: {
          invoiceNumber: 1,
          numericPart: {
            $toInt: { $arrayElemAt: [{ $split: ['$invoiceNumber', '-'] }, 1] },
          },
        },
      },
      { $sort: { numericPart: -1 } },
      { $limit: 1 },
    ]);

    return result[0]?.invoiceNumber ?? null;
  }

  // ─── Read – scoped to creator ─────────────────────────────────────────────

  async findByCreator(
    createdBy: string,
    skip: number,
    limit: number,
    extraFilter: Record<string, any> = {},
    sort?: string,
  ): Promise<{ data: InvoiceDocument[]; total: number }> {
    // Match both ObjectId- and legacy string-stored createdBy. Casting here is
    // essential for the paid_* sorts: those run through .aggregate(), whose
    // $match does NOT auto-cast strings to ObjectId the way .find() does.
    const createdByMatch: any[] = [createdBy];
    if (Types.ObjectId.isValid(createdBy)) {
      createdByMatch.push(new Types.ObjectId(createdBy));
    }
    const filter: Record<string, any> = {
      ...extraFilter,
      createdBy: { $in: createdByMatch },
      isDeleted: false,
    };
    return this.findPageSorted(filter, skip, limit, sort);
  }

  async findByCreators(
    creatorIds: Types.ObjectId[],
    skip: number,
    limit: number,
    extraFilter: Record<string, any> = {},
    sort?: string,
  ): Promise<{ data: InvoiceDocument[]; total: number }> {
    const filter: Record<string, any> = {
      ...extraFilter,
      createdBy: { $in: creatorIds },
      isDeleted: false,
    };
    return this.findPageSorted(filter, skip, limit, sort);
  }

  // ─── Read – all (Admin) ───────────────────────────────────────────────────

  async findAll(
    query: Record<string, any>,
    skip: number,
    limit: number,
    sort?: string,
  ): Promise<{ data: InvoiceDocument[]; total: number }> {
    const filter: Record<string, any> = { ...query, isDeleted: false };
    return this.findPageSorted(filter, skip, limit, sort);
  }

  /**
   * Shared paginated read for the invoice lists (all + my-team) so every list
   * honours the same `sort` values identically:
   *  - `paid_newest` / `paid_oldest` — by last payment date (max of
   *    paymentHistory.createdAt). Not a plain field, so the ordered page is
   *    resolved via aggregation, then fetched populated (order preserved).
   *  - `created_oldest` — oldest first by createdAt.
   *  - anything else / omitted — newest first by createdAt (default).
   */
  private async findPageSorted(
    filter: Record<string, any>,
    skip: number,
    limit: number,
    sort?: string,
  ): Promise<{ data: InvoiceDocument[]; total: number }> {
    if (sort === 'paid_newest' || sort === 'paid_oldest') {
      const direction = sort === 'paid_newest' ? -1 : 1;
      const [ordered, total] = await Promise.all([
        this.invoiceModel.aggregate([
          { $match: filter },
          { $addFields: { _lastPaidAt: { $max: '$paymentHistory.createdAt' } } },
          { $sort: { _lastPaidAt: direction, createdAt: -1 } },
          { $skip: skip },
          { $limit: limit },
          { $project: { _id: 1 } },
        ]),
        this.invoiceModel.countDocuments(filter),
      ]);

      const ids = ordered.map((o) => o._id);
      const docs = await this.invoiceModel
        .find({ _id: { $in: ids } })
        .populate('clientId', 'firstName lastName email phone')
        .populate('brandId')
        .populate('createdBy', 'name email role')
        .exec();
      const byId = new Map(docs.map((d) => [d._id.toString(), d]));
      const data = ids
        .map((id) => byId.get(id.toString()))
        .filter(Boolean) as InvoiceDocument[];
      return { data, total };
    }

    // created/default: simple createdAt sort
    const sortSpec: Record<string, 1 | -1> =
      sort === 'created_oldest' ? { createdAt: 1 } : { createdAt: -1 };
    const [data, total] = await Promise.all([
      this.invoiceModel
        .find(filter)
        .populate('clientId', 'firstName lastName email phone')
        .populate('brandId')
        .populate('createdBy', 'name email role')
        .sort(sortSpec)
        .skip(skip)
        .limit(limit)
        .exec(),
      this.invoiceModel.countDocuments(filter),
    ]);
    return { data, total };
  }

  // ─── Read – single ────────────────────────────────────────────────────────

  async findById(id: string): Promise<InvoiceDocument | null> {
    return this.invoiceModel
      .findOne({ _id: id, isDeleted: false })
      .populate('clientId', 'firstName lastName email phone')
      .populate('brandId')
      .populate('createdBy', 'name email role')
      .exec();
  }

  async findByPaypalOrderId(orderId: string): Promise<InvoiceDocument | null> {
    return this.invoiceModel
      .findOne({ paypalOrderId: orderId, isDeleted: false })
      .exec();
  }

  /**
   * Finds the invoice owning this PayPal order id, whether it's the CURRENT
   * order or a superseded one in paypalOrderHistory. Use only for RECORDING a
   * capture: a buyer can approve a replaced order (e.g. from a stale tab, or a
   * link opened before "Pay Now" minted a fresh order), and we must still credit
   * the right invoice. Do NOT use this to clear/fail the pending order — that
   * must only ever act on the current `paypalOrderId`.
   */
  async findByAnyPaypalOrderId(
    orderId: string,
  ): Promise<InvoiceDocument | null> {
    return this.invoiceModel
      .findOne({
        isDeleted: false,
        $or: [
          { paypalOrderId: orderId },
          { 'paypalOrderHistory.orderId': orderId },
        ],
      })
      .exec();
  }

  /** Finds an invoice that already recorded a payment with this transaction id. */
  async findByPaymentTransactionId(
    transactionId: string,
  ): Promise<InvoiceDocument | null> {
    return this.invoiceModel
      .findOne({
        isDeleted: false,
        'paymentHistory.transactionId': transactionId,
      })
      .exec();
  }

  /**
   * Invoices still holding a pending PayPal order (paypalOrderId set, not yet
   * settled) that were last touched before `before` — candidates for
   * reconciliation when a capture webhook was missed.
   */
  async findPendingPaypalOrders(before: Date): Promise<InvoiceDocument[]> {
    return this.invoiceModel
      .find({
        isDeleted: false,
        paypalOrderId: { $ne: null },
        status: { $nin: [InvoiceStatus.PAID, InvoiceStatus.CANCELLED] },
        updatedAt: { $lt: before },
      })
      .exec();
  }

  /** Maps an Authorize.Net webhook back to its invoice via the INV-XXXX order number. */
  async findByInvoiceNumber(
    invoiceNumber: string,
  ): Promise<InvoiceDocument | null> {
    return this.invoiceModel
      .findOne({ invoiceNumber, isDeleted: false })
      .exec();
  }

  /** Finds the invoice currently holding this Authorize.Net hosted-page token. */
  async findByAuthnetPaymentToken(
    token: string,
  ): Promise<InvoiceDocument | null> {
    return this.invoiceModel
      .findOne({
        isDeleted: false,
        $or: [
          { authnetPaymentToken: token },
          { 'authnetTransactionHistory.token': token },
        ],
      })
      .exec();
  }

  async findByEasypayTokenId(tokenId: string): Promise<InvoiceDocument | null> {
    return this.invoiceModel
      .findOne({
        isDeleted: false,
        $or: [
          { easypayTokenId: tokenId },
          { 'easypayTokenHistory.tokenId': tokenId },
        ],
      })
      .exec();
  }

  // ─── Update ───────────────────────────────────────────────────────────────

  async update(
    id: string,
    updateData: Record<string, any>,
  ): Promise<InvoiceDocument | null> {
    return this.invoiceModel
      .findByIdAndUpdate(id, updateData, { returnDocument: 'after' })
      .exec();
  }

  /**
   * Records/updates the status of a PayPal order in paypalOrderHistory.
   * If an entry for this orderId exists, its status is updated; otherwise a new
   * entry is pushed onto whichever invoice currently holds that order id.
   */
  async upsertPaypalOrderHistory(
    orderId: string,
    status: string,
    amount?: number,
  ): Promise<void> {
    const set: Record<string, any> = {
      'paypalOrderHistory.$[e].status': status,
      'paypalOrderHistory.$[e].updatedAt': new Date(),
    };
    if (amount != null) set['paypalOrderHistory.$[e].amount'] = amount;

    const res = await this.invoiceModel.updateOne(
      { 'paypalOrderHistory.orderId': orderId },
      { $set: set },
      { arrayFilters: [{ 'e.orderId': orderId }], timestamps: false },
    );
    if (res.matchedCount > 0) return;

    // No existing entry — push onto the invoice that currently holds this order.
    await this.invoiceModel.updateOne(
      { paypalOrderId: orderId },
      {
        $push: {
          paypalOrderHistory: {
            orderId,
            status,
            amount,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        },
      },
      { timestamps: false },
    );
  }

  /**
   * Records the most recent view of an invoice. Uses timestamps:false so a
   * read-only view doesn't bump updatedAt (which some lists sort by).
   */
  async touchLastSeen(id: string, when: Date): Promise<void> {
    await this.invoiceModel
      .updateOne({ _id: id }, { $set: { lastSeen: when } }, { timestamps: false })
      .exec();
  }

  async updateIf(
    id: string,
    conditions: Record<string, any>,
    updateData: Record<string, any>,
  ): Promise<InvoiceDocument | null> {
    return this.invoiceModel
      .findOneAndUpdate({ _id: id, ...conditions }, updateData, { returnDocument: 'after' })
      .exec();
  }

  // ─── Soft-delete ──────────────────────────────────────────────────────────

  async softDelete(id: string): Promise<InvoiceDocument | null> {
    return this.invoiceModel
      .findByIdAndUpdate(
        id,
        { isDeleted: true, deletedAt: new Date() },
        { returnDocument: 'after' },
      )
      .exec();
  }

  // ─── Hard-delete (rollback use only) ─────────────────────────────────────

  /**
   * Permanently removes an invoice document from the database.
   * ONLY use this for transactional rollback (e.g. PayPal link generation failed
   * after the invoice was already persisted). Never expose this via a public API.
   */
  async hardDelete(id: string): Promise<void> {
    await this.invoiceModel.findByIdAndDelete(id).exec();
  }

  // ─── Aggregation for Targets ──────────────────────────────────────────────

  /**
   * Total revenue (USD) a user actually received within a date range.
   * Revenue is attributed by *payment date* and summed from each payment's
   * USD-converted value, so multi-currency payments aren't mixed and an invoice
   * issued in one period but paid in another counts toward the period it was paid.
   */
  async getTotalPaidByUserInDateRange(
    userId: string,
    fromDate: Date,
    toDate: Date,
  ): Promise<number> {
    const range = {
      $gte: new Date(fromDate),
      $lte: new Date(toDate),
    };
    const result = await this.invoiceModel.aggregate([
      {
        $match: {
          createdBy: new Types.ObjectId(userId),
          isDeleted: false,
        },
      },
      ...revenueEventStages(),
      ...revenueDateMatch(range),
      {
        $group: {
          _id: null,
          totalPaid: { $sum: '$revenueAmount' },
        },
      },
    ]);

    return result.length > 0 ? result[0].totalPaid : 0;
  }

  /**
   * Batched form of {@link getTotalPaidByUserInDateRange}: sums each user's paid
   * revenue within THAT user's own date range, in a single aggregation instead
   * of one query per user (fixes the /admin/users list N+1).
   *
   * Produces identical numbers to calling getTotalPaidByUserInDateRange per user
   * — same `revenueEventStages()` explosion, same inclusive [from, to] match on
   * `revenueDate` — just grouped per creator. Returns a Map of userId → total.
   */
  async getTotalPaidByUsersInRanges(
    entries: { userId: string; fromDate: Date; toDate: Date }[],
  ): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    if (!entries.length) return map;

    const ranges = entries.map((e) => ({
      id: new Types.ObjectId(e.userId),
      from: new Date(e.fromDate),
      to: new Date(e.toDate),
    }));

    // One event matches if it belongs to a given user AND falls inside that same
    // user's [from, to] window (mirrors the per-user $gte/$lte range match).
    const orClauses = ranges.map((r) => ({
      $and: [
        { $eq: ['$createdBy', r.id] },
        { $gte: ['$revenueDate', r.from] },
        { $lte: ['$revenueDate', r.to] },
      ],
    }));

    const result = await this.invoiceModel.aggregate([
      {
        $match: {
          createdBy: { $in: ranges.map((r) => r.id) },
          isDeleted: false,
        },
      },
      ...revenueEventStages(),
      { $match: { $expr: { $or: orClauses } } },
      {
        $group: {
          _id: '$createdBy',
          totalPaid: { $sum: '$revenueAmount' },
        },
      },
    ]);

    for (const row of result) {
      map.set(row._id.toString(), row.totalPaid);
    }
    return map;
  }
}

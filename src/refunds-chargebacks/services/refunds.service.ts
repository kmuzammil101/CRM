import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { RefundsRepository } from '../repositories/refunds.repository';
import {
  DisputesSupportRepository,
  monthRangeUtc,
  attachClientName,
} from '../repositories/disputes-support.repository';
import { RevenueDeductionService } from './revenue-deduction.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { NotificationType } from '../../notifications/schemas/notification.schema';
import { CreateRefundDto, UpdateRefundStatusDto } from '../dto/refund.dto';
import { ApplyDeductionDto, QueryDisputesDto } from '../dto/deduction.dto';
import { RefundStatus, DeductionMode, Deduction } from '../schemas/dispute.constants';
import { InvoiceStatus } from '../../invoices/schemas/invoice.schema';

export interface RequestUser {
  _id: string;
  role: string;
}

@Injectable()
export class RefundsService {
  private readonly logger = new Logger(RefundsService.name);

  constructor(
    private readonly refundsRepository: RefundsRepository,
    private readonly support: DisputesSupportRepository,
    private readonly deduction: RevenueDeductionService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Notifies the reps whose revenue a settled deduction pulled from. */
  private notifyDeductedReps(deduction: Deduction, invoiceNumber: string): void {
    const recipients: { id: string; amount: number }[] = [
      { id: deduction.repA.toString(), amount: deduction.repAAmountUsd },
    ];
    if (deduction.repB && deduction.repBAmountUsd > 0) {
      recipients.push({ id: deduction.repB.toString(), amount: deduction.repBAmountUsd });
    }
    for (const r of recipients) {
      this.notifications
        .notifyUsers(
          [r.id],
          'Refund Deducted',
          `$${r.amount.toFixed(2)} was deducted from your revenue for a refund on ${invoiceNumber}.`,
          NotificationType.REFUND,
          { type: 'refund_deducted' },
        )
        .catch((err) => this.logger.error('notifyDeductedReps failed', err?.message));
    }
  }

  // ─── Initiate (Admin/SubAdmin) ────────────────────────────────────────────
  async create(user: RequestUser, dto: CreateRefundDto) {
    const invoice = await this.support.findInvoiceById(dto.invoiceId);
    if (!invoice) throw new NotFoundException('Invoice not found');
    if (
      invoice.status !== InvoiceStatus.PAID &&
      invoice.status !== InvoiceStatus.PARTIALLY_PAID
    ) {
      throw new BadRequestException(
        'Only paid or partially paid invoices can be refunded',
      );
    }
    const available = this.deduction.netReceivedUsd(invoice);
    if (available <= 0) {
      throw new UnprocessableEntityException('This invoice has no remaining received amount');
    }
    if (dto.amount - available > 0.01) {
      throw new UnprocessableEntityException(
        `Refund amount ($${dto.amount.toFixed(2)}) exceeds the invoice's remaining received amount ($${available.toFixed(2)})`,
      );
    }

    const created = await this.refundsRepository.create({
      invoiceId: new Types.ObjectId(dto.invoiceId),
      amount: dto.amount,
      reason: dto.reason,
      notes: dto.notes ?? null,
      status: RefundStatus.INITIATED,
      initiatedBy: new Types.ObjectId(user._id),
    });

    // Tier 1: a refund was initiated → Billing must approve/reject it.
    this.support
      .findBillingIds()
      .then((billingIds) =>
        this.notifications.notifyUsers(
          billingIds,
          'New Refund to Review',
          `A $${dto.amount.toFixed(2)} refund on ${invoice.invoiceNumber} was initiated and needs your approval.`,
          NotificationType.REFUND,
          { refundId: created._id.toString(), type: 'refund_initiated' },
          user._id,
        ),
      )
      .catch((err) => this.logger.error('notify billing (refund initiated) failed', err?.message));

    return this.refundsRepository.findByIdPopulated(created._id.toString());
  }

  // ─── List / get ───────────────────────────────────────────────────────────
  async findAll(query: QueryDisputesDto, user?: RequestUser) {
    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 20;
    const skip = (page - 1) * limit;

    const filter: Record<string, any> = {};
    const and: Record<string, any>[] = [];

    if (query.status) filter.status = query.status;
    if (query.invoiceId) {
      filter.invoiceId = new Types.ObjectId(query.invoiceId);
    } else if (query.search?.trim()) {
      filter.invoiceId = {
        $in: await this.support.findInvoiceIdsByNumber(query.search.trim()),
      };
    }
    if (query.repName?.trim()) {
      const ids = await this.support.findUserIdsByName(query.repName.trim());
      and.push({
        $or: [
          { initiatedBy: { $in: ids } },
          { 'deduction.repA': { $in: ids } },
          { 'deduction.repB': { $in: ids } },
        ],
      });
    }

    // Month-wise (all roles): filter by the date it was filed.
    const range = monthRangeUtc(query.month);
    if (range) filter.createdAt = { $gte: range.start, $lte: range.end };

    // Role scope: USER → own; TEAMLEAD → team; others → all.
    const scope = await this.support.buildScopeFilter(user);
    if (scope) and.push(scope);

    if (and.length) filter.$and = and;

    const { data, total } = await this.refundsRepository.findAll(filter, skip, limit);
    const totalPages = Math.ceil(total / limit);
    return {
      data: data.map(attachClientName),
      totalDocuments: total,
      totalPages,
      previousPage: page > 1 ? page - 1 : null,
      nextPage: page < totalPages ? page + 1 : null,
    };
  }

  async findOne(id: string, user?: RequestUser) {
    const refund = await this.refundsRepository.findByIdPopulated(id);
    if (!refund) throw new NotFoundException('Refund not found');
    await this.support.assertDisputeAccess(refund, user);
    return attachClientName(refund);
  }

  // ─── Billing sets status ──────────────────────────────────────────────────
  async updateStatus(user: RequestUser, id: string, dto: UpdateRefundStatusDto) {
    const refund = await this.refundsRepository.findByIdActive(id);
    if (!refund) throw new NotFoundException('Refund not found');
    if (refund.status !== RefundStatus.INITIATED) {
      throw new BadRequestException(
        `Only an initiated refund can be updated (current: ${refund.status})`,
      );
    }
    await this.refundsRepository.update(id, {
      status: dto.status,
      statusBy: new Types.ObjectId(user._id),
      statusAt: new Date(),
    });

    // Tier 1: Billing decided → tell the Admin/SubAdmin who initiated it.
    const verb = dto.status === RefundStatus.REFUNDED ? 'approved' : 'rejected';
    const next =
      dto.status === RefundStatus.REFUNDED
        ? ' You can now apply the deduction.'
        : '';
    this.notifications
      .notifyUsers(
        [refund.initiatedBy.toString()],
        `Refund ${verb === 'approved' ? 'Approved' : 'Rejected'}`,
        `Billing ${verb} the $${refund.amount.toFixed(2)} refund you initiated.${next}`,
        NotificationType.REFUND,
        { refundId: id, type: `refund_${dto.status}` },
        user._id,
      )
      .catch((err) => this.logger.error('notify initiator (refund status) failed', err?.message));

    return this.refundsRepository.findByIdPopulated(id);
  }

  // ─── Admin applies the money deduction (only when REFUNDED) ───────────────
  async deduct(user: RequestUser, id: string, dto: ApplyDeductionDto) {
    const refund = await this.refundsRepository.findByIdActive(id);
    if (!refund) throw new NotFoundException('Refund not found');
    if (refund.status !== RefundStatus.REFUNDED) {
      throw new BadRequestException(
        `Deduction is only allowed once Billing marks the refund REFUNDED (current: ${refund.status})`,
      );
    }
    const invoice = await this.support.findInvoiceById(refund.invoiceId.toString());
    if (!invoice) throw new NotFoundException('Invoice not found');

    if (dto.mode === DeductionMode.SPLIT && dto.repB) {
      const repB = await this.support.findUserById(dto.repB);
      if (!repB) throw new NotFoundException('Rep B user not found');
    }

    const deductionSnapshot = await this.deduction.apply(
      invoice,
      refund.amount,
      dto,
      user._id,
    );
    await this.refundsRepository.update(id, {
      status: RefundStatus.SETTLED,
      deduction: deductionSnapshot,
    });

    // Tier 2: tell the rep(s) whose revenue was just reduced.
    this.notifyDeductedReps(deductionSnapshot, invoice.invoiceNumber);

    return this.refundsRepository.findByIdPopulated(id);
  }

  // ─── Delete (before settled) ──────────────────────────────────────────────
  async remove(id: string) {
    const refund = await this.refundsRepository.findByIdActive(id);
    if (!refund) throw new NotFoundException('Refund not found');
    if (refund.status === RefundStatus.SETTLED) {
      throw new BadRequestException('A settled refund cannot be deleted');
    }
    // Defensive: if a deduction was somehow applied, put the money back before
    // deleting so revenue is never stranded. In practice a deducted refund is
    // SETTLED and blocked above, so this is a safety net for consistency with
    // the chargeback delete path.
    if (refund.deduction) {
      await this.deduction.revert(refund.deduction);
    }
    await this.refundsRepository.softDelete(id);
    return { success: true, id };
  }
}

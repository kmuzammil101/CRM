import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { ChargebacksRepository } from '../repositories/chargebacks.repository';
import {
  DisputesSupportRepository,
  monthRangeUtc,
  attachClientName,
} from '../repositories/disputes-support.repository';
import { RevenueDeductionService } from './revenue-deduction.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { CreateChargebackDto, UpdateChargebackStatusDto } from '../dto/chargeback.dto';
import { ApplyDeductionDto, QueryDisputesDto } from '../dto/deduction.dto';
import {
  ChargebackStatus,
  ChargebackTarget,
  DeductionMode,
} from '../schemas/dispute.constants';
import { NotificationType } from '../../notifications/schemas/notification.schema';
import { InvoiceStatus } from '../../invoices/schemas/invoice.schema';
import { RequestUser } from './refunds.service';

@Injectable()
export class ChargebacksService {
  private readonly logger = new Logger(ChargebacksService.name);

  constructor(
    private readonly chargebacksRepository: ChargebacksRepository,
    private readonly support: DisputesSupportRepository,
    private readonly deduction: RevenueDeductionService,
    private readonly notifications: NotificationsService,
  ) {}

  // ─── Initiate (Billing) ───────────────────────────────────────────────────
  async create(user: RequestUser, dto: CreateChargebackDto) {
    let invoiceId: Types.ObjectId | null = null;
    let clientId: Types.ObjectId | null = null;

    if (dto.target === ChargebackTarget.INVOICE) {
      const invoice = await this.support.findInvoiceById(dto.invoiceId!);
      if (!invoice) throw new NotFoundException('Invoice not found');
      if (
        invoice.status !== InvoiceStatus.PAID &&
        invoice.status !== InvoiceStatus.PARTIALLY_PAID
      ) {
        throw new BadRequestException(
          'Only paid or partially paid invoices can be charged back',
        );
      }
      const available = this.deduction.netReceivedUsd(invoice);
      if (dto.amount - available > 0.01) {
        throw new UnprocessableEntityException(
          `Amount ($${dto.amount.toFixed(2)}) exceeds the invoice's remaining received amount ($${available.toFixed(2)})`,
        );
      }
      invoiceId = invoice._id as Types.ObjectId;
    } else {
      const client = await this.support.findClientById(dto.clientId!);
      if (!client) throw new NotFoundException('Client not found');
      const invoices = await this.support.findClientPaidInvoices(dto.clientId!);
      if (!invoices.length) {
        throw new BadRequestException(
          'This client has no paid invoices — a chargeback cannot be filed',
        );
      }
      const totalAvailable = invoices.reduce(
        (sum, inv) => sum + this.deduction.netReceivedUsd(inv),
        0,
      );
      if (dto.amount - totalAvailable > 0.01) {
        throw new UnprocessableEntityException(
          `Amount ($${dto.amount.toFixed(2)}) exceeds the client's total remaining received amount ($${totalAvailable.toFixed(2)})`,
        );
      }
      clientId = new Types.ObjectId(dto.clientId!);
    }

    const created = await this.chargebacksRepository.create({
      target: dto.target,
      invoiceId,
      clientId,
      amount: dto.amount,
      reason: dto.reason,
      notes: dto.notes ?? null,
      status: ChargebackStatus.INITIATED,
      initiatedBy: new Types.ObjectId(user._id),
    });

    // Tier 1: a chargeback was filed → Admin/SubAdmin must prepare + upload docs.
    this.support
      .findAdminSubAdminIds()
      .then((adminIds) =>
        this.notifications.notifyUsers(
          adminIds,
          'New Chargeback Filed',
          `A $${dto.amount.toFixed(2)} chargeback was filed. Please prepare and upload the documents.`,
          NotificationType.CHARGEBACK,
          { chargebackId: created._id.toString(), type: 'chargeback_initiated' },
          user._id,
        ),
      )
      .catch((err) => this.logger.error('notify admins (chargeback filed) failed', err?.message));

    return this.chargebacksRepository.findByIdPopulated(created._id.toString());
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

    const { data, total } = await this.chargebacksRepository.findAll(filter, skip, limit);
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
    const cb = await this.chargebacksRepository.findByIdPopulated(id);
    if (!cb) throw new NotFoundException('Chargeback not found');
    await this.support.assertDisputeAccess(cb, user);
    return attachClientName(cb);
  }

  // ─── Admin uploads documents (before submit) ──────────────────────────────
  async addDocuments(
    user: RequestUser,
    id: string,
    files: Express.Multer.File[],
  ) {
    if (!files?.length) throw new BadRequestException('At least one file is required');
    const cb = await this.chargebacksRepository.findByIdActive(id);
    if (!cb) throw new NotFoundException('Chargeback not found');
    if (cb.status !== ChargebackStatus.INITIATED) {
      throw new BadRequestException(
        `Documents can only be added while the chargeback is INITIATED (current: ${cb.status})`,
      );
    }
    const docs = files.map((f) => ({
      path: f.path,
      originalName: f.originalname,
      uploadedBy: new Types.ObjectId(user._id),
      uploadedAt: new Date(),
    }));
    await this.chargebacksRepository.update(id, {
      documents: [...(cb.documents ?? []), ...docs] as any,
    });
    return this.chargebacksRepository.findByIdPopulated(id);
  }

  // ─── Admin submits (needs ≥1 doc) ─────────────────────────────────────────
  async submit(user: RequestUser, id: string) {
    const cb = await this.chargebacksRepository.findByIdActive(id);
    if (!cb) throw new NotFoundException('Chargeback not found');
    if (cb.status !== ChargebackStatus.INITIATED) {
      throw new BadRequestException(
        `Only an initiated chargeback can be submitted (current: ${cb.status})`,
      );
    }
    if (!cb.documents?.length) {
      throw new BadRequestException('Upload at least one document before submitting');
    }
    await this.chargebacksRepository.update(id, {
      status: ChargebackStatus.SUBMITTED,
      submittedBy: new Types.ObjectId(user._id),
      submittedAt: new Date(),
    });

    // Tier 1: documents submitted → Billing must resolve won/lost.
    this.support
      .findBillingIds()
      .then((billingIds) =>
        this.notifications.notifyUsers(
          billingIds,
          'Chargeback Submitted',
          `Documents for a $${cb.amount.toFixed(2)} chargeback were submitted. Please resolve it (won/lost).`,
          NotificationType.CHARGEBACK,
          { chargebackId: id, type: 'chargeback_submitted' },
          user._id,
        ),
      )
      .catch((err) => this.logger.error('notify billing (chargeback submitted) failed', err?.message));

    return this.chargebacksRepository.findByIdPopulated(id);
  }

  // ─── Billing resolves WON / LOST ──────────────────────────────────────────
  async updateStatus(user: RequestUser, id: string, dto: UpdateChargebackStatusDto) {
    const cb = await this.chargebacksRepository.findByIdActive(id);
    if (!cb) throw new NotFoundException('Chargeback not found');
    if (cb.status !== ChargebackStatus.SUBMITTED) {
      throw new BadRequestException(
        `Only a submitted chargeback can be resolved (current: ${cb.status})`,
      );
    }

    const hasDeduction = !!cb.deduction;

    if (dto.status === ChargebackStatus.WON) {
      // ── WON: auto-revert deduction if it exists, then SETTLED ─────────────
      if (hasDeduction && !cb.deductionReverted) {
        await this.deduction.revert(cb.deduction!);
        await this.chargebacksRepository.update(id, {
          status: ChargebackStatus.SETTLED,
          statusBy: new Types.ObjectId(user._id),
          statusAt: new Date(),
          deductionReverted: true,
        });
        // Tier 2: revenue was restored to the rep(s).
        this.notifyDeductedReps(cb.deduction, true);
      } else {
        // No deduction to revert — just settle
        await this.chargebacksRepository.update(id, {
          status: ChargebackStatus.SETTLED,
          statusBy: new Types.ObjectId(user._id),
          statusAt: new Date(),
        });
      }
    } else {
      // ── LOST ──────────────────────────────────────────────────────────────
      if (hasDeduction) {
        // Already deducted → go straight to SETTLED
        await this.chargebacksRepository.update(id, {
          status: ChargebackStatus.SETTLED,
          statusBy: new Types.ObjectId(user._id),
          statusAt: new Date(),
        });
      } else {
        // No deduction yet → stay LOST and notify Admin/SubAdmin to deduct
        await this.chargebacksRepository.update(id, {
          status: ChargebackStatus.LOST,
          statusBy: new Types.ObjectId(user._id),
          statusAt: new Date(),
        });
        // Fire-and-forget notification to admins
        this.notifyAdminsToDeduct(id, cb.amount).catch((err) =>
          this.logger.error('Failed to notify admins for chargeback deduction', err?.message),
        );
      }
    }

    return this.chargebacksRepository.findByIdPopulated(id);
  }

  /** Notify all Admin + SubAdmin users that a LOST chargeback needs deduction. */
  private async notifyAdminsToDeduct(chargebackId: string, amount: number): Promise<void> {
    const adminIds = await this.support.findAdminSubAdminIds();
    await this.notifications.notifyUsers(
      adminIds,
      'Chargeback Lost — Deduction Required',
      `A chargeback of $${amount.toFixed(2)} was marked LOST. Please apply the deduction.`,
      NotificationType.CHARGEBACK,
      { chargebackId, type: 'chargeback_lost' },
    );
  }

  /** Notify the rep(s) a chargeback deduction pulled from (or restored on WON). */
  private notifyDeductedReps(deduction: any, restored: boolean): void {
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
          restored ? 'Chargeback Won — Revenue Restored' : 'Chargeback Deducted',
          restored
            ? `$${r.amount.toFixed(2)} was restored to your revenue (chargeback won).`
            : `$${r.amount.toFixed(2)} was deducted from your revenue for a lost chargeback.`,
          NotificationType.CHARGEBACK,
          { type: restored ? 'chargeback_restored' : 'chargeback_deducted' },
        )
        .catch((err) => this.logger.error('notifyDeductedReps (chargeback) failed', err?.message));
    }
  }

  // ─── Admin deducts (INITIATED, SUBMITTED, or LOST) ────────────────────────
  async deduct(user: RequestUser, id: string, dto: ApplyDeductionDto) {
    const cb = await this.chargebacksRepository.findByIdActive(id);
    if (!cb) throw new NotFoundException('Chargeback not found');

    const allowedStatuses = [
      ChargebackStatus.INITIATED,
      ChargebackStatus.SUBMITTED,
      ChargebackStatus.LOST,
    ];
    if (!allowedStatuses.includes(cb.status)) {
      throw new BadRequestException(
        `Deduction is only allowed when chargeback is initiated, submitted, or lost (current: ${cb.status})`,
      );
    }
    if (cb.deduction) {
      throw new BadRequestException('Deduction has already been applied to this chargeback.');
    }

    // Resolve the target invoice.
    let invoiceId: string;
    if (cb.target === ChargebackTarget.INVOICE) {
      invoiceId = cb.invoiceId!.toString();
    } else {
      if (!dto.invoiceId) {
        throw new BadRequestException(
          'For a client chargeback you must pick which invoice to charge (invoiceId)',
        );
      }
      const clientInvoices = await this.support.findClientPaidInvoices(
        cb.clientId!.toString(),
      );
      if (!clientInvoices.some((inv) => inv._id.toString() === dto.invoiceId)) {
        throw new BadRequestException(
          "The chosen invoice does not belong to this chargeback's client (or has no received payment)",
        );
      }
      invoiceId = dto.invoiceId;
    }

    const invoice = await this.support.findInvoiceById(invoiceId);
    if (!invoice) throw new NotFoundException('Invoice not found');

    if (dto.mode === DeductionMode.SPLIT && dto.repB) {
      const repB = await this.support.findUserById(dto.repB);
      if (!repB) throw new NotFoundException('Rep B user not found');
    }

    const deductionSnapshot = await this.deduction.apply(
      invoice,
      cb.amount,
      dto,
      user._id,
      'chargeback',
    );

    // If status is LOST, deduction settles it. Otherwise keep status as-is.
    const updateData: Record<string, any> = {
      invoiceId: new Types.ObjectId(invoiceId),
      deduction: deductionSnapshot,
    };
    if (cb.status === ChargebackStatus.LOST) {
      updateData.status = ChargebackStatus.SETTLED;
    }

    await this.chargebacksRepository.update(id, updateData);

    // Tier 2: tell the rep(s) whose revenue was just reduced.
    this.notifyDeductedReps(deductionSnapshot, false);

    return this.chargebacksRepository.findByIdPopulated(id);
  }

  // ─── Delete (before settled) ──────────────────────────────────────────────
  async remove(id: string) {
    const cb = await this.chargebacksRepository.findByIdActive(id);
    if (!cb) throw new NotFoundException('Chargeback not found');
    if (cb.status === ChargebackStatus.SETTLED) {
      throw new BadRequestException('A settled chargeback cannot be deleted');
    }
    // If a deduction was already applied (money pulled from the rep/revenue),
    // put it back BEFORE deleting — otherwise the record vanishes while the
    // revenue stays reduced. revert() restores amountPaid, re-credits the
    // rep(s), re-adjusts the linked lead, recomputes closed team-months and
    // re-broadcasts the leaderboards, so every surface reflects the deletion.
    if (cb.deduction && !cb.deductionReverted) {
      await this.deduction.revert(cb.deduction);
      this.notifyDeductedReps(cb.deduction, true);
    }
    await this.chargebacksRepository.softDelete(id);
    return { success: true, id };
  }
}

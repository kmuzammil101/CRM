import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  Invoice,
  InvoiceDocument,
  InvoiceStatus,
} from '../../invoices/schemas/invoice.schema';
import { Client, ClientDocument } from '../../clients/schemas/client.schema';
import { LeadsRepository } from '../../leads/repositories/leads.repository';
import { TeamMonthsService } from '../../team-months/services/team-months.service';
import { LeaderboardGateway } from '../../leaderboard/leaderboard.gateway';
import { UpsellLeaderboardGateway } from '../../leaderboard/upsell-leaderboard.gateway';
import { SplitMode } from '../../commission-splits/schemas/commission-split.schema';
import { ApplyDeductionDto } from '../dto/deduction.dto';
import { Deduction, DeductionMode } from '../schemas/dispute.constants';

const CENT = 0.01;

/**
 * Shared engine that pulls refunded/charged-back money from reps. It writes
 * NEGATIVE, per-rep-attributed entries into the invoice's paymentHistory (so
 * every revenue surface drops), decrements amountPaid, adjusts the linked lead,
 * recomputes any affected closed team-month, and broadcasts leaderboards.
 */
@Injectable()
export class RevenueDeductionService {
  private readonly logger = new Logger(RevenueDeductionService.name);

  constructor(
    @InjectModel(Invoice.name)
    private readonly invoiceModel: Model<InvoiceDocument>,
    @InjectModel(Client.name)
    private readonly clientModel: Model<ClientDocument>,
    private readonly leadsRepository: LeadsRepository,
    private readonly teamMonthsService: TeamMonthsService,
    private readonly leaderboardGateway: LeaderboardGateway,
    private readonly upsellLeaderboardGateway: UpsellLeaderboardGateway,
  ) {}

  /** Net USD currently on the invoice (payments minus prior deductions). */
  netReceivedUsd(invoice: InvoiceDocument): number {
    const sum = (invoice.paymentHistory ?? []).reduce(
      (acc, p) => acc + (p.amountUsd ?? p.amount ?? 0),
      0,
    );
    return Math.round(sum * 100) / 100;
  }

  private idStr(v: any): string {
    return v?._id?.toString() ?? v?.toString();
  }

  /**
   * Derives the invoice status from its money state so `status` never drifts
   * from `amountPaid` after a deduction (refund/chargeback) or a revert:
   *   nothing left → unpaid, fully covered → paid, otherwise partially paid.
   */
  private statusForAmount(amountPaid: number, totalAmount: number): InvoiceStatus {
    if (amountPaid <= CENT) return InvoiceStatus.UNPAID;
    if (amountPaid >= totalAmount - CENT) return InvoiceStatus.PAID;
    return InvoiceStatus.PARTIALLY_PAID;
  }

  /**
   * Validates + applies a deduction of `amount` USD against `invoice`. Returns
   * the Deduction snapshot to store on the refund/chargeback record.
   */
  async apply(
    invoice: InvoiceDocument,
    amount: number,
    dto: ApplyDeductionDto,
    appliedBy: string,
    // Labels the negative paymentHistory entries so refunds and chargebacks are
    // distinguishable in reporting. Defaults to 'refund' (refund path passes
    // nothing); the chargeback path passes 'chargeback'.
    kind: 'refund' | 'chargeback' = 'refund',
  ): Promise<Deduction> {
    const available = this.netReceivedUsd(invoice);
    if (amount <= 0) {
      throw new UnprocessableEntityException('Nothing to deduct');
    }
    if (amount - available > CENT) {
      throw new UnprocessableEntityException(
        `Amount ($${amount.toFixed(2)}) exceeds what remains on the invoice ($${available.toFixed(2)})`,
      );
    }

    const repAId = this.idStr(invoice.createdBy);
    let repBId: string | null = null;
    let repAPercent = 100;
    let repBPercent = 0;

    if (dto.mode === DeductionMode.SPLIT) {
      if (!dto.repB) throw new BadRequestException('repB is required for a split deduction');
      if (dto.repB === repAId) {
        throw new BadRequestException('repB must differ from the invoice creator');
      }
      repBId = dto.repB;
      ({ repAPercent, repBPercent } = this.resolvePercents(
        dto.splitMode ?? SplitMode.PERCENTAGE,
        dto.repAShare ?? 0,
        dto.repBShare ?? 0,
        amount,
      ));
    }

    const repAAmountUsd = Math.round(amount * repAPercent) / 100;
    const repBAmountUsd = Math.round((amount - repAAmountUsd) * 100) / 100;

    // ── Negative, per-rep-attributed payment entries ──────────────────────────
    const now = new Date();
    const entries: any[] = [
      this.negEntry(repAAmountUsd, repAId, now, kind),
    ];
    if (repBId && repBAmountUsd > 0) {
      entries.push(this.negEntry(repBAmountUsd, repBId, now, kind));
    }

    const deducted = Math.min(amount, invoice.amountPaid ?? amount);
    const newAmountPaid = (invoice.amountPaid ?? 0) - deducted;
    await this.invoiceModel
      .findByIdAndUpdate(invoice._id, {
        $push: { paymentHistory: { $each: entries } },
        $inc: { amountPaid: -deducted },
        $set: {
          status: this.statusForAmount(newAmountPaid, invoice.totalAmount ?? 0),
        },
      })
      .exec();

    // ── Adjust the linked lead (best-effort) ──────────────────────────────────
    try {
      const fullyRefunded = available - amount <= CENT;
      const clientId = this.idStr(invoice.clientId);
      if (clientId) {
        const client = await this.clientModel
          .findById(clientId)
          .select('email')
          .lean()
          .exec();
        if (client?.email) {
          await this.leadsRepository.adjustLeadForRefund(
            client.email,
            amount,
            fullyRefunded,
          );
        }
      }
    } catch (err: any) {
      this.logger.error('lead adjust on deduction failed', err?.message);
    }

    // ── Recompute closed snapshots for both reps + broadcast ──────────────────
    try {
      const reps = [repAId, repBId].filter(Boolean) as string[];
      await this.teamMonthsService.recomputeClosedForReps(reps, [now]);
    } catch (err: any) {
      this.logger.error('closed recompute on deduction failed', err?.message);
    }
    void this.leaderboardGateway.broadcastUpdate();
    void this.upsellLeaderboardGateway.broadcastUpdate();

    return {
      invoiceId: invoice._id as Types.ObjectId,
      mode: dto.mode,
      repA: new Types.ObjectId(repAId),
      repB: repBId ? new Types.ObjectId(repBId) : null,
      repAPercent,
      repBPercent,
      repAAmountUsd,
      repBAmountUsd,
      appliedBy: new Types.ObjectId(appliedBy),
      appliedAt: now,
    };
  }

  private negEntry(amountUsd: number, repId: string, when: Date, kind = 'refund') {
    return {
      transactionId: `${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      amount: -amountUsd,
      currency: 'USD',
      amountUsd: -amountUsd,
      fxRate: 1,
      provider: 'manual',
      kind,
      attributedTo: new Types.ObjectId(repId),
      createdAt: when,
    };
  }

  private posEntry(amountUsd: number, repId: string, when: Date) {
    return {
      transactionId: `revert-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      amount: amountUsd,
      currency: 'USD',
      amountUsd: amountUsd,
      fxRate: 1,
      provider: 'manual',
      kind: 'revert',
      attributedTo: new Types.ObjectId(repId),
      createdAt: when,
    };
  }

  /**
   * Reverts a previously-applied deduction (used when a chargeback is WON).
   * Creates positive paymentHistory entries, increments amountPaid, adjusts
   * the linked lead, recomputes team-months, and broadcasts leaderboards.
   */
  async revert(deduction: Deduction): Promise<void> {
    const invoice = await this.invoiceModel.findById(deduction.invoiceId).exec();
    if (!invoice) {
      this.logger.warn(`revert: invoice ${deduction.invoiceId} not found — skipping`);
      return;
    }

    const totalAmount = deduction.repAAmountUsd + deduction.repBAmountUsd;
    // Reverse the deduction IN THE MONTH IT WAS TAKEN — not today. Stamping the
    // positive entries with the deduction's original applied date guarantees the
    // "+" cancels the "-" inside the same month/period, so deleting (or winning)
    // a chargeback weeks/months later cleanly removes it from that month and
    // leaves every other month untouched — no double-counting. Falls back to
    // now only for legacy snapshots that predate appliedAt.
    const when = deduction.appliedAt ? new Date(deduction.appliedAt) : new Date();
    const repAId = deduction.repA.toString();
    const repBId = deduction.repB?.toString() ?? null;

    // ── Positive, per-rep-attributed payment entries (reverse of negEntry) ────
    const entries: any[] = [this.posEntry(deduction.repAAmountUsd, repAId, when)];
    if (repBId && deduction.repBAmountUsd > 0) {
      entries.push(this.posEntry(deduction.repBAmountUsd, repBId, when));
    }

    const newAmountPaid = (invoice.amountPaid ?? 0) + totalAmount;
    await this.invoiceModel
      .findByIdAndUpdate(invoice._id, {
        $push: { paymentHistory: { $each: entries } },
        $inc: { amountPaid: totalAmount },
        $set: {
          status: this.statusForAmount(newAmountPaid, invoice.totalAmount ?? 0),
        },
      })
      .exec();

    // ── Adjust the linked lead (add revenue back — best-effort) ──────────────
    try {
      const clientId = this.idStr(invoice.clientId);
      if (clientId) {
        const client = await this.clientModel
          .findById(clientId)
          .select('email')
          .lean()
          .exec();
        if (client?.email) {
          await this.leadsRepository.adjustLeadForRevert(client.email, totalAmount);
        }
      }
    } catch (err: any) {
      this.logger.error('lead adjust on revert failed', err?.message);
    }

    // ── Recompute closed snapshots for both reps + broadcast ──────────────────
    // Recompute the ORIGINAL month (where the deduction lived), so a closed
    // team-month for that period is corrected — matching where the reversal lands.
    try {
      const reps = [repAId, repBId].filter(Boolean) as string[];
      await this.teamMonthsService.recomputeClosedForReps(reps, [when]);
    } catch (err: any) {
      this.logger.error('closed recompute on revert failed', err?.message);
    }
    void this.leaderboardGateway.broadcastUpdate();
    void this.upsellLeaderboardGateway.broadcastUpdate();
  }

  /** Percentage: shares sum 100. Fixed: USD shares sum to the deduction amount. */
  private resolvePercents(
    mode: SplitMode,
    repAShare: number,
    repBShare: number,
    amount: number,
  ): { repAPercent: number; repBPercent: number } {
    if (mode === SplitMode.PERCENTAGE) {
      if (Math.abs(repAShare + repBShare - 100) > CENT) {
        throw new UnprocessableEntityException('Rep A % and Rep B % must add up to 100');
      }
      const repAPercent = Math.round(repAShare * 100) / 100;
      return { repAPercent, repBPercent: Math.round((100 - repAPercent) * 100) / 100 };
    }
    if (Math.abs(repAShare + repBShare - amount) > CENT) {
      throw new UnprocessableEntityException(
        `Rep A and Rep B amounts must add up to the deducted amount ($${amount.toFixed(2)})`,
      );
    }
    const repAPercent = Math.round((repAShare / amount) * 10000) / 100;
    return { repAPercent, repBPercent: Math.round((100 - repAPercent) * 100) / 100 };
  }
}

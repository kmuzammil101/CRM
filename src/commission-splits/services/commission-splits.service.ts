import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { CommissionSplitsRepository } from '../repositories/commission-splits.repository';
import { TeamsRepository } from '../../teams/repositories/teams.repository';
import { TeamMonthsService } from '../../team-months/services/team-months.service';
import { LeaderboardGateway } from '../../leaderboard/leaderboard.gateway';
import { UpsellLeaderboardGateway } from '../../leaderboard/upsell-leaderboard.gateway';
import { NotificationsService } from '../../notifications/notifications.service';
import { NotificationType } from '../../notifications/schemas/notification.schema';
import {
  CreateCommissionSplitDto,
  EligibleInvoicesQueryDto,
  QueryCommissionSplitsDto,
  UpdateCommissionSplitDto,
} from '../dto/commission-split.dto';
import {
  CommissionSplitDocument,
  SplitMode,
} from '../schemas/commission-split.schema';
import { InvoiceDocument, InvoiceStatus } from '../../invoices/schemas/invoice.schema';
import { UserRole } from '../../users/schemas/user.schema';

export interface RequestUser {
  _id: string;
  role: UserRole;
}

/** Cents tolerance for share-sum validation (FX/rounding slack). */
const CENT = 0.01;

@Injectable()
export class CommissionSplitsService {
  private readonly logger = new Logger(CommissionSplitsService.name);

  constructor(
    private readonly splitsRepository: CommissionSplitsRepository,
    private readonly teamsRepository: TeamsRepository,
    private readonly teamMonthsService: TeamMonthsService,
    private readonly leaderboardGateway: LeaderboardGateway,
    private readonly upsellLeaderboardGateway: UpsellLeaderboardGateway,
    private readonly notifications: NotificationsService,
  ) {}

  /** Tier 2: tell Rep B they received a commission split. */
  private notifyRepBOfSplit(repBId: string, repBPercent: number): void {
    this.notifications
      .notifyUsers(
        [repBId],
        'Commission Split Received',
        `You've been given a ${repBPercent}% commission split on an invoice.`,
        NotificationType.COMMISSION_SPLIT,
        { type: 'commission_split' },
      )
      .catch((err) => this.logger.error('notifyRepBOfSplit failed', err?.message));
  }

  /**
   * After a split changes, refresh everything the moved revenue touches:
   * recompute any CLOSED team-month snapshot covering the invoice's payments for
   * either rep, and push live leaderboard updates. Best-effort.
   */
  private async afterSplitChange(
    invoiceId: string,
    repIds: string[],
  ): Promise<void> {
    try {
      const invoice = await this.splitsRepository.findInvoiceById(invoiceId);
      const paymentDates = (invoice?.paymentHistory ?? [])
        .map((p) => p.createdAt)
        .filter(Boolean)
        .map((d) => new Date(d));
      if (paymentDates.length) {
        await this.teamMonthsService.recomputeClosedForReps(repIds, paymentDates);
      }
    } catch (err: any) {
      this.logger.error('afterSplitChange recompute failed', err?.message);
    }
    // Gateways swallow their own errors internally.
    void this.leaderboardGateway.broadcastUpdate();
    void this.upsellLeaderboardGateway.broadcastUpdate();
  }

  private isAdmin(role: UserRole): boolean {
    return role === UserRole.ADMIN || role === UserRole.SUB_ADMIN;
  }

  /** Total received USD for an invoice: Σ paymentHistory.amountUsd (fallback amount). */
  private totalPaidUsd(invoice: InvoiceDocument): number {
    const sum = (invoice.paymentHistory ?? []).reduce(
      (acc, p) => acc + (p.amountUsd ?? p.amount ?? 0),
      0,
    );
    return Math.round(sum * 100) / 100;
  }

  private idStr(v: any): string {
    return v?._id?.toString() ?? v?.toString();
  }

  // ─── Eligible invoices (Select invoice dropdown) ──────────────────────────

  async getEligibleInvoices(user: RequestUser, query: EligibleInvoicesQueryDto) {
    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 20;
    const skip = (page - 1) * limit;

    const creatorIds = await this.teamCreatorIds(user); // null = unrestricted (admin)
    const { data, total } = await this.splitsRepository.findEligibleInvoices(
      creatorIds,
      query.search,
      skip,
      limit,
    );

    const totalPages = Math.ceil(total / limit);
    return {
      data: data.map((inv) => ({
        _id: inv._id,
        invoiceNumber: inv.invoiceNumber,
        totalAmount: inv.totalAmount,
        currency: inv.currency,
        totalPaidUsd: this.totalPaidUsd(inv),
        client: inv.clientId,
        brand: inv.brandId,
        createdBy: inv.createdBy,
      })),
      totalDocuments: total,
      totalPages,
      previousPage: page > 1 ? page - 1 : null,
      nextPage: page < totalPages ? page + 1 : null,
    };
  }

  // ─── Rep A (creator) + selectable Rep B for an invoice ────────────────────

  async getInvoiceReps(user: RequestUser, invoiceId: string) {
    const invoice = await this.splitsRepository.findInvoiceById(invoiceId);
    if (!invoice) throw new NotFoundException('Invoice not found');
    if (invoice.status !== InvoiceStatus.PAID) {
      throw new BadRequestException('Only fully paid invoices can be split');
    }

    const creatorId = this.idStr(invoice.createdBy);
    const { repBCandidates } = await this.resolveScope(user, creatorId);

    return {
      invoiceId: invoice._id,
      invoiceNumber: invoice.invoiceNumber,
      currency: invoice.currency,
      totalPaidUsd: this.totalPaidUsd(invoice),
      repA: invoice.createdBy, // populated user
      repBCandidates,
    };
  }

  // ─── Create ───────────────────────────────────────────────────────────────

  async create(user: RequestUser, dto: CreateCommissionSplitDto) {
    const invoice = await this.splitsRepository.findInvoiceById(dto.invoiceId);
    if (!invoice) throw new NotFoundException('Invoice not found');
    if (invoice.status !== InvoiceStatus.PAID) {
      throw new BadRequestException('Only fully paid invoices can be split');
    }

    const basisAmountUsd = this.totalPaidUsd(invoice);
    if (basisAmountUsd <= 0) {
      throw new UnprocessableEntityException(
        'This invoice has no recorded USD payments to split',
      );
    }

    const repAId = this.idStr(invoice.createdBy);
    if (dto.repB === repAId) {
      throw new BadRequestException('Rep B must be different from the invoice creator');
    }

    // Scope check: team lead can only touch own-team invoice + own-team Rep B.
    const { teamId } = await this.resolveScope(user, repAId, dto.repB);

    // Rep B must be a real, active user.
    const repBUser = await this.splitsRepository.findUserById(dto.repB);
    if (!repBUser) throw new NotFoundException('Rep B user not found');

    // One split per invoice.
    const existing = await this.splitsRepository.findActiveByInvoice(dto.invoiceId);
    if (existing) {
      throw new ConflictException(
        'This invoice already has a split. Edit or delete it instead.',
      );
    }

    const { repAPercent, repBPercent } = this.resolvePercents(
      dto.mode,
      dto.repAShare,
      dto.repBShare,
      basisAmountUsd,
    );

    try {
      const created = await this.splitsRepository.create({
        invoiceId: new Types.ObjectId(dto.invoiceId),
        repA: new Types.ObjectId(repAId),
        repB: new Types.ObjectId(dto.repB),
        mode: dto.mode,
        repAPercent,
        repBPercent,
        repAInput: dto.repAShare,
        repBInput: dto.repBShare,
        basisAmountUsd,
        teamId: teamId ? new Types.ObjectId(teamId) : null,
        createdBy: new Types.ObjectId(user._id),
      });
      await this.afterSplitChange(dto.invoiceId, [repAId, dto.repB]);
      this.notifyRepBOfSplit(dto.repB, repBPercent);
      return this.splitsRepository.findByIdPopulated(created._id.toString());
    } catch (err: any) {
      if (err?.code === 11000) {
        throw new ConflictException('This invoice already has a split.');
      }
      throw err;
    }
  }

  // ─── List / read ──────────────────────────────────────────────────────────

  async findAll(user: RequestUser, query: QueryCommissionSplitsDto) {
    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 20;
    const skip = (page - 1) * limit;

    const filter: Record<string, any> = {};

    // Invoice filter: exact id wins; otherwise resolve the number search to ids.
    if (query.invoiceId) {
      filter.invoiceId = new Types.ObjectId(query.invoiceId);
    } else if (query.search?.trim()) {
      const ids = await this.splitsRepository.findInvoiceIdsByNumber(
        query.search.trim(),
      );
      filter.invoiceId = { $in: ids }; // empty → no matches
    }

    // Rep filter: collect ids from repId and/or a name search, match repA|repB.
    const repIds: Types.ObjectId[] = [];
    if (query.repId) repIds.push(new Types.ObjectId(query.repId));
    if (query.repName?.trim()) {
      repIds.push(...(await this.splitsRepository.findUserIdsByName(query.repName.trim())));
    }
    if (query.repId || query.repName?.trim()) {
      filter.$or = [{ repA: { $in: repIds } }, { repB: { $in: repIds } }];
    }

    // Team leads only see their own team's splits.
    if (user.role === UserRole.TEAMLEAD) {
      const team = await this.teamsRepository.findByTeamLead(user._id);
      filter.teamId = team ? team._id : new Types.ObjectId(); // no team → none
    }

    const { data, total } = await this.splitsRepository.findAll(filter, skip, limit);
    const totalPages = Math.ceil(total / limit);
    return {
      data,
      totalDocuments: total,
      totalPages,
      previousPage: page > 1 ? page - 1 : null,
      nextPage: page < totalPages ? page + 1 : null,
    };
  }

  async findOne(user: RequestUser, id: string) {
    const split = await this.splitsRepository.findByIdPopulated(id);
    if (!split) throw new NotFoundException('Split not found');
    await this.assertSplitAccess(user, split);
    return split;
  }

  // ─── Update ───────────────────────────────────────────────────────────────

  async update(user: RequestUser, id: string, dto: UpdateCommissionSplitDto) {
    const split = await this.splitsRepository.findByIdActive(id);
    if (!split) throw new NotFoundException('Split not found');
    await this.assertSplitAccess(user, split);

    const invoice = await this.splitsRepository.findInvoiceById(
      split.invoiceId.toString(),
    );
    if (!invoice) throw new NotFoundException('Invoice not found');
    const basisAmountUsd = this.totalPaidUsd(invoice);

    const patch: Record<string, any> = {};

    // Optional Rep B change (re-scope + validate).
    if (dto.repB && dto.repB !== split.repB.toString()) {
      if (dto.repB === split.repA.toString()) {
        throw new BadRequestException('Rep B must differ from the invoice creator');
      }
      await this.resolveScope(user, split.repA.toString(), dto.repB);
      const repBUser = await this.splitsRepository.findUserById(dto.repB);
      if (!repBUser) throw new NotFoundException('Rep B user not found');
      patch.repB = new Types.ObjectId(dto.repB);
    }

    // Optional share/mode change.
    const mode = dto.mode ?? split.mode;
    const repAShare = dto.repAShare ?? split.repAInput;
    const repBShare = dto.repBShare ?? split.repBInput;
    if (
      dto.mode !== undefined ||
      dto.repAShare !== undefined ||
      dto.repBShare !== undefined
    ) {
      const { repAPercent, repBPercent } = this.resolvePercents(
        mode,
        repAShare,
        repBShare,
        basisAmountUsd,
      );
      Object.assign(patch, {
        mode,
        repAPercent,
        repBPercent,
        repAInput: repAShare,
        repBInput: repBShare,
        basisAmountUsd,
      });
    }

    if (!Object.keys(patch).length) return this.splitsRepository.findByIdPopulated(id);
    const prevRepB = split.repB.toString();
    await this.splitsRepository.update(id, patch);
    // repA + old and new repB may all have moved revenue.
    const newRepB = patch.repB ? patch.repB.toString() : prevRepB;
    await this.afterSplitChange(split.invoiceId.toString(), [
      split.repA.toString(),
      prevRepB,
      newRepB,
    ]);
    // Tier 2: notify the (possibly new) Rep B of their current share.
    const finalPercent = patch.repBPercent ?? split.repBPercent;
    this.notifyRepBOfSplit(newRepB, finalPercent);
    return this.splitsRepository.findByIdPopulated(id);
  }

  // ─── Delete (revert) ──────────────────────────────────────────────────────

  async remove(user: RequestUser, id: string) {
    const split = await this.splitsRepository.findByIdActive(id);
    if (!split) throw new NotFoundException('Split not found');
    await this.assertSplitAccess(user, split);
    const deleted = await this.splitsRepository.softDelete(id);
    await this.afterSplitChange(split.invoiceId.toString(), [
      split.repA.toString(),
      split.repB.toString(),
    ]);
    return { success: true, id: deleted?._id };
  }

  // ─── Validation / scoping helpers ─────────────────────────────────────────

  /**
   * Converts the entered shares into canonical percentages (sum = 100),
   * validating against the mode. Percentage: shares must sum to 100. Fixed:
   * USD shares must sum to the invoice's total received USD.
   */
  private resolvePercents(
    mode: SplitMode,
    repAShare: number,
    repBShare: number,
    basisAmountUsd: number,
  ): { repAPercent: number; repBPercent: number } {
    if (mode === SplitMode.PERCENTAGE) {
      if (Math.abs(repAShare + repBShare - 100) > CENT) {
        throw new UnprocessableEntityException(
          'Rep A % and Rep B % must add up to 100',
        );
      }
      const repAPercent = Math.round(repAShare * 100) / 100;
      return { repAPercent, repBPercent: Math.round((100 - repAPercent) * 100) / 100 };
    }

    // Fixed (USD) — must reconcile to the received USD total.
    if (Math.abs(repAShare + repBShare - basisAmountUsd) > CENT) {
      throw new UnprocessableEntityException(
        `Rep A and Rep B amounts must add up to the paid total ($${basisAmountUsd.toFixed(2)})`,
      );
    }
    if (basisAmountUsd <= 0) {
      throw new UnprocessableEntityException('Nothing to split on this invoice');
    }
    const repAPercent = Math.round((repAShare / basisAmountUsd) * 10000) / 100;
    return { repAPercent, repBPercent: Math.round((100 - repAPercent) * 100) / 100 };
  }

  /** Creator ids the caller may split for — null means unrestricted (Admin). */
  private async teamCreatorIds(user: RequestUser): Promise<Types.ObjectId[] | null> {
    if (this.isAdmin(user.role)) return null;
    const team = await this.teamsRepository.findByTeamLead(user._id);
    if (!team) return []; // lead with no team → nothing eligible
    const memberIds = ((team.users as any[]) ?? []).map((u) =>
      (typeof u === 'object' && u._id ? u._id : u).toString(),
    );
    // The lead is stored in assignTeamLead, not users — include their own
    // invoices too so a selling team lead can split what they created.
    if (!memberIds.includes(user._id.toString())) memberIds.push(user._id.toString());
    return memberIds.map((m: string) => new Types.ObjectId(m));
  }

  /**
   * Resolves the team context for a split and (optionally) validates Rep B.
   * TeamLead: creator + Rep B must be in the lead's own team. Admin: unrestricted;
   * team is inferred from the creator's own team (may be null).
   */
  private async resolveScope(
    user: RequestUser,
    creatorId: string,
    repBId?: string,
  ): Promise<{ teamId: string | null; repBCandidates: any[] }> {
    if (user.role === UserRole.TEAMLEAD) {
      const own = await this.teamsRepository.findByTeamLead(user._id);
      if (!own) {
        throw new ForbiddenException('You do not lead a team');
      }
      const fullTeam = await this.teamsRepository.findById(own._id.toString());
      const leadId = user._id.toString();
      // The lead (assignTeamLead) isn't in `users`; treat them as part of the
      // team so they can split their own invoices and be a valid Rep B.
      const memberIds = ((fullTeam?.users as any[]) ?? []).map((u) => this.idStr(u));
      if (!memberIds.includes(leadId)) memberIds.push(leadId);

      if (!memberIds.includes(creatorId)) {
        throw new ForbiddenException(
          'This invoice was not created by a member of your team',
        );
      }
      if (repBId && !memberIds.includes(repBId)) {
        throw new ForbiddenException('Rep B must be a member of your team');
      }
      // Candidate pool = team members + the lead, minus the invoice creator.
      const pool = [...((fullTeam?.users as any[]) ?? [])];
      const leadUser = await this.splitsRepository.findUserById(leadId);
      if (leadUser && !pool.some((u) => this.idStr(u) === leadId)) pool.push(leadUser);
      const repBCandidates = pool.filter((u) => this.idStr(u) !== creatorId);
      return { teamId: own._id.toString(), repBCandidates };
    }

    // Admin / SubAdmin — unrestricted. Team is the creator's team (if any).
    const creatorTeam = await this.teamsRepository.findByMember(creatorId);
    const teamId = creatorTeam ? creatorTeam._id.toString() : null;
    const repBCandidates = await this.splitsRepository.findActiveUsersExcept(creatorId);
    return { teamId, repBCandidates };
  }

  /** TeamLead may only touch splits belonging to their own team. */
  private async assertSplitAccess(
    user: RequestUser,
    split: CommissionSplitDocument,
  ): Promise<void> {
    if (this.isAdmin(user.role)) return;
    if (user.role !== UserRole.TEAMLEAD) {
      throw new ForbiddenException('Not allowed');
    }
    const team = await this.teamsRepository.findByTeamLead(user._id);
    const myTeamId = team?._id?.toString();
    if (!myTeamId || this.idStr(split.teamId) !== myTeamId) {
      throw new ForbiddenException('You can only manage your own team’s splits');
    }
  }
}

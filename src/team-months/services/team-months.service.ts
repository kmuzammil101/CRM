import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { TeamMonthsRepository } from '../repositories/team-months.repository';
import { TeamsRepository } from '../../teams/repositories/teams.repository';
import {
  CloseTeamMonthDto,
  OpenTeamMonthDto,
  UserTargetDto,
} from '../dto/team-month.dto';
import {
  TeamMonthDocument,
  TeamMonthStatus,
  UserResultEntry,
  UserTargetEntry,
} from '../schemas/team-month.schema';
import { JobRole, UserRole } from '../../users/schemas/user.schema';

interface RequestUser {
  _id: string;
  role: UserRole;
}

@Injectable()
export class TeamMonthsService {
  constructor(
    private readonly teamMonthsRepository: TeamMonthsRepository,
    private readonly teamsRepository: TeamsRepository,
  ) {}

  // ─── Open the first period for a team ─────────────────────────────────────

  async openMonth(teamId: string, dto: OpenTeamMonthDto, adminId: string) {
    const team = await this.teamsRepository.findById(teamId);
    if (!team) throw new NotFoundException('Team not found');

    const existingOpen = await this.teamMonthsRepository.findOpenByTeam(teamId);
    if (existingOpen) {
      throw new ConflictException(
        `This team already has an open month (${existingOpen.label}). Close it first.`,
      );
    }

    const startDate = dto.startDate
      ? this.startOfDayUtc(new Date(dto.startDate))
      : new Date();
    const label = dto.label ?? this.labelFromDate(startDate);

    const duplicate = await this.teamMonthsRepository.findByTeamAndLabel(
      teamId,
      label,
    );
    if (duplicate) {
      throw new ConflictException(
        `Month ${label} already exists for this team`,
      );
    }

    const userTargets = this.resolveUserTargets(team, dto.userTargets, dto.teamTarget);

    const created = await this.teamMonthsRepository.create({
      teamId: new Types.ObjectId(teamId),
      label,
      startDate,
      endDate: null,
      status: TeamMonthStatus.OPEN,
      teamTarget: dto.teamTarget,
      userTargets,
    });

    return created;
  }

  // ─── Close the open period (and auto-open the next one) ──────────────────

  async closeMonth(teamId: string, dto: CloseTeamMonthDto, adminId: string) {
    const team = await this.teamsRepository.findById(teamId);
    if (!team) throw new NotFoundException('Team not found');

    const open = await this.teamMonthsRepository.findOpenByTeam(teamId);
    if (!open) {
      throw new NotFoundException(
        'This team has no open month. Open one first via POST /team-months/:teamId/open',
      );
    }

    // The whole close day counts in the month being closed
    const closeDay = dto.closeDate ? new Date(dto.closeDate) : new Date();
    const endDate = this.endOfDayUtc(closeDay);

    if (endDate <= open.startDate) {
      throw new BadRequestException(
        'closeDate must be after the month start date',
      );
    }

    // ── Snapshot the results ────────────────────────────────────────────────
    const memberIds = open.userTargets.map(
      (t) => new Types.ObjectId(t.userId.toString()),
    );
    const [revenueRows, nameMap] = await Promise.all([
      this.teamMonthsRepository.getRevenueByUsersInRange(
        memberIds,
        open.startDate,
        endDate,
      ),
      this.teamMonthsRepository.getUserNames(memberIds),
    ]);
    const revenueMap = new Map(revenueRows.map((r) => [r.userId, r.revenue]));

    const userResults: UserResultEntry[] = open.userTargets.map((t) => {
      const id = t.userId.toString();
      const revenue = Math.round((revenueMap.get(id) ?? 0) * 100) / 100;
      return {
        userId: t.userId,
        name: nameMap.get(id),
        target: t.amount,
        revenue,
        achievedPercentage:
          t.amount > 0 ? Math.round((revenue / t.amount) * 100) : 0,
        targetAchieved: revenue >= t.amount,
      };
    });
    const teamRevenue =
      Math.round(userResults.reduce((sum, r) => sum + r.revenue, 0) * 100) /
      100;

    const closedMonth = await this.teamMonthsRepository.update(
      open._id.toString(),
      {
        status: TeamMonthStatus.CLOSED,
        endDate,
        teamRevenue,
        userResults,
        closedBy: new Types.ObjectId(adminId),
        closedAt: new Date(),
      },
    );

    // ── Auto-open the next period (starts the day after the close day) ─────
    let nextMonth: TeamMonthDocument | null = null;
    if (dto.openNext !== false) {
      const nextTeamTarget = dto.nextTeamTarget ?? open.teamTarget;

      let nextUserTargets: UserTargetEntry[];
      if (dto.nextUserTargets) {
        nextUserTargets = this.resolveUserTargets(
          team,
          dto.nextUserTargets,
          nextTeamTarget,
        );
      } else {
        if (nextTeamTarget !== open.teamTarget) {
          throw new BadRequestException(
            'nextUserTargets is required when nextTeamTarget differs from the current team target',
          );
        }
        // Carry the same per-user targets forward
        nextUserTargets = open.userTargets.map((t) => ({
          userId: t.userId,
          amount: t.amount,
        }));
      }

      const nextLabel = this.nextLabel(open.label);
      const duplicate = await this.teamMonthsRepository.findByTeamAndLabel(
        teamId,
        nextLabel,
      );
      if (duplicate) {
        throw new ConflictException(
          `Cannot auto-open ${nextLabel} — it already exists for this team`,
        );
      }

      nextMonth = await this.teamMonthsRepository.create({
        teamId: new Types.ObjectId(teamId),
        label: nextLabel,
        startDate: new Date(endDate.getTime() + 1), // immediately after close
        endDate: null,
        status: TeamMonthStatus.OPEN,
        teamTarget: nextTeamTarget,
        userTargets: nextUserTargets,
      });

      await this.syncCurrentTargets(
        teamId,
        nextTeamTarget,
        nextUserTargets,
        nextMonth.startDate,
        this.endOfLabelMonthUtc(nextLabel),
      );
    }

    return { closedMonth, nextMonth };
  }

  // ─── Recompute a closed snapshot (e.g. after an invoice is deleted) ────────

  /**
   * Recomputes a CLOSED period's teamRevenue + userResults from current invoice
   * data (which already excludes soft-deleted invoices) and persists it. Mirrors
   * the snapshot logic in closeMonth so the stored shape stays identical.
   */
  private async recomputeClosedSnapshot(
    period: TeamMonthDocument,
  ): Promise<void> {
    if (!period.endDate) return; // closed periods always have an endDate

    const memberIds = period.userTargets.map(
      (t) => new Types.ObjectId(t.userId.toString()),
    );
    const [revenueRows, nameMap] = await Promise.all([
      this.teamMonthsRepository.getRevenueByUsersInRange(
        memberIds,
        period.startDate,
        period.endDate,
      ),
      this.teamMonthsRepository.getUserNames(memberIds),
    ]);
    const revenueMap = new Map(revenueRows.map((r) => [r.userId, r.revenue]));

    const userResults: UserResultEntry[] = period.userTargets.map((t) => {
      const id = t.userId.toString();
      const revenue = Math.round((revenueMap.get(id) ?? 0) * 100) / 100;
      return {
        userId: t.userId,
        name: nameMap.get(id),
        target: t.amount,
        revenue,
        achievedPercentage:
          t.amount > 0 ? Math.round((revenue / t.amount) * 100) : 0,
        targetAchieved: revenue >= t.amount,
      };
    });
    const teamRevenue =
      Math.round(userResults.reduce((sum, r) => sum + r.revenue, 0) * 100) / 100;

    await this.teamMonthsRepository.update(period._id.toString(), {
      teamRevenue,
      userResults,
    });
  }

  /**
   * Called after an invoice is soft-deleted. If the invoice's payments fell
   * inside one or more already-CLOSED periods for its creator, those frozen
   * snapshots are recomputed so the deleted revenue no longer counts toward the
   * closed month.
   */
  async recomputeClosedForDeletedInvoice(
    creatorId: string,
    paymentDates: Date[],
  ): Promise<void> {
    return this.recomputeClosedForReps([creatorId], paymentDates);
  }

  /**
   * Recomputes every CLOSED period whose window covers one of `paymentDates` and
   * that includes any of `userIds` as a member. Used after a commission split is
   * created/edited/deleted (revenue moved between repA/repB) or after a split
   * invoice is deleted — so frozen snapshots for both reps stay accurate.
   */
  async recomputeClosedForReps(
    userIds: string[],
    paymentDates: Date[],
  ): Promise<void> {
    if (!paymentDates.length) return;
    const seen = new Set<string>();
    for (const uid of userIds.filter(Boolean)) {
      const candidates =
        await this.teamMonthsRepository.findClosedCoveringUserDates(
          new Types.ObjectId(uid),
          paymentDates,
        );
      for (const period of candidates) {
        const pid = period._id.toString();
        if (seen.has(pid)) continue;
        const covers =
          !!period.endDate &&
          paymentDates.some(
            (d) => d >= period.startDate && d <= (period.endDate as Date),
          );
        if (covers) {
          seen.add(pid);
          await this.recomputeClosedSnapshot(period);
        }
      }
    }
  }

  // ─── List a team's months ──────────────────────────────────────────────────

  async getTeamMonths(
    teamId: string,
    user: RequestUser,
    page = 1,
    limit = 12,
  ) {
    const team = await this.assertTeamAccess(teamId, user);

    const skip = (+page - 1) * +limit;
    const { data, total } = await this.teamMonthsRepository.findAllByTeam(
      teamId,
      skip,
      +limit,
    );

    // Attach live progress to the open period so the list is directly usable
    const enriched = await Promise.all(
      data.map(async (doc) => {
        const obj = doc.toObject() as any;
        if (doc.status === TeamMonthStatus.OPEN) {
          const live = await this.computeLiveProgress(doc, new Date());
          obj.teamRevenue = live.teamRevenue;
          obj.userResults = live.userResults;
          obj.progressPercentage = live.progressPercentage;
        } else if (obj.teamTarget > 0) {
          obj.progressPercentage = Math.round(
            ((obj.teamRevenue ?? 0) / obj.teamTarget) * 100,
          );
        } else {
          obj.progressPercentage = 0;
        }
        return obj;
      }),
    );

    const totalPages = Math.ceil(total / +limit);
    return {
      teamId,
      teamName: team.teamName,
      data: enriched,
      totalDocuments: total,
      totalPages,
      previousPage: +page > 1 ? +page - 1 : null,
      nextPage: +page < totalPages ? +page + 1 : null,
    };
  }

  // ─── Current open period with live progress ───────────────────────────────

  async getCurrentMonth(teamId: string, user: RequestUser) {
    const team = await this.assertTeamAccess(teamId, user);

    const open = await this.teamMonthsRepository.findOpenByTeam(teamId);
    if (!open) throw new NotFoundException('This team has no open month');

    const live = await this.computeLiveProgress(open, new Date());
    return {
      teamId,
      teamName: team.teamName,
      label: open.label,
      status: open.status,
      startDate: open.startDate,
      endDate: null,
      teamTarget: open.teamTarget,
      ...live,
    };
  }

  // ─── Report: actual calendar month vs the flexible (closed) month ─────────

  async getReport(teamId: string, label: string, user: RequestUser) {
    const team = await this.assertTeamAccess(teamId, user);

    const period = await this.teamMonthsRepository.findByTeamAndLabel(
      teamId,
      label,
    );
    if (!period) {
      throw new NotFoundException(
        `No month ${label} found for this team`,
      );
    }

    const memberIds = period.userTargets.map(
      (t) => new Types.ObjectId(t.userId.toString()),
    );

    // ── Custom view (the flexible month the Admin controls) ────────────────
    let custom: any;
    if (period.status === TeamMonthStatus.CLOSED) {
      custom = {
        startDate: period.startDate,
        endDate: period.endDate,
        teamTarget: period.teamTarget,
        teamRevenue: period.teamRevenue ?? 0,
        progressPercentage:
          period.teamTarget > 0
            ? Math.round(((period.teamRevenue ?? 0) / period.teamTarget) * 100)
            : 0,
        users: period.userResults,
      };
    } else {
      const live = await this.computeLiveProgress(period, new Date());
      custom = {
        startDate: period.startDate,
        endDate: null,
        teamTarget: period.teamTarget,
        ...live,
      };
    }

    // ── Actual view (plain calendar month, same members & targets) ─────────
    const [y, m] = label.split('-').map(Number);
    const actualStart = new Date(Date.UTC(y, m - 1, 1));
    const actualEnd = new Date(Date.UTC(y, m, 0, 23, 59, 59, 999));

    const [revenueRows, nameMap] = await Promise.all([
      this.teamMonthsRepository.getRevenueByUsersInRange(
        memberIds,
        actualStart,
        actualEnd,
      ),
      this.teamMonthsRepository.getUserNames(memberIds),
    ]);
    const revenueMap = new Map(revenueRows.map((r) => [r.userId, r.revenue]));

    const actualUsers = period.userTargets.map((t) => {
      const id = t.userId.toString();
      const revenue = Math.round((revenueMap.get(id) ?? 0) * 100) / 100;
      return {
        userId: t.userId,
        name: nameMap.get(id),
        target: t.amount,
        revenue,
        achievedPercentage:
          t.amount > 0 ? Math.round((revenue / t.amount) * 100) : 0,
        targetAchieved: revenue >= t.amount,
      };
    });
    const actualRevenue =
      Math.round(actualUsers.reduce((sum, u) => sum + u.revenue, 0) * 100) /
      100;

    return {
      teamId,
      teamName: team.teamName,
      label,
      status: period.status,
      custom,
      actual: {
        startDate: actualStart,
        endDate: actualEnd,
        teamTarget: period.teamTarget,
        teamRevenue: actualRevenue,
        progressPercentage:
          period.teamTarget > 0
            ? Math.round((actualRevenue / period.teamTarget) * 100)
            : 0,
        users: actualUsers,
      },
    };
  }

  // ─── All-teams revenue total for a month (custom windows) ─────────────────

  /**
   * Total revenue for a "YYYY-MM" month across ALL teams, each measured over its
   * own flexible window: a CLOSED period uses its snapshotted teamRevenue; an
   * OPEN period is computed live from its startDate up to now (e.g. a July period
   * that opened on the 13th counts from the 13th). Split-aware, USD.
   */
  async getMonthRevenue(month: number, year: number) {
    const label = `${year}-${String(month).padStart(2, '0')}`;
    const periods = await this.teamMonthsRepository.findAllByLabel(label);
    const now = new Date();

    const values = await Promise.all(
      periods.map(async (period) => {
        if (period.status === TeamMonthStatus.CLOSED) {
          return period.teamRevenue ?? 0;
        }
        const memberIds = period.userTargets.map(
          (t) => new Types.ObjectId(t.userId.toString()),
        );
        const rows = await this.teamMonthsRepository.getRevenueByUsersInRange(
          memberIds,
          period.startDate,
          now,
        );
        return rows.reduce((sum, r) => sum + r.revenue, 0);
      }),
    );

    const totalRevenue =
      Math.round(values.reduce((sum, v) => sum + v, 0) * 100) / 100;

    return { month: label, teamsCounted: periods.length, totalRevenue };
  }

  // ─── "My" view: User sees own target/progress, TeamLead sees their team ───

  async getMyMonth(user: RequestUser, label?: string) {
    const team = await this.resolveMyTeam(user);
    const period = await this.resolveTeamPeriod(
      team._id.toString(),
      label,
    );

    // Closed months use the immutable snapshot; open ones are computed live.
    // Both carry a frontsell/upsell breakdown for the dashboard cards.
    const results =
      period.status === TeamMonthStatus.CLOSED
        ? {
            teamRevenue: period.teamRevenue ?? 0,
            userResults: period.userResults,
            progressPercentage:
              period.teamTarget > 0
                ? Math.round(
                    ((period.teamRevenue ?? 0) / period.teamTarget) * 100,
                  )
                : 0,
            ...(await this.buildClosedJobBreakdown(period)),
          }
        : await this.computeLiveProgress(period, new Date());

    const base = {
      teamId: team._id,
      teamName: team.teamName,
      label: period.label,
      status: period.status,
      startDate: period.startDate,
      endDate: period.endDate,
      teamTarget: period.teamTarget,
      teamRevenue: results.teamRevenue,
      teamProgressPercentage: results.progressPercentage,
      frontsell: results.frontsell,
      upsell: results.upsell,
    };

    // TeamLead gets the full per-member breakdown plus their own numbers
    if (user.role === UserRole.TEAMLEAD) {
      const leadId = user._id.toString();
      const leadEntry = results.userResults.find(
        (r: any) => r.userId.toString() === leadId,
      );
      const leadTarget = leadEntry?.target ?? 0;
      const leadRevenue = leadEntry?.revenue ?? 0;
      return {
        ...base,
        userResults: results.userResults,
        me: {
          userId: user._id,
          name: (leadEntry as any)?.name,
          target: leadTarget,
          revenue: leadRevenue,
          achievedPercentage:
            leadTarget > 0
              ? Math.round((leadRevenue / leadTarget) * 100)
              : 0,
          targetAchieved: leadRevenue >= leadTarget,
          remainingAmount: Math.max(leadTarget - leadRevenue, 0),
          includedInMonth: !!leadEntry,
        },
      };
    }

    // Regular user only gets their own numbers (plus the team aggregate)
    const myId = user._id.toString();
    const mine = results.userResults.find(
      (r: any) => r.userId.toString() === myId,
    );
    const target = mine?.target ?? 0;
    const revenue = mine?.revenue ?? 0;
    return {
      ...base,
      myTarget: target,
      myRevenue: revenue,
      myAchievedPercentage:
        target > 0 ? Math.round((revenue / target) * 100) : 0,
      myTargetAchieved: revenue >= target,
      myRemainingAmount: Math.max(target - revenue, 0),
      includedInMonth: !!mine,
    };
  }

  async getMyMonthInvoices(
    user: RequestUser,
    label?: string,
    page = 1,
    limit = 10,
  ) {
    const team = await this.resolveMyTeam(user);
    const period = await this.resolveTeamPeriod(team._id.toString(), label);

    const from = period.startDate;
    const to = period.endDate ?? new Date();

    // User → only their own invoices; TeamLead → every member of the period
    let creatorIds: Types.ObjectId[];
    if (user.role === UserRole.TEAMLEAD) {
      creatorIds = period.userTargets.map(
        (t) => new Types.ObjectId(t.userId.toString()),
      );
      // Include the lead's own invoices in case they sell too
      const selfId = new Types.ObjectId(user._id.toString());
      if (!creatorIds.some((id) => id.equals(selfId))) {
        creatorIds.push(selfId);
      }
    } else {
      creatorIds = [new Types.ObjectId(user._id.toString())];
    }

    const skip = (+page - 1) * +limit;
    const { data, total } =
      await this.teamMonthsRepository.findInvoicesPaidInRange(
        creatorIds,
        from,
        to,
        skip,
        +limit,
      );

    // For each invoice, expose only what was paid inside this madeable month
    const invoices = data.map((inv: any) => {
      const paymentsInMonth = (inv.paymentHistory ?? []).filter(
        (p: any) =>
          p.createdAt &&
          new Date(p.createdAt) >= from &&
          new Date(p.createdAt) <= to,
      );
      const paidInMonth =
        Math.round(
          paymentsInMonth.reduce(
            (sum: number, p: any) => sum + (p.amount ?? 0),
            0,
          ) * 100,
        ) / 100;
      const { paymentHistory, ...rest } = inv;
      return { ...rest, paidInMonth, paymentsInMonth };
    });

    const totalPages = Math.ceil(total / +limit);
    return {
      teamId: team._id,
      teamName: team.teamName,
      label: period.label,
      status: period.status,
      startDate: period.startDate,
      endDate: period.endDate,
      data: invoices,
      totalDocuments: total,
      totalPages,
      previousPage: +page > 1 ? +page - 1 : null,
      nextPage: +page < totalPages ? +page + 1 : null,
    };
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  async getUserPerformance(
    teamId: string,
    userId: string,
    user: RequestUser,
    year = new Date().getUTCFullYear(),
  ) {
    const team = await this.assertTeamAccess(teamId, user);
    const months = await this.teamMonthsRepository.findByTeamAndYear(
      teamId,
      year,
    );

    const rows = await Promise.all(
      months.map(async (period) => {
        const targetEntry = period.userTargets.find(
          (target) => target.userId.toString() === userId,
        );

        if (!targetEntry) return null;

        let result: any = null;
        if (period.status === TeamMonthStatus.CLOSED) {
          result = period.userResults.find(
            (entry) => entry.userId.toString() === userId,
          );
        } else {
          const live = await this.computeLiveProgress(period, new Date());
          result = live.userResults.find(
            (entry: any) => entry.userId.toString() === userId,
          );
        }

        const target = targetEntry.amount;
        const revenue = result?.revenue ?? 0;
        return {
          label: period.label,
          status: period.status,
          startDate: period.startDate,
          endDate: period.endDate,
          target,
          revenue,
          achievedPercentage:
            target > 0 ? Math.round((revenue / target) * 100) : 0,
          targetAchieved: revenue >= target,
        };
      }),
    );

    const filteredRows = rows.filter((row): row is NonNullable<typeof row> =>
      Boolean(row),
    );
    const totalTarget = filteredRows.reduce((sum, row) => sum + row.target, 0);
    const totalRevenue =
      Math.round(
        filteredRows.reduce((sum, row) => sum + row.revenue, 0) * 100,
      ) / 100;

    return {
      teamId,
      teamName: team.teamName,
      userId,
      year,
      totalTarget,
      totalRevenue,
      achievedPercentage:
        totalTarget > 0 ? Math.round((totalRevenue / totalTarget) * 100) : 0,
      targetAchieved: totalRevenue >= totalTarget,
      months: filteredRows,
    };
  }

  /** Finds the team the requester belongs to (lead or member). */
  private async resolveMyTeam(user: RequestUser) {
    if (user.role === UserRole.TEAMLEAD) {
      const team = await this.teamsRepository.findByTeamLead(
        user._id.toString(),
      );
      if (!team) throw new NotFoundException('You are not assigned to any team');
      return team;
    }
    const membership = await this.teamsRepository.findByMember(
      user._id.toString(),
    );
    if (!membership) {
      throw new NotFoundException('You are not part of any team');
    }
    const team = await this.teamsRepository.findById(
      membership._id.toString(),
    );
    if (!team) throw new NotFoundException('You are not part of any team');
    return team;
  }

  /** Returns the period for a label, or the open one when no label is given. */
  private async resolveTeamPeriod(teamId: string, label?: string) {
    const period = label
      ? await this.teamMonthsRepository.findByTeamAndLabel(teamId, label)
      : await this.teamMonthsRepository.findOpenByTeam(teamId);
    if (!period) {
      throw new NotFoundException(
        label
          ? `No month ${label} found for your team`
          : 'Your team has no open month',
      );
    }
    return period;
  }

  private async computeLiveProgress(period: TeamMonthDocument, until: Date) {
    const memberIds = period.userTargets.map(
      (t) => new Types.ObjectId(t.userId.toString()),
    );
    const [revenueRows, nameMap, jobMap] = await Promise.all([
      this.teamMonthsRepository.getRevenueByUsersInRange(
        memberIds,
        period.startDate,
        until,
      ),
      this.teamMonthsRepository.getUserNames(memberIds),
      this.teamMonthsRepository.getUserJobs(memberIds),
    ]);
    const revenueMap = new Map(revenueRows.map((r) => [r.userId, r.revenue]));

    const userResults = period.userTargets.map((t) => {
      const id = t.userId.toString();
      const revenue = Math.round((revenueMap.get(id) ?? 0) * 100) / 100;
      return {
        userId: t.userId,
        name: nameMap.get(id),
        job: jobMap.get(id),
        target: t.amount,
        revenue,
        achievedPercentage:
          t.amount > 0 ? Math.round((revenue / t.amount) * 100) : 0,
        targetAchieved: revenue >= t.amount,
      };
    });
    const teamRevenue =
      Math.round(userResults.reduce((sum, r) => sum + r.revenue, 0) * 100) /
      100;

    return {
      teamRevenue,
      userResults,
      progressPercentage:
        period.teamTarget > 0
          ? Math.round((teamRevenue / period.teamTarget) * 100)
          : 0,
      ...this.buildJobBreakdown(userResults),
    };
  }

  /**
   * Splits per-member targets/revenue into frontsell vs upsell groups so the
   * dashboard can show separate "Front Target" and "Upsell Target" cards.
   */
  private buildJobBreakdown(
    userResults: { job?: string; target: number; revenue: number }[],
  ) {
    const group = (job: JobRole) => {
      const members = userResults.filter((r) => r.job === job);
      const target = members.reduce((sum, r) => sum + r.target, 0);
      const revenue =
        Math.round(members.reduce((sum, r) => sum + r.revenue, 0) * 100) / 100;
      return {
        target,
        revenue,
        memberCount: members.length,
        progressPercentage: target > 0 ? Math.round((revenue / target) * 100) : 0,
      };
    };

    return {
      frontsell: group(JobRole.FRONTSELL),
      upsell: group(JobRole.UPSELL),
    };
  }

  /**
   * Frontsell/upsell breakdown for a CLOSED month. The snapshot's userResults
   * don't store job, so we fetch each member's current job to group them.
   */
  private async buildClosedJobBreakdown(period: TeamMonthDocument) {
    const memberIds = period.userResults.map(
      (r) => new Types.ObjectId(r.userId.toString()),
    );
    const jobMap = await this.teamMonthsRepository.getUserJobs(memberIds);
    const withJobs = period.userResults.map((r) => ({
      job: jobMap.get(r.userId.toString()),
      target: r.target,
      revenue: r.revenue,
    }));
    return this.buildJobBreakdown(withJobs);
  }

  /**
   * Validates provided per-user targets against team membership and the team
   * target (same business rule as TeamsService: user targets must sum to the
   * team target). Falls back to a snapshot of each member's current
   * User.target.amount when none are provided.
   */
  private resolveUserTargets(
    team: any,
    provided: UserTargetDto[] | undefined,
    teamTarget: number,
  ): UserTargetEntry[] {
    const members: any[] = (team.users as any[]) ?? [];
    const memberIdSet = new Set(
      members.map((u: any) => (u._id ? u._id.toString() : u.toString())),
    );

    if (provided && provided.length > 0) {
      for (const t of provided) {
        if (!memberIdSet.has(t.userId)) {
          throw new BadRequestException(
            `User ${t.userId} is not a member of this team`,
          );
        }
      }
      const uniqueIds = new Set(provided.map((t) => t.userId));
      if (uniqueIds.size !== provided.length) {
        throw new BadRequestException('Duplicate userId in userTargets');
      }
      const sum = provided.reduce((acc, t) => acc + t.amount, 0);
      if (sum !== teamTarget) {
        throw new BadRequestException(
          'Total user targets must exactly match the team target',
        );
      }
      return provided.map((t) => ({
        userId: new Types.ObjectId(t.userId),
        amount: t.amount,
      }));
    }

    // Default: snapshot current members with their existing User.target amounts
    return members.map((u: any) => ({
      userId: new Types.ObjectId(u._id ? u._id.toString() : u.toString()),
      amount: u.target?.amount ?? 0,
    }));
  }

  private async assertTeamAccess(teamId: string, user: RequestUser) {
    const team = await this.teamsRepository.findById(teamId);
    if (!team) throw new NotFoundException('Team not found');

    if (user.role === UserRole.TEAMLEAD) {
      const leadId =
        (team.assignTeamLead as any)?._id?.toString() ??
        team.assignTeamLead?.toString();
      if (leadId !== user._id.toString()) {
        throw new ForbiddenException(
          'You can only view months of your own team',
        );
      }
    }
    return team;
  }

  private labelFromDate(date: Date): string {
    const m = String(date.getUTCMonth() + 1).padStart(2, '0');
    return `${date.getUTCFullYear()}-${m}`;
  }

  private nextLabel(label: string): string {
    const [y, m] = label.split('-').map(Number);
    const nextY = m === 12 ? y + 1 : y;
    const nextM = m === 12 ? 1 : m + 1;
    return `${nextY}-${String(nextM).padStart(2, '0')}`;
  }

  private startOfDayUtc(date: Date): Date {
    return new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
    );
  }

  private endOfDayUtc(date: Date): Date {
    return new Date(
      Date.UTC(
        date.getUTCFullYear(),
        date.getUTCMonth(),
        date.getUTCDate(),
        23,
        59,
        59,
        999,
      ),
    );
  }

  private endOfLabelMonthUtc(label: string): Date {
    const [year, month] = label.split('-').map(Number);
    return new Date(Date.UTC(year, month, 0, 23, 59, 59, 999));
  }

  private async syncCurrentTargets(
    teamId: string,
    teamTarget: number,
    userTargets: UserTargetEntry[],
    fromDate: Date,
    toDate: Date,
  ): Promise<void> {
    await Promise.all([
      this.teamsRepository.update(teamId, {
        target: teamTarget,
        startDate: fromDate,
        endDate: toDate,
      }),
      this.teamMonthsRepository.bulkUpdateUserTargets(
        userTargets.map((target) => ({
          userId: target.userId.toString(),
          target: {
            amount: target.amount,
            fromDate,
            toDate,
          },
        })),
      ),
    ]);
  }
}

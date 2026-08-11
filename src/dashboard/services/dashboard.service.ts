import { BadRequestException, Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import { DashboardRepository } from '../repositories/dashboard.repository';
import { ClientsRepository } from '../../clients/repositories/clients.repository';
import { TeamsRepository } from '../../teams/repositories/teams.repository';
import { UsersRepository } from '../../users/repositories/users.repository';
import { CurrencyService } from '../../currency/currency.service';

@Injectable()
export class DashboardService {
  constructor(
    private readonly dashboardRepo: DashboardRepository,
    private readonly clientsRepo: ClientsRepository,
    private readonly teamsRepo: TeamsRepository,
    private readonly usersRepo: UsersRepository,
    private readonly currencyService: CurrencyService,
  ) {}

  // ─── Helper: Build invoice filter from query params ───────────────────────

  private buildInvoiceFilter(
    year?: number,
    quarter?: string,
    month?: number,
    brandId?: string,
    from?: string,
    to?: string,
  ): Record<string, any> {
    const filter: Record<string, any> = {};

    const dateRange = this.dashboardRepo.buildDateRange(year, quarter, month, from, to);
    if (dateRange) filter.dateOfIssue = dateRange;
    // Use $in to match both string-stored (legacy) and ObjectId-stored brandIds
    if (brandId)
      filter.brandId = { $in: [brandId, new Types.ObjectId(brandId)] };

    return filter;
  }

  // ─── Daily incoming revenue (gross, excl. refunds & chargebacks) ──────────

  /**
   * Total money that CAME IN over a date range, attributed by payment date.
   * `from`/`to` are 'YYYY-MM-DD' and BOTH inclusive (5 Jun→7 Jun covers the
   * 5th, 6th and 7th; 5 Jun→5 Jun is just the 5th). Day boundaries are UTC, to
   * match the rest of the dashboard. Excludes refunds, chargebacks and reverts
   * — this is gross incoming revenue, in USD. Missing from/to default to today.
   */
  async getDailyIncomingRevenue(from?: string, to?: string) {
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    if ((from && !dateRe.test(from)) || (to && !dateRe.test(to))) {
      throw new BadRequestException(
        'from/to must be dates in YYYY-MM-DD format',
      );
    }

    const today = new Date().toISOString().slice(0, 10);
    const fromDay = from || today;
    const toDay = to || today;
    if (fromDay > toDay) {
      throw new BadRequestException('`from` date cannot be after `to` date');
    }

    const range = this.dashboardRepo.buildDateRange(
      undefined,
      undefined,
      undefined,
      fromDay,
      toDay,
    )!;

    const rows = await this.dashboardRepo.getIncomingRevenueByDay(
      range.$gte,
      range.$lte,
    );

    const round2 = (n: number) => Math.round(n * 100) / 100;
    const breakdown = rows.map((r) => ({
      date: r.date,
      revenue: round2(r.revenue),
      count: r.count,
    }));

    return {
      from: fromDay,
      to: toDay,
      currency: 'USD',
      totalRevenue: round2(breakdown.reduce((s, r) => s + r.revenue, 0)),
      paymentCount: breakdown.reduce((s, r) => s + r.count, 0),
      breakdown,
    };
  }

  // ─── Overview ─────────────────────────────────────────────────────────────

  async getOverview(
    year?: number,
    quarter?: string,
    month?: number,
    brandId?: string,
    from?: string,
    to?: string,
  ) {
    const invoiceFilter = this.buildInvoiceFilter(
      year,
      quarter,
      month,
      brandId,
      from,
      to,
    );
    // Match both string-stored (legacy) and ObjectId-stored brandIds in clients
    const clientFilter = brandId
      ? { brandId: { $in: [brandId, new Types.ObjectId(brandId)] } }
      : {};

    const [
      totalRevenue,
      invoiceCounts,
      totalClients,
      activeTeamsCount,
      recentInvoices,
      roleContribution,
    ] = await Promise.all([
      this.dashboardRepo.getTotalRevenue(invoiceFilter),
      this.dashboardRepo.getInvoiceCounts(invoiceFilter),
      this.clientsRepo.findAll(clientFilter, 0, 0).then((r) => r.total),
      this.teamsRepo.findAll({}, 0, 999).then((r) => r.total),
      this.dashboardRepo.getRecentInvoices(invoiceFilter, 5),
      this.dashboardRepo.getRoleContribution(invoiceFilter),
    ]);

    // Revenue flow always uses the full selected year (or current year)
    const flowYear = year || new Date().getFullYear();
    const revenueFlow = await this.dashboardRepo.getMonthlyRevenue(
      flowYear,
      brandId,
    );

    return {
      kpis: {
        totalRevenue,
        totalClients,
        totalInvoices: invoiceCounts.total,
        pendingInvoices: invoiceCounts.pending,
        activeTeams: activeTeamsCount,
      },
      revenueFlow,
      roleContribution,
      recentInvoices,
    };
  }

  // ─── Top Performers ───────────────────────────────────────────────────────

  async getTopPerformers(
    type: 'overall' | 'team',
    year?: number,
    quarter?: string,
    month?: number,
    brandId?: string,
    teamId?: string,
    from?: string,
    to?: string,
  ) {
    const invoiceFilter = this.buildInvoiceFilter(
      year,
      quarter,
      month,
      brandId,
      from,
      to,
    );

    let userIds: Types.ObjectId[] | undefined;

    if (type === 'team' && teamId) {
      const team = await this.teamsRepo.findById(teamId);
      if (!team) return [];
      // Collect team lead + all members
      const allUserIds = [team.assignTeamLead, ...(team.users || [])].map(
        (u: any) => new Types.ObjectId(u._id || u),
      );
      userIds = allUserIds;
    }

    return this.dashboardRepo.getTopPerformers(
      invoiceFilter,
      userIds,
      type === 'team' ? 3 : 5,
    );
  }

  // ─── Team Lead Overview ───────────────────────────────────────────────────

  async getTeamLeadOverview(userId: string, year?: number, quarter?: string, month?: number) {
    const y = year || new Date().getFullYear();
    const dateRange = this.dashboardRepo.buildDateRange(y, quarter, month);

    // 1. Personal Performance
    const user = await this.usersRepo.findById(userId);
    const personalTarget = user?.target?.amount || 0;

    const personalSalesData = await this.dashboardRepo.getUserSalesInPeriod(
      [new Types.ObjectId(userId)],
      dateRange,
    );
    const personalSales =
      personalSalesData.find((s) => s.userId === userId)?.revenue || 0;
    const personalTargetProgress =
      personalTarget > 0
        ? Math.min(Math.round((personalSales / personalTarget) * 100), 100)
        : 0;

    // 2. Team Performance
    const { data: teams } = await this.teamsRepo.findAll(
      { assignTeamLead: userId },
      0,
      1,
    );
    const team = teams[0];

    if (!team) {
      return {
        personalPerformance: {
          sales: personalSales,
          target: personalTarget,
          progress: personalTargetProgress,
        },
        teamPerformance: null,
      };
    }

    const membersIds = (team.users || []).map(
      (id: any) => new Types.ObjectId(id._id || id),
    );
    const allTeamMemberIds = [new Types.ObjectId(userId), ...membersIds];

    const teamSalesData = await this.dashboardRepo.getUserSalesInPeriod(
      allTeamMemberIds,
      dateRange,
    );
    const teamRevenue = teamSalesData.reduce((sum, s) => sum + s.revenue, 0);
    const teamTarget = team.target || 0;
    const teamQuotaProgress =
      teamTarget > 0
        ? Math.min(Math.round((teamRevenue / teamTarget) * 100), 100)
        : 0;

    return {
      personalPerformance: {
        sales: personalSales,
        target: personalTarget,
        progress: personalTargetProgress,
      },
      teamPerformance: {
        teamId: team._id,
        teamName: team.teamName,
        teamRevenue,
        teamTarget,
        teamQuotaProgress,
        activeMembers: membersIds.length,
      },
    };
  }

  // ─── Team Performance Breakdown ───────────────────────────────────────────

  async getTeamPerformance(teamId: string, year?: number, quarter?: string, month?: number, from?: string, to?: string) {
    const team = await this.teamsRepo.findById(teamId);
    if (!team) return null;

    const y = year || new Date().getFullYear();
    const dateRange = this.dashboardRepo.buildDateRange(y, quarter, month, from, to);

    // Get only the users in the users array, excluding the team lead
    const allUsers = team.users || [];
    const userObjectIds = allUsers.map(
      (u: any) => new Types.ObjectId(u._id || u),
    );

    // Get sales per user in the period
    const salesData = await this.dashboardRepo.getUserSalesInPeriod(
      userObjectIds,
      dateRange,
    );
    const salesMap = new Map(salesData.map((s) => [s.userId, s.revenue]));

    // Determine period label
    const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const periodLabel = month
      ? `${monthNames[(month - 1) % 12]} ${y}`
      : quarter
        ? quarter.toUpperCase()
        : 'ALL';

    // Build response per user
    const members = allUsers.map((u: any) => {
      const userId = (u._id || u).toString();
      const currentSales = salesMap.get(userId) ?? 0;
      const targetAmount = u.target?.amount ?? 0;
      const remaining = Math.max(targetAmount - currentSales, 0);
      const percentage =
        targetAmount > 0
          ? Math.min(Math.round((currentSales / targetAmount) * 100), 100)
          : 0;

      return {
        userId,
        name: u.name,
        job: u.job,
        role: u.role,
        periodLabel,
        currentSales,
        targetAmount,
        achievedPercentage: percentage,
        remainingAmount: remaining,
        targetAchieved: currentSales >= targetAmount,
        targetPeriod: u.target
          ? { fromDate: u.target.fromDate, toDate: u.target.toDate }
          : null,
      };
    });

    return {
      teamId,
      teamName: team.teamName,
      period: periodLabel,
      members,
    };
  }

  // ─── Contributor Deep Dive ────────────────────────────────────────────────

  async getContributorDeepDive(userId: string, year?: number, quarter?: string, month?: number, from?: string, to?: string) {
    const y = year || new Date().getFullYear();

    const user = await this.usersRepo.findById(userId);
    if (!user) return null;

    const dateRange = this.dashboardRepo.buildDateRange(y, quarter, month, from, to);

    const [monthlyRevenue, periodRevenue] = await Promise.all([
      this.dashboardRepo.getContributorMonthlyRevenue(userId, y),
      this.dashboardRepo.getContributorYearToDate(userId, y, dateRange),
    ]);

    // Sort monthly revenue by month ascending
    const sortedMonthlyRevenue = [...monthlyRevenue].sort((a, b) => a.month - b.month);

    const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const periodLabel = month
      ? `${monthNames[(month - 1) % 12]} ${y}`
      : quarter
        ? `${quarter.toUpperCase()} ${y}`
        : `${y}`;

    return {
      userId,
      name: user.name,
      job: user.job,
      year: y,
      period: periodLabel,
      monthlyRevenue: sortedMonthlyRevenue,
      targetSnapshot: user.target
        ? {
            assignedQuota: user.target.amount,
            activePeriod: {
              from: user.target.fromDate,
              to: user.target.toDate,
            },
            periodRevenue,
            achievedPercentage:
              user.target.amount > 0
                ? Math.min(
                    Math.round((periodRevenue / user.target.amount) * 100),
                    100,
                  )
                : 0,
          }
        : null,
    };
  }

  // ─── User Dashboard: Overview ─────────────────────────────────────────────

  async getUserDashboardOverview(
    userId: string,
    year?: number,
    quarter?: string,
    month?: number,
  ) {
    const invoiceFilter = this.buildInvoiceFilter(year, quarter, month);
    invoiceFilter.createdBy = new Types.ObjectId(userId);

    const clientFilter = { userId: new Types.ObjectId(userId) };

    const [revenue, invoiceCounts, clientsResult, user] = await Promise.all([
      // Split-aware: includes revenue split TO this user, excludes what they split away.
      this.dashboardRepo.getRevenueAttributedToUser(userId, invoiceFilter),
      this.dashboardRepo.getInvoiceCounts(invoiceFilter),
      this.clientsRepo.findAll(clientFilter, 0, 0),
      this.usersRepo.findById(userId),
    ]);

    const target = user?.target?.amount ?? 0;
    const remainingTarget = Math.max(target - revenue, 0);

    return {
      revenue,
      totalPaidInvoices: invoiceCounts.total - invoiceCounts.pending, // Simplified
      totalClients: clientsResult.total,
      target,
      remainingTarget,
    };
  }

  // ─── User Dashboard: Revenue Growth (Weekly) ─────────────────────────────

  async getUserRevenueGrowth(userId: string, year?: number, month?: number) {
    const y = year || new Date().getFullYear();
    const m = month || new Date().getMonth() + 1;

    return this.dashboardRepo.getUserWeeklyRevenue(userId, y, m);
  }

  // ─── User Dashboard: Job Role Leaders ────────────────────────────────────

  async getJobRoleLeaders(jobRole?: string) {
    // Top 5 performers in the same job role
    const filter = jobRole ? { 'user.job': jobRole } : {};
    return this.dashboardRepo.getTopPerformers({}, undefined, 5);
    // Note: getTopPerformers already does a lookup, but I might need to filter by job role before/after
    // For now, let's just return top performers as a placeholder for the leaderboard
  }

  // ─── User Dashboard: Clients ─────────────────────────────────────────────

  async getUserClients(userId: string) {
    const { data } = await this.clientsRepo.findAll(
      { userId: new Types.ObjectId(userId) },
      0,
      10,
    );
    return data.map((c) => ({
      name: `${c.firstName} ${c.lastName}`,
      contact: c.email || c.phone || 'N/A',
    }));
  }

  // ─── User Dashboard: Invoices ────────────────────────────────────────────

  async getUserInvoices(userId: string) {
    const invoices = await this.dashboardRepo.getRecentInvoices(
      { createdBy: new Types.ObjectId(userId) },
      10,
    );
    return invoices.map((inv) => ({
      invoiceNo: inv.invoiceNumber,
      amount: inv.totalAmount,
      status: inv.status,
    }));
  }

  // ─── Billing Dashboard ────────────────────────────────────────────────────

  /**
   * Returns all data required for the Billing Dashboard:
   *  - kpis: totalRevenue, paidInvoicesCount, pendingCount, outstandingBalance
   *  - revenueFlow: monthly amountPaid for the selected year (always full year)
   *  - recentTransactions: 10 latest invoices (invoiceNumber, totalAmount, status)
   *
   * Supports the same filter set as the Admin overview:
   *  year, quarter, month, brandId
   */
  async getBillingDashboard(
    year?: number,
    quarter?: string,
    month?: number,
    brandId?: string,
    from?: string,
    to?: string,
  ) {
    const invoiceFilter = this.buildInvoiceFilter(
      year,
      quarter,
      month,
      brandId,
      from,
      to,
    );
    const flowYear = year || new Date().getFullYear();

    // Live rate table for converting unpaid (outstanding) balances to USD.
    const rates = await this.currencyService.getRates();

    const [kpis, totalRevenue, revenueFlow, recentTransactions] =
      await Promise.all([
        this.dashboardRepo.getBillingKpis(invoiceFilter, rates),
        // Revenue is attributed by payment date, not invoice creation date.
        this.dashboardRepo.getTotalRevenue(invoiceFilter),
        this.dashboardRepo.getMonthlyRevenue(flowYear, brandId),
        this.dashboardRepo.getRecentInvoices(invoiceFilter, 10),
      ]);

    return {
      kpis: { totalRevenue, ...kpis },
      revenueFlow,
      recentTransactions: recentTransactions.map((inv) => ({
        invoiceNumber: inv.invoiceNumber,
        totalAmount: inv.totalAmount,
        amountPaid: inv.amountPaid,
        status: inv.status,
        dateOfIssue: inv.dateOfIssue,
        client: inv.clientId,
        brand: inv.brandId,
      })),
    };
  }
}

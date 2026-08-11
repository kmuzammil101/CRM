import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { DashboardService } from '../services/dashboard.service';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { UserRole } from '../../users/schemas/user.schema';

@Controller('dashboard')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUB_ADMIN)
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  // ─── GET /dashboard/overview ──────────────────────────────────────────────
  /**
   * Returns KPIs, Revenue Flow chart, Role Contribution donut, Recent Invoices.
   * Query params:
   *  - year     (e.g. 2026)       — defaults to current year
   *  - quarter  (Q1/Q2/Q3/Q4)    — optional
   *  - month    (1–12)            — optional
   *  - brandId                   — optional, filters by brand
   */
  @Get('overview')
  async getOverview(
    @Query('year') year?: string,
    @Query('quarter') quarter?: string,
    @Query('month') month?: string,
    @Query('brandId') brandId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.dashboardService.getOverview(
      year ? +year : undefined,
      quarter,
      month ? +month : undefined,
      brandId,
      from,
      to,
    );
  }

  // ─── GET /dashboard/daily-revenue ─────────────────────────────────────────
  /**
   * Total money that CAME IN over a date range (Admin/SubAdmin), attributed by
   * payment date and EXCLUDING refunds & chargebacks (gross incoming revenue).
   * Query params:
   *  - from  ('YYYY-MM-DD')  — start day, inclusive (defaults to today)
   *  - to    ('YYYY-MM-DD')  — end day, inclusive   (defaults to today)
   * e.g. from=2026-06-05&to=2026-06-07 covers the 5th, 6th and 7th; using the
   * same date for both returns just that single day.
   */
  @Get('daily-revenue')
  async getDailyRevenue(
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.dashboardService.getDailyIncomingRevenue(from, to);
  }

  // ─── GET /dashboard/top-performers ───────────────────────────────────────
  /**
   * Returns top performers system-wide or within a specific team.
   * Query params:
   *  - type     ('overall' | 'team')  — required
   *  - teamId                         — required when type=team
   *  - year, quarter, month, brandId  — optional filters
   */
  @Get('top-performers')
  async getTopPerformers(
    @Query('type') type: 'overall' | 'team' = 'overall',
    @Query('year') year?: string,
    @Query('quarter') quarter?: string,
    @Query('month') month?: string,
    @Query('brandId') brandId?: string,
    @Query('teamId') teamId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.dashboardService.getTopPerformers(
      type,
      year ? +year : undefined,
      quarter,
      month ? +month : undefined,
      brandId,
      teamId,
      from,
      to,
    );
  }

  // ─── GET /dashboard/team-performance ─────────────────────────────────────
  /**
   * Returns per-user target cards for a specific team.
   * Query params:
   *  - teamId   — required
   *  - year     — optional (default: current year)
   *  - quarter  (Q1/Q2/Q3/Q4) — optional; if omitted shows all-time within year
   */
  @Get('team-performance')
  async getTeamPerformance(
    @Query('teamId') teamId: string,
    @Query('year') year?: string,
    @Query('quarter') quarter?: string,
    @Query('month') month?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.dashboardService.getTeamPerformance(
      teamId,
      year ? +year : undefined,
      quarter,
      month ? +month : undefined,
      from,
      to,
    );
  }

  // ─── GET /dashboard/contributor ──────────────────────────────────────────
  /**
   * Returns monthly revenue bar chart + target snapshot for a single agent.
   * Query params:
   *  - userId  — required
   *  - year    — optional (default: current year)
   */
  @Get('contributor')
  async getContributorDeepDive(
    @Query('userId') userId: string,
    @Query('year') year?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.dashboardService.getContributorDeepDive(
      userId,
      year ? +year : undefined,
      undefined,
      undefined,
      from,
      to,
    );
  }
}

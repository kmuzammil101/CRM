import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { DashboardService } from '../services/dashboard.service';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { UserRole } from '../../users/schemas/user.schema';

@Controller('dashboard/billing')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.BILLING)
export class BillingDashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  // ─── GET /dashboard/billing/overview ──────────────────────────────────────
  /**
   * Returns the full Billing Dashboard payload:
   *  - kpis           : totalRevenue, paidInvoicesCount, pendingCount, outstandingBalance
   *  - revenueFlow    : monthly amountPaid array (12 months) for the selected year
   *  - recentTransactions : latest 10 invoices with id, amount, status
   *
   * Query params:
   *  - year    (e.g. 2026)     — defaults to current year
   *  - quarter (Q1/Q2/Q3/Q4)  — optional; narrows KPIs to that quarter
   *  - month   (1–12)          — optional; narrows KPIs to that month
   *  - brandId                 — optional; filters by brand
   *  - fromDate / toDate (YYYY-MM-DD) — optional explicit range on dateOfIssue;
   *                              takes priority over year/quarter/month when set
   */
  @Get('overview')
  async getOverview(
    @Query('year') year?: string,
    @Query('quarter') quarter?: string,
    @Query('month') month?: string,
    @Query('brandId') brandId?: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
  ) {
    return this.dashboardService.getBillingDashboard(
      year ? +year : undefined,
      quarter,
      month ? +month : undefined,
      brandId,
      fromDate,
      toDate,
    );
  }
}

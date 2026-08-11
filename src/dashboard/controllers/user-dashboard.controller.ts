import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { DashboardService } from '../services/dashboard.service';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { UserRole } from '../../users/schemas/user.schema';

@Controller('dashboard/user')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.USER, UserRole.TEAMLEAD, UserRole.ADMIN, UserRole.SUB_ADMIN)
export class UserDashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  @Get('overview')
  async getOverview(
    @Req() req: any,
    @Query('year') year?: string,
    @Query('quarter') quarter?: string,
    @Query('month') month?: string,
  ) {
    const userId = req.user._id.toString();
    return this.dashboardService.getUserDashboardOverview(
      userId,
      year ? +year : undefined,
      quarter,
      month ? +month : undefined,
    );
  }

  @Get('revenue-growth')
  async getRevenueGrowth(
    @Req() req: any,
    @Query('year') year?: string,
    @Query('month') month?: string,
  ) {
    const userId = req.user._id.toString();
    return this.dashboardService.getUserRevenueGrowth(
      userId,
      year ? +year : undefined,
      month ? +month : undefined,
    );
  }

  @Get('leaders')
  async getLeaders(@Req() req: any) {
    // Show top performers with the same job role
    return this.dashboardService.getJobRoleLeaders(req.user.job);
  }

  @Get('clients')
  async getMyClients(@Req() req: any) {
    const userId = req.user._id.toString();
    return this.dashboardService.getUserClients(userId);
  }

  @Get('invoices')
  async getMyInvoices(@Req() req: any) {
    const userId = req.user._id.toString();
    return this.dashboardService.getUserInvoices(userId);
  }
}

import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { GetUser } from '../../auth/decorators/get-user.decorator';
import { JobRole, UserRole } from '../../users/schemas/user.schema';
import { PpcDashboardService } from '../services/ppc-dashboard.service';

@Controller('ppc-dashboard')
@UseGuards(JwtAuthGuard, RolesGuard)
export class PpcDashboardController {
  constructor(private readonly ppcDashboardService: PpcDashboardService) {}

  /**
   * PPC Dashboard overview (PPC user — own-scoped weekly trend)
   * ?month=YYYY-MM | ?year=YYYY
   */
  @Get('overview')
  @Roles(UserRole.ADMIN, UserRole.PPC)
  getOverview(
    @GetUser() user: { _id: string; role: UserRole; job?: JobRole },
    @Query('month') month?: string,
    @Query('year') year?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.ppcDashboardService.getOverview(user, month, year, from, to);
  }

  /**
   * Admin — PPC Leads Overview stats
   * (6 KPIs + Leads by Source + Status Breakdown with Overdue + Leads by Brand)
   * ?month=YYYY-MM | ?year=YYYY | ?brandId=MongoId
   */
  @Get('admin-overview')
  @Roles(UserRole.ADMIN)
  getAdminOverview(
    @Query('month') month?: string,
    @Query('year') year?: string,
    @Query('brandId') brandId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.ppcDashboardService.getAdminOverview(month, year, brandId, from, to);
  }

  /**
   * Admin — All PPC Leads (paginated records table)
   * ?month=YYYY-MM | ?year=YYYY | ?brandId | ?source | ?status | ?search | ?page | ?limit
   */
  @Get('admin-records')
  @Roles(UserRole.ADMIN)
  getAdminRecords(
    @Query('month') month?: string,
    @Query('year') year?: string,
    @Query('brandId') brandId?: string,
    @Query('source') source?: string,
    @Query('status') status?: string,
    @Query('search') search?: string,
    @Query('page') page = 1,
    @Query('limit') limit = 20,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.ppcDashboardService.getAdminRecords(
      month, year, brandId, source, status, search, +page, +limit, from, to,
    );
  }
}

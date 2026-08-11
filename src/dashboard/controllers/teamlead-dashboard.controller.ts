import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { DashboardService } from '../services/dashboard.service';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { UserRole } from '../../users/schemas/user.schema';
import { TeamsRepository } from '../../teams/repositories/teams.repository';

@Controller('dashboard/team-lead')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.TEAMLEAD, UserRole.ADMIN, UserRole.SUB_ADMIN)
export class TeamleadDashboardController {
  constructor(
    private readonly dashboardService: DashboardService,
    private readonly teamsRepo: TeamsRepository,
  ) {}

  // ─── GET /dashboard/team-lead/overview ────────────────────────────────────
  @Get('overview')
  async getOverview(
    @Req() req: any,
    @Query('year') year?: string,
    @Query('quarter') quarter?: string,
    @Query('month') month?: string,
  ) {
    const userId = req.user._id.toString();
    return this.dashboardService.getTeamLeadOverview(
      userId,
      year ? +year : undefined,
      quarter,
      month ? +month : undefined,
    );
  }

  // ─── GET /dashboard/team-lead/members-performance ───────────────────────
  @Get('members-performance')
  async getMembersPerformance(
    @Req() req: any,
    @Query('year') year?: string,
    @Query('quarter') quarter?: string,
    @Query('month') month?: string,
  ) {
    const userId = req.user._id.toString();
    const { data: teams } = await this.teamsRepo.findAll(
      { assignTeamLead: userId },
      0,
      1,
    );

    if (!teams.length) {
      return {
        teamId: null,
        teamName: null,
        period: month ? `Month ${month}` : quarter || 'ALL',
        members: [],
      };
    }

    const team = teams[0];
    return this.dashboardService.getTeamPerformance(
      team._id.toString(),
      year ? +year : undefined,
      quarter,
      month ? +month : undefined,
    );
  }

  // ─── GET /dashboard/team-lead/contributor ──────────────────────────────────
  @Get('contributor')
  async getContributorDeepDive(
    @Query('userId') userId: string,
    @Query('year') year?: string,
    @Query('quarter') quarter?: string,
    @Query('month') month?: string,
  ) {
    return this.dashboardService.getContributorDeepDive(
      userId,
      year ? +year : undefined,
      quarter,
      month ? +month : undefined,
    );
  }
}

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { TeamMonthsService } from '../services/team-months.service';
import {
  CloseTeamMonthDto,
  MonthRevenueQueryDto,
  MyMonthInvoicesQueryDto,
  MyMonthQueryDto,
  OpenTeamMonthDto,
  QueryTeamMonthsDto,
  TeamMonthReportQueryDto,
  UserPerformanceQueryDto,
} from '../dto/team-month.dto';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { GetUser } from '../../auth/decorators/get-user.decorator';
import { UserRole } from '../../users/schemas/user.schema';

@Controller('team-months')
@UseGuards(JwtAuthGuard, RolesGuard)
export class TeamMonthsController {
  constructor(private readonly teamMonthsService: TeamMonthsService) {}

  // ─── POST /team-months/:teamId/open ────────────────────────────────────────

  /**
   * Opens the first flexible month for a team.
   * Subsequent months are auto-opened by the close endpoint.
   */
  @Post(':teamId/open')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN)
  @HttpCode(HttpStatus.CREATED)
  openMonth(
    @Param('teamId') teamId: string,
    @Body() dto: OpenTeamMonthDto,
    @GetUser('_id') adminId: string,
  ) {
    return this.teamMonthsService.openMonth(teamId, dto, adminId);
  }

  // ─── POST /team-months/:teamId/close ───────────────────────────────────────

  /**
   * Closes the team's currently open month on the given date (defaults to
   * today — the whole day counts). Snapshots team + per-user results, then
   * auto-opens the next month starting the following day with the targets
   * from the body (or the same targets if none are sent).
   */
  @Post(':teamId/close')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN)
  @HttpCode(HttpStatus.OK)
  closeMonth(
    @Param('teamId') teamId: string,
    @Body() dto: CloseTeamMonthDto,
    @GetUser('_id') adminId: string,
  ) {
    return this.teamMonthsService.closeMonth(teamId, dto, adminId);
  }

  // ─── GET /team-months/my/current ───────────────────────────────────────────
  // ⚠️ MUST be declared BEFORE the ':teamId/...' routes — otherwise 'my' would
  // be matched as a teamId.

  /**
   * "My month" for team members and TeamLeads.
   * - User: own target, live revenue and progress in the team's madeable month.
   * - TeamLead: their team's target, live revenue and per-member breakdown.
   * Pass ?label=2026-05 to view a past (closed) month instead of the open one.
   */
  @Get('my/current')
  @Roles(UserRole.USER, UserRole.TEAMLEAD, UserRole.SUB_ADMIN)
  getMyMonth(
    @GetUser() user: { _id: string; role: UserRole },
    @Query() query: MyMonthQueryDto,
  ) {
    return this.teamMonthsService.getMyMonth(user, query.label);
  }

  // ─── GET /team-months/my/invoices ──────────────────────────────────────────

  /**
   * Live list of invoices that received payments inside the madeable month.
   * - User: only invoices they created.
   * - TeamLead: invoices of all members in the period (plus their own).
   * Each invoice includes paidInMonth + the payment entries inside the period.
   * Pass ?label=2026-05 for a past month; defaults to the open one.
   */
  @Get('my/invoices')
  @Roles(UserRole.USER, UserRole.TEAMLEAD, UserRole.SUB_ADMIN)
  getMyMonthInvoices(
    @GetUser() user: { _id: string; role: UserRole },
    @Query() query: MyMonthInvoicesQueryDto,
  ) {
    return this.teamMonthsService.getMyMonthInvoices(
      user,
      query.label,
      query.page ?? 1,
      query.limit ?? 10,
    );
  }

  // ─── GET /team-months/revenue?month=7&year=2026 ────────────────────────────
  // ⚠️ MUST be declared BEFORE the ':teamId' routes — otherwise 'revenue' would
  // be matched as a teamId.

  /**
   * All-teams revenue total for a month, each team measured over its own
   * flexible window (open period counts from its startDate). Admin + Management.
   */
  @Get('revenue')
  @Roles(UserRole.ADMIN, UserRole.MANAGEMENT)
  getMonthRevenue(@Query() query: MonthRevenueQueryDto) {
    return this.teamMonthsService.getMonthRevenue(query.month, query.year);
  }

  // ─── GET /team-months/:teamId/current ──────────────────────────────────────

  /** The team's open month with live revenue progress. */
  @Get(':teamId/current')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.TEAMLEAD)
  getCurrent(
    @Param('teamId') teamId: string,
    @GetUser() user: { _id: string; role: UserRole },
  ) {
    return this.teamMonthsService.getCurrentMonth(teamId, user);
  }

  // ─── GET /team-months/:teamId/report?label=2026-05 ─────────────────────────

  /**
   * Side-by-side report for one month label:
   *  - actual: plain calendar month (1st → last day)
   *  - custom: the flexible month (start → admin's close date, live if open)
   */
  @Get(':teamId/report')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.TEAMLEAD)
  getReport(
    @Param('teamId') teamId: string,
    @Query() query: TeamMonthReportQueryDto,
    @GetUser() user: { _id: string; role: UserRole },
  ) {
    return this.teamMonthsService.getReport(teamId, query.label, user);
  }

  // ─── GET /team-months/:teamId ──────────────────────────────────────────────

  /** Yearly target performance for one selected user in a team. */
  @Get(':teamId/user/:userId/performance')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.TEAMLEAD)
  getUserPerformance(
    @Param('teamId') teamId: string,
    @Param('userId') userId: string,
    @Query() query: UserPerformanceQueryDto,
    @GetUser() user: { _id: string; role: UserRole },
  ) {
    return this.teamMonthsService.getUserPerformance(
      teamId,
      userId,
      user,
      query.year,
    );
  }

  /** Paginated history of the team's months (open one includes live progress). */
  @Get(':teamId')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.TEAMLEAD)
  getTeamMonths(
    @Param('teamId') teamId: string,
    @Query() query: QueryTeamMonthsDto,
    @GetUser() user: { _id: string; role: UserRole },
  ) {
    return this.teamMonthsService.getTeamMonths(
      teamId,
      user,
      query.page ?? 1,
      query.limit ?? 12,
    );
  }
}

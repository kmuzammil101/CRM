import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { GetUser } from '../../auth/decorators/get-user.decorator';
import { JobRole, UserRole } from '../../users/schemas/user.schema';
import { LeadsService } from '../services/leads.service';
import {
  AssignLeadDto,
  BulkAssignDto,
  BulkCreateLeadsDto,
  CreateLeadDto,
  QueryLeadsDto,
  UpdateLeadDto,
  UpdateLeadStatusDto,
} from '../dto/lead.dto';

@Controller('leads')
@UseGuards(JwtAuthGuard, RolesGuard)
export class LeadsController {
  constructor(private readonly leadsService: LeadsService) {}

  // ─── Create ───────────────────────────────────────────────────────────────

  @Post()
  @Roles(UserRole.ADMIN, UserRole.PPC)
  create(
    @Body() dto: CreateLeadDto,
    @GetUser() user: { _id: string; role: UserRole; email?: string },
  ) {
    return this.leadsService.create(dto, user);
  }

  // ─── Bulk create (Admin + PPC, incl. seoPpc job) ──────────────────────────
  // Partial success: valid rows insert, invalid rows returned with reasons.

  @Post('bulk')
  @Roles(UserRole.ADMIN, UserRole.PPC)
  bulkCreate(
    @Body() dto: BulkCreateLeadsDto,
    @GetUser() user: { _id: string; role: UserRole; email?: string },
  ) {
    return this.leadsService.bulkCreate(dto, user);
  }

  // ─── TeamLead frontsell dashboard ─────────────────────────────────────────

  @Get('teamlead/dashboard')
  @Roles(UserRole.TEAMLEAD, UserRole.ADMIN)
  getTeamLeadDashboard(@GetUser('_id') userId: string) {
    return this.leadsService.getTeamLeadDashboard(userId);
  }

  // ─── Today stats (sidebar panel) ─────────────────────────────────────────

  @Get('stats/today')
  @Roles(UserRole.ADMIN, UserRole.PPC)
  getTodayStats(@GetUser() user: { _id: string; role: UserRole }) {
    return this.leadsService.getTodayStats(user);
  }

  // ─── Distinct countries, states, cities from leads ───────────────────────

  @Get('locations')
  @Roles(UserRole.ADMIN, UserRole.PPC, UserRole.TEAMLEAD)
  getDistinctLocations() {
    return this.leadsService.getDistinctLocations();
  }

  // ─── Frontsell users for the assign dropdown ──────────────────────────────

  @Get('assignable-users')
  @Roles(UserRole.ADMIN, UserRole.PPC, UserRole.TEAMLEAD)
  getAssignableUsers(@GetUser() user: { _id: string; role: UserRole }) {
    return this.leadsService.getAssignableUsers(user);
  }

  // ─── Bulk assign (Admin + TeamLead) ──────────────────────────────────────

  @Post('bulk-assign')
  @Roles(UserRole.ADMIN, UserRole.TEAMLEAD, UserRole.PPC)
  bulkAssign(
    @Body() dto: BulkAssignDto,
    @GetUser() user: { _id: string; role: UserRole },
  ) {
    return this.leadsService.bulkAssign(dto, user);
  }

  // ─── List (Admin + TeamLead see all; PPC sees own; Frontsell sees assigned)

  @Get()
  @Roles(UserRole.ADMIN, UserRole.PPC, UserRole.USER, UserRole.TEAMLEAD)
  findAll(
    @Query() query: QueryLeadsDto,
    @GetUser() user: { _id: string; role: UserRole; job?: JobRole },
  ) {
    return this.leadsService.findAll(query, user);
  }

  // ─── Get single ───────────────────────────────────────────────────────────

  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.PPC, UserRole.USER, UserRole.TEAMLEAD)
  findOne(
    @Param('id') id: string,
    @GetUser() user: { _id: string; role: UserRole; job?: JobRole },
  ) {
    return this.leadsService.findOne(id, user);
  }

  // ─── Update lead details ──────────────────────────────────────────────────

  @Patch(':id')
  @Roles(UserRole.ADMIN, UserRole.PPC)
  update(
    @Param('id') id: string,
    @Body() dto: UpdateLeadDto,
    @GetUser() user: { _id: string; role: UserRole },
  ) {
    return this.leadsService.update(id, dto, user);
  }

  // ─── Update status ────────────────────────────────────────────────────────

  @Patch(':id/status')
  @Roles(UserRole.ADMIN, UserRole.PPC, UserRole.USER, UserRole.TEAMLEAD)
  updateStatus(
    @Param('id') id: string,
    @Body() dto: UpdateLeadStatusDto,
    @GetUser() user: { _id: string; role: UserRole; job?: JobRole },
  ) {
    return this.leadsService.updateStatus(id, dto, user);
  }

  // ─── Assign single lead (Admin + TeamLead) ────────────────────────────────

  @Patch(':id/assign')
  @Roles(UserRole.ADMIN, UserRole.TEAMLEAD, UserRole.PPC)
  assign(
    @Param('id') id: string,
    @Body() dto: AssignLeadDto,
    @GetUser() user: { _id: string; role: UserRole },
  ) {
    return this.leadsService.assign(id, dto, user);
  }

  // ─── Soft delete (Admin only) ─────────────────────────────────────────────

  @Delete(':id')
  @Roles(UserRole.ADMIN, UserRole.PPC)
  remove(
    @Param('id') id: string,
    @GetUser() user: { _id: string; role: UserRole; job?: JobRole },
  ) {
    return this.leadsService.remove(id, user);
  }
}

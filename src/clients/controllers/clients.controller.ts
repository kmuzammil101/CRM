import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Delete,
  UseGuards,
  Query,
  Patch,
} from '@nestjs/common';
import { ClientsService } from '../services/clients.service';
import {
  AccountStatsQueryDto,
  AssignClientDto,
  CreateClientDto,
  UpdateClientDto,
} from '../dto/client.dto';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { UserRole } from '../../users/schemas/user.schema';

import { GetUser } from '../../auth/decorators/get-user.decorator';

@Controller('clients')
export class ClientsController {
  constructor(private readonly clientsService: ClientsService) { }

  @Post()
  @UseGuards(JwtAuthGuard)
  async create(
    @Body() createClientDto: CreateClientDto,
    @GetUser('_id') userId: string,
  ) {
    return this.clientsService.create(createClientDto, userId);
  }

  @Get()
  @UseGuards(JwtAuthGuard, RolesGuard)
  async findAll(
    @Query('firstName') firstName?: string,
    @Query('lastName') lastName?: string,
    @Query('email') email?: string,
    @Query('brandId') brandId?: string,
    @Query('page') page = 1,
    @Query('limit') limit = 10,
    @Query('search') search?: string,
  ) {
    return this.clientsService.findAll(
      firstName,
      lastName,
      email,
      brandId,
      +page,
      +limit,
      search,
    );
  }

  @Get('brand/:brandId')
  @UseGuards(JwtAuthGuard, RolesGuard)
  async getByBrandId(
    @Param('brandId') brandId: string,
    @Query('firstName') firstName?: string,
    @Query('lastName') lastName?: string,
    @Query('email') email?: string,
    @Query('page') page = 1,
    @Query('limit') limit = 10,
    @Query('search') search?: string,
  ) {
    return this.clientsService.findAll(
      firstName,
      lastName,
      email,
      brandId,
      +page,
      +limit,
      search,
    );
  }

  @Get('my-clients')
  @UseGuards(JwtAuthGuard)
  async getMyClients(
    @GetUser('_id') userId: string,
    @Query('page') page = 1,
    @Query('limit') limit = 10,
    @Query('search') search?: string,
  ) {
    return this.clientsService.findMyClients(userId, +page, +limit, search);
  }

  // ─── GET /clients/my-team ─────────────────────────────────────────────────

  @Get('my-team')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.TEAMLEAD, UserRole.ADMIN, UserRole.SUB_ADMIN)
  async getTeamClients(
    @GetUser('_id') userId: any,
    @Query('page') page = 1,
    @Query('limit') limit = 10,
    @Query('search') search?: string,
  ) {
    return this.clientsService.getTeamClients(
      userId.toString(),
      +page,
      +limit,
      search,
    );
  }

  // ─── Account stat cards (Admin/SubAdmin) ──────────────────────────────────
  // New Accounts / Accounts Value / Remaining Payments. teamId omitted = All
  // Teams; month/year omitted = current month.

  @Get('account-stats')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN)
  async getAccountStats(@Query() query: AccountStatsQueryDto) {
    return this.clientsService.getAccountStats(query);
  }

  // ─── Unassigned tab (Admin/SubAdmin) — paid clients with no assignee ──────

  @Get('unassigned')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN)
  async getUnassigned(
    @Query('page') page = 1,
    @Query('limit') limit = 10,
    @Query('search') search?: string,
  ) {
    return this.clientsService.findUnassigned(+page, +limit, search);
  }

  // ─── Assignment-scoped list (TeamLead sees own+team; User sees own) ───────

  @Get('assigned')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.TEAMLEAD, UserRole.USER)
  async getAssigned(
    @GetUser() user: { _id: string; role: UserRole },
    @Query('page') page = 1,
    @Query('limit') limit = 10,
    @Query('search') search?: string,
  ) {
    return this.clientsService.getAssignedClients(user, +page, +limit, search);
  }

  // ─── Eligible assignees for the dropdown ──────────────────────────────────

  @Get('assignable-users')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.TEAMLEAD)
  async getAssignableUsers(
    @GetUser() user: { _id: string; role: UserRole },
  ) {
    return this.clientsService.getAssignableUsers(user);
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  async findOne(@Param('id') id: string) {
    return this.clientsService.findOne(id);
  }

  // ─── Assign / reassign a client (Admin/SubAdmin, TeamLead) ────────────────

  @Patch(':id/assign')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.TEAMLEAD)
  async assign(
    @Param('id') id: string,
    @Body() dto: AssignClientDto,
    @GetUser() user: { _id: string; role: UserRole },
  ) {
    return this.clientsService.assign(id, dto, user);
  }




  @Delete(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN)
  async remove(@Param('id') id: string) {
    return this.clientsService.remove(id);
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  async update(
    @Param('id') id: string,
    @Body() updateClientDto: UpdateClientDto,
  ) {
    return this.clientsService.update(id, updateClientDto);
  }
}

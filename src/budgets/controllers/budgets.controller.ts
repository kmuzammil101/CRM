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
import { UserRole } from '../../users/schemas/user.schema';
import { BudgetsService } from '../services/budgets.service';
import {
  CreateBudgetDto,
  QueryBudgetsDto,
  UpdateBudgetDto,
  UpdateUsageDto,
} from '../dto/budget.dto';

@Controller('budgets')
@UseGuards(JwtAuthGuard, RolesGuard)
export class BudgetsController {
  constructor(private readonly budgetsService: BudgetsService) {}

  // ─── Admin: create budget allocation ─────────────────────────────────────

  @Post()
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.PPC)
  create(@Body() dto: CreateBudgetDto, @GetUser('_id') adminId: string) {
    return this.budgetsService.create(dto, adminId);
  }

  // ─── Overview — KPI totals + chart data ──────────────────────────────────

  @Get('overview')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.PPC)
  getOverview(
    @Query('brandId') brandId?: string,
    @Query('year') year?: string,
  ) {
    return this.budgetsService.getOverview(brandId, year);
  }

  // ─── List allocations (paginated brand cards) ─────────────────────────────

  @Get()
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.PPC)
  findAll(@Query() query: QueryBudgetsDto) {
    return this.budgetsService.findAll(query);
  }

  // ─── Single allocation ────────────────────────────────────────────────────

  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.PPC)
  findOne(@Param('id') id: string) {
    return this.budgetsService.findOne(id);
  }

  // ─── Admin: update assigned amount / notes ────────────────────────────────

  @Patch(':id')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.PPC)
  update(@Param('id') id: string, @Body() dto: UpdateBudgetDto) {
    return this.budgetsService.update(id, dto);
  }

  // ─── PPC: update used amount ──────────────────────────────────────────────

  @Patch(':id/usage')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.PPC)
  updateUsage(
    @Param('id') id: string,
    @Body() dto: UpdateUsageDto,
    @GetUser() user: { _id: string; role: UserRole },
  ) {
    return this.budgetsService.updateUsage(id, dto, user);
  }

  // ─── Admin: soft delete ───────────────────────────────────────────────────

  @Delete(':id')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN)
  remove(@Param('id') id: string) {
    return this.budgetsService.remove(id);
  }
}

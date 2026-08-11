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
import {
  CommissionSplitsService,
  RequestUser,
} from '../services/commission-splits.service';
import {
  CreateCommissionSplitDto,
  EligibleInvoicesQueryDto,
  QueryCommissionSplitsDto,
  UpdateCommissionSplitDto,
} from '../dto/commission-split.dto';

@Controller('commission-splits')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.TEAMLEAD)
export class CommissionSplitsController {
  constructor(private readonly service: CommissionSplitsService) {}

  // ─── GET /commission-splits/eligible-invoices ─────────────────────────────
  @Get('eligible-invoices')
  getEligibleInvoices(
    @GetUser() user: RequestUser,
    @Query() query: EligibleInvoicesQueryDto,
  ) {
    return this.service.getEligibleInvoices(user, query);
  }

  // ─── GET /commission-splits/invoice/:invoiceId/reps ───────────────────────
  @Get('invoice/:invoiceId/reps')
  getInvoiceReps(
    @GetUser() user: RequestUser,
    @Param('invoiceId') invoiceId: string,
  ) {
    return this.service.getInvoiceReps(user, invoiceId);
  }

  // ─── POST /commission-splits ──────────────────────────────────────────────
  @Post()
  create(
    @GetUser() user: RequestUser,
    @Body() dto: CreateCommissionSplitDto,
  ) {
    return this.service.create(user, dto);
  }

  // ─── GET /commission-splits ───────────────────────────────────────────────
  @Get()
  findAll(
    @GetUser() user: RequestUser,
    @Query() query: QueryCommissionSplitsDto,
  ) {
    return this.service.findAll(user, query);
  }

  // ─── GET /commission-splits/:id ───────────────────────────────────────────
  @Get(':id')
  findOne(@GetUser() user: RequestUser, @Param('id') id: string) {
    return this.service.findOne(user, id);
  }

  // ─── PATCH /commission-splits/:id ─────────────────────────────────────────
  @Patch(':id')
  update(
    @GetUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: UpdateCommissionSplitDto,
  ) {
    return this.service.update(user, id, dto);
  }

  // ─── DELETE /commission-splits/:id ────────────────────────────────────────
  @Delete(':id')
  remove(@GetUser() user: RequestUser, @Param('id') id: string) {
    return this.service.remove(user, id);
  }
}

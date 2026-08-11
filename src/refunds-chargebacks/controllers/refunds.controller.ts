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
import { RefundsService, RequestUser } from '../services/refunds.service';
import { CreateRefundDto, UpdateRefundStatusDto } from '../dto/refund.dto';
import { ApplyDeductionDto, QueryDisputesDto } from '../dto/deduction.dto';

@Controller('refunds')
@UseGuards(JwtAuthGuard, RolesGuard)
export class RefundsController {
  constructor(private readonly refundsService: RefundsService) {}

  // Admin/SubAdmin initiate a refund
  @Post()
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN)
  create(@GetUser() user: RequestUser, @Body() dto: CreateRefundDto) {
    return this.refundsService.create(user, dto);
  }

  // Admin/SubAdmin/Billing/Management see all; TeamLead sees their team; User sees own.
  @Get()
  @Roles(
    UserRole.ADMIN,
    UserRole.SUB_ADMIN,
    UserRole.BILLING,
    UserRole.MANAGEMENT,
    UserRole.TEAMLEAD,
    UserRole.USER,
  )
  findAll(@GetUser() user: RequestUser, @Query() query: QueryDisputesDto) {
    return this.refundsService.findAll(query, user);
  }

  @Get(':id')
  @Roles(
    UserRole.ADMIN,
    UserRole.SUB_ADMIN,
    UserRole.BILLING,
    UserRole.MANAGEMENT,
    UserRole.TEAMLEAD,
    UserRole.USER,
  )
  findOne(@GetUser() user: RequestUser, @Param('id') id: string) {
    return this.refundsService.findOne(id, user);
  }

  // Billing sets refunded / rejected
  @Patch(':id/status')
  @Roles(UserRole.BILLING)
  updateStatus(
    @GetUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: UpdateRefundStatusDto,
  ) {
    return this.refundsService.updateStatus(user, id, dto);
  }

  // Admin/SubAdmin apply the money deduction (only when REFUNDED)
  @Post(':id/deduct')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN)
  deduct(
    @GetUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: ApplyDeductionDto,
  ) {
    return this.refundsService.deduct(user, id, dto);
  }

  @Delete(':id')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN)
  remove(@Param('id') id: string) {
    return this.refundsService.remove(id);
  }
}

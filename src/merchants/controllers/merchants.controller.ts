import {
  Controller,
  Post,
  Body,
  UseGuards,
  Get,
  Patch,
  Param,
} from '@nestjs/common';
import { MerchantsService } from '../services/merchants.service';
import { CreateMerchantDto } from '../dto/create-merchant.dto';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { GetUser } from '../../auth/decorators/get-user.decorator';
import { UserRole } from '../../users/schemas/user.schema';

@Controller('merchants')
@UseGuards(JwtAuthGuard, RolesGuard)
export class MerchantsController {
  constructor(private readonly merchantsService: MerchantsService) {}

  @Post()
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.BILLING)
  async createMerchant(@Body() createMerchantDto: CreateMerchantDto) {
    return this.merchantsService.create(createMerchantDto);
  }

  @Get()
  async getAllMerchants(@GetUser() user: any) {
    const isAdminOrBilling =
      user.role === UserRole.ADMIN || user.role === UserRole.BILLING;
    return this.merchantsService.findAll(!isAdminOrBilling);
  }

  @Patch(':id/toggle')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.BILLING)
  async toggleMerchant(@Param('id') id: string) {
    return this.merchantsService.toggleEnable(id);
  }
}

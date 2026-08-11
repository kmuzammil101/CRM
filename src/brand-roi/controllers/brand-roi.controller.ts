import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { UserRole } from '../../users/schemas/user.schema';
import { BrandRoiService } from '../services/brand-roi.service';

@Controller('brand-roi')
@UseGuards(JwtAuthGuard, RolesGuard)
export class BrandRoiController {
  constructor(private readonly brandRoiService: BrandRoiService) {}

  /**
   * Overview: KPI totals + per-brand breakdown + chart data
   * Filters: brandId, month (YYYY-MM), year (YYYY)
   * month and year are mutually exclusive; month takes precedence
   */
  @Get('overview')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.PPC)
  getOverview(
    @Query('brandId') brandId?: string,
    @Query('month') month?: string,
    @Query('year') year?: string,
  ) {
    return this.brandRoiService.getOverview(brandId, month, year);
  }
}

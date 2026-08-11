import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import { PackagesService } from '../services/packages.service';
import {
  CreatePackageDto,
  QueryPackagesDto,
  UpdatePackageDto,
} from '../dto/package.dto';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { UserRole } from '../../users/schemas/user.schema';

@Controller('packages')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.TEAMLEAD)
export class PackagesController {
  constructor(private readonly packagesService: PackagesService) {}

  // ─── POST /packages ───────────────────────────────────────────────────────
  @Post()
  async create(@Body() dto: CreatePackageDto) {
    return this.packagesService.create(dto);
  }

  // ─── GET /packages ────────────────────────────────────────────────────────
  @Get()
  async findAll(@Query() query: QueryPackagesDto) {
    return this.packagesService.findAll(query);
  }

  // ─── GET /packages/:id ────────────────────────────────────────────────────
  @Get(':id')
  async findOne(@Param('id') id: string) {
    return this.packagesService.findOne(id);
  }

  // ─── PATCH /packages/:id ──────────────────────────────────────────────────
  @Patch(':id')
  async update(@Param('id') id: string, @Body() dto: UpdatePackageDto) {
    return this.packagesService.update(id, dto);
  }

  // ─── DELETE /packages/:id ─────────────────────────────────────────────────
  @Delete(':id')
  async remove(@Param('id') id: string) {
    return this.packagesService.remove(id);
  }
}

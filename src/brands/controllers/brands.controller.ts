import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  Query,
  BadRequestException,
  Req,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { BrandsService } from '../services/brands.service';
import { CreateBrandDto, UpdateBrandDto } from '../dto/brand.dto';
import { SetBrandMerchantsDto } from '../dto/brand-merchants.dto';
import { PaymentProvider } from '../../common/enums/payment-provider.enum';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { UserRole } from '../../users/schemas/user.schema';
import { diskStorage } from 'multer';
import { extname } from 'path';
import * as crypto from 'crypto';

import { ClientsService } from '../../clients/services/clients.service';

@Controller('brands')
@UseGuards(JwtAuthGuard, RolesGuard)
export class BrandsController {
  constructor(
    private readonly brandsService: BrandsService,
    private readonly clientsService: ClientsService,
  ) {}

  @Post()
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN)
  @UseInterceptors(
    FileInterceptor('brandLogo', {
      storage: diskStorage({
        destination: './uploads',
        filename: (req, file, cb) => {
          const randomName = crypto.randomBytes(16).toString('hex');
          cb(null, `${randomName}${extname(file.originalname)}`);
        },
      }),
      fileFilter: (req, file, cb) => {
        if (!file.mimetype.match(/\/(jpg|jpeg|png|gif|webp)$/)) {
          return cb(new BadRequestException('Only image files are allowed!'), false);
        }
        cb(null, true);
      },
    }),
  )
  async create(
    @Body() createBrandDto: CreateBrandDto,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) throw new BadRequestException('Logo is required');
    return this.brandsService.create(createBrandDto, file.path);
  }

  @Get()
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.TEAMLEAD, UserRole.USER, UserRole.BILLING, UserRole.PPC)
  async findAll(
    @Req() req: any,
    @Query('brandName') brandName?: string,
    @Query('contactEmail') contactEmail?: string,
    @Query('country') country?: string,
    @Query('page') page = 1,
    @Query('limit') limit = 10,
  ) {
    return this.brandsService.findAll(
      brandName,
      contactEmail,
      country,
      +page,
      +limit,
      req.user,
    );
  }

  // ─── GET /brands/merchants-overview ───────────────────────────────────────
  // ⚠️ MUST be declared BEFORE @Get(':id') — otherwise 'merchants-overview' is
  // read as a brand id.

  /**
   * Paginated, searchable overview of every brand and the merchants active on
   * it. Billing/Admin management screen.
   *  - search: partial, case-insensitive brand-name match
   *  - provider: optional — only brands where that merchant is active
   *  - page / limit: pagination (default 1 / 10)
   */
  @Get('merchants-overview')
  @Roles(
    UserRole.ADMIN,
    UserRole.SUB_ADMIN,
    UserRole.BILLING,
    UserRole.MANAGEMENT,
  )
  async getBrandsWithMerchants(
    @Query('search') search?: string,
    @Query('provider') provider?: string,
    @Query('page') page = 1,
    @Query('limit') limit = 10,
  ) {
    let providerFilter: PaymentProvider | undefined;
    if (provider) {
      if (!Object.values(PaymentProvider).includes(provider as PaymentProvider)) {
        throw new BadRequestException(
          `provider must be one of: ${Object.values(PaymentProvider).join(', ')}`,
        );
      }
      providerFilter = provider as PaymentProvider;
    }
    return this.brandsService.getBrandsWithMerchants(
      search,
      providerFilter,
      +page,
      +limit,
    );
  }

  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.TEAMLEAD, UserRole.USER, UserRole.BILLING, UserRole.PPC)
  async findOne(@Req() req: any, @Param('id') id: string) {
    return this.brandsService.findOne(id, req.user);
  }

  @Patch(':id')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.TEAMLEAD, UserRole.USER)
  @UseInterceptors(
    FileInterceptor('brandLogo', {
      storage: diskStorage({
        destination: './uploads',
        filename: (req, file, cb) => {
          const randomName = crypto.randomBytes(16).toString('hex');
          cb(null, `${randomName}${extname(file.originalname)}`);
        },
      }),
      fileFilter: (req, file, cb) => {
        if (!file.mimetype.match(/\/(jpg|jpeg|png|gif|webp)$/)) {
          return cb(new BadRequestException('Only image files are allowed!'), false);
        }
        cb(null, true);
      },
    }),
  )
  async update(
    @Param('id') id: string,
    @Body() updateBrandDto: UpdateBrandDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (file) {
      updateBrandDto.brandLogo = file.path;
    }
    return this.brandsService.update(id, updateBrandDto);
  }

  // ─── Per-brand merchant enablement ────────────────────────────────────────

  /** Merchants available for this brand (drives the create-invoice dropdown). */
  @Get(':brandId/merchants')
  @Roles(
    UserRole.ADMIN,
    UserRole.SUB_ADMIN,
    UserRole.BILLING,
    UserRole.TEAMLEAD,
    UserRole.USER,
    UserRole.MANAGEMENT,
  )
  async getBrandMerchants(@Param('brandId') brandId: string) {
    return this.brandsService.getBrandMerchants(brandId);
  }

  /** Billing/Admin set which merchants a brand may use. */
  @Patch(':brandId/merchants')
  @Roles(UserRole.ADMIN, UserRole.BILLING)
  async setBrandMerchants(
    @Param('brandId') brandId: string,
    @Body() dto: SetBrandMerchantsDto,
  ) {
    return this.brandsService.setBrandMerchants(brandId, dto);
  }

  @Get(':brandId/clients')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.TEAMLEAD, UserRole.USER)
  async getClients(
    @Param('brandId') brandId: string,
    @Query('firstName') firstName?: string,
    @Query('lastName') lastName?: string,
    @Query('email') email?: string,
    @Query('page') page = 1,
    @Query('limit') limit = 10,
  ) {
    return this.clientsService.findAll(
      firstName,
      lastName,
      email,
      brandId,
      +page,
      +limit,
    );
  }

  @Delete(':id')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN)
  async remove(@Param('id') id: string) {
    return this.brandsService.remove(id);
  }
}

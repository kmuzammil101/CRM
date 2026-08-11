import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { extname } from 'path';
import * as crypto from 'crypto';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { GetUser } from '../../auth/decorators/get-user.decorator';
import { UserRole } from '../../users/schemas/user.schema';
import { ChargebacksService } from '../services/chargebacks.service';
import { RequestUser } from '../services/refunds.service';
import { CreateChargebackDto, UpdateChargebackStatusDto } from '../dto/chargeback.dto';
import { ApplyDeductionDto, QueryDisputesDto } from '../dto/deduction.dto';

@Controller('chargebacks')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ChargebacksController {
  constructor(private readonly chargebacksService: ChargebacksService) {}

  // Billing initiates
  @Post()
  @Roles(UserRole.BILLING,UserRole.SUB_ADMIN)
  create(@GetUser() user: RequestUser, @Body() dto: CreateChargebackDto) {
    return this.chargebacksService.create(user, dto);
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
    return this.chargebacksService.findAll(query, user);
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
    return this.chargebacksService.findOne(id, user);
  }

  // Admin/SubAdmin upload documents (1+ files: pdf/jpg/png/doc/docx/txt)
  @Post(':id/documents')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN)
  @UseInterceptors(
    FilesInterceptor('files', 10, {
      storage: diskStorage({
        destination: './uploads',
        filename: (_req, file, cb) => {
          const name = crypto.randomBytes(16).toString('hex');
          cb(null, `${name}${extname(file.originalname)}`);
        },
      }),
      fileFilter: (_req, file, cb) => {
        // Match on the file extension — the reliable signal, since browsers
        // send inconsistent MIME types for Word/TXT (e.g. application/octet-stream).
        const allowed = /\.(pdf|jpe?g|png|docx?|txt)$/i;
        if (!allowed.test(file.originalname)) {
          return cb(
            new BadRequestException(
              'Only PDF, Word (.doc/.docx), TXT, JPG, and PNG files are allowed',
            ),
            false,
          );
        }
        cb(null, true);
      },
      limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB each
    }),
  )
  addDocuments(
    @GetUser() user: RequestUser,
    @Param('id') id: string,
    @UploadedFiles() files: Express.Multer.File[],
  ) {
    return this.chargebacksService.addDocuments(user, id, files);
  }

  // Admin/SubAdmin submit (needs ≥1 doc)
  @Post(':id/submit')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN)
  submit(@GetUser() user: RequestUser, @Param('id') id: string) {
    return this.chargebacksService.submit(user, id);
  }

  // Billing resolves won / lost
  @Patch(':id/status')
  @Roles(UserRole.BILLING)
  updateStatus(
    @GetUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: UpdateChargebackStatusDto,
  ) {
    return this.chargebacksService.updateStatus(user, id, dto);
  }

  // Admin/SubAdmin deduct (only if LOST)
  @Post(':id/deduct')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN)
  deduct(
    @GetUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: ApplyDeductionDto,
  ) {
    return this.chargebacksService.deduct(user, id, dto);
  }

  @Delete(':id')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN)
  remove(@Param('id') id: string) {
    return this.chargebacksService.remove(id);
  }
}

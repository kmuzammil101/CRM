import {
  Body,
  Controller,
  Get,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { GetUser } from '../../auth/decorators/get-user.decorator';
import { UserRole } from '../../users/schemas/user.schema';
import { AnnouncementsService } from '../announcements.service';
import {
  CreateAnnouncementDto,
  QueryAnnouncementsDto,
} from '../dto/announcement.dto';

@Controller('leaderboard/announcements')
@UseGuards(JwtAuthGuard, RolesGuard)
export class AnnouncementsController {
  constructor(private readonly announcementsService: AnnouncementsService) {}

  // ─── POST /leaderboard/announcements — Admin fires a live announcement ─────
  @Post()
  @Roles(UserRole.ADMIN)
  create(
    @Body() dto: CreateAnnouncementDto,
    @GetUser('_id') adminId: string,
  ) {
    return this.announcementsService.create(dto, adminId);
  }

  // ─── GET /leaderboard/announcements — history (any authenticated user) ────
  @Get()
  list(@Query() query: QueryAnnouncementsDto) {
    return this.announcementsService.list(
      Number(query.page) || 1,
      Number(query.limit) || 20,
      query.board,
    );
  }
}

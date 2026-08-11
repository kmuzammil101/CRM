import {
  Body,
  Controller,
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
import { NotificationsService } from '../notifications.service';
import {
  BroadcastNotificationDto,
  QueryNotificationsDto,
  SendTeamNotificationDto,
} from '../dto/notification.dto';

@Controller('notifications')
@UseGuards(JwtAuthGuard, RolesGuard)
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  // ─── GET /notifications — current user's feed (any role) ──────────────────
  @Get()
  getMyNotifications(
    @GetUser('_id') userId: string,
    @Query() query: QueryNotificationsDto,
  ) {
    return this.notificationsService.getMyNotifications(
      userId,
      Number(query.page) || 1,
      Number(query.limit) || 20,
      query.unread === 'true',
    );
  }

  // ─── GET /notifications/unread-count — badge count ────────────────────────
  @Get('unread-count')
  getUnreadCount(@GetUser('_id') userId: string) {
    return this.notificationsService.getUnreadCount(userId);
  }

  // ─── PATCH /notifications/read-all — mark all read (any role) ─────────────
  @Patch('read-all')
  markAllRead(@GetUser('_id') userId: string) {
    return this.notificationsService.markAllRead(userId);
  }

  // ─── PATCH /notifications/:id/read — mark one read (any role) ─────────────
  @Patch(':id/read')
  markRead(@Param('id') id: string, @GetUser('_id') userId: string) {
    return this.notificationsService.markRead(id, userId);
  }

  // ─── POST /notifications/broadcast — Admin fires to all / selected teams ──
  @Post('broadcast')
  @Roles(UserRole.ADMIN)
  broadcast(
    @Body() dto: BroadcastNotificationDto,
    @GetUser('_id') adminId: string,
  ) {
    return this.notificationsService.broadcast(dto, adminId);
  }

  // ─── POST /notifications/team/:teamId — Admin fires to one team ────────────
  @Post('team/:teamId')
  @Roles(UserRole.ADMIN)
  notifyTeam(
    @Param('teamId') teamId: string,
    @Body() dto: SendTeamNotificationDto,
    @GetUser('_id') adminId: string,
  ) {
    return this.notificationsService.notifyTeam(
      teamId,
      dto.title,
      dto.body,
      adminId,
      dto.data,
    );
  }
}

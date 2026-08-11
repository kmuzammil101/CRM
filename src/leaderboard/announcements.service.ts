import { Injectable } from '@nestjs/common';
import { AnnouncementRepository } from './repositories/announcement.repository';
import { AnnouncementBoard } from './schemas/announcement.schema';
import { CreateAnnouncementDto } from './dto/announcement.dto';
import { LeaderboardGateway } from './leaderboard.gateway';
import { UpsellLeaderboardGateway } from './upsell-leaderboard.gateway';

@Injectable()
export class AnnouncementsService {
  constructor(
    private readonly announcementRepository: AnnouncementRepository,
    private readonly leaderboardGateway: LeaderboardGateway,
    private readonly upsellLeaderboardGateway: UpsellLeaderboardGateway,
  ) {}

  /** Persists the announcement, then emits it live to the targeted board(s). */
  async create(dto: CreateAnnouncementDto, adminId: string) {
    const announcement = await this.announcementRepository.create({
      title: dto.title,
      message: dto.message,
      board: dto.target,
      sentBy: adminId,
    });

    const payload = {
      id: announcement._id.toString(),
      title: announcement.title,
      message: announcement.message,
      board: announcement.board,
      createdAt: (announcement as any).createdAt,
    };

    if (dto.target !== AnnouncementBoard.UPSELL) {
      this.leaderboardGateway.emitAnnouncement(payload);
    }
    if (dto.target !== AnnouncementBoard.FRONTSELL) {
      this.upsellLeaderboardGateway.emitAnnouncement(payload);
    }

    return announcement;
  }

  /** Paginated announcement history (newest first). */
  async list(page = 1, limit = 20, board?: AnnouncementBoard) {
    const skip = (page - 1) * limit;
    const { data, total } = await this.announcementRepository.findAll(
      skip,
      limit,
      board,
    );
    const totalPages = Math.ceil(total / limit);
    return {
      data,
      totalDocuments: total,
      totalPages,
      previousPage: page > 1 ? page - 1 : null,
      nextPage: page < totalPages ? page + 1 : null,
    };
  }
}

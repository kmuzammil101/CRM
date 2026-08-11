import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  Announcement,
  AnnouncementBoard,
  AnnouncementDocument,
} from '../schemas/announcement.schema';

export interface CreateAnnouncementData {
  title: string;
  message: string;
  board: AnnouncementBoard;
  sentBy?: string | null;
}

@Injectable()
export class AnnouncementRepository {
  constructor(
    @InjectModel(Announcement.name)
    private readonly announcementModel: Model<AnnouncementDocument>,
  ) {}

  async create(payload: CreateAnnouncementData): Promise<AnnouncementDocument> {
    return new this.announcementModel({
      title: payload.title,
      message: payload.message,
      board: payload.board,
      sentBy: payload.sentBy ? new Types.ObjectId(payload.sentBy) : null,
    }).save();
  }

  /**
   * Paginated history, newest first. Optionally filter by board — note an
   * announcement sent to BOTH surfaces in both per-board filters.
   */
  async findAll(
    skip: number,
    limit: number,
    board?: AnnouncementBoard,
  ): Promise<{ data: AnnouncementDocument[]; total: number }> {
    const filter: Record<string, any> = { isDeleted: false };
    if (board) {
      filter.board =
        board === AnnouncementBoard.BOTH
          ? AnnouncementBoard.BOTH
          : { $in: [board, AnnouncementBoard.BOTH] };
    }

    const [data, total] = await Promise.all([
      this.announcementModel
        .find(filter)
        .populate('sentBy', 'name email role')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.announcementModel.countDocuments(filter),
    ]);
    return { data, total };
  }
}

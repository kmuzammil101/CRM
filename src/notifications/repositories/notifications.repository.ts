import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  Notification,
  NotificationDocument,
  NotificationType,
} from '../schemas/notification.schema';

export interface CreateNotificationData {
  title: string;
  body: string;
  type: NotificationType;
  data?: Record<string, string> | null;
  sentBy?: string | null;
}

@Injectable()
export class NotificationsRepository {
  constructor(
    @InjectModel(Notification.name)
    private readonly notificationModel: Model<NotificationDocument>,
  ) {}

  /**
   * Persists one notification per recipient (deduplicated). Returns the
   * created documents so callers can push them live over the socket gateway.
   */
  async createForRecipients(
    recipientIds: string[],
    payload: CreateNotificationData,
  ): Promise<NotificationDocument[]> {
    const unique = Array.from(new Set(recipientIds.filter(Boolean)));
    if (!unique.length) return [];

    const docs = unique.map((recipient) => ({
      recipient: new Types.ObjectId(recipient),
      title: payload.title,
      body: payload.body,
      type: payload.type,
      data: payload.data ?? null,
      sentBy: payload.sentBy ? new Types.ObjectId(payload.sentBy) : null,
    }));

    return this.notificationModel.insertMany(docs, {
      ordered: false,
    }) as unknown as Promise<NotificationDocument[]>;
  }

  /** Paginated feed for one user, newest first. */
  async findByRecipient(
    recipientId: string,
    skip: number,
    limit: number,
    unreadOnly = false,
  ): Promise<{ data: NotificationDocument[]; total: number }> {
    const filter: Record<string, any> = {
      recipient: new Types.ObjectId(recipientId),
      isDeleted: false,
    };
    if (unreadOnly) filter.read = false;

    const [data, total] = await Promise.all([
      this.notificationModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.notificationModel.countDocuments(filter),
    ]);
    return { data, total };
  }

  async countUnread(recipientId: string): Promise<number> {
    return this.notificationModel.countDocuments({
      recipient: new Types.ObjectId(recipientId),
      isDeleted: false,
      read: false,
    });
  }

  /** Marks a single notification read — only if it belongs to the user. */
  async markRead(
    id: string,
    recipientId: string,
  ): Promise<NotificationDocument | null> {
    return this.notificationModel
      .findOneAndUpdate(
        {
          _id: id,
          recipient: new Types.ObjectId(recipientId),
          isDeleted: false,
        },
        { read: true, readAt: new Date() },
        { returnDocument: 'after' },
      )
      .exec();
  }

  /** Marks all of a user's unread notifications read. Returns the count. */
  async markAllRead(recipientId: string): Promise<number> {
    const result = await this.notificationModel.updateMany(
      {
        recipient: new Types.ObjectId(recipientId),
        isDeleted: false,
        read: false,
      },
      { read: true, readAt: new Date() },
    );
    return result.modifiedCount;
  }
}

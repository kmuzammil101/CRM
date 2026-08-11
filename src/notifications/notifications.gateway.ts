import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  OnGatewayConnection,
  OnGatewayInit,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { NotificationsRepository } from './repositories/notifications.repository';
import { NotificationDocument } from './schemas/notification.schema';

/** Room name for one user's sockets (all their tabs/devices join it). */
export const userRoom = (userId: string) => `user:${userId}`;

/**
 * Live in-app notifications over Socket.IO (namespace `notifications`).
 *
 * Replaces frontend polling of GET /notifications/unread-count: each client
 * connects once with its JWT (handshake.auth.token), is placed in a per-user
 * room, and from then on the server PUSHES:
 *   - `notification:new`    → a freshly created notification document
 *   - `notification:unread` → `{ unreadCount }` whenever the badge changes
 *     (new notification, mark-read, mark-all-read — so other tabs stay in sync)
 * The current unread count is also emitted immediately on connect, so the
 * badge is correct with zero REST calls.
 *
 * FCM push is unchanged — sockets cover the open app; Firebase covers
 * background/mobile.
 */
@WebSocketGateway({
  namespace: 'notifications',
  cors: {
    origin: [
      process.env.FRONTEND_URL,
      'http://localhost:5173',
      'https://project-link-7leicnesl-saifullah-razzaqs-projects.vercel.app',
      'https://project-link-crm-git-staging-saifullah-razzaqs-projects.vercel.app',
      'https://canvas-leaderboard.vercel.app',
    ].filter(Boolean) as string[],
    credentials: false,
  },
  transports: ['websocket', 'polling'],
})
export class NotificationsGateway implements OnGatewayInit, OnGatewayConnection {
  @WebSocketServer() server: Server;
  private readonly logger = new Logger(NotificationsGateway.name);

  constructor(
    private readonly jwtService: JwtService,
    private readonly notificationsRepository: NotificationsRepository,
  ) {}

  afterInit() {
    this.logger.log('Notifications WebSocket gateway initialized');
  }

  /** Pulls the JWT from handshake.auth.token or the Authorization header. */
  private extractToken(client: Socket): string | null {
    const auth = client.handshake.auth?.token;
    if (typeof auth === 'string' && auth.trim()) {
      return auth.replace(/^Bearer\s+/i, '').trim();
    }
    const header = client.handshake.headers?.authorization;
    if (typeof header === 'string' && header.trim()) {
      return header.replace(/^Bearer\s+/i, '').trim();
    }
    return null;
  }

  /**
   * Authenticates the socket, joins it to its per-user room and emits the
   * current unread count. Unauthenticated sockets are disconnected.
   */
  async handleConnection(client: Socket) {
    try {
      const token = this.extractToken(client);
      if (!token) {
        client.disconnect(true);
        return;
      }
      const payload = this.jwtService.verify(token);
      const userId: string | undefined = payload?.sub;
      if (!userId) {
        client.disconnect(true);
        return;
      }

      client.data.userId = userId;
      await client.join(userRoom(userId));
      this.logger.log(`Socket connected: user=${userId} socket=${client.id}`);

      const unreadCount = await this.notificationsRepository.countUnread(userId);
      client.emit('notification:unread', { unreadCount });
    } catch {
      // Invalid/expired token — refuse the connection quietly.
      client.disconnect(true);
    }
  }

  /** True if the user currently has at least one connected socket. */
  private async isConnected(userId: string): Promise<boolean> {
    try {
      const sockets = await this.server.in(userRoom(userId)).fetchSockets();
      return sockets.length > 0;
    } catch {
      return false;
    }
  }

  /**
   * Pushes freshly persisted notifications to their recipients' rooms along
   * with each recipient's updated unread count. Skips users with no open
   * socket (no wasted count queries for offline users). Best-effort —
   * never throws into the calling workflow.
   */
  async emitCreated(notifications: NotificationDocument[]): Promise<void> {
    try {
      for (const notification of notifications) {
        const userId = notification.recipient?.toString();
        if (!userId || !(await this.isConnected(userId))) continue;

        this.server.to(userRoom(userId)).emit('notification:new', notification);
        const unreadCount = await this.notificationsRepository.countUnread(userId);
        this.server.to(userRoom(userId)).emit('notification:unread', { unreadCount });
      }
    } catch (err: any) {
      this.logger.error('emitCreated failed', err?.message);
    }
  }

  /**
   * Re-emits a user's unread count (after mark-read / mark-all-read) so every
   * open tab/device updates its badge. Best-effort.
   */
  async emitUnreadCount(userId: string): Promise<void> {
    try {
      if (!(await this.isConnected(userId))) return;
      const unreadCount = await this.notificationsRepository.countUnread(userId);
      this.server.to(userRoom(userId)).emit('notification:unread', { unreadCount });
    } catch (err: any) {
      this.logger.error('emitUnreadCount failed', err?.message);
    }
  }
}

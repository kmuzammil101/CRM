import { Logger } from '@nestjs/common';
import {
  OnGatewayConnection,
  OnGatewayInit,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { UpsellLeaderboardService } from './upsell-leaderboard.service';

@WebSocketGateway({
  namespace: 'leaderboard-upsell',
  cors: {
    origin: [
      'http://localhost:5173',
      'https://project-link-7leicnesl-saifullah-razzaqs-projects.vercel.app',
      'https://project-link-crm-git-staging-saifullah-razzaqs-projects.vercel.app',
      'https://canvas-leaderboard.vercel.app',
    ],
    credentials: false,
  },
  transports: ['websocket', 'polling'],
})
export class UpsellLeaderboardGateway implements OnGatewayInit, OnGatewayConnection {
  @WebSocketServer() server: Server;
  private readonly logger = new Logger(UpsellLeaderboardGateway.name);

  constructor(private readonly upsellLeaderboardService: UpsellLeaderboardService) {}

  afterInit() {
    this.logger.log('Upsell Leaderboard WebSocket gateway initialized');
  }

  async handleConnection(client: Socket) {
    try {
      const data = await this.upsellLeaderboardService.compute();
      client.emit('leaderboard:update', data);
    } catch (err) {
      this.logger.error('Failed to emit initial upsell leaderboard to client', err);
    }
  }

  async broadcastUpdate(): Promise<void> {
    try {
      const data = await this.upsellLeaderboardService.compute();
      this.server.emit('leaderboard:update', data);
    } catch (err) {
      this.logger.error('Failed to broadcast upsell leaderboard update', err);
    }
  }

  /** Pushes a live announcement to every connected upsell-board client. */
  emitAnnouncement(payload: Record<string, any>): void {
    try {
      this.server.emit('leaderboard:announcement', payload);
    } catch (err) {
      this.logger.error('Failed to emit upsell leaderboard announcement', err);
    }
  }
}

import { Logger } from '@nestjs/common';
import {
  OnGatewayConnection,
  OnGatewayInit,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { LeaderboardService } from './leaderboard.service';

@WebSocketGateway({
  namespace: 'leaderboard',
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
export class LeaderboardGateway implements OnGatewayInit, OnGatewayConnection {
  @WebSocketServer() server: Server;
  private readonly logger = new Logger(LeaderboardGateway.name);

  constructor(private readonly leaderboardService: LeaderboardService) {}

  afterInit() {
    this.logger.log('Leaderboard WebSocket gateway initialized');
  }

  async handleConnection(client: Socket) {
    try {
      const data = await this.leaderboardService.compute();
      client.emit('leaderboard:update', data);
    } catch (err) {
      this.logger.error('Failed to emit initial leaderboard to client', err);
    }
  }

  /** Called by InvoicesService after any payment is captured */
  async broadcastUpdate(): Promise<void> {
    try {
      const data = await this.leaderboardService.compute();
      this.server.emit('leaderboard:update', data);
    } catch (err) {
      this.logger.error('Failed to broadcast leaderboard update', err);
    }
  }

  /** Pushes a live announcement to every connected frontsell-board client. */
  emitAnnouncement(payload: Record<string, any>): void {
    try {
      this.server.emit('leaderboard:announcement', payload);
    } catch (err) {
      this.logger.error('Failed to emit leaderboard announcement', err);
    }
  }
}

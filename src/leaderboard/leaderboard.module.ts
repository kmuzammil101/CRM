import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Invoice, InvoiceSchema } from '../invoices/schemas/invoice.schema';
import { Team, TeamSchema } from '../teams/schemas/team.schema';
import { LeaderboardService } from './leaderboard.service';
import { LeaderboardGateway } from './leaderboard.gateway';
import { UpsellLeaderboardService } from './upsell-leaderboard.service';
import { UpsellLeaderboardGateway } from './upsell-leaderboard.gateway';
import { TeamMonthsModule } from '../team-months/team-months.module';
import {
  Announcement,
  AnnouncementSchema,
} from './schemas/announcement.schema';
import { AnnouncementRepository } from './repositories/announcement.repository';
import { AnnouncementsService } from './announcements.service';
import { AnnouncementsController } from './controllers/announcements.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Invoice.name, schema: InvoiceSchema },
      { name: Announcement.name, schema: AnnouncementSchema },
      // Read-only: team membership for the per-team top-rep section.
      { name: Team.name, schema: TeamSchema },
    ]),
    TeamMonthsModule,
  ],
  controllers: [AnnouncementsController],
  providers: [
    LeaderboardService,
    LeaderboardGateway,
    UpsellLeaderboardService,
    UpsellLeaderboardGateway,
    AnnouncementRepository,
    AnnouncementsService,
  ],
  exports: [LeaderboardGateway, UpsellLeaderboardGateway],
})
export class LeaderboardModule {}

import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  CommissionSplit,
  CommissionSplitSchema,
} from './schemas/commission-split.schema';
import { Invoice, InvoiceSchema } from '../invoices/schemas/invoice.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { CommissionSplitsController } from './controllers/commission-splits.controller';
import { CommissionSplitsService } from './services/commission-splits.service';
import { CommissionSplitsRepository } from './repositories/commission-splits.repository';
import { TeamsModule } from '../teams/teams.module';
import { TeamMonthsModule } from '../team-months/team-months.module';
import { LeaderboardModule } from '../leaderboard/leaderboard.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: CommissionSplit.name, schema: CommissionSplitSchema },
      { name: Invoice.name, schema: InvoiceSchema },
      { name: User.name, schema: UserSchema },
    ]),
    TeamsModule,
    TeamMonthsModule,
    LeaderboardModule,
    NotificationsModule,
  ],
  controllers: [CommissionSplitsController],
  providers: [CommissionSplitsService, CommissionSplitsRepository],
  exports: [CommissionSplitsService, CommissionSplitsRepository],
})
export class CommissionSplitsModule {}

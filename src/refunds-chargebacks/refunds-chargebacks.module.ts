import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Refund, RefundSchema } from './schemas/refund.schema';
import { Chargeback, ChargebackSchema } from './schemas/chargeback.schema';
import { Invoice, InvoiceSchema } from '../invoices/schemas/invoice.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { Client, ClientSchema } from '../clients/schemas/client.schema';
import { RefundsController } from './controllers/refunds.controller';
import { ChargebacksController } from './controllers/chargebacks.controller';
import { RefundsService } from './services/refunds.service';
import { ChargebacksService } from './services/chargebacks.service';
import { RevenueDeductionService } from './services/revenue-deduction.service';
import { RefundsRepository } from './repositories/refunds.repository';
import { ChargebacksRepository } from './repositories/chargebacks.repository';
import { DisputesSupportRepository } from './repositories/disputes-support.repository';
import { LeadsModule } from '../leads/leads.module';
import { TeamMonthsModule } from '../team-months/team-months.module';
import { TeamsModule } from '../teams/teams.module';
import { LeaderboardModule } from '../leaderboard/leaderboard.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Refund.name, schema: RefundSchema },
      { name: Chargeback.name, schema: ChargebackSchema },
      { name: Invoice.name, schema: InvoiceSchema },
      { name: User.name, schema: UserSchema },
      { name: Client.name, schema: ClientSchema },
    ]),
    LeadsModule,
    TeamMonthsModule,
    TeamsModule,
    LeaderboardModule,
    NotificationsModule,
  ],
  controllers: [RefundsController, ChargebacksController],
  providers: [
    RefundsService,
    ChargebacksService,
    RevenueDeductionService,
    RefundsRepository,
    ChargebacksRepository,
    DisputesSupportRepository,
  ],
  exports: [RefundsService, ChargebacksService],
})
export class RefundsChargebacksModule {}

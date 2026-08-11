import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Invoice, InvoiceSchema } from './schemas/invoice.schema';
import { PaymentLog, PaymentLogSchema } from './schemas/payment-log.schema';
import { InvoicesController } from './controllers/invoices.controller';
import { InvoicesService } from './services/invoices.service';
import { InvoicesExportService } from './services/invoices-export.service';
import { InvoicesRepository } from './repositories/invoices.repository';
import { TeamsModule } from '../teams/teams.module';
import { LeaderboardModule } from '../leaderboard/leaderboard.module';
import { LeadsModule } from '../leads/leads.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { TeamMonthsModule } from '../team-months/team-months.module';
import { CommissionSplitsModule } from '../commission-splits/commission-splits.module';
import { Client, ClientSchema } from '../clients/schemas/client.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { Brand, BrandSchema } from '../brands/schemas/brand.schema';
import { Merchant, MerchantSchema } from '../merchants/schemas/merchant.schema';
import { Refund, RefundSchema } from '../refunds-chargebacks/schemas/refund.schema';
import {
  Chargeback,
  ChargebackSchema,
} from '../refunds-chargebacks/schemas/chargeback.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Invoice.name, schema: InvoiceSchema },
      { name: PaymentLog.name, schema: PaymentLogSchema },
      { name: Client.name, schema: ClientSchema },
      { name: User.name, schema: UserSchema },
      { name: Brand.name, schema: BrandSchema },
      // Read-only access to the global merchant on/off switch (master gate).
      { name: Merchant.name, schema: MerchantSchema },
      { name: Refund.name, schema: RefundSchema },
      { name: Chargeback.name, schema: ChargebackSchema },
    ]),
    forwardRef(() => TeamsModule),
    LeaderboardModule,
    LeadsModule,
    NotificationsModule,
    TeamMonthsModule,
    CommissionSplitsModule,
  ],
  controllers: [InvoicesController],
  providers: [InvoicesService, InvoicesExportService, InvoicesRepository],
  exports: [InvoicesService, InvoicesRepository],
})
export class InvoicesModule {}

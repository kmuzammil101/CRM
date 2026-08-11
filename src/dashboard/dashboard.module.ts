import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Invoice, InvoiceSchema } from '../invoices/schemas/invoice.schema';
import { DashboardController } from './controllers/dashboard.controller';
import { TeamleadDashboardController } from './controllers/teamlead-dashboard.controller';
import { UserDashboardController } from './controllers/user-dashboard.controller';
import { BillingDashboardController } from './controllers/billing-dashboard.controller';
import { DashboardService } from './services/dashboard.service';
import { DashboardRepository } from './repositories/dashboard.repository';
import { ClientsModule } from '../clients/clients.module';
import { TeamsModule } from '../teams/teams.module';
import { UsersModule } from '../users/users.module';

@Module({
  imports: [
    // Register Invoice model locally for dashboard aggregations
    MongooseModule.forFeature([{ name: Invoice.name, schema: InvoiceSchema }]),
    ClientsModule,
    TeamsModule,
    UsersModule,
  ],
  controllers: [
    DashboardController,
    TeamleadDashboardController,
    UserDashboardController,
    BillingDashboardController,
  ],
  providers: [DashboardService, DashboardRepository],
})
export class DashboardModule {}

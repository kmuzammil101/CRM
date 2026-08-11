import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Lead, LeadSchema } from '../leads/schemas/lead.schema';
import { Budget, BudgetSchema } from '../budgets/schemas/budget.schema';
import { Invoice, InvoiceSchema } from '../invoices/schemas/invoice.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { PpcDashboardService } from './services/ppc-dashboard.service';
import { PpcDashboardController } from './controllers/ppc-dashboard.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Lead.name, schema: LeadSchema },
      { name: Budget.name, schema: BudgetSchema },
      { name: Invoice.name, schema: InvoiceSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [PpcDashboardController],
  providers: [PpcDashboardService],
})
export class PpcDashboardModule {}

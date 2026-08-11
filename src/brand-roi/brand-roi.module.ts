import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Brand, BrandSchema } from '../brands/schemas/brand.schema';
import { Lead, LeadSchema } from '../leads/schemas/lead.schema';
import { Budget, BudgetSchema } from '../budgets/schemas/budget.schema';
import { Invoice, InvoiceSchema } from '../invoices/schemas/invoice.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { BrandRoiService } from './services/brand-roi.service';
import { BrandRoiController } from './controllers/brand-roi.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Brand.name, schema: BrandSchema },
      { name: Lead.name, schema: LeadSchema },
      { name: Budget.name, schema: BudgetSchema },
      { name: Invoice.name, schema: InvoiceSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [BrandRoiController],
  providers: [BrandRoiService],
})
export class BrandRoiModule {}

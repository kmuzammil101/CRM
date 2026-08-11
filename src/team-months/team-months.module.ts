import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { TeamMonth, TeamMonthSchema } from './schemas/team-month.schema';
import { Invoice, InvoiceSchema } from '../invoices/schemas/invoice.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { TeamMonthsController } from './controllers/team-months.controller';
import { TeamMonthsService } from './services/team-months.service';
import { TeamMonthsRepository } from './repositories/team-months.repository';
import { TeamsModule } from '../teams/teams.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: TeamMonth.name, schema: TeamMonthSchema },
      { name: Invoice.name, schema: InvoiceSchema },
      { name: User.name, schema: UserSchema },
    ]),
    forwardRef(() => TeamsModule),
  ],
  controllers: [TeamMonthsController],
  providers: [TeamMonthsService, TeamMonthsRepository],
  exports: [TeamMonthsService, TeamMonthsRepository],
})
export class TeamMonthsModule {}

import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Lead, LeadSchema } from './schemas/lead.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { LeadsRepository } from './repositories/leads.repository';
import { LeadsService } from './services/leads.service';
import { LeadsController } from './controllers/leads.controller';
import { LeadsCron } from './leads.cron';
import { TeamsModule } from '../teams/teams.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Lead.name, schema: LeadSchema },
      { name: User.name, schema: UserSchema },
    ]),
    TeamsModule,
    NotificationsModule,
  ],
  controllers: [LeadsController],
  providers: [LeadsService, LeadsRepository, LeadsCron],
  exports: [LeadsService, LeadsRepository],
})
export class LeadsModule {}

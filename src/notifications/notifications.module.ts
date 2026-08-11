import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { NotificationsService } from './notifications.service';
import { NotificationsGateway } from './notifications.gateway';
import { NotificationsController } from './controllers/notifications.controller';
import { NotificationsRepository } from './repositories/notifications.repository';
import { User, UserSchema } from '../users/schemas/user.schema';
import { Team, TeamSchema } from '../teams/schemas/team.schema';
import {
  Notification,
  NotificationSchema,
} from './schemas/notification.schema';
import { UsersRepository } from '../users/repositories/users.repository';
import { TeamsRepository } from '../teams/repositories/teams.repository';
import { FirebaseModule } from '../firebase/firebase.module';

@Module({
  imports: [
    FirebaseModule,
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Team.name, schema: TeamSchema },
      { name: Notification.name, schema: NotificationSchema },
    ]),
    // Same secret as AuthModule — used by the gateway to verify the socket
    // handshake JWT. Registered here directly because AuthModule imports this
    // module (importing it back would be a circular dependency).
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: async (configService: ConfigService) => ({
        secret: configService.get<string>('JWT_SECRET') || 'secret_key',
      }),
    }),
  ],
  controllers: [NotificationsController],
  providers: [
    NotificationsService,
    NotificationsGateway,
    NotificationsRepository,
    UsersRepository,
    TeamsRepository,
  ],
  exports: [NotificationsService],
})
export class NotificationsModule {}

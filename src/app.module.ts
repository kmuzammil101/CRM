import { Module, NestModule, MiddlewareConsumer } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { ScheduleModule } from '@nestjs/schedule';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { AdminModule } from './admin/admin.module';
import { BrandsModule } from './brands/brands.module';
import { ClientsModule } from './clients/clients.module';
import { TeamsModule } from './teams/teams.module';
import { TeamMonthsModule } from './team-months/team-months.module';
import { InvoicesModule } from './invoices/invoices.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { MerchantsModule } from './merchants/merchants.module';
import { LeadsModule } from './leads/leads.module';
import { BudgetsModule } from './budgets/budgets.module';
import { BrandRoiModule } from './brand-roi/brand-roi.module';
import { PpcDashboardModule } from './ppc-dashboard/ppc-dashboard.module';
import { LeaderboardModule } from './leaderboard/leaderboard.module';
import { FirebaseModule } from './firebase/firebase.module';
import { NotificationsModule } from './notifications/notifications.module';
import { CurrencyModule } from './currency/currency.module';
import { CommissionSplitsModule } from './commission-splits/commission-splits.module';
import { RefundsChargebacksModule } from './refunds-chargebacks/refunds-chargebacks.module';
import { PackagesModule } from './packages/packages.module';
import { HealthModule } from './health/health.module';
import { LoggerMiddleware } from './common/middleware/logger.middleware';
import { Logger } from '@nestjs/common';
import { registerSlowQueryLogging } from './common/observability/slow-query.logger';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: process.env.ENV_FILE || '.env' }),
    ScheduleModule.forRoot(),
    MongooseModule.forRoot(
      process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/crm',
      {
        // Enable driver command monitoring so we can log slow DB commands.
        monitorCommands: true,
        connectionFactory: (connection) => {
          const dbLogger = new Logger('DB');
          connection.on('connected', () => {
            console.log('MongoDB connected successfully');
            // Attach slow-query logging once the underlying client exists.
            try {
              registerSlowQueryLogging(connection.getClient?.(), dbLogger);
            } catch {
              /* never let observability wiring break startup */
            }
          });
          return connection;
        },
      },
    ),
    AuthModule,
    UsersModule,
    AdminModule,
    BrandsModule,
    ClientsModule,
    TeamsModule,
    TeamMonthsModule,
    InvoicesModule,
    DashboardModule,
    MerchantsModule,
    LeadsModule,
    BudgetsModule,
    BrandRoiModule,
    PpcDashboardModule,
    LeaderboardModule,
    FirebaseModule,
    NotificationsModule,
    CurrencyModule,
    CommissionSplitsModule,
    RefundsChargebacksModule,
    PackagesModule,
    HealthModule,
  ],
  controllers: [AppController, ],
  providers: [
    AppService,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(LoggerMiddleware).forRoutes('*');
  }
}

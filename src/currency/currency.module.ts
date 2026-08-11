import { Global, Module } from '@nestjs/common';
import { CurrencyService } from './currency.service';

/**
 * Global so any module (invoices, dashboard, leaderboard, …) can inject
 * CurrencyService without re-importing this module everywhere.
 */
@Global()
@Module({
  providers: [CurrencyService],
  exports: [CurrencyService],
})
export class CurrencyModule {}

import { Module } from '@nestjs/common';
import { HealthController } from './health.controller';

/**
 * Exposes GET /health. No providers needed — the Mongoose connection is injected
 * from the global connection registered by MongooseModule.forRoot in AppModule.
 */
@Module({
  controllers: [HealthController],
})
export class HealthModule {}

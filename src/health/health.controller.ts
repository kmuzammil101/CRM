import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';

/**
 * Lightweight liveness/readiness probe for uptime monitors and load balancers.
 * Public (no auth) so external monitors can reach it. Reports the DB connection
 * state; returns 503 when the DB is not connected so the monitor sees a failure.
 *
 * Note: served under the global prefix → GET /crm-backend/health.
 */
@Controller('health')
export class HealthController {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  @Get()
  check() {
    // mongoose readyState: 1 = connected, 2 = connecting, 0 = disconnected, 3 = disconnecting
    const readyState = this.connection.readyState;
    const dbConnected = readyState === 1;

    const body = {
      status: dbConnected ? 'ok' : 'degraded',
      db: dbConnected ? 'up' : 'down',
      uptime: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    };

    if (!dbConnected) {
      // 503 so monitors/load balancers treat it as unhealthy.
      throw new ServiceUnavailableException(body);
    }
    return body;
  }
}

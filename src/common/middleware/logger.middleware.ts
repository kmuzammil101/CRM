import { Injectable, NestMiddleware, Logger } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';

/** Requests slower than this are logged at WARN so they stand out. */
export const SLOW_REQUEST_MS = 1000;

@Injectable()
export class LoggerMiddleware implements NestMiddleware {
  private logger = new Logger('HTTP');

  use(request: Request, response: Response, next: NextFunction): void {
    const { ip, method, originalUrl } = request;
    const userAgent = request.get('user-agent') || '';
    const startedAt = Date.now();

    response.on('finish', () => {
      const { statusCode } = response;
      const contentLength = response.get('content-length');
      const durationMs = Date.now() - startedAt;

      const line = `${method} ${originalUrl} ${statusCode} ${contentLength ?? '-'} ${durationMs}ms - ${userAgent} ${ip}`;

      // Surface slow requests (and any 5xx) as warnings so they're easy to spot
      // in the logs without drowning in the normal request stream.
      if (durationMs >= SLOW_REQUEST_MS || statusCode >= 500) {
        this.logger.warn(`SLOW/ERROR ${line}`);
      } else {
        this.logger.log(line);
      }
    });

    next();
  }
}

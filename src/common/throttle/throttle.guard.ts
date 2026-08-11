import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { THROTTLE_KEY, ThrottleOptions } from './throttle.decorator';

interface Counter {
  count: number;
  resetAt: number; // epoch ms when the current window expires
}

/**
 * In-memory, dependency-free fixed-window rate limiter keyed by client IP +
 * route. Protects brute-force-prone endpoints (login, OTP) without pulling in
 * @nestjs/throttler. Suitable for a single-instance deployment — state lives in
 * this process; if you ever run multiple instances, move to a shared store.
 *
 * A route is only limited when its handler carries @Throttle(...); otherwise the
 * guard is a no-op, so it is safe to attach at the controller level.
 */
@Injectable()
export class ThrottleGuard implements CanActivate {
  /** key = `${ip}:${routeKey}` → window counter. */
  private readonly hits = new Map<string, Counter>();
  /** Last time we swept expired entries, to bound memory. */
  private lastSweep = Date.now();

  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const options = this.reflector.getAllAndOverride<ThrottleOptions>(
      THROTTLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    // No @Throttle on this route → not rate-limited.
    if (!options) return true;

    const req = context.switchToHttp().getRequest();
    const now = Date.now();
    this.sweep(now);

    const routeKey = `${context.getClass().name}.${context.getHandler().name}`;
    const key = `${this.identifier(req, options)}:${routeKey}`;

    const counter = this.hits.get(key);
    if (!counter || counter.resetAt <= now) {
      // Start a fresh window.
      this.hits.set(key, { count: 1, resetAt: now + options.windowMs });
      return true;
    }

    if (counter.count >= options.limit) {
      const retryAfter = Math.ceil((counter.resetAt - now) / 1000);
      throw new HttpException(
        {
          success: false,
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: `Too many requests. Please try again in ${retryAfter}s.`,
          data: null,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    counter.count += 1;
    return true;
  }

  /**
   * The identity to rate-limit on. For `by: 'email'` we key on the (normalized)
   * request-body email so that N users sharing one office/public IP are limited
   * per-account, not collectively. Falls back to IP when no email is present.
   */
  private identifier(req: any, options: ThrottleOptions): string {
    if (options.by === 'email') {
      const email = req?.body?.email;
      if (typeof email === 'string' && email.trim()) {
        return `email:${email.trim().toLowerCase()}`;
      }
      // No email on the request → fall back to IP so it's still bounded.
    }
    return `ip:${this.clientIp(req)}`;
  }

  /**
   * Best-effort client IP. Behind a reverse proxy (Nginx) the real client is in
   * X-Forwarded-For; we take its first hop and fall back to the socket address.
   */
  private clientIp(req: any): string {
    const xff = req?.headers?.['x-forwarded-for'];
    if (typeof xff === 'string' && xff.length) {
      return xff.split(',')[0].trim();
    }
    return req?.ip || req?.socket?.remoteAddress || 'unknown';
  }

  /** Drop expired counters occasionally so the map can't grow unbounded. */
  private sweep(now: number): void {
    if (now - this.lastSweep < 60_000) return;
    this.lastSweep = now;
    for (const [key, counter] of this.hits) {
      if (counter.resetAt <= now) this.hits.delete(key);
    }
  }
}

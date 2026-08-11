import { SetMetadata } from '@nestjs/common';

export const THROTTLE_KEY = 'throttle:options';

export interface ThrottleOptions {
  /** Max requests allowed per key within the window. */
  limit: number;
  /** Rolling window length in milliseconds. */
  windowMs: number;
  /**
   * What to rate-limit by:
   *  - 'ip'    → client IP (default). WRONG for users sharing one office IP.
   *  - 'email' → the request body's `email` (per-account). Immune to shared IPs
   *              and the correct choice for login/OTP brute-force protection.
   *              Falls back to IP if the request carries no email.
   */
  by?: 'ip' | 'email';
}

/**
 * Rate-limit a route. Applied together with {@link ThrottleGuard}.
 * Dependency-free and in-memory — fine for a single-instance deployment.
 *
 * @example @Throttle({ limit: 10, windowMs: 60_000, by: 'email' })
 */
export const Throttle = (options: ThrottleOptions) =>
  SetMetadata(THROTTLE_KEY, options);

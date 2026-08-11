import { ExecutionContext, HttpException, HttpStatus } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottleGuard } from './throttle.guard';
import { ThrottleOptions } from './throttle.decorator';

describe('ThrottleGuard', () => {
  let guard: ThrottleGuard;
  let reflector: Reflector;

  const makeContext = (ip: string, handlerName = 'login'): ExecutionContext => {
    const handler = { name: handlerName };
    return {
      switchToHttp: () => ({
        getRequest: () => ({ ip, headers: {}, socket: {} }),
      }),
      getHandler: () => handler,
      getClass: () => ({ name: 'AuthController' }),
    } as any;
  };

  const setOptions = (opts: ThrottleOptions | undefined) =>
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(opts);

  beforeEach(() => {
    reflector = new Reflector();
    guard = new ThrottleGuard(reflector);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('allows any route without @Throttle metadata (no-op)', () => {
    setOptions(undefined);
    expect(guard.canActivate(makeContext('1.1.1.1'))).toBe(true);
  });

  it('allows requests up to the limit, then throws 429', () => {
    setOptions({ limit: 3, windowMs: 60_000 });
    const ctx = makeContext('1.1.1.1');

    expect(guard.canActivate(ctx)).toBe(true); // 1
    expect(guard.canActivate(ctx)).toBe(true); // 2
    expect(guard.canActivate(ctx)).toBe(true); // 3

    try {
      guard.canActivate(ctx); // 4 → over limit
      fail('expected a 429 to be thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(HttpException);
      expect((e as HttpException).getStatus()).toBe(
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  });

  it('resets the window once windowMs has elapsed', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    setOptions({ limit: 1, windowMs: 60_000 });
    const ctx = makeContext('1.1.1.1');

    expect(guard.canActivate(ctx)).toBe(true); // window 1
    expect(() => guard.canActivate(ctx)).toThrow(HttpException); // blocked

    jest.setSystemTime(new Date('2026-01-01T00:01:01Z')); // +61s
    expect(guard.canActivate(ctx)).toBe(true); // new window
  });

  it('tracks limits per client IP independently', () => {
    setOptions({ limit: 1, windowMs: 60_000 });

    expect(guard.canActivate(makeContext('1.1.1.1'))).toBe(true);
    // Different IP → its own fresh window, not affected by the first.
    expect(guard.canActivate(makeContext('2.2.2.2'))).toBe(true);
    // First IP is now over its limit.
    expect(() => guard.canActivate(makeContext('1.1.1.1'))).toThrow(
      HttpException,
    );
  });

  describe("by: 'email' (per-account, shared-IP safe)", () => {
    const ctxEmail = (email: string, ip = '10.0.0.1'): ExecutionContext =>
      ({
        switchToHttp: () => ({
          getRequest: () => ({ ip, headers: {}, socket: {}, body: { email } }),
        }),
        getHandler: () => ({ name: 'login' }),
        getClass: () => ({ name: 'AuthController' }),
      }) as any;

    it('limits per email even when many users share ONE ip', () => {
      setOptions({ limit: 1, windowMs: 60_000, by: 'email' });

      // Two different accounts from the same office IP: both allowed.
      expect(guard.canActivate(ctxEmail('a@x.com'))).toBe(true);
      expect(guard.canActivate(ctxEmail('b@x.com'))).toBe(true);
      // Same account again → its own limit trips (not the whole office).
      expect(() => guard.canActivate(ctxEmail('a@x.com'))).toThrow(
        HttpException,
      );
      // The other account is still fine.
      expect(guard.canActivate(ctxEmail('c@x.com'))).toBe(true);
    });

    it('normalizes email case/whitespace so it can’t be bypassed', () => {
      setOptions({ limit: 1, windowMs: 60_000, by: 'email' });
      expect(guard.canActivate(ctxEmail('User@X.com'))).toBe(true);
      expect(() => guard.canActivate(ctxEmail('  user@x.com  '))).toThrow(
        HttpException,
      );
    });

    it('falls back to IP when the request carries no email', () => {
      setOptions({ limit: 1, windowMs: 60_000, by: 'email' });
      const noEmail = (): ExecutionContext =>
        ({
          switchToHttp: () => ({
            getRequest: () => ({ ip: '9.9.9.9', headers: {}, socket: {}, body: {} }),
          }),
          getHandler: () => ({ name: 'login' }),
          getClass: () => ({ name: 'AuthController' }),
        }) as any;
      expect(guard.canActivate(noEmail())).toBe(true);
      expect(() => guard.canActivate(noEmail())).toThrow(HttpException);
    });
  });

  it('prefers X-Forwarded-For first hop when behind a proxy', () => {
    setOptions({ limit: 1, windowMs: 60_000 });
    const ctxProxied = (xff: string): ExecutionContext =>
      ({
        switchToHttp: () => ({
          getRequest: () => ({
            ip: '10.0.0.1', // proxy IP (shared) — must NOT be the key
            headers: { 'x-forwarded-for': xff },
            socket: {},
          }),
        }),
        getHandler: () => ({ name: 'login' }),
        getClass: () => ({ name: 'AuthController' }),
      }) as any;

    // Two different real clients behind the same proxy are limited separately.
    expect(guard.canActivate(ctxProxied('203.0.113.5, 10.0.0.1'))).toBe(true);
    expect(guard.canActivate(ctxProxied('203.0.113.9, 10.0.0.1'))).toBe(true);
    // Same real client hits its own limit.
    expect(() =>
      guard.canActivate(ctxProxied('203.0.113.5, 10.0.0.1')),
    ).toThrow(HttpException);
  });
});

import { ServiceUnavailableException } from '@nestjs/common';
import { HealthController } from './health.controller';

describe('HealthController', () => {
  const makeController = (readyState: number) =>
    new HealthController({ readyState } as any);

  it('returns ok with db up when the connection is ready (readyState 1)', () => {
    const res = makeController(1).check();
    expect(res.status).toBe('ok');
    expect(res.db).toBe('up');
    expect(typeof res.uptime).toBe('number');
    expect(typeof res.timestamp).toBe('string');
  });

  it('throws 503 with db down when the connection is not ready', () => {
    try {
      makeController(0).check();
      fail('expected ServiceUnavailableException');
    } catch (e) {
      expect(e).toBeInstanceOf(ServiceUnavailableException);
      const body = (e as ServiceUnavailableException).getResponse() as any;
      expect(body.status).toBe('degraded');
      expect(body.db).toBe('down');
    }
  });

  it('treats "connecting" (readyState 2) as not yet healthy', () => {
    expect(() => makeController(2).check()).toThrow(ServiceUnavailableException);
  });
});

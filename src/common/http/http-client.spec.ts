import { externalHttp, EXTERNAL_HTTP_TIMEOUT_MS } from './http-client';

describe('externalHttp shared client', () => {
  it('applies a hard timeout to every outbound request', () => {
    expect(EXTERNAL_HTTP_TIMEOUT_MS).toBeGreaterThan(0);
    expect(externalHttp.defaults.timeout).toBe(EXTERNAL_HTTP_TIMEOUT_MS);
  });

  it('exposes the standard axios call API (drop-in for `axios`)', () => {
    expect(typeof externalHttp.get).toBe('function');
    expect(typeof externalHttp.post).toBe('function');
  });
});

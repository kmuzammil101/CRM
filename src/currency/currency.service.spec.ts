import { CurrencyService } from './currency.service';

/**
 * Unit tests for the conversion math + fail-safe behaviour. The HTTP fetch is
 * bypassed by pre-seeding the private cache, so these run offline.
 */
describe('CurrencyService', () => {
  // Sample of the real exchangerate-api.com payload (units per 1 USD).
  const RATES = { USD: 1, GBP: 0.7482, CAD: 1.4051, EUR: 0.8656 };

  function makeService(rates: Record<string, number> | null) {
    const config = { get: jest.fn().mockReturnValue('test-key') } as any;
    const service = new CurrencyService(config);
    if (rates) {
      // Seed the cache far into the future so getRates() never hits the network.
      (service as any).cache = { rates, expiresAt: Date.now() + 1_000_000 };
    } else {
      (service as any).cache = null;
      jest.spyOn(service as any, 'fetchRates').mockResolvedValue(null);
    }
    return service;
  }

  it('returns the amount unchanged for USD (fxRate 1)', async () => {
    const service = makeService(RATES);
    const res = await service.toUsd(500, 'USD');
    expect(res).toEqual({ currency: 'USD', amountUsd: 500, fxRate: 1 });
  });

  it('converts GBP -> USD by DIVIDING by the per-USD rate', async () => {
    const service = makeService(RATES);
    const res = await service.toUsd(500, 'GBP');
    // 500 / 0.7482 = 668.27
    expect(res.currency).toBe('GBP');
    expect(res.amountUsd).toBeCloseTo(668.27, 2);
    expect(res.fxRate).toBeCloseTo(1 / 0.7482, 4);
    // Sanity: converting back yields the original.
    expect(res.amountUsd * (RATES.GBP as number)).toBeCloseTo(500, 2);
  });

  it('converts CAD -> USD correctly', async () => {
    const service = makeService(RATES);
    const res = await service.toUsd(1000, 'CAD');
    // 1000 / 1.4051 = 711.69
    expect(res.amountUsd).toBeCloseTo(711.69, 2);
  });

  it('is case-insensitive on the currency code', async () => {
    const service = makeService(RATES);
    const res = await service.toUsd(100, 'gbp');
    expect(res.currency).toBe('GBP');
    expect(res.amountUsd).toBeCloseTo(133.65, 2);
  });

  it('fails safe (amountUsd=amount, fxRate=null) for an unknown currency', async () => {
    const service = makeService(RATES);
    const res = await service.toUsd(250, 'XYZ');
    expect(res).toEqual({ currency: 'XYZ', amountUsd: 250, fxRate: null });
  });

  it('fails safe when the rate table cannot be fetched', async () => {
    const service = makeService(null);
    const res = await service.toUsd(250, 'GBP');
    expect(res).toEqual({ currency: 'GBP', amountUsd: 250, fxRate: null });
  });

  it('getUsdRate returns USD-per-unit (or null when unknown)', async () => {
    const service = makeService(RATES);
    expect(await service.getUsdRate('USD')).toBe(1);
    expect(await service.getUsdRate('GBP')).toBeCloseTo(1.3365, 3);
    expect(await service.getUsdRate('XYZ')).toBeNull();
  });
});

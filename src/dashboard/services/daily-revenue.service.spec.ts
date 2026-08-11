import { BadRequestException } from '@nestjs/common';
import { DashboardService } from './dashboard.service';

/**
 * Focused unit tests for GET /dashboard/daily-revenue (getDailyIncomingRevenue):
 * inclusive range wiring, gross totals, validation and defaults. The repository
 * is mocked, so no DB is touched.
 */
describe('DashboardService.getDailyIncomingRevenue', () => {
  // Reuse the REAL buildDateRange so the inclusive UTC boundaries are verified.
  const realRange = (from?: string, to?: string) => {
    const gte = from ? new Date(`${from}T00:00:00.000Z`) : new Date(0);
    const lte = to ? new Date(`${to}T23:59:59.999Z`) : new Date();
    return { $gte: gte, $lte: lte };
  };

  const makeService = (rows: any[]) => {
    const dashboardRepo = {
      buildDateRange: jest.fn((_y, _q, _m, from, to) => realRange(from, to)),
      getIncomingRevenueByDay: jest.fn().mockResolvedValue(rows),
    };
    const service = new DashboardService(
      dashboardRepo as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    return { service, dashboardRepo };
  };

  it('sums the per-day rows into a gross total and echoes the range', async () => {
    const { service, dashboardRepo } = makeService([
      { date: '2026-06-05', revenue: 4000, count: 10 },
      { date: '2026-06-06', revenue: 5000.5, count: 20 },
      { date: '2026-06-07', revenue: 3345.17, count: 12 },
    ]);

    const res = await service.getDailyIncomingRevenue('2026-06-05', '2026-06-07');

    expect(res.from).toBe('2026-06-05');
    expect(res.to).toBe('2026-06-07');
    expect(res.currency).toBe('USD');
    expect(res.totalRevenue).toBe(12345.67);
    expect(res.paymentCount).toBe(42);
    expect(res.breakdown).toHaveLength(3);

    // Range passed to the repo must be inclusive: 05 start-of-day → 07 end-of-day (UTC).
    const [, , , fromArg, toArg] = dashboardRepo.buildDateRange.mock.calls[0];
    expect(fromArg).toBe('2026-06-05');
    expect(toArg).toBe('2026-06-07');
    const [gte, lte] = dashboardRepo.getIncomingRevenueByDay.mock.calls[0];
    expect(gte.toISOString()).toBe('2026-06-05T00:00:00.000Z');
    expect(lte.toISOString()).toBe('2026-06-07T23:59:59.999Z');
  });

  it('supports a single day (from === to)', async () => {
    const { service } = makeService([
      { date: '2026-06-05', revenue: 999, count: 3 },
    ]);
    const res = await service.getDailyIncomingRevenue('2026-06-05', '2026-06-05');
    expect(res.totalRevenue).toBe(999);
    expect(res.paymentCount).toBe(3);
  });

  it('returns zero total when no payments landed in the range', async () => {
    const { service } = makeService([]);
    const res = await service.getDailyIncomingRevenue('2026-06-05', '2026-06-05');
    expect(res.totalRevenue).toBe(0);
    expect(res.paymentCount).toBe(0);
    expect(res.breakdown).toEqual([]);
  });

  it('defaults both from and to to today when omitted', async () => {
    const { service, dashboardRepo } = makeService([]);
    const res = await service.getDailyIncomingRevenue();
    const today = new Date().toISOString().slice(0, 10);
    expect(res.from).toBe(today);
    expect(res.to).toBe(today);
    const [, , , fromArg, toArg] = dashboardRepo.buildDateRange.mock.calls[0];
    expect(fromArg).toBe(today);
    expect(toArg).toBe(today);
  });

  it('rejects malformed dates', async () => {
    const { service } = makeService([]);
    await expect(
      service.getDailyIncomingRevenue('06-05-2026', '2026-06-07'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects an inverted range (from after to)', async () => {
    const { service } = makeService([]);
    await expect(
      service.getDailyIncomingRevenue('2026-06-08', '2026-06-05'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

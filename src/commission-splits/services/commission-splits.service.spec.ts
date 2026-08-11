import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { CommissionSplitsService, RequestUser } from './commission-splits.service';
import { SplitMode } from '../schemas/commission-split.schema';
import { InvoiceStatus } from '../../invoices/schemas/invoice.schema';
import { UserRole } from '../../users/schemas/user.schema';

/**
 * Unit tests for the currency/validation math and the create/update/delete
 * flows. The DB layer and side-effect services are mocked, so these run offline.
 */
describe('CommissionSplitsService', () => {
  const ADMIN: RequestUser = { _id: 'a'.repeat(24), role: UserRole.ADMIN };
  const CREATOR = 'c'.repeat(24);
  const REP_B = 'b'.repeat(24);

  function makeInvoice(overrides: Record<string, any> = {}) {
    return {
      _id: 'f'.repeat(24),
      invoiceNumber: 'INV-0001',
      status: InvoiceStatus.PAID,
      currency: 'USD',
      createdBy: { _id: CREATOR },
      paymentHistory: [
        { amount: 500, amountUsd: 500, createdAt: new Date('2026-06-10') },
      ],
      ...overrides,
    };
  }

  function build() {
    const splitsRepository = {
      findInvoiceById: jest.fn(),
      findUserById: jest.fn().mockResolvedValue({ _id: REP_B, name: 'Rep B' }),
      findActiveByInvoice: jest.fn().mockResolvedValue(null),
      findActiveUsersExcept: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({ _id: 's'.repeat(24) }),
      findByIdPopulated: jest.fn().mockResolvedValue({ _id: 's'.repeat(24) }),
      findByIdActive: jest.fn(),
      update: jest.fn().mockResolvedValue({ _id: 's'.repeat(24) }),
      softDelete: jest.fn().mockResolvedValue({ _id: 's'.repeat(24) }),
    } as any;
    const teamsRepository = {
      findByMember: jest.fn().mockResolvedValue(null),
      findByTeamLead: jest.fn(),
      findById: jest.fn(),
    } as any;
    const teamMonthsService = {
      recomputeClosedForReps: jest.fn().mockResolvedValue(undefined),
    } as any;
    const leaderboardGateway = { broadcastUpdate: jest.fn() } as any;
    const upsellLeaderboardGateway = { broadcastUpdate: jest.fn() } as any;
    const notifications = { notifyUsers: jest.fn().mockResolvedValue(undefined) } as any;
    const service = new CommissionSplitsService(
      splitsRepository,
      teamsRepository,
      teamMonthsService,
      leaderboardGateway,
      upsellLeaderboardGateway,
      notifications,
    );
    return {
      service,
      splitsRepository,
      teamsRepository,
      teamMonthsService,
      leaderboardGateway,
      upsellLeaderboardGateway,
    };
  }

  // ─── totalPaidUsd (currency edge cases) ───────────────────────────────────
  describe('totalPaidUsd', () => {
    const { service } = build();
    const total = (inv: any) => (service as any).totalPaidUsd(inv);

    it('sums amountUsd when present', () => {
      expect(
        total({
          paymentHistory: [
            { amount: 500, amountUsd: 500 },
            { amount: 100, amountUsd: 100 },
          ],
        }),
      ).toBe(600);
    });

    it('falls back to raw amount for legacy entries without amountUsd', () => {
      expect(total({ paymentHistory: [{ amount: 250 }] })).toBe(250);
    });

    it('uses amountUsd for non-USD payments (GBP invoice)', () => {
      // 500 GBP captured, locked at 668.27 USD.
      expect(
        total({ paymentHistory: [{ amount: 500, amountUsd: 668.27 }] }),
      ).toBe(668.27);
    });

    it('mixes USD-converted values across currencies without double counting', () => {
      expect(
        total({
          paymentHistory: [
            { amount: 500, amountUsd: 668.27 }, // GBP
            { amount: 100, amountUsd: 100 }, // USD
          ],
        }),
      ).toBeCloseTo(768.27, 2);
    });

    it('returns 0 for no payments', () => {
      expect(total({ paymentHistory: [] })).toBe(0);
      expect(total({})).toBe(0);
    });
  });

  // ─── resolvePercents (validation + rounding) ──────────────────────────────
  describe('resolvePercents', () => {
    const { service } = build();
    const resolve = (mode: SplitMode, a: number, b: number, basis: number) =>
      (service as any).resolvePercents(mode, a, b, basis);

    it('percentage 50/50', () => {
      expect(resolve(SplitMode.PERCENTAGE, 50, 50, 500)).toEqual({
        repAPercent: 50,
        repBPercent: 50,
      });
    });

    it('percentage 60/40', () => {
      expect(resolve(SplitMode.PERCENTAGE, 60, 40, 999)).toEqual({
        repAPercent: 60,
        repBPercent: 40,
      });
    });

    it('percentage rejects sum != 100', () => {
      expect(() => resolve(SplitMode.PERCENTAGE, 60, 50, 500)).toThrow(
        UnprocessableEntityException,
      );
      expect(() => resolve(SplitMode.PERCENTAGE, 30, 40, 500)).toThrow(
        UnprocessableEntityException,
      );
    });

    it('fixed 250/250 on $500 basis → 50/50', () => {
      expect(resolve(SplitMode.FIXED, 250, 250, 500)).toEqual({
        repAPercent: 50,
        repBPercent: 50,
      });
    });

    it('fixed 300/200 on $500 basis → 60/40', () => {
      expect(resolve(SplitMode.FIXED, 300, 200, 500)).toEqual({
        repAPercent: 60,
        repBPercent: 40,
      });
    });

    it('fixed rejects amounts that do not sum to the paid total', () => {
      expect(() => resolve(SplitMode.FIXED, 250, 250, 400)).toThrow(
        UnprocessableEntityException,
      );
    });

    it('fixed handles rounding — 333.33/166.67 on $500', () => {
      const { repAPercent, repBPercent } = resolve(
        SplitMode.FIXED,
        333.33,
        166.67,
        500,
      );
      expect(repAPercent).toBeCloseTo(66.67, 2);
      expect(repBPercent).toBeCloseTo(33.33, 2);
      expect(repAPercent + repBPercent).toBeCloseTo(100, 6);
    });

    it('fixed on a non-USD-converted total (GBP invoice $668.27)', () => {
      const { repAPercent, repBPercent } = resolve(
        SplitMode.FIXED,
        334.14,
        334.13,
        668.27,
      );
      expect(repAPercent + repBPercent).toBeCloseTo(100, 6);
      expect(repAPercent).toBeCloseTo(50, 1);
    });
  });

  // ─── create edge cases ────────────────────────────────────────────────────
  describe('create', () => {
    const dto = {
      invoiceId: 'f'.repeat(24),
      repB: REP_B,
      mode: SplitMode.PERCENTAGE,
      repAShare: 50,
      repBShare: 50,
    };

    it('rejects when invoice not found', async () => {
      const { service, splitsRepository } = build();
      splitsRepository.findInvoiceById.mockResolvedValue(null);
      await expect(service.create(ADMIN, dto)).rejects.toThrow(NotFoundException);
    });

    it('rejects when invoice is not fully paid', async () => {
      const { service, splitsRepository } = build();
      splitsRepository.findInvoiceById.mockResolvedValue(
        makeInvoice({ status: InvoiceStatus.PARTIALLY_PAID }),
      );
      await expect(service.create(ADMIN, dto)).rejects.toThrow(BadRequestException);
    });

    it('rejects when there is no USD received amount', async () => {
      const { service, splitsRepository } = build();
      splitsRepository.findInvoiceById.mockResolvedValue(
        makeInvoice({ paymentHistory: [] }),
      );
      await expect(service.create(ADMIN, dto)).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('rejects when Rep B equals the invoice creator', async () => {
      const { service, splitsRepository } = build();
      splitsRepository.findInvoiceById.mockResolvedValue(makeInvoice());
      await expect(
        service.create(ADMIN, { ...dto, repB: CREATOR }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects a second split on the same invoice', async () => {
      const { service, splitsRepository } = build();
      splitsRepository.findInvoiceById.mockResolvedValue(makeInvoice());
      splitsRepository.findActiveByInvoice.mockResolvedValue({ _id: 'x' });
      await expect(service.create(ADMIN, dto)).rejects.toThrow(ConflictException);
    });

    it('creates a 50/50 split and fires the reattribution hooks', async () => {
      const b = build();
      b.splitsRepository.findInvoiceById.mockResolvedValue(makeInvoice());
      await b.service.create(ADMIN, dto);

      expect(b.splitsRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          repAPercent: 50,
          repBPercent: 50,
          repAInput: 50,
          repBInput: 50,
          basisAmountUsd: 500,
        }),
      );
      // Hooks: recompute closed snapshots for both reps + broadcast.
      expect(b.teamMonthsService.recomputeClosedForReps).toHaveBeenCalledWith(
        [CREATOR, REP_B],
        expect.arrayContaining([expect.any(Date)]),
      );
      expect(b.leaderboardGateway.broadcastUpdate).toHaveBeenCalled();
      expect(b.upsellLeaderboardGateway.broadcastUpdate).toHaveBeenCalled();
    });

    it('converts fixed USD amounts to percentages on create', async () => {
      const b = build();
      b.splitsRepository.findInvoiceById.mockResolvedValue(makeInvoice());
      await b.service.create(ADMIN, {
        ...dto,
        mode: SplitMode.FIXED,
        repAShare: 300,
        repBShare: 200,
      });
      expect(b.splitsRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ repAPercent: 60, repBPercent: 40 }),
      );
    });
  });

  // ─── delete ───────────────────────────────────────────────────────────────
  describe('remove', () => {
    it('soft-deletes and recomputes both reps', async () => {
      const b = build();
      b.splitsRepository.findByIdActive.mockResolvedValue({
        _id: 's'.repeat(24),
        repA: { toString: () => CREATOR },
        repB: { toString: () => REP_B },
        invoiceId: { toString: () => 'f'.repeat(24) },
        teamId: null,
      });
      b.splitsRepository.findInvoiceById.mockResolvedValue(makeInvoice());

      await b.service.remove(ADMIN, 's'.repeat(24));

      expect(b.splitsRepository.softDelete).toHaveBeenCalled();
      expect(b.teamMonthsService.recomputeClosedForReps).toHaveBeenCalledWith(
        [CREATOR, REP_B],
        expect.arrayContaining([expect.any(Date)]),
      );
    });
  });
});

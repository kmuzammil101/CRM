import {
  BadRequestException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { RevenueDeductionService } from './revenue-deduction.service';
import { DeductionMode } from '../schemas/dispute.constants';
import { SplitMode } from '../../commission-splits/schemas/commission-split.schema';

/**
 * Unit tests for the deduction math + the negative-entry writes. DB + side-effect
 * services are mocked, so these run offline.
 */
describe('RevenueDeductionService', () => {
  const ADMIN = 'a'.repeat(24);
  const REP_A = 'c'.repeat(24);
  const REP_B = 'b'.repeat(24);

  function build() {
    const invoiceModel = {
      findByIdAndUpdate: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue({}) }),
    } as any;
    const clientModel = {
      findById: jest.fn().mockReturnValue({
        select: () => ({ lean: () => ({ exec: jest.fn().mockResolvedValue({ email: 'x@y.com' }) }) }),
      }),
    } as any;
    const leadsRepository = { adjustLeadForRefund: jest.fn().mockResolvedValue(undefined) } as any;
    const teamMonthsService = { recomputeClosedForReps: jest.fn().mockResolvedValue(undefined) } as any;
    const leaderboardGateway = { broadcastUpdate: jest.fn() } as any;
    const upsellLeaderboardGateway = { broadcastUpdate: jest.fn() } as any;
    const service = new RevenueDeductionService(
      invoiceModel,
      clientModel,
      leadsRepository,
      teamMonthsService,
      leaderboardGateway,
      upsellLeaderboardGateway,
    );
    return { service, invoiceModel, leadsRepository, teamMonthsService };
  }

  function makeInvoice(paymentHistory: any[], amountPaid = 500) {
    return {
      _id: new Types.ObjectId(),
      createdBy: new Types.ObjectId(REP_A),
      clientId: new Types.ObjectId(),
      paymentHistory,
      amountPaid,
    } as any;
  }

  describe('netReceivedUsd', () => {
    it('sums amountUsd, falling back to amount, and nets prior refund negatives', () => {
      const { service } = build();
      expect(
        service.netReceivedUsd(
          makeInvoice([
            { amountUsd: 500 },
            { amount: 100 }, // legacy → counts as USD
            { amountUsd: -200 }, // prior refund
          ]),
        ),
      ).toBe(400);
    });
  });

  describe('apply — full', () => {
    it('deducts the whole amount from the creator and writes one negative entry', async () => {
      const { service, invoiceModel, leadsRepository, teamMonthsService } = build();
      const invoice = makeInvoice([{ amountUsd: 500 }]);
      const snap = await service.apply(invoice, 200, { mode: DeductionMode.FULL } as any, ADMIN);

      expect(snap.repAPercent).toBe(100);
      expect(snap.repAAmountUsd).toBe(200);
      expect(snap.repBAmountUsd).toBe(0);
      expect(snap.repB).toBeNull();

      const update = invoiceModel.findByIdAndUpdate.mock.calls[0][1];
      const entries = update.$push.paymentHistory.$each;
      expect(entries).toHaveLength(1);
      expect(entries[0].amountUsd).toBe(-200);
      expect(entries[0].kind).toBe('refund');
      expect(entries[0].attributedTo.toString()).toBe(REP_A);
      expect(update.$inc.amountPaid).toBe(-200);

      // Partial refund (200 of 500) → lead NOT fully refunded.
      expect(leadsRepository.adjustLeadForRefund).toHaveBeenCalledWith('x@y.com', 200, false);
      expect(teamMonthsService.recomputeClosedForReps).toHaveBeenCalled();
    });

    it('flags the lead fully-refunded when the whole invoice is taken', async () => {
      const { service, leadsRepository } = build();
      const invoice = makeInvoice([{ amountUsd: 500 }]);
      await service.apply(invoice, 500, { mode: DeductionMode.FULL } as any, ADMIN);
      expect(leadsRepository.adjustLeadForRefund).toHaveBeenCalledWith('x@y.com', 500, true);
    });

    it("labels entries kind 'chargeback' when apply is called for a chargeback", async () => {
      const { service, invoiceModel } = build();
      const invoice = makeInvoice([{ amountUsd: 500 }]);
      await service.apply(
        invoice,
        200,
        { mode: DeductionMode.FULL } as any,
        ADMIN,
        'chargeback',
      );
      const entries =
        invoiceModel.findByIdAndUpdate.mock.calls[0][1].$push.paymentHistory.$each;
      expect(entries[0].kind).toBe('chargeback');
      expect(entries[0].transactionId).toMatch(/^chargeback-/);
    });

    it('rejects an amount exceeding the net received', async () => {
      const { service } = build();
      const invoice = makeInvoice([{ amountUsd: 500 }]);
      await expect(
        service.apply(invoice, 600, { mode: DeductionMode.FULL } as any, ADMIN),
      ).rejects.toThrow(UnprocessableEntityException);
    });
  });

  describe('apply — split', () => {
    it('splits by percentage into two attributed negative entries', async () => {
      const { service, invoiceModel } = build();
      const invoice = makeInvoice([{ amountUsd: 500 }]);
      const snap = await service.apply(
        invoice,
        200,
        { mode: DeductionMode.SPLIT, repB: REP_B, splitMode: SplitMode.PERCENTAGE, repAShare: 60, repBShare: 40 } as any,
        ADMIN,
      );
      expect(snap.repAPercent).toBe(60);
      expect(snap.repAAmountUsd).toBe(120);
      expect(snap.repBAmountUsd).toBe(80);

      const entries = invoiceModel.findByIdAndUpdate.mock.calls[0][1].$push.paymentHistory.$each;
      expect(entries).toHaveLength(2);
      expect(entries[0].attributedTo.toString()).toBe(REP_A);
      expect(entries[1].attributedTo.toString()).toBe(REP_B);
      expect(entries[0].amountUsd).toBe(-120);
      expect(entries[1].amountUsd).toBe(-80);
    });

    it('converts fixed USD shares to percentages', async () => {
      const { service } = build();
      const invoice = makeInvoice([{ amountUsd: 500 }]);
      const snap = await service.apply(
        invoice,
        200,
        { mode: DeductionMode.SPLIT, repB: REP_B, splitMode: SplitMode.FIXED, repAShare: 150, repBShare: 50 } as any,
        ADMIN,
      );
      expect(snap.repAPercent).toBe(75);
      expect(snap.repAAmountUsd).toBe(150);
      expect(snap.repBAmountUsd).toBe(50);
    });

    it('rejects a split where shares do not add up', async () => {
      const { service } = build();
      const invoice = makeInvoice([{ amountUsd: 500 }]);
      await expect(
        service.apply(
          invoice,
          200,
          { mode: DeductionMode.SPLIT, repB: REP_B, splitMode: SplitMode.PERCENTAGE, repAShare: 60, repBShare: 30 } as any,
          ADMIN,
        ),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('rejects repB equal to the invoice creator', async () => {
      const { service } = build();
      const invoice = makeInvoice([{ amountUsd: 500 }]);
      await expect(
        service.apply(
          invoice,
          200,
          { mode: DeductionMode.SPLIT, repB: REP_A, splitMode: SplitMode.PERCENTAGE, repAShare: 50, repBShare: 50 } as any,
          ADMIN,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('revert', () => {
    it('reverses on the deduction\'s ORIGINAL month, not today (so it cleanly cancels)', async () => {
      const b = build();
      // Deduction was taken in MAY; the delete/revert happens "today" (July).
      const appliedAt = new Date('2026-05-23T19:22:10.093Z');
      b.invoiceModel.findById = jest.fn().mockReturnValue({
        exec: jest
          .fn()
          .mockResolvedValue({ _id: new Types.ObjectId(), clientId: new Types.ObjectId() }),
      });
      b.leadsRepository.adjustLeadForRevert = jest.fn().mockResolvedValue(undefined);

      const deduction: any = {
        invoiceId: new Types.ObjectId(),
        repA: new Types.ObjectId(REP_A),
        repB: null,
        repAAmountUsd: 999,
        repBAmountUsd: 0,
        appliedAt,
      };

      await b.service.revert(deduction);

      const update = b.invoiceModel.findByIdAndUpdate.mock.calls[0][1];
      const entries = update.$push.paymentHistory.$each;
      expect(entries).toHaveLength(1);
      expect(entries[0].amountUsd).toBe(999);
      expect(entries[0].kind).toBe('revert');
      // The "+" lands in the SAME month the "-" was taken → they cancel.
      expect(entries[0].createdAt.getTime()).toBe(appliedAt.getTime());
      expect(update.$inc.amountPaid).toBe(999);
      // Closed team-month recompute targets that original month, not today.
      expect(b.teamMonthsService.recomputeClosedForReps).toHaveBeenCalledWith(
        [REP_A],
        [expect.any(Date)],
      );
      const recomputeDate = b.teamMonthsService.recomputeClosedForReps.mock.calls[0][1][0];
      expect(recomputeDate.getTime()).toBe(appliedAt.getTime());
    });
  });
});

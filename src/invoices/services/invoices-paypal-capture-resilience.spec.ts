import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { InvoicesService } from './invoices.service';
import { InvoicesRepository } from '../repositories/invoices.repository';
import { InvoiceStatus } from '../schemas/invoice.schema';
import { Client } from '../../clients/schemas/client.schema';
import { User } from '../../users/schemas/user.schema';
import { Brand } from '../../brands/schemas/brand.schema';
import { Merchant } from '../../merchants/schemas/merchant.schema';
import { Refund } from '../../refunds-chargebacks/schemas/refund.schema';
import { Chargeback } from '../../refunds-chargebacks/schemas/chargeback.schema';
import { PaymentLog } from '../schemas/payment-log.schema';
import { TeamsRepository } from '../../teams/repositories/teams.repository';
import { LeaderboardGateway } from '../../leaderboard/leaderboard.gateway';
import { UpsellLeaderboardGateway } from '../../leaderboard/upsell-leaderboard.gateway';
import { LeadsRepository } from '../../leads/repositories/leads.repository';
import { NotificationsService } from '../../notifications/notifications.service';
import { CurrencyService } from '../../currency/currency.service';
import { TeamMonthsService } from '../../team-months/services/team-months.service';
import { CommissionSplitsRepository } from '../../commission-splits/repositories/commission-splits.repository';

/**
 * Exhaustive coverage for the PayPal capture/reconcile resilience:
 *  - captures record against the invoice's WHOLE order history (a buyer can
 *    approve a replaced order), with idempotency + partial/full handling;
 *  - the reconcilableOrderIds set is correct (current + open history, deduped);
 *  - the cron and manual reconcile probe every candidate order and stop at the
 *    first that settles.
 */
describe('InvoicesService — PayPal capture & reconcile resilience', () => {
  let service: InvoicesService;
  let repo: any;
  let currency: { toUsd: jest.Mock };

  beforeEach(async () => {
    repo = {
      findByPaypalOrderId: jest.fn().mockResolvedValue(null),
      findByAnyPaypalOrderId: jest.fn().mockResolvedValue(null),
      findByPaymentTransactionId: jest.fn().mockResolvedValue(null),
      findPendingPaypalOrders: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
    };
    currency = {
      toUsd: jest.fn(async (amount: number, code: string) => ({
        currency: code,
        amountUsd: amount, // USD-only in these tests → 1:1
        fxRate: 1,
      })),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        InvoicesService,
        { provide: InvoicesRepository, useValue: repo },
        { provide: ConfigService, useValue: { get: () => 'sandbox' } },
        { provide: TeamsRepository, useValue: {} },
        { provide: LeaderboardGateway, useValue: { broadcastUpdate: jest.fn() } },
        {
          provide: UpsellLeaderboardGateway,
          useValue: { broadcastUpdate: jest.fn() },
        },
        { provide: LeadsRepository, useValue: { updateLeadPaidByEmail: jest.fn() } },
        { provide: NotificationsService, useValue: { notifyInvoicePayment: jest.fn() } },
        {
          provide: getModelToken(Client.name),
          useValue: {
            findById: () => ({
              select: () => ({ lean: () => ({ exec: async () => null }) }),
            }),
          },
        },
        { provide: getModelToken(User.name), useValue: {} },
        { provide: getModelToken(PaymentLog.name), useValue: { create: jest.fn() } },
        { provide: getModelToken(Brand.name), useValue: {} },
        {
          provide: getModelToken(Merchant.name),
          useValue: {
            find: () => ({
              select: () => ({ lean: () => ({ exec: async () => [] }) }),
            }),
          },
        },
        { provide: getModelToken(Refund.name), useValue: { distinct: jest.fn().mockResolvedValue([]) } },
        { provide: getModelToken(Chargeback.name), useValue: { distinct: jest.fn().mockResolvedValue([]) } },
        { provide: CurrencyService, useValue: currency },
        {
          provide: TeamMonthsService,
          useValue: {
            recomputeClosedForDeletedInvoice: jest.fn(),
            recomputeClosedForReps: jest.fn(),
          },
        },
        {
          provide: CommissionSplitsRepository,
          useValue: {
            findActiveByInvoice: jest.fn().mockResolvedValue(null),
            softDelete: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get(InvoicesService);
    // recordPaypalOrderStatus writes to paypalOrderHistory via repo.update — no-op here.
    jest.spyOn(service as any, 'recordPaypalOrderStatus').mockResolvedValue(undefined);
    // logPaymentEvent builds an ObjectId from _id; our mock ids aren't hex → silence it.
    jest.spyOn(service as any, 'logPaymentEvent').mockResolvedValue(undefined);
  });

  afterEach(() => jest.clearAllMocks());

  const invoice = (over: Record<string, any> = {}) => ({
    _id: { toString: () => 'inv-1' },
    currency: 'USD',
    amountPaid: 0,
    totalAmount: 1000,
    status: InvoiceStatus.SENT,
    clientId: 'c1',
    paypalOrderId: 'CURRENT',
    paypalOrderHistory: [],
    ...over,
  });

  // ── reconcilableOrderIds ───────────────────────────────────────────────────
  describe('reconcilableOrderIds', () => {
    const ids = (inv: any) => (service as any).reconcilableOrderIds(inv);

    it('includes the current order + open (created/replaced) history, deduped', () => {
      const result = ids(
        invoice({
          paypalOrderId: 'CURRENT',
          paypalOrderHistory: [
            { orderId: 'OLD1', status: 'replaced' },
            { orderId: 'OLD2', status: 'created' },
            { orderId: 'CURRENT', status: 'created' }, // dup of current
          ],
        }),
      );
      expect(result).toEqual(['CURRENT', 'OLD1', 'OLD2']);
    });

    it('excludes terminal statuses (abandoned/declined/failed/completed)', () => {
      const result = ids(
        invoice({
          paypalOrderId: null,
          paypalOrderHistory: [
            { orderId: 'A', status: 'abandoned' },
            { orderId: 'B', status: 'declined' },
            { orderId: 'C', status: 'failed' },
            { orderId: 'D', status: 'completed' },
            { orderId: 'E', status: 'replaced' },
          ],
        }),
      );
      expect(result).toEqual(['E']);
    });

    it('handles a missing/empty history', () => {
      expect(ids(invoice({ paypalOrderId: 'X', paypalOrderHistory: undefined }))).toEqual(['X']);
      expect(ids(invoice({ paypalOrderId: null, paypalOrderHistory: [] }))).toEqual([]);
    });
  });

  // ── processSuccessfulPayment ───────────────────────────────────────────────
  describe('processSuccessfulPayment', () => {
    const run = (orderId: string, amount: number, txn = 'txn-1') =>
      (service as any).processSuccessfulPayment(orderId, amount, txn);

    it('records a full payment on the CURRENT order → PAID', async () => {
      repo.findByAnyPaypalOrderId.mockResolvedValue(invoice());
      await run('CURRENT', 1000);
      const payload = repo.update.mock.calls[0][1];
      expect(payload.status).toBe(InvoiceStatus.PAID);
      expect(payload.amountPaid).toBe(1000);
      expect(payload.paypalOrderId).toBeNull();
      expect(payload.$push.paymentHistory).toEqual(
        expect.objectContaining({ transactionId: 'txn-1', amount: 1000, provider: 'paypal' }),
      );
    });

    it('records a capture on a REPLACED order (matched via history)', async () => {
      // Buyer approved an old order; current is a fresh one.
      repo.findByAnyPaypalOrderId.mockResolvedValue(
        invoice({ paypalOrderId: 'FRESH', paypalOrderHistory: [{ orderId: 'REPLACED', status: 'replaced' }] }),
      );
      await run('REPLACED', 1000);
      expect(repo.findByAnyPaypalOrderId).toHaveBeenCalledWith('REPLACED');
      expect(repo.update.mock.calls[0][1].status).toBe(InvoiceStatus.PAID);
    });

    it('is idempotent: a duplicate transaction id is skipped (no double-count)', async () => {
      repo.findByPaymentTransactionId.mockResolvedValue({ _id: { toString: () => 'inv-1' } });
      await run('CURRENT', 1000);
      expect(repo.findByAnyPaypalOrderId).not.toHaveBeenCalled();
      expect(repo.update).not.toHaveBeenCalled();
    });

    it('no-ops when the order matches no invoice (current or history)', async () => {
      repo.findByAnyPaypalOrderId.mockResolvedValue(null);
      await run('UNKNOWN', 1000);
      expect(repo.update).not.toHaveBeenCalled();
    });

    it('marks PARTIALLY_PAID when the capture is less than the balance', async () => {
      repo.findByAnyPaypalOrderId.mockResolvedValue(invoice({ totalAmount: 1000, amountPaid: 0 }));
      await run('CURRENT', 400);
      const payload = repo.update.mock.calls[0][1];
      expect(payload.status).toBe(InvoiceStatus.PARTIALLY_PAID);
      expect(payload.amountPaid).toBe(400);
    });

    it('marks PAID when a partial capture clears the remaining balance', async () => {
      repo.findByAnyPaypalOrderId.mockResolvedValue(invoice({ totalAmount: 1000, amountPaid: 600 }));
      await run('CURRENT', 400);
      const payload = repo.update.mock.calls[0][1];
      expect(payload.status).toBe(InvoiceStatus.PAID);
      expect(payload.amountPaid).toBe(1000);
    });

    it('locks the USD-converted amount on the payment entry', async () => {
      repo.findByAnyPaypalOrderId.mockResolvedValue(invoice({ currency: 'GBP' }));
      currency.toUsd.mockResolvedValueOnce({ currency: 'GBP', amountUsd: 1336.5, fxRate: 1.3365 });
      await run('CURRENT', 1000);
      expect(currency.toUsd).toHaveBeenCalledWith(1000, 'GBP');
      const entry = repo.update.mock.calls[0][1].$push.paymentHistory;
      expect(entry).toEqual(
        expect.objectContaining({ currency: 'GBP', amountUsd: 1336.5, fxRate: 1.3365 }),
      );
    });
  });

  // ── reconcile cron ─────────────────────────────────────────────────────────
  describe('reconcilePendingPaypalOrders (cron)', () => {
    it('probes each candidate order and STOPS at the first that settles', async () => {
      repo.findPendingPaypalOrders.mockResolvedValue([
        invoice({
          paypalOrderId: 'CURRENT',
          paypalOrderHistory: [
            { orderId: 'OLD1', status: 'replaced' },
            { orderId: 'OLD2', status: 'replaced' },
          ],
        }),
      ]);
      // CURRENT not settled, OLD1 settles → OLD2 never probed.
      const spy = jest
        .spyOn(service as any, 'reconcilePaypalOrder')
        .mockImplementation(async (orderId: string) => orderId === 'OLD1');

      await service.reconcilePendingPaypalOrders();

      expect(spy.mock.calls.map((c) => c[0])).toEqual(['CURRENT', 'OLD1']);
    });

    it('captures an approved REPLACED order when the current one is unpaid', async () => {
      repo.findPendingPaypalOrders.mockResolvedValue([
        invoice({ paypalOrderId: 'CURRENT', paypalOrderHistory: [{ orderId: 'APPROVED_OLD', status: 'replaced' }] }),
      ]);
      const spy = jest
        .spyOn(service as any, 'reconcilePaypalOrder')
        .mockImplementation(async (orderId: string) => orderId === 'APPROVED_OLD');

      await service.reconcilePendingPaypalOrders();

      expect(spy.mock.calls.map((c) => c[0])).toEqual(['CURRENT', 'APPROVED_OLD']);
    });

    it('does nothing when there are no pending invoices', async () => {
      repo.findPendingPaypalOrders.mockResolvedValue([]);
      const spy = jest.spyOn(service as any, 'reconcilePaypalOrder');
      await service.reconcilePendingPaypalOrders();
      expect(spy).not.toHaveBeenCalled();
    });
  });

  // ── manual reconcile ───────────────────────────────────────────────────────
  describe('reconcileInvoicePayment (manual)', () => {
    it('returns a reason when the invoice has no pending PayPal order', async () => {
      jest.spyOn(service, 'getInvoiceById').mockResolvedValue(
        invoice({ paypalOrderId: null }) as any,
      );
      const res = await service.reconcileInvoicePayment('inv-1');
      expect(res.reconciled).toBe(false);
      expect(res.reason).toMatch(/No pending PayPal order/);
    });

    it('probes candidates, stops at the first settle, and reports fresh state', async () => {
      const withOrders = invoice({
        paypalOrderId: 'CURRENT',
        paypalOrderHistory: [{ orderId: 'OLD', status: 'replaced' }],
      });
      jest
        .spyOn(service, 'getInvoiceById')
        .mockResolvedValueOnce(withOrders as any) // initial load
        .mockResolvedValueOnce(
          invoice({ status: InvoiceStatus.PAID, amountPaid: 1000 }) as any,
        ); // fresh after settle
      const spy = jest
        .spyOn(service as any, 'reconcilePaypalOrder')
        .mockImplementation(async (orderId: string) => orderId === 'OLD');

      const res = await service.reconcileInvoicePayment('inv-1');

      expect(spy.mock.calls.map((c) => c[0])).toEqual(['CURRENT', 'OLD']);
      expect(res.reconciled).toBe(true);
      expect(res.status).toBe(InvoiceStatus.PAID);
      expect(res.amountPaid).toBe(1000);
    });
  });
});

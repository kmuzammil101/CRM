import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { InvoicesService } from './invoices.service';
import { InvoicesRepository } from '../repositories/invoices.repository';
import { InvoiceStatus } from '../schemas/invoice.schema';
import { PaymentProvider } from '../dto/invoice.dto';
import { Client } from '../../clients/schemas/client.schema';
import { User, UserRole } from '../../users/schemas/user.schema';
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
 * Verifies the end-to-end currency wiring at the service layer:
 *  - invoice creation currency precedence (payload → brand → USD)
 *  - all three payment-recording paths store amount/currency/amountUsd/fxRate
 */
describe('InvoicesService currency wiring', () => {
  let service: InvoicesService;
  let repo: any;
  let brandFindById: jest.Mock;
  let currency: { toUsd: jest.Mock };
  // Globally-disabled merchant names (from the `merchants` collection).
  // Mutated per-test; defaults to none disabled.
  let merchantDisabledNames: string[] = [];

  // Deterministic conversion stub mirroring real rates (units per USD):
  // GBP 0.7482, CAD 1.4051. amountUsd = amount / rate, fxRate = 1/rate.
  const RATE: Record<string, number> = { USD: 1, GBP: 0.7482, CAD: 1.4051 };
  const convert = (amount: number, code: string) => {
    const r = RATE[code] ?? 1;
    return {
      currency: code,
      amountUsd: Math.round((amount / r) * 100) / 100,
      fxRate: 1 / r,
    };
  };

  beforeEach(async () => {
    repo = {
      getLastInvoiceNumber: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation((data: any) => ({
        ...data,
        _id: { toString: () => 'inv-1' },
        populate: jest.fn(),
      })),
      hardDelete: jest.fn(),
      findByPaypalOrderId: jest.fn(),
      findByAnyPaypalOrderId: jest.fn(),
      findByPaymentTransactionId: jest.fn().mockResolvedValue(null),
      findPendingPaypalOrders: jest.fn().mockResolvedValue([]),
      findByEasypayTokenId: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
      updateIf: jest.fn().mockResolvedValue({ _id: 'inv-1' }),
    };
    // Default: brand read returns a chainable (unconfigured → all merchants
    // allowed). create() now always reads the brand for merchant enforcement.
    brandFindById = jest
      .fn()
      .mockReturnValue({ select: () => ({ lean: () => ({ exec: async () => null }) }) });
    currency = {
      toUsd: jest.fn(async (amount: number, code: string) =>
        convert(amount, code),
      ),
    };
    merchantDisabledNames = [];

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        InvoicesService,
        { provide: InvoicesRepository, useValue: repo },
        {
          provide: ConfigService,
          useValue: { get: () => 'sandbox' },
        },
        { provide: TeamsRepository, useValue: {} },
        { provide: LeaderboardGateway, useValue: { broadcastUpdate: jest.fn() } },
        {
          provide: UpsellLeaderboardGateway,
          useValue: { broadcastUpdate: jest.fn() },
        },
        { provide: LeadsRepository, useValue: { updateLeadPaidByEmail: jest.fn() } },
        {
          provide: NotificationsService,
          useValue: { notifyInvoicePayment: jest.fn() },
        },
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
        {
          provide: getModelToken(Brand.name),
          useValue: {
            findById: (...args: any[]) => brandFindById(...args),
          },
        },
        {
          provide: getModelToken(Merchant.name),
          useValue: {
            // Returns whichever merchants the current test marked disabled.
            find: () => ({
              select: () => ({
                lean: () => ({
                  exec: async () =>
                    merchantDisabledNames.map((name) => ({ name })),
                }),
              }),
            }),
          },
        },
        { provide: getModelToken(Refund.name), useValue: { distinct: jest.fn().mockResolvedValue([]) } },
        { provide: getModelToken(Chargeback.name), useValue: { distinct: jest.fn().mockResolvedValue([]) } },
        { provide: CurrencyService, useValue: currency },
        { provide: TeamMonthsService, useValue: { recomputeClosedForDeletedInvoice: jest.fn(), recomputeClosedForReps: jest.fn() } },
        { provide: CommissionSplitsRepository, useValue: { findActiveByInvoice: jest.fn().mockResolvedValue(null), softDelete: jest.fn() } },
      ],
    }).compile();

    service = module.get(InvoicesService);
    // Avoid real PayPal/EasyPay network calls during create().
    jest
      .spyOn(service as any, 'generatePaypalOrder')
      .mockResolvedValue('https://paypal/approve');
    jest
      .spyOn(service as any, 'generateEasypayOrder')
      .mockResolvedValue('https://easypay/form');
  });

  afterEach(() => jest.clearAllMocks());

  const baseDto = {
    clientId: '507f1f77bcf86cd799439011',
    brandId: '507f1f77bcf86cd799439012',
    dateOfIssue: '2026-06-19',
    dueDate: '2026-07-19',
    services: [{ rate: 500, quantity: 1 }],
    type: PaymentProvider.PAYPAL,
  } as any;

  const brandReturning = (cur: string | null) => ({
    select: () => ({
      lean: () => ({ exec: async () => (cur ? { currency: cur } : null) }),
    }),
  });

  // ─── Creation precedence ─────────────────────────────────────────────────

  it('create() uses the payload currency when provided (brand is still read for merchant enforcement)', async () => {
    await service.create({ ...baseDto, currency: 'GBP' }, 'user-1');
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ currency: 'GBP' }),
    );
    // Currency still comes from the payload; the brand read is now for
    // per-brand merchant enforcement, not currency.
    expect(brandFindById).toHaveBeenCalled();
  });

  it('create() falls back to the brand currency when payload omits it', async () => {
    brandFindById.mockReturnValue(brandReturning('CAD'));
    await service.create({ ...baseDto }, 'user-1');
    expect(brandFindById).toHaveBeenCalled();
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ currency: 'CAD' }),
    );
  });

  it('create() falls back to USD when neither payload nor brand has a currency', async () => {
    brandFindById.mockReturnValue(brandReturning(null));
    await service.create({ ...baseDto }, 'user-1');
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ currency: 'USD' }),
    );
  });

  // ─── Global merchant master switch ───────────────────────────────────────

  it('create() rejects a globally-disabled merchant before writing the invoice', async () => {
    // "authorize.net" in the merchants collection normalizes to "authorizenet".
    merchantDisabledNames = ['authorize.net'];
    await expect(
      service.create(
        { ...baseDto, type: PaymentProvider.AUTHORIZE_NET },
        'user-1',
      ),
    ).rejects.toThrow('This merchant is currently disabled');
    expect(repo.create).not.toHaveBeenCalled();
  });

  // ─── EasyPay is USD-only ─────────────────────────────────────────────────

  it('create() rejects EasyPay with a non-USD currency', async () => {
    await expect(
      service.create(
        { ...baseDto, type: PaymentProvider.EASYPAY, currency: 'GBP' },
        'user-1',
      ),
    ).rejects.toThrow('EasyPay supports USD only');
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('create() rejects EasyPay when the brand currency (fallback) is non-USD', async () => {
    brandFindById.mockReturnValue(brandReturning('CAD'));
    await expect(
      service.create({ ...baseDto, type: PaymentProvider.EASYPAY }, 'user-1'),
    ).rejects.toThrow('EasyPay supports USD only');
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('create() allows EasyPay with USD', async () => {
    await service.create(
      { ...baseDto, type: PaymentProvider.EASYPAY, currency: 'USD' },
      'user-1',
    );
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ currency: 'USD', type: PaymentProvider.EASYPAY }),
    );
  });

  // ─── PayPal payment path ─────────────────────────────────────────────────

  it('processSuccessfulPayment stores converted USD on a GBP invoice', async () => {
    repo.findByAnyPaypalOrderId.mockResolvedValue({
      _id: { toString: () => 'inv-1' },
      currency: 'GBP',
      amountPaid: 0,
      totalAmount: 500,
      status: InvoiceStatus.SENT,
      clientId: 'c1',
    });

    await (service as any).processSuccessfulPayment('ORDER-1', 500, 'txn-1');

    expect(currency.toUsd).toHaveBeenCalledWith(500, 'GBP');
    const payload = repo.update.mock.calls[0][1];
    expect(payload.status).toBe(InvoiceStatus.PAID);
    expect(payload.$push.paymentHistory).toEqual(
      expect.objectContaining({
        amount: 500,
        currency: 'GBP',
        amountUsd: 668.27, // 500 / 0.7482
        provider: 'paypal',
      }),
    );
    expect(payload.$push.paymentHistory.fxRate).toBeCloseTo(1.3365, 3);
  });

  it('records a capture on a REPLACED order (matched via order history)', async () => {
    // The invoice's current paypalOrderId is a fresh order, but the buyer
    // approved an older (replaced) one. findByAnyPaypalOrderId matches it via
    // paypalOrderHistory so the payment is still credited to the invoice.
    repo.findByAnyPaypalOrderId.mockResolvedValue({
      _id: { toString: () => 'inv-1' },
      currency: 'USD',
      amountPaid: 0,
      totalAmount: 1500,
      status: InvoiceStatus.SENT,
      paypalOrderId: 'FRESH-ORDER',
      clientId: 'c1',
    });

    await (service as any).processSuccessfulPayment('REPLACED-ORDER', 1500, 'txn-r');

    // Payment recorded despite the captured order not being the current one.
    const payload = repo.update.mock.calls[0][1];
    expect(payload.status).toBe(InvoiceStatus.PAID);
    expect(payload.$push.paymentHistory).toEqual(
      expect.objectContaining({ amount: 1500, provider: 'paypal' }),
    );
  });

  // ─── EasyPay payment path ────────────────────────────────────────────────

  it('processEasypaySuccessfulPayment stores converted USD on a CAD invoice', async () => {
    repo.findByEasypayTokenId.mockResolvedValue({
      _id: { toString: () => 'inv-1' },
      currency: 'CAD',
      amountPaid: 0,
      totalAmount: 1000,
      status: InvoiceStatus.SENT,
      easypayTokenId: 'tok-1',
      isPartialPayment: false,
      clientId: 'c1',
    });

    await (service as any).processEasypaySuccessfulPayment('tok-1', 1000, 'txn-2');

    expect(currency.toUsd).toHaveBeenCalledWith(1000, 'CAD');
    const payload = repo.updateIf.mock.calls[0][2];
    expect(payload.$push.paymentHistory).toEqual(
      expect.objectContaining({
        amount: 1000,
        currency: 'CAD',
        amountUsd: 711.69, // 1000 / 1.4051
        provider: 'easypay',
      }),
    );
  });

  // ─── Manual mark-as-PAID path ────────────────────────────────────────────

  it('updateStatus (manual PAID) stores converted USD on a GBP invoice', async () => {
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue({
      _id: { toString: () => 'inv-1' },
      currency: 'GBP',
      amountPaid: 0,
      totalAmount: 200,
      status: InvoiceStatus.SENT,
      clientId: 'c1',
    } as any);

    await service.updateStatus(
      'inv-1',
      { status: InvoiceStatus.PAID } as any,
      { role: UserRole.ADMIN, _id: 'admin-1' },
    );

    expect(currency.toUsd).toHaveBeenCalledWith(200, 'GBP');
    const payload = repo.update.mock.calls[0][1];
    expect(payload.$push.paymentHistory).toEqual(
      expect.objectContaining({
        amount: 200,
        currency: 'GBP',
        amountUsd: 267.31, // 200 / 0.7482
        provider: 'manual',
      }),
    );
  });
});

import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { InvoicesService } from './invoices.service';
import { InvoicesRepository } from '../repositories/invoices.repository';
import { InvoiceStatus } from '../schemas/invoice.schema';
import { PaymentProvider } from '../dto/invoice.dto';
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

describe('InvoicesService.getEasypayLink', () => {
  let service: InvoicesService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        InvoicesService,
        { provide: InvoicesRepository, useValue: { findById: jest.fn(), update: jest.fn() } },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) => {
              if (key === 'BACKEND_URL') return 'http://localhost:8080';
              if (key === 'EASYPAY_PRIVATE_KEY') return 'test-key';
              if (key === 'FRONTEND_URL') return 'http://localhost:3000';
              return undefined;
            },
          },
        },
        { provide: TeamsRepository, useValue: {} },
        { provide: LeaderboardGateway, useValue: {} },
        { provide: UpsellLeaderboardGateway, useValue: {} },
        { provide: LeadsRepository, useValue: {} },
        { provide: NotificationsService, useValue: {} },
        { provide: getModelToken(Client.name), useValue: {} },
        { provide: getModelToken(User.name), useValue: {} },
        { provide: getModelToken(PaymentLog.name), useValue: { create: jest.fn() } },
        { provide: getModelToken(Brand.name), useValue: {} },
        { provide: getModelToken(Merchant.name), useValue: { find: () => ({ select: () => ({ lean: () => ({ exec: async () => [] }) }) }) } },
        { provide: getModelToken(Refund.name), useValue: { distinct: jest.fn().mockResolvedValue([]) } },
        { provide: getModelToken(Chargeback.name), useValue: { distinct: jest.fn().mockResolvedValue([]) } },
        { provide: TeamMonthsService, useValue: { recomputeClosedForDeletedInvoice: jest.fn(), recomputeClosedForReps: jest.fn() } },
        { provide: CommissionSplitsRepository, useValue: { findActiveByInvoice: jest.fn().mockResolvedValue(null), softDelete: jest.fn() } },
        {
          provide: CurrencyService,
          useValue: {
            toUsd: jest.fn(async (amount: number, currency: string) => ({
              currency,
              amountUsd: amount,
              fxRate: 1,
            })),
            getRates: jest.fn(async () => null),
          },
        },
      ],
    }).compile();

    service = module.get<InvoicesService>(InvoicesService);
  });

  afterEach(() => jest.clearAllMocks());

  // ─── Helper ─────────────────────────────────────────────────────────────────

  const makeInvoice = (overrides: Record<string, any> = {}) => ({
    _id: 'inv-001',
    invoiceNumber: 'INV-0001',
    status: InvoiceStatus.UNPAID,
    type: PaymentProvider.EASYPAY,
    totalAmount: 1000,
    amountPaid: 0,
    isPartialPayment: false,
    partialAmount: null,
    easypayTokenId: null,
    easypayFormUrl: null,
    brandId: { currency: 'USD' },
    populate: jest.fn(),
    ...overrides,
  });

  const FRESH_URL = 'https://secure.networkmerchants.com/api/v2/three-step/freshtoken';
  const STALE_URL = 'https://secure.networkmerchants.com/api/v2/three-step/staletoken';

  // ─── Guard: invoice state ────────────────────────────────────────────────────

  it('throws BadRequestException when invoice is already PAID', async () => {
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(
      makeInvoice({ status: InvoiceStatus.PAID }) as any,
    );

    await expect(service.getEasypayLink('inv-001')).rejects.toThrow(
      new BadRequestException('Invoice is already fully paid.'),
    );
  });

  it('throws BadRequestException when invoice type is PayPal, not EasyPay', async () => {
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(
      makeInvoice({ type: PaymentProvider.PAYPAL }) as any,
    );

    await expect(service.getEasypayLink('inv-001')).rejects.toThrow(
      new BadRequestException('This invoice does not use EasyPay.'),
    );
  });

  it('propagates NotFoundException when invoice does not exist', async () => {
    jest.spyOn(service, 'getInvoiceById').mockRejectedValue(
      new NotFoundException('Invoice not found'),
    );

    await expect(service.getEasypayLink('nonexistent')).rejects.toThrow(NotFoundException);
  });

  // ─── captureAmount: non-partial invoice ─────────────────────────────────────

  it('uses full balance (totalAmount - amountPaid) for non-partial invoice', async () => {
    // totalAmount=1000, amountPaid=200 → balanceDue=800
    const invoice = makeInvoice({ totalAmount: 1000, amountPaid: 200 });
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(invoice as any);
    jest.spyOn(service as any, 'generateEasypayOrder').mockResolvedValue(FRESH_URL);

    const result = await service.getEasypayLink('inv-001');

    expect((service as any).generateEasypayOrder).toHaveBeenCalledWith(invoice, 800);
    expect(result.captureAmount).toBe(800);
    expect(result.remainingBalance).toBe(0);
    expect(result.totalAmountPaid).toBe(200);
    expect(result.totalAmount).toBe(1000);
  });

  it('uses full balance for first payment on unpaid invoice', async () => {
    const invoice = makeInvoice({ totalAmount: 500, amountPaid: 0 });
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(invoice as any);
    jest.spyOn(service as any, 'generateEasypayOrder').mockResolvedValue(FRESH_URL);

    const result = await service.getEasypayLink('inv-001');

    expect(result.captureAmount).toBe(500);
    expect(result.remainingBalance).toBe(0);
  });

  // ─── captureAmount: partial payment ─────────────────────────────────────────

  it('uses partialAmount when isPartialPayment=true and partialAmount < balanceDue', async () => {
    // balanceDue=1000, partialAmount=300 → capture 300, remaining 700
    const invoice = makeInvoice({ totalAmount: 1000, amountPaid: 0, isPartialPayment: true, partialAmount: 300 });
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(invoice as any);
    jest.spyOn(service as any, 'generateEasypayOrder').mockResolvedValue(FRESH_URL);

    const result = await service.getEasypayLink('inv-001');

    expect((service as any).generateEasypayOrder).toHaveBeenCalledWith(invoice, 300);
    expect(result.captureAmount).toBe(300);
    expect(result.remainingBalance).toBe(700);
  });

  it('caps captureAmount to balanceDue when partialAmount > balanceDue (last instalment)', async () => {
    // totalAmount=1000, amountPaid=800, balanceDue=200, partialAmount=300 → capture 200
    const invoice = makeInvoice({ totalAmount: 1000, amountPaid: 800, isPartialPayment: true, partialAmount: 300 });
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(invoice as any);
    jest.spyOn(service as any, 'generateEasypayOrder').mockResolvedValue(FRESH_URL);

    const result = await service.getEasypayLink('inv-001');

    expect((service as any).generateEasypayOrder).toHaveBeenCalledWith(invoice, 200);
    expect(result.captureAmount).toBe(200);
    expect(result.remainingBalance).toBe(0);
  });

  it('falls back to full balance when isPartialPayment=true but partialAmount is 0', async () => {
    const invoice = makeInvoice({ totalAmount: 500, amountPaid: 0, isPartialPayment: true, partialAmount: 0 });
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(invoice as any);
    jest.spyOn(service as any, 'generateEasypayOrder').mockResolvedValue(FRESH_URL);

    const result = await service.getEasypayLink('inv-001');

    expect(result.captureAmount).toBe(500);
    expect(result.remainingBalance).toBe(0);
  });

  it('falls back to full balance when isPartialPayment=true but partialAmount is null', async () => {
    const invoice = makeInvoice({ totalAmount: 500, amountPaid: 0, isPartialPayment: true, partialAmount: null });
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(invoice as any);
    jest.spyOn(service as any, 'generateEasypayOrder').mockResolvedValue(FRESH_URL);

    const result = await service.getEasypayLink('inv-001');

    expect(result.captureAmount).toBe(500);
  });

  // ─── Core behaviour: always fresh, never stale ───────────────────────────────

  it('always calls generateEasypayOrder — never returns the stored stale formUrl', async () => {
    const invoice = makeInvoice({ easypayFormUrl: STALE_URL, easypayTokenId: 'staletoken' });
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(invoice as any);
    jest.spyOn(service as any, 'generateEasypayOrder').mockResolvedValue(FRESH_URL);

    const result = await service.getEasypayLink('inv-001');

    expect(result.formUrl).toBe(FRESH_URL);
    expect(result.formUrl).not.toBe(STALE_URL);
    expect((service as any).generateEasypayOrder).toHaveBeenCalledTimes(1);
  });

  it('calls generateEasypayOrder even when invoice was created just now (no existing token)', async () => {
    const invoice = makeInvoice({ easypayFormUrl: null, easypayTokenId: null });
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(invoice as any);
    jest.spyOn(service as any, 'generateEasypayOrder').mockResolvedValue(FRESH_URL);

    await service.getEasypayLink('inv-001');

    expect((service as any).generateEasypayOrder).toHaveBeenCalledTimes(1);
  });

  // ─── Response shape ──────────────────────────────────────────────────────────

  it('returns the correct response shape with all fields', async () => {
    const invoice = makeInvoice({ totalAmount: 1000, amountPaid: 400, isPartialPayment: true, partialAmount: 200 });
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(invoice as any);
    jest.spyOn(service as any, 'generateEasypayOrder').mockResolvedValue(FRESH_URL);

    const result = await service.getEasypayLink('inv-001');

    expect(result).toMatchObject({
      formUrl: FRESH_URL,
      captureAmount: 200,
      totalAmount: 1000,
      totalAmountPaid: 400,
      remainingBalance: 400,
    });
  });

  it('returns formUrl from generateEasypayOrder', async () => {
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(makeInvoice() as any);
    jest.spyOn(service as any, 'generateEasypayOrder').mockResolvedValue(FRESH_URL);

    const result = await service.getEasypayLink('inv-001');

    expect(result.formUrl).toBe(FRESH_URL);
  });

  // ─── Floating-point precision ────────────────────────────────────────────────

  it('rounds remainingBalance to 2 decimal places', async () => {
    // balanceDue = 1000 - 333.33 = 666.67, partialAmount = 100.33, remaining = 566.34
    const invoice = makeInvoice({
      totalAmount: 1000,
      amountPaid: 333.33,
      isPartialPayment: true,
      partialAmount: 100.33,
    });
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(invoice as any);
    jest.spyOn(service as any, 'generateEasypayOrder').mockResolvedValue(FRESH_URL);

    const result = await service.getEasypayLink('inv-001');

    expect(result.remainingBalance).toBe(Math.round((666.67 - 100.33) * 100) / 100);
    // Should be a number with at most 2 decimal places, not a long float
    expect(result.remainingBalance.toString().replace('.', '').length).toBeLessThanOrEqual(6);
  });

  // ─── PARTIALLY_PAID invoice (mid-series) ────────────────────────────────────

  it('handles PARTIALLY_PAID invoice — charges next instalment on remaining balance', async () => {
    // 3 instalments of 333.33 each: after 2 paid (666.66), next capture = 333.33, remaining = 0.01
    const invoice = makeInvoice({
      status: InvoiceStatus.PARTIALLY_PAID,
      totalAmount: 1000,
      amountPaid: 666.66,
      isPartialPayment: true,
      partialAmount: 333.33,
    });
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(invoice as any);
    jest.spyOn(service as any, 'generateEasypayOrder').mockResolvedValue(FRESH_URL);

    const result = await service.getEasypayLink('inv-001');

    // balanceDue = 333.34, partialAmount=333.33 → capture 333.33
    expect(result.captureAmount).toBe(333.33);
    expect(result.remainingBalance).toBeCloseTo(0.01, 2);
  });
});

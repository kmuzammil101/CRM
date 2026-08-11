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

describe('InvoicesService.getPaypalLink', () => {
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
              if (key === 'PAYPAL_CLIENT_ID') return 'test-client-id';
              if (key === 'PAYPAL_SECRET_KEY') return 'test-secret';
              if (key === 'PAYPAL_MODE') return 'sandbox';
              if (key === 'FRONTEND_URL') return 'http://localhost:3000';
              if (key === 'BACKEND_URL') return 'http://localhost:8080';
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
    type: PaymentProvider.PAYPAL,
    totalAmount: 1000,
    amountPaid: 0,
    isPartialPayment: false,
    partialAmount: null,
    paypalOrderId: null,
    captureAmount: null,
    brandId: { currency: 'USD' },
    populate: jest.fn(),
    ...overrides,
  });

  const FRESH_URL = 'https://www.sandbox.paypal.com/checkoutnow?token=FRESHTOKEN';
  const STALE_URL = 'https://www.sandbox.paypal.com/checkoutnow?token=STALETOKEN';

  // ─── Guards ──────────────────────────────────────────────────────────────────

  it('throws BadRequestException when invoice is already PAID', async () => {
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(
      makeInvoice({ status: InvoiceStatus.PAID }) as any,
    );

    await expect(service.getPaypalLink('inv-001')).rejects.toThrow(
      new BadRequestException('Invoice is already fully paid.'),
    );
  });

  it('throws BadRequestException when invoice type is EasyPay not PayPal', async () => {
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(
      makeInvoice({ type: PaymentProvider.EASYPAY }) as any,
    );

    await expect(service.getPaypalLink('inv-001')).rejects.toThrow(
      new BadRequestException('This invoice does not use PayPal.'),
    );
  });

  it('propagates NotFoundException when invoice does not exist', async () => {
    jest.spyOn(service, 'getInvoiceById').mockRejectedValue(
      new NotFoundException('Invoice not found'),
    );

    await expect(service.getPaypalLink('nonexistent')).rejects.toThrow(NotFoundException);
  });

  it('does not throw for PARTIALLY_PAID invoice — still has balance due', async () => {
    const invoice = makeInvoice({ status: InvoiceStatus.PARTIALLY_PAID, totalAmount: 1000, amountPaid: 400 });
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(invoice as any);
    jest.spyOn(service as any, 'generatePaypalOrder').mockResolvedValue(FRESH_URL);

    await expect(service.getPaypalLink('inv-001')).resolves.toBeDefined();
  });

  // ─── captureAmount: non-partial invoice ─────────────────────────────────────

  it('uses full balance (totalAmount - amountPaid) for non-partial invoice', async () => {
    const invoice = makeInvoice({ totalAmount: 1000, amountPaid: 200 });
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(invoice as any);
    jest.spyOn(service as any, 'generatePaypalOrder').mockResolvedValue(FRESH_URL);

    const result = await service.getPaypalLink('inv-001');

    expect((service as any).generatePaypalOrder).toHaveBeenCalledWith(invoice, 800);
    expect(result.captureAmount).toBe(800);
    expect(result.remainingBalance).toBe(0);
    expect(result.totalAmountPaid).toBe(200);
    expect(result.totalAmount).toBe(1000);
  });

  it('uses full totalAmount for completely unpaid invoice', async () => {
    const invoice = makeInvoice({ totalAmount: 750, amountPaid: 0 });
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(invoice as any);
    jest.spyOn(service as any, 'generatePaypalOrder').mockResolvedValue(FRESH_URL);

    const result = await service.getPaypalLink('inv-001');

    expect(result.captureAmount).toBe(750);
    expect(result.remainingBalance).toBe(0);
  });

  // ─── captureAmount: partial payment ─────────────────────────────────────────

  it('uses partialAmount when isPartialPayment=true and partialAmount < balanceDue', async () => {
    const invoice = makeInvoice({ totalAmount: 1200, amountPaid: 0, isPartialPayment: true, partialAmount: 400 });
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(invoice as any);
    jest.spyOn(service as any, 'generatePaypalOrder').mockResolvedValue(FRESH_URL);

    const result = await service.getPaypalLink('inv-001');

    expect((service as any).generatePaypalOrder).toHaveBeenCalledWith(invoice, 400);
    expect(result.captureAmount).toBe(400);
    expect(result.remainingBalance).toBe(800);
  });

  it('caps captureAmount to balanceDue when partialAmount > balanceDue (final instalment)', async () => {
    // totalAmount=1000, amountPaid=800, balanceDue=200, partialAmount=400 → capture 200
    const invoice = makeInvoice({ totalAmount: 1000, amountPaid: 800, isPartialPayment: true, partialAmount: 400 });
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(invoice as any);
    jest.spyOn(service as any, 'generatePaypalOrder').mockResolvedValue(FRESH_URL);

    const result = await service.getPaypalLink('inv-001');

    expect((service as any).generatePaypalOrder).toHaveBeenCalledWith(invoice, 200);
    expect(result.captureAmount).toBe(200);
    expect(result.remainingBalance).toBe(0);
  });

  it('falls back to full balance when isPartialPayment=true but partialAmount is 0', async () => {
    const invoice = makeInvoice({ totalAmount: 600, amountPaid: 0, isPartialPayment: true, partialAmount: 0 });
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(invoice as any);
    jest.spyOn(service as any, 'generatePaypalOrder').mockResolvedValue(FRESH_URL);

    const result = await service.getPaypalLink('inv-001');

    expect(result.captureAmount).toBe(600);
    expect(result.remainingBalance).toBe(0);
  });

  it('falls back to full balance when isPartialPayment=true but partialAmount is null', async () => {
    const invoice = makeInvoice({ totalAmount: 600, amountPaid: 0, isPartialPayment: true, partialAmount: null });
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(invoice as any);
    jest.spyOn(service as any, 'generatePaypalOrder').mockResolvedValue(FRESH_URL);

    const result = await service.getPaypalLink('inv-001');

    expect(result.captureAmount).toBe(600);
  });

  // ─── Core behaviour: always fresh, never stale ───────────────────────────────

  it('always calls generatePaypalOrder — never returns a cached/stale approve URL', async () => {
    const invoice = makeInvoice({ paypalOrderId: 'OLD-ORDER-123', captureAmount: 1000 });
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(invoice as any);
    jest.spyOn(service as any, 'generatePaypalOrder').mockResolvedValue(FRESH_URL);

    const result = await service.getPaypalLink('inv-001');

    expect(result.approveUrl).toBe(FRESH_URL);
    expect(result.approveUrl).not.toBe(STALE_URL);
    expect((service as any).generatePaypalOrder).toHaveBeenCalledTimes(1);
  });

  it('calls generatePaypalOrder even when invoice has no existing paypalOrderId', async () => {
    const invoice = makeInvoice({ paypalOrderId: null });
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(invoice as any);
    jest.spyOn(service as any, 'generatePaypalOrder').mockResolvedValue(FRESH_URL);

    await service.getPaypalLink('inv-001');

    expect((service as any).generatePaypalOrder).toHaveBeenCalledTimes(1);
  });

  it('overwrites old paypalOrderId — generatePaypalOrder is called, not skipped', async () => {
    const invoice = makeInvoice({ paypalOrderId: 'EXPIRED-ORDER-456' });
    const generateSpy = jest.spyOn(service as any, 'generatePaypalOrder').mockResolvedValue(FRESH_URL);
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(invoice as any);

    await service.getPaypalLink('inv-001');

    expect(generateSpy).toHaveBeenCalledTimes(1);
    expect(generateSpy).toHaveBeenCalledWith(invoice, expect.any(Number));
  });

  // ─── Response shape ──────────────────────────────────────────────────────────

  it('returns the correct response shape with all fields', async () => {
    const invoice = makeInvoice({ totalAmount: 1000, amountPaid: 400, isPartialPayment: true, partialAmount: 200 });
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(invoice as any);
    jest.spyOn(service as any, 'generatePaypalOrder').mockResolvedValue(FRESH_URL);

    const result = await service.getPaypalLink('inv-001');

    expect(result).toMatchObject({
      approveUrl: FRESH_URL,
      captureAmount: 200,
      totalAmount: 1000,
      totalAmountPaid: 400,
      remainingBalance: 400,
    });
  });

  it('response contains approveUrl not paymentLink — correct field name', async () => {
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(makeInvoice() as any);
    jest.spyOn(service as any, 'generatePaypalOrder').mockResolvedValue(FRESH_URL);

    const result = await service.getPaypalLink('inv-001');

    expect(result).toHaveProperty('approveUrl');
    expect(result).not.toHaveProperty('paymentLink');
    expect(result).not.toHaveProperty('formUrl');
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
    jest.spyOn(service as any, 'generatePaypalOrder').mockResolvedValue(FRESH_URL);

    const result = await service.getPaypalLink('inv-001');

    expect(result.remainingBalance).toBe(Math.round((666.67 - 100.33) * 100) / 100);
  });

  // ─── PARTIALLY_PAID mid-series ───────────────────────────────────────────────

  it('handles PARTIALLY_PAID invoice — charges next instalment on remaining balance', async () => {
    // 3 instalments of 333.33: after 2 paid (666.66), next = 333.33, remaining ≈ 0.01
    const invoice = makeInvoice({
      status: InvoiceStatus.PARTIALLY_PAID,
      totalAmount: 1000,
      amountPaid: 666.66,
      isPartialPayment: true,
      partialAmount: 333.33,
    });
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(invoice as any);
    jest.spyOn(service as any, 'generatePaypalOrder').mockResolvedValue(FRESH_URL);

    const result = await service.getPaypalLink('inv-001');

    expect(result.captureAmount).toBe(333.33);
    expect(result.remainingBalance).toBeCloseTo(0.01, 2);
  });

  it('handles exact final instalment — remainingBalance is exactly 0', async () => {
    // 2 equal instalments of 500: after 1 paid (500), final instalment = 500, remaining = 0
    const invoice = makeInvoice({
      status: InvoiceStatus.PARTIALLY_PAID,
      totalAmount: 1000,
      amountPaid: 500,
      isPartialPayment: true,
      partialAmount: 500,
    });
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(invoice as any);
    jest.spyOn(service as any, 'generatePaypalOrder').mockResolvedValue(FRESH_URL);

    const result = await service.getPaypalLink('inv-001');

    expect(result.captureAmount).toBe(500);
    expect(result.remainingBalance).toBe(0);
  });

  // ─── generatePaypalOrder propagates errors ───────────────────────────────────

  it('propagates error from generatePaypalOrder when PayPal API fails', async () => {
    jest.spyOn(service, 'getInvoiceById').mockResolvedValue(makeInvoice() as any);
    jest.spyOn(service as any, 'generatePaypalOrder').mockRejectedValue(
      new Error('Failed to create PayPal order'),
    );

    await expect(service.getPaypalLink('inv-001')).rejects.toThrow('Failed to create PayPal order');
  });
});

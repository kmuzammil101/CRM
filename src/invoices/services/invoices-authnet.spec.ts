import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import * as crypto from 'crypto';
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

// Same axios mock strategy as the PayPal webhook spec: create() returns an
// instance whose post/get are the SAME jest fns as the default export.
jest.mock('axios', () => {
  const post = jest.fn();
  const get = jest.fn();
  const instance = { post, get, defaults: {} };
  return {
    __esModule: true,
    default: { create: jest.fn(() => instance), post, get },
  };
});
const mockedAxios = axios as jest.Mocked<typeof axios>;

const SIGNATURE_KEY = 'AABBCCDDEEFF00112233445566778899'; // hex

/** Builds the real X-ANET-Signature header for a raw body + signature key. */
function sign(raw: string, key = SIGNATURE_KEY): string {
  const mac = crypto
    .createHmac('sha512', Buffer.from(key, 'hex'))
    .update(raw)
    .digest('hex');
  return `sha512=${mac}`;
}

describe('InvoicesService — Authorize.Net (Accept Hosted)', () => {
  let service: InvoicesService;
  let repo: any;
  let gateways: { front: jest.Mock; upsell: jest.Mock };

  const invoiceDoc = (overrides: any = {}) => ({
    _id: { toString: () => 'inv-1' },
    invoiceNumber: 'INV-0001',
    type: 'authorizenet',
    status: InvoiceStatus.UNPAID,
    amountPaid: 0,
    totalAmount: 500,
    currency: 'USD',
    isPartialPayment: false,
    partialAmount: null,
    captureAmount: null,
    authnetPaymentToken: null,
    clientId: 'c1',
    createdBy: 'u1',
    ...overrides,
  });

  async function build(signatureKey?: string) {
    gateways = { front: jest.fn(), upsell: jest.fn() };
    repo = {
      findById: jest.fn().mockResolvedValue(invoiceDoc()),
      findByInvoiceNumber: jest.fn().mockResolvedValue(invoiceDoc()),
      findByPaymentTransactionId: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
      updateIf: jest.fn().mockResolvedValue({ _id: 'inv-1' }),
      touchLastSeen: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        InvoicesService,
        { provide: InvoicesRepository, useValue: repo },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) => {
              const map: Record<string, any> = {
                AUTHNET_MODE: 'sandbox',
                AUTHNET_API_LOGIN_ID: 'login',
                AUTHNET_TRANSACTION_KEY: 'txnkey',
                AUTHNET_SIGNATURE_KEY: signatureKey,
                BACKEND_URL: 'https://api.example.com/crm-backend',
                FRONTEND_URL: 'app.example.com',
              };
              return map[key];
            },
          },
        },
        { provide: TeamsRepository, useValue: {} },
        {
          provide: LeaderboardGateway,
          useValue: { broadcastUpdate: gateways.front },
        },
        {
          provide: UpsellLeaderboardGateway,
          useValue: { broadcastUpdate: gateways.upsell },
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
        { provide: getModelToken(Brand.name), useValue: {} },
        { provide: getModelToken(Merchant.name), useValue: { find: () => ({ select: () => ({ lean: () => ({ exec: async () => [] }) }) }) } },
        { provide: getModelToken(Refund.name), useValue: { distinct: jest.fn().mockResolvedValue([]) } },
        { provide: getModelToken(Chargeback.name), useValue: { distinct: jest.fn().mockResolvedValue([]) } },
        {
          provide: CurrencyService,
          useValue: {
            toUsd: jest.fn(async (amount: number, currency: string) => ({
              currency,
              amountUsd: amount, // USD invoices → 1:1
              fxRate: 1,
            })),
          },
        },
        { provide: TeamMonthsService, useValue: {} },
        { provide: CommissionSplitsRepository, useValue: {} },
      ],
    }).compile();

    service = module.get(InvoicesService);
  }

  /** Routes the single Authorize.Net endpoint by request-body shape. */
  function mockAuthnetApi(opts: {
    token?: string;
    txn?: any;
  } = {}) {
    mockedAxios.post.mockImplementation((_url: string, body: any) => {
      if (body?.getHostedPaymentPageRequest) {
        return Promise.resolve({
          data: {
            token: opts.token ?? 'HOSTED-TOKEN-XYZ',
            messages: { resultCode: 'Ok' },
          },
        });
      }
      if (body?.getTransactionDetailsRequest) {
        return Promise.resolve({
          data: {
            messages: { resultCode: 'Ok' },
            transaction: opts.txn ?? {
              responseCode: '1',
              transactionStatus: 'capturedPendingSettlement',
              authAmount: '500.00',
              order: { invoiceNumber: 'INV-0001' },
            },
          },
        });
      }
      return Promise.resolve({ data: {} });
    });
  }

  afterEach(() => jest.clearAllMocks());

  // ─── Link generation ──────────────────────────────────────────────────────

  it('getAuthnetLink mints a fresh token and returns the hosted pay-page URL', async () => {
    await build();
    mockAuthnetApi({ token: 'FRESH-TOKEN' });

    const res = await service.getAuthnetLink('inv-1');

    expect(res.token).toBe('FRESH-TOKEN');
    expect(res.formUrl).toBe('https://test.authorize.net/payment/payment');
    expect(res.captureAmount).toBe(500);
    // Token persisted on the invoice.
    expect(repo.update).toHaveBeenCalledWith(
      'inv-1',
      expect.objectContaining({ authnetPaymentToken: 'FRESH-TOKEN' }),
    );
  });

  // ─── Webhook signature verification ───────────────────────────────────────

  it('records the payment when the HMAC signature is valid', async () => {
    await build(SIGNATURE_KEY);
    mockAuthnetApi();
    const body = {
      eventType: 'net.authorize.payment.authcapture.created',
      payload: { id: 'TXN-777', invoiceNumber: 'INV-0001', authAmount: 500 },
    };
    const raw = JSON.stringify(body);

    await service.handleAuthnetWebhook(body, raw, sign(raw));

    expect(repo.findByInvoiceNumber).toHaveBeenCalledWith('INV-0001');
    const [, cond, update] = repo.updateIf.mock.calls[0];
    void cond;
    expect(update.$push.paymentHistory).toEqual(
      expect.objectContaining({
        transactionId: 'TXN-777',
        amount: 500,
        amountUsd: 500,
        provider: 'authorizenet',
      }),
    );
    expect(update.authnetTransactionId).toBe('TXN-777');
    expect(gateways.front).toHaveBeenCalled();
    expect(gateways.upsell).toHaveBeenCalled();
  });

  it('rejects the webhook when the HMAC signature is wrong', async () => {
    await build(SIGNATURE_KEY);
    mockAuthnetApi();
    const body = {
      eventType: 'net.authorize.payment.authcapture.created',
      payload: { id: 'TXN-777', invoiceNumber: 'INV-0001', authAmount: 500 },
    };
    const raw = JSON.stringify(body);

    await service.handleAuthnetWebhook(body, raw, 'sha512=deadbeef');

    expect(repo.findByInvoiceNumber).not.toHaveBeenCalled();
    expect(repo.updateIf).not.toHaveBeenCalled();
  });

  it('fail-safe: with NO signature key configured, verification is skipped and the payment records', async () => {
    await build(undefined); // key not set yet
    mockAuthnetApi();
    const body = {
      eventType: 'net.authorize.payment.authcapture.created',
      payload: { id: 'TXN-888', invoiceNumber: 'INV-0001', authAmount: 500 },
    };
    const raw = JSON.stringify(body);

    await service.handleAuthnetWebhook(body, raw, undefined);

    expect(repo.updateIf).toHaveBeenCalled();
  });

  it('ignores non-capture event types', async () => {
    await build(SIGNATURE_KEY);
    mockAuthnetApi();
    const body = {
      eventType: 'net.authorize.customer.created',
      payload: { id: 'X' },
    };
    const raw = JSON.stringify(body);

    await service.handleAuthnetWebhook(body, raw, sign(raw));

    expect(repo.findByInvoiceNumber).not.toHaveBeenCalled();
    expect(repo.updateIf).not.toHaveBeenCalled();
  });

  // ─── Idempotency ──────────────────────────────────────────────────────────

  it('is idempotent — a duplicate transaction id is skipped', async () => {
    await build(SIGNATURE_KEY);
    mockAuthnetApi();
    repo.findByPaymentTransactionId.mockResolvedValue({ _id: 'inv-1' }); // already recorded
    const body = {
      eventType: 'net.authorize.payment.authcapture.created',
      payload: { id: 'TXN-777', invoiceNumber: 'INV-0001', authAmount: 500 },
    };
    const raw = JSON.stringify(body);

    await service.handleAuthnetWebhook(body, raw, sign(raw));

    expect(repo.updateIf).not.toHaveBeenCalled(); // no double count
  });

  // ─── Return-URL fast path ─────────────────────────────────────────────────

  it('handleAuthnetConfirm with a transId verifies and records synchronously', async () => {
    await build();
    mockAuthnetApi();

    const res = await service.handleAuthnetConfirm('inv-1', 'TXN-999');

    expect(res.success).toBe(true);
    expect(repo.updateIf).toHaveBeenCalled();
  });

  it('handleAuthnetConfirm without a transId defers to the webhook (no record)', async () => {
    await build();
    mockAuthnetApi();

    const res = await service.handleAuthnetConfirm('inv-1', undefined);

    expect(res.success).toBe(false);
    expect(repo.updateIf).not.toHaveBeenCalled();
  });
});

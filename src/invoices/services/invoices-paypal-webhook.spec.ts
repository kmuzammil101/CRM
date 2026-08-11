import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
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

// The service calls PayPal through the shared `externalHttp` instance
// (axios.create()), so the mock makes create() return an instance whose
// post/get are the SAME jest fns as the default export — that way the existing
// `mockedAxios.post.mockImplementation(...)` controls the instance too.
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

const TOKEN_URL = '/v1/oauth2/token';
const VERIFY_URL = '/v1/notifications/verify-webhook-signature';

const VALID_HEADERS = {
  'paypal-transmission-id': 'tid',
  'paypal-transmission-sig': 'sig',
  'paypal-transmission-time': 'time',
  'paypal-cert-url': 'https://paypal.com/cert',
  'paypal-auth-algo': 'SHA256withRSA',
};

// A failure event so a verified webhook does something observable (mark FAILED)
// without needing to mock the capture flow.
const DENIED_EVENT = {
  event_type: 'PAYMENT.CAPTURE.DENIED',
  resource: { id: 'ORDER-123' },
};

describe('InvoicesService.handlePaypalWebhook signature verification', () => {
  let service: InvoicesService;
  let repo: { findByPaypalOrderId: jest.Mock; update: jest.Mock };

  function build(webhookId?: string) {
    repo = {
      findByPaypalOrderId: jest
        .fn()
        .mockResolvedValue({ _id: { toString: () => 'inv-1' } }),
      update: jest.fn().mockResolvedValue({}),
    };

    return Test.createTestingModule({
      providers: [
        InvoicesService,
        { provide: InvoicesRepository, useValue: repo },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) => {
              if (key === 'PAYPAL_CLIENT_ID') return 'cid';
              if (key === 'PAYPAL_SECRET_KEY') return 'secret';
              if (key === 'PAYPAL_MODE') return 'sandbox';
              if (key === 'PAYPAL_WEBHOOK_ID') return webhookId;
              return undefined;
            },
          },
        },
        { provide: TeamsRepository, useValue: {} },
        { provide: LeaderboardGateway, useValue: { broadcastUpdate: jest.fn() } },
        {
          provide: UpsellLeaderboardGateway,
          useValue: { broadcastUpdate: jest.fn() },
        },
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
        { provide: CurrencyService, useValue: {} },
      ],
    }).compile();
  }

  /** Routes axios.post by URL: oauth token, then verification status. */
  function mockAxios(verificationStatus: string) {
    mockedAxios.post.mockImplementation((url: string) => {
      if (url.includes(TOKEN_URL)) {
        return Promise.resolve({ data: { access_token: 'tok' } });
      }
      if (url.includes(VERIFY_URL)) {
        return Promise.resolve({
          data: { verification_status: verificationStatus },
        });
      }
      return Promise.resolve({ data: {} });
    });
  }

  afterEach(() => jest.clearAllMocks());

  it('processes the event when PayPal verifies the signature as SUCCESS', async () => {
    const module: TestingModule = await build('WEBHOOK-ID');
    service = module.get(InvoicesService);
    mockAxios('SUCCESS');

    await service.handlePaypalWebhook(DENIED_EVENT, VALID_HEADERS);

    expect(repo.findByPaypalOrderId).toHaveBeenCalledWith('ORDER-123');
    expect(repo.update).toHaveBeenCalledWith('inv-1', {
      status: InvoiceStatus.FAILED,
    });
  });

  it('discards the event when verification returns FAILURE', async () => {
    const module: TestingModule = await build('WEBHOOK-ID');
    service = module.get(InvoicesService);
    mockAxios('FAILURE');

    await service.handlePaypalWebhook(DENIED_EVENT, VALID_HEADERS);

    expect(repo.findByPaypalOrderId).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('discards the event when signature headers are missing', async () => {
    const module: TestingModule = await build('WEBHOOK-ID');
    service = module.get(InvoicesService);
    mockAxios('SUCCESS');

    await service.handlePaypalWebhook(DENIED_EVENT, {});

    // Never even calls PayPal verify, and never processes.
    expect(repo.findByPaypalOrderId).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('skips verification (fail-safe) when PAYPAL_WEBHOOK_ID is not configured', async () => {
    const module: TestingModule = await build(undefined);
    service = module.get(InvoicesService);
    mockAxios('FAILURE'); // would fail if it were checked

    await service.handlePaypalWebhook(DENIED_EVENT, {});

    // Processes anyway because verification is skipped.
    expect(repo.findByPaypalOrderId).toHaveBeenCalledWith('ORDER-123');
    expect(repo.update).toHaveBeenCalledWith('inv-1', {
      status: InvoiceStatus.FAILED,
    });
    // And it never hit the verify endpoint.
    const verifyCalls = mockedAxios.post.mock.calls.filter((c) =>
      String(c[0]).includes(VERIFY_URL),
    );
    expect(verifyCalls).toHaveLength(0);
  });
});

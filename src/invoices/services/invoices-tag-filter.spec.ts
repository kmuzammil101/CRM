import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Types } from 'mongoose';
import { InvoicesService } from './invoices.service';
import { InvoicesRepository } from '../repositories/invoices.repository';
import { Client } from '../../clients/schemas/client.schema';
import { User, JobRole } from '../../users/schemas/user.schema';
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
 * Verifies the `?tag=` category filter on GET /invoices resolves to the right
 * invoice query: frontsell/upsell → creators with that job; refund/chargeback →
 * invoices referenced by those collections. Each is a single indexed `distinct`,
 * combined via $and so it never clobbers other filters (userId / _id).
 */
describe('InvoicesService.getAllInvoices — tag filter', () => {
  let service: InvoicesService;
  let findAll: jest.Mock;
  let userDistinct: jest.Mock;
  let refundDistinct: jest.Mock;
  let chargebackDistinct: jest.Mock;

  const A = new Types.ObjectId();
  const B = new Types.ObjectId();

  beforeEach(async () => {
    findAll = jest.fn().mockResolvedValue({ data: [], total: 0 });
    userDistinct = jest.fn().mockResolvedValue([A, B]);
    refundDistinct = jest.fn().mockResolvedValue([A]);
    chargebackDistinct = jest.fn().mockResolvedValue([B]);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        InvoicesService,
        { provide: InvoicesRepository, useValue: { findAll } },
        { provide: ConfigService, useValue: { get: () => undefined } },
        { provide: TeamsRepository, useValue: {} },
        { provide: LeaderboardGateway, useValue: {} },
        { provide: UpsellLeaderboardGateway, useValue: {} },
        { provide: LeadsRepository, useValue: {} },
        { provide: NotificationsService, useValue: {} },
        { provide: getModelToken(Client.name), useValue: { find: jest.fn() } },
        { provide: getModelToken(User.name), useValue: { distinct: userDistinct } },
        { provide: getModelToken(Brand.name), useValue: {} },
        { provide: getModelToken(Merchant.name), useValue: { find: () => ({ select: () => ({ lean: () => ({ exec: async () => [] }) }) }) } },
        { provide: getModelToken(Refund.name), useValue: { distinct: refundDistinct } },
        { provide: getModelToken(Chargeback.name), useValue: { distinct: chargebackDistinct } },
        { provide: getModelToken(PaymentLog.name), useValue: { create: jest.fn() } },
        { provide: TeamMonthsService, useValue: {} },
        { provide: CommissionSplitsRepository, useValue: {} },
        { provide: CurrencyService, useValue: {} },
      ],
    }).compile();

    service = module.get<InvoicesService>(InvoicesService);
  });

  const queryOf = () => findAll.mock.calls[0][0];

  it('frontsell → filters by creators whose job is frontsell', async () => {
    await service.getAllInvoices(undefined, undefined, undefined, 1, 10, {
      tag: 'frontsell',
    });
    expect(userDistinct).toHaveBeenCalledWith('_id', {
      job: JobRole.FRONTSELL,
      isDeleted: false,
    });
    expect(queryOf().$and).toEqual([{ createdBy: { $in: [A, B] } }]);
  });

  it('upsell → filters by creators whose job is upsell', async () => {
    await service.getAllInvoices(undefined, undefined, undefined, 1, 10, {
      tag: 'upsell',
    });
    expect(userDistinct).toHaveBeenCalledWith('_id', {
      job: JobRole.UPSELL,
      isDeleted: false,
    });
    expect(refundDistinct).not.toHaveBeenCalled();
  });

  it('refund → filters to invoices referenced by non-deleted refunds', async () => {
    await service.getAllInvoices(undefined, undefined, undefined, 1, 10, {
      tag: 'refund',
    });
    expect(refundDistinct).toHaveBeenCalledWith('invoiceId', {
      isDeleted: false,
    });
    expect(queryOf().$and).toEqual([{ _id: { $in: [A] } }]);
  });

  it('chargeback → filters to invoices referenced by non-deleted chargebacks (invoiceId set)', async () => {
    await service.getAllInvoices(undefined, undefined, undefined, 1, 10, {
      tag: 'chargeback',
    });
    expect(chargebackDistinct).toHaveBeenCalledWith('invoiceId', {
      isDeleted: false,
      invoiceId: { $ne: null },
    });
    expect(queryOf().$and).toEqual([{ _id: { $in: [B] } }]);
  });

  it('tag combines with userId via $and without clobbering createdBy', async () => {
    const userId = new Types.ObjectId().toString();
    await service.getAllInvoices(undefined, undefined, undefined, 1, 10, {
      tag: 'frontsell',
      userId,
    });
    const q = queryOf();
    // The userId still applies its own createdBy clause…
    expect(q.createdBy).toEqual({ $in: [userId, new Types.ObjectId(userId)] });
    // …and the tag's creator set is ANDed on top, not overwriting it.
    expect(q.$and).toEqual([{ createdBy: { $in: [A, B] } }]);
  });

  it('rejects an unknown tag', async () => {
    await expect(
      service.getAllInvoices(undefined, undefined, undefined, 1, 10, {
        tag: 'bogus',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(findAll).not.toHaveBeenCalled();
  });

  it('no tag → no distinct lookups, no $and', async () => {
    await service.getAllInvoices(undefined, undefined, undefined, 1, 10, {});
    expect(userDistinct).not.toHaveBeenCalled();
    expect(refundDistinct).not.toHaveBeenCalled();
    expect(queryOf().$and).toBeUndefined();
  });
});

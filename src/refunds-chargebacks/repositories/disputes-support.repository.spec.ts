import { ForbiddenException } from '@nestjs/common';
import {
  DisputesSupportRepository,
  monthRangeUtc,
  attachClientName,
} from './disputes-support.repository';
import { UserRole } from '../../users/schemas/user.schema';

describe('attachClientName', () => {
  it('resolves the client name from a chargeback’s direct clientId', () => {
    const out = attachClientName({
      _id: '1',
      clientId: { firstName: 'Enueshike', lastName: 'Peter', email: 'p@x.com' },
    });
    expect(out.clientName).toBe('Enueshike Peter');
    expect(out.client).toEqual({
      firstName: 'Enueshike',
      lastName: 'Peter',
      email: 'p@x.com',
    });
  });

  it('falls back to the invoice’s client (refunds / invoice-targeted)', () => {
    const out = attachClientName({
      _id: '2',
      clientId: null,
      invoiceId: {
        invoiceNumber: 'INV-0001',
        clientId: { firstName: 'Jane', lastName: 'Doe', email: 'j@x.com' },
      },
    });
    expect(out.clientName).toBe('Jane Doe');
    expect(out.client.email).toBe('j@x.com');
  });

  it('prefers the direct clientId over the invoice client', () => {
    const out = attachClientName({
      clientId: { firstName: 'Direct', lastName: 'Client' },
      invoiceId: { clientId: { firstName: 'Invoice', lastName: 'Client' } },
    });
    expect(out.clientName).toBe('Direct Client');
  });

  it('returns null client/clientName when nothing is populated', () => {
    const out = attachClientName({ _id: '3', invoiceId: 'rawObjectId' });
    expect(out.client).toBeNull();
    expect(out.clientName).toBeNull();
  });

  it('unwraps a Mongoose doc via toObject()', () => {
    const doc = {
      toObject: () => ({
        _id: '4',
        clientId: { firstName: 'Doc', lastName: 'User' },
      }),
    };
    const out = attachClientName(doc);
    expect(out.clientName).toBe('Doc User');
  });
});

const LEAD = 'a'.repeat(24);
const MEMBER = 'b'.repeat(24);
const USER_ID = 'c'.repeat(24);
const OTHER = 'd'.repeat(24);

function build() {
  const invoiceModel = {
    distinct: jest.fn().mockResolvedValue([]),
  } as any;
  const userModel = {} as any;
  const clientModel = {} as any;
  const teamsRepository = {
    findByTeamLead: jest.fn(),
  } as any;
  const repo = new DisputesSupportRepository(
    invoiceModel,
    userModel,
    clientModel,
    teamsRepository,
  );
  return { repo, invoiceModel, teamsRepository };
}

describe('monthRangeUtc', () => {
  it('returns the UTC [start, end] for a valid YYYY-MM', () => {
    const r = monthRangeUtc('2026-06')!;
    expect(r.start.toISOString()).toBe('2026-06-01T00:00:00.000Z');
    expect(r.end.toISOString()).toBe('2026-06-30T23:59:59.999Z');
  });

  it('returns null for missing or malformed input', () => {
    expect(monthRangeUtc(undefined)).toBeNull();
    expect(monthRangeUtc('2026-13')).toBeNull();
    expect(monthRangeUtc('June')).toBeNull();
  });
});

describe('buildScopeFilter', () => {
  it('returns null (see-all) for unscoped roles', async () => {
    const { repo } = build();
    for (const role of [
      UserRole.ADMIN,
      UserRole.SUB_ADMIN,
      UserRole.BILLING,
      UserRole.MANAGEMENT,
    ]) {
      expect(await repo.buildScopeFilter({ _id: USER_ID, role })).toBeNull();
    }
  });

  it('scopes a USER to just their own sales + deductions', async () => {
    const { repo, invoiceModel, teamsRepository } = build();
    invoiceModel.distinct.mockResolvedValue([]);

    const filter = await repo.buildScopeFilter({
      _id: USER_ID,
      role: UserRole.USER,
    });

    expect(teamsRepository.findByTeamLead).not.toHaveBeenCalled();
    // Only the user's own id feeds the creator/deduction match.
    expect(invoiceModel.distinct).toHaveBeenCalledWith(
      '_id',
      expect.objectContaining({ createdBy: { $in: expect.any(Array) } }),
    );
    const createdByIn = invoiceModel.distinct.mock.calls[0][1].createdBy.$in;
    expect(createdByIn).toHaveLength(1);
    expect(createdByIn[0].toString()).toBe(USER_ID);
    expect(filter!.$or).toHaveLength(3);
  });

  it("scopes a TEAMLEAD to their whole team + themselves", async () => {
    const { repo, invoiceModel, teamsRepository } = build();
    teamsRepository.findByTeamLead.mockResolvedValue({
      users: [{ _id: MEMBER }, { _id: LEAD }],
    });
    invoiceModel.distinct.mockResolvedValue([]);

    await repo.buildScopeFilter({ _id: LEAD, role: UserRole.TEAMLEAD });

    const createdByIn = invoiceModel.distinct.mock.calls[0][1].createdBy.$in.map(
      (o: any) => o.toString(),
    );
    // Lead + member, de-duplicated (lead appears in both self and members).
    expect(new Set(createdByIn)).toEqual(new Set([LEAD, MEMBER]));
  });
});

describe('assertDisputeAccess', () => {
  it('always allows unscoped roles', async () => {
    const { repo } = build();
    await expect(
      repo.assertDisputeAccess(
        { invoiceId: { createdBy: OTHER } },
        { _id: USER_ID, role: UserRole.ADMIN },
      ),
    ).resolves.toBeUndefined();
  });

  it('allows a USER to view a dispute on their own sale', async () => {
    const { repo } = build();
    await expect(
      repo.assertDisputeAccess(
        { invoiceId: { createdBy: USER_ID } },
        { _id: USER_ID, role: UserRole.USER },
      ),
    ).resolves.toBeUndefined();
  });

  it('allows a USER when they were a deduction rep', async () => {
    const { repo } = build();
    await expect(
      repo.assertDisputeAccess(
        { invoiceId: { createdBy: OTHER }, deduction: { repB: { _id: USER_ID } } },
        { _id: USER_ID, role: UserRole.USER },
      ),
    ).resolves.toBeUndefined();
  });

  it("throws for a USER viewing someone else's dispute", async () => {
    const { repo } = build();
    await expect(
      repo.assertDisputeAccess(
        { invoiceId: { createdBy: OTHER }, deduction: { repA: OTHER } },
        { _id: USER_ID, role: UserRole.USER },
      ),
    ).rejects.toThrow(ForbiddenException);
  });
});

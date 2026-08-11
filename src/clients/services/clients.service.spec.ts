import { Test, TestingModule } from '@nestjs/testing';
import { ClientsService } from './clients.service';
import { ClientsRepository } from '../repositories/clients.repository';
import { TeamsRepository } from '../../teams/repositories/teams.repository';
import { TeamMonthsRepository } from '../../team-months/repositories/team-months.repository';
import { Types } from 'mongoose';

describe('ClientsService', () => {
  let service: ClientsService;
  let repository: ClientsRepository;

  const mockClientsRepository = {
    findAll: jest.fn().mockResolvedValue({
      data: {
        map: jest.fn().mockReturnValue([]),
      },
      total: 0,
    }),
    findByEmail: jest.fn().mockResolvedValue(null),
    create: jest.fn().mockImplementation((data) => Promise.resolve(data)),
    update: jest.fn().mockImplementation((id, data) =>
      Promise.resolve({ _id: id, ...data }),
    ),
    getRevenueStats: jest.fn().mockResolvedValue(new Map()),
    findClientIdsByMembers: jest.fn().mockResolvedValue([]),
    getNewAccountClientIds: jest.fn().mockResolvedValue([]),
    sumInvoiceTotalsForClients: jest
      .fn()
      .mockResolvedValue({ paid: 0, total: 0 }),
  };

  const mockTeamsRepository = {
    findByTeamLead: jest.fn().mockResolvedValue({ users: [] }),
    findById: jest.fn().mockResolvedValue({ assignTeamLead: null, users: [] }),
  };

  const mockTeamMonthsRepository = {
    findByTeamAndLabel: jest.fn().mockResolvedValue(null),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ClientsService,
        {
          provide: ClientsRepository,
          useValue: mockClientsRepository,
        },
        {
          provide: TeamsRepository,
          useValue: mockTeamsRepository,
        },
        {
          provide: TeamMonthsRepository,
          useValue: mockTeamMonthsRepository,
        },
      ],
    }).compile();

    service = module.get<ClientsService>(ClientsService);
    repository = module.get<ClientsRepository>(ClientsRepository);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('findAll', () => {
    it('matches the brand as primary brandId OR inside brandIds', async () => {
      const brandIdStr = '664f1a2b3c4d5e6f7a8b9c0d';
      await service.findAll(undefined, undefined, undefined, brandIdStr, 1, 10);

      const [query] = (repository.findAll as jest.Mock).mock.calls.at(-1)!;
      const ids = [brandIdStr, new Types.ObjectId(brandIdStr)];
      expect(query.$and).toContainEqual({
        $or: [{ brandId: { $in: ids } }, { brandIds: { $in: ids } }],
      });
    });

    it('builds a full-name $or search matching first+last name across fields', async () => {
      await service.findAll(
        undefined,
        undefined,
        undefined,
        undefined,
        1,
        10,
        'Enueshike Peter',
      );

      const [query] = (repository.findAll as jest.Mock).mock.calls.at(-1)!;
      const searchOr = query.$and[0].$or;
      expect(searchOr).toHaveLength(4);

      // Spaces become `.*` so it spans the concatenated "First Last".
      const rx = searchOr[0].firstName as RegExp;
      expect(rx).toBeInstanceOf(RegExp);
      expect(rx.source).toBe('Enueshike.*Peter');
      expect(rx.flags).toContain('i');
      expect('Enueshike Peter').toMatch(rx);

      // Concatenated-name branch uses $expr/$regexMatch on firstName + lastName.
      const exprBranch = searchOr[3];
      expect(exprBranch.$expr.$regexMatch.input).toEqual({
        $concat: ['$firstName', ' ', '$lastName'],
      });
    });

    it('escapes regex metacharacters in the search term', async () => {
      await service.findAll(
        undefined,
        undefined,
        undefined,
        undefined,
        1,
        10,
        'a.b(c)',
      );

      const [query] = (repository.findAll as jest.Mock).mock.calls.at(-1)!;
      const rx = query.$and[0].$or[0].firstName as RegExp;
      expect(rx.source).toBe('a\\.b\\(c\\)');
    });

    it('ignores blank/whitespace-only search terms', async () => {
      await service.findAll(
        undefined,
        undefined,
        undefined,
        undefined,
        1,
        10,
        '   ',
      );

      const [query] = (repository.findAll as jest.Mock).mock.calls.at(-1)!;
      expect(query.$and).toBeUndefined();
      expect(query.$or).toBeUndefined();
    });
  });

  describe('findMyClients', () => {
    it('scopes to clients I created OR are assigned to me, and applies the search $or', async () => {
      const uid = '664f1a2b3c4d5e6f7a8b9c0d';
      await service.findMyClients(uid, 1, 10, 'Peter');

      const [query] = (repository.findAll as jest.Mock).mock.calls.at(-1)!;
      // Visibility: userId (creator) OR assignedTo (handed to me)
      const visibility = query.$and[0].$or;
      expect(visibility).toHaveLength(2);
      expect(visibility[0].userId.toString()).toBe(uid);
      expect(visibility[1].assignedTo.toString()).toBe(uid);
      // Search is combined via $and so it doesn't clobber the visibility $or
      const searchOr = query.$and[1].$or;
      expect(searchOr).toHaveLength(4);
      expect((searchOr[0].firstName as RegExp).source).toBe('Peter');
    });
  });

  describe('getTeamClients', () => {
    it('scopes to created-by-team OR assigned-to-team, and applies the search $or', async () => {
      const tlId = '664f1a2b3c4d5e6f7a8b9c0d';
      await service.getTeamClients(tlId, 1, 10, 'Enueshike Peter');

      const [query] = (repository.findAll as jest.Mock).mock.calls.at(-1)!;
      // Visibility: creator (userId) OR assignee (assignedTo) in the team
      const visibility = query.$and[0].$or;
      expect(visibility[0].userId.$in).toBeDefined();
      expect(visibility[1].assignedTo.$in).toBeDefined();
      // Search combined via $and so it doesn't clobber the visibility $or
      const searchOr = query.$and[1].$or;
      expect(searchOr).toHaveLength(4);
      expect((searchOr[0].firstName as RegExp).source).toBe('Enueshike.*Peter');
    });
  });

  describe('getAccountStats', () => {
    it('calendar month (no team) — counts new accounts and sums paid/remaining', async () => {
      (repository.getNewAccountClientIds as jest.Mock).mockResolvedValueOnce([
        'c1',
        'c2',
        'c3',
        'c4',
      ]);
      (repository.sumInvoiceTotalsForClients as jest.Mock).mockResolvedValueOnce({
        paid: 5791,
        total: 9850,
      });

      const res = await service.getAccountStats({ month: 7, year: 2026 });

      expect(res.newAccounts).toBe(4);
      expect(res.accountsValue).toBe(5791);
      expect(res.remainingPayments).toBe(9850 - 5791);
      expect(res.period.type).toBe('calendar');
      expect(res.period.label).toBe('2026-07');

      const [start, end, filter] = (
        repository.getNewAccountClientIds as jest.Mock
      ).mock.calls.at(-1)!;
      expect(start.toISOString()).toBe('2026-07-01T00:00:00.000Z');
      expect(end.toISOString()).toBe('2026-07-31T23:59:59.999Z');
      expect(filter).toBeNull(); // All Teams → no client scoping
    });

    it('uses the Team-Month period when teamId + label match', async () => {
      (
        mockTeamMonthsRepository.findByTeamAndLabel as jest.Mock
      ).mockResolvedValueOnce({
        startDate: new Date('2026-05-01T00:00:00.000Z'),
        endDate: new Date('2026-06-10T23:59:59.999Z'),
      });

      const res = await service.getAccountStats({
        teamId: '664f1a2b3c4d5e6f7a8b9c0d',
        month: 5,
        year: 2026,
      });

      expect(res.period.type).toBe('team-month');
      const [start, end] = (
        repository.getNewAccountClientIds as jest.Mock
      ).mock.calls.at(-1)!;
      expect(start.toISOString()).toBe('2026-05-01T00:00:00.000Z');
      expect(end.toISOString()).toBe('2026-06-10T23:59:59.999Z');
    });
  });

  describe('create (multi-brand)', () => {
    const ABC = '664f1a2b3c4d5e6f7a8b9c0a';
    const XYZ = '664f1a2b3c4d5e6f7a8b9c0b';
    const dto = {
      firstName: 'Enueshike',
      lastName: 'Peter',
      email: 'peter@example.com',
      phone: '123',
      brandId: XYZ,
    };

    afterEach(() => {
      (repository.findByEmail as jest.Mock).mockResolvedValue(null);
    });

    it('creates a fresh client seeding brandIds with the single brand', async () => {
      (repository.findByEmail as jest.Mock).mockResolvedValue(null);

      await service.create({ ...dto, brandId: ABC }, 'user-1');

      const [payload] = (repository.create as jest.Mock).mock.calls.at(-1)!;
      expect(payload.brandId).toBe(ABC);
      expect(payload.brandIds).toEqual([ABC]);
      expect(repository.update).not.toHaveBeenCalled();
    });

    it('adds the new brand to an existing client (same email) instead of erroring', async () => {
      (repository.findByEmail as jest.Mock).mockResolvedValue({
        _id: 'client-1',
        brandId: ABC,
        brandIds: [ABC],
      });

      await service.create(dto, 'user-1'); // dto.brandId === XYZ

      expect(repository.create).not.toHaveBeenCalled();
      const [id, patch] = (repository.update as jest.Mock).mock.calls.at(-1)!;
      expect(id).toBe('client-1');
      const ids = patch.brandIds.map((b: any) => b.toString());
      expect(ids).toContain(ABC);
      expect(ids).toContain(XYZ);
      expect(ids).toHaveLength(2);
    });

    it('is idempotent when the same brand is added again', async () => {
      (repository.findByEmail as jest.Mock).mockResolvedValue({
        _id: 'client-1',
        brandId: ABC,
        brandIds: [ABC],
      });

      await service.create({ ...dto, brandId: ABC }, 'user-1');

      const [, patch] = (repository.update as jest.Mock).mock.calls.at(-1)!;
      expect(patch.brandIds.map((b: any) => b.toString())).toEqual([ABC]);
    });

    it('folds a legacy primary brandId into brandIds when it had none', async () => {
      (repository.findByEmail as jest.Mock).mockResolvedValue({
        _id: 'legacy-1',
        brandId: ABC,
        brandIds: [], // legacy client created before multi-brand
      });

      await service.create(dto, 'user-1'); // adds XYZ

      const [, patch] = (repository.update as jest.Mock).mock.calls.at(-1)!;
      const ids = patch.brandIds.map((b: any) => b.toString());
      expect(ids).toContain(ABC);
      expect(ids).toContain(XYZ);
    });
  });
});

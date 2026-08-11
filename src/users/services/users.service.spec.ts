import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { UsersService } from './users.service';
import { UsersRepository } from '../repositories/users.repository';
import { InvoicesRepository } from '../../invoices/repositories/invoices.repository';
import { Team } from '../../teams/schemas/team.schema';
import { FirebaseService } from '../../firebase/firebase.service';

/**
 * Focused on the /admin/users list (findAll) N+1 fix: it must batch teams and
 * revenue into ONE call each (not one-per-user) while producing the same
 * per-user `teams` + achievement fields.
 */
describe('UsersService.findAll (batched enrichment)', () => {
  const uA = new Types.ObjectId();
  const uB = new Types.ObjectId();
  const teamId = new Types.ObjectId();

  const withTarget = (id: Types.ObjectId, amount: number) => ({
    _id: id,
    name: 'X',
    // toObject() so the service's `.map(d => d.toObject())` works.
    toObject() {
      return {
        _id: id,
        name: 'X',
        target: {
          amount,
          fromDate: new Date('2026-05-01'),
          toDate: new Date('2026-05-31'),
        },
      };
    },
  });

  const noTarget = (id: Types.ObjectId) => ({
    _id: id,
    toObject() {
      return { _id: id, name: 'Y' };
    },
  });

  let service: UsersService;
  const usersRepository = {
    findAll: jest.fn(),
  };
  const invoicesRepository = {
    getTotalPaidByUsersInRanges: jest.fn(),
  };
  // Mongoose Team model: only `.find().select().exec()` is used here.
  const execMock = jest.fn();
  const teamModel = {
    find: jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({ exec: execMock }),
    }),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UsersService,
        { provide: UsersRepository, useValue: usersRepository },
        { provide: InvoicesRepository, useValue: invoicesRepository },
        { provide: getModelToken(Team.name), useValue: teamModel },
        { provide: FirebaseService, useValue: {} },
      ],
    }).compile();
    service = module.get<UsersService>(UsersService);
  });

  it('batches teams + revenue into one call each and maps them per user', async () => {
    usersRepository.findAll.mockResolvedValue({
      data: [withTarget(uA, 1000), noTarget(uB)],
      total: 2,
    });
    // uA leads a team; uB is a member of the same team.
    execMock.mockResolvedValue([
      { _id: teamId, teamName: 'Alpha', users: [uB], assignTeamLead: uA },
    ]);
    invoicesRepository.getTotalPaidByUsersInRanges.mockResolvedValue(
      new Map([[uA.toString(), 500]]),
    );

    const res = await service.findAll(undefined, 1, 10);

    // ONE teams query, ONE revenue aggregation — not per-user.
    expect(teamModel.find).toHaveBeenCalledTimes(1);
    expect(
      invoicesRepository.getTotalPaidByUsersInRanges,
    ).toHaveBeenCalledTimes(1);

    // Only users WITH a target are sent to the revenue batch.
    const [entries] =
      invoicesRepository.getTotalPaidByUsersInRanges.mock.calls[0];
    expect(entries).toHaveLength(1);
    expect(entries[0].userId).toBe(uA.toString());

    const [userA, userB] = res.data;
    // uA: leads Alpha, achieved 500/1000 = 50%.
    expect(userA.teams).toEqual([{ _id: teamId, teamName: 'Alpha' }]);
    expect(userA.achievedAmount).toBe(500);
    expect(userA.achievedTarget).toBe(false);
    expect(userA.achievedPercentage).toBe(50);
    // uB: member of Alpha, no target → zeros.
    expect(userB.teams).toEqual([{ _id: teamId, teamName: 'Alpha' }]);
    expect(userB.achievedAmount).toBe(0);
    expect(userB.achievedTarget).toBe(false);
    expect(userB.achievedPercentage).toBe(0);
  });

  it('caps achievedPercentage at 100 when over target', async () => {
    usersRepository.findAll.mockResolvedValue({
      data: [withTarget(uA, 1000)],
      total: 1,
    });
    execMock.mockResolvedValue([]);
    invoicesRepository.getTotalPaidByUsersInRanges.mockResolvedValue(
      new Map([[uA.toString(), 5000]]),
    );

    const res = await service.findAll(undefined, 1, 10);
    expect(res.data[0].achievedPercentage).toBe(100);
    expect(res.data[0].achievedTarget).toBe(true);
    expect(res.data[0].teams).toEqual([]);
  });
});

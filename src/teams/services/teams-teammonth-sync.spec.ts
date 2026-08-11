import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';
import { TeamsService } from './teams.service';
import { UserRole } from '../../users/schemas/user.schema';

/**
 * Verifies that editing a team keeps its currently OPEN TeamMonth in sync:
 * team target + per-user targets flow into the open month, dropped members are
 * kept (removal only bites next month), target-only edits are rejected, and a
 * team with no open month is left untouched.
 */
describe('TeamsService → open TeamMonth sync', () => {
  const A = new Types.ObjectId().toString();
  const B = new Types.ObjectId().toString();
  const C = new Types.ObjectId().toString();

  const build = (
    openMonth: any,
    revenueRows: { userId: string; revenue: number }[] = [],
  ) => {
    const team = {
      _id: 'team1',
      target: 200,
      assignTeamLead: { _id: 'lead1' },
    };

    const teamsRepository = {
      findById: jest.fn().mockResolvedValue(team),
      findAll: jest.fn().mockResolvedValue({ data: [], total: 0 }),
      update: jest.fn().mockResolvedValue(team),
      addMember: jest.fn().mockResolvedValue(team),
      removeMember: jest.fn().mockResolvedValue(team),
    };

    const usersService = {
      findById: jest.fn().mockImplementation((id: string) =>
        Promise.resolve({ _id: { toString: () => id }, role: UserRole.USER }),
      ),
      bulkUpdateTargets: jest.fn().mockResolvedValue(undefined),
      updateUser: jest.fn().mockResolvedValue(undefined),
    };

    const teamMonthsRepository = {
      findOpenByTeam: jest.fn().mockResolvedValue(openMonth),
      update: jest.fn().mockResolvedValue(undefined),
      // Revenue-in-window lookup used by the drop rule.
      getRevenueByUsersInRange: jest.fn().mockResolvedValue(revenueRows),
    };

    const service = new TeamsService(
      teamsRepository as any,
      usersService as any,
      teamMonthsRepository as any,
    );
    return { service, teamsRepository, teamMonthsRepository, usersService };
  };

  const openWith = (userTargets: { userId: string; amount: number }[]) => ({
    _id: 'tm1',
    teamTarget: 200,
    userTargets: userTargets.map((t) => ({
      userId: new Types.ObjectId(t.userId),
      amount: t.amount,
    })),
  });

  it('pushes new team target + user targets into the open month', async () => {
    const { service, teamMonthsRepository } = build(
      openWith([
        { userId: A, amount: 100 },
        { userId: B, amount: 100 },
      ]),
    );

    await service.update('team1', {
      target: 300,
      users: [
        { userId: A, amount: 200, fromDate: new Date(), toDate: new Date() },
        { userId: B, amount: 100, fromDate: new Date(), toDate: new Date() },
      ],
    } as any);

    expect(teamMonthsRepository.update).toHaveBeenCalledTimes(1);
    const [id, patch] = teamMonthsRepository.update.mock.calls[0];
    expect(id).toBe('tm1');
    expect(patch.teamTarget).toBe(300);
    const amounts = patch.userTargets.map((t: any) => [
      t.userId.toString(),
      t.amount,
    ]);
    expect(amounts).toEqual([
      [A, 200],
      [B, 100],
    ]);
  });

  it('keeps a dropped member WITH revenue, target zeroed', async () => {
    // B is dropped but already earned 1000 this month → kept at target 0.
    const { service, teamMonthsRepository } = build(
      openWith([
        { userId: A, amount: 100 },
        { userId: B, amount: 100 },
      ]),
      [{ userId: B, revenue: 1000 }],
    );

    await service.update('team1', {
      users: [
        { userId: A, amount: 150, fromDate: new Date(), toDate: new Date() },
        { userId: C, amount: 50, fromDate: new Date(), toDate: new Date() },
      ],
    } as any);

    const patch = teamMonthsRepository.update.mock.calls[0][1];
    const map = new Map(
      patch.userTargets.map((t: any) => [t.userId.toString(), t.amount]),
    );
    expect(map.get(A)).toBe(150); // updated
    expect(map.get(C)).toBe(50); // added
    expect(map.get(B)).toBe(0); // kept but target zeroed (has revenue)
  });

  it('removes a dropped member with NO revenue', async () => {
    // B is dropped and earned nothing → removed from the month entirely.
    const { service, teamMonthsRepository } = build(
      openWith([
        { userId: A, amount: 100 },
        { userId: B, amount: 100 },
      ]),
      [], // no revenue for anyone
    );

    await service.update('team1', {
      users: [
        { userId: A, amount: 150, fromDate: new Date(), toDate: new Date() },
        { userId: C, amount: 50, fromDate: new Date(), toDate: new Date() },
      ],
    } as any);

    const patch = teamMonthsRepository.update.mock.calls[0][1];
    const ids = patch.userTargets.map((t: any) => t.userId.toString());
    expect(ids).toEqual([A, C]); // B gone
  });

  it('rejects a target-only edit (no users[])', async () => {
    const { service, teamMonthsRepository } = build(openWith([]));

    await expect(
      service.update('team1', { target: 500 } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(teamMonthsRepository.update).not.toHaveBeenCalled();
  });

  it('is a no-op when the team has no open month', async () => {
    const { service, teamMonthsRepository } = build(null);

    await service.update('team1', {
      users: [
        { userId: A, amount: 200, fromDate: new Date(), toDate: new Date() },
      ],
      target: 200,
    } as any);

    expect(teamMonthsRepository.update).not.toHaveBeenCalled();
  });

  it('upserts an added member into the open month', async () => {
    const { service, teamMonthsRepository } = build(
      openWith([{ userId: A, amount: 200 }]),
    );

    await service.addTeamMember(
      'team1',
      { userId: C, amount: 75, fromDate: new Date(), toDate: new Date() },
      { role: UserRole.ADMIN, _id: 'admin1' },
    );

    const patch = teamMonthsRepository.update.mock.calls[0][1];
    const map = new Map(
      patch.userTargets.map((t: any) => [t.userId.toString(), t.amount]),
    );
    expect(map.get(A)).toBe(200);
    expect(map.get(C)).toBe(75);
  });

  it('removeTeamMember keeps a member WITH revenue, target zeroed', async () => {
    const { service, teamMonthsRepository } = build(
      openWith([
        { userId: A, amount: 100 },
        { userId: B, amount: 100 },
      ]),
      [{ userId: A, revenue: 1000 }],
    );

    await service.removeTeamMember('team1', A, {
      role: UserRole.ADMIN,
      _id: 'admin1',
    });

    const patch = teamMonthsRepository.update.mock.calls[0][1];
    const map = new Map(
      patch.userTargets.map((t: any) => [t.userId.toString(), t.amount]),
    );
    expect(map.get(A)).toBe(0); // kept, zeroed
    expect(map.get(B)).toBe(100); // untouched
  });

  it('removeTeamMember removes a member with NO revenue', async () => {
    const { service, teamMonthsRepository } = build(
      openWith([
        { userId: A, amount: 100 },
        { userId: B, amount: 100 },
      ]),
      [],
    );

    await service.removeTeamMember('team1', A, {
      role: UserRole.ADMIN,
      _id: 'admin1',
    });

    const patch = teamMonthsRepository.update.mock.calls[0][1];
    const ids = patch.userTargets.map((t: any) => t.userId.toString());
    expect(ids).toEqual([B]); // A gone
  });
});

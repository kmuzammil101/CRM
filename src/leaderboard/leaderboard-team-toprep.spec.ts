import { LeaderboardService } from './leaderboard.service';
import { JobRole } from '../users/schemas/user.schema';

/**
 * Verifies topRepPerTeam: picks each team's single best rep by revenue,
 * considers members AND the team lead, drops teams with no earning member, and
 * ranks teams by their top rep's revenue.
 */
describe('LeaderboardService.topRepPerTeam', () => {
  const build = (revByUser: any[], teams: any[]) => {
    const invoiceModel = {
      aggregate: jest.fn().mockResolvedValue(revByUser),
    };
    const teamModel = {
      find: jest.fn().mockReturnValue({
        select: () => ({ lean: () => ({ exec: async () => teams }) }),
      }),
    };
    const teamMonthsRepository = {} as any;
    return new LeaderboardService(
      invoiceModel as any,
      teamModel as any,
      teamMonthsRepository,
    );
  };

  it('returns each team\'s top rep, ranked by revenue, skipping empty teams', async () => {
    const revByUser = [
      { userId: 'u1', name: 'Ali', value: 1000 },
      { userId: 'u2', name: 'Sara', value: 500 },
      { userId: 'u3', name: 'Zed', value: 2000 },
    ];
    const teams = [
      { _id: 'A', teamName: 'Alpha', users: ['u1', 'u2'], assignTeamLead: 'u9' },
      { _id: 'B', teamName: 'Bravo', users: ['u3'], assignTeamLead: 'u8' },
      { _id: 'C', teamName: 'Charlie', users: ['u7'], assignTeamLead: 'u6' }, // no revenue
    ];
    const service = build(revByUser, teams);

    const result = await service.topRepPerTeam(
      new Map(),
      new Date(),
      JobRole.FRONTSELL,
    );

    expect(result).toEqual([
      { rank: 1, teamId: 'B', teamName: 'Bravo', topRep: { userId: 'u3', name: 'Zed', value: 2000 } },
      { rank: 2, teamId: 'A', teamName: 'Alpha', topRep: { userId: 'u1', name: 'Ali', value: 1000 } },
    ]);
  });

  it('considers the team lead as a candidate for top rep', async () => {
    const revByUser = [
      { userId: 'member', name: 'Member', value: 300 },
      { userId: 'lead', name: 'Lead', value: 900 },
    ];
    const teams = [
      { _id: 'A', teamName: 'Alpha', users: ['member'], assignTeamLead: 'lead' },
    ];
    const service = build(revByUser, teams);

    const result = await service.topRepPerTeam(
      new Map(),
      new Date(),
      JobRole.UPSELL,
    );

    expect(result[0].topRep).toEqual({ userId: 'lead', name: 'Lead', value: 900 });
  });

  it('handles ObjectId-like member refs (populated {_id}) and empty result', async () => {
    const service = build(
      [],
      [{ _id: 'A', teamName: 'Alpha', users: [{ _id: 'u1' }], assignTeamLead: null }],
    );

    const result = await service.topRepPerTeam(
      new Map(),
      new Date(),
      JobRole.FRONTSELL,
    );

    expect(result).toEqual([]); // nobody earned → no teams
  });
});

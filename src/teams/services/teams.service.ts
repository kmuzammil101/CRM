import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { TeamsRepository } from '../repositories/teams.repository';
import { CreateTeamDto, UpdateTeamDto } from '../dto/team.dto';
import { TeamDocument } from '../schemas/team.schema';
import { UsersService } from '../../users/services/users.service';
import { UserRole } from '../../users/schemas/user.schema';
import { TeamMonthsRepository } from '../../team-months/repositories/team-months.repository';

@Injectable()
export class TeamsService {
  constructor(
    private teamsRepository: TeamsRepository,
    private usersService: UsersService,
    private teamMonthsRepository: TeamMonthsRepository,
  ) {}

  async create(createTeamDto: CreateTeamDto): Promise<TeamDocument> {
    const lead = await this.usersService.findById(createTeamDto.assignTeamLead);
    if (!lead) throw new NotFoundException('Team Lead user not found');
    if (lead.role !== UserRole.TEAMLEAD) {
      throw new BadRequestException('Assigned user is not a Team Lead');
    }

    const existingTeam = await this.teamsRepository.findAll(
      { assignTeamLead: createTeamDto.assignTeamLead },
      0,
      1,
    );
    if (existingTeam.total > 0) {
      throw new BadRequestException(
        'This Team Lead is already assigned to another team',
      );
    }

    const payload: any = { ...createTeamDto };

    if (createTeamDto.users && createTeamDto.users.length > 0) {
      const totalUserTargets = createTeamDto.users.reduce(
        (sum, u) => sum + u.amount,
        0,
      );
      if (totalUserTargets !== createTeamDto.target) {
        throw new BadRequestException(
          'Total user targets must exactly match the team target',
        );
      }

      const updates: { userId: string; target: any }[] = [];
      for (const userDto of createTeamDto.users) {
        const user = await this.usersService.findById(userDto.userId);
        if (!user)
          throw new NotFoundException(
            `User with ID ${userDto.userId} not found`,
          );
        if (user.role === UserRole.ADMIN) {
          throw new BadRequestException('Cannot add Admin user to a team');
        }
        if (
          user.role === UserRole.TEAMLEAD &&
          user._id.toString() !== createTeamDto.assignTeamLead.toString()
        ) {
          throw new BadRequestException(
            'Cannot add another Team Lead as a team member',
          );
        }
        updates.push({
          userId: userDto.userId,
          target: {
            amount: userDto.amount,
            fromDate: userDto.fromDate,
            toDate: userDto.toDate,
          },
        });
      }

      await this.usersService.bulkUpdateTargets(updates);
      payload.users = createTeamDto.users.map((u) => u.userId);
    }

    return this.teamsRepository.create(payload);
  }

  async findAll(
    teamName?: string,
    page = 1,
    limit = 10,
    authUser?: any,
    withProgress = false,
  ) {
    const query: any = {};
    if (teamName) query.teamName = new RegExp(teamName, 'i');

    if (authUser && authUser.role === UserRole.TEAMLEAD) {
      query.assignTeamLead = authUser._id.toString();
    }

    const skip = (page - 1) * limit;
    const { data, total } = await this.teamsRepository.findAll(
      query,
      skip,
      limit,
    );

    // Only compute the (per-team) revenue aggregation when explicitly asked
    // (e.g. the Close Month page passes ?withProgress=true), so the plain
    // teams list stays cheap everywhere else.
    const responseData = withProgress
      ? await this.attachCurrentProgress(data)
      : data;

    const totalPages = Math.ceil(total / limit);
    return {
      data: responseData,
      totalDocuments: total,
      totalPages,
      previousPage: page > 1 ? page - 1 : null,
      nextPage: page < totalPages ? page + 1 : null,
    };
  }

  /**
   * Attaches `achieved` + `achievedPercentage` to each team, computed from its
   * OPEN team-month (period start → now). This is the same revenue math the
   * Close Month snapshot uses (revenue by payment date, split/refund aware), so
   * the "Achieved" you see live matches what gets frozen when you close.
   * Teams with no open month report 0.
   */
  private async attachCurrentProgress(teams: TeamDocument[]): Promise<any[]> {
    return Promise.all(
      teams.map(async (team) => {
        const obj = team.toObject() as any;
        const open = await this.teamMonthsRepository.findOpenByTeam(
          team._id.toString(),
        );

        let achieved = 0;
        let target = obj.target ?? 0;
        if (open) {
          const memberIds = open.userTargets.map(
            (t) => new Types.ObjectId(t.userId.toString()),
          );
          const rows = await this.teamMonthsRepository.getRevenueByUsersInRange(
            memberIds,
            open.startDate,
            new Date(),
          );
          achieved =
            Math.round(rows.reduce((sum, r) => sum + r.revenue, 0) * 100) / 100;
          target = open.teamTarget;
        }

        obj.achieved = achieved;
        obj.achievedPercentage =
          target > 0 ? Math.round((achieved / target) * 100) : 0;
        return obj;
      }),
    );
  }

  async findOne(id: string, authUser?: any): Promise<TeamDocument> {
    const team = await this.teamsRepository.findById(id);
    if (!team) throw new NotFoundException('Team not found');

    if (authUser && authUser.role === UserRole.TEAMLEAD) {
      if (
        (team.assignTeamLead as any)._id.toString() !== authUser._id.toString()
      ) {
        throw new ForbiddenException(
          'You are not authorized to view this team',
        );
      }
    }

    return team;
  }

  async update(
    id: string,
    updateTeamDto: UpdateTeamDto,
    authUser?: any,
  ): Promise<TeamDocument> {
    const team = await this.teamsRepository.findById(id);
    if (!team) throw new NotFoundException('Team not found');

    if (authUser && authUser.role === UserRole.TEAMLEAD) {
      if (
        (team.assignTeamLead as any)._id.toString() !== authUser._id.toString()
      ) {
        throw new ForbiddenException(
          'You are not authorized to update this team',
        );
      }
      if (
        updateTeamDto.assignTeamLead &&
        updateTeamDto.assignTeamLead.toString() !== authUser._id.toString()
      ) {
        throw new ForbiddenException(
          'Team Leads cannot change the assigned team lead',
        );
      }
      if (updateTeamDto.brands !== undefined) {
        throw new ForbiddenException(
          'Team Leads cannot update assigned brands',
        );
      }
    }

    if (updateTeamDto.assignTeamLead) {
      const existingTeam = await this.teamsRepository.findAll(
        { assignTeamLead: updateTeamDto.assignTeamLead },
        0,
        1,
      );
      if (
        existingTeam.total > 0 &&
        existingTeam.data[0]._id.toString() !== id
      ) {
        throw new BadRequestException(
          'This Team Lead is already assigned to another team',
        );
      }

      const lead = await this.usersService.findById(
        updateTeamDto.assignTeamLead,
      );
      if (!lead) throw new NotFoundException('Team Lead user not found');
      if (lead.role !== UserRole.TEAMLEAD) {
        throw new BadRequestException('Assigned user is not a Team Lead');
      }
    }

    // A team-target change must come with the per-user split so the team's open
    // month can stay internally consistent (user targets must sum to the team
    // target). Reject a target-only edit rather than silently desync the month.
    if (
      updateTeamDto.target !== undefined &&
      updateTeamDto.target !== team.target &&
      (!updateTeamDto.users || updateTeamDto.users.length === 0)
    ) {
      throw new BadRequestException(
        'When changing the team target you must also send the per-user targets (users[]).',
      );
    }

    const payload: any = { ...updateTeamDto };

    if (updateTeamDto.users && updateTeamDto.users.length > 0) {
      const targetToMatch = updateTeamDto.target ?? team.target;
      const totalUserTargets = updateTeamDto.users.reduce(
        (sum, u) => sum + u.amount,
        0,
      );

      if (totalUserTargets !== targetToMatch) {
        throw new BadRequestException(
          'Total user targets must exactly match the team target',
        );
      }

      const updates: { userId: string; target: any }[] = [];
      for (const userDto of updateTeamDto.users) {
        const user = await this.usersService.findById(userDto.userId);
        if (!user)
          throw new NotFoundException(
            `User with ID ${userDto.userId} not found`,
          );
        if (user.role === UserRole.ADMIN) {
          throw new BadRequestException('Cannot add Admin user to a team');
        }
        const currentLeadId = updateTeamDto.assignTeamLead
          ? updateTeamDto.assignTeamLead.toString()
          : (team.assignTeamLead as any)._id.toString();
        if (
          user.role === UserRole.TEAMLEAD &&
          user._id.toString() !== currentLeadId
        ) {
          throw new BadRequestException(
            'Cannot add another Team Lead as a team member',
          );
        }
        updates.push({
          userId: userDto.userId,
          target: {
            amount: userDto.amount,
            fromDate: userDto.fromDate,
            toDate: userDto.toDate,
          },
        });
      }

      await this.usersService.bulkUpdateTargets(updates);
      payload.users = updateTeamDto.users.map((u) => u.userId);
    }

    const updated = await this.teamsRepository.update(id, payload);
    if (!updated) throw new NotFoundException('Team not found');

    // Keep the team's currently open month in step with this edit: the new team
    // target and the new/updated per-user targets flow straight into it. `users`
    // (when sent) is the full new roster, so dropped members get the revenue rule.
    await this.syncOpenTeamMonth(id, {
      teamTarget: updateTeamDto.target,
      users: updateTeamDto.users,
      fullRoster: true,
    });

    return updated;
  }

  /**
   * Mirrors a team edit into the team's currently OPEN TeamMonth (if any) so its
   * `teamTarget` / `userTargets` follow the roster. No open month → no-op.
   *
   * `fullRoster: true` means `users` is the complete new membership (a team
   * update replaces team.users). Any member currently in the open month but no
   * longer on the roster is a DROP, handled by the revenue rule: if they already
   * earned revenue in this month's window they're KEPT with their target zeroed
   * (in-progress revenue still counts, but they carry no target); if they earned
   * nothing they're removed outright. A partial upsert (`fullRoster: false`, e.g.
   * add-member) leaves untouched members exactly as they are.
   */
  private async syncOpenTeamMonth(
    teamId: string,
    changes: {
      teamTarget?: number;
      users?: { userId: string; amount: number }[];
      fullRoster?: boolean;
    },
  ): Promise<void> {
    const open = await this.teamMonthsRepository.findOpenByTeam(teamId);
    if (!open) return;

    const patch: Record<string, any> = {};

    if (changes.teamTarget !== undefined) {
      patch.teamTarget = changes.teamTarget;
    }

    if (changes.users && changes.users.length > 0) {
      const finalMap = new Map<string, number>();
      // Provided members win (add, or update their amount).
      for (const u of changes.users) {
        finalMap.set(u.userId.toString(), u.amount);
      }

      if (changes.fullRoster) {
        // Members in the open month but no longer on the roster are dropped:
        // keep (target 0) only if they already earned this month, else remove.
        const droppedIds = open.userTargets
          .map((t) => t.userId.toString())
          .filter((id) => !finalMap.has(id));
        if (droppedIds.length) {
          const earners = await this.membersWithRevenue(
            droppedIds,
            open.startDate,
          );
          for (const id of droppedIds) {
            if (earners.has(id)) finalMap.set(id, 0); // keep, target zeroed
            // else: omitted → removed from the month
          }
        }
      } else {
        // Partial upsert: keep every existing member we weren't told about.
        for (const t of open.userTargets) {
          const id = t.userId.toString();
          if (!finalMap.has(id)) finalMap.set(id, t.amount);
        }
      }

      patch.userTargets = Array.from(finalMap.entries()).map(
        ([userId, amount]) => ({ userId: new Types.ObjectId(userId), amount }),
      );
    }

    if (Object.keys(patch).length > 0) {
      await this.teamMonthsRepository.update(open._id.toString(), patch);
    }
  }

  /**
   * Removes a single member from the team's open month using the same revenue
   * rule as a roster drop: kept (target zeroed) if they've earned revenue in the
   * month's window so far, removed outright otherwise. No open month → no-op.
   */
  private async dropMemberFromOpenMonth(
    teamId: string,
    userId: string,
  ): Promise<void> {
    const open = await this.teamMonthsRepository.findOpenByTeam(teamId);
    if (!open) return;
    if (!open.userTargets.some((t) => t.userId.toString() === userId)) return;

    const earners = await this.membersWithRevenue([userId], open.startDate);
    const userTargets = earners.has(userId)
      ? open.userTargets.map((t) =>
          t.userId.toString() === userId
            ? { userId: t.userId, amount: 0 }
            : { userId: t.userId, amount: t.amount },
        )
      : open.userTargets
          .filter((t) => t.userId.toString() !== userId)
          .map((t) => ({ userId: t.userId, amount: t.amount }));

    await this.teamMonthsRepository.update(open._id.toString(), { userTargets });
  }

  /**
   * Of the given users, which have non-zero revenue in [from, now] (split/refund
   * aware, USD) — i.e. "they already have a number this month".
   */
  private async membersWithRevenue(
    userIds: string[],
    from: Date,
  ): Promise<Set<string>> {
    const ids = userIds.map((id) => new Types.ObjectId(id));
    const rows = await this.teamMonthsRepository.getRevenueByUsersInRange(
      ids,
      from,
      new Date(),
    );
    return new Set(rows.filter((r) => r.revenue !== 0).map((r) => r.userId));
  }

  async addTeamMember(
    teamId: string,
    addDto: any,
    authUser: any,
  ): Promise<TeamDocument> {
    const team = await this.teamsRepository.findById(teamId);
    if (!team) throw new NotFoundException('Team not found');

    if (authUser.role === UserRole.TEAMLEAD) {
      // Allow if the Team Lead is assigned to this team
      if (
        (team.assignTeamLead as any)._id.toString() !== authUser._id.toString()
      ) {
        throw new ForbiddenException(
          'You are not authorized to add members to this team',
        );
      }
    }

    const user = await this.usersService.findById(addDto.userId);
    if (!user) throw new NotFoundException('User not found');
    if (user.role === UserRole.ADMIN) {
      throw new BadRequestException('Cannot add Admin user to a team');
    }
    if (
      user.role === UserRole.TEAMLEAD &&
      user._id.toString() !== (team.assignTeamLead as any)._id.toString()
    ) {
      throw new BadRequestException(
        'Cannot add another Team Lead as a team member',
      );
    }

    if (addDto.amount !== undefined) {
      await this.usersService.updateUser(addDto.userId, {
        target: {
          amount: addDto.amount,
          fromDate: addDto.fromDate,
          toDate: addDto.toDate,
        } as any,
      });
    }

    const updated = await this.teamsRepository.addMember(teamId, addDto.userId);

    // Add the new member (with their target) to the team's open month too, so
    // they start counting toward this month immediately. Partial upsert — other
    // members are untouched.
    if (addDto.amount !== undefined) {
      await this.syncOpenTeamMonth(teamId, {
        users: [{ userId: addDto.userId, amount: addDto.amount }],
        fullRoster: false,
      });
    }

    return updated;
  }

  async removeTeamMember(
    teamId: string,
    userId: string,
    authUser: any,
  ): Promise<TeamDocument> {
    const team = await this.teamsRepository.findById(teamId);
    if (!team) throw new NotFoundException('Team not found');

    if (authUser.role === UserRole.TEAMLEAD) {
      // Allow if the Team Lead is assigned to this team
      if (
        (team.assignTeamLead as any)._id.toString() !== authUser._id.toString()
      ) {
        throw new ForbiddenException(
          'You are not authorized to remove members from this team',
        );
      }
    }

    const updated = await this.teamsRepository.removeMember(teamId, userId);

    // Drop them from the team's open month too, but only if they've earned
    // nothing there yet; if they already have revenue this month we keep them
    // with their target zeroed so that revenue still counts until it closes.
    await this.dropMemberFromOpenMonth(teamId, userId);

    return updated;
  }
}

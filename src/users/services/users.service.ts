import {
  Injectable,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import {
  User,
  UserDocument,
  UserRole,
  JobRole,
  Position,
} from '../schemas/user.schema';
import { Team, TeamDocument } from '../../teams/schemas/team.schema';
import { UsersRepository } from '../repositories/users.repository';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { InvoicesRepository } from '../../invoices/repositories/invoices.repository';
import { FirebaseService } from '../../firebase/firebase.service';
import { ALL_TOPIC } from '../../notifications/notifications.service';
import * as bcrypt from 'bcrypt';

@Injectable()
export class UsersService {
  constructor(
    private usersRepository: UsersRepository,
    private invoicesRepository: InvoicesRepository,
    @InjectModel(Team.name) private teamModel: Model<TeamDocument>,
    private readonly firebaseService: FirebaseService,
  ) {}

  async create(
    name: string,
    email: string,
    password: string,
    role: UserRole,
    job?: JobRole,
    isPasswordUpdateRequired = true,
    position?: Position,
  ): Promise<UserDocument> {
    const existingUser = await this.usersRepository.findByEmail(email);
    if (existingUser) {
      throw new ConflictException('User already exists');
    }

    // SubAdmin accounts always carry the SubAdmin job, regardless of input
    if (role === UserRole.SUB_ADMIN) {
      job = JobRole.SUB_ADMIN;
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    return this.usersRepository.create({
      name,
      email,
      password: hashedPassword,
      role,
      job,
      position,
      isPasswordUpdateRequired,
    });
  }

  async findByEmail(
    email: string,
    includeDeleted = false,
  ): Promise<UserDocument | null> {
    return this.usersRepository.findByEmail(email, includeDeleted);
  }

  async findById(id: string): Promise<any> {
    const userDoc = await this.usersRepository.findById(id);
    if (!userDoc) return null;

    const user = userDoc.toObject();
    const userTeams = await this.teamModel
      .find({
        $or: [{ users: user._id }, { assignTeamLead: user._id }],
        isDeleted: false,
      } as any)
      .select('teamName')
      .exec();

    return {
      ...user,
      teams: userTeams,
    };
  }

  async updatePassword(
    userId: string,
    newPassword: string,
  ): Promise<UserDocument> {
    const hashedPassword = await bcrypt.hash(newPassword, 10);
    const updated = await this.usersRepository.update(userId, {
      password: hashedPassword,
      isPasswordUpdateRequired: false,
    });
    if (!updated) throw new NotFoundException('User not found');
    return updated;
  }

  async findAll(searchQuery?: string, page = 1, limit = 10) {
    const query: any = {};
    if (searchQuery) {
      query.$or = [
        { name: new RegExp(searchQuery, 'i') },
        { email: new RegExp(searchQuery, 'i') },
      ];
    }
    const skip = (page - 1) * limit;
    const { data, total } = await this.usersRepository.findAll(
      query,
      skip,
      limit,
    );

    const users = data.map((userDoc) => userDoc.toObject());
    const userIds = users.map((u) => u._id);

    // ── Batch #1: all teams for the whole page in ONE query (was N queries).
    // Map each user to the teams they're a member of OR lead — same shape the
    // old per-user `.select('teamName')` lookup returned ({ _id, teamName }).
    const teams = await this.teamModel
      .find({
        $or: [
          { users: { $in: userIds } },
          { assignTeamLead: { $in: userIds } },
        ],
        isDeleted: false,
      } as any)
      .select('teamName users assignTeamLead')
      .exec();

    const teamsByUser = new Map<string, { _id: any; teamName: string }[]>();
    const pushTeam = (uid: string, team: any) => {
      const list = teamsByUser.get(uid) ?? [];
      list.push({ _id: team._id, teamName: team.teamName });
      teamsByUser.set(uid, list);
    };
    for (const team of teams as any[]) {
      for (const memberId of (team.users ?? []) as any[]) {
        pushTeam(memberId.toString(), team);
      }
      if (team.assignTeamLead) {
        pushTeam(team.assignTeamLead.toString(), team);
      }
    }

    // ── Batch #2: paid-revenue for every user-with-a-target in ONE aggregation
    // (was N aggregations). Each user is summed within their own target range.
    const targeted = users.filter((u) => u.target);
    const revenueByUser =
      await this.invoicesRepository.getTotalPaidByUsersInRanges(
        targeted.map((u) => ({
          userId: u._id.toString(),
          fromDate: u.target.fromDate,
          toDate: u.target.toDate,
        })),
      );

    const enrichedData = users.map((user) => {
      const uid = user._id.toString();
      const enrichedUser: any = {
        ...user,
        teams: teamsByUser.get(uid) ?? [],
      };

      if (user.target) {
        const achievedAmount = revenueByUser.get(uid) ?? 0;
        enrichedUser.achievedAmount = achievedAmount;
        enrichedUser.achievedTarget = achievedAmount >= user.target.amount;
        enrichedUser.achievedPercentage =
          user.target.amount > 0
            ? Math.min(
                Math.round((achievedAmount / user.target.amount) * 100),
                100,
              )
            : 0;
      } else {
        enrichedUser.achievedAmount = 0;
        enrichedUser.achievedTarget = false;
        enrichedUser.achievedPercentage = 0;
      }

      return enrichedUser;
    });

    const totalPages = Math.ceil(total / limit);
    return {
      data: enrichedData,
      totalDocuments: total,
      totalPages,
      previousPage: page > 1 ? page - 1 : null,
      nextPage: page < totalPages ? page + 1 : null,
    };
  }

  async updateUser(
    userId: string,
    updateData: Partial<User>,
  ): Promise<UserDocument> {
    if (updateData.password) {
      updateData.password = await bcrypt.hash(updateData.password, 10);
    }
    // SubAdmin accounts always carry the SubAdmin job, regardless of input
    if (updateData.role === UserRole.SUB_ADMIN) {
      updateData.job = JobRole.SUB_ADMIN;
    }
    const updated = await this.usersRepository.update(userId, updateData);
    if (!updated) throw new NotFoundException('User not found');
    return updated;
  }

  async bulkUpdateTargets(
    updates: { userId: string; target: any }[],
  ): Promise<void> {
    await this.usersRepository.bulkUpdateTargets(updates);
  }

  async updateFcmToken(userId: string, token: string, action: 'register' | 'unregister'): Promise<void> {
    if (action === 'register') {
      await this.usersRepository.addFcmToken(userId, token);
      // Subscribe the device to the global topic so admins can broadcast to all.
      await this.firebaseService.subscribeToTopic([token], ALL_TOPIC);
    } else {
      await this.usersRepository.removeFcmToken(userId, token);
      await this.firebaseService.unsubscribeFromTopic([token], ALL_TOPIC);
    }
  }

  async softDeleteUser(userId: string): Promise<UserDocument> {
    // Guard: prevent deleting Admin accounts
    const user = await this.usersRepository.findById(userId);
    if (!user) throw new NotFoundException('User not found');
    if (user.role === UserRole.ADMIN) {
      throw new ConflictException('Admin accounts cannot be deleted');
    }

    const deleted = await this.usersRepository.softDelete(userId);
    if (!deleted) throw new NotFoundException('User not found');

    // Remove user from all teams as a regular member
    await this.teamModel
      .updateMany(
        { users: user._id } as any,
        { $pull: { users: user._id } } as any,
      )
      .exec();

    // Nullify assignTeamLead on any team this user was leading
    await this.teamModel
      .updateMany(
        { assignTeamLead: user._id } as any,
        { $set: { assignTeamLead: null } } as any,
      )
      .exec();

    return deleted;
  }
}

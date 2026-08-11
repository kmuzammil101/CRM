import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Team, TeamDocument } from '../schemas/team.schema';

@Injectable()
export class TeamsRepository {
  constructor(@InjectModel(Team.name) private teamModel: Model<TeamDocument>) {}

  async create(data: Partial<Team>): Promise<TeamDocument> {
    return new this.teamModel(data).save();
  }

  async findAll(
    query: any,
    skip: number,
    limit: number,
  ): Promise<{ data: TeamDocument[]; total: number }> {
    const total = await this.teamModel.countDocuments({
      ...query,
      isDeleted: false,
    });
    const data = await this.teamModel
      .find({ ...query, isDeleted: false })
      .populate('assignTeamLead', 'email role name')
      .skip(skip)
      .limit(limit)
      .exec();
    return { data, total };
  }

  async findById(id: string): Promise<TeamDocument | null> {
    return this.teamModel
      .findOne({ _id: id, isDeleted: false })
      .populate('assignTeamLead', 'email role name')
      .populate('users', 'email role job name target')
      .exec();
  }

  async update(id: string, data: Partial<Team>): Promise<TeamDocument | null> {
    return this.teamModel.findByIdAndUpdate(id, data, { returnDocument: 'after' }).exec();
  }

  async addMember(
    teamId: string,
    userId: string,
  ): Promise<TeamDocument | null> {
    return this.teamModel
      .findByIdAndUpdate(
        teamId,
        { $addToSet: { users: userId } },
        { returnDocument: 'after' },
      )
      .populate('assignTeamLead', 'email role name')
      .populate('users', 'email role job name target')
      .exec();
  }

  async removeMember(
    teamId: string,
    userId: string,
  ): Promise<TeamDocument | null> {
    return this.teamModel
      .findByIdAndUpdate(
        teamId,
        { $pull: { users: userId } as any },
        { returnDocument: 'after' },
      )
      .populate('assignTeamLead', 'email role name')
      .populate('users', 'email role job name target')
      .exec();
  }

  async softDelete(id: string): Promise<TeamDocument | null> {
    return this.teamModel
      .findByIdAndUpdate(
        id,
        { isDeleted: true, deletedAt: new Date() },
        { returnDocument: 'after' },
      )
      .exec();
  }

  /** Member + teamlead user ids across the given teams (for targeted broadcasts). */
  async findMemberIdsByTeamIds(teamIds: string[]): Promise<string[]> {
    const teams = await this.teamModel
      .find({ _id: { $in: teamIds }, isDeleted: false })
      .select('users assignTeamLead')
      .lean()
      .exec();

    const ids = new Set<string>();
    for (const team of teams) {
      for (const u of (team.users as any[]) ?? []) {
        ids.add((u._id ? u._id : u).toString());
      }
      if (team.assignTeamLead) ids.add(team.assignTeamLead.toString());
    }
    return Array.from(ids);
  }

  async findByMember(userId: string): Promise<TeamDocument | null> {
    return this.teamModel
      .findOne({ users: userId, isDeleted: false } as any)
      .select('assignTeamLead brands')
      .exec();
  }

  async findByTeamLead(teamLeadId: string): Promise<TeamDocument | null> {
    const idStr = teamLeadId.toString();
    return this.teamModel
      .findOne({
        $expr: { $eq: [{ $toString: '$assignTeamLead' }, idStr] },
        isDeleted: false,
      } as any)
      .populate('users', '_id')
      .exec();
  }
}

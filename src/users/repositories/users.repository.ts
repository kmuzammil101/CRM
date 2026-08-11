import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { User, UserDocument } from '../schemas/user.schema';

@Injectable()
export class UsersRepository {
  constructor(@InjectModel(User.name) private userModel: Model<UserDocument>) {}

  async create(userData: Partial<User>): Promise<UserDocument> {
    const user = new this.userModel(userData);
    return user.save();
  }

  async findAll(
    query: any,
    skip: number,
    limit: number,
  ): Promise<{ data: UserDocument[]; total: number }> {
    const filter = { ...query, isDeleted: false };
    const total = await this.userModel.countDocuments(filter);
    const data = await this.userModel
      .find(filter)
      .skip(skip)
      .limit(limit)
      .select('-password')
      .exec();
    return { data, total };
  }

  async findByEmail(
    email: string,
    includeDeleted = false,
  ): Promise<UserDocument | null> {
    const filter: any = { email };
    if (!includeDeleted) filter.isDeleted = false;
    return this.userModel.findOne(filter).exec();
  }

  async findById(id: string): Promise<UserDocument | null> {
    return this.userModel
      .findOne({ _id: id, isDeleted: false })
      .select('-password')
      .exec();
  }

  async update(
    id: string,
    updateData: Partial<User>,
  ): Promise<UserDocument | null> {
    return this.userModel
      .findByIdAndUpdate(id, updateData, { returnDocument: 'after' })
      .select('-password')
      .exec();
  }

  async bulkUpdateTargets(
    updates: { userId: string; target: any }[],
  ): Promise<void> {
    const bulkOps = updates.map((update) => ({
      updateOne: {
        filter: { _id: update.userId },
        update: { $set: { target: update.target } },
      },
    }));
    if (bulkOps.length > 0) {
      await this.userModel.bulkWrite(bulkOps);
    }
  }

  async softDelete(id: string): Promise<UserDocument | null> {
    return this.userModel
      .findByIdAndUpdate(
        id,
        { isDeleted: true, deletedAt: new Date() },
        { returnDocument: 'after' },
      )
      .select('-password')
      .exec();
  }

  async findAllAdmins(): Promise<UserDocument[]> {
    const { UserRole } = await import('../schemas/user.schema');
    return this.userModel
      .find({ role: UserRole.ADMIN, isDeleted: false })
      .select('_id name fcmTokens')
      .exec();
  }

  /** All active Billing users (for invoice-payment notifications). */
  async findAllBilling(): Promise<UserDocument[]> {
    const { UserRole } = await import('../schemas/user.schema');
    return this.userModel
      .find({ role: UserRole.BILLING, isDeleted: false })
      .select('_id name fcmTokens')
      .exec();
  }

  /** All active user ids — used to fan a broadcast out to the whole org. */
  async findAllActiveIds(): Promise<string[]> {
    const users = await this.userModel
      .find({ isDeleted: false })
      .select('_id')
      .lean()
      .exec();
    return users.map((u) => (u._id as any).toString());
  }

  async findFcmTokensByIds(userIds: string[]): Promise<{ _id: any; name: string; fcmTokens: string[] }[]> {
    return this.userModel
      .find({ _id: { $in: userIds }, isDeleted: false })
      .select('_id name fcmTokens')
      .lean()
      .exec() as any;
  }

  async addFcmToken(userId: string, token: string): Promise<void> {
    await this.userModel
      .updateOne({ _id: userId }, { $addToSet: { fcmTokens: token } })
      .exec();
  }

  async removeFcmToken(userId: string, token: string): Promise<void> {
    await this.userModel
      .updateOne({ _id: userId }, { $pull: { fcmTokens: token } as any })
      .exec();
  }

  async removeStaleTokens(userId: string, staleTokens: string[]): Promise<void> {
    if (!staleTokens.length) return;
    await this.userModel
      .updateOne({ _id: userId }, { $pullAll: { fcmTokens: staleTokens } } as any)
      .exec();
  }
}

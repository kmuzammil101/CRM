import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Invoice, InvoiceDocument } from '../invoices/schemas/invoice.schema';
import { InvoiceStatus } from '../invoices/schemas/invoice.schema';
import { JobRole } from '../users/schemas/user.schema';
import {
  LeaderboardEntry,
  LeaderboardService,
  TeamTopRep,
} from './leaderboard.service';

export interface UpsellLeaderboardData {
  day: LeaderboardEntry[];
  month: LeaderboardEntry[];
  teams: TeamTopRep[];
}

@Injectable()
export class UpsellLeaderboardService {
  constructor(
    @InjectModel(Invoice.name) private readonly invoiceModel: Model<InvoiceDocument>,
    private readonly leaderboardService: LeaderboardService,
  ) {}

  async compute(): Promise<UpsellLeaderboardData> {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const userStartMap = await this.leaderboardService.getUserPeriodStartMap();
    const enrolledIds = this.leaderboardService.enrolledIdsFrom(userStartMap);

    const [day, month, teams] = await Promise.all([
      this.leaderboardService.topByRevenue(
        todayStart,
        JobRole.UPSELL,
        enrolledIds,
      ),
      this.leaderboardService.topByRevenueForPeriod(
        userStartMap,
        monthStart,
        JobRole.UPSELL,
        enrolledIds,
      ),
      this.leaderboardService.topRepPerTeam(
        userStartMap,
        monthStart,
        JobRole.UPSELL,
        enrolledIds,
      ),
    ]);

    return { day, month, teams };
  }
}

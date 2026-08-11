import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { plainToInstance } from 'class-transformer';
import { validate, ValidationError } from 'class-validator';
import { LeadsRepository } from '../repositories/leads.repository';
import { TeamsRepository } from '../../teams/repositories/teams.repository';
import { NotificationsService } from '../../notifications/notifications.service';
import {
  AssignLeadDto,
  BulkAssignDto,
  BulkCreateLeadsDto,
  CreateLeadDto,
  QueryLeadsDto,
  UpdateLeadDto,
  UpdateLeadStatusDto,
} from '../dto/lead.dto';
import { FRONTSELL_STATUSES, LeadDocument, LeadStatus } from '../schemas/lead.schema';
import { JobRole, UserRole } from '../../users/schemas/user.schema';

interface RequestUser {
  _id: string;
  role: UserRole;
  job?: JobRole;
  email?: string;
}

/**
 * ⚠️ TEMPORARY hardcoded PPC → brand access.
 * Until the real brand-assignment module exists, a PPC listed here may only
 * CREATE and SEE leads for the mapped brand ids. Delete this map + the
 * `allowedBrandsForUser` call sites once brand assignment is modelled properly.
 */
const PPC_BRAND_ACCESS: Record<string, string[]> = {
  'hussain.sattar@canvasdigital.net': [
    '69fbcda4db470f4d61e62a64',
    '69fb8b3960ed519fbbbd41c4',
    '69fb86f760ed519fbbbd40c6',
    '6a284274616d8526ed9e4f45',
  ],
};

/** Allowed brand ids for a user under the temporary hardcode, or null if unrestricted. */
function allowedBrandsForUser(user?: { email?: string }): string[] | null {
  const email = user?.email?.toLowerCase();
  return email && PPC_BRAND_ACCESS[email] ? PPC_BRAND_ACCESS[email] : null;
}

@Injectable()
export class LeadsService {
  constructor(
    private readonly leadsRepository: LeadsRepository,
    private readonly teamsRepository: TeamsRepository,
    private readonly notificationsService: NotificationsService,
  ) {}

  async create(dto: CreateLeadDto, user: RequestUser): Promise<LeadDocument> {
    // TEMP hardcode: a brand-restricted PPC may only create for their brands.
    const allowed = allowedBrandsForUser(user);
    if (allowed && !allowed.includes(dto.brandId?.toString())) {
      throw new ForbiddenException(
        'You can only create leads for your assigned brands',
      );
    }
    return this.leadsRepository.create({
      ...dto,
      brandId: new Types.ObjectId(dto.brandId),
      createdBy: new Types.ObjectId(user._id),
      followUpDate: dto.followUpDate ? new Date(dto.followUpDate) : null,
      status: LeadStatus.NEW,
      assignedTo: null,
    });
  }

  /**
   * Bulk create with partial-success semantics: each row is validated against
   * CreateLeadDto individually; valid rows are inserted and invalid rows are
   * reported back with per-row reasons. Rows are created by the caller (so the
   * seoPpc/ppc partitioning applies via createdBy, same as single create).
   */
  async bulkCreate(dto: BulkCreateLeadsDto, user: RequestUser) {
    const creatorId = new Types.ObjectId(user._id);
    // TEMP hardcode: a brand-restricted PPC may only bulk-create for their brands.
    const allowed = allowedBrandsForUser(user);

    const failed: { index: number; email?: string; reasons: string[] }[] = [];
    const valid: { index: number; payload: Partial<LeadDocument> }[] = [];

    for (let i = 0; i < dto.leads.length; i++) {
      const raw = dto.leads[i];
      // Mirror the global ValidationPipe (whitelist + transform) per row so a
      // single bad lead doesn't fail the whole request.
      const instance = plainToInstance(CreateLeadDto, raw);
      const errors = await validate(instance, {
        whitelist: true,
        forbidNonWhitelisted: false,
      });

      if (errors.length) {
        failed.push({
          index: i,
          email: typeof raw?.email === 'string' ? raw.email : undefined,
          reasons: this.flattenValidationErrors(errors),
        });
        continue;
      }

      if (allowed && !allowed.includes(instance.brandId?.toString())) {
        failed.push({
          index: i,
          email: instance.email,
          reasons: ['Brand not permitted for your account'],
        });
        continue;
      }

      valid.push({
        index: i,
        payload: {
          fullName: instance.fullName,
          phone: instance.phone,
          email: instance.email,
          brandId: new Types.ObjectId(instance.brandId),
          source: instance.source,
          serviceArea: instance.serviceArea,
          country: instance.country,
          state: instance.state,
          city: instance.city,
          message: instance.message,
          followUpDate: instance.followUpDate
            ? new Date(instance.followUpDate)
            : null,
          status: LeadStatus.NEW,
          assignedTo: null,
          createdBy: creatorId,
        },
      });
    }

    let inserted: { index: number; id: string; email: string }[] = [];
    if (valid.length) {
      try {
        const docs = await this.leadsRepository.createMany(
          valid.map((v) => v.payload),
        );
        inserted = docs.map((doc, idx) => ({
          index: valid[idx].index,
          id: (doc._id as Types.ObjectId).toString(),
          email: doc.email,
        }));
      } catch (err: any) {
        // ordered:false — some may have inserted before the error. Report the
        // rows we can't confirm as inserted rather than losing them silently.
        const writeErrors: any[] = err?.writeErrors ?? [];
        const failedIndexes = new Set(
          writeErrors.map((e) => e?.index).filter((n) => n != null),
        );
        valid.forEach((v, idx) => {
          if (failedIndexes.has(idx)) {
            failed.push({
              index: v.index,
              email: v.payload.email,
              reasons: ['Database rejected this lead'],
            });
          } else {
            inserted.push({
              index: v.index,
              id: '',
              email: v.payload.email as string,
            });
          }
        });
      }
    }

    // Keep the report ordered by the caller's original row order.
    failed.sort((a, b) => a.index - b.index);
    inserted.sort((a, b) => a.index - b.index);

    return {
      insertedCount: inserted.length,
      failedCount: failed.length,
      inserted,
      failed,
    };
  }

  private flattenValidationErrors(errors: ValidationError[]): string[] {
    return errors.flatMap((e) =>
      e.constraints
        ? Object.values(e.constraints)
        : this.flattenValidationErrors(e.children ?? []),
    );
  }

  async findAll(dto: QueryLeadsDto, user: RequestUser) {
    const { source, brandId, search, tab, country, state, city, fromDate, toDate, sortOrder = 'desc', page = 1, limit = 10 } = dto;

    const baseFilter: Record<string, any> = {};
    let teamLeadScope: any[] | null = null;

    // Regular users (frontsell, upsell, etc.) only see leads assigned to them
    if (user.role === UserRole.USER) {
      baseFilter.assignedTo = new Types.ObjectId(user._id);
    } else if (user.role === UserRole.TEAMLEAD) {
      // TeamLead sees: leads assigned to themselves (by PPC) + leads assigned to their frontsell team members
      const teamLeadObjId = new Types.ObjectId(user._id);
      const teamMemberIds = await this.getTeamFrontsellIds(user._id);
      teamLeadScope = [{ assignedTo: teamLeadObjId }];
      if (teamMemberIds.length) {
        teamLeadScope.push({ assignedTo: { $in: teamMemberIds } });
      }
      baseFilter.$or = teamLeadScope;
    }

    // Admin sees all leads. PPC is partitioned by lead creator's job:
    //  - seoPpc users see only seoPpc-created leads
    //  - regular PPC users see all leads except seoPpc-created ones
    const ppcVisibility = await this.getPpcVisibilityFilter(user);
    Object.assign(baseFilter, ppcVisibility);

    if (source) baseFilter.source = source;
    if (brandId) baseFilter.brandId = new Types.ObjectId(brandId);
    if (country) baseFilter.country = { $regex: new RegExp(`^${country}$`, 'i') };
    if (state) baseFilter.state = { $regex: new RegExp(`^${state}$`, 'i') };
    if (city) baseFilter.city = { $regex: new RegExp(`^${city}$`, 'i') };

    if (tab === 'unassigned') {
      // Only apply when not already scoped by assignedTo (frontsell) or $or (teamlead)
      if (!baseFilter.assignedTo && !baseFilter.$or) {
        baseFilter.assignedTo = null;
      }
    } else if (tab && tab !== 'all') {
      // Any LeadStatus value used as a tab
      baseFilter.status = tab;
    }
    // tab=all or no tab → no additional status filter

    if (search) {
      const regex = new RegExp(search, 'i');
      const searchCondition = [{ fullName: regex }, { email: regex }, { phone: regex }];
      if (baseFilter.$or) {
        // Preserve existing $or (e.g. TeamLead scope) and combine with search via $and
        baseFilter.$and = [{ $or: baseFilter.$or }, { $or: searchCondition }];
        delete baseFilter.$or;
      } else {
        baseFilter.$or = searchCondition;
      }
    }

    if (fromDate || toDate) {
      baseFilter.createdAt = {};
      if (fromDate) baseFilter.createdAt.$gte = new Date(fromDate);
      if (toDate) {
        const end = new Date(toDate);
        end.setHours(23, 59, 59, 999);
        baseFilter.createdAt.$lte = end;
      }
    }

    // Identity filter (no tab/status) for tab counts
    const countFilter: Record<string, any> = {};
    if (user.role === UserRole.USER) {
      countFilter.assignedTo = new Types.ObjectId(user._id);
    } else if (user.role === UserRole.TEAMLEAD && teamLeadScope) {
      countFilter.$or = teamLeadScope;
    }
    Object.assign(countFilter, ppcVisibility);
    if (brandId) countFilter.brandId = new Types.ObjectId(brandId);
    if (source) countFilter.source = source;
    if (fromDate || toDate) countFilter.createdAt = baseFilter.createdAt;

    // TEMP hardcode: a brand-restricted PPC only ever sees their assigned brands.
    // A requested brandId is honoured only if it's within the allowed set;
    // otherwise the whole list is capped to the allowed brands.
    const allowedBrands = allowedBrandsForUser(user);
    if (allowedBrands && !(brandId && allowedBrands.includes(brandId))) {
      const allowedIds = allowedBrands.map((b) => new Types.ObjectId(b));
      baseFilter.brandId = { $in: allowedIds };
      countFilter.brandId = { $in: allowedIds };
    }

    const skip = (+page - 1) * +limit;
    const [{ data, total }, tabCounts] = await Promise.all([
      this.leadsRepository.findAll(baseFilter, skip, +limit, sortOrder),
      this.leadsRepository.getTabCounts(countFilter),
    ]);

    const totalPages = Math.ceil(total / +limit);
    return {
      data,
      totalDocuments: total,
      totalPages,
      previousPage: +page > 1 ? +page - 1 : null,
      nextPage: +page < totalPages ? +page + 1 : null,
      tabCounts,
    };
  }

  async findOne(id: string, user: RequestUser): Promise<LeadDocument> {
    const lead = await this.leadsRepository.findById(id);
    if (!lead) throw new NotFoundException('Lead not found');
    await this.assertAccess(lead, user);
    return lead;
  }

  async update(id: string, dto: UpdateLeadDto, user: RequestUser): Promise<LeadDocument> {
    const lead = await this.leadsRepository.findById(id);
    if (!lead) throw new NotFoundException('Lead not found');
    await this.assertAccess(lead, user);

    const updateData: Record<string, any> = { ...dto };
    if (updateData.brandId) updateData.brandId = new Types.ObjectId(updateData.brandId);
    if (updateData.followUpDate) updateData.followUpDate = new Date(updateData.followUpDate);

    const updated = await this.leadsRepository.update(id, updateData);
    if (!updated) throw new NotFoundException('Lead not found');
    return updated;
  }

  async updateStatus(
    id: string,
    dto: UpdateLeadStatusDto,
    user: RequestUser,
  ): Promise<LeadDocument> {
    const lead = await this.leadsRepository.findById(id);
    if (!lead) throw new NotFoundException('Lead not found');

    // PPC users are partitioned by the lead creator's job (ppc vs seoPpc)
    if (user.role === UserRole.PPC) {
      await this.assertPpcVisibility(lead, user);
    }

    // Frontsell users can only update status on leads assigned to them
    if (user.role === UserRole.USER) {
      const assignedToId = (lead.assignedTo as any)?._id?.toString() ?? lead.assignedTo?.toString();
      if (assignedToId !== user._id.toString()) {
        throw new ForbiddenException('You can only update leads assigned to you');
      }
      if (!FRONTSELL_STATUSES.includes(dto.status)) {
        throw new ForbiddenException('You cannot set this status');
      }
    }

    // Frontsell users and TeamLeads must provide a comment explaining the status change
    if (user.role === UserRole.USER || user.role === UserRole.TEAMLEAD) {
      if (!dto.comment?.trim()) {
        throw new BadRequestException('A comment is required when changing lead status');
      }
    }

    // Admin, TeamLead, PPC can set any status on any lead

    const historyEntry =
      user.role === UserRole.USER || user.role === UserRole.TEAMLEAD
        ? {
            status: dto.status,
            comment: dto.comment!.trim(),
            changedBy: new Types.ObjectId(user._id),
            changedAt: new Date(),
          }
        : null;

    const updated = await this.leadsRepository.updateStatus(id, {
      status: dto.status,
      ...(dto.followUpDate && { followUpDate: new Date(dto.followUpDate) }),
      ...(historyEntry && { historyEntry }),
    });
    if (!updated) throw new NotFoundException('Lead not found');
    return updated;
  }

  async assign(id: string, dto: AssignLeadDto, user: RequestUser): Promise<LeadDocument> {
    const lead = await this.leadsRepository.findById(id);
    if (!lead) throw new NotFoundException('Lead not found');

    // PPC users are partitioned by the lead creator's job (ppc vs seoPpc)
    if (user.role === UserRole.PPC) {
      await this.assertPpcVisibility(lead, user);
    }

    const currentAssignedId = (lead.assignedTo as any)?._id?.toString() ?? lead.assignedTo?.toString();
    if (currentAssignedId && currentAssignedId === dto.assignedTo) {
      throw new BadRequestException('This lead is already assigned to this user');
    }

    let newStatus: LeadStatus;

    if (user.role === UserRole.PPC) {
      newStatus = await this.resolvePpcAssignStatus(dto.assignedTo);
    } else if (user.role === UserRole.TEAMLEAD) {
      await this.assertTeamFrontsellUser(dto.assignedTo, user._id);
      newStatus = LeadStatus.ASSIGNED;
    } else {
      await this.assertFrontsellUser(dto.assignedTo);
      newStatus = LeadStatus.ASSIGNED;
    }

    const updatePayload: Record<string, any> = {
      assignedTo: new Types.ObjectId(dto.assignedTo),
      status: newStatus,
    };
    if (newStatus === LeadStatus.ASSIGNED) {
      updatePayload.assignedAt = new Date();
    }

    const updated = await this.leadsRepository.update(id, updatePayload);
    if (!updated) throw new NotFoundException('Lead not found');
    void this.notificationsService.notifyLeadAssigned(updated, dto.assignedTo);
    return updated;
  }

  async bulkAssign(dto: BulkAssignDto, user: RequestUser): Promise<{ modifiedCount: number }> {
    if (!dto.leadIds.length) throw new BadRequestException('No leads selected');

    let bulkStatus: LeadStatus;
    if (user.role === UserRole.TEAMLEAD) {
      await this.assertTeamFrontsellUser(dto.assignedTo, user._id);
      bulkStatus = LeadStatus.ASSIGNED;
    } else if (user.role === UserRole.PPC) {
      bulkStatus = await this.resolvePpcAssignStatus(dto.assignedTo);
    } else {
      await this.assertFrontsellUser(dto.assignedTo);
      bulkStatus = LeadStatus.ASSIGNED;
    }

    // PPC users can only bulk-assign leads within their partition (ppc vs seoPpc)
    const ppcVisibility = await this.getPpcVisibilityFilter(user);

    const leadObjectIds = dto.leadIds.map((id) => new Types.ObjectId(id));
    const modifiedCount = await this.leadsRepository.bulkAssign(
      leadObjectIds,
      new Types.ObjectId(dto.assignedTo),
      bulkStatus,
      ppcVisibility,
    );
    if (modifiedCount > 0) {
      void this.notificationsService.notifyLeadsBulkAssigned(modifiedCount, dto.assignedTo);
    }
    return { modifiedCount };
  }

  async getDistinctLocations() {
    return this.leadsRepository.getDistinctLocations();
  }

  async remove(id: string, user: RequestUser): Promise<LeadDocument> {
    // PPC users are partitioned by the lead creator's job (ppc vs seoPpc)
    if (user.role === UserRole.PPC) {
      const lead = await this.leadsRepository.findById(id);
      if (!lead) throw new NotFoundException('Lead not found');
      await this.assertPpcVisibility(lead, user);
    }
    const deleted = await this.leadsRepository.softDelete(id);
    if (!deleted) throw new NotFoundException('Lead not found');
    return deleted;
  }

  async getTodayStats(user: RequestUser) {
    const createdByFilter =
      user.role === UserRole.PPC ? new Types.ObjectId(user._id) : undefined;
    return this.leadsRepository.getTodayStats(createdByFilter);
  }

  async getAssignableUsers(user: RequestUser) {
    if (user.role === UserRole.TEAMLEAD) {
      return this.getTeamLeadAssignableUsers(user._id);
    }
    if (user.role === UserRole.PPC) {
      const [frontsellUsers, teamLeads] = await Promise.all([
        this.leadsRepository.getFrontsellUsers(),
        this.leadsRepository.getTeamLeads(),
      ]);
      return { frontsellUsers, teamLeads };
    }
    return this.leadsRepository.getFrontsellUsers();
  }

  async getTeamLeadDashboard(userId: string) {
    const team = await this.teamsRepository.findByTeamLead(userId);

    let frontsellUserIds: Types.ObjectId[] = [];
    let teamTarget: number | null = null;

    if (team) {
      teamTarget = team.target ?? null;
      const teamUserIds = (team.users as any[]).map(
        (u: any) => new Types.ObjectId(u._id ? u._id.toString() : u.toString()),
      );
      if (teamUserIds.length > 0) {
        const frontsellUsers = await this.leadsRepository.getFrontsellUsersByIds(teamUserIds);
        frontsellUserIds = frontsellUsers.map((u) => new Types.ObjectId((u._id as any).toString()));
      }
    }

    const dashboardData = await this.leadsRepository.getTeamLeadDashboard(frontsellUserIds);

    return {
      ...dashboardData,
      teamTarget,
    };
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /**
   * PPC visibility partition by lead creator's job.
   * Returns a filter fragment on `createdBy`:
   *  - seoPpc user → only leads created by seoPpc users
   *  - regular PPC user → all leads except those created by seoPpc users
   * Returns {} for Admin / non-PPC roles (no restriction).
   */
  private async getPpcVisibilityFilter(user: RequestUser): Promise<Record<string, any>> {
    if (user.role !== UserRole.PPC) return {};
    const seoPpcIds = await this.leadsRepository.getSeoPpcUserIds();
    if (user.job === JobRole.SEOPPC) {
      return { createdBy: { $in: seoPpcIds } };
    }
    return seoPpcIds.length ? { createdBy: { $nin: seoPpcIds } } : {};
  }

  /** Enforce the PPC vs SEO-PPC partition on a single lead. */
  private async assertPpcVisibility(lead: LeadDocument, user: RequestUser): Promise<void> {
    const seoPpcIds = await this.leadsRepository.getSeoPpcUserIds();
    const createdById =
      (lead.createdBy as any)?._id?.toString() ?? lead.createdBy?.toString();
    const isSeoLead = seoPpcIds.some((id) => id.toString() === createdById);

    if (user.job === JobRole.SEOPPC) {
      if (!isSeoLead) {
        throw new ForbiddenException('You can only access SEO-PPC leads');
      }
    } else if (isSeoLead) {
      throw new ForbiddenException('You cannot access SEO-PPC leads');
    }
  }

  private async assertAccess(lead: LeadDocument, user: RequestUser): Promise<void> {
    // Admin and the read-only Management role can view any lead.
    if (user.role === UserRole.ADMIN || user.role === UserRole.MANAGEMENT) return;

    if (user.role === UserRole.PPC) {
      await this.assertPpcVisibility(lead, user);
      // TEMP hardcode: a brand-restricted PPC may only touch their own brands.
      const allowed = allowedBrandsForUser(user);
      if (allowed) {
        const leadBrandId =
          (lead.brandId as any)?._id?.toString() ?? lead.brandId?.toString();
        if (!allowed.includes(leadBrandId)) {
          throw new ForbiddenException(
            'You can only access leads for your assigned brands',
          );
        }
      }
      return;
    }

    if (user.role === UserRole.USER) {
      const assignedToId = (lead.assignedTo as any)?._id?.toString() ?? lead.assignedTo?.toString();
      if (assignedToId !== user._id.toString()) {
        throw new ForbiddenException('You can only access leads assigned to you');
      }
      return;
    }

    if (user.role === UserRole.TEAMLEAD) {
      const assignedToId = (lead.assignedTo as any)?._id?.toString() ?? lead.assignedTo?.toString();
      // Allow if lead is assigned directly to this TeamLead
      if (assignedToId === user._id.toString()) return;
      // Allow if lead is assigned to one of their frontsell team members
      const teamMemberIds = await this.getTeamFrontsellIds(user._id);
      if (teamMemberIds.some((id) => id.toString() === assignedToId)) return;
      throw new ForbiddenException('You can only access leads assigned to you or your team');
    }

    throw new ForbiddenException('Access denied');
  }

  private async resolvePpcAssignStatus(targetUserId: string): Promise<LeadStatus> {
    const target = await this.leadsRepository.getUserById(targetUserId);
    if (!target) throw new BadRequestException('User not found');

    if (target.role === UserRole.TEAMLEAD) {
      return LeadStatus.ASSIGN_TO_LEAD;
    }
    if (target.role === UserRole.USER && target.job === JobRole.FRONTSELL) {
      return LeadStatus.ASSIGNED;
    }
    throw new BadRequestException('PPC can only assign leads to a TeamLead or a frontsell user');
  }

  private async assertTeamLeadUser(userId: string): Promise<void> {
    const user = await this.leadsRepository.getUserById(userId);
    if (!user || user.role !== UserRole.TEAMLEAD) {
      throw new BadRequestException('Leads can only be assigned to a TeamLead by PPC');
    }
  }

  private async assertFrontsellUser(userId: string): Promise<void> {
    const users = await this.leadsRepository.getFrontsellUsers();
    const isFrontsell = users.some((u) => u._id.toString() === userId);
    if (!isFrontsell) {
      throw new BadRequestException('Leads can only be assigned to frontsell team members');
    }
  }

  private async assertTeamFrontsellUser(assignedUserId: string, teamLeadId: string): Promise<void> {
    const team = await this.teamsRepository.findByTeamLead(teamLeadId);
    if (!team) throw new BadRequestException('You are not assigned to any team');

    const teamUserIds = (team.users as any[]).map((u: any) =>
      u._id ? u._id.toString() : u.toString(),
    );

    console.log('[assertTeamFrontsellUser] assignedUserId:', assignedUserId, typeof assignedUserId);
    console.log('[assertTeamFrontsellUser] teamUserIds:', teamUserIds);

    if (!teamUserIds.includes(assignedUserId)) {
      throw new ForbiddenException('You can only assign leads to members of your team');
    }

    const frontsellUsers = await this.leadsRepository.getFrontsellUsersByIds(
      teamUserIds.map((id) => new Types.ObjectId(id)),
    );
    const isFrontsell = frontsellUsers.some((u) => (u._id as any).toString() === assignedUserId);
    if (!isFrontsell) {
      throw new BadRequestException('Leads can only be assigned to frontsell team members');
    }
  }

  private async getTeamLeadAssignableUsers(teamLeadId: string) {
    const team = await this.teamsRepository.findByTeamLead(teamLeadId);
    if (!team || !(team.users as any[]).length) return [];

    const teamUserIds = (team.users as any[]).map(
      (u: any) => new Types.ObjectId(u._id ? u._id.toString() : u.toString()),
    );

    return this.leadsRepository.getFrontsellUsersByIds(teamUserIds);
  }

  private async getTeamFrontsellIds(teamLeadId: string): Promise<Types.ObjectId[]> {
    const team = await this.teamsRepository.findByTeamLead(teamLeadId);
    if (!team || !(team.users as any[]).length) return [];

    const teamUserIds = (team.users as any[]).map(
      (u: any) => new Types.ObjectId(u._id ? u._id.toString() : u.toString()),
    );
    const frontsellUsers = await this.leadsRepository.getFrontsellUsersByIds(teamUserIds);
    return frontsellUsers.map((u) => new Types.ObjectId((u._id as any).toString()));
  }
}

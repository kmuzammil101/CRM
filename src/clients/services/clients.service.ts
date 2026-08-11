import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ClientsRepository } from '../repositories/clients.repository';
import {
  AccountStatsQueryDto,
  AssignClientDto,
  CreateClientDto,
  UpdateClientDto,
} from '../dto/client.dto';
import { Client, ClientDocument } from '../schemas/client.schema';
import { TeamsRepository } from '../../teams/repositories/teams.repository';
import { TeamMonthsRepository } from '../../team-months/repositories/team-months.repository';
import { UserRole } from '../../users/schemas/user.schema';
import { Types } from 'mongoose';

interface Actor {
  _id: string;
  role: UserRole;
}

@Injectable()
export class ClientsService {
  constructor(
    private clientsRepository: ClientsRepository,
    private teamsRepository: TeamsRepository,
    private teamMonthsRepository: TeamMonthsRepository,
  ) { }

  async create(
    createClientDto: CreateClientDto,
    userId: string,
  ): Promise<ClientDocument> {
    // A client is identified by email and can belong to multiple brands.
    // If one already exists with this email, we don't error — we just attach
    // the new brand to it (e.g. client created under "ABC", then under "XYZ"
    // → the single client now has both brands).
    const existing = await this.clientsRepository.findByEmail(
      createClientDto.email,
    );
    if (existing) {
      return this.attachBrand(existing, createClientDto.brandId);
    }

    try {
      return await this.clientsRepository.create({
        ...createClientDto,
        brandIds: [createClientDto.brandId] as any,
        userId: userId as any,
      } as any);
    } catch (error: any) {
      // Concurrent create with the same email — fall back to attaching the brand.
      if (error?.code === 11000 || error?.keyPattern?.email) {
        const raced = await this.clientsRepository.findByEmail(
          createClientDto.email,
        );
        if (raced) return this.attachBrand(raced, createClientDto.brandId);
        throw new ConflictException('A client with this email already exists.');
      }
      throw error;
    }
  }

  /**
   * Adds `brandId` to an existing client's brand set (idempotent) and returns
   * the updated, populated client. Folds the legacy primary `brandId` into
   * `brandIds` so older records become multi-brand-ready on first touch.
   */
  private async attachBrand(
    client: ClientDocument,
    brandId: string,
  ): Promise<ClientDocument> {
    const set = new Set<string>(
      (client.brandIds ?? []).map((b: any) => b.toString()),
    );
    if (client.brandId) set.add((client.brandId as any).toString());
    set.add(brandId);

    const brandIds = Array.from(set).map((id) => new Types.ObjectId(id));
    const updated = await this.clientsRepository.update(
      (client._id as any).toString(),
      { brandIds } as any,
    );
    return updated ?? client;
  }

  /**
   * Ensures the populated `brandIds` array always contains the primary
   * `brandId` (deduped by id), so the frontend sees the full brand list.
   */
  private mergeBrands(client: any): any {
    const list = [...(client.brandIds ?? [])];
    if (client.brandId) {
      const primaryId = (client.brandId._id ?? client.brandId).toString();
      const present = list.some(
        (b: any) => (b._id ?? b).toString() === primaryId,
      );
      if (!present) list.unshift(client.brandId);
    }
    client.brandIds = list;
    return client;
  }

  async findAll(
    firstName?: string,
    lastName?: string,
    email?: string,
    brandId?: string,
    page = 1,
    limit = 10,
    search?: string,
  ) {
    const query: any = {};
    const and: any[] = [];
    if (firstName) query.firstName = new RegExp(firstName, 'i');
    if (lastName) query.lastName = new RegExp(lastName, 'i');
    if (email) query.email = new RegExp(email, 'i');
    if (brandId) {
      // Match the brand whether it's the primary `brandId` or in `brandIds`,
      // so a multi-brand client appears under every brand it belongs to.
      const ids = [brandId, new Types.ObjectId(brandId)];
      and.push({
        $or: [{ brandId: { $in: ids } }, { brandIds: { $in: ids } }],
      });
    }

    const searchOr = this.buildSearchOr(search);
    if (searchOr) and.push({ $or: searchOr });
    if (and.length) query.$and = and;

    const skip = (page - 1) * limit;
    const { data, total } = await this.clientsRepository.findAll(
      query,
      skip,
      limit,
    );

    // Bulk-fetch revenue stats for the current page of clients (one aggregation, not N queries)
    const clientIds = data.map((c) => (c._id as any).toString());
    const statsMap = await this.clientsRepository.getRevenueStats(clientIds);

    const enrichedData = data.map((clientDoc) => {
      const client = clientDoc.toObject();
      const clientId = (client._id as any).toString();
      const stats = statsMap.get(clientId) ?? {
        totalRevenue: 0,
        amountPaid: 0,
        amountRemaining: 0,
        invoiceCount: 0,
      };
      return this.mergeBrands({ ...client, ...stats });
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

  /**
   * Builds a free-text `$or` across first name, last name, email, and the full
   * "First Last" name. Spaces become `.*` so "Enueshike Peter" matches the
   * concatenated first+last name even though they live in separate fields.
   * Returns null for blank/whitespace-only terms.
   */
  private buildSearchOr(search?: string): any[] | null {
    const term = search?.trim();
    if (!term) return null;
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(escaped.replace(/\s+/g, '.*'), 'i');
    return [
      { firstName: rx },
      { lastName: rx },
      { email: rx },
      {
        $expr: {
          $regexMatch: {
            input: { $concat: ['$firstName', ' ', '$lastName'] },
            regex: rx,
          },
        },
      },
    ];
  }

  /**
   * "My Clients": clients I created OR clients assigned to me. The assignedTo
   * clause means an upsell rep (who receives clients by assignment rather than
   * creating them) sees their handed-off clients here too.
   */
  async findMyClients(userId: string, page = 1, limit = 10, search?: string) {
    const me = new Types.ObjectId(userId);
    const visibility = { $or: [{ userId: me }, { assignedTo: me }] };

    const searchOr = this.buildSearchOr(search);
    // Combine with search via $and so the two $or clauses don't clobber.
    const query = searchOr
      ? { $and: [visibility, { $or: searchOr }] }
      : visibility;

    return this.listEnriched(query, page, limit);
  }

  // ─── Team clients (TeamLead) ─────────────────────────────────────────────

  /**
   * Clients the TeamLead's team is working: created by a team member OR assigned
   * to one (so a client assigned into the team shows here even if it was created
   * outside it). Includes the TeamLead's own id in the member set.
   */
  async getTeamClients(
    teamLeadId: string,
    page = 1,
    limit = 10,
    search?: string,
  ) {
    const team = await this.teamsRepository.findByTeamLead(teamLeadId);
    if (!team) {
      throw new NotFoundException('No team found assigned to you');
    }

    const memberIdStrings = [
      teamLeadId, // Include the Team Lead's own ID
      ...(team.users as any[]).map((u: any) => u._id?.toString() ?? u.toString()),
    ];

    const ids: Types.ObjectId[] = Array.from(new Set(memberIdStrings)).map(
      (id: string) => new Types.ObjectId(id),
    );

    // Created by the team OR assigned to a team member.
    const visibility = {
      $or: [{ userId: { $in: ids } }, { assignedTo: { $in: ids } }],
    };
    const searchOr = this.buildSearchOr(search);
    const query = searchOr
      ? { $and: [visibility, { $or: searchOr }] }
      : visibility;

    return this.listEnriched(query, page, limit);
  }

  // ─── Assignment ───────────────────────────────────────────────────────────

  /**
   * Assign (or reassign) a client to a User/TeamLead.
   *  - Admin/SubAdmin may assign any client to any User or TeamLead.
   *  - TeamLead may assign a client that their team "owns" — i.e. one currently
   *    assigned to the TeamLead/a team member, OR one *created* by a team member
   *    (e.g. a frontsell rep closed it) — and only to a User within their own
   *    team (upsell users qualify, since they are role User). This lets a
   *    TeamLead route a frontsell-closed client straight to upsell without
   *    waiting for an Admin to assign it first.
   * Reassignment is always allowed (assignedTo is overwritten).
   */
  async assign(clientId: string, dto: AssignClientDto, actor: Actor) {
    const client = await this.clientsRepository.findById(clientId);
    if (!client) throw new NotFoundException('Client not found');

    const target = await this.clientsRepository.findUserById(dto.assignedTo);
    if (!target) throw new NotFoundException('Target user not found');
    if (target.role !== UserRole.USER && target.role !== UserRole.TEAMLEAD) {
      throw new BadRequestException(
        'Clients can only be assigned to a User or TeamLead',
      );
    }

    const isAdmin =
      actor.role === UserRole.ADMIN || actor.role === UserRole.SUB_ADMIN;

    if (!isAdmin) {
      if (actor.role !== UserRole.TEAMLEAD) {
        throw new ForbiddenException('You are not allowed to assign clients');
      }
      const teamUserIds = await this.getTeamUserIds(actor._id);
      const holderIds = new Set([actor._id, ...teamUserIds]);
      const currentAssignee = this.assigneeIdOf(client);
      const creator = this.creatorIdOf(client);

      // The team "owns" the client if it's assigned into the team OR was created
      // by a team member (frontsell rep who closed it).
      const owns =
        (currentAssignee && holderIds.has(currentAssignee)) ||
        (creator && holderIds.has(creator));
      if (!owns) {
        throw new ForbiddenException(
          'You can only assign clients created by or assigned to your team',
        );
      }
      if (target.role !== UserRole.USER || !teamUserIds.includes(dto.assignedTo)) {
        throw new ForbiddenException(
          'You can only assign to a User in your own team',
        );
      }
    }

    const updated = await this.clientsRepository.assign(
      clientId,
      new Types.ObjectId(dto.assignedTo),
      new Types.ObjectId(actor._id),
    );
    return this.mergeBrands((updated ?? client).toObject());
  }

  /**
   * "Unassigned" tab: clients that have paid at least one invoice AND have no
   * assignee yet. Admin/SubAdmin only.
   */
  async findUnassigned(page = 1, limit = 10, search?: string) {
    const paidIds = await this.clientsRepository.getPaidClientIds();
    const objectIds = paidIds
      .filter((id) => Types.ObjectId.isValid(id))
      .map((id) => new Types.ObjectId(id));

    if (objectIds.length === 0) return this.emptyPage();

    const query: any = { assignedTo: null, _id: { $in: objectIds } };
    const searchOr = this.buildSearchOr(search);
    if (searchOr) query.$or = searchOr;

    return this.listEnriched(query, page, limit);
  }

  /**
   * Assignment-scoped listing for the TeamLead/User client view.
   *  - TeamLead: clients assigned to themselves/their team OR *created* by a
   *    team member (so frontsell-closed clients show here too, ready to route to
   *    upsell). This is a superset that combines the assignment + creator views.
   *  - User: clients assigned to themselves.
   *  - Admin/SubAdmin: all assigned clients.
   */
  async getAssignedClients(
    actor: Actor,
    page = 1,
    limit = 10,
    search?: string,
  ) {
    const searchOr = this.buildSearchOr(search);
    let query: any;

    if (actor.role === UserRole.TEAMLEAD) {
      const teamUserIds = await this.getTeamUserIds(actor._id);
      const ids = [actor._id, ...teamUserIds].map(
        (id) => new Types.ObjectId(id),
      );
      // Assigned into the team OR created by a team member.
      const visibility = {
        $or: [{ assignedTo: { $in: ids } }, { userId: { $in: ids } }],
      };
      // Combine with search via $and so the two $or clauses don't clobber.
      query = searchOr
        ? { $and: [visibility, { $or: searchOr }] }
        : visibility;
    } else if (actor.role === UserRole.USER) {
      query = { assignedTo: new Types.ObjectId(actor._id) };
      if (searchOr) query.$or = searchOr;
    } else {
      query = { assignedTo: { $ne: null } };
      if (searchOr) query.$or = searchOr;
    }

    return this.listEnriched(query, page, limit);
  }

  /**
   * Eligible assignees for the dropdown: Admin/SubAdmin get all Users +
   * TeamLeads; a TeamLead gets only the Users in their own team.
   */
  async getAssignableUsers(actor: Actor) {
    if (actor.role === UserRole.ADMIN || actor.role === UserRole.SUB_ADMIN) {
      return this.clientsRepository.findAssignableUsers([
        UserRole.USER,
        UserRole.TEAMLEAD,
      ]);
    }
    if (actor.role === UserRole.TEAMLEAD) {
      const teamUserIds = await this.getTeamUserIds(actor._id);
      if (teamUserIds.length === 0) return [];
      return this.clientsRepository.findAssignableUsers(
        [UserRole.USER],
        teamUserIds.map((id) => new Types.ObjectId(id)),
      );
    }
    throw new ForbiddenException('You are not allowed to view assignable users');
  }

  /** Team member user ids (strings) for a TeamLead; empty if they have no team. */
  private async getTeamUserIds(teamLeadId: string): Promise<string[]> {
    const team = await this.teamsRepository.findByTeamLead(teamLeadId);
    if (!team) return [];
    return (team.users as any[]).map(
      (u: any) => u._id?.toString() ?? u.toString(),
    );
  }

  /** Current assignee id of a (possibly populated) client, or null. */
  private assigneeIdOf(client: ClientDocument): string | null {
    const a: any = client.assignedTo;
    if (!a) return null;
    return (a._id ?? a).toString();
  }

  /** Creator (userId) id of a (possibly populated) client, or null. */
  private creatorIdOf(client: ClientDocument): string | null {
    const u: any = client.userId;
    if (!u) return null;
    return (u._id ?? u).toString();
  }

  private emptyPage() {
    return {
      data: [],
      totalDocuments: 0,
      totalPages: 0,
      previousPage: null,
      nextPage: null,
    };
  }

  /** Shared paginate + revenue-stats enrichment used by the assignment views. */
  private async listEnriched(query: any, page: number, limit: number) {
    const skip = (page - 1) * limit;
    const { data, total } = await this.clientsRepository.findAll(
      query,
      skip,
      limit,
    );

    const clientIds = data.map((c) => (c._id as any).toString());
    const statsMap = await this.clientsRepository.getRevenueStats(clientIds);

    const enrichedData = data.map((clientDoc) => {
      const client = clientDoc.toObject();
      const clientId = (client._id as any).toString();
      const stats = statsMap.get(clientId) ?? {
        totalRevenue: 0,
        amountPaid: 0,
        amountRemaining: 0,
        invoiceCount: 0,
      };
      return this.mergeBrands({ ...client, ...stats });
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

  // ─── Account stats (Clients dashboard cards) ─────────────────────────────

  /**
   * Powers the Clients-page stat cards for Admin/SubAdmin:
   *  - newAccounts:       clients whose FIRST payment landed in the period
   *  - accountsValue:     Σ amountPaid on those clients' invoices (money in)
   *  - remainingPayments: Σ (totalAmount − amountPaid) on those clients
   *
   * Period = the team's Team-Month (startDate→endDate, or →now if still open)
   * when a teamId is given and a matching label exists; otherwise the calendar
   * month. teamId omitted = All Teams (no team scoping). Amounts are raw invoice
   * currency sums, consistent with the clients list revenue stats.
   */
  async getAccountStats(query: AccountStatsQueryDto) {
    const now = new Date();
    const year = query.year ?? now.getUTCFullYear();
    const month = query.month ?? now.getUTCMonth() + 1;
    const label = `${year}-${String(month).padStart(2, '0')}`;

    // Team scoping → the set of client ids that belong to the team.
    let clientIdFilter: string[] | null = null;
    if (query.teamId) {
      const team = await this.teamsRepository.findById(query.teamId);
      if (!team) throw new NotFoundException('Team not found');
      const members = [team.assignTeamLead, ...((team.users as any[]) ?? [])]
        .filter(Boolean)
        .map((u: any) => new Types.ObjectId((u._id ?? u).toString()));
      clientIdFilter = await this.clientsRepository.findClientIdsByMembers(
        members,
      );
    }

    // Date range: prefer the team's flexible Team-Month period for this label.
    let start: Date;
    let end: Date;
    let periodType: 'team-month' | 'calendar' = 'calendar';
    const teamMonth = query.teamId
      ? await this.teamMonthsRepository.findByTeamAndLabel(query.teamId, label)
      : null;
    if (teamMonth) {
      start = teamMonth.startDate;
      end = teamMonth.endDate ?? new Date();
      periodType = 'team-month';
    } else {
      start = new Date(Date.UTC(year, month - 1, 1));
      end = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999));
    }

    const newAccountIds = await this.clientsRepository.getNewAccountClientIds(
      start,
      end,
      clientIdFilter,
    );
    const { paid, total } =
      await this.clientsRepository.sumInvoiceTotalsForClients(newAccountIds);

    return {
      period: { label, type: periodType, start, end },
      newAccounts: newAccountIds.length,
      accountsValue: paid,
      remainingPayments: Math.max(0, total - paid),
    };
  }

  async findOne(id: string) {
    const client = await this.clientsRepository.findById(id);
    if (!client) throw new NotFoundException('Client not found');
    return this.mergeBrands(client.toObject());
  }

  async remove(id: string): Promise<ClientDocument> {
    const deleted = await this.clientsRepository.softDelete(id);
    if (!deleted) throw new NotFoundException('Client not found');
    return deleted;
  }

  async update(
    id: string,
    updateClientDto: UpdateClientDto,
  ): Promise<ClientDocument> {
    try {
      const updated = await this.clientsRepository.update(
        id,
        updateClientDto as any,
      );
      if (!updated) throw new NotFoundException('Client not found');
      return updated;
    } catch (error: any) {
      if (error?.code === 11000 || error?.keyPattern?.email) {
        throw new ConflictException('A client with this email already exists.');
      }
      throw error;
    }
  }
}

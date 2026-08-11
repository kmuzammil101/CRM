import { ForbiddenException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  Invoice,
  InvoiceDocument,
  InvoiceStatus,
} from '../../invoices/schemas/invoice.schema';
import { User, UserDocument, UserRole } from '../../users/schemas/user.schema';
import { Client, ClientDocument } from '../../clients/schemas/client.schema';
import { TeamsRepository } from '../../teams/repositories/teams.repository';

/** Escapes regex metacharacters so user input matches literally. */
export function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A requester as seen by the dispute list/detail endpoints. */
export interface ScopeUser {
  _id: string;
  role: string;
}

/**
 * UTC [start, end] range for a "YYYY-MM" month string, or null if not given /
 * malformed. end is 23:59:59.999 of the month's last day.
 */
export function monthRangeUtc(
  month?: string,
): { start: Date; end: Date } | null {
  if (!month) return null;
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!m) return null;
  const year = Number(m[1]);
  const mon = Number(m[2]); // 1-12
  return {
    start: new Date(Date.UTC(year, mon - 1, 1, 0, 0, 0, 0)),
    end: new Date(Date.UTC(year, mon, 0, 23, 59, 59, 999)),
  };
}

/**
 * Adds a flat `clientName` (and normalized `client` object) to a refund/
 * chargeback record for list/detail responses. The client is resolved from the
 * record's own populated `clientId` (chargebacks) first, then falling back to
 * the invoice's populated client (`invoiceId.clientId`) — which is how refunds
 * (and invoice-targeted chargebacks) reach the client. Accepts a Mongoose doc
 * or a plain object; returns a plain object.
 */
export function attachClientName(record: any): any {
  const o =
    record && typeof record.toObject === 'function'
      ? record.toObject()
      : { ...record };

  const isClient = (c: any) =>
    c && typeof c === 'object' && (c.firstName != null || c.lastName != null);

  const direct = isClient(o.clientId) ? o.clientId : null;
  const viaInvoice =
    o.invoiceId && isClient(o.invoiceId.clientId) ? o.invoiceId.clientId : null;
  const client = direct || viaInvoice || null;

  o.client = client
    ? {
        firstName: client.firstName ?? null,
        lastName: client.lastName ?? null,
        email: client.email ?? null,
      }
    : null;
  o.clientName = client
    ? [client.firstName, client.lastName].filter(Boolean).join(' ').trim() ||
      null
    : null;

  return o;
}

/**
 * Shared read helpers used by both the refunds and chargebacks services —
 * invoice/user/client lookups plus the name/number → id resolvers for search.
 */
@Injectable()
export class DisputesSupportRepository {
  constructor(
    @InjectModel(Invoice.name)
    private readonly invoiceModel: Model<InvoiceDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Client.name)
    private readonly clientModel: Model<ClientDocument>,
    private readonly teamsRepository: TeamsRepository,
  ) {}

  /** Roles that see every refund/chargeback (no per-rep scoping). */
  private static readonly UNSCOPED_ROLES = new Set<string>([
    UserRole.ADMIN,
    UserRole.SUB_ADMIN,
    UserRole.BILLING,
    UserRole.MANAGEMENT,
  ]);

  /** Non-deleted invoice ids created by any of the given users. */
  async findInvoiceIdsByCreators(
    userIds: (string | Types.ObjectId)[],
  ): Promise<Types.ObjectId[]> {
    if (!userIds.length) return [];
    return this.invoiceModel.distinct('_id', {
      isDeleted: false,
      createdBy: {
        $in: userIds.map((id) => new Types.ObjectId(id.toString())),
      },
    });
  }

  /**
   * The user ids a requester is allowed to see disputes for:
   *  - USER      → just themselves
   *  - TEAMLEAD  → every member of their team + themselves
   * Returns [] for unscoped roles (they aren't scoped by user).
   */
  async resolveScopeUserIds(user: ScopeUser): Promise<string[]> {
    if (user.role === UserRole.TEAMLEAD) {
      const team = await this.teamsRepository.findByTeamLead(user._id);
      const memberIds = ((team?.users as any[]) ?? []).map((u) =>
        (u._id ? u._id : u).toString(),
      );
      return Array.from(new Set([user._id, ...memberIds]));
    }
    return [user._id];
  }

  /**
   * Builds the ownership filter for a scoped requester (USER / TEAMLEAD):
   * a dispute is theirs if it's on an invoice one of their reps CREATED, or if
   * one of their reps was hit by the deduction (repA/repB). Returns null for
   * unscoped roles (Admin/SubAdmin/Billing/Management) — meaning "see all".
   */
  async buildScopeFilter(
    user?: ScopeUser,
  ): Promise<Record<string, any> | null> {
    if (!user || DisputesSupportRepository.UNSCOPED_ROLES.has(user.role)) {
      return null;
    }
    const ownerIds = await this.resolveScopeUserIds(user);
    const ownerObjIds = ownerIds.map((id) => new Types.ObjectId(id));
    const invoiceIds = await this.findInvoiceIdsByCreators(ownerIds);
    return {
      $or: [
        { invoiceId: { $in: invoiceIds } },
        { 'deduction.repA': { $in: ownerObjIds } },
        { 'deduction.repB': { $in: ownerObjIds } },
      ],
    };
  }

  /**
   * Guards single-record access for scoped roles (USER / TEAMLEAD). A dispute is
   * viewable if it's on an invoice one of the requester's reps created, or a rep
   * of theirs was hit by the deduction. Unscoped roles always pass. Throws
   * ForbiddenException otherwise. `record` is expected to be a populated
   * refund/chargeback (invoiceId → createdBy, deduction.repA/repB → user docs).
   */
  async assertDisputeAccess(record: any, user?: ScopeUser): Promise<void> {
    if (!user || DisputesSupportRepository.UNSCOPED_ROLES.has(user.role)) {
      return;
    }
    const ownerIds = new Set(await this.resolveScopeUserIds(user));

    const idOf = (v: any): string | undefined =>
      v == null ? undefined : (v._id ? v._id : v).toString();

    const creatorId = idOf(record.invoiceId?.createdBy ?? record.invoiceId);
    // record.invoiceId may be populated (has createdBy) or just an id; when it's
    // just an id we can't derive the creator, so fall back to the deduction reps.
    const repAId = idOf(record.deduction?.repA);
    const repBId = idOf(record.deduction?.repB);

    const allowed =
      (creatorId !== undefined && ownerIds.has(creatorId)) ||
      (repAId !== undefined && ownerIds.has(repAId)) ||
      (repBId !== undefined && ownerIds.has(repBId));

    if (!allowed) {
      throw new ForbiddenException(
        'You are not allowed to view this record',
      );
    }
  }

  findInvoiceById(id: string): Promise<InvoiceDocument | null> {
    return this.invoiceModel
      .findOne({ _id: id, isDeleted: false })
      .populate('createdBy', 'name email role job')
      .exec();
  }

  findUserById(id: string): Promise<UserDocument | null> {
    return this.userModel
      .findOne({ _id: id, isDeleted: false })
      .select('name email role job')
      .exec();
  }

  findClientById(id: string): Promise<ClientDocument | null> {
    return this.clientModel.findOne({ _id: id, isDeleted: false }).exec();
  }

  /**
   * A client's paid or partially-paid, non-deleted invoices (for client-target
   * chargebacks). Partially-paid invoices are eligible because their received
   * amount can still be charged back, capped at what was actually received.
   */
  findClientPaidInvoices(clientId: string): Promise<InvoiceDocument[]> {
    return this.invoiceModel
      .find({
        clientId: new Types.ObjectId(clientId),
        status: { $in: [InvoiceStatus.PAID, InvoiceStatus.PARTIALLY_PAID] },
        isDeleted: false,
      })
      .populate('createdBy', 'name email role job')
      .sort({ createdAt: -1 })
      .exec();
  }

  async findInvoiceIdsByNumber(search: string): Promise<Types.ObjectId[]> {
    return this.invoiceModel.distinct('_id', {
      isDeleted: false,
      invoiceNumber: { $regex: escapeRegex(search), $options: 'i' },
    });
  }

  async findUserIdsByName(name: string): Promise<Types.ObjectId[]> {
    return this.userModel.distinct('_id', {
      isDeleted: false,
      name: { $regex: escapeRegex(name), $options: 'i' },
    });
  }

  /** All active Admin + SubAdmin user IDs (for chargeback notifications). */
  async findAdminSubAdminIds(): Promise<string[]> {
    const users = await this.userModel
      .find({
        role: { $in: ['Admin', 'SubAdmin'] },
        isDeleted: false,
      })
      .select('_id')
      .lean()
      .exec();
    return users.map((u) => (u._id as any).toString());
  }

  /** All active Billing user IDs (for Admin→Billing handoff notifications). */
  async findBillingIds(): Promise<string[]> {
    const users = await this.userModel
      .find({ role: 'Billing', isDeleted: false })
      .select('_id')
      .lean()
      .exec();
    return users.map((u) => (u._id as any).toString());
  }
}

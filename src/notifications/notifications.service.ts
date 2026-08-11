import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { FirebaseService } from '../firebase/firebase.service';
import { UsersRepository } from '../users/repositories/users.repository';
import { TeamsRepository } from '../teams/repositories/teams.repository';
import { InvoiceDocument } from '../invoices/schemas/invoice.schema';
import { LeadDocument } from '../leads/schemas/lead.schema';
import {
  CreateNotificationData,
  NotificationsRepository,
} from './repositories/notifications.repository';
import { NotificationType } from './schemas/notification.schema';
import { BroadcastNotificationDto } from './dto/notification.dto';
import { NotificationsGateway } from './notifications.gateway';

/** Global FCM topic every device is subscribed to — used for broadcast-to-all. */
export const ALL_TOPIC = 'all';

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly firebaseService: FirebaseService,
    private readonly usersRepository: UsersRepository,
    private readonly teamsRepository: TeamsRepository,
    private readonly notificationsRepository: NotificationsRepository,
    private readonly notificationsGateway: NotificationsGateway,
  ) {}

  /**
   * Persists notifications to the recipients' feeds and pushes them live over
   * the socket gateway (new doc + refreshed unread badge for connected users).
   * The socket emit is fire-and-forget so a socket hiccup can never break the
   * calling workflow (payment capture, lead assignment, …).
   */
  private async persistAndEmit(
    recipientIds: string[],
    payload: CreateNotificationData,
  ): Promise<number> {
    const created = await this.notificationsRepository.createForRecipients(
      recipientIds,
      payload,
    );
    if (created.length) {
      this.notificationsGateway
        .emitCreated(created)
        .catch((err) => this.logger.error('socket emit failed', err?.message));
    }
    return created.length;
  }

  // ─── In-app feed (any role — scoped to the requesting user) ───────────────

  async getMyNotifications(
    userId: string,
    page = 1,
    limit = 20,
    unreadOnly = false,
  ) {
    const skip = (page - 1) * limit;
    const [{ data, total }, unreadCount] = await Promise.all([
      this.notificationsRepository.findByRecipient(userId, skip, limit, unreadOnly),
      this.notificationsRepository.countUnread(userId),
    ]);
    const totalPages = Math.ceil(total / limit);
    return {
      data,
      unreadCount,
      totalDocuments: total,
      totalPages,
      previousPage: page > 1 ? page - 1 : null,
      nextPage: page < totalPages ? page + 1 : null,
    };
  }

  async getUnreadCount(userId: string): Promise<{ unreadCount: number }> {
    return { unreadCount: await this.notificationsRepository.countUnread(userId) };
  }

  async markRead(id: string, userId: string) {
    const updated = await this.notificationsRepository.markRead(id, userId);
    if (!updated) throw new NotFoundException('Notification not found');
    // Sync the badge on the user's other tabs/devices (fire-and-forget).
    this.notificationsGateway
      .emitUnreadCount(userId)
      .catch((err) => this.logger.error('socket emit failed', err?.message));
    return updated;
  }

  async markAllRead(userId: string): Promise<{ modifiedCount: number }> {
    const modifiedCount = await this.notificationsRepository.markAllRead(userId);
    this.notificationsGateway
      .emitUnreadCount(userId)
      .catch((err) => this.logger.error('socket emit failed', err?.message));
    return { modifiedCount };
  }

  // ─── Admin broadcast — to everyone or to selected teams ───────────────────

  async broadcast(dto: BroadcastNotificationDto, adminId: string) {
    const data = { ...(dto.data ?? {}), type: NotificationType.BROADCAST };

    if (dto.target === 'all') {
      const recipientIds = await this.usersRepository.findAllActiveIds();
      await this.persistAndEmit(recipientIds, {
        title: dto.title,
        body: dto.body,
        type: NotificationType.BROADCAST,
        data: dto.data ?? null,
        sentBy: adminId,
      });
      // One efficient push to the global topic every device is subscribed to.
      await this.firebaseService.sendToTopic(ALL_TOPIC, dto.title, dto.body, data);
      return { target: 'all', recipients: recipientIds.length };
    }

    // target === 'teams' — resolve current members of the selected teams.
    const recipientIds = await this.teamsRepository.findMemberIdsByTeamIds(
      dto.teamIds ?? [],
    );
    await this.persistAndEmit(recipientIds, {
      title: dto.title,
      body: dto.body,
      type: NotificationType.BROADCAST,
      data: dto.data ?? null,
      sentBy: adminId,
    });
    await this.pushToUsers(recipientIds, dto.title, dto.body, data);
    return { target: 'teams', teamIds: dto.teamIds, recipients: recipientIds.length };
  }

  // ─── Generic targeted notify (persist to feed + FCM push) ─────────────────

  /**
   * Sends a notification to a specific set of users: persists it to their in-app
   * feed and fires an FCM push (pruning stale tokens). Best-effort — safe to call
   * fire-and-forget from workflow steps. Deduplicates recipient ids.
   */
  async notifyUsers(
    recipientIds: string[],
    title: string,
    body: string,
    type: NotificationType,
    data?: Record<string, string>,
    sentBy?: string,
  ): Promise<void> {
    const unique = Array.from(new Set(recipientIds.filter(Boolean)));
    if (!unique.length) return;

    await this.persistAndEmit(unique, {
      title,
      body,
      type,
      data: data ?? null,
      sentBy: sentBy ?? null,
    });
    await this.pushToUsers(unique, title, body, { ...(data ?? {}), type });
  }

  // ─── Admin → single team (all members + the team lead) ────────────────────

  async notifyTeam(
    teamId: string,
    title: string,
    body: string,
    adminId: string,
    data?: Record<string, string>,
  ) {
    const team = await this.teamsRepository.findById(teamId);
    if (!team) throw new NotFoundException('Team not found');

    // Already includes the team lead alongside the members.
    const recipientIds = await this.teamsRepository.findMemberIdsByTeamIds([
      teamId,
    ]);

    await this.persistAndEmit(recipientIds, {
      title,
      body,
      type: NotificationType.BROADCAST,
      data: data ?? null,
      sentBy: adminId,
    });

    const payloadData = { ...(data ?? {}), type: NotificationType.BROADCAST };
    await this.pushToUsers(recipientIds, title, body, payloadData);

    return { teamId, recipients: recipientIds.length };
  }

  /** Sends an FCM push to a set of users (resolving + pruning their tokens). */
  private async pushToUsers(
    userIds: string[],
    title: string,
    body: string,
    data?: Record<string, string>,
  ): Promise<void> {
    const users = await this.usersRepository.findFcmTokensByIds(userIds);
    for (const user of users) {
      if (!user.fcmTokens?.length) continue;
      const stale = await this.firebaseService.sendToTokens(
        user.fcmTokens,
        title,
        body,
        data,
      );
      if (stale.length) {
        await this.usersRepository.removeStaleTokens(user._id.toString(), stale);
      }
    }
  }

  // ─── Invoice Payment ────────────────────────────────────────────────────────

  /**
   * Fires when any payment is received on an invoice (partial or full).
   * Notifies: all Admins + the TeamLead of the user who created the invoice.
   */
  async notifyInvoicePayment(
    invoice: InvoiceDocument,
    amount: number,
    provider: string,
  ): Promise<void> {
    try {
      const createdById = (invoice.createdBy as any)?._id?.toString() ?? invoice.createdBy?.toString();
      if (!createdById) return;

      // Fetch creator name
      const creator = await this.usersRepository.findById(createdById);
      const creatorName = creator?.name ?? 'A user';

      const invoiceNumber = invoice.invoiceNumber;
      const amountStr = `$${amount.toFixed(2)}`;
      const providerStr = provider.charAt(0).toUpperCase() + provider.slice(1);

      const adminBody = `${invoiceNumber}: ${amountStr} paid via ${providerStr} by ${creatorName}`;
      const payloadData = { invoiceId: invoice._id.toString(), type: 'invoice_payment' };

      // ── Notify all Admins ───────────────────────────────────────────────────
      const admins = await this.usersRepository.findAllAdmins();
      await this.persistAndEmit(
        admins.map((a) => a._id.toString()),
        { title: 'Invoice Payment Received', body: adminBody, type: NotificationType.INVOICE_PAYMENT, data: payloadData },
      );
      for (const admin of admins) {
        if (!admin.fcmTokens?.length) continue;
        const stale = await this.firebaseService.sendToTokens(
          admin.fcmTokens,
          'Invoice Payment Received',
          adminBody,
          payloadData,
        );
        if (stale.length) {
          await this.usersRepository.removeStaleTokens(admin._id.toString(), stale);
        }
      }

      // ── Notify all Billing users ────────────────────────────────────────────
      // Placed before the TeamLead block on purpose: that block has early
      // returns (no team / no lead), and Billing must be notified regardless.
      const billingUsers = await this.usersRepository.findAllBilling();
      if (billingUsers.length) {
        await this.persistAndEmit(
          billingUsers.map((b) => b._id.toString()),
          { title: 'Invoice Payment Received', body: adminBody, type: NotificationType.INVOICE_PAYMENT, data: payloadData },
        );
        for (const billing of billingUsers) {
          if (!billing.fcmTokens?.length) continue;
          const stale = await this.firebaseService.sendToTokens(
            billing.fcmTokens,
            'Invoice Payment Received',
            adminBody,
            payloadData,
          );
          if (stale.length) {
            await this.usersRepository.removeStaleTokens(billing._id.toString(), stale);
          }
        }
      }

      // ── Notify the invoice creator (the rep who made it) ────────────────────
      // Placed before the TeamLead block on purpose: that block has early
      // returns (no team / no lead), and the creator must be notified regardless.
      const creatorBody = `Your invoice ${invoiceNumber} received ${amountStr} via ${providerStr}`;
      await this.persistAndEmit([createdById], {
        title: 'Your Invoice Was Paid',
        body: creatorBody,
        type: NotificationType.INVOICE_PAYMENT,
        data: payloadData,
      });
      if (creator?.fcmTokens?.length) {
        const creatorStale = await this.firebaseService.sendToTokens(
          creator.fcmTokens,
          'Your Invoice Was Paid',
          creatorBody,
          payloadData,
        );
        if (creatorStale.length) {
          await this.usersRepository.removeStaleTokens(createdById, creatorStale);
        }
      }

      // ── Notify TeamLead of the invoice creator ──────────────────────────────
      const team = await this.teamsRepository.findByMember(createdById);
      if (!team) return;

      const teamLeadId = (team.assignTeamLead as any)?._id?.toString() ?? team.assignTeamLead?.toString();
      if (!teamLeadId) return;

      const teamLeadBody = `${creatorName}'s invoice ${invoiceNumber} received ${amountStr} via ${providerStr}`;
      await this.persistAndEmit([teamLeadId], {
        title: 'Team Invoice Payment',
        body: teamLeadBody,
        type: NotificationType.INVOICE_PAYMENT,
        data: payloadData,
      });

      const [teamLeadData] = await this.usersRepository.findFcmTokensByIds([teamLeadId]);
      if (!teamLeadData?.fcmTokens?.length) return;

      const stale = await this.firebaseService.sendToTokens(
        teamLeadData.fcmTokens,
        'Team Invoice Payment',
        teamLeadBody,
        payloadData,
      );
      if (stale.length) {
        await this.usersRepository.removeStaleTokens(teamLeadId, stale);
      }
    } catch (err: any) {
      this.logger.error('notifyInvoicePayment failed', err?.message);
    }
  }

  // ─── Lead Assignment ────────────────────────────────────────────────────────

  /**
   * Fires when a single lead is assigned to a user (PPC→TeamLead or TeamLead→Frontsell).
   * Notifies: the user the lead was assigned to.
   */
  async notifyLeadAssigned(
    lead: LeadDocument,
    assignedToId: string,
  ): Promise<void> {
    try {
      const leadName = (lead as any).fullName ?? 'A lead';
      const body = `Lead "${leadName}" has been assigned to you`;
      const payloadData = { leadId: (lead._id as any).toString(), type: 'lead_assigned' };

      // Persist to the feed regardless of push availability.
      await this.persistAndEmit([assignedToId], {
        title: 'New Lead Assigned',
        body,
        type: NotificationType.LEAD_ASSIGNED,
        data: payloadData,
      });

      const [userData] = await this.usersRepository.findFcmTokensByIds([assignedToId]);
      if (!userData?.fcmTokens?.length) return;

      const stale = await this.firebaseService.sendToTokens(
        userData.fcmTokens,
        'New Lead Assigned',
        body,
        payloadData,
      );
      if (stale.length) {
        await this.usersRepository.removeStaleTokens(assignedToId, stale);
      }
    } catch (err: any) {
      this.logger.error('notifyLeadAssigned failed', err?.message);
    }
  }

  // ─── Welcome on Login ───────────────────────────────────────────────────────

  async notifyWelcomeLogin(userId: string, name: string): Promise<void> {
    try {
      const [userData] = await this.usersRepository.findFcmTokensByIds([userId]);
      if (!userData?.fcmTokens?.length) return;

      const stale = await this.firebaseService.sendToTokens(
        userData.fcmTokens,
        'Welcome back!',
        `Hello ${name}, you have successfully logged in.`,
        { type: 'welcome_login' },
      );
      if (stale.length) {
        await this.usersRepository.removeStaleTokens(userId, stale);
      }
    } catch (err: any) {
      this.logger.error('notifyWelcomeLogin failed', err?.message);
    }
  }

  /**
   * Fires when multiple leads are bulk-assigned. Sends one combined notification.
   */
  async notifyLeadsBulkAssigned(
    count: number,
    assignedToId: string,
  ): Promise<void> {
    try {
      const body = `${count} lead${count > 1 ? 's have' : ' has'} been assigned to you`;
      const payloadData = { count: String(count), type: 'leads_bulk_assigned' };

      await this.persistAndEmit([assignedToId], {
        title: 'Leads Assigned',
        body,
        type: NotificationType.LEADS_BULK_ASSIGNED,
        data: payloadData,
      });

      const [userData] = await this.usersRepository.findFcmTokensByIds([assignedToId]);
      if (!userData?.fcmTokens?.length) return;

      const stale = await this.firebaseService.sendToTokens(
        userData.fcmTokens,
        'Leads Assigned',
        body,
        payloadData,
      );
      if (stale.length) {
        await this.usersRepository.removeStaleTokens(assignedToId, stale);
      }
    } catch (err: any) {
      this.logger.error('notifyLeadsBulkAssigned failed', err?.message);
    }
  }
}

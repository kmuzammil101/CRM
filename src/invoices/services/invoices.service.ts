import {
  Injectable,
  NotFoundException,
  BadRequestException,
  InternalServerErrorException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { InvoicesRepository } from '../repositories/invoices.repository';
import {
  CreateInvoiceDto,
  ServiceItemDto,
  PaymentProvider,
  UpdateInvoiceDto,
  UpdateInvoiceStatusDto,
} from '../dto/invoice.dto';
import { InvoiceDocument } from '../schemas/invoice.schema';
import { InvoiceStatus } from '../schemas/invoice.schema';
import { PaymentLog, PaymentLogDocument } from '../schemas/payment-log.schema';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
// Shared axios instance with a hard timeout on every external call (PayPal /
// EasyPay). Aliased as `axios` so all call sites below are unchanged.
import { externalHttp as axios } from '../../common/http/http-client';
import { XMLParser } from 'fast-xml-parser';
import * as crypto from 'crypto';
import {
  User,
  UserDocument,
  UserRole,
  JobRole,
} from '../../users/schemas/user.schema';
import { Model, Types } from 'mongoose';
import { TeamsRepository } from '../../teams/repositories/teams.repository';
import { LeaderboardGateway } from '../../leaderboard/leaderboard.gateway';
import { UpsellLeaderboardGateway } from '../../leaderboard/upsell-leaderboard.gateway';
import { LeadsRepository } from '../../leads/repositories/leads.repository';
import { NotificationsService } from '../../notifications/notifications.service';
import { InjectModel } from '@nestjs/mongoose';
import { Client, ClientDocument } from '../../clients/schemas/client.schema';
import { Brand, BrandDocument } from '../../brands/schemas/brand.schema';
import {
  Merchant,
  MerchantDocument,
} from '../../merchants/schemas/merchant.schema';
import { normalizeProviderName } from '../../common/enums/payment-provider.enum';
import {
  Refund,
  RefundDocument,
} from '../../refunds-chargebacks/schemas/refund.schema';
import {
  Chargeback,
  ChargebackDocument,
} from '../../refunds-chargebacks/schemas/chargeback.schema';
import { CurrencyService } from '../../currency/currency.service';
import { TeamMonthsService } from '../../team-months/services/team-months.service';
import { CommissionSplitsRepository } from '../../commission-splits/repositories/commission-splits.repository';

@Injectable()
export class InvoicesService {
  private readonly logger = new Logger(InvoicesService.name);

  constructor(
    private readonly invoicesRepository: InvoicesRepository,
    private readonly configService: ConfigService,
    private readonly teamsRepository: TeamsRepository,
    private readonly leaderboardGateway: LeaderboardGateway,
    private readonly upsellLeaderboardGateway: UpsellLeaderboardGateway,
    private readonly leadsRepository: LeadsRepository,
    private readonly notificationsService: NotificationsService,
    @InjectModel(Client.name) private readonly clientModel: Model<ClientDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Brand.name) private readonly brandModel: Model<BrandDocument>,
    @InjectModel(Merchant.name)
    private readonly merchantModel: Model<MerchantDocument>,
    @InjectModel(Refund.name)
    private readonly refundModel: Model<RefundDocument>,
    @InjectModel(Chargeback.name)
    private readonly chargebackModel: Model<ChargebackDocument>,
    @InjectModel(PaymentLog.name)
    private readonly paymentLogModel: Model<PaymentLogDocument>,
    private readonly currencyService: CurrencyService,
    private readonly teamMonthsService: TeamMonthsService,
    private readonly commissionSplitsRepository: CommissionSplitsRepository,
  ) { }

  /**
   * Logs a payment-lifecycle event to both stdout and the PaymentLog collection
   * (audit trail). DB persistence is best-effort — a logging failure must never
   * break payment processing.
   */
  private async logPaymentEvent(
    level: 'info' | 'warn' | 'error',
    event: string,
    message: string,
    data: {
      invoiceId?: string | Types.ObjectId | null;
      paypalOrderId?: string | null;
      transactionId?: string | null;
      meta?: Record<string, any> | null;
    } = {},
  ): Promise<void> {
    const logLine = `[${event}] ${message}`;
    if (level === 'error') this.logger.error(logLine, data.meta ?? '');
    else if (level === 'warn') this.logger.warn(logLine);
    else this.logger.log(logLine);

    try {
      await this.paymentLogModel.create({
        level,
        event,
        message,
        invoiceId: data.invoiceId
          ? new Types.ObjectId(data.invoiceId.toString())
          : null,
        paypalOrderId: data.paypalOrderId ?? null,
        transactionId: data.transactionId ?? null,
        meta: data.meta ?? null,
      });
    } catch (err) {
      this.logger.error('Failed to persist payment log', err);
    }
  }

  /**
   * Records/updates a PayPal order's outcome in the invoice's paypalOrderHistory
   * (mirrors easypayTokenHistory). Best-effort — never breaks payment flow.
   */
  private async recordPaypalOrderStatus(
    orderId: string,
    status: string,
    amount?: number,
  ): Promise<void> {
    try {
      await this.invoicesRepository.upsertPaypalOrderHistory(orderId, status, amount);
    } catch (err: any) {
      this.logger.warn(
        `Failed to record PayPal order history (${orderId} → ${status}): ${err?.message}`,
      );
    }
  }

  /**
   * Resolves the billing currency of an invoice. New invoices store `currency`
   * (denormalized from the brand at creation); legacy invoices fall back to the
   * schema default 'USD', which is correct since all historical billing was USD.
   */
  private resolveCurrency(invoice: InvoiceDocument): string {
    return invoice.currency || 'USD';
  }

  private async syncLeadPayment(invoice: InvoiceDocument, amount: number): Promise<void> {
    try {
      const clientId = (invoice.clientId as any)?._id?.toString() ?? invoice.clientId?.toString();
      if (!clientId) return;
      const client = await this.clientModel.findById(clientId).select('email').lean().exec();
      if (!client?.email) return;
      await this.leadsRepository.updateLeadPaidByEmail(client.email, amount);
    } catch (err) {
      this.logger.error('Failed to sync lead payment', err);
    }
  }

  getFrontendUrl(): string {
    let url =
      this.configService.get<string>('FRONTEND_URL') || 'http://localhost:3000';
    if (!url.startsWith('http://') && !url.startsWith('https://')) {
      url = `https://${url}`;
    }
    return url;
  }

  private getPaypalBaseUrl(): string {
    return this.configService.get<string>('PAYPAL_MODE') === 'live'
      ? 'https://api-m.paypal.com'
      : 'https://api-m.sandbox.paypal.com';
  }

  private getEasypayBaseUrl(): string {
    return 'https://secure.networkmerchants.com/api/v2/three-step';
  }

  private getEasypayKey(): string {
    const key = this.configService.get<string>('EASYPAY_PRIVATE_KEY'); // Note: user named it PRIVATE_KEY in latest .env
    if (!key) {
      throw new InternalServerErrorException(
        'EasyPay credentials are not configured',
      );
    }
    return key;
  }

  // ─── Invoice Number Generator ────────────────────────────────────────────

  private async generateInvoiceNumber(): Promise<string> {
    const last = await this.invoicesRepository.getLastInvoiceNumber();
    if (!last) return 'INV-0001';

    const match = last.match(/^INV-(\d+)$/);
    if (!match) return 'INV-0001';

    const nextNumber = parseInt(match[1], 10) + 1;
    return `INV-${String(nextNumber).padStart(4, '0')}`;
  }

  // ─── Total Amount Calculator ──────────────────────────────────────────────

  private computeTotal(
    services: ServiceItemDto[],
    discount = 0,
    tax = 0,
  ): number {
    const subtotal = services.reduce((sum, item) => {
      const lineTotal = item.rate * item.quantity;
      return sum + lineTotal;
    }, 0);

    const discountAmount = subtotal * (discount / 100);
    let total = subtotal - discountAmount;

    // Add overall tax as a percentage
    const taxAmount = total * (tax / 100);
    total += taxAmount;

    return Math.round(total * 100) / 100;
  }

  /**
   * Resolves the payment provider for an invoice against its brand's enabled
   * merchants (per-brand merchant enablement).
   *  - Brand unconfigured (`enabledMerchants === null`) → backward compatible:
   *    any provider; an omitted type defaults to PayPal as before.
   *  - Brand configured → the type must be supplied and be in the enabled set.
   */
  private async resolveProviderForBrand(
    brandId: string,
    type?: PaymentProvider,
  ): Promise<PaymentProvider> {
    const brand = await this.brandModel
      .findById(brandId)
      .select('enabledMerchants')
      .lean()
      .exec();
    const enabled = (brand as any)?.enabledMerchants as
      | string[]
      | null
      | undefined;

    // Resolve the provider against the brand's allow-list first…
    let provider: PaymentProvider;
    if (enabled === null || enabled === undefined) {
      provider = type ?? PaymentProvider.PAYPAL;
    } else {
      if (!type) {
        throw new BadRequestException('payment type is required for this brand');
      }
      if (!enabled.includes(type)) {
        throw new BadRequestException(
          'This merchant is not enabled for this brand',
        );
      }
      provider = type;
    }

    // …then the GLOBAL master switch (merchants collection). A globally-disabled
    // merchant is off everywhere, regardless of the brand's allow-list.
    if (await this.isProviderGloballyDisabled(provider)) {
      throw new BadRequestException('This merchant is currently disabled');
    }
    return provider;
  }

  /**
   * True when a provider is explicitly turned OFF in the global `merchants`
   * collection (Billing's master switch). "Enabled unless explicitly disabled"
   * — a provider with no global row is treated as enabled so a missing row can
   * never break a working merchant. Normalized to reconcile "authorize.net".
   */
  private async isProviderGloballyDisabled(
    provider: PaymentProvider,
  ): Promise<boolean> {
    const disabled = await this.merchantModel
      .find({ isEnable: false })
      .select('name')
      .lean()
      .exec();
    const code = normalizeProviderName(provider);
    return disabled.some((m) => normalizeProviderName(m.name) === code);
  }

  /**
   * EasyPay (NMI) settles in USD only, so an EasyPay invoice must be billed in
   * USD. Rejects any other currency for that provider.
   */
  private assertEasypayCurrency(
    provider: PaymentProvider,
    currency?: string,
  ): void {
    if (
      provider === PaymentProvider.EASYPAY &&
      (currency ?? '').toUpperCase() !== 'USD'
    ) {
      throw new BadRequestException(
        'EasyPay supports USD only — set the invoice currency to USD to use EasyPay.',
      );
    }
  }

  // ─── Create ───────────────────────────────────────────────────────────────

  async create(
    dto: CreateInvoiceDto,
    createdBy: string,
  ): Promise<{ invoice: InvoiceDocument; paymentLink: string }> {
    const invoiceNumber = await this.generateInvoiceNumber();
    const totalAmount = this.computeTotal(
      dto.services,
      dto.discount ?? 0,
      dto.tax ?? 0,
    );

    // Billing currency: prefer the explicit value from the payload, else fall
    // back to the brand's configured currency, else USD. Denormalized onto the
    // invoice so all reporting can convert to USD without re-joining the brand.
    let currency = dto.currency?.toUpperCase();
    if (!currency) {
      const brand = await this.brandModel
        .findById(dto.brandId)
        .select('currency')
        .lean()
        .exec();
      currency = (brand?.currency || 'USD').toUpperCase();
    }

    let paymentAmount = totalAmount;
    if (dto.isPartialPayment) {
      if (!dto.partialAmount || dto.partialAmount <= 0) {
        throw new BadRequestException(
          'partialAmount is required and must be greater than 0 when isPartialPayment is true',
        );
      }
      if (dto.partialAmount > totalAmount) {
        throw new BadRequestException(
          'partialAmount cannot exceed totalAmount',
        );
      }
      paymentAmount = dto.partialAmount;
    }

    // Enforce the brand's enabled merchants and pick the provider to use.
    const provider = await this.resolveProviderForBrand(dto.brandId, dto.type);

    // EasyPay can only bill in USD.
    this.assertEasypayCurrency(provider, currency);

    const invoice = await this.invoicesRepository.create({
      invoiceNumber,
      clientId: new Types.ObjectId(dto.clientId),
      brandId: new Types.ObjectId(dto.brandId),
      createdBy: createdBy as any,
      dateOfIssue: new Date(dto.dateOfIssue),
      dueDate: new Date(dto.dueDate),
      services: dto.services as any,
      discount: dto.discount ?? 0,
      tax: dto.tax ?? 0,
      totalAmount,
      amountPaid: 0,
      currency,
      isPartialPayment: dto.isPartialPayment ?? false,
      partialAmount: dto.isPartialPayment ? dto.partialAmount : null,
      type: provider,
      termsAndCondition: dto.termsAndCondition ?? null,
      termsText: dto.termsText ?? null,
      termsUrl: dto.termsUrl ?? null,
      notes: dto.notes ?? null,
    });

    // ── Payment order creation ─────────────────────────────────────────────────
    // The invoice is already saved in DB. If payment link generation fails we MUST roll it back
    // so we never leave an orphaned invoice with no payment link.

    try {
      let paymentLink: string;
      if (provider === PaymentProvider.EASYPAY) {
        paymentLink = await this.generateEasypayOrder(invoice, paymentAmount);
      } else if (provider === PaymentProvider.AUTHORIZE_NET) {
        // Accept Hosted needs the customer to POST a one-time token to the pay
        // page, so there's no single openable URL. We return the pay-page URL
        // here; the payment page fetches a fresh {token, formUrl} from
        // GET /invoices/:id/authnet-link right before submitting.
        const authnet = await this.generateAuthnetOrder(invoice, paymentAmount);
        paymentLink = authnet.formUrl;
      } else {
        paymentLink = await this.generatePaypalOrder(invoice, paymentAmount);
      }
      return { invoice, paymentLink };
    } catch (error: any) {
      // Auth or API failed — roll back the invoice
      this.logger.error(
        'Failed to create payment link during invoice creation, rolling back invoice',
        error?.response?.data || error,
      );
      await this.invoicesRepository.hardDelete(invoice._id.toString());
      if (error instanceof InternalServerErrorException) {
        throw error;
      }
      throw new InternalServerErrorException(
        'Failed to generate payment link. Invoice was not saved.',
      );
    }
  }

  // ─── Shared list filters (paymentType / partial / date range / search) ────

  private escapeRegex(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /**
   * Turns a `status` query param into a Mongo filter value. Accepts a single
   * status ('paid') or a comma-separated list ('paid,partially_paid') — the
   * latter becomes a `$in` so callers can pull multiple statuses in one request.
   * Returns undefined when no status is given (no filtering).
   */
  private buildStatusFilter(status?: string): string | { $in: string[] } | undefined {
    if (!status) return undefined;
    const statuses = status
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (statuses.length === 0) return undefined;
    return statuses.length > 1 ? { $in: statuses } : statuses[0];
  }

  /**
   * Builds the common filter fragment used by the invoice list endpoints.
   * - paymentType: 'paypal' | 'easypay' (the invoice `type` field)
   * - isPartialPayment: 'true' | 'false'
   * - fromDate/toDate: inclusive range on dateOfIssue (toDate covers the whole day)
   * - search: partial, case-insensitive match on invoice number, client
   *   (first/last name, email) or creator (name, email)
   */
  private async buildListFilters(filters: {
    paymentType?: string;
    isPartialPayment?: string;
    fromDate?: string;
    toDate?: string;
    search?: string;
    status?: string;
  }): Promise<Record<string, any>> {
    const query: Record<string, any> = {};

    const statusFilter = this.buildStatusFilter(filters.status);
    if (statusFilter !== undefined) query.status = statusFilter;

    if (filters.paymentType) {
      if (!['paypal', 'easypay'].includes(filters.paymentType)) {
        throw new BadRequestException(
          "paymentType must be 'paypal' or 'easypay'",
        );
      }
      query.type = filters.paymentType;
    }

    if (filters.isPartialPayment) {
      if (!['true', 'false'].includes(filters.isPartialPayment)) {
        throw new BadRequestException(
          "isPartialPayment must be 'true' or 'false'",
        );
      }
      query.isPartialPayment = filters.isPartialPayment === 'true';
    }

    if (filters.fromDate || filters.toDate) {
      const range: Record<string, Date> = {};
      if (filters.fromDate) {
        const from = new Date(filters.fromDate);
        if (isNaN(from.getTime()))
          throw new BadRequestException('Invalid fromDate');
        range.$gte = from;
      }
      if (filters.toDate) {
        const to = new Date(filters.toDate);
        if (isNaN(to.getTime()))
          throw new BadRequestException('Invalid toDate');
        to.setHours(23, 59, 59, 999);
        range.$lte = to;
      }
      // Filter by PAYMENT date, not creation date: return invoices that received
      // a payment within [fromDate, toDate] regardless of when they were created
      // (a Feb/May invoice paid in June shows up). This mirrors how revenue is
      // attributed on the dashboards. $elemMatch ensures a SINGLE paymentHistory
      // entry falls inside the window — without it, Mongo would match the two
      // bounds against different array elements (e.g. one payment before the
      // range and another after it) and wrongly include the invoice.
      // Note: invoices with no payment in the window (never-paid, or paid in a
      // different period) are correctly excluded when a date range is applied.
      query.paymentHistory = { $elemMatch: { createdAt: range } };
    }

    const search = filters.search?.trim();
    if (search) {
      const regex = new RegExp(this.escapeRegex(search), 'i');
      const [clients, users] = await Promise.all([
        this.clientModel
          .find({
            $or: [
              { firstName: regex },
              { lastName: regex },
              { email: regex },
            ],
          })
          .select('_id')
          .lean()
          .exec(),
        this.userModel
          .find({ $or: [{ name: regex }, { email: regex }] })
          .select('_id')
          .lean()
          .exec(),
      ]);
      const clientIds = clients.map((c) => c._id);
      query.$or = [
        { invoiceNumber: regex },
        // Legacy data quirk: some refs are stored as strings
        { clientId: { $in: [...clientIds, ...clientIds.map(String)] } },
        { createdBy: { $in: users.map((u) => u._id) } },
      ];
    }

    return query;
  }

  /**
   * Resolves a `tag` category into an invoice filter clause:
   *  - frontsell / upsell → invoices whose creator has that job (mirrors how the
   *    leaderboards/ROI define the cohort; frontsell/upsell TeamLeads carry the
   *    same `job`, so their own invoices are included).
   *  - refund / chargeback → invoices that have a refund / chargeback filed
   *    against them (by invoice id; client-target chargebacks have no invoiceId
   *    and are naturally excluded).
   * Each branch is a single indexed `distinct` over a small collection, then an
   * `_id`/`createdBy` `$in` against the invoices' own indexes.
   */
  private async buildTagFilter(tag: string): Promise<Record<string, any>> {
    switch (tag) {
      case 'frontsell':
      case 'upsell': {
        const job =
          tag === 'frontsell' ? JobRole.FRONTSELL : JobRole.UPSELL;
        const userIds = await this.userModel.distinct('_id', {
          job,
          isDeleted: false,
        });
        return { createdBy: { $in: userIds } };
      }
      case 'refund': {
        const invoiceIds = await this.refundModel.distinct('invoiceId', {
          isDeleted: false,
        });
        return { _id: { $in: invoiceIds } };
      }
      case 'chargeback': {
        const invoiceIds = await this.chargebackModel.distinct('invoiceId', {
          isDeleted: false,
          invoiceId: { $ne: null },
        });
        return { _id: { $in: invoiceIds } };
      }
      default:
        throw new BadRequestException(
          "tag must be one of 'frontsell', 'upsell', 'refund', 'chargeback'",
        );
    }
  }

  // ─── Get my invoices (scoped to the authenticated user) ──────────────────

  async getMyInvoices(
    userId: string,
    page = 1,
    limit = 10,
    filters: {
      paymentType?: string;
      isPartialPayment?: string;
      fromDate?: string;
      toDate?: string;
      search?: string;
      sort?: string;
    } = {},
  ) {
    const extraFilter = await this.buildListFilters(filters);
    const skip = (page - 1) * limit;
    const { data, total } = await this.invoicesRepository.findByCreator(
      userId,
      skip,
      limit,
      extraFilter,
      filters.sort,
    );
    const totalPages = Math.ceil(total / limit);
    return {
      data,
      totalDocuments: total,
      totalPages,
      previousPage: page > 1 ? page - 1 : null,
      nextPage: page < totalPages ? page + 1 : null,
    };
  }

  // ─── Get all invoices (Admin) ─────────────────────────────────────────────

  async getAllInvoices(
    clientId?: string,
    brandId?: string,
    status?: string,
    page = 1,
    limit = 10,
    filters: {
      paymentType?: string;
      isPartialPayment?: string;
      fromDate?: string;
      toDate?: string;
      search?: string;
      userId?: string;
      sort?: string;
      tag?: string;
    } = {},
  ) {
    const query: Record<string, any> = await this.buildListFilters(filters);
    if (clientId)
      query.clientId = { $in: [clientId, new Types.ObjectId(clientId)] };
    if (brandId)
      query.brandId = { $in: [brandId, new Types.ObjectId(brandId)] };
    const statusFilter = this.buildStatusFilter(status);
    if (statusFilter !== undefined) query.status = statusFilter;
    // Filter by the user who created the invoice (?userId=...)
    if (filters.userId)
      query.createdBy = { $in: [filters.userId, new Types.ObjectId(filters.userId)] };

    // Category filter (?tag=frontsell|upsell|refund|chargeback). Combined via
    // $and so it never clobbers an existing createdBy (userId) or _id clause.
    if (filters.tag) {
      const tagFilter = await this.buildTagFilter(filters.tag);
      query.$and = [...(query.$and ?? []), tagFilter];
    }

    const skip = (page - 1) * limit;
    const { data, total } = await this.invoicesRepository.findAll(
      query,
      skip,
      limit,
      filters.sort,
    );
    const totalPages = Math.ceil(total / limit);
    return {
      data,
      totalDocuments: total,
      totalPages,
      previousPage: page > 1 ? page - 1 : null,
      nextPage: page < totalPages ? page + 1 : null,
    };
  }

  // ─── Get invoices of my team (TeamLead) ──────────────────────────────────

  async getTeamInvoices(
    teamLeadId: string,
    page = 1,
    limit = 10,
    filters: {
      paymentType?: string;
      isPartialPayment?: string;
      fromDate?: string;
      toDate?: string;
      search?: string;
      userId?: string;
      status?: string;
      sort?: string;
    } = {},
  ) {
    const team = await this.teamsRepository.findByTeamLead(teamLeadId);
    if (!team) {
      throw new NotFoundException('No team found assigned to you');
    }

    let memberIds: Types.ObjectId[] = (team.users as any[])
      .map((u: any) => u._id?.toString() ?? u.toString())
      .filter((id: string) => id !== teamLeadId) // Exclude the Team Lead
      .map((id: string) => new Types.ObjectId(id));

    // Optional filter: invoices of a single team member (?userId=...).
    // Honored only when that user actually belongs to this team.
    if (filters.userId) {
      memberIds = memberIds.filter(
        (id) => id.toString() === filters.userId,
      );
    }

    if (memberIds.length === 0) {
      return {
        data: [],
        totalDocuments: 0,
        totalPages: 0,
        previousPage: null,
        nextPage: null,
      };
    }

    const extraFilter = await this.buildListFilters(filters);
    const skip = (page - 1) * limit;
    const { data, total } = await this.invoicesRepository.findByCreators(
      memberIds,
      skip,
      limit,
      extraFilter,
      filters.sort,
    );
    const totalPages = Math.ceil(total / limit);
    return {
      data,
      totalDocuments: total,
      totalPages,
      previousPage: page > 1 ? page - 1 : null,
      nextPage: page < totalPages ? page + 1 : null,
    };
  }

  // ─── Get single invoice ───────────────────────────────────────────────────

  async getInvoiceById(id: string): Promise<InvoiceDocument> {
    const invoice = await this.invoicesRepository.findById(id);
    if (!invoice) throw new NotFoundException('Invoice not found.');
    return invoice;
  }

  /**
   * Like getInvoiceById, but records the view: stamps lastSeen with the current
   * date/time on every hit. Used by the public GET /invoices/:id endpoint.
   */
  async viewInvoice(id: string): Promise<InvoiceDocument> {
    const invoice = await this.getInvoiceById(id);
    const now = new Date();
    await this.invoicesRepository.touchLastSeen(id, now);
    invoice.lastSeen = now;
    return invoice;
  }

  // ─── Update single invoice ────────────────────────────────────────────────

  async updateInvoice(
    id: string,
    updateInvoiceDto: UpdateInvoiceDto,
    user: any,
  ) {
    const invoice = await this.getInvoiceById(id);

    // Restriction: the creator, an Admin/SubAdmin, or the TeamLead of the
    // creator's team can edit.
    const creatorId =
      (invoice.createdBy as any)._id?.toString() ||
      invoice.createdBy.toString();
    const isOwner = creatorId === user._id.toString();
    const isAdmin =
      user.role === UserRole.ADMIN || user.role === UserRole.SUB_ADMIN;

    let isTeamLeadOfCreator = false;
    if (!isOwner && !isAdmin && user.role === UserRole.TEAMLEAD) {
      const team = await this.teamsRepository.findByTeamLead(
        user._id.toString(),
      );
      if (team) {
        const memberIds = (team.users as any[]).map((u: any) =>
          u._id ? u._id.toString() : u.toString(),
        );
        isTeamLeadOfCreator = memberIds.includes(creatorId);
      }
    }

    if (!isOwner && !isAdmin && !isTeamLeadOfCreator) {
      throw new ForbiddenException(
        'You are not authorized to edit this invoice',
      );
    }

    if (invoice.status === InvoiceStatus.PAID) {
      throw new BadRequestException('Cannot edit a fully paid invoice');
    }

    // If this edit touches the provider or currency, make sure the result stays
    // valid for EasyPay (USD only). Checked before any writes so a rejected edit
    // leaves the invoice untouched.
    if (
      updateInvoiceDto.type !== undefined ||
      updateInvoiceDto.currency !== undefined
    ) {
      this.assertEasypayCurrency(
        (updateInvoiceDto.type ?? invoice.type) as PaymentProvider,
        updateInvoiceDto.currency ?? invoice.currency,
      );
    }

    let needsNewPaymentLink = false;

    if (updateInvoiceDto.clientId) {
      invoice.clientId = new Types.ObjectId(updateInvoiceDto.clientId);
    }

    if (updateInvoiceDto.brandId) {
      invoice.brandId = new Types.ObjectId(updateInvoiceDto.brandId);
      needsNewPaymentLink = true;
    }

    if (updateInvoiceDto.currency !== undefined) {
      const newCurrency = updateInvoiceDto.currency.toUpperCase();
      if (newCurrency !== invoice.currency) {
        // Changing currency mid-way would mix currencies on one invoice (and
        // muddle USD reporting), so only allow it before any money has come in.
        if (invoice.amountPaid > 0) {
          throw new BadRequestException(
            'Cannot change the currency after a payment has been made on this invoice',
          );
        }
        invoice.currency = newCurrency;
        needsNewPaymentLink = true; // the payment order is denominated in it
      }
    }

    if (updateInvoiceDto.services !== undefined) {
      invoice.services = updateInvoiceDto.services.map((item) => ({
        ...item,
      }));
      needsNewPaymentLink = true;
    }

    if (updateInvoiceDto.discount !== undefined) {
      invoice.discount = updateInvoiceDto.discount;
      needsNewPaymentLink = true;
    }

    if (updateInvoiceDto.tax !== undefined) {
      invoice.tax = updateInvoiceDto.tax;
      needsNewPaymentLink = true;
    }

    if (needsNewPaymentLink) {
      // Recalculate total
      let subtotal = 0;
      for (const item of invoice.services) {
        const itemTotal = item.rate * item.quantity;
        subtotal += itemTotal;
      }
      const discountAmount = subtotal * (invoice.discount / 100);
      let total = subtotal - discountAmount;
      const taxAmount = total * (invoice.tax / 100);
      total += taxAmount;
      invoice.totalAmount = Math.round(total * 100) / 100;
    }

    if (updateInvoiceDto.dateOfIssue)
      invoice.dateOfIssue = new Date(updateInvoiceDto.dateOfIssue);
    if (updateInvoiceDto.dueDate)
      invoice.dueDate = new Date(updateInvoiceDto.dueDate);

    if (updateInvoiceDto.isPartialPayment !== undefined) {
      invoice.isPartialPayment = updateInvoiceDto.isPartialPayment;
      needsNewPaymentLink = true;
    }

    if (updateInvoiceDto.partialAmount !== undefined) {
      invoice.partialAmount = updateInvoiceDto.partialAmount;
      needsNewPaymentLink = true;
    }

    if (updateInvoiceDto.termsAndCondition !== undefined) {
      invoice.termsAndCondition = updateInvoiceDto.termsAndCondition;
    }

    if (updateInvoiceDto.termsText !== undefined) {
      invoice.termsText = updateInvoiceDto.termsText;
    }

    if (updateInvoiceDto.termsUrl !== undefined) {
      invoice.termsUrl = updateInvoiceDto.termsUrl;
    }

    if (updateInvoiceDto.notes !== undefined) {
      invoice.notes = updateInvoiceDto.notes;
    }

    if (
      updateInvoiceDto.type !== undefined &&
      updateInvoiceDto.type !== invoice.type
    ) {
      // Enforce the brand's enabled merchants on a provider switch.
      // brandId is populated here (getInvoiceById populates it), so read the
      // real id off `_id` rather than stringifying the whole Brand document.
      const brandIdStr =
        (invoice.brandId as any)?._id?.toString() ??
        invoice.brandId?.toString();
      await this.resolveProviderForBrand(brandIdStr, updateInvoiceDto.type);

      const previousType = invoice.type;
      invoice.type = updateInvoiceDto.type;
      needsNewPaymentLink = true;

      // Clear every OTHER provider's stale order data so old ids never linger.
      // Whatever the new provider is, wipe the fields owned by the others; the
      // subsequent generatePaymentLink mints fresh data for the new provider.
      const clear: Record<string, any> = {};
      if (updateInvoiceDto.type !== PaymentProvider.PAYPAL) {
        clear.paypalOrderId = null;
      }
      if (updateInvoiceDto.type !== PaymentProvider.EASYPAY) {
        clear.easypayTokenId = null;
        clear.easypayFormUrl = null;
        clear.easypayProcessing = false;
      }
      if (updateInvoiceDto.type !== PaymentProvider.AUTHORIZE_NET) {
        clear.authnetPaymentToken = null;
        clear.authnetFormUrl = null;
      }
      clear.captureAmount = null;

      await this.invoicesRepository.update(id, clear);
      Object.assign(invoice, clear);
      void previousType; // retained for readability of the transition
    }

    // Save changes
    await this.invoicesRepository.update(id, invoice);

    // Generate new payment link if needed
    let paymentLink = null;
    if (needsNewPaymentLink) {
      const providerType =
        (invoice.type as PaymentProvider) || PaymentProvider.PAYPAL;

      // If partialAmount is provided in the DTO, we use it.
      // Otherwise, generatePaymentLink will use the full balance.
      const linkResult = await this.generatePaymentLink(
        id,
        updateInvoiceDto.partialAmount,
        providerType,
      );
      paymentLink = linkResult.paymentLink;
    }

    return {
      success: true,
      message: 'Invoice updated successfully',
      invoice,
      paymentLink,
    };
  }

  // ─── Update invoice status (Admin/Billing) ───────────────────────────────

  async updateStatus(id: string, dto: UpdateInvoiceStatusDto, user: any) {
    const invoice = await this.getInvoiceById(id);

    const isAdmin =
      user.role === UserRole.ADMIN || user.role === UserRole.SUB_ADMIN;
    const isBilling = user.role === UserRole.BILLING;

    if (!isAdmin && !isBilling) {
      throw new ForbiddenException(
        'You are not authorized to change the status of this invoice',
      );
    }

    // Update status
    invoice.status = dto.status as InvoiceStatus;

    const updatePayload: Record<string, any> = { status: dto.status };

    // If marking as paid manually, sync amountPaid and record a paymentHistory
    // entry so the leaderboard can attribute revenue to the correct date.
    if (
      dto.status === InvoiceStatus.PAID &&
      invoice.amountPaid < invoice.totalAmount
    ) {
      const manualAmount = invoice.totalAmount - invoice.amountPaid;
      const currency = this.resolveCurrency(invoice);
      const { amountUsd, fxRate } = await this.currencyService.toUsd(
        manualAmount,
        currency,
      );
      updatePayload.amountPaid = invoice.totalAmount;
      // Use the biller-supplied reference when given; otherwise fall back to the
      // auto-generated manual id (the "no transaction id" checkbox path).
      const manualTxnId = dto.transactionId?.trim()
        ? dto.transactionId.trim()
        : `manual-${Date.now()}`;
      updatePayload.$push = {
        paymentHistory: {
          transactionId: manualTxnId,
          amount: manualAmount,
          currency,
          amountUsd,
          fxRate,
          provider: 'manual',
          createdAt: new Date(),
        },
      };
    }

    await this.invoicesRepository.update(id, updatePayload);

    if (
      dto.status === InvoiceStatus.PAID ||
      dto.status === InvoiceStatus.PARTIALLY_PAID
    ) {
      const syncAmount = dto.status === InvoiceStatus.PAID
        ? invoice.totalAmount - invoice.amountPaid
        : 0;
      if (syncAmount > 0) void this.syncLeadPayment(invoice, syncAmount);
      void this.leaderboardGateway.broadcastUpdate();
      void this.upsellLeaderboardGateway.broadcastUpdate();
      const notifyAmount = dto.status === InvoiceStatus.PAID ? invoice.totalAmount : invoice.amountPaid;
      void this.notificationsService.notifyInvoicePayment(invoice, notifyAmount, 'manual');
    }

    return {
      success: true,
      message: `Invoice status updated to ${dto.status}`,
      invoice,
    };
  }

  // ─── PayPal Integration ───────────────────────────────────────────────────

  private async getPaypalAccessToken(): Promise<string> {
    const clientId = this.configService.get<string>('PAYPAL_CLIENT_ID');
    const secret = this.configService.get<string>('PAYPAL_SECRET_KEY');

    if (!clientId || !secret) {
      throw new InternalServerErrorException(
        'PayPal credentials are not configured',
      );
    }

    const auth = Buffer.from(`${clientId}:${secret}`).toString('base64');
    try {
      const response = await axios.post(
        `${this.getPaypalBaseUrl()}/v1/oauth2/token`,
        'grant_type=client_credentials',
        {
          headers: {
            Authorization: `Basic ${auth}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
        },
      );
      return response.data.access_token;
    } catch (error: any) {
      this.logger.error(
        'PayPal Authentication Failed',
        error?.response?.data || error,
      );
      throw new InternalServerErrorException(
        'Failed to authenticate with PayPal',
      );
    }
  }

  // ─── Fresh EasyPay Link (public, client-facing) ───────────────────────────

  /**
   * Always generates a brand-new NMI session for an EasyPay invoice.
   * Called by the frontend payment page right when the client clicks "Pay Now",
   * so the token is never stale regardless of how old the invoice is.
   */
  async getEasypayLink(invoiceId: string): Promise<{
    formUrl: string;
    captureAmount: number;
    totalAmount: number;
    totalAmountPaid: number;
    remainingBalance: number;
  }> {
    const invoice = await this.getInvoiceById(invoiceId);

    if (invoice.status === InvoiceStatus.PAID) {
      throw new BadRequestException('Invoice is already fully paid.');
    }

    if ((invoice.type as PaymentProvider) !== PaymentProvider.EASYPAY) {
      throw new BadRequestException('This invoice does not use EasyPay.');
    }

    const totalAmountPaid = invoice.amountPaid;
    const totalAmount = invoice.totalAmount;
    const balanceDue = totalAmount - totalAmountPaid;

    let captureAmount: number;
    if (invoice.captureAmount && invoice.captureAmount > 0 && invoice.captureAmount <= balanceDue) {
      // Admin set a specific amount via generate-payment-link — honour it
      captureAmount = invoice.captureAmount;
    } else if (invoice.isPartialPayment && invoice.partialAmount && invoice.partialAmount > 0) {
      captureAmount = Math.min(invoice.partialAmount, balanceDue);
    } else {
      captureAmount = balanceDue;
    }

    const remainingBalance = Math.round((balanceDue - captureAmount) * 100) / 100;

    // Always hit NMI fresh — old token goes to easypayTokenHistory inside generateEasypayOrder
    const formUrl = await this.generateEasypayOrder(invoice, captureAmount);

    return {
      formUrl,
      captureAmount,
      totalAmount,
      totalAmountPaid,
      remainingBalance,
    };
  }

  // ─── Fresh PayPal Link (public, client-facing) ────────────────────────────

  /**
   * Always creates a brand-new PayPal order for a PayPal invoice.
   * Called by the frontend payment page right when the client clicks "Pay Now",
   * so the order is never expired regardless of how old the invoice is.
   * Overwrites paypalOrderId in DB — the old one is always expired by this point.
   */
  async getPaypalLink(invoiceId: string): Promise<{
    approveUrl: string;
    captureAmount: number;
    totalAmount: number;
    totalAmountPaid: number;
    remainingBalance: number;
  }> {
    const invoice = await this.getInvoiceById(invoiceId);

    if (invoice.status === InvoiceStatus.PAID) {
      throw new BadRequestException('Invoice is already fully paid.');
    }

    if ((invoice.type as PaymentProvider) !== PaymentProvider.PAYPAL) {
      throw new BadRequestException('This invoice does not use PayPal.');
    }

    const totalAmountPaid = invoice.amountPaid;
    const totalAmount = invoice.totalAmount;
    const balanceDue = totalAmount - totalAmountPaid;

    let captureAmount: number;
    if (invoice.captureAmount && invoice.captureAmount > 0 && invoice.captureAmount <= balanceDue) {
      // Admin set a specific amount via generate-payment-link — honour it
      captureAmount = invoice.captureAmount;
    } else if (invoice.isPartialPayment && invoice.partialAmount && invoice.partialAmount > 0) {
      captureAmount = Math.min(invoice.partialAmount, balanceDue);
    } else {
      captureAmount = balanceDue;
    }

    const remainingBalance = Math.round((balanceDue - captureAmount) * 100) / 100;

    // Always create a fresh PayPal order — overwrites stale paypalOrderId in DB
    const approveUrl = await this.generatePaypalOrder(invoice, captureAmount);

    return {
      approveUrl,
      captureAmount,
      totalAmount,
      totalAmountPaid,
      remainingBalance,
    };
  }

  async generatePaymentLink(
    invoiceId: string,
    requestedAmount?: number,
    type?: PaymentProvider,
  ): Promise<{
    paymentLink: string;
    captureAmount: number;
    totalAmountPaid: number;
    remainingBalance: number;
    totalAmount: number;
  }> {
    const invoice = await this.getInvoiceById(invoiceId);

    if (invoice.status === InvoiceStatus.PAID) {
      throw new BadRequestException('Invoice is already fully paid.');
    }

    // Default to the invoice's CURRENT provider when the caller doesn't send
    // one — otherwise generating a link for (e.g.) an EasyPay invoice would
    // silently revert it to PayPal.
    const provider =
      type ?? (invoice.type as PaymentProvider) ?? PaymentProvider.PAYPAL;

    // EasyPay is USD-only — enforce here too, since this path can set the type.
    this.assertEasypayCurrency(provider, invoice.currency);

    // How much has already been paid
    const totalAmountPaid = invoice.amountPaid;
    // Full invoice grand total
    const totalAmount = invoice.totalAmount;
    // What's still owed (balance due)
    const balanceDue = totalAmount - totalAmountPaid;
    // Default: charge the full balance unless overridden below
    let captureAmount = balanceDue;

    if (invoice.isPartialPayment) {
      if (requestedAmount) {
        // Caller explicitly asked for a specific amount
        if (requestedAmount > balanceDue) {
          throw new BadRequestException(
            `Requested amount (${requestedAmount}) cannot exceed balance due (${balanceDue}).`,
          );
        }
        captureAmount = requestedAmount;
      } else if (invoice.partialAmount && invoice.partialAmount > 0) {
        // No specific amount requested — use the configured instalment size,
        // but cap it to the remaining balance so we never overcharge
        captureAmount = Math.min(invoice.partialAmount, balanceDue);
      }
    } else if (
      !invoice.isPartialPayment &&
      requestedAmount &&
      requestedAmount !== balanceDue
    ) {
      throw new BadRequestException(
        'Partial payment is not allowed for this invoice. You must pay the full balance.',
      );
    }

    // Remaining balance AFTER this capture will be processed
    const remainingBalance =
      Math.round((balanceDue - captureAmount) * 100) / 100;

    let paymentLink: string;
    const previousType = invoice.type;

    if (provider === PaymentProvider.AUTHORIZE_NET) {
      const update: Record<string, any> = {
        type: PaymentProvider.AUTHORIZE_NET,
        captureAmount,
        // Switching in from PayPal / EasyPay — clear their stale order data.
        paypalOrderId: null,
        easypayTokenId: null,
        easypayFormUrl: null,
        easypayProcessing: false,
      };
      await this.invoicesRepository.update(invoiceId, update);
      const authnet = await this.generateAuthnetOrder(invoice, captureAmount);
      paymentLink = authnet.formUrl;
    } else if (provider === PaymentProvider.EASYPAY) {
      const update: Record<string, any> = {
        type: PaymentProvider.EASYPAY,
        captureAmount,
      };
      // Switching away from PayPal — clear stale PayPal order data
      if (previousType === PaymentProvider.PAYPAL) {
        update.paypalOrderId = null;
      }
      // Switching in from Authorize.Net — clear its stale token/form data
      if (previousType === PaymentProvider.AUTHORIZE_NET) {
        update.authnetPaymentToken = null;
        update.authnetFormUrl = null;
      }
      await this.invoicesRepository.update(invoiceId, update);
      paymentLink = await this.generateEasypayOrder(invoice, captureAmount);
    } else {
      const update: Record<string, any> = {
        type: PaymentProvider.PAYPAL,
        captureAmount,
      };
      // Switching away from EasyPay — clear stale EasyPay token/form data
      if (previousType === PaymentProvider.EASYPAY) {
        update.easypayTokenId = null;
        update.easypayFormUrl = null;
        update.easypayProcessing = false;
      }
      // Switching in from Authorize.Net — clear its stale token/form data
      if (previousType === PaymentProvider.AUTHORIZE_NET) {
        update.authnetPaymentToken = null;
        update.authnetFormUrl = null;
      }
      await this.invoicesRepository.update(invoiceId, update);
      paymentLink = await this.generatePaypalOrder(invoice, captureAmount);
    }

    return {
      paymentLink,
      captureAmount,
      totalAmountPaid,
      remainingBalance,
      totalAmount,
    };
  }

  private async generatePaypalOrder(
    invoice: InvoiceDocument,
    paymentAmount: number,
  ): Promise<string> {
    const token = await this.getPaypalAccessToken();

    try {
      // Use the invoice's own billing currency (from the payload / brand).
      const currency = this.resolveCurrency(invoice);

      const frontendUrl = this.getFrontendUrl();
      const response = await axios.post(
        `${this.getPaypalBaseUrl()}/v2/checkout/orders`,
        {
          intent: 'CAPTURE',
          purchase_units: [
            {
              reference_id: invoice._id.toString(),
              amount: {
                currency_code: currency,
                value: paymentAmount.toFixed(2),
              },
            },
          ],
          application_context: {
            return_url: `${frontendUrl}/payment-success?invoiceId=${invoice._id}`,
            cancel_url: `${frontendUrl}/payment-cancel?invoiceId=${invoice._id}`,
          },
        },
        {
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
        },
      );

      const orderData = response.data;

      // Mark any previous (now superseded) order as replaced in the history.
      if (invoice.paypalOrderId) {
        await this.recordPaypalOrderStatus(invoice.paypalOrderId, 'replaced');
      }

      // Save the new PayPal Order ID and log it in the order history.
      await this.invoicesRepository.update(invoice._id.toString(), {
        paypalOrderId: orderData.id,
        $push: {
          paypalOrderHistory: {
            orderId: orderData.id,
            status: 'created',
            amount: paymentAmount,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        },
      });

      const approveLink = orderData.links.find(
        (link: any) => link.rel === 'approve',
      );
      if (!approveLink) {
        throw new InternalServerErrorException(
          'PayPal did not return an approve link',
        );
      }

      return approveLink.href;
    } catch (error: any) {
      this.logger.error(
        'Failed to create PayPal order',
        error?.response?.data || error,
      );
      throw new InternalServerErrorException('Failed to create PayPal order');
    }
  }

  /**
   * Verifies a PayPal webhook is genuine by asking PayPal to validate the
   * transmission signature against our configured webhook id.
   *
   * Fail-safe: if PAYPAL_WEBHOOK_ID is not configured we SKIP verification
   * (return true) and warn, so a missing env var can never silently drop real
   * payments. When configured, only events PayPal confirms as authentic pass.
   */
  private async verifyPaypalWebhook(
    body: any,
    headers: Record<string, string>,
  ): Promise<boolean> {
    const webhookId = this.configService.get<string>('PAYPAL_WEBHOOK_ID');
    if (!webhookId) {
      this.logger.warn(
        'PAYPAL_WEBHOOK_ID not configured — skipping webhook signature verification',
      );
      return true;
    }

    // Express lower-cases all incoming header names.
    const h = (name: string) => headers[name] || headers[name.toLowerCase()];
    const transmissionId = h('paypal-transmission-id');
    const transmissionSig = h('paypal-transmission-sig');
    const transmissionTime = h('paypal-transmission-time');
    const certUrl = h('paypal-cert-url');
    const authAlgo = h('paypal-auth-algo');

    if (
      !transmissionId ||
      !transmissionSig ||
      !transmissionTime ||
      !certUrl ||
      !authAlgo
    ) {
      this.logger.warn(
        'PayPal webhook missing signature headers — rejecting as unverified',
      );
      return false;
    }

    try {
      const token = await this.getPaypalAccessToken();
      const response = await axios.post(
        `${this.getPaypalBaseUrl()}/v1/notifications/verify-webhook-signature`,
        {
          auth_algo: authAlgo,
          cert_url: certUrl,
          transmission_id: transmissionId,
          transmission_sig: transmissionSig,
          transmission_time: transmissionTime,
          webhook_id: webhookId,
          webhook_event: body,
        },
        {
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
        },
      );
      return response.data?.verification_status === 'SUCCESS';
    } catch (error: any) {
      this.logger.error(
        'PayPal webhook signature verification call failed',
        error?.response?.data || error,
      );
      return false;
    }
  }

  async handlePaypalWebhook(
    body: any,
    headers: Record<string, string> = {},
  ): Promise<void> {
    const eventType = body.event_type;
    await this.logPaymentEvent('info', 'webhook.received', `Received PayPal webhook: ${eventType}`, {
      paypalOrderId: body?.resource?.id ?? null,
      meta: { eventType },
    });

    // Reject anything that isn't a genuine PayPal transmission.
    const verified = await this.verifyPaypalWebhook(body, headers);
    if (!verified) {
      await this.logPaymentEvent('warn', 'webhook.unverified', `Discarding unverified PayPal webhook (event: ${eventType})`, {
        meta: { eventType },
      });
      return;
    }

    // Scenarios for SUCCESS
    if (eventType === 'CHECKOUT.ORDER.APPROVED') {
      const orderId = body.resource.id;

      try {
        const token = await this.getPaypalAccessToken();
        const response = await axios.post(
          `${this.getPaypalBaseUrl()}/v2/checkout/orders/${orderId}/capture`,
          {},
          {
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
          },
        );

        if (response.data.status === 'COMPLETED') {
          const capture = response.data.purchase_units[0].payments.captures[0];
          const capturedAmount = parseFloat(capture.amount.value);
          const transactionId = capture.id;
          await this.processSuccessfulPayment(
            orderId,
            capturedAmount,
            transactionId,
          );
        } else {
          await this.logPaymentEvent('warn', 'webhook.capture_not_completed', `PayPal capture status for order ${orderId}: ${response.data.status}`, {
            paypalOrderId: orderId,
            meta: { status: response.data.status },
          });
          // If explicitly denied or failed during capture
          if (['DECLINED', 'FAILED'].includes(response.data.status)) {
            const invoice =
              await this.invoicesRepository.findByPaypalOrderId(orderId);
            if (invoice) {
              await this.invoicesRepository.update(invoice._id.toString(), {
                status: InvoiceStatus.FAILED,
              });
            }
          }
        }
      } catch (error: any) {
        const details = error?.response?.data;
        const issue = details?.details?.[0]?.issue;
        // The order was already captured (e.g. captured client-side, or a
        // duplicate webhook). Don't give up — reconcile from PayPal so the
        // already-settled payment still gets recorded.
        if (issue === 'ORDER_ALREADY_CAPTURED') {
          await this.logPaymentEvent('warn', 'webhook.already_captured', `Order ${orderId} already captured — reconciling from PayPal`, {
            paypalOrderId: orderId,
          });
          await this.reconcilePaypalOrder(orderId);
        } else if (issue === 'INSTRUMENT_DECLINED') {
          // Card declined at capture — mark the invoice failed immediately so the
          // customer's page flips to "declined" without waiting for the cron.
          await this.recordPaypalOrderStatus(orderId, 'declined');
          await this.clearPendingPaypalOrder(orderId, InvoiceStatus.FAILED);
          await this.logPaymentEvent('warn', 'webhook.declined', `Order ${orderId} capture declined (INSTRUMENT_DECLINED) — invoice marked failed`, {
            paypalOrderId: orderId,
            meta: details,
          });
        } else {
          await this.recordPaypalOrderStatus(orderId, 'failed');
          await this.logPaymentEvent('error', 'webhook.capture_failed', `Failed to capture order ${orderId} in webhook`, {
            paypalOrderId: orderId,
            meta: details || String(error),
          });
        }
      }
    }
    // Authoritative "money was captured" event — the source of truth. Fires
    // regardless of who captured (our webhook or a client-side capture).
    // processSuccessfulPayment is idempotent, so this safely no-ops when the
    // ORDER.APPROVED path already recorded it.
    else if (eventType === 'PAYMENT.CAPTURE.COMPLETED') {
      const capture = body.resource;
      const transactionId = capture?.id;
      const capturedAmount = parseFloat(capture?.amount?.value);
      const orderId = capture?.supplementary_data?.related_ids?.order_id;

      if (orderId && transactionId && !isNaN(capturedAmount)) {
        await this.processSuccessfulPayment(
          orderId,
          capturedAmount,
          transactionId,
        );
      } else {
        await this.logPaymentEvent('warn', 'webhook.capture_completed_incomplete', `PAYMENT.CAPTURE.COMPLETED missing order_id/amount (txn ${transactionId})`, {
          transactionId: transactionId ?? null,
          meta: { capturedAmount, orderId },
        });
      }
    }
    // Scenarios for FAILURE
    else if (
      [
        'PAYMENT.CAPTURE.DENIED',
        'PAYMENT.CAPTURE.DECLINED',
        'CHECKOUT.PAYMENT-APPROVAL.REVERSED',
      ].includes(eventType)
    ) {
      // For capture events resource.id is the capture id; the order id is in
      // supplementary_data. Prefer the order id so history/lookup map correctly.
      const orderId =
        body.resource?.supplementary_data?.related_ids?.order_id ??
        body.resource.id;
      await this.recordPaypalOrderStatus(orderId, 'failed');
      const invoice =
        await this.invoicesRepository.findByPaypalOrderId(orderId);
      if (invoice) {
        await this.invoicesRepository.update(invoice._id.toString(), {
          status: InvoiceStatus.FAILED,
        });
        await this.logPaymentEvent('warn', 'webhook.payment_failed', `Invoice ${invoice._id} marked as FAILED due to PayPal event: ${eventType}`, {
          invoiceId: invoice._id.toString(),
          paypalOrderId: orderId,
          meta: { eventType },
        });
      }
    }
  }

  private async processSuccessfulPayment(
    orderId: string,
    amount: number,
    transactionId: string,
  ) {
    // Idempotency: if this exact capture was already recorded (e.g. both the
    // ORDER.APPROVED capture and the PAYMENT.CAPTURE.COMPLETED webhook fire, or
    // PayPal retries), do nothing — never double-count amountPaid.
    const alreadyRecorded =
      await this.invoicesRepository.findByPaymentTransactionId(transactionId);
    if (alreadyRecorded) {
      await this.logPaymentEvent('info', 'payment.duplicate_skipped', `PayPal capture ${transactionId} already recorded — skipping duplicate`, {
        invoiceId: alreadyRecorded._id.toString(),
        paypalOrderId: orderId,
        transactionId,
      });
      return;
    }

    // Match against the invoice's whole order history, not just the current
    // order — a buyer may approve a now-replaced order, and that capture must
    // still be credited to the right invoice.
    const invoice =
      await this.invoicesRepository.findByAnyPaypalOrderId(orderId);
    if (!invoice) {
      await this.logPaymentEvent('warn', 'payment.invoice_not_found', `Invoice with PayPal Order ID ${orderId} not found (txn ${transactionId})`, {
        paypalOrderId: orderId,
        transactionId,
      });
      return;
    }

    const newAmountPaid = Math.round((invoice.amountPaid + amount) * 100) / 100;
    const balanceDue = invoice.totalAmount - newAmountPaid;

    let newStatus = invoice.status;
    if (balanceDue <= 0.01) {
      newStatus = InvoiceStatus.PAID;
    } else {
      newStatus = InvoiceStatus.PARTIALLY_PAID;
    }

    // Convert the captured amount to USD at today's rate and lock it in.
    const currency = this.resolveCurrency(invoice);
    const { amountUsd, fxRate } = await this.currencyService.toUsd(
      amount,
      currency,
    );

    await this.invoicesRepository.update(invoice._id.toString(), {
      amountPaid: newAmountPaid,
      status: newStatus,
      // Clear paypalOrderId and captureAmount — payment is settled, no pending capture
      paypalOrderId: null,
      captureAmount: null,
      $push: {
        paymentHistory: {
          transactionId,
          amount,
          currency,
          amountUsd,
          fxRate,
          provider: 'paypal',
          createdAt: new Date(),
        },
      },
    });

    await this.recordPaypalOrderStatus(orderId, 'completed', amount);

    await this.logPaymentEvent('info', 'payment.recorded', `Invoice ${invoice._id} marked as ${newStatus} (Paid: ${newAmountPaid}, Balance: ${balanceDue}, Transaction: ${transactionId})`, {
      invoiceId: invoice._id.toString(),
      paypalOrderId: orderId,
      transactionId,
      meta: { amount, currency, amountUsd, fxRate, status: newStatus, amountPaid: newAmountPaid },
    });

    void this.syncLeadPayment(invoice, amount);
    void this.leaderboardGateway.broadcastUpdate();
    void this.upsellLeaderboardGateway.broadcastUpdate();
    void this.notificationsService.notifyInvoicePayment(invoice, amount, 'paypal');
  }

  /**
   * Reconciles a PayPal order against PayPal's own record. Handles the two ways
   * a webhook can be missed:
   *  - order already COMPLETED (capture happened, "completed" webhook lost)
   *    → record the existing capture.
   *  - order only APPROVED (the capture webhook never fired, so nobody captured
   *    and no money has moved yet) → capture it now, then record.
   * Used when our own capture returns ORDER_ALREADY_CAPTURED and by the
   * reconciliation cron. processSuccessfulPayment is idempotent, so a late
   * webhook arriving afterwards is a no-op. Returns true when a completed
   * capture was recorded.
   */
  private async reconcilePaypalOrder(orderId: string): Promise<boolean> {
    try {
      const token = await this.getPaypalAccessToken();
      const order = await this.fetchPaypalOrder(orderId, token);
      const capture = order?.purchase_units?.[0]?.payments?.captures?.[0];

      // Already captured — just record it.
      if (order?.status === 'COMPLETED' && capture?.status === 'COMPLETED') {
        await this.processSuccessfulPayment(
          orderId,
          parseFloat(capture.amount.value),
          capture.id,
        );
        return true;
      }

      // Approved but never captured (capture webhook was lost). Capture now so
      // the buyer is actually charged and the invoice settles.
      if (order?.status === 'APPROVED') {
        await this.logPaymentEvent('warn', 'reconcile.capturing', `Reconcile: order ${orderId} approved but not captured — capturing now`, {
          paypalOrderId: orderId,
        });
        return await this.captureAndRecord(orderId, token);
      }

      await this.logPaymentEvent('warn', 'reconcile.non_actionable', `Reconcile: order ${orderId} in non-actionable state (order=${order?.status}, capture=${capture?.status})`, {
        paypalOrderId: orderId,
        meta: { orderStatus: order?.status, captureStatus: capture?.status },
      });
      return false;
    } catch (error: any) {
      const data = error?.response?.data;
      // The order no longer exists on PayPal — it expired/was purged because the
      // buyer never completed payment (an abandoned checkout). It can never
      // settle, so clear the pending order id to stop the cron retrying it.
      if (data?.name === 'RESOURCE_NOT_FOUND') {
        await this.recordPaypalOrderStatus(orderId, 'abandoned');
        await this.clearPendingPaypalOrder(orderId);
        await this.logPaymentEvent('warn', 'reconcile.abandoned', `Reconcile: order ${orderId} no longer exists on PayPal (abandoned/expired) — cleared pending order`, {
          paypalOrderId: orderId,
        });
        return false;
      }
      await this.logPaymentEvent('error', 'reconcile.error', `Reconcile failed for PayPal order ${orderId}`, {
        paypalOrderId: orderId,
        meta: data || String(error),
      });
      return false;
    }
  }

  /**
   * Detaches a dead PayPal order from its invoice so the reconciliation cron
   * stops retrying it. Optionally records a terminal status (e.g. failed on a
   * hard decline). The invoice stays payable — a new "Pay" click mints a fresh
   * order id.
   */
  private async clearPendingPaypalOrder(
    orderId: string,
    status?: InvoiceStatus,
  ): Promise<void> {
    const invoice = await this.invoicesRepository.findByPaypalOrderId(orderId);
    if (!invoice) return;
    const update: Record<string, any> = { paypalOrderId: null };
    if (status) update.status = status;
    await this.invoicesRepository.update(invoice._id.toString(), update);
  }

  /** GETs a PayPal order's current state. */
  private async fetchPaypalOrder(orderId: string, token: string): Promise<any> {
    const response = await axios.get(
      `${this.getPaypalBaseUrl()}/v2/checkout/orders/${orderId}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    return response.data;
  }

  /**
   * Captures an APPROVED order and records the payment. If PayPal reports the
   * order was already captured (a race with the webhook), it re-reads the order
   * and records the existing capture instead. Returns true on success.
   */
  private async captureAndRecord(orderId: string, token: string): Promise<boolean> {
    try {
      const response = await axios.post(
        `${this.getPaypalBaseUrl()}/v2/checkout/orders/${orderId}/capture`,
        {},
        {
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
        },
      );

      if (response.data?.status === 'COMPLETED') {
        const capture = response.data.purchase_units[0].payments.captures[0];
        await this.processSuccessfulPayment(
          orderId,
          parseFloat(capture.amount.value),
          capture.id,
        );
        return true;
      }

      await this.logPaymentEvent('warn', 'reconcile.capture_not_completed', `Reconcile capture of ${orderId} returned status ${response.data?.status}`, {
        paypalOrderId: orderId,
        meta: { status: response.data?.status },
      });
      return false;
    } catch (error: any) {
      const issue = error?.response?.data?.details?.[0]?.issue;
      if (issue === 'ORDER_ALREADY_CAPTURED') {
        // Webhook captured it between our GET and POST — record the existing one.
        const order = await this.fetchPaypalOrder(orderId, token);
        const capture = order?.purchase_units?.[0]?.payments?.captures?.[0];
        if (capture?.status === 'COMPLETED') {
          await this.processSuccessfulPayment(
            orderId,
            parseFloat(capture.amount.value),
            capture.id,
          );
          return true;
        }
      }
      // Card declined at capture — terminal for this order. Mark the invoice
      // failed and detach the order so the cron stops retrying. The buyer can
      // retry, which mints a fresh order id.
      if (issue === 'INSTRUMENT_DECLINED') {
        await this.recordPaypalOrderStatus(orderId, 'declined');
        await this.clearPendingPaypalOrder(orderId, InvoiceStatus.FAILED);
        await this.logPaymentEvent('warn', 'reconcile.declined', `Reconcile: order ${orderId} capture declined (INSTRUMENT_DECLINED) — marked invoice failed`, {
          paypalOrderId: orderId,
        });
        return false;
      }
      await this.recordPaypalOrderStatus(orderId, 'failed');
      await this.logPaymentEvent('error', 'reconcile.capture_error', `Reconcile capture failed for order ${orderId}`, {
        paypalOrderId: orderId,
        meta: error?.response?.data || String(error),
      });
      return false;
    }
  }

  /**
   * Manually reconcile a single invoice's PayPal payment on demand (support
   * action for a stuck "processing" invoice). Returns the resulting status.
   */
  async reconcileInvoicePayment(id: string): Promise<{
    reconciled: boolean;
    status: InvoiceStatus;
    amountPaid: number;
    reason?: string;
  }> {
    const invoice = await this.getInvoiceById(id);
    if (!invoice.paypalOrderId) {
      return {
        reconciled: false,
        status: invoice.status,
        amountPaid: invoice.amountPaid,
        reason: 'No pending PayPal order on this invoice',
      };
    }

    let reconciled = false;
    for (const orderId of this.reconcilableOrderIds(invoice)) {
      reconciled = await this.reconcilePaypalOrder(orderId);
      if (reconciled) break; // captured/settled — stop probing older orders
    }
    const fresh = await this.getInvoiceById(id);
    return {
      reconciled,
      status: fresh.status,
      amountPaid: fresh.amountPaid,
    };
  }

  /**
   * Order ids worth reconciling for an invoice: the current order plus any
   * still-open history orders (`created`/`replaced`). A buyer may have approved
   * a replaced order, so we probe those too. `abandoned`/`declined`/`failed`
   * entries are terminal and skipped, which keeps the set (and PayPal calls)
   * bounded and self-limiting over successive runs.
   */
  private reconcilableOrderIds(invoice: InvoiceDocument): string[] {
    const ids = new Set<string>();
    if (invoice.paypalOrderId) ids.add(invoice.paypalOrderId);
    for (const o of invoice.paypalOrderHistory ?? []) {
      if (o?.orderId && (o.status === 'created' || o.status === 'replaced')) {
        ids.add(o.orderId);
      }
    }
    return [...ids];
  }

  /**
   * Safety net for missed capture webhooks: every 30 minutes, take invoices
   * still holding a pending PayPal order that haven't been touched in the last
   * 10 minutes and reconcile them against PayPal. processSuccessfulPayment is
   * idempotent, so anything already recorded is skipped; dead/abandoned orders
   * are detached so they aren't retried.
   */
  @Cron(CronExpression.EVERY_30_MINUTES)
  async reconcilePendingPaypalOrders(): Promise<void> {
    const cutoff = new Date(Date.now() - 10 * 60 * 1000);
    const pending = await this.invoicesRepository.findPendingPaypalOrders(cutoff);
    if (!pending.length) return;

    await this.logPaymentEvent('info', 'reconcile.batch', `Reconciling ${pending.length} pending PayPal order(s) against PayPal`, {
      meta: { count: pending.length },
    });
    for (const invoice of pending) {
      for (const orderId of this.reconcilableOrderIds(invoice)) {
        const settled = await this.reconcilePaypalOrder(orderId);
        if (settled) break; // captured/settled — stop probing older orders
      }
    }
  }

  // ─── EasyPay Integration ──────────────────────────────────────────────────

  private async generateEasypayOrder(
    invoice: InvoiceDocument,
    paymentAmount: number,
  ): Promise<string> {
    const backendUrl = this.configService.get<string>('BACKEND_URL');
    if (!backendUrl) {
      throw new InternalServerErrorException('BACKEND_URL is not configured');
    }

    // Use the invoice's own billing currency (from the payload / brand).
    const currency = this.resolveCurrency(invoice);

    const xmlPayload = `<?xml version="1.0" encoding="UTF-8"?>
<sale>
    <api-key>${this.getEasypayKey()}</api-key>
    <redirect-url>${backendUrl}/invoices/confirm/easypay</redirect-url>
    <amount>${paymentAmount.toFixed(2)}</amount>
    <currency>${currency}</currency>
    <order-description>Invoice #${invoice.invoiceNumber}</order-description>
    <order-id>${invoice.invoiceNumber}</order-id>
</sale>`;

    try {
      const response = await axios.post(this.getEasypayBaseUrl(), xmlPayload, {
        headers: { 'Content-Type': 'text/xml' },
      });

      const parser = new XMLParser();
      const parsed = parser.parse(response.data);
      const data = parsed.response;

      if (!data) {
        throw new InternalServerErrorException(
          'Failed to parse EasyPay XML response',
        );
      }

      // The API returns '1' or 1 for success
      if (data.result !== '1' && data.result !== 1) {
        this.logger.error('EasyPay returned non-success result', data);
        throw new InternalServerErrorException('EasyPay order creation failed');
      }

      const formUrl = data['form-url'];
      let tokenId = data['token-id'] || data['transaction-id'];

      if (formUrl) {
        const parts = formUrl.split('/');
        tokenId = parts[parts.length - 1];
      }

      if (!formUrl || !tokenId) {
        throw new InternalServerErrorException(
          'EasyPay did not return form-url or token-id',
        );
      }

      const updatePayload: any = {
        easypayTokenId: tokenId,
        easypayFormUrl: formUrl,
      };

      if (invoice.easypayTokenId) {
        updatePayload.$push = {
          easypayTokenHistory: {
            tokenId: invoice.easypayTokenId,
            createdAt: new Date(),
            status: 'failed',
          },
        };
      }

      await this.invoicesRepository.update(
        invoice._id.toString(),
        updatePayload,
      );
      invoice.easypayTokenId = tokenId;
      invoice.easypayFormUrl = formUrl;

      return formUrl;
    } catch (error: any) {
      this.logger.error(
        'Failed to create EasyPay order',
        error?.response?.data || error,
      );
      throw new InternalServerErrorException('Failed to create EasyPay order');
    }
  }

  async handleEasypayConfirm(
    tokenId: string,
  ): Promise<{ success: boolean; invoiceId?: string }> {
    const invoice = await this.invoicesRepository.findByEasypayTokenId(tokenId);
    if (!invoice) {
      this.logger.warn(
        `Invoice with EasyPay Token ID ${tokenId} not found during confirm`,
      );
      return { success: false };
    }

    // ── Case 1: Already paid (webhook beat Step 3 to it) ──────────────
    if (
      invoice.status === InvoiceStatus.PAID ||
      invoice.status === InvoiceStatus.PARTIALLY_PAID
    ) {
      this.logger.warn(
        `Invoice ${invoice._id} already paid — duplicate confirm for token=${tokenId}`,
      );
      return { success: true, invoiceId: invoice._id.toString() };
    }

    // ── Case 2: Stale token — user retried and got a new token ─────────
    const isStaleToken = invoice.easypayTokenId !== tokenId;
    if (isStaleToken) {
      this.logger.warn(
        `Stale token=${tokenId} for invoice=${invoice._id} — active token is ${invoice.easypayTokenId}`,
      );
      return { success: false, invoiceId: invoice._id.toString() };
    }

    // ── Case 3: Processing lock ────────────────────────────────────────
    if (invoice.easypayProcessing) {
      this.logger.warn(`Step 3 already in-flight for token=${tokenId}`);
      return { success: false, invoiceId: invoice._id.toString() };
    }

    await this.invoicesRepository.update(invoice._id.toString(), {
      easypayProcessing: true,
    });

    try {
      const xmlPayload = `<?xml version="1.0" encoding="UTF-8"?>
<complete-action>
    <api-key>${this.getEasypayKey()}</api-key>
    <token-id>${tokenId}</token-id>
</complete-action>`;
      const response = await axios.post(this.getEasypayBaseUrl(), xmlPayload, {
        headers: { 'Content-Type': 'text/xml' },
      });

      const parser = new XMLParser();
      const parsed = parser.parse(response.data);
      const data = parsed.response;

      if (!data) {
        this.logger.error('Failed to parse EasyPay confirm XML response');
        return { success: false, invoiceId: invoice._id.toString() };
      }

      const capturedAmount = parseFloat(data.amount);
      const transactionId = data['transaction-id'];

      if (
        (data.result === '1' || data.result === 1) &&
        !isNaN(capturedAmount) &&
        transactionId
      ) {
        await this.processEasypaySuccessfulPayment(
          tokenId,
          capturedAmount,
          transactionId,
        );
        return { success: true, invoiceId: invoice._id.toString() };
      } else {
        this.logger.error(
          'EasyPay confirmation declined or failed verification',
          data,
        );

        // Check if it's just "Transaction previously completed" (Race condition where webhook won)
        if (
          (data.result === '3' || data.result === 3) &&
          (data['result-code'] === '300' || data['result-code'] === 300)
        ) {
          const latestInvoice = await this.invoicesRepository.findById(
            invoice._id.toString(),
          );
          if (
            latestInvoice &&
            (latestInvoice.status === InvoiceStatus.PAID ||
              latestInvoice.status === InvoiceStatus.PARTIALLY_PAID)
          ) {
            this.logger.log(
              `Invoice ${invoice._id} was already completed by webhook.`,
            );
            return { success: true, invoiceId: invoice._id.toString() };
          }
        }

        // Add status FAILED if transaction failed (and it's not already paid)
        await this.invoicesRepository.updateIf(
          invoice._id.toString(),
          {
            status: {
              $nin: [InvoiceStatus.PAID, InvoiceStatus.PARTIALLY_PAID],
            },
          },
          { status: InvoiceStatus.FAILED },
        );

        // Automatically generate a NEW formUrl for the user to try again
        try {
          const balanceDue = invoice.totalAmount - invoice.amountPaid;

          // When NMI returns no amount on decline (NaN or 0), we must fall back
          // to the correct instalment size — NOT the full balance.
          // For partial-payment invoices, use partialAmount (capped to balance),
          // otherwise charge the full remaining balance.
          const retryAmount =
            isNaN(capturedAmount) || capturedAmount <= 0
              ? invoice.isPartialPayment && invoice.partialAmount && invoice.partialAmount > 0
                ? Math.min(invoice.partialAmount, balanceDue)
                : balanceDue
              : capturedAmount;

          await this.generateEasypayOrder(invoice, retryAmount);
          this.logger.log(
            `Generated new EasyPay link for invoice ${invoice._id} after failure.`,
          );
        } catch (retryError) {
          this.logger.error(
            `Failed to regenerate EasyPay link after failure for invoice ${invoice._id}`,
            retryError,
          );
        }

        return { success: false, invoiceId: invoice._id.toString() };
      }
    } catch (error: any) {
      this.logger.error(
        'Failed to confirm EasyPay payment',
        error?.response?.data || error,
      );
      return { success: false, invoiceId: invoice._id.toString() };
    } finally {
      await this.invoicesRepository.update(invoice._id.toString(), {
        easypayProcessing: false,
      });
    }
  }

  async handleEasypayWebhook(body: any): Promise<void> {
    if (body.action === 'sale' && (body.result === '1' || body.result === 1)) {
      const tokenId = body['token-id'];
      const transactionId = body['transaction-id'];
      if (tokenId && transactionId) {
        const capturedAmount = parseFloat(body.amount);
        if (!isNaN(capturedAmount)) {
          await this.processEasypaySuccessfulPayment(
            tokenId,
            capturedAmount,
            transactionId,
          );
        }
      }
    }
  }

  private async processEasypaySuccessfulPayment(
    tokenId: string,
    amount: number,
    transactionId: string,
  ) {
    const invoice = await this.invoicesRepository.findByEasypayTokenId(tokenId);
    if (!invoice) {
      this.logger.warn(`Invoice with EasyPay Token ID ${tokenId} not found`);
      return;
    }

    if (invoice.status === InvoiceStatus.PAID) {
      this.logger.log(`Invoice ${invoice._id} already processed`);
      return;
    }

    const expectedAmount = invoice.totalAmount - invoice.amountPaid;

    // Amount validation with tolerance
    if (invoice.isPartialPayment) {
      if (amount > expectedAmount + 0.05) {
        this.logger.error(
          `Captured amount ${amount} exceeds balance due ${expectedAmount} for invoice ${invoice._id}`,
        );
        return;
      }
    } else {
      if (Math.abs(amount - expectedAmount) > 0.05) {
        this.logger.error(
          `Captured amount ${amount} does not match expected full balance ${expectedAmount} for invoice ${invoice._id}`,
        );
        return;
      }
    }

    const newAmountPaid = Math.round((invoice.amountPaid + amount) * 100) / 100;
    const balanceDue = invoice.totalAmount - newAmountPaid;

    let newStatus: InvoiceStatus = invoice.status;
    if (balanceDue <= 0.01) {
      newStatus = InvoiceStatus.PAID;
    } else {
      newStatus = InvoiceStatus.PARTIALLY_PAID;
    }

    // Convert the captured amount to USD at today's rate and lock it in.
    const currency = this.resolveCurrency(invoice);
    const { amountUsd, fxRate } = await this.currencyService.toUsd(
      amount,
      currency,
    );

    // Atomic update to prevent webhook + Step 3 race condition
    const updatedInvoice = await this.invoicesRepository.updateIf(
      invoice._id.toString(),
      { easypayTokenId: tokenId, status: { $ne: InvoiceStatus.PAID } },
      {
        amountPaid: newAmountPaid,
        status: newStatus,
        easypayTokenId: null,
        captureAmount: null,
        $push: {
          easypayTokenHistory: {
            tokenId: invoice.easypayTokenId,
            createdAt: new Date(),
            status: 'paid',
          },
          paymentHistory: {
            transactionId,
            amount,
            currency,
            amountUsd,
            fxRate,
            provider: 'easypay',
            createdAt: new Date(),
          },
        },
      },
    );

    if (updatedInvoice) {
      this.logger.log(
        `Invoice ${invoice._id} marked as ${newStatus} via EasyPay (Paid: ${newAmountPaid}, Balance: ${balanceDue}, Transaction: ${transactionId})`,
      );
      void this.syncLeadPayment(invoice, amount);
      void this.leaderboardGateway.broadcastUpdate();
      void this.upsellLeaderboardGateway.broadcastUpdate();
      void this.notificationsService.notifyInvoicePayment(invoice, amount, 'easypay');
    } else {
      this.logger.warn(
        `Skipped updating invoice ${invoice._id} - race condition or already processed`,
      );
    }
  }

  // ─── Authorize.Net Integration (Accept Hosted) ───────────────────────────
  // Standalone provider. Does NOT touch the PayPal or EasyPay flows above; it
  // only shares the common downstream (paymentHistory / leaderboards / lead
  // sync / notifications) so an Authorize.Net payment counts toward targets,
  // team revenue and the leaderboard identically to every other provider.

  /** Authorize.Net JSON API endpoint (getHostedPaymentPage, getTransactionDetails). */
  private getAuthnetApiUrl(): string {
    return this.configService.get<string>('AUTHNET_MODE') === 'production'
      ? 'https://api.authorize.net/xml/v1/request.api'
      : 'https://apitest.authorize.net/xml/v1/request.api';
  }

  /** Hosted pay-page URL the frontend POSTs the one-time token to. */
  private getAuthnetPayPageUrl(): string {
    return this.configService.get<string>('AUTHNET_MODE') === 'production'
      ? 'https://accept.authorize.net/payment/payment'
      : 'https://test.authorize.net/payment/payment';
  }

  private getAuthnetAuth(): { name: string; transactionKey: string } {
    const name = this.configService.get<string>('AUTHNET_API_LOGIN_ID');
    const transactionKey = this.configService.get<string>(
      'AUTHNET_TRANSACTION_KEY',
    );
    if (!name || !transactionKey) {
      throw new InternalServerErrorException(
        'Authorize.Net credentials are not configured',
      );
    }
    return { name, transactionKey };
  }

  /**
   * Authorize.Net's JSON responses are prefixed with a UTF-8 BOM which breaks
   * JSON.parse. axios therefore hands us the raw string — strip the BOM and
   * parse. Already-parsed objects (no BOM) pass through untouched.
   */
  private parseAuthnetResponse(data: any): any {
    if (data && typeof data === 'object') return data;
    if (typeof data === 'string') {
      return JSON.parse(data.replace(/^﻿/, '').trim());
    }
    throw new InternalServerErrorException(
      'Unexpected Authorize.Net response',
    );
  }

  /**
   * Creates an Accept Hosted payment page for the invoice and stores the
   * one-time token. Called on invoice creation and again (fresh) each time the
   * customer clicks "Pay Now" via getAuthnetLink — tokens expire ~15 min.
   * Returns the token + hosted pay-page URL for the frontend to auto-submit.
   */
  private async generateAuthnetOrder(
    invoice: InvoiceDocument,
    paymentAmount: number,
  ): Promise<{ token: string; formUrl: string }> {
    const backendUrl = this.configService.get<string>('BACKEND_URL');
    if (!backendUrl) {
      throw new InternalServerErrorException('BACKEND_URL is not configured');
    }
    const currency = this.resolveCurrency(invoice);
    const invoiceId = invoice._id.toString();

    // Both URLs go through the backend (a guaranteed public https origin) — the
    // handler then redirects the customer to the frontend success/cancel page.
    // Two hard requirements learned the hard way:
    //  1. NOT a FRONTEND_URL like http://localhost:5173 — Auth.Net's live API
    //     rejects non-public/localhost return URLs (misleading "must begin with
    //     http://" error).
    //  2. NO query string (no `?`/`&`). Accept Hosted embeds these URLs into its
    //     page's inline script WITHOUT escaping them, so a `&` breaks the page
    //     (SyntaxError → "g_errorPanelMessage is not defined"). We therefore
    //     carry the invoiceId in the PATH and use a distinct /cancel segment.
    // Recording is done by the webhook (source of truth) / the transId reconcile.
    const returnUrl = `${backendUrl}/invoices/confirm/authnet/${invoiceId}`;
    const cancelUrl = `${backendUrl}/invoices/confirm/authnet/${invoiceId}/cancel`;

    const requestBody = {
      getHostedPaymentPageRequest: {
        merchantAuthentication: this.getAuthnetAuth(),
        transactionRequest: {
          transactionType: 'authCaptureTransaction',
          amount: paymentAmount.toFixed(2),
          currencyCode: currency,
          order: {
            invoiceNumber: invoice.invoiceNumber,
            description: `Invoice #${invoice.invoiceNumber}`,
          },
        },
        hostedPaymentSettings: {
          setting: [
            {
              settingName: 'hostedPaymentReturnOptions',
              settingValue: JSON.stringify({
                showReceipt: true,
                url: returnUrl,
                urlText: 'Continue',
                cancelUrl,
                cancelUrlText: 'Cancel',
              }),
            },
            {
              settingName: 'hostedPaymentButtonOptions',
              settingValue: JSON.stringify({ text: 'Pay' }),
            },
            {
              settingName: 'hostedPaymentPaymentOptions',
              settingValue: JSON.stringify({ cardCodeRequired: true }),
            },
            {
              settingName: 'hostedPaymentOrderOptions',
              settingValue: JSON.stringify({ show: true }),
            },
          ],
        },
      },
    };

    try {
      const response = await axios.post(this.getAuthnetApiUrl(), requestBody, {
        headers: { 'Content-Type': 'application/json' },
      });
      const parsed = this.parseAuthnetResponse(response.data);

      const resultCode = parsed?.messages?.resultCode;
      const token = parsed?.token;
      if (resultCode !== 'Ok' || !token) {
        // Surface Authorize.Net's own error code + text (e.g. "E00007 User
        // authentication failed") so misconfiguration is diagnosable without
        // digging through logs.
        const msg = parsed?.messages?.message?.[0];
        const detail = msg
          ? `${msg.code}: ${msg.text}`
          : 'unknown error';
        this.logger.error(
          `Authorize.Net getHostedPaymentPage returned non-success — ${detail}`,
          parsed?.messages,
        );
        throw new InternalServerErrorException(
          `Authorize.Net order creation failed (${detail})`,
        );
      }

      const formUrl = this.getAuthnetPayPageUrl();
      await this.invoicesRepository.update(invoiceId, {
        authnetPaymentToken: token,
        authnetFormUrl: formUrl,
        $push: {
          authnetTransactionHistory: {
            token,
            status: 'created',
            createdAt: new Date(),
          },
        },
      });
      invoice.authnetPaymentToken = token;
      invoice.authnetFormUrl = formUrl;

      return { token, formUrl };
    } catch (error: any) {
      if (error instanceof InternalServerErrorException) throw error;
      this.logger.error(
        'Failed to create Authorize.Net hosted payment page',
        error?.response?.data || error,
      );
      throw new InternalServerErrorException(
        'Failed to create Authorize.Net order',
      );
    }
  }

  /**
   * Public, client-facing: mints a FRESH Accept Hosted token right when the
   * customer clicks "Pay Now" (mirrors getEasypayLink / getPaypalLink), so the
   * token is never stale. The frontend POSTs { token } to formUrl.
   */
  async getAuthnetLink(invoiceId: string): Promise<{
    formUrl: string;
    token: string;
    captureAmount: number;
    totalAmount: number;
    totalAmountPaid: number;
    remainingBalance: number;
  }> {
    const invoice = await this.getInvoiceById(invoiceId);

    if (invoice.status === InvoiceStatus.PAID) {
      throw new BadRequestException('Invoice is already fully paid.');
    }
    if ((invoice.type as PaymentProvider) !== PaymentProvider.AUTHORIZE_NET) {
      throw new BadRequestException('This invoice does not use Authorize.Net.');
    }

    const totalAmountPaid = invoice.amountPaid;
    const totalAmount = invoice.totalAmount;
    const balanceDue = totalAmount - totalAmountPaid;

    let captureAmount: number;
    if (
      invoice.captureAmount &&
      invoice.captureAmount > 0 &&
      invoice.captureAmount <= balanceDue
    ) {
      captureAmount = invoice.captureAmount;
    } else if (
      invoice.isPartialPayment &&
      invoice.partialAmount &&
      invoice.partialAmount > 0
    ) {
      captureAmount = Math.min(invoice.partialAmount, balanceDue);
    } else {
      captureAmount = balanceDue;
    }

    const remainingBalance =
      Math.round((balanceDue - captureAmount) * 100) / 100;

    const { token, formUrl } = await this.generateAuthnetOrder(
      invoice,
      captureAmount,
    );

    return {
      formUrl,
      token,
      captureAmount,
      totalAmount,
      totalAmountPaid,
      remainingBalance,
    };
  }

  /**
   * Fetches a transaction's authoritative state from Authorize.Net
   * (getTransactionDetails). Used to verify a payment really settled before we
   * record it, and to read the authoritative captured amount / invoiceNumber.
   */
  private async fetchAuthnetTransaction(transId: string): Promise<{
    responseCode: string;
    transactionStatus: string;
    authAmount: number;
    invoiceNumber?: string;
  } | null> {
    try {
      const response = await axios.post(
        this.getAuthnetApiUrl(),
        {
          getTransactionDetailsRequest: {
            merchantAuthentication: this.getAuthnetAuth(),
            transId,
          },
        },
        { headers: { 'Content-Type': 'application/json' } },
      );
      const parsed = this.parseAuthnetResponse(response.data);
      if (parsed?.messages?.resultCode !== 'Ok' || !parsed?.transaction) {
        this.logger.warn(
          `getTransactionDetails for ${transId} returned non-Ok`,
        );
        return null;
      }
      const t = parsed.transaction;
      return {
        responseCode: String(t.responseCode),
        transactionStatus: t.transactionStatus,
        authAmount: parseFloat(t.authAmount),
        invoiceNumber: t.order?.invoiceNumber,
      };
    } catch (error: any) {
      this.logger.error(
        `Failed to fetch Authorize.Net transaction ${transId}`,
        error?.response?.data || error,
      );
      return null;
    }
  }

  /**
   * Return-URL handler. Authorize.Net redirects the customer here after the
   * hosted payment. When the frontend passes the settled transId (via the iframe
   * communicator) we verify + record synchronously (fast path); otherwise we just
   * report current status and let the webhook record it. Idempotent either way.
   */
  async handleAuthnetConfirm(
    invoiceId: string,
    transId?: string,
  ): Promise<{ success: boolean; invoiceId?: string }> {
    const invoice = await this.getInvoiceById(invoiceId);
    if (!invoice) return { success: false };

    // Already recorded (webhook won the race) — treat as success.
    if (
      invoice.status === InvoiceStatus.PAID ||
      invoice.status === InvoiceStatus.PARTIALLY_PAID
    ) {
      return { success: true, invoiceId };
    }

    if (!transId) {
      // No transId to verify — recording will happen via the webhook.
      return { success: false, invoiceId };
    }

    const txn = await this.fetchAuthnetTransaction(transId);
    if (
      txn &&
      txn.responseCode === '1' &&
      !['declined', 'error', 'void', 'FDSPendingReview', 'FDSAuthorizedPendingReview'].includes(
        txn.transactionStatus,
      ) &&
      !isNaN(txn.authAmount) &&
      txn.authAmount > 0
    ) {
      await this.recordAuthnetPayment(invoice, txn.authAmount, transId);
      return { success: true, invoiceId };
    }

    return { success: false, invoiceId };
  }

  /**
   * Verifies an Authorize.Net webhook is genuine via the X-ANET-Signature
   * header: HMAC-SHA512 of the raw body keyed by the (hex-decoded) Signature Key.
   *
   * Fail-safe: if AUTHNET_SIGNATURE_KEY is not configured we SKIP verification
   * (return true) and warn — mirrors verifyPaypalWebhook — so a not-yet-generated
   * signature key can never silently drop real payments. Once set, only genuine
   * transmissions pass.
   */
  private verifyAuthnetWebhook(
    rawBody: Buffer | string | undefined,
    signatureHeader?: string,
  ): boolean {
    const signatureKey = this.configService.get<string>(
      'AUTHNET_SIGNATURE_KEY',
    );
    if (!signatureKey) {
      this.logger.warn(
        'AUTHNET_SIGNATURE_KEY not configured — skipping Authorize.Net webhook signature verification',
      );
      return true;
    }
    if (!signatureHeader || rawBody === undefined) {
      this.logger.warn(
        `Authorize.Net webhook missing signature header or raw body — rejecting (sigHeader=${!!signatureHeader}, rawBody=${rawBody === undefined ? 'undefined' : typeof rawBody})`,
      );
      return false;
    }

    // Header format: "sha512=<HEX>".
    const provided = signatureHeader.replace(/^sha512=/i, '').trim();
    const raw =
      typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;

    // Authorize.Net's Signature Key is a hex string, and their docs are
    // ambiguous about whether the HMAC key is the hex-DECODED bytes or the hex
    // string used as-is. Compute both and accept either — both still require
    // knowing the secret, so this is safe, just tolerant of that ambiguity.
    const computedHexKey = crypto
      .createHmac('sha512', Buffer.from(signatureKey, 'hex'))
      .update(raw)
      .digest('hex');
    const computedRawKey = crypto
      .createHmac('sha512', signatureKey)
      .update(raw)
      .digest('hex');

    const matches = (a: string, b: string): boolean => {
      try {
        const x = Buffer.from(a, 'hex');
        const y = Buffer.from(b, 'hex');
        return x.length === y.length && crypto.timingSafeEqual(x, y);
      } catch {
        return false;
      }
    };

    const okHex = matches(provided, computedHexKey);
    const okRaw = matches(provided, computedRawKey);
    if (!okHex && !okRaw) {
      // Diagnostic (no secrets): shows whether it's a raw-body problem (length)
      // or a key problem (neither hash prefix matches the header's).
      this.logger.warn(
        `Authorize.Net signature mismatch — rawLen=${raw.length}, keyLen=${signatureKey.length}, provided=${provided.slice(0, 16)}…, hexKey=${computedHexKey.slice(0, 16)}…, rawKey=${computedRawKey.slice(0, 16)}…`,
      );
    }
    return okHex || okRaw;
  }

  /**
   * Server-to-server webhook (source of truth). Verifies the signature, then for
   * a captured-payment event maps the event back to its invoice via the
   * INV-XXXX order number, confirms the transaction with Authorize.Net, and
   * records it. recordAuthnetPayment is idempotent, so duplicate/replayed
   * webhooks never double-count.
   */
  async handleAuthnetWebhook(
    body: any,
    rawBody: Buffer | string | undefined,
    signatureHeader?: string,
  ): Promise<void> {
    if (!this.verifyAuthnetWebhook(rawBody, signatureHeader)) {
      await this.logPaymentEvent(
        'warn',
        'authnet.webhook.unverified',
        'Discarding unverified Authorize.Net webhook',
        { meta: { eventType: body?.eventType } },
      );
      return;
    }

    const eventType: string = body?.eventType ?? '';
    // Only settled/captured payments credit revenue. authcapture = auth+capture
    // in one step (our transactionType); priorAuthCapture covers a later capture.
    const isCapture =
      eventType === 'net.authorize.payment.authcapture.created' ||
      eventType === 'net.authorize.payment.priorAuthCapture.created';
    if (!isCapture) return;

    const transId = body?.payload?.id ? String(body.payload.id) : null;
    const invoiceNumber = body?.payload?.invoiceNumber;
    if (!transId) return;

    // Trust, but verify: pull the authoritative amount + invoiceNumber from
    // Authorize.Net rather than the webhook payload alone.
    const txn = await this.fetchAuthnetTransaction(transId);
    const amount = txn?.authAmount ?? parseFloat(body?.payload?.authAmount);
    const invNum = txn?.invoiceNumber ?? invoiceNumber;

    if (!invNum || isNaN(amount) || amount <= 0) {
      await this.logPaymentEvent(
        'warn',
        'authnet.webhook.incomplete',
        `Authorize.Net webhook missing invoiceNumber/amount (txn ${transId})`,
        { transactionId: transId, meta: { invNum, amount } },
      );
      return;
    }
    if (txn && txn.responseCode !== '1') {
      await this.logPaymentEvent(
        'warn',
        'authnet.webhook.not_approved',
        `Authorize.Net txn ${transId} not approved (responseCode ${txn.responseCode})`,
        { transactionId: transId },
      );
      return;
    }

    const invoice =
      await this.invoicesRepository.findByInvoiceNumber(invNum);
    if (!invoice) {
      await this.logPaymentEvent(
        'warn',
        'authnet.webhook.invoice_not_found',
        `No invoice for Authorize.Net order number ${invNum} (txn ${transId})`,
        { transactionId: transId },
      );
      return;
    }

    await this.recordAuthnetPayment(invoice, amount, transId);
  }

  /**
   * Records a confirmed Authorize.Net payment onto the invoice and fires the
   * SAME downstream every other provider uses (lead sync, both leaderboard
   * broadcasts, FCM). Idempotent via the transactionId guard, so the return-URL
   * fast path and the webhook can both run without double-counting.
   */
  private async recordAuthnetPayment(
    invoice: InvoiceDocument,
    amount: number,
    transactionId: string,
  ): Promise<void> {
    const alreadyRecorded =
      await this.invoicesRepository.findByPaymentTransactionId(transactionId);
    if (alreadyRecorded) {
      this.logger.log(
        `Authorize.Net txn ${transactionId} already recorded — skipping duplicate`,
      );
      return;
    }

    const newAmountPaid = Math.round((invoice.amountPaid + amount) * 100) / 100;
    const balanceDue = invoice.totalAmount - newAmountPaid;
    const newStatus =
      balanceDue <= 0.01 ? InvoiceStatus.PAID : InvoiceStatus.PARTIALLY_PAID;

    const currency = this.resolveCurrency(invoice);
    const { amountUsd, fxRate } = await this.currencyService.toUsd(
      amount,
      currency,
    );

    // Atomic guard: only record if this exact token hasn't already settled and
    // the invoice isn't already fully paid (return-path vs webhook race).
    const updated = await this.invoicesRepository.updateIf(
      invoice._id.toString(),
      { status: { $ne: InvoiceStatus.PAID } },
      {
        amountPaid: newAmountPaid,
        status: newStatus,
        authnetTransactionId: transactionId,
        authnetPaymentToken: null,
        captureAmount: null,
        $push: {
          authnetTransactionHistory: {
            token: invoice.authnetPaymentToken ?? '',
            transactionId,
            status: 'paid',
            createdAt: new Date(),
          },
          paymentHistory: {
            transactionId,
            amount,
            currency,
            amountUsd,
            fxRate,
            provider: 'authorizenet',
            createdAt: new Date(),
          },
        },
      },
    );

    if (!updated) {
      this.logger.warn(
        `Skipped recording Authorize.Net payment for invoice ${invoice._id} — already paid / race`,
      );
      return;
    }

    await this.logPaymentEvent(
      'info',
      'authnet.payment.recorded',
      `Invoice ${invoice._id} marked ${newStatus} via Authorize.Net (Paid: ${newAmountPaid}, Txn: ${transactionId})`,
      {
        invoiceId: invoice._id.toString(),
        transactionId,
        meta: { amount, currency, amountUsd, fxRate, status: newStatus },
      },
    );

    void this.syncLeadPayment(invoice, amount);
    void this.leaderboardGateway.broadcastUpdate();
    void this.upsellLeaderboardGateway.broadcastUpdate();
    void this.notificationsService.notifyInvoicePayment(
      invoice,
      amount,
      'authorizenet',
    );
  }

  // ─── Soft Delete (Admin) ──────────────────────────────────────────────────

  async softDelete(id: string): Promise<InvoiceDocument> {
    const invoice = await this.invoicesRepository.findById(id);
    if (!invoice) {
      throw new NotFoundException('Invoice not found.');
    }
    const deletedInvoice = await this.invoicesRepository.softDelete(id);
    if (!deletedInvoice) {
      throw new InternalServerErrorException('Failed to delete invoice.');
    }

    // If this invoice's payments fell inside an already-CLOSED team-month, its
    // frozen snapshot still counts the now-deleted revenue. Recompute those
    // closed snapshots so the deleted invoice no longer affects them. The
    // invoice is already soft-deleted above, so the recompute excludes it.
    try {
      const creatorId =
        (invoice.createdBy as any)?._id?.toString() ??
        invoice.createdBy?.toString();
      const paymentDates = (invoice.paymentHistory ?? [])
        .map((p) => p.createdAt)
        .filter(Boolean)
        .map((d) => new Date(d));
      if (creatorId && paymentDates.length) {
        await this.teamMonthsService.recomputeClosedForDeletedInvoice(
          creatorId,
          paymentDates,
        );
      }
    } catch (err: any) {
      // Never let a snapshot-recompute failure block the deletion itself.
      this.logger.error(
        'recomputeClosedForDeletedInvoice failed',
        err?.message,
      );
    }

    // Roll back the linked lead: remove the revenue this invoice contributed and,
    // if the lead is still marked PAID, revert it to its previous status so it no
    // longer counts as a conversion (e.g. in Brand-ROI convRate). Best-effort.
    try {
      const clientId =
        (invoice.clientId as any)?._id?.toString() ??
        invoice.clientId?.toString();
      if (clientId && invoice.amountPaid > 0) {
        const client = await this.clientModel
          .findById(clientId)
          .select('email')
          .lean()
          .exec();
        if (client?.email) {
          await this.leadsRepository.revertLeadPaidByEmail(
            client.email,
            invoice.amountPaid,
          );
        }
      }
    } catch (err: any) {
      this.logger.error('revertLeadPaidByEmail failed', err?.message);
    }

    // If this invoice had a commission split, void it (the invoice is gone) and
    // recompute the partner rep's closed snapshots too — the creator's were
    // handled above. Then refresh leaderboards. Best-effort.
    try {
      const split = await this.commissionSplitsRepository.findActiveByInvoice(id);
      if (split) {
        await this.commissionSplitsRepository.softDelete(split._id.toString());
        const paymentDates = (invoice.paymentHistory ?? [])
          .map((p) => p.createdAt)
          .filter(Boolean)
          .map((d) => new Date(d));
        await this.teamMonthsService.recomputeClosedForReps(
          [split.repA.toString(), split.repB.toString()],
          paymentDates,
        );
        void this.leaderboardGateway.broadcastUpdate();
        void this.upsellLeaderboardGateway.broadcastUpdate();
      }
    } catch (err: any) {
      this.logger.error('void commission split on invoice delete failed', err?.message);
    }

    return deletedInvoice;
  }
}
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

// ─── Enums ────────────────────────────────────────────────────────────────────

export enum InvoiceStatus {
  DRAFT = 'draft',
  SENT = 'sent',
  PAID = 'paid',
  PARTIALLY_PAID = 'partially_paid',
  OVERDUE = 'overdue',
  CANCELLED = 'cancelled',
  FAILED = 'failed',
  UNPAID = 'unpaid',
}

// ─── Embedded Sub-Schema: ServiceItem ─────────────────────────────────────────

@Schema({ _id: false })
export class ServiceItem {
  @Prop({ required: false })
  description?: string;

  @Prop({ required: true, min: 0 })
  rate: number;

  @Prop({ required: true, min: 1 })
  quantity: number;
}

export const ServiceItemSchema = SchemaFactory.createForClass(ServiceItem);

// ─── Main Schema ──────────────────────────────────────────────────────────────

export type InvoiceDocument = HydratedDocument<Invoice>;

@Schema({ timestamps: true })
export class Invoice {
  /** Auto-generated, human-readable invoice number e.g. INV-0001 */
  @Prop({ required: true, unique: true })
  invoiceNumber: string;

  @Prop({ type: Types.ObjectId, ref: 'Client', required: true })
  clientId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Brand', required: true })
  brandId: Types.ObjectId;

  /** The user who created this invoice (extracted from JWT) */
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  createdBy: Types.ObjectId;

  @Prop({ required: true })
  dateOfIssue: Date;

  @Prop({ required: true })
  dueDate: Date;

  /** Line-items / services billed on this invoice */
  @Prop({ type: [ServiceItemSchema], required: true })
  services: ServiceItem[];

  /**
   * Flat or percentage discount applied to the subtotal.
   * Stored as a raw amount (the service layer calculates it).
   */
  @Prop({ default: 0, min: 0 })
  discount: number;

  @Prop({ default: 0 })
  tax: number;

  /** Grand total after services, tax, and discount */
  @Prop({ required: true, min: 0 })
  totalAmount: number;

  /** Amount paid so far, useful for partial payments */
  @Prop({ default: 0, min: 0 })
  amountPaid: number;

  /** PayPal Order ID for mapping webhook events */
  @Prop({ default: null })
  paypalOrderId: string | null;

  /** EasyPay token-id from Step 1 — used in Step 3 to confirm payment */
  @Prop({ default: null })
  easypayTokenId: string | null;

  /** EasyPay form-url for the frontend to POST to */
  @Prop({ default: null })
  easypayFormUrl: string | null;

  /**
   * Authorize.Net (Accept Hosted) one-time form token from getHostedPaymentPage.
   * The frontend POSTs this token to the hosted pay page. Regenerated on every
   * "Pay Now" (tokens expire ~15 min), so it's never stale. Cleared once paid.
   */
  @Prop({ default: null })
  authnetPaymentToken: string | null;

  /** Authorize.Net hosted pay-page URL the frontend POSTs the token to. */
  @Prop({ default: null })
  authnetFormUrl: string | null;

  /** Authorize.Net transaction id (transId) of the settled payment. */
  @Prop({ default: null })
  authnetTransactionId: string | null;

  /**
   * History of every Authorize.Net hosted token generated for this invoice and
   * its outcome (mirrors easypayTokenHistory). status: 'created' | 'paid' | 'failed'.
   */
  @Prop({
    type: [
      {
        token: String,
        transactionId: String,
        status: String,
        createdAt: { type: Date, default: Date.now },
      },
    ],
    default: [],
  })
  authnetTransactionHistory: {
    token: string;
    transactionId?: string;
    status: string;
    createdAt: Date;
  }[];

  /**
   * The currency this invoice is billed in (ISO 4217, e.g. 'USD', 'GBP', 'CAD').
   * Denormalized from the brand at creation so reporting can convert to USD
   * without a $lookup. Absent on legacy invoices → treated as USD.
   */
  @Prop({ default: 'USD' })
  currency: string;

  /**
   * History of all successful payments (captures) for this invoice.
   *
   * `amount` is the raw captured amount in the invoice's `currency`.
   * `amountUsd` / `fxRate` are the USD-converted value and the rate locked at
   * the moment of payment (USD per 1 unit of currency). Legacy entries lack
   * these — readers fall back to `amount` (those were all USD).
   */
  @Prop({
    type: [
      {
        transactionId: String,
        amount: Number,
        currency: { type: String, default: 'USD' },
        amountUsd: Number,
        fxRate: Number,
        provider: { type: String, enum: ['paypal', 'easypay', 'manual', 'authorizenet'] },
        createdAt: { type: Date, default: Date.now },
        // Refund/chargeback deductions are stored as NEGATIVE entries.
        // `kind` distinguishes them; `attributedTo` credits the negative revenue
        // directly to a rep (bypassing commission-split reattribution).
        kind: { type: String, enum: ['payment', 'refund', 'chargeback'], default: 'payment' },
        attributedTo: { type: Types.ObjectId, ref: 'User', default: null },
      },
    ],
    default: [],
  })
  paymentHistory: {
    transactionId: string;
    amount: number;
    currency?: string;
    amountUsd?: number;
    fxRate?: number | null;
    provider: string;
    createdAt: Date;
    kind?: 'payment' | 'refund' | 'chargeback';
    attributedTo?: Types.ObjectId | null;
  }[];

  /** History of all EasyPay tokens generated for this invoice */
  @Prop({
    type: [{ tokenId: String, createdAt: Date, status: String }],
    default: [],
  })
  easypayTokenHistory: { tokenId: string; createdAt: Date; status: string }[];

  /**
   * History of every PayPal order generated for this invoice and its outcome.
   * status: 'created' | 'completed' | 'declined' | 'failed' | 'abandoned' | 'replaced'.
   * Lets you trace which order id paid, declined, or failed (like easypayTokenHistory).
   */
  @Prop({
    type: [
      {
        orderId: String,
        status: String,
        amount: Number,
        createdAt: { type: Date, default: Date.now },
        updatedAt: Date,
      },
    ],
    default: [],
  })
  paypalOrderHistory: {
    orderId: string;
    status: string;
    amount?: number;
    createdAt: Date;
    updatedAt?: Date;
  }[];

  /** Processing lock for EasyPay Step 3 confirm */
  @Prop({ default: false })
  easypayProcessing: boolean;

  /** Whether the client can pay this invoice in instalments */
  @Prop({ default: false })
  isPartialPayment: boolean;

  @Prop({ default: null })
  partialAmount: number | null;

  /**
   * The exact amount the current pending PayPal order will capture.
   * Updated every time a new payment link is generated.
   * Cleared to null once the payment is captured/settled.
   */
  @Prop({ default: null })
  captureAmount: number | null;

  @Prop({ enum: InvoiceStatus, default: InvoiceStatus.UNPAID })
  status: InvoiceStatus;

  @Prop({ default: false })
  isDeleted: boolean;

  @Prop({ default: null })
  deletedAt: Date | null;

  @Prop({ default: null })
  termsAndCondition: string | null;

  @Prop({ default: null })
  termsText: string | null;

  @Prop({ default: null })
  termsUrl: string | null;

  @Prop({ default: null })
  notes: string | null;

  /** The chosen payment provider type, e.g. 'paypal' or 'easypay' */
  @Prop({ default: 'paypal' })
  type: string;

  /** Timestamp of the most recent GET-by-id hit (e.g. client opening the link) */
  @Prop({ type: Date, default: null })
  lastSeen: Date | null;
}

export const InvoiceSchema = SchemaFactory.createForClass(Invoice);

// ─── Indexes ──────────────────────────────────────────────────────────────────
// Non-unique compound indexes matched to the app's hot read paths. Repeated
// values (createdBy, status, clientId, brandId) are expected and fine — that's
// exactly what a normal index is for. `isDeleted` leads every reporting index
// because every query filters `isDeleted: false` first. Only `invoiceNumber`
// stays unique (declared inline on the field). None of these change behaviour;
// they just let MongoDB seek instead of full-scanning the collection.

// Payment-provider lookups (webhook / confirm hot paths — external callers).
InvoiceSchema.index({ paypalOrderId: 1 });
InvoiceSchema.index({ easypayTokenId: 1 });
InvoiceSchema.index({ authnetPaymentToken: 1 });
// Duplicate-payment guard: "does any invoice already contain this transactionId?"
InvoiceSchema.index({ 'paymentHistory.transactionId': 1 });

// Revenue / dashboard / list aggregations (all filter isDeleted:false first).
InvoiceSchema.index({ isDeleted: 1, createdBy: 1 }); // per-rep revenue, user lists, scoping
InvoiceSchema.index({ isDeleted: 1, clientId: 1 }); // client revenue stats
InvoiceSchema.index({ isDeleted: 1, brandId: 1 }); // brand ROI, brand-filtered dashboards
InvoiceSchema.index({ isDeleted: 1, status: 1 }); // leaderboard (paid statuses) + status filters
// Revenue-by-payment-date (list fromDate/toDate, team-months, refunds range).
InvoiceSchema.index({ isDeleted: 1, 'paymentHistory.createdAt': -1 });
// Default paginated-list sort.
InvoiceSchema.index({ isDeleted: 1, createdAt: -1 });

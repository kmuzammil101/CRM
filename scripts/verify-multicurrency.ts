/* eslint-disable no-console */
/**
 * Thorough end-to-end verification of multi-currency → USD reporting.
 *
 * SAFETY: connects to an ISOLATED throwaway database (dbName below) on the same
 * cluster, seeds mock invoices + users, runs the REAL aggregation pipelines
 * (revenue attribution, billing outstanding, and the live LeaderboardService),
 * then DROPS that database. It never touches production data, dashboards,
 * leaderboards or notifications.
 *
 * Run with:  npx ts-node scripts/verify-multicurrency.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import mongoose, { Schema } from 'mongoose';
import { CurrencyService } from '../src/currency/currency.service';
import {
  revenueEventStages,
  revenueDateMatch,
} from '../src/common/utils/revenue-attribution';
import { toUsdExpr } from '../src/common/utils/currency-aggregation';
import { LeaderboardService } from '../src/leaderboard/leaderboard.service';
import { JobRole } from '../src/users/schemas/user.schema';

const THROWAWAY_DB = 'crm_currency_verify';
let pass = true;

function loadEnv() {
  const text = fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8');
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i <= 0) continue;
    const key = line.slice(0, i).trim();
    if (!process.env[key]) process.env[key] = line.slice(i + 1).trim();
  }
}

function check(label: string, expected: number, got: number, tol = 0.05) {
  const ok = Math.abs(expected - got) <= tol;
  if (!ok) pass = false;
  console.log(
    `${ok ? 'PASS ✅' : 'FAIL ❌'}  ${label}: expected $${expected.toFixed(2)}  got $${got.toFixed(2)}`,
  );
}

async function main() {
  loadEnv();
  const conn = await mongoose
    .createConnection(process.env.MONGODB_URI!, { dbName: THROWAWAY_DB })
    .asPromise();
  console.log(`Connected to isolated db: ${THROWAWAY_DB}\n`);

  const InvoiceSchema = new Schema(
    {
      invoiceNumber: String,
      createdBy: Schema.Types.ObjectId,
      clientId: Schema.Types.ObjectId,
      dateOfIssue: Date,
      totalAmount: Number,
      amountPaid: Number,
      currency: { type: String, default: 'USD' },
      status: String,
      isDeleted: { type: Boolean, default: false },
      paymentHistory: [
        {
          transactionId: String,
          amount: Number,
          currency: String,
          amountUsd: Number,
          fxRate: Number,
          provider: String,
          createdAt: Date,
        },
      ],
    },
    { timestamps: true },
  );
  const Invoice = conn.model('Invoice', InvoiceSchema);
  const UserModel = conn.model(
    'User',
    new Schema({ name: String, job: String, isDeleted: Boolean }),
  );

  const currency = new CurrencyService({
    get: (k: string) => process.env[k],
  } as any);
  const rates = await currency.getRates();
  if (!rates) throw new Error('Could not fetch live exchange rates');
  const usd = (amount: number, code: string) =>
    code === 'USD' ? amount : amount / (rates as any)[code];
  console.log(
    `Live rates (per USD): GBP=${rates.GBP} CAD=${rates.CAD} EUR=${rates.EUR}\n`,
  );

  const now = new Date();
  const todayStart = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  );

  // Two frontsell users for the leaderboard.
  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();
  await UserModel.insertMany([
    { _id: userA, name: 'Alice', job: JobRole.FRONTSELL, isDeleted: false },
    { _id: userB, name: 'Bob', job: JobRole.FRONTSELL, isDeleted: false },
  ]);

  // Build a PAID paymentHistory entry converting at the real locked rate.
  async function pay(amount: number, code: string, provider = 'paypal') {
    const c = await currency.toUsd(amount, code);
    return {
      transactionId: `txn-${Math.random()}`,
      amount,
      currency: code,
      amountUsd: c.amountUsd,
      fxRate: c.fxRate,
      provider,
      createdAt: now,
    };
  }

  const seeds: any[] = [
    // Alice — GBP (paypal) + CAD (easypay), both fully paid today.
    {
      invoiceNumber: 'A-GBP',
      createdBy: userA,
      clientId: new mongoose.Types.ObjectId(),
      dateOfIssue: now,
      totalAmount: 1000,
      amountPaid: 1000,
      currency: 'GBP',
      status: 'paid',
      paymentHistory: [await pay(1000, 'GBP', 'paypal')],
    },
    {
      invoiceNumber: 'A-CAD',
      createdBy: userA,
      clientId: new mongoose.Types.ObjectId(),
      dateOfIssue: now,
      totalAmount: 1000,
      amountPaid: 1000,
      currency: 'CAD',
      status: 'paid',
      paymentHistory: [await pay(1000, 'CAD', 'easypay')],
    },
    // Alice — legacy USD invoice (paymentHistory WITHOUT amountUsd) → fallback.
    {
      invoiceNumber: 'A-LEGACY',
      createdBy: userA,
      clientId: new mongoose.Types.ObjectId(),
      dateOfIssue: now,
      totalAmount: 300,
      amountPaid: 300,
      currency: 'USD',
      status: 'paid',
      paymentHistory: [
        {
          transactionId: 'legacy',
          amount: 300,
          provider: 'manual',
          createdAt: now,
        },
      ],
    },
    // Bob — EUR (manual) + a PARTIALLY-paid GBP invoice with TWO instalments.
    {
      invoiceNumber: 'B-EUR',
      createdBy: userB,
      clientId: new mongoose.Types.ObjectId(),
      dateOfIssue: now,
      totalAmount: 1000,
      amountPaid: 1000,
      currency: 'EUR',
      status: 'paid',
      paymentHistory: [await pay(1000, 'EUR', 'manual')],
    },
    {
      invoiceNumber: 'B-GBP-PARTIAL',
      createdBy: userB,
      clientId: new mongoose.Types.ObjectId(),
      dateOfIssue: now,
      totalAmount: 1000,
      amountPaid: 600,
      currency: 'GBP',
      status: 'partially_paid',
      paymentHistory: [
        await pay(400, 'GBP', 'paypal'),
        await pay(200, 'GBP', 'easypay'),
      ],
    },
    // Unpaid CAD invoice — for OUTSTANDING conversion (no user, not on board).
    {
      invoiceNumber: 'UNPAID-CAD',
      createdBy: new mongoose.Types.ObjectId(),
      clientId: new mongoose.Types.ObjectId(),
      dateOfIssue: now,
      totalAmount: 1000,
      amountPaid: 0,
      currency: 'CAD',
      status: 'sent',
      paymentHistory: [],
    },
  ];
  await Invoice.insertMany(seeds);

  // ── Expected USD figures ───────────────────────────────────────────────────
  const aliceUsd = usd(1000, 'GBP') + usd(1000, 'CAD') + 300;
  const bobUsd = usd(1000, 'EUR') + usd(400, 'GBP') + usd(200, 'GBP');
  const totalRevenueUsd = aliceUsd + bobUsd;
  const outstandingUsd = usd(1000, 'CAD');

  console.log('── 1. Total revenue (revenueEventStages) ──');
  const rev = await Invoice.aggregate([
    { $match: { isDeleted: false } },
    ...revenueEventStages(),
    ...revenueDateMatch(null),
    { $group: { _id: null, total: { $sum: '$revenueAmount' } } },
  ]);
  check('Total revenue USD', totalRevenueUsd, rev[0]?.total ?? 0);

  console.log('\n── 2. Outstanding balance (toUsdExpr, live rate) ──');
  const out = await Invoice.aggregate([
    { $match: { isDeleted: false } },
    {
      $group: {
        _id: null,
        outstandingUsd: {
          $sum: {
            $cond: [
              { $ne: ['$status', 'paid'] },
              toUsdExpr({ $subtract: ['$totalAmount', '$amountPaid'] }, rates),
              0,
            ],
          },
        },
      },
    },
  ]);
  // Outstanding = unpaid CAD invoice (1000) + remaining 400 GBP of the partial.
  check(
    'Outstanding USD',
    outstandingUsd + usd(400, 'GBP'),
    out[0]?.outstandingUsd ?? 0,
  );

  console.log('\n── 3. Leaderboard day revenue (real LeaderboardService) ──');
  const leaderboard = new LeaderboardService(Invoice as any, {
    getOpenPeriodStartByUser: async () => new Map(),
  } as any);
  const day = await leaderboard.topByRevenue(todayStart, JobRole.FRONTSELL);
  const alice = day.find((d) => d.userId?.toString() === userA.toString());
  const bob = day.find((d) => d.userId?.toString() === userB.toString());
  console.log(
    `  Board: ${day.map((d) => `#${d.rank} ${d.name} $${d.value.toFixed(2)}`).join('  ')}`,
  );
  check('Alice leaderboard USD', aliceUsd, alice?.value ?? 0);
  check('Bob leaderboard USD', bobUsd, bob?.value ?? 0);
  if (day[0]?.name !== 'Alice') {
    pass = false;
    console.log('FAIL ❌  Expected Alice ranked #1');
  } else {
    console.log('PASS ✅  Alice correctly ranked #1');
  }

  await conn.dropDatabase();
  await conn.close();
  console.log(`\nDropped throwaway db ${THROWAWAY_DB}.`);
  console.log(pass ? '\nALL CHECKS PASSED ✅' : '\nSOME CHECKS FAILED ❌');
  process.exit(pass ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

import { PipelineStage } from 'mongoose';
import { InvoiceStatus } from '../../invoices/schemas/invoice.schema';

/**
 * Revenue attribution by *payment date*.
 *
 * Historically revenue was summed from `amountPaid` and grouped/filtered by the
 * invoice's `dateOfIssue` (creation date). That meant an invoice created in May
 * but paid in June counted toward May. These helpers move revenue to the month
 * the money was actually received, tracked via `paymentHistory`.
 *
 * All revenue is reported in USD. Each paymentHistory entry stores `amountUsd`
 * (converted at the rate locked on payment day); legacy entries without it fall
 * back to the raw `amount`, which was always USD historically.
 *
 * `revenueEventStages()` explodes each invoice into individual "revenue events":
 *  - Invoices WITH paymentHistory: one event per entry
 *      { revenueDate: paymentHistory.createdAt, revenueAmount: amountUsd ?? amount }
 *    This naturally splits partial payments across the months they happened in.
 *  - Invoices with NO paymentHistory but money on record (legacy / pre-history
 *    data): a single fallback event at `dateOfIssue` using `amountPaid` (or
 *    `totalAmount` when a fully-paid invoice never recorded `amountPaid`). This
 *    guarantees no revenue silently disappears.
 *
 * After these stages every document exposes `revenueDate` (Date) and
 * `revenueAmount` (number). Apply the date-range $match on `revenueDate`
 * (see `revenueDateMatch`) and `$sum: '$revenueAmount'` to aggregate.
 */
export function revenueEventStages(): PipelineStage[] {
  return [
    {
      $addFields: {
        _fallbackAmount: {
          $cond: [
            { $gt: ['$amountPaid', 0] },
            '$amountPaid',
            {
              $cond: [
                { $eq: ['$status', InvoiceStatus.PAID] },
                '$totalAmount',
                0,
              ],
            },
          ],
        },
      },
    },
    {
      $addFields: {
        _revenueEvents: {
          $cond: [
            { $gt: [{ $size: { $ifNull: ['$paymentHistory', []] } }, 0] },
            {
              $map: {
                input: '$paymentHistory',
                as: 'p',
                in: {
                  revenueDate: '$$p.createdAt',
                  // Prefer the USD-converted amount (locked at payment time).
                  // Legacy entries lack amountUsd → fall back to the raw amount
                  // (those were all USD, so the value is already correct).
                  revenueAmount: { $ifNull: ['$$p.amountUsd', '$$p.amount'] },
                  // Refund/chargeback entries credit a specific rep directly.
                  attributedTo: '$$p.attributedTo',
                },
              },
            },
            {
              $cond: [
                { $gt: ['$_fallbackAmount', 0] },
                [
                  {
                    revenueDate: '$dateOfIssue',
                    revenueAmount: '$_fallbackAmount',
                    attributedTo: null,
                  },
                ],
                [],
              ],
            },
          ],
        },
      },
    },
    { $unwind: '$_revenueEvents' },
    {
      $addFields: {
        revenueDate: '$_revenueEvents.revenueDate',
        revenueAmount: '$_revenueEvents.revenueAmount',
        attributedTo: '$_revenueEvents.attributedTo',
      },
    },
  ] as PipelineStage[];
}

/**
 * Returns a `$match` stage (wrapped in an array for easy spreading) that filters
 * the exploded revenue events by `revenueDate`. Pass the same range object that
 * was previously applied to `dateOfIssue`. A null/undefined range means all-time
 * and yields no stage.
 */
export function revenueDateMatch(
  range?: Record<string, any> | null,
): PipelineStage[] {
  return range ? [{ $match: { revenueDate: range } }] : [];
}

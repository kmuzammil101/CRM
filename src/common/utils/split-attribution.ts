/**
 * Commission-split revenue reattribution — shared aggregation stages.
 *
 * A commission split moves a share of an invoice's received revenue from its
 * creator (repA) to another rep (repB), expressed as percentages (repAPercent +
 * repBPercent = 100). Since every dashboard/leaderboard aggregation attributes
 * revenue by `createdBy`, these stages let any of them become "split-aware" with
 * a one-line insert.
 *
 * Preconditions — before inserting, each pipeline document must expose:
 *   - `_id`          : the invoice's _id (used to look up its split)
 *   - <repField>     : the user the revenue is currently credited to (createdBy)
 *   - <amountField>  : the USD revenue amount to (possibly) split
 *
 * Effect — for an invoice WITH an active split, the document is exploded into two
 * documents: repA credited `amount * repAPercent/100`, repB credited the rest.
 * Both `<repField>` and `<amountField>` are OVERWRITTEN with the per-rep values,
 * so a downstream `$group: { _id: '$'+repField, ... $sum: '$'+amountField }`
 * produces split-aware totals with no further changes. Invoices WITHOUT a split
 * pass through byte-for-byte unchanged (single doc, same rep, same amount).
 *
 * Insert these stages AFTER `<amountField>` is computed and any
 * `amount > 0` filter, and immediately BEFORE the group that sums it.
 *
 * `attributedToField` (optional): a field holding a rep id for events that must
 * be credited to that rep DIRECTLY (refund/chargeback deductions), bypassing
 * commission-split reattribution. Null/absent → normal split logic applies.
 */
export function splitAttributionStages(
  amountField: string,
  repField = 'createdBy',
  attributedToField?: string,
): any[] {
  const amt = `$${amountField}`;
  const rep = `$${repField}`;
  const attributed = attributedToField ? `$${attributedToField}` : null;
  const splitBranch = {
    $cond: [
      { $ifNull: ['$_split', false] },
      [
        {
          rep: '$_split.repA',
          amount: { $divide: [{ $multiply: [amt, '$_split.repAPercent'] }, 100] },
        },
        {
          rep: '$_split.repB',
          amount: { $divide: [{ $multiply: [amt, '$_split.repBPercent'] }, 100] },
        },
      ],
      [{ rep, amount: amt }],
    ],
  };
  return [
    {
      $lookup: {
        from: 'commissionsplits',
        let: { invId: '$_id' },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ['$invoiceId', '$$invId'] },
                  { $eq: ['$isDeleted', false] },
                ],
              },
            },
          },
          { $project: { repA: 1, repB: 1, repAPercent: 1, repBPercent: 1 } },
        ],
        as: '_split',
      },
    },
    { $addFields: { _split: { $arrayElemAt: ['$_split', 0] } } },
    {
      $addFields: {
        _repEvents: attributed
          ? {
              // Events with an explicit attributedTo (refund/chargeback) credit
              // that rep directly; everything else uses the split branch.
              $cond: [
                { $ifNull: [attributed, false] },
                [{ rep: attributed, amount: amt }],
                splitBranch,
              ],
            }
          : splitBranch,
      },
    },
    { $unwind: '$_repEvents' },
    {
      $set: {
        [repField]: '$_repEvents.rep',
        [amountField]: '$_repEvents.amount',
      },
    },
  ];
}

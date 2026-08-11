import { splitAttributionStages } from './split-attribution';

/**
 * Structural guards for the reattribution pipeline fragment. We can't run Mongo
 * here, so these lock in the invariants the dashboards rely on: it looks up the
 * split, splits the amount by the stored percentages, and overwrites the rep +
 * amount fields so a downstream group-by-rep yields split-aware totals.
 */
describe('splitAttributionStages', () => {
  it('looks up the active split from the commissionsplits collection', () => {
    const stages = splitAttributionStages('revenueAmount');
    const lookup = stages.find((s) => s.$lookup)?.$lookup;
    expect(lookup.from).toBe('commissionsplits');
    // Only non-deleted splits participate.
    const cond = JSON.stringify(lookup.pipeline);
    expect(cond).toContain('isDeleted');
    expect(cond).toContain('invoiceId');
  });

  it('divides the amount by repAPercent/100 and repBPercent/100', () => {
    const stages = splitAttributionStages('revenueAmount');
    const json = JSON.stringify(stages);
    expect(json).toContain('$_split.repAPercent');
    expect(json).toContain('$_split.repBPercent');
    // Percentage math: multiply by the percent then divide by 100.
    expect(json).toContain('"$divide"');
    expect(json).toContain('100');
    expect(json).toContain('$revenueAmount');
  });

  it('overwrites the rep + amount fields so downstream group-by-rep works', () => {
    const stages = splitAttributionStages('revenueAmount', 'createdBy');
    const setStage = stages.find((s) => s.$set)?.$set;
    expect(setStage).toBeDefined();
    expect(setStage.createdBy).toBe('$_repEvents.rep');
    expect(setStage.revenueAmount).toBe('$_repEvents.amount');
  });

  it('honors a custom amount + rep field name', () => {
    const stages = splitAttributionStages('_amt', 'createdBy');
    const setStage = stages.find((s) => s.$set)?.$set;
    expect(setStage._amt).toBe('$_repEvents.amount');
    const json = JSON.stringify(stages);
    expect(json).toContain('$_amt');
  });

  it('falls back to the original rep + amount when there is no split', () => {
    const stages = splitAttributionStages('revenueAmount');
    const addFields = stages
      .map((s) => s.$addFields)
      .find((a) => a && a._repEvents);
    const elseBranch = addFields._repEvents.$cond[2];
    expect(elseBranch).toEqual([
      { rep: '$createdBy', amount: '$revenueAmount' },
    ]);
  });
});

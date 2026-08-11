import { TeamSchema } from './team.schema';

/**
 * Verifies the team indexes are declared correctly. Inspects the schema
 * definition only (Schema.indexes()) — never connects to or writes to a DB.
 */
describe('TeamSchema indexes', () => {
  const declared = TeamSchema.indexes().map(([key]) => JSON.stringify(key));

  it('indexes membership/leadership lookups as single-field ($or targets)', () => {
    expect(declared).toContain(JSON.stringify({ users: 1 }));
    expect(declared).toContain(JSON.stringify({ assignTeamLead: 1 }));
  });
});

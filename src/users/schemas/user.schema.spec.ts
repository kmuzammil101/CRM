import { UserSchema } from './user.schema';

/**
 * Verifies the user index is declared correctly. Inspects the schema definition
 * only (Schema.indexes()) — never connects to or writes to a DB.
 */
describe('UserSchema indexes', () => {
  const declared = UserSchema.indexes().map(([key]) => JSON.stringify(key));

  it('indexes the user list hot path (isDeleted + role)', () => {
    expect(declared).toContain(JSON.stringify({ isDeleted: 1, role: 1 }));
  });
});

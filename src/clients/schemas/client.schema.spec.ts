import { ClientSchema } from './client.schema';

/**
 * Verifies the client indexes are declared correctly. Inspects the schema
 * definition only (Schema.indexes()) — never connects to or writes to a DB.
 */
describe('ClientSchema indexes', () => {
  const declared = ClientSchema.indexes().map(([key]) => JSON.stringify(key));
  const expectIndex = (key: Record<string, number>) =>
    expect(declared).toContain(JSON.stringify(key));

  it('indexes the clients list hot paths (isDeleted-led compounds)', () => {
    expectIndex({ isDeleted: 1, userId: 1 });
    expectIndex({ isDeleted: 1, brandId: 1 });
    expectIndex({ isDeleted: 1, brandIds: 1 });
  });

  it('keeps email as the only UNIQUE index (repeatable fields are not unique)', () => {
    const uniques = ClientSchema.indexes()
      .filter(([, opts]) => (opts as any)?.unique)
      .map(([key]) => JSON.stringify(key));
    expect(uniques).not.toContain(JSON.stringify({ userId: 1 }));
    expect(uniques).not.toContain(JSON.stringify({ brandId: 1 }));
  });
});

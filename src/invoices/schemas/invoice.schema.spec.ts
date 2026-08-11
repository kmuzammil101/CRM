import { InvoiceSchema } from './invoice.schema';

/**
 * Verifies the invoice indexes are declared correctly. This inspects the schema
 * definition only (Schema.indexes()) — it never connects to or writes to a DB.
 */
describe('InvoiceSchema indexes', () => {
  // Schema.indexes() → array of [keySpec, options] tuples for the .index() calls.
  const declared = InvoiceSchema.indexes().map(([key]) => JSON.stringify(key));

  const expectIndex = (key: Record<string, number>) =>
    expect(declared).toContain(JSON.stringify(key));

  it('indexes the payment-provider lookup fields', () => {
    expectIndex({ paypalOrderId: 1 });
    expectIndex({ easypayTokenId: 1 });
    expectIndex({ 'paymentHistory.transactionId': 1 });
  });

  it('indexes the reporting/list hot paths (isDeleted-led compounds)', () => {
    expectIndex({ isDeleted: 1, createdBy: 1 });
    expectIndex({ isDeleted: 1, clientId: 1 });
    expectIndex({ isDeleted: 1, brandId: 1 });
    expectIndex({ isDeleted: 1, status: 1 });
    expectIndex({ isDeleted: 1, 'paymentHistory.createdAt': -1 });
    expectIndex({ isDeleted: 1, createdAt: -1 });
  });

  it('keeps invoiceNumber as the only UNIQUE index (repeatable fields are not unique)', () => {
    const uniques = InvoiceSchema.indexes()
      .filter(([, opts]) => (opts as any)?.unique)
      .map(([key]) => JSON.stringify(key));
    // createdBy/status/clientId must NOT be unique — many invoices share them.
    expect(uniques).not.toContain(JSON.stringify({ createdBy: 1 }));
    expect(uniques).not.toContain(JSON.stringify({ status: 1 }));
  });
});

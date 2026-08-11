/**
 * Aggregation helper for converting *unpaid / invoice-level* amounts to USD at
 * the current live rate.
 *
 * Paid revenue is converted at payment time and stored as `paymentHistory.amountUsd`
 * (see revenue-attribution.ts). But outstanding balances have no payment yet and
 * therefore no locked rate, so they are converted on the fly using today's rate
 * table fetched from CurrencyService.getRates() (units-of-currency per 1 USD).
 *
 * USD = amount / rate[currency]. The document's `$currency` field (defaulting to
 * USD) selects the divisor; USD and any unknown currency use factor 1, which
 * leaves legacy/USD invoices untouched. When `rates` is null (API unavailable)
 * the amount is returned unconverted so dashboards never break.
 */
export function toUsdExpr(
  amountExpr: any,
  rates: Record<string, number> | null,
): any {
  if (!rates) return amountExpr;

  const branches = Object.entries(rates)
    .filter(([code, perUsd]) => code !== 'USD' && perUsd > 0)
    .map(([code, perUsd]) => ({
      case: { $eq: [{ $toUpper: { $ifNull: ['$currency', 'USD'] } }, code] },
      then: { $divide: [amountExpr, perUsd] },
    }));

  return { $switch: { branches, default: amountExpr } };
}

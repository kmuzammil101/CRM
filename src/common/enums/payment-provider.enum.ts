/**
 * Canonical payment provider / merchant codes. Single source of truth shared by
 * invoices (which provider settles an invoice) and brands (which providers a
 * brand may use). Add a value here only alongside a real payment adapter.
 */
export enum PaymentProvider {
  PAYPAL = 'paypal',
  EASYPAY = 'easypay',
  AUTHORIZE_NET = 'authorizenet',
}

/** Human labels for the merchant dropdown / config UI. */
export const PAYMENT_PROVIDER_LABELS: Record<PaymentProvider, string> = {
  [PaymentProvider.PAYPAL]: 'PayPal',
  [PaymentProvider.EASYPAY]: 'EasyPay',
  [PaymentProvider.AUTHORIZE_NET]: 'Authorize.Net',
};

/**
 * Normalizes a merchant name to a comparable code by lowercasing and stripping
 * non-letters. Reconciles the global `merchants` collection (which may store
 * "authorize.net") with the invoice/brand codes ("authorizenet"). PaymentProvider
 * values are already normalized, so `normalizeProviderName(p) === p` for them.
 */
export const normalizeProviderName = (name: string): string =>
  (name ?? '').toLowerCase().replace(/[^a-z]/g, '');

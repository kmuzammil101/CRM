import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';

/**
 * Result of converting a foreign-currency amount into USD.
 *
 * `fxRate` is expressed as **USD per 1 unit of `currency`** so the value reads
 * naturally (e.g. GBP → fxRate 1.3365 means "1 GBP = 1.3365 USD") and
 * `amountUsd === amount * fxRate`.
 *
 * On any failure (API down, unknown currency) the service degrades gracefully:
 * it returns `amountUsd = amount` with `fxRate = null` so a payment is never
 * blocked. A null `fxRate` flags the row as "unconverted" for later backfill.
 */
export interface UsdConversion {
  currency: string;
  amountUsd: number;
  fxRate: number | null;
}

/**
 * Wraps exchangerate-api.com (base = USD). The API returns `conversion_rates`
 * where each entry is "how many units of X equal 1 USD" — so converting a
 * foreign amount → USD means **dividing** by that rate.
 *
 * Rates are cached in-memory until the API's own `time_next_update_unix`
 * (it only refreshes ~once per day) to protect the request quota.
 */
@Injectable()
export class CurrencyService {
  private readonly logger = new Logger(CurrencyService.name);

  /** Cached rate table: units-of-X-per-USD, plus the epoch (ms) it expires. */
  private cache: { rates: Record<string, number>; expiresAt: number } | null =
    null;

  /** In-flight fetch, so concurrent payments don't trigger parallel API hits. */
  private inFlight: Promise<Record<string, number> | null> | null = null;

  constructor(private readonly configService: ConfigService) {}

  /**
   * Returns the raw `conversion_rates` table (units of each currency per 1 USD),
   * or null if it cannot be obtained. Cached until the API's next update time.
   */
  async getRates(): Promise<Record<string, number> | null> {
    if (this.cache && this.cache.expiresAt > Date.now()) {
      return this.cache.rates;
    }
    if (this.inFlight) return this.inFlight;

    this.inFlight = this.fetchRates();
    try {
      return await this.inFlight;
    } finally {
      this.inFlight = null;
    }
  }

  private async fetchRates(): Promise<Record<string, number> | null> {
    const apiKey = this.configService.get<string>('EXCHANGE_RATE_API_KEY');
    if (!apiKey) {
      this.logger.error(
        'EXCHANGE_RATE_API_KEY is not configured — cannot fetch exchange rates',
      );
      return null;
    }

    try {
      const url = `https://v6.exchangerate-api.com/v6/${apiKey}/latest/USD`;
      const { data } = await axios.get(url, { timeout: 10000 });

      if (data?.result !== 'success' || !data?.conversion_rates) {
        this.logger.error('Unexpected exchange-rate API response', data);
        // Keep serving the last good cache if we have one (even if expired).
        return this.cache?.rates ?? null;
      }

      const rates = data.conversion_rates as Record<string, number>;
      // The API tells us exactly when the next refresh is available. Cache until
      // then (fallback: 12h) so we never hammer the quota.
      const nextUpdateMs = data.time_next_update_unix
        ? data.time_next_update_unix * 1000
        : Date.now() + 12 * 60 * 60 * 1000;
      this.cache = { rates, expiresAt: nextUpdateMs };
      return rates;
    } catch (err: any) {
      this.logger.error(
        'Failed to fetch exchange rates',
        err?.response?.data || err?.message || err,
      );
      // Degrade to last good cache if available, otherwise null.
      return this.cache?.rates ?? null;
    }
  }

  /**
   * USD per 1 unit of `currency` (e.g. GBP → ~1.3365), or null if unavailable.
   * USD itself is always 1. Useful for query-time conversion of stored amounts.
   */
  async getUsdRate(currency: string): Promise<number | null> {
    const code = (currency || 'USD').toUpperCase();
    if (code === 'USD') return 1;

    const rates = await this.getRates();
    const perUsd = rates?.[code];
    if (!perUsd || perUsd <= 0) return null;
    return 1 / perUsd;
  }

  /**
   * Converts `amount` (in `currency`) to USD. Never throws — on failure it
   * returns the amount unchanged with `fxRate = null` so callers can still
   * record the payment and a backfill job can fix it later.
   */
  async toUsd(amount: number, currency: string): Promise<UsdConversion> {
    const code = (currency || 'USD').toUpperCase();

    if (code === 'USD') {
      return { currency: code, amountUsd: round2(amount), fxRate: 1 };
    }

    const fxRate = await this.getUsdRate(code);
    if (fxRate === null) {
      this.logger.warn(
        `No exchange rate for ${code} — storing amount unconverted (amountUsd=amount, fxRate=null)`,
      );
      return { currency: code, amountUsd: round2(amount), fxRate: null };
    }

    return { currency: code, amountUsd: round2(amount * fxRate), fxRate };
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

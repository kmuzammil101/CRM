import axios from 'axios';

/**
 * Default timeout (ms) for outbound calls to external services (PayPal,
 * EasyPay, etc.). Without a timeout, axios waits *forever* — a hung gateway
 * would then hold the request and its connection-pool socket indefinitely and
 * could cascade into a stall. 15s is generous for a payment gateway round-trip
 * while still failing fast enough to surface an error to the caller.
 */
export const EXTERNAL_HTTP_TIMEOUT_MS = 15_000;

/**
 * Shared axios instance for outbound third-party HTTP. It is a drop-in for the
 * default `axios` (same `.get`/`.post` API) but every request inherits a hard
 * timeout. Per-call config (headers, params) still works and is merged on top;
 * a call may override `timeout` explicitly if it needs a different bound.
 */
export const externalHttp = axios.create({
  timeout: EXTERNAL_HTTP_TIMEOUT_MS,
});

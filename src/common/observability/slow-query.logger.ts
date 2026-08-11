import { Logger } from '@nestjs/common';

/** DB commands slower than this (ms) are logged at WARN. */
export const SLOW_QUERY_MS = 300;

/**
 * Chatty/administrative driver commands we never want to log as "slow" — these
 * are connection handshakes, heartbeats and session bookkeeping, not app queries.
 */
const IGNORED_COMMANDS = new Set([
  'ismaster',
  'hello',
  'ping',
  'endSessions',
  'killCursors',
  'getnonce',
  'saslStart',
  'saslContinue',
  'authenticate',
  'buildInfo',
  'buildinfo',
  'logout',
  'getParameter',
  'listIndexes',
  'createIndexes',
  'connectionStatus',
  'topologyVersion',
]);

/** Minimal shape of a MongoDB driver command-monitoring event. */
export interface CommandEvent {
  commandName: string;
  durationMS?: number;
  duration?: number;
}

const durationOf = (e: CommandEvent): number =>
  typeof e.durationMS === 'number' ? e.durationMS : (e.duration ?? 0);

/**
 * Logs a slow-query WARN for a succeeded command event when it exceeds the
 * threshold and isn't an ignored administrative command. Pure and side-effect
 * free apart from the logger call, so it's unit-testable without a real DB.
 */
export function maybeLogSlowCommand(
  logger: Pick<Logger, 'warn'>,
  event: CommandEvent,
  thresholdMs: number = SLOW_QUERY_MS,
): boolean {
  if (!event?.commandName || IGNORED_COMMANDS.has(event.commandName)) {
    return false;
  }
  const ms = durationOf(event);
  if (ms < thresholdMs) return false;
  logger.warn(`Slow DB command: ${event.commandName} took ${ms}ms`);
  return true;
}

/**
 * Attaches command monitoring to a MongoDB client so slow/failed commands are
 * logged. Requires the client to have been created with `monitorCommands: true`.
 * Safe no-op if the client can't emit events (e.g. during tests).
 */
export function registerSlowQueryLogging(
  client: { on?: (event: string, cb: (e: any) => void) => void } | undefined,
  logger: Pick<Logger, 'warn'> = new Logger('DB'),
  thresholdMs: number = SLOW_QUERY_MS,
): void {
  if (!client?.on) return;
  client.on('commandSucceeded', (e: CommandEvent) =>
    maybeLogSlowCommand(logger, e, thresholdMs),
  );
  client.on('commandFailed', (e: CommandEvent) => {
    if (!e?.commandName || IGNORED_COMMANDS.has(e.commandName)) return;
    logger.warn(
      `DB command ${e.commandName} FAILED after ${durationOf(e)}ms`,
    );
  });
}

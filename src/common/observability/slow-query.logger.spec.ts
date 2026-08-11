import {
  maybeLogSlowCommand,
  registerSlowQueryLogging,
  SLOW_QUERY_MS,
} from './slow-query.logger';

describe('slow-query logging', () => {
  const makeLogger = () => ({ warn: jest.fn() });

  describe('maybeLogSlowCommand', () => {
    it('logs a slow app query over the threshold', () => {
      const logger = makeLogger();
      const logged = maybeLogSlowCommand(logger, {
        commandName: 'find',
        durationMS: SLOW_QUERY_MS + 50,
      });
      expect(logged).toBe(true);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Slow DB command: find'),
      );
    });

    it('ignores fast queries under the threshold', () => {
      const logger = makeLogger();
      const logged = maybeLogSlowCommand(logger, {
        commandName: 'find',
        durationMS: 5,
      });
      expect(logged).toBe(false);
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('ignores chatty administrative commands even if slow', () => {
      const logger = makeLogger();
      const logged = maybeLogSlowCommand(logger, {
        commandName: 'hello',
        durationMS: 5000,
      });
      expect(logged).toBe(false);
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('supports the legacy `duration` field name', () => {
      const logger = makeLogger();
      expect(
        maybeLogSlowCommand(logger, {
          commandName: 'aggregate',
          duration: SLOW_QUERY_MS + 1,
        }),
      ).toBe(true);
    });

    it('honours a custom threshold', () => {
      const logger = makeLogger();
      expect(
        maybeLogSlowCommand(logger, { commandName: 'find', durationMS: 100 }, 50),
      ).toBe(true);
    });
  });

  describe('registerSlowQueryLogging', () => {
    it('is a safe no-op when the client cannot emit events', () => {
      expect(() => registerSlowQueryLogging(undefined)).not.toThrow();
      expect(() => registerSlowQueryLogging({} as any)).not.toThrow();
    });

    it('wires commandSucceeded and commandFailed listeners', () => {
      const handlers: Record<string, (e: any) => void> = {};
      const client = {
        on: (event: string, cb: (e: any) => void) => {
          handlers[event] = cb;
        },
      };
      const logger = makeLogger();
      registerSlowQueryLogging(client, logger);

      expect(typeof handlers['commandSucceeded']).toBe('function');
      expect(typeof handlers['commandFailed']).toBe('function');

      // A slow succeeded command logs.
      handlers['commandSucceeded']({ commandName: 'find', durationMS: 999 });
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Slow DB command: find'),
      );

      // A failed command logs (regardless of duration).
      logger.warn.mockClear();
      handlers['commandFailed']({ commandName: 'update', durationMS: 3 });
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('update FAILED'),
      );
    });
  });
});

import { NotificationsGateway, userRoom } from './notifications.gateway';

/**
 * Unit tests for the notifications socket gateway: handshake auth (JWT →
 * per-user room + initial unread count) and the live push helpers.
 */
describe('NotificationsGateway', () => {
  const USER_ID = 'a'.repeat(24);

  let gateway: NotificationsGateway;
  let jwtService: { verify: jest.Mock };
  let repo: { countUnread: jest.Mock };
  let roomEmit: jest.Mock;
  let fetchSockets: jest.Mock;

  const makeClient = (auth: any = {}, headers: any = {}) =>
    ({
      handshake: { auth, headers },
      data: {},
      join: jest.fn(),
      emit: jest.fn(),
      disconnect: jest.fn(),
    }) as any;

  beforeEach(() => {
    jwtService = { verify: jest.fn().mockReturnValue({ sub: USER_ID }) };
    repo = { countUnread: jest.fn().mockResolvedValue(3) };
    gateway = new NotificationsGateway(jwtService as any, repo as any);

    roomEmit = jest.fn();
    fetchSockets = jest.fn().mockResolvedValue([{}]); // 1 connected socket
    gateway.server = {
      in: jest.fn(() => ({ fetchSockets })),
      to: jest.fn(() => ({ emit: roomEmit })),
    } as any;
  });

  describe('handleConnection', () => {
    it('joins the per-user room and emits the initial unread count', async () => {
      const client = makeClient({ token: 'valid-jwt' });
      await gateway.handleConnection(client);

      expect(jwtService.verify).toHaveBeenCalledWith('valid-jwt');
      expect(client.join).toHaveBeenCalledWith(userRoom(USER_ID));
      expect(client.data.userId).toBe(USER_ID);
      expect(client.emit).toHaveBeenCalledWith('notification:unread', {
        unreadCount: 3,
      });
      expect(client.disconnect).not.toHaveBeenCalled();
    });

    it('accepts the token from the Authorization header (Bearer prefix stripped)', async () => {
      const client = makeClient({}, { authorization: 'Bearer header-jwt' });
      await gateway.handleConnection(client);
      expect(jwtService.verify).toHaveBeenCalledWith('header-jwt');
      expect(client.join).toHaveBeenCalledWith(userRoom(USER_ID));
    });

    it('disconnects a socket with no token', async () => {
      const client = makeClient();
      await gateway.handleConnection(client);
      expect(client.disconnect).toHaveBeenCalledWith(true);
      expect(client.join).not.toHaveBeenCalled();
    });

    it('disconnects on an invalid/expired token', async () => {
      jwtService.verify.mockImplementation(() => {
        throw new Error('jwt expired');
      });
      const client = makeClient({ token: 'expired' });
      await gateway.handleConnection(client);
      expect(client.disconnect).toHaveBeenCalledWith(true);
      expect(client.join).not.toHaveBeenCalled();
    });

    it('disconnects when the payload has no sub', async () => {
      jwtService.verify.mockReturnValue({ email: 'x@y.com' });
      const client = makeClient({ token: 'no-sub' });
      await gateway.handleConnection(client);
      expect(client.disconnect).toHaveBeenCalledWith(true);
    });
  });

  describe('emitCreated', () => {
    const notification = {
      recipient: { toString: () => USER_ID },
      title: 'T',
      body: 'B',
    } as any;

    it('pushes the new notification and refreshed unread count to the room', async () => {
      await gateway.emitCreated([notification]);

      expect(gateway.server.to).toHaveBeenCalledWith(userRoom(USER_ID));
      expect(roomEmit).toHaveBeenCalledWith('notification:new', notification);
      expect(roomEmit).toHaveBeenCalledWith('notification:unread', {
        unreadCount: 3,
      });
    });

    it('skips recipients with no connected socket (no count query)', async () => {
      fetchSockets.mockResolvedValue([]);
      await gateway.emitCreated([notification]);
      expect(roomEmit).not.toHaveBeenCalled();
      expect(repo.countUnread).not.toHaveBeenCalled();
    });

    it('never throws into the caller', async () => {
      (gateway.server.to as jest.Mock).mockImplementation(() => {
        throw new Error('boom');
      });
      await expect(gateway.emitCreated([notification])).resolves.toBeUndefined();
    });
  });

  describe('emitUnreadCount', () => {
    it('emits the fresh count when the user is connected', async () => {
      await gateway.emitUnreadCount(USER_ID);
      expect(roomEmit).toHaveBeenCalledWith('notification:unread', {
        unreadCount: 3,
      });
    });

    it('does nothing when the user is offline', async () => {
      fetchSockets.mockResolvedValue([]);
      await gateway.emitUnreadCount(USER_ID);
      expect(roomEmit).not.toHaveBeenCalled();
    });
  });
});

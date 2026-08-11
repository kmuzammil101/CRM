import { NotificationsService } from './notifications.service';
import { NotificationType } from './schemas/notification.schema';

/**
 * Verifies the service → gateway wiring: every persisted notification is
 * pushed over the socket, mark-read paths re-emit the unread badge, and a
 * gateway failure never breaks the calling workflow.
 */
describe('NotificationsService socket wiring', () => {
  const USER_A = 'a'.repeat(24);
  const USER_B = 'b'.repeat(24);

  let service: NotificationsService;
  let repo: any;
  let gateway: any;
  let firebase: any;
  let usersRepo: any;

  beforeEach(() => {
    repo = {
      createForRecipients: jest.fn(async (ids: string[]) =>
        ids.map((id) => ({ recipient: id })),
      ),
      markRead: jest.fn().mockResolvedValue({ _id: 'n1', read: true }),
      markAllRead: jest.fn().mockResolvedValue(2),
      countUnread: jest.fn().mockResolvedValue(0),
    };
    gateway = {
      emitCreated: jest.fn().mockResolvedValue(undefined),
      emitUnreadCount: jest.fn().mockResolvedValue(undefined),
    };
    firebase = { sendToTokens: jest.fn().mockResolvedValue([]), sendToTopic: jest.fn() };
    usersRepo = {
      findFcmTokensByIds: jest.fn().mockResolvedValue([]),
      removeStaleTokens: jest.fn(),
    };

    service = new NotificationsService(
      firebase,
      usersRepo,
      {} as any, // teamsRepository — not used in these paths
      repo,
      gateway,
    );
  });

  it('notifyUsers persists then pushes the created docs over the socket', async () => {
    await service.notifyUsers([USER_A, USER_B], 'T', 'B', NotificationType.REFUND);

    expect(repo.createForRecipients).toHaveBeenCalledWith(
      [USER_A, USER_B],
      expect.objectContaining({ title: 'T', body: 'B' }),
    );
    expect(gateway.emitCreated).toHaveBeenCalledWith([
      { recipient: USER_A },
      { recipient: USER_B },
    ]);
  });

  it('does not emit when nothing was persisted', async () => {
    repo.createForRecipients.mockResolvedValue([]);
    await service.notifyUsers([USER_A], 'T', 'B', NotificationType.REFUND);
    expect(gateway.emitCreated).not.toHaveBeenCalled();
  });

  it('a gateway failure never breaks the workflow', async () => {
    gateway.emitCreated.mockRejectedValue(new Error('socket down'));
    await expect(
      service.notifyUsers([USER_A], 'T', 'B', NotificationType.REFUND),
    ).resolves.toBeUndefined();
  });

  it('markRead re-emits the unread badge for the user', async () => {
    await service.markRead('n1', USER_A);
    expect(gateway.emitUnreadCount).toHaveBeenCalledWith(USER_A);
  });

  it('markAllRead re-emits the unread badge for the user', async () => {
    await service.markAllRead(USER_A);
    expect(gateway.emitUnreadCount).toHaveBeenCalledWith(USER_A);
  });
});

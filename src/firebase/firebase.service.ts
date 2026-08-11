import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as admin from 'firebase-admin';
import * as path from 'path';

@Injectable()
export class FirebaseService implements OnModuleInit {
  private readonly logger = new Logger(FirebaseService.name);
  private app: admin.app.App;

  onModuleInit() {
    if (admin.apps.length === 0) {
      const serviceAccountPath = path.join(
        process.cwd(),
        'projectlink-d60bc-firebase-adminsdk-fbsvc-e278ec75e0.json',
      );
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const serviceAccount = require(serviceAccountPath);
      this.app = admin.initializeApp({
        credential: admin.credential.cert(serviceAccount),
      });
    } else {
      this.app = admin.app();
    }
  }

  /**
   * Sends a notification to multiple FCM tokens (web push).
   * Returns the list of stale/invalid tokens that should be removed from the DB.
   */
  async sendToTokens(
    tokens: string[],
    title: string,
    body: string,
    data?: Record<string, string>,
  ): Promise<string[]> {
    if (!tokens.length) return [];

    const staleTokens: string[] = [];

    try {
      const message: admin.messaging.MulticastMessage = {
        tokens,
        notification: { title, body },
        webpush: {
          notification: { title, body, icon: '/favicon.ico' },
        },
        ...(data && { data }),
      };

      const response = await admin.messaging().sendEachForMulticast(message);

      response.responses.forEach((res, idx) => {
        if (!res.success) {
          const errCode = res.error?.code ?? '';
          if (
            errCode === 'messaging/registration-token-not-registered' ||
            errCode === 'messaging/invalid-registration-token'
          ) {
            staleTokens.push(tokens[idx]);
          } else {
            this.logger.warn(`FCM send failed for token[${idx}]: ${errCode}`);
          }
        }
      });

      this.logger.log(
        `FCM sent: ${response.successCount} success, ${response.failureCount} failed`,
      );
    } catch (err: any) {
      this.logger.error('FCM multicast error', err?.message);
    }

    return staleTokens;
  }

  /** Subscribes FCM tokens to a topic (e.g. the global 'all' broadcast topic). */
  async subscribeToTopic(tokens: string[], topic: string): Promise<void> {
    if (!tokens.length) return;
    try {
      await admin.messaging().subscribeToTopic(tokens, topic);
    } catch (err: any) {
      this.logger.warn(`FCM subscribeToTopic(${topic}) failed: ${err?.message}`);
    }
  }

  /** Unsubscribes FCM tokens from a topic. */
  async unsubscribeFromTopic(tokens: string[], topic: string): Promise<void> {
    if (!tokens.length) return;
    try {
      await admin.messaging().unsubscribeFromTopic(tokens, topic);
    } catch (err: any) {
      this.logger.warn(`FCM unsubscribeFromTopic(${topic}) failed: ${err?.message}`);
    }
  }

  /** Sends a notification to everyone subscribed to a topic. */
  async sendToTopic(
    topic: string,
    title: string,
    body: string,
    data?: Record<string, string>,
  ): Promise<void> {
    try {
      await admin.messaging().send({
        topic,
        notification: { title, body },
        webpush: { notification: { title, body, icon: '/favicon.ico' } },
        ...(data && { data }),
      });
      this.logger.log(`FCM sent to topic '${topic}'`);
    } catch (err: any) {
      this.logger.error(`FCM send to topic '${topic}' failed`, err?.message);
    }
  }
}

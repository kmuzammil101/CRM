import { NestFactory } from '@nestjs/core';
import { ValidationPipe, Logger } from '@nestjs/common';
import { AppModule } from './app.module';
import { TransformInterceptor } from './common/interceptors/transform.interceptor';
import { AllExceptionsFilter } from './common/filters/http-exception.filter';
import helmet from 'helmet';

import { NestExpressApplication } from '@nestjs/platform-express';
import { join } from 'path';
import { IoAdapter } from '@nestjs/platform-socket.io';

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  // rawBody:true keeps the unparsed request body on req.rawBody (alongside the
  // normal JSON parse) so the Authorize.Net webhook can verify its HMAC-SHA512
  // signature over the exact bytes. Harmless to every other route.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
  });
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.useWebSocketAdapter(new IoAdapter(app));
  app.setGlobalPrefix('crm-backend');

  const frontendUrl = process.env.FRONTEND_URL;
  app.enableCors({
    origin: [
      `https://${frontendUrl}`,
      `http://${frontendUrl}`,
      `https://www.${frontendUrl}`,
      `http://www.${frontendUrl}`,
      'http://localhost:5173',
      'https://project-link-7leicnesl-saifullah-razzaqs-projects.vercel.app',
      'https://project-link-crm-git-staging-saifullah-razzaqs-projects.vercel.app',
    ].filter(Boolean),
    credentials: true,
    // Browser JS can't read Content-Disposition on a CORS response unless it's
    // explicitly exposed — without this the frontend can't pick up the
    // server-sent .xlsx filename and falls back to a hardcoded one.
    exposedHeaders: ['Content-Disposition'],
  });

  app.useStaticAssets(join(process.cwd(), 'uploads'), {
    prefix: '/crm-backend/uploads/',
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
    }),
  );

  app.useGlobalInterceptors(new TransformInterceptor());
  app.useGlobalFilters(new AllExceptionsFilter());

  // Graceful shutdown: on SIGTERM/SIGINT (e.g. `pm2 restart`/deploy), Nest stops
  // accepting new connections and runs shutdown hooks so in-flight requests and
  // the Mongoose connection close cleanly instead of being killed mid-flight.
  app.enableShutdownHooks();

  const port = process.env.PORT ?? 8080;

  await app.listen(port, '0.0.0.0');

  logger.log(`Server is running on: http://localhost:${port}`);
  logger.log('Database connected successfully');
}
bootstrap();

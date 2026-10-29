// HTTP app setup shared by main.ts and the e2e tests (architecture §5): helmet, cookies, 100 kb JSON body,
// CORS with exact origins, global prefix, validation, BigInt-safe JSON.
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { APP_ENV } from './config/config.module';
import type { AppEnv } from './config/env';
import { setupApiDocs } from './docs/openapi';

export function configureApp(app: NestExpressApplication): INestApplication {
  const env = app.get<AppEnv>(APP_ENV);
  // Swagger UI needs inline scripts; relax the CSP only on the docs pages (development only).
  const strict = helmet();
  const docs = helmet({ contentSecurityPolicy: false });
  app.use((req: { path: string }, res: unknown, next: () => void) =>
    (req.path.startsWith('/api-docs') ? docs : strict)(req as never, res as never, next));
  app.use(cookieParser());
  app.useBodyParser('json', { limit: '100kb' });
  app.enableCors({ origin: env.corsOrigins, credentials: true });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  setupApiDocs(app, env);
  app.set('json replacer', (_key: string, value: unknown) => (typeof value === 'bigint' ? value.toString() : value));
  app.set('trust proxy', false);
  app.enableShutdownHooks();
  return app;
}

// Boots the real app for e2e suites, with supertest agents that keep cookies and send the allowed Origin.
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/bootstrap';
import { MailService } from '../../src/common/mail/mail.service';
import { AuthService } from '../../src/modules/auth/auth.service';
import { ADMIN_PASSWORD, NEW_ADMIN_PASSWORD, TEST_ORIGIN } from './e2e-env';

export type Agent = ReturnType<typeof request.agent>;

export async function createApp(): Promise<NestExpressApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false, logger: ['error', 'warn'] });
  configureApp(app);
  await app.init();
  return app;
}

export function agent(app: NestExpressApplication): Agent {
  return request.agent(app.getHttpServer()).set('Origin', TEST_ORIGIN);
}

export async function login(app: NestExpressApplication, username: string, password: string): Promise<Agent> {
  const a = agent(app);
  const res = await a.post('/api/v1/auth/login').send({ username, password });
  if (res.status !== 200 || res.body.mfaRequired) throw new Error(`login ${username} failed: ${res.status} ${JSON.stringify(res.body)}`);
  return a;
}

/** The seeded admins must change their initial password once; the first suite to log in does it. */
export async function adminAgent(app: NestExpressApplication, n: 1 | 2): Promise<Agent> {
  const a = agent(app);
  let res = await a.post('/api/v1/auth/login').send({ username: `admin${n}`, password: NEW_ADMIN_PASSWORD });
  if (res.status === 401) {
    res = await a.post('/api/v1/auth/login').send({ username: `admin${n}`, password: ADMIN_PASSWORD });
    if (res.status !== 200) throw new Error(`admin${n} login failed: ${JSON.stringify(res.body)}`);
    const ch = await a.post('/api/v1/auth/change-password').send({ currentPassword: ADMIN_PASSWORD, newPassword: NEW_ADMIN_PASSWORD });
    if (ch.status !== 200) throw new Error(`admin${n} password change failed: ${JSON.stringify(ch.body)}`);
  }
  return a;
}

/** Reads the newest reset/welcome link sent to an address and returns its token. */
export function lastResetToken(app: NestExpressApplication, to: string): string {
  const mail = app.get(MailService).sent.filter((m) => m.to === to).at(-1);
  const m = mail ? /token=([^\s]+)/.exec(mail.text) : null;
  if (!m?.[1]) throw new Error(`No reset link sent to ${to}`);
  return decodeURIComponent(m[1]);
}

/**
 * Sets a new account's password with the emailed link. Calls the service directly: the HTTP route is
 * rate-limited to 5 per hour per IP, and its own behaviour is tested in auth.e2e-spec.ts.
 */
export async function activateAccount(app: NestExpressApplication, email: string, password: string): Promise<void> {
  await app.get(AuthService).resetPassword(lastResetToken(app, email), password);
}

export function uid(): string {
  return Math.random().toString(36).slice(2, 8);
}

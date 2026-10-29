import type { NestExpressApplication } from '@nestjs/platform-express';
import { adminAgent, agent, createApp } from '../support/app';

describe('smoke', () => {
  let app: NestExpressApplication;
  beforeAll(async () => {
    app = await createApp();
  });
  afterAll(async () => app.close());

  it('serves /health without a tenant', async () => {
    const res = await agent(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', db: 'up', tenantsUnavailable: 0 });
  });

  it('logs the seeded admin in and returns /auth/me with permissions', async () => {
    const a = await adminAgent(app, 1);
    const me = await a.get('/api/v1/auth/me');
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ kind: 'tenant', username: 'admin1', role: 'admin', tenant: { id: 1 } });
    expect(me.body.permissions.users).toBe('manage');
  });
});

// API docs (/api-docs, /api-docs-json): development only; never in test or production builds.
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createApp } from '../support/app';

describe('API docs', () => {
  it('are not served outside development', async () => {
    const app = await createApp(); // NODE_ENV=test
    try {
      expect((await request(app.getHttpServer()).get('/api-docs-json')).status).toBe(404);
      expect((await request(app.getHttpServer()).get('/api-docs')).status).toBe(404);
    } finally {
      await app.close();
    }
  });

  describe('in development', () => {
    let app: NestExpressApplication;
    beforeAll(async () => {
      process.env.NODE_ENV = 'development';
      app = await createApp();
      process.env.NODE_ENV = 'test';
    });
    afterAll(async () => app.close());

    it('serve the OpenAPI JSON with every route documented', async () => {
      const res = await request(app.getHttpServer()).get('/api-docs-json');
      expect(res.status).toBe(200);
      expect(res.body.openapi).toMatch(/^3\./);
      const users = res.body.paths['/api/v1/users'].post;
      expect(users.description).toContain('`users:manage`');
      expect(users.parameters).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Origin', in: 'header', required: true })]));
      expect(res.body.paths['/health'].get.security).toEqual([]);
      expect(res.body.paths['/api/v1/platform/tenants'].get.description).toContain('platform owner session');
    });

    it('serve the UI, and accept "Try it out" requests from the API\'s own origin', async () => {
      const ui = await request(app.getHttpServer()).get('/api-docs/');
      expect(ui.status).toBe(200);
      expect(ui.text).toContain('swagger-ui');
      const login = await request(app.getHttpServer()).post('/api/v1/auth/login').set('Origin', 'http://localhost:4000').send({ username: 'nobody', password: 'nothing-here' });
      expect(login.status).toBe(401); // passed the Origin check
    });
  });
});

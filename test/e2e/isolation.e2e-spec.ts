// Tenant A/B and reseller A1/A2 isolation (architecture §10, §11): list, get, update and delete across the
// boundary, for reads and writes, on every Phase 1 resource.
import type { NestExpressApplication } from '@nestjs/platform-express';
import jwt from 'jsonwebtoken';
import { TenantConnectionManager } from '../../src/prisma/tenant-connection-manager';
import { activateAccount, adminAgent, agent, createApp, login, uid, type Agent } from '../support/app';
import { E2E_ENV } from '../support/e2e-env';

const API = '/api/v1';
const PASSWORD = 'Team-pass-000001';

interface Team {
  resellerId: number;
  owner: Agent;
  assistantId: number;
  assistant: Agent;
  companyName: string;
}

describe('isolation', () => {
  let app: NestExpressApplication;
  let admin1: Agent;
  let admin2: Agent;
  let a1: Team;
  let a2: Team;
  let b1: Team;

  async function team(admin: Agent, tenant: 1 | 2): Promise<Team> {
    const tag = uid();
    const companyName = `Reseller ${tag}`;
    const owner = { username: `res.${tag}`, email: `res.${tag}@t${tenant}.test` };
    const r = await admin.post(`${API}/resellers`).send({ companyName, ...owner });
    expect(r.status).toBe(201);
    await activateAccount(app, owner.email, PASSWORD);
    const ownerAgent = await login(app, owner.username, PASSWORD);
    const asst = { username: `asst.${tag}`, email: `asst.${tag}@t${tenant}.test` };
    const created = await ownerAgent.post(`${API}/assistants`).send({ ...asst, permissions: [{ module: 'customers', canView: true, canManage: false }] });
    expect(created.status).toBe(201);
    await activateAccount(app, asst.email, PASSWORD);
    return { resellerId: r.body.id, owner: ownerAgent, assistantId: created.body.id, assistant: await login(app, asst.username, PASSWORD), companyName };
  }

  beforeAll(async () => {
    app = await createApp();
    admin1 = await adminAgent(app, 1);
    admin2 = await adminAgent(app, 2);
    a1 = await team(admin1, 1);
    a2 = await team(admin1, 1);
    b1 = await team(admin2, 2);
  });
  afterAll(async () => app.close());

  describe('between tenants (separate databases)', () => {
    it('IDs are per database: the same user ID means a different user in each tenant', async () => {
      const one = await admin1.get(`${API}/users/1`);
      const two = await admin2.get(`${API}/users/1`);
      expect(one.body.username).toBe('admin1');
      expect(two.body.username).toBe('admin2');
    });

    it("a tenant's lists never contain the other tenant's rows", async () => {
      const r1 = await admin1.get(`${API}/resellers`).query({ pageSize: 100 });
      const r2 = await admin2.get(`${API}/resellers`).query({ pageSize: 100 });
      const names1 = r1.body.data.map((r: { companyName: string }) => r.companyName);
      const names2 = r2.body.data.map((r: { companyName: string }) => r.companyName);
      expect(names1).toEqual(expect.arrayContaining([a1.companyName, a2.companyName]));
      expect(names1).not.toContain(b1.companyName);
      expect(names2).toEqual([b1.companyName]);
      const audit2 = await admin2.get(`${API}/audit-logs`).query({ entityType: 'reseller', pageSize: 100 });
      expect(audit2.body.data.every((e: { entityId: string }) => e.entityId === String(b1.resellerId))).toBe(true);
    });

    it('requests with a tenant-1 token only ever lease tenant 1', async () => {
      const manager = app.get(TenantConnectionManager);
      const spy = jest.spyOn(manager, 'acquire');
      try {
        await admin1.get(`${API}/users`);
        await admin1.get(`${API}/resellers`);
        await a1.owner.get(`${API}/assistants`);
        await admin1.patch(`${API}/settings`).send({ low_stock_threshold: 51 });
        expect(spy.mock.calls.length).toBeGreaterThan(0);
        expect(new Set(spy.mock.calls.map((c) => c[0]))).toEqual(new Set([1]));
      } finally {
        spy.mockRestore();
      }
    });

    it('a token whose tenant was changed is rejected (wrong signature)', async () => {
      const forged = jwt.sign({ sub: 1, kind: 'tenant', tid: 2, role: 'admin', tv: 0 }, 'not-the-real-secret', { expiresIn: 600 });
      const res = await agent(app).get(`${API}/users`).set('Cookie', `esim_session=${forged}`);
      expect(res.status).toBe(401);
      const unsigned = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from('{"sub":1,"kind":"tenant","tid":2,"tv":0}').toString('base64url')}.`;
      expect((await agent(app).get(`${API}/users`).set('Cookie', `esim_session=${unsigned}`)).status).toBe(401);
      expect(E2E_ENV.JWT_SECRET).not.toBe('not-the-real-secret');
    });

    it('usernames and emails are unique across tenants; nothing is written on a conflict', async () => {
      const taken = await admin1.post(`${API}/users`).send({ role: 'admin', username: 'admin2', email: `x.${uid()}@t1.test` });
      expect(taken.status).toBe(409);
      expect(taken.body.error.code).toBe('USERNAME_TAKEN');
      const email = await admin1.post(`${API}/users`).send({ role: 'admin', username: `x.${uid()}`, email: 'admin2@t2.test' });
      expect(email.status).toBe(409);
      expect(email.body.error.code).toBe('EMAIL_TAKEN');
      const list = await admin1.get(`${API}/users`).query({ q: 'admin2' });
      expect(list.body.total).toBe(0);
    });
  });

  describe('between resellers of one tenant', () => {
    it('a reseller sees only its own assistants; others are 404 for read and write', async () => {
      const list = await a1.owner.get(`${API}/assistants`);
      expect(list.body.data.map((x: { id: number }) => x.id)).toEqual([a1.assistantId]);
      const other = a2.assistantId;
      expect((await a1.owner.get(`${API}/assistants/${other}`)).status).toBe(404);
      expect((await a1.owner.patch(`${API}/assistants/${other}`).send({ fullName: 'x' })).status).toBe(404);
      expect((await a1.owner.put(`${API}/assistants/${other}/permissions`).send({ permissions: [] })).status).toBe(404);
      expect((await a1.owner.patch(`${API}/assistants/${other}/status`).send({ status: 'disabled' })).status).toBe(404);
    });

    it('a reseller sees only its own profile and none of the tenant-level resources', async () => {
      const own = await a1.owner.get(`${API}/reseller/profile`);
      expect(own.body.id).toBe(a1.resellerId);
      expect(own.body.markupPercent).toBeUndefined(); // A-MKUP (D81)
      for (const path of ['/resellers', `/resellers/${a2.resellerId}`, '/users', '/staff-roles', '/settings', '/audit-logs']) {
        expect([path, (await a1.owner.get(`${API}${path}`)).status]).toEqual([path, 403]);
      }
      expect((await a1.owner.patch(`${API}/resellers/${a2.resellerId}`).send({ companyName: 'Hijack' })).status).toBe(403);
    });

    it('an assistant has no team rights and can only read its reseller profile', async () => {
      expect((await a1.assistant.get(`${API}/assistants`)).status).toBe(403);
      expect((await a1.assistant.post(`${API}/assistants`).send({ username: `z.${uid()}`, email: `z.${uid()}@t1.test`, permissions: [] })).status).toBe(403);
      expect((await a1.assistant.get(`${API}/reseller/profile`)).body.id).toBe(a1.resellerId);
      expect((await a1.assistant.patch(`${API}/reseller/profile`).send({ contactName: 'x' })).status).toBe(403);
    });

    it('admins see all assistants and can only disable/enable them (D65, D94)', async () => {
      const all = await admin1.get(`${API}/assistants`).query({ pageSize: 100 });
      const ids = all.body.data.map((x: { id: number }) => x.id);
      expect(ids).toEqual(expect.arrayContaining([a1.assistantId, a2.assistantId]));
      expect((await admin1.patch(`${API}/assistants/${a2.assistantId}/status`).send({ status: 'disabled' })).status).toBe(200);
      expect((await a2.assistant.get(`${API}/reseller/profile`)).status).toBe(401); // sessions end at once
      const audit = await admin1.get(`${API}/audit-logs`).query({ action: 'assistant.status_changed', entityId: String(a2.assistantId) });
      expect(audit.body.total).toBe(1);
      expect((await admin1.patch(`${API}/assistants/${a2.assistantId}/status`).send({ status: 'active' })).status).toBe(200);
      expect((await admin1.patch(`${API}/assistants/${a1.assistantId}`).send({ fullName: 'x' })).status).toBe(403);
      expect((await admin1.put(`${API}/assistants/${a1.assistantId}/permissions`).send({ permissions: [] })).status).toBe(403);
      expect((await admin1.post(`${API}/assistants`).send({ username: `z.${uid()}`, email: `z.${uid()}@t1.test`, permissions: [] })).status).toBe(403);
    });

    it("suspending a reseller ends the whole team's sessions", async () => {
      const t = await team(admin1, 1);
      expect((await admin1.patch(`${API}/resellers/${t.resellerId}/status`).send({ status: 'suspended' })).status).toBe(200);
      expect((await t.owner.get(`${API}/reseller/profile`)).status).toBe(401);
      expect((await t.assistant.get(`${API}/reseller/profile`)).status).toBe(401);
      expect((await agent(app).post(`${API}/auth/login`).send({ username: `asst.${t.companyName.split(' ')[1]}`, password: PASSWORD })).status).toBe(401);
      expect((await admin1.patch(`${API}/resellers/${t.resellerId}/status`).send({ status: 'active' })).status).toBe(200);
      await login(app, `res.${t.companyName.split(' ')[1]}`, PASSWORD);
    });
  });
});

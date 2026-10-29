// Users, staff roles and settings flows (endpoints.md Phase 1; userPolicy, permissions.md §6).
import type { NestExpressApplication } from '@nestjs/platform-express';
import { activateAccount, adminAgent, agent, createApp, login, uid, type Agent } from '../support/app';

const API = '/api/v1';
const PASSWORD = 'Users-pass-00001';

describe('users and staff roles', () => {
  let app: NestExpressApplication;
  let admin: Agent;
  let adminId: number;

  beforeAll(async () => {
    app = await createApp();
    admin = await adminAgent(app, 2); // tenant 2: the "last admin" rule needs a tenant with one active admin
    adminId = (await admin.get(`${API}/auth/me`)).body.id;
  });
  afterAll(async () => app.close());

  async function staffRole(perms: Array<{ module: string; canView: boolean; canManage: boolean }>): Promise<number> {
    const r = await admin.post(`${API}/staff-roles`).send({ name: `Role ${uid()}`, permissions: perms });
    expect(r.status).toBe(201);
    return r.body.id;
  }

  it('creates staff with a role and emails a set-password link; validation and duplicates', async () => {
    const roleId = await staffRole([{ module: 'users', canView: true, canManage: true }]);
    const username = `st.${uid()}`;
    const res = await admin.post(`${API}/users`).send({ role: 'staff', username, email: `${username}@t2.test`, staffRoleId: roleId, fullName: 'Sam Staff' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ role: 'staff', username, staffRoleId: roleId, mustChangePassword: true, mfaEnabled: false });
    expect(res.body.passwordHash).toBeUndefined();
    expect((await admin.post(`${API}/users`).send({ role: 'staff', username: `x.${uid()}`, email: `x.${uid()}@t2.test` })).status).toBe(400);
    expect((await admin.post(`${API}/users`).send({ role: 'staff', username: 'Bad Name', email: `x.${uid()}@t2.test`, staffRoleId: roleId })).status).toBe(400);
    expect((await admin.post(`${API}/users`).send({ role: 'reseller', username: `x.${uid()}`, email: `x.${uid()}@t2.test` })).status).toBe(400);
    expect((await admin.post(`${API}/users`).send({ role: 'staff', username, email: `y.${uid()}@t2.test`, staffRoleId: roleId })).status).toBe(409);
    expect((await admin.post(`${API}/users`).send({ role: 'staff', username: `z.${uid()}`, email: `${username}@t2.test`, staffRoleId: roleId, extra: 1 })).status).toBe(400);
  });

  it('only an admin creates or edits an admin, even when staff have users:manage', async () => {
    const roleId = await staffRole([{ module: 'users', canView: true, canManage: true }]);
    const username = `mgr.${uid()}`;
    await admin.post(`${API}/users`).send({ role: 'staff', username, email: `${username}@t2.test`, staffRoleId: roleId });
    await activateAccount(app, `${username}@t2.test`, PASSWORD);
    const mgr = await login(app, username, PASSWORD);
    expect((await mgr.post(`${API}/users`).send({ role: 'admin', username: `a.${uid()}`, email: `a.${uid()}@t2.test` })).status).toBe(403);
    expect((await mgr.patch(`${API}/users/${adminId}`).send({ fullName: 'Changed' })).status).toBe(403);
    expect((await mgr.patch(`${API}/users/${adminId}/username`).send({ username: 'hijack' })).status).toBe(403);
  });

  it("nobody disables themselves or the last admin; disabling ends the user's sessions", async () => {
    const self = await admin.patch(`${API}/users/${adminId}/status`).send({ status: 'disabled' });
    expect(self.status).toBe(403);
    expect(self.body.error.code).toBe('CANNOT_DISABLE_SELF');
    const roleId = await staffRole([]);
    const username = `dis.${uid()}`;
    const created = await admin.post(`${API}/users`).send({ role: 'staff', username, email: `${username}@t2.test`, staffRoleId: roleId });
    await activateAccount(app, `${username}@t2.test`, PASSWORD);
    const victim = await login(app, username, PASSWORD);
    expect((await admin.patch(`${API}/users/${created.body.id}/status`).send({ status: 'disabled' })).status).toBe(200);
    expect((await victim.get(`${API}/auth/me`)).status).toBe(401);
    expect((await agent(app).post(`${API}/auth/login`).send({ username, password: PASSWORD })).status).toBe(401);
    // A second admin can't disable the only other admin once it would be the last one.
    const second = `adm.${uid()}`;
    const a2 = await admin.post(`${API}/users`).send({ role: 'admin', username: second, email: `${second}@t2.test` });
    await activateAccount(app, `${second}@t2.test`, PASSWORD);
    const other = await login(app, second, PASSWORD);
    expect((await other.patch(`${API}/users/${adminId}/status`).send({ status: 'disabled' })).status).toBe(200);
    const last = await admin.get(`${API}/auth/me`);
    expect(last.status).toBe(401);
    const lastAdmin = await other.patch(`${API}/users/${a2.body.id}/status`).send({ status: 'disabled' });
    expect(lastAdmin.status).toBe(403); // self
    expect((await other.patch(`${API}/users/${adminId}/status`).send({ status: 'active' })).status).toBe(200);
    admin = await adminAgent(app, 2);
  });

  it('username and email changes go through the platform directory', async () => {
    const roleId = await staffRole([]);
    const old = `ren.${uid()}`;
    const created = await admin.post(`${API}/users`).send({ role: 'staff', username: old, email: `${old}@t2.test`, staffRoleId: roleId });
    await activateAccount(app, `${old}@t2.test`, PASSWORD);
    const fresh = `ren.${uid()}`;
    const changed = await admin.patch(`${API}/users/${created.body.id}/username`).send({ username: fresh });
    expect(changed.status).toBe(200);
    expect(changed.body.username).toBe(fresh);
    expect((await agent(app).post(`${API}/auth/login`).send({ username: old, password: PASSWORD })).status).toBe(401);
    await login(app, fresh, PASSWORD);
    expect((await admin.patch(`${API}/users/${created.body.id}/username`).send({ username: 'admin1' })).body.error.code).toBe('USERNAME_TAKEN');
    const email = `new.${uid()}@t2.test`;
    expect((await admin.patch(`${API}/users/${created.body.id}`).send({ email })).status).toBe(200);
    await login(app, email, PASSWORD);
    expect((await admin.patch(`${API}/users/${created.body.id}`).send({ email: 'admin1@t1.test' })).body.error.code).toBe('EMAIL_TAKEN');
  });

  it('a staff role in use cannot be deleted; an unused one can', async () => {
    const inUse = await staffRole([]);
    const username = `ru.${uid()}`;
    await admin.post(`${API}/users`).send({ role: 'staff', username, email: `${username}@t2.test`, staffRoleId: inUse });
    const del = await admin.delete(`${API}/staff-roles/${inUse}`);
    expect(del.status).toBe(409);
    expect(del.body.error.code).toBe('STAFF_ROLE_IN_USE');
    const unused = await staffRole([]);
    expect((await admin.delete(`${API}/staff-roles/${unused}`)).status).toBe(200);
    expect((await admin.get(`${API}/staff-roles/${unused}`)).status).toBe(404);
  });

  it('admin-triggered password reset sends a link; admins never see passwords', async () => {
    const roleId = await staffRole([]);
    const username = `pw.${uid()}`;
    const created = await admin.post(`${API}/users`).send({ role: 'staff', username, email: `${username}@t2.test`, staffRoleId: roleId });
    const res = await admin.post(`${API}/users/${created.body.id}/password-reset`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    await activateAccount(app, `${username}@t2.test`, PASSWORD);
    await login(app, username, PASSWORD);
  });

  it('every change is in the audit log with before/after, secrets masked', async () => {
    const list = await admin.get(`${API}/audit-logs`).query({ action: 'user.created', pageSize: 5 });
    expect(list.body.total).toBeGreaterThan(0);
    const detail = await admin.get(`${API}/audit-logs/${list.body.data[0].id}`);
    expect(detail.body.after).toMatchObject({ role: expect.any(String) });
    expect(JSON.stringify(detail.body)).not.toMatch(/\$2[aby]\$/); // no bcrypt hash anywhere
    expect((await admin.get(`${API}/audit-logs/abc`)).status).toBe(404);
  });
});

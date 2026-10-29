// Permissions (D23, D55, D65; permissions.md): tenant envelope ∩ role envelope ∩ grants, computed per request;
// changes take effect on the next request; grants above an envelope are rejected.
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PERMISSION_CATALOGUE } from '../../src/config/permission-catalogue';
import { activateAccount, adminAgent, createApp, login, uid, type Agent } from '../support/app';
import { PLATFORM_OWNER } from '../support/e2e-env';

const API = '/api/v1';
const PASSWORD = 'Perm-pass-000001';

describe('permissions', () => {
  let app: NestExpressApplication;
  let admin: Agent;
  let owner: Agent;
  let staff: Agent;
  let roleId: number;

  beforeAll(async () => {
    app = await createApp();
    admin = await adminAgent(app, 1);
    owner = await login(app, PLATFORM_OWNER.username, PLATFORM_OWNER.password);
    const role = await admin.post(`${API}/staff-roles`).send({
      name: `Viewer ${uid()}`, permissions: [{ module: 'users', canView: true, canManage: false }, { module: 'audit_log', canView: true, canManage: false }],
    });
    expect(role.status).toBe(201);
    roleId = role.body.id;
    const username = `viewer.${uid()}`;
    expect((await admin.post(`${API}/users`).send({ role: 'staff', username, email: `${username}@t1.test`, staffRoleId: roleId })).status).toBe(201);
    await activateAccount(app, `${username}@t1.test`, PASSWORD);
    staff = await login(app, username, PASSWORD);
  });
  afterAll(async () => app.close());

  it('a staff user gets exactly the role grants', async () => {
    expect((await staff.get(`${API}/users`)).status).toBe(200);
    expect((await staff.post(`${API}/users`).send({ role: 'staff', username: `x.${uid()}`, email: `x.${uid()}@t1.test`, staffRoleId: roleId })).status).toBe(403);
    expect((await staff.get(`${API}/settings`)).status).toBe(403);
    const mods = await staff.get(`${API}/permissions/modules`);
    expect(mods.body.effective).toMatchObject({ users: 'view', audit_log: 'view', settings: 'none', staff_roles: 'none' });
    expect(mods.body.modules).toHaveLength(PERMISSION_CATALOGUE.length);
  });

  it('a grant change applies on the next request (grants_version, D55)', async () => {
    const res = await admin.put(`${API}/staff-roles/${roleId}/permissions`).send({ permissions: [{ module: 'settings', canView: true, canManage: false }] });
    expect(res.status).toBe(200);
    expect((await staff.get(`${API}/settings`)).status).toBe(200);
    expect((await staff.get(`${API}/users`)).status).toBe(403);
  });

  it('grants above tenant ∩ staff envelope are rejected (400 GRANT_ABOVE_ENVELOPE)', async () => {
    const res = await admin.put(`${API}/staff-roles/${roleId}/permissions`).send({ permissions: [{ module: 'staff_roles', canView: true, canManage: true }] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('GRANT_ABOVE_ENVELOPE');
    const unknown = await admin.put(`${API}/staff-roles/${roleId}/permissions`).send({ permissions: [{ module: 'nope', canView: true, canManage: false }] });
    expect(unknown.status).toBe(400);
  });

  it('shrinking the tenant envelope takes effect on the next request, and growing it restores the grants', async () => {
    const before = await owner.get(`${API}/platform/tenants/1/features`);
    const all = before.body.data as Array<{ module: string; maxLevel: string }>;
    const without = all.filter((e) => e.module !== 'settings');
    expect((await owner.put(`${API}/platform/tenants/1/features`).send({ entries: without })).status).toBe(200);
    try {
      expect((await staff.get(`${API}/settings`)).status).toBe(403);
      expect((await admin.get(`${API}/settings`)).status).toBe(403);
    } finally {
      expect((await owner.put(`${API}/platform/tenants/1/features`).send({ entries: all })).status).toBe(200);
    }
    expect((await staff.get(`${API}/settings`)).status).toBe(200);
  });

  it("the admin envelope can't lose users, staff_roles or settings manage", async () => {
    const res = await owner.put(`${API}/platform/role-envelopes/admin`).send({ entries: [{ module: 'users', maxLevel: 'view' }] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('ADMIN_ENVELOPE_LOCKED');
  });

  it('a role envelope change takes effect on the next request (role_envelopes_version)', async () => {
    const envs = await owner.get(`${API}/platform/role-envelopes`);
    const staffEnv = envs.body.staff as Array<{ module: string; maxLevel: string }>;
    const narrowed = staffEnv.map((e) => (e.module === 'settings' ? { ...e, maxLevel: 'none' } : e));
    expect((await owner.put(`${API}/platform/role-envelopes/staff`).send({ entries: narrowed })).status).toBe(200);
    try {
      expect((await staff.get(`${API}/settings`)).status).toBe(403);
    } finally {
      expect((await owner.put(`${API}/platform/role-envelopes/staff`).send({ entries: staffEnv })).status).toBe(200);
    }
    expect((await staff.get(`${API}/settings`)).status).toBe(200);
  });

  describe('assistant toggles (D23)', () => {
    let reseller: Agent;
    beforeAll(async () => {
      const tag = uid();
      expect((await admin.post(`${API}/resellers`).send({ companyName: `Perm ${tag}`, username: `pr.${tag}`, email: `pr.${tag}@t1.test` })).status).toBe(201);
      await activateAccount(app, `pr.${tag}@t1.test`, PASSWORD);
      reseller = await login(app, `pr.${tag}`, PASSWORD);
    });

    it('never above the reseller, never team', async () => {
      const base = { username: `pa.${uid()}`, email: `pa.${uid()}@t1.test` };
      const above = await reseller.post(`${API}/assistants`).send({ ...base, permissions: [{ module: 'users', canView: true, canManage: false }] });
      expect(above.status).toBe(400);
      expect(above.body.error.code).toBe('GRANT_ABOVE_ENVELOPE');
      const team = await reseller.post(`${API}/assistants`).send({ ...base, permissions: [{ module: 'team', canView: true, canManage: false }] });
      expect(team.status).toBe(400);
      const ok = await reseller.post(`${API}/assistants`).send({ ...base, permissions: [{ module: 'esims', canView: true, canManage: true }] });
      expect(ok.status).toBe(201);
      expect(ok.body.permissions).toEqual([{ module: 'esims', canView: true, canManage: true }]);
    });
  });

  it('pricing settings are admin-only and validated per key', async () => {
    expect((await admin.patch(`${API}/settings`).send({ default_reseller_markup_percent: '12.5' })).status).toBe(200);
    expect((await admin.get(`${API}/settings`)).body.default_reseller_markup_percent).toBe('12.50');
    const bad = await admin.patch(`${API}/settings`).send({ default_reseller_markup_percent: '-3', nope: 1 });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details).toEqual(expect.arrayContaining([expect.stringContaining('nope')]));
    // A reseller created now starts at the tenant default (D76); only an admin changes it.
    const tag = uid();
    const r = await admin.post(`${API}/resellers`).send({ companyName: `Markup ${tag}`, username: `mk.${tag}`, email: `mk.${tag}@t1.test` });
    expect(r.body.markupPercent).toBe('12.50');
    expect((await admin.patch(`${API}/resellers/${r.body.id}/markup`).send({ markupPercent: '20', reason: 'agreement' })).body.markupPercent).toBe('20.00');
    expect((await admin.patch(`${API}/settings`).send({ default_reseller_markup_percent: '0' })).status).toBe(200);
  });
});

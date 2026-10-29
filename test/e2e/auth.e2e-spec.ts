import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { MailService } from '../../src/common/mail/mail.service';
import { totpNow } from '../../src/modules/auth/totp';
import { activateAccount, adminAgent, agent, createApp, lastResetToken, login, uid, type Agent } from '../support/app';
import { FRESH_USER, NEW_ADMIN_PASSWORD, PLATFORM_OWNER } from '../support/e2e-env';

const API = '/api/v1';

describe('auth', () => {
  let app: NestExpressApplication;
  let admin: Agent;

  beforeAll(async () => {
    app = await createApp();
    admin = await adminAgent(app, 1);
  });
  afterAll(async () => app.close());

  async function newStaff(): Promise<{ username: string; email: string; password: string; id: number }> {
    const role = await admin.post(`${API}/staff-roles`).send({ name: `Support ${uid()}`, permissions: [{ module: 'users', canView: true, canManage: false }] });
    expect(role.status).toBe(201);
    const username = `staff.${uid()}`;
    const email = `${username}@t1.test`;
    const res = await admin.post(`${API}/users`).send({ role: 'staff', username, email, staffRoleId: role.body.id });
    expect(res.status).toBe(201);
    const password = 'Staff-pass-00001';
    await activateAccount(app, email, password);
    return { username, email, password, id: res.body.id };
  }

  it('answers unknown user and wrong password the same way', async () => {
    const a = await agent(app).post(`${API}/auth/login`).send({ username: `nobody.${uid()}`, password: 'whatever-123' });
    const b = await agent(app).post(`${API}/auth/login`).send({ username: 'admin1', password: 'wrong-password-1' });
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.body).toEqual(b.body);
    expect(a.body).toEqual({ error: { code: 'UNAUTHENTICATED', message: 'Invalid credentials' } });
  });

  it('refuses state-changing requests without an allowed Origin (CSRF, D15)', async () => {
    const res = await request(app.getHttpServer()).post(`${API}/auth/login`).send({ username: 'admin1', password: 'x' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('ORIGIN_NOT_ALLOWED');
    const evil = await request(app.getHttpServer()).post(`${API}/auth/login`).set('Origin', 'https://evil.example').send({ username: 'admin1', password: 'x' });
    expect(evil.status).toBe(403);
  });

  it('rate-limits login per IP and username (5 per 15 min)', async () => {
    const username = `ratelimit.${uid()}`;
    const codes: number[] = [];
    for (let i = 0; i < 6; i += 1) codes.push((await agent(app).post(`${API}/auth/login`).send({ username, password: 'nope-nope-1' })).status);
    expect(codes).toEqual([401, 401, 401, 401, 401, 429]);
  });

  it('enforces mustChangePassword until the password is changed', async () => {
    const a = await login(app, FRESH_USER.username, FRESH_USER.password);
    expect((await a.get(`${API}/auth/me`)).status).toBe(200);
    const blocked = await a.get(`${API}/users`);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
    const weak = await a.post(`${API}/auth/change-password`).send({ currentPassword: FRESH_USER.password, newPassword: 'short' });
    expect(weak.status).toBe(400);
    const ok = await a.post(`${API}/auth/change-password`).send({ currentPassword: FRESH_USER.password, newPassword: 'Fresh-changed-0001' });
    expect(ok.status).toBe(200);
    expect((await a.get(`${API}/users`)).status).toBe(200); // re-issued cookie
  });

  it('logout-all ends every session; logout clears the cookie', async () => {
    const staff = await newStaff();
    const x = await login(app, staff.username, staff.password);
    const y = await login(app, staff.email, staff.password);
    expect((await x.post(`${API}/auth/logout-all`)).status).toBe(200);
    expect((await y.get(`${API}/auth/me`)).status).toBe(401);
    const z = await login(app, staff.username, staff.password);
    expect((await z.post(`${API}/auth/logout`)).status).toBe(200);
    expect((await z.get(`${API}/auth/me`)).status).toBe(401);
  });

  it('forgot/reset: one-time link, generic answer, new password works', async () => {
    const staff = await newStaff();
    const mail = app.get(MailService);
    const before = mail.sent.length;
    expect((await agent(app).post(`${API}/auth/forgot-password`).send({ email: `nobody.${uid()}@t1.test` })).status).toBe(200);
    expect(mail.sent.length).toBe(before);
    expect((await agent(app).post(`${API}/auth/forgot-password`).send({ email: staff.email })).status).toBe(200);
    const token = lastResetToken(app, staff.email);
    expect(token.startsWith('1.')).toBe(true);
    expect((await agent(app).post(`${API}/auth/reset-password`).send({ token, newPassword: 'Reset-pass-00001' })).status).toBe(200);
    const again = await agent(app).post(`${API}/auth/reset-password`).send({ token, newPassword: 'Reset-pass-00002' });
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe('INVALID_RESET_TOKEN');
    const tampered = await agent(app).post(`${API}/auth/reset-password`).send({ token: `2.${token.slice(2)}`, newPassword: 'Reset-pass-00003' });
    expect(tampered.status).toBe(400);
    await login(app, staff.username, 'Reset-pass-00001');
  });

  describe('TOTP 2FA and recovery codes (D32, D60, D61)', () => {
    // Login is rate-limited per IP + username (5 per 15 min, successes included), so each test has its own account.
    async function enrolled() {
      const staff = await newStaff();
      const a = await login(app, staff.username, staff.password);
      const setup = await a.post(`${API}/auth/mfa/totp/setup`);
      expect(setup.status).toBe(200);
      expect(setup.body.otpauthUrl).toContain('otpauth://totp/');
      expect(setup.body.qrDataUrl).toMatch(/^data:image\/png;base64,/);
      const secret: string = setup.body.secret;
      expect((await a.post(`${API}/auth/mfa/totp/enable`).send({ code: '000000' })).status).toBe(400);
      const enabled = await a.post(`${API}/auth/mfa/totp/enable`).send({ code: await totpNow(secret) });
      expect(enabled.status).toBe(200);
      const codes: string[] = enabled.body.recoveryCodes;
      expect(codes).toHaveLength(10);
      return { staff, secret, codes };
    }

    async function passwordStep(username: string, password: string): Promise<Agent> {
      const a = agent(app);
      const res = await a.post(`${API}/auth/login`).send({ username, password });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ mfaRequired: true, methods: ['totp', 'recovery'] });
      expect((await a.get(`${API}/auth/me`)).status).toBe(401); // no session yet
      return a;
    }

    it('needs a second factor after the password', async () => {
      const { staff, secret } = await enrolled();
      const a = await passwordStep(staff.username, staff.password);
      expect((await a.post(`${API}/auth/mfa/verify`).send({ code: '123456' })).status).toBe(401);
      expect((await a.post(`${API}/auth/mfa/verify`).send({ code: await totpNow(secret) })).status).toBe(200);
      expect((await a.get(`${API}/auth/me`)).body.mfaEnabled).toBe(true);
    });

    it('accepts each recovery code once', async () => {
      const { staff, codes } = await enrolled();
      const a = await passwordStep(staff.username, staff.password);
      expect((await a.post(`${API}/auth/mfa/verify`).send({ code: codes[0] })).status).toBe(200);
      const b = await passwordStep(staff.username, staff.password);
      expect((await b.post(`${API}/auth/mfa/verify`).send({ code: codes[0] })).status).toBe(401);
      expect((await b.post(`${API}/auth/mfa/verify`).send({ code: codes[1] })).status).toBe(200);
    });

    it('the 2FA step is single-use', async () => {
      const { staff, secret } = await enrolled();
      const a = await passwordStep(staff.username, staff.password);
      const code = await totpNow(secret);
      expect((await a.post(`${API}/auth/mfa/verify`).send({ code })).status).toBe(200);
      expect((await a.post(`${API}/auth/mfa/verify`).send({ code })).status).toBe(401);
    });

    it('another admin resets it with a reason; never their own (D61)', async () => {
      const { staff } = await enrolled();
      const me = await admin.get(`${API}/auth/me`);
      const own = await admin.post(`${API}/users/${me.body.id}/mfa/reset`).send({ reason: 'testing own reset' });
      expect(own.status).toBe(403);
      expect((await admin.post(`${API}/users/${staff.id}/mfa/reset`).send({})).status).toBe(400);
      expect((await admin.post(`${API}/users/${staff.id}/mfa/reset`).send({ reason: 'lost phone' })).status).toBe(200);
      await login(app, staff.username, staff.password); // no 2FA step any more
      const audit = await admin.get(`${API}/audit-logs`).query({ entityType: 'user', entityId: String(staff.id), action: 'user.mfa_reset' });
      expect(audit.body.total).toBe(1);
    });
  });

  it('platform owners log in and see only platform routes', async () => {
    const owner = await login(app, PLATFORM_OWNER.username, PLATFORM_OWNER.password);
    expect((await owner.get(`${API}/auth/me`)).body).toMatchObject({ kind: 'platform', role: 'platform_owner' });
    expect((await owner.get(`${API}/platform/tenants`)).status).toBe(200);
    expect((await owner.get(`${API}/users`)).status).toBe(403);
    expect((await admin.get(`${API}/platform/tenants`)).status).toBe(403);
  });

  describe('2FA required for every account from go-live (D86)', () => {
    let enforced: NestExpressApplication;
    beforeAll(async () => {
      process.env.MFA_REQUIRED_ENFORCED = 'true';
      enforced = await createApp();
      delete process.env.MFA_REQUIRED_ENFORCED;
    });
    afterAll(async () => enforced.close());

    it('lets an unenrolled user only enrol', async () => {
      const a = await login(enforced, 'admin1', NEW_ADMIN_PASSWORD);
      expect((await a.get(`${API}/auth/me`)).status).toBe(200);
      const blocked = await a.get(`${API}/users`);
      expect(blocked.status).toBe(403);
      expect(blocked.body.error.code).toBe('MFA_ENROLMENT_REQUIRED');
      expect((await a.post(`${API}/auth/mfa/totp/setup`)).status).toBe(200);
    });
  });
});

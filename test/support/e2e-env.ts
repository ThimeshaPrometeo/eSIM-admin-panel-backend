// Fixed, local-only settings for the e2e suites (no real secrets: test databases on the local Docker MySQL).
import { provisionerUrl } from './mysql';

export const TEST_ORIGIN = 'http://localhost:5173';
export const ADMIN_PASSWORD = 'Initial-pass-0001';
export const NEW_ADMIN_PASSWORD = 'Changed-pass-0002';
const key = (fill: number) => Buffer.alloc(32, fill).toString('base64');

export const E2E_ENV: Record<string, string> = {
  NODE_ENV: 'test',
  JWT_SECRET: 'e2e-only-secret-0123456789abcdefghijklmnopqrstuvwxyz',
  JWT_TTL: '1h',
  CORS_ORIGINS: TEST_ORIGIN,
  APP_BASE_URL: TEST_ORIGIN,
  PLATFORM_DATABASE_URL: 'mysql://esimtest_platform_app:e2e-platform-pass@127.0.0.1:3306/esimtest_platform',
  TENANT_DB_HOST: '127.0.0.1',
  TENANT_DB_PORT: '3306',
  TENANT_DB_PREFIX: 'esimtest_t_',
  TENANT_DB_ENC_KEYS: `k1:${key(1)}`,
  TENANT_DB_ENC_KEY_ID: 'k1',
  MFA_ENC_KEYS: `k1:${key(2)}`,
  MFA_ENC_KEY_ID: 'k1',
  TENANT_REGISTRY_CACHE_S: '0',
  MAIL_TRANSPORT: 'memory',
  RUN_JOBS: 'false',
};

export function applyE2eEnv(): void {
  for (const [k, v] of Object.entries(E2E_ENV)) process.env[k] = v;
  delete process.env.MYSQL_PROVISIONER_URL;
}

export function scriptEnv(): Record<string, string> {
  return { ...E2E_ENV, MYSQL_PROVISIONER_URL: provisionerUrl() };
}

export const FRESH_USER = { username: 'fresh1', email: 'fresh1@t1.test', password: 'Fresh-pass-0003' };
export const PLATFORM_OWNER = { username: 'owner', email: 'owner@platform.test', password: 'Owner-pass-0004' };

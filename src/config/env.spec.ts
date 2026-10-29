import { EnvError, parseEnv } from './env';

const key = Buffer.alloc(32, 1).toString('base64');
const base = {
  NODE_ENV: 'development', JWT_SECRET: 'x'.repeat(40), PLATFORM_DATABASE_URL: 'mysql://u:p@h:3306/esim_platform',
  TENANT_DB_ENC_KEYS: `k1:${key}`, TENANT_DB_ENC_KEY_ID: 'k1', MFA_ENC_KEYS: `k1:${key}`, MFA_ENC_KEY_ID: 'k1',
};

describe('parseEnv', () => {
  it('accepts a valid development config with defaults', () => {
    const env = parseEnv(base, 'api');
    expect(env.auth.jwtTtlSeconds).toBe(8 * 3600);
    expect(env.db.tenantPrefix).toBe('esim_t_');
    expect(env.auth.mfaRequiredEnforced).toBe(false);
  });

  it('refuses to start the API with the provisioner account (A41); scripts may have it', () => {
    expect(() => parseEnv({ ...base, MYSQL_PROVISIONER_URL: 'mysql://p:p@h' }, 'api')).toThrow(/MYSQL_PROVISIONER_URL/);
    expect(parseEnv({ ...base, MYSQL_PROVISIONER_URL: 'mysql://p:p@h' }, 'script').db.provisionerUrl).toBe('mysql://p:p@h');
  });

  it('lists every problem at once', () => {
    try {
      parseEnv({ ...base, JWT_SECRET: 'short', TENANT_DB_PREFIX: 'Bad', TENANT_DB_ENC_KEYS: 'k1:abc', PORT: 'x' }, 'api');
      throw new Error('expected EnvError');
    } catch (err) {
      expect(err).toBeInstanceOf(EnvError);
      expect((err as EnvError).problems.length).toBeGreaterThanOrEqual(4);
    }
  });

  it('requires certificate verification in production (A-DBTLS)', () => {
    expect(() => parseEnv({ ...base, NODE_ENV: 'production' }, 'api')).toThrow(/DB_TLS_CA_FILE/);
  });
});

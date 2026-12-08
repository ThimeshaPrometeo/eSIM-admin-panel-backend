import { deriveKeyRing, EnvError, loadDotEnv, parseEnv } from './env';

const base = {
  NODE_ENV: 'development', JWT_SECRET: 'x'.repeat(40), PLATFORM_DATABASE_URL: 'mysql://u:p@h:3306/esim_platform',
  ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
};

describe('parseEnv', () => {
  it('needs only the .env.example settings; everything else has a code default', () => {
    const env = parseEnv(base, 'api');
    expect(env.port).toBe(4000);
    expect(env.appOrigin).toBe('http://localhost:3000');
    expect(env.auth.jwtTtlSeconds).toBe(8 * 3600);
    expect(env.db.tenantPrefix).toBe('esim_t_');
    expect(env.auth.mfaRequiredEnforced).toBe(false);
    expect(env.mail.transport).toBe('log');
    expect(env.jobs.runJobs).toBe(false);
    expect(env.yesim).toMatchObject({ allowWrites: false, dailySaleLimit: 3, maxTotalSales: 15, url: undefined });
    expect(env.jobs.crons.usageMeter).toBe('*/15 * * * *');
    expect(env.reconcile.maxCandidates).toBe(200);
  });

  it('APP_ORIGIN gives CORS, links and the passkey relying party', () => {
    const env = parseEnv({ ...base, APP_ORIGIN: 'https://app.example.com/' }, 'api');
    expect(env.corsOrigins).toEqual(['https://app.example.com']);
    expect(env.appBaseUrl).toBe('https://app.example.com');
    expect(env.webauthn).toEqual({ rpId: 'app.example.com', rpName: 'eSIM Platform', origins: ['https://app.example.com'] });
  });

  it('derives a different key per purpose from ENCRYPTION_KEY, with an internal version', () => {
    const env = parseEnv(base, 'api');
    const keys = [env.db.tenantDbKeys, env.yesim.tokenKeys, env.auth.mfaKeys].map((r) => r.keys.get(r.currentKeyId)!.toString('hex'));
    expect(new Set(keys).size).toBe(3);
    expect(env.db.tenantDbKeys.currentKeyId).toBe('v1');
    expect(deriveKeyRing(Buffer.alloc(32, 1), 'tenant-db').keys.get('v1')).toEqual(env.db.tenantDbKeys.keys.get('v1'));
    const other = parseEnv({ ...base, ENCRYPTION_KEY: Buffer.alloc(32, 2).toString('base64') }, 'api');
    expect(other.db.tenantDbKeys.keys.get('v1')).not.toEqual(env.db.tenantDbKeys.keys.get('v1'));
  });

  it('defaults stay overridable', () => {
    const env = parseEnv({ ...base, YESIM_DAILY_SALE_LIMIT: '200', YESIM_MAX_TOTAL_SALES: 'unlimited', RUN_JOBS: 'true' }, 'api');
    expect(env.yesim.dailySaleLimit).toBe(200);
    expect(env.yesim.maxTotalSales).toBeNull();
    expect(env.jobs.runJobs).toBe(true);
  });

  it('refuses to start without the required secrets, listing every problem', () => {
    try {
      parseEnv({ NODE_ENV: 'production' }, 'api');
      throw new Error('expected EnvError');
    } catch (err) {
      expect(err).toBeInstanceOf(EnvError);
      const text = (err as EnvError).problems.join('\n');
      for (const name of ['JWT_SECRET', 'ENCRYPTION_KEY', 'PLATFORM_DATABASE_URL', 'DB_TLS_CA_FILE']) expect(text).toContain(name);
    }
    expect(() => parseEnv({ ...base, ENCRYPTION_KEY: 'c2hvcnQ=' }, 'api')).toThrow(/at least 32 random bytes/);
    expect(() => parseEnv({ ...base, JWT_SECRET: 'short' }, 'api')).toThrow(/JWT_SECRET/);
  });

  it('in production, only SMTP is still missing once the secrets and the CA file are set', () => {
    const problems = (() => {
      try {
        parseEnv({ ...base, NODE_ENV: 'production', DB_TLS_CA_FILE: '/ca.pem' }, 'api');
        return [];
      } catch (err) {
        return (err as EnvError).problems;
      }
    })();
    expect(problems).toEqual([expect.stringContaining('SMTP')]); // production otherwise valid (refused until Phase 5)
  });

  it('the API ignores the provisioner account in the shared .env; only scripts get it (A41, D101)', () => {
    expect(parseEnv({ ...base, MYSQL_PROVISIONER_URL: 'mysql://p:p@h' }, 'api').db.provisionerUrl).toBeUndefined();
    expect(parseEnv({ ...base, MYSQL_PROVISIONER_URL: 'mysql://p:p@h' }, 'script').db.provisionerUrl).toBe('mysql://p:p@h');
  });

  it('the production API refuses to start with the provisioner account (A41)', () => {
    const problems = (() => {
      try {
        parseEnv({ ...base, NODE_ENV: 'production', DB_TLS_CA_FILE: '/ca.pem', MYSQL_PROVISIONER_URL: 'mysql://p:p@h' }, 'api');
        return [];
      } catch (err) {
        return (err as EnvError).problems;
      }
    })();
    expect(problems).toContainEqual(expect.stringContaining('MYSQL_PROVISIONER_URL'));
  });

  it('loadDotEnv drops the provisioner account from the API process, not from scripts (D101)', () => {
    const saved = { url: process.env.MYSQL_PROVISIONER_URL, nodeEnv: process.env.NODE_ENV };
    try {
      process.env.MYSQL_PROVISIONER_URL = 'mysql://p:p@h';
      const none = '/nonexistent/.env'; // never the real .env
      loadDotEnv('script', none);
      expect(process.env.MYSQL_PROVISIONER_URL).toBe('mysql://p:p@h');
      loadDotEnv('api', none);
      expect(process.env.MYSQL_PROVISIONER_URL).toBeUndefined();
    } finally {
      if (saved.url === undefined) delete process.env.MYSQL_PROVISIONER_URL;
      else process.env.MYSQL_PROVISIONER_URL = saved.url;
      process.env.NODE_ENV = saved.nodeEnv;
    }
  });
});

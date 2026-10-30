// Environment validation (architecture §12). Validated once at boot; the app refuses to start on bad config.
// The API and the scripts share the rules, except that only scripts may have MYSQL_PROVISIONER_URL.

export type NodeEnv = 'development' | 'test' | 'production';
export type ProcessKind = 'api' | 'script';
export type MailTransport = 'log' | 'memory';

export interface KeyRing {
  keys: ReadonlyMap<string, Buffer>;
  currentKeyId: string;
}

export interface AppEnv {
  nodeEnv: NodeEnv;
  port: number;
  corsOrigins: string[];
  appBaseUrl: string;
  auth: {
    jwtSecret: string;
    jwtTtlSeconds: number;
    cookieSameSite: 'strict' | 'lax';
    cookieDomain: string | undefined;
    cookieSecure: boolean;
    mfaRequiredEnforced: boolean;
    mfaKeys: KeyRing;
  };
  db: {
    platformUrl: string;
    platformPoolSize: number;
    tenantHost: string;
    tenantPort: number;
    tenantPrefix: string;
    tenantPoolSize: number;
    tenantClientMax: number;
    tenantClientIdleMs: number;
    registryCacheSeconds: number;
    tenantDbKeys: KeyRing;
    tlsCaFile: string | undefined; // A-DBTLS: verify the server certificate when set
    provisionerUrl: string | undefined; // scripts only
    tenantAppHost: string;
  };
  jobs: {
    runJobs: boolean;
    tenantConcurrency: number;
    lockLeaseSeconds: number;
    lockHeartbeatSeconds: number;
  };
  throttle: {
    webhookPerMinute: number;
  };
  /** Yesim (D97, D98): the two typed values, read only by scripts (tenant:supplier, yesim:smoke). */
  yesim: {
    url: string | undefined;
    token: string | undefined;
    accountLabel: string;
    timeoutMs: number;
    connectTimeoutMs: number;
    allowWrites: boolean;
    /** Empty when SUPPLIER_TOKEN_ENC_KEYS isn't filled in; tenant:supplier then refuses to store a token (D44). */
    tokenKeys: KeyRing;
  };
  mail: {
    transport: MailTransport;
    from: string;
  };
  seed: {
    tenantName: string | undefined;
    tenantCurrency: string;
    adminUsername: string;
    adminEmail: string | undefined;
  };
}

export class EnvError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid configuration:\n  - ${problems.join('\n  - ')}`);
  }
}

type Raw = Record<string, string | undefined>;

class Reader {
  readonly problems: string[] = [];
  constructor(private readonly raw: Raw) {}

  str(name: string, fallback?: string): string {
    const v = this.raw[name]?.trim();
    if (v) return v;
    if (fallback !== undefined) return fallback;
    this.problems.push(`${name} is required`);
    return '';
  }

  optional(name: string): string | undefined {
    const v = this.raw[name]?.trim();
    return v ? v : undefined;
  }

  int(name: string, fallback: number, min: number, max: number): number {
    const v = this.raw[name]?.trim();
    if (!v) return fallback;
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) {
      this.problems.push(`${name} must be an integer between ${min} and ${max}`);
      return fallback;
    }
    return n;
  }

  bool(name: string, fallback: boolean): boolean {
    const v = this.raw[name]?.trim().toLowerCase();
    if (!v) return fallback;
    if (v === 'true' || v === '1') return true;
    if (v === 'false' || v === '0') return false;
    this.problems.push(`${name} must be true or false`);
    return fallback;
  }

  oneOf<T extends string>(name: string, values: readonly T[], fallback: T): T {
    const v = this.raw[name]?.trim();
    if (!v) return fallback;
    if ((values as readonly string[]).includes(v)) return v as T;
    this.problems.push(`${name} must be one of ${values.join(', ')}`);
    return fallback;
  }

  /** `k1:<base64 32 bytes>,k2:...` plus the ID of the key used for new encryptions. */
  keyRing(name: string, currentName: string): KeyRing {
    const keys = new Map<string, Buffer>();
    const spec = this.str(name);
    for (const part of spec.split(',').map((p) => p.trim()).filter(Boolean)) {
      const idx = part.indexOf(':');
      const id = part.slice(0, idx);
      const key = Buffer.from(part.slice(idx + 1), 'base64');
      if (idx <= 0 || !/^[a-z0-9_-]{1,20}$/i.test(id) || key.length !== 32) {
        this.problems.push(`${name}: each entry must be <id>:<base64 of 32 bytes>`);
        continue;
      }
      keys.set(id, key);
    }
    const currentKeyId = this.str(currentName, 'k1');
    if (spec && currentKeyId && !keys.has(currentKeyId)) this.problems.push(`${currentName} must name a key in ${name}`);
    return { keys, currentKeyId };
  }

  /** Like keyRing, but an empty or placeholder value gives an empty ring (checked where it's used). */
  optionalKeyRing(name: string, currentName: string): KeyRing {
    const v = this.raw[name]?.trim();
    if (!v || /<.*>/.test(v)) return { keys: new Map(), currentKeyId: this.str(currentName, 'k1') };
    return this.keyRing(name, currentName);
  }

  /** Empty or a <placeholder> counts as not set. */
  real(name: string): string | undefined {
    const v = this.raw[name]?.trim();
    return v && !/^<.*>$/.test(v) ? v : undefined;
  }

  durationSeconds(name: string, fallback: string): number {
    const v = this.str(name, fallback);
    const m = /^(\d+)\s*([smhd]?)$/.exec(v);
    if (!m) {
      this.problems.push(`${name} must look like 900, 15m, 8h or 1d`);
      return 0;
    }
    const unit = { '': 1, s: 1, m: 60, h: 3600, d: 86400 }[m[2] as '' | 's' | 'm' | 'h' | 'd'];
    return Number(m[1]) * unit;
  }
}

export function parseEnv(raw: Raw, kind: ProcessKind): AppEnv {
  const r = new Reader(raw);
  const nodeEnv = r.oneOf('NODE_ENV', ['development', 'test', 'production'] as const, 'development');
  const provisionerUrl = r.optional('MYSQL_PROVISIONER_URL');
  if (kind === 'api' && provisionerUrl) {
    r.problems.push('MYSQL_PROVISIONER_URL is set: the API must never have the provisioner account (A41)');
  }

  const jwtSecret = r.str('JWT_SECRET');
  if (jwtSecret && (jwtSecret.length < 32 || jwtSecret === 'change-me-long-random')) {
    r.problems.push('JWT_SECRET must be a random string of at least 32 characters');
  }
  const tenantPrefix = r.str('TENANT_DB_PREFIX', 'esim_t_');
  if (!/^[a-z][a-z0-9]{0,12}_t_$/.test(tenantPrefix)) {
    r.problems.push('TENANT_DB_PREFIX must match ^[a-z][a-z0-9]{0,12}_t_$');
  }
  const tlsCaFile = r.optional('DB_TLS_CA_FILE');
  if (nodeEnv === 'production' && !tlsCaFile) {
    r.problems.push('DB_TLS_CA_FILE is required in production: database certificates must be verified (A-DBTLS)');
  }
  const transport = r.oneOf('MAIL_TRANSPORT', ['log', 'memory'] as const, nodeEnv === 'test' ? 'memory' : 'log');
  if (nodeEnv === 'production') {
    r.problems.push('Production mail delivery (SMTP) arrives in Phase 5; NODE_ENV=production is not supported yet');
  }

  const env: AppEnv = {
    nodeEnv,
    port: r.int('PORT', 4000, 1, 65535),
    corsOrigins: r.str('CORS_ORIGINS', 'http://localhost:3000').split(',').map((s) => s.trim()).filter(Boolean),
    appBaseUrl: r.str('APP_BASE_URL', 'http://localhost:3000').replace(/\/+$/, ''),
    auth: {
      jwtSecret,
      jwtTtlSeconds: r.durationSeconds('JWT_TTL', '8h'),
      cookieSameSite: r.oneOf('COOKIE_SAMESITE', ['Strict', 'Lax'] as const, 'Strict') === 'Lax' ? 'lax' : 'strict',
      cookieDomain: r.optional('COOKIE_DOMAIN'),
      cookieSecure: nodeEnv !== 'development' && nodeEnv !== 'test',
      mfaRequiredEnforced: r.bool('MFA_REQUIRED_ENFORCED', false),
      mfaKeys: r.keyRing('MFA_ENC_KEYS', 'MFA_ENC_KEY_ID'),
    },
    db: {
      platformUrl: r.str('PLATFORM_DATABASE_URL'),
      platformPoolSize: r.int('PLATFORM_DB_POOL_SIZE', 5, 1, 100),
      tenantHost: r.str('TENANT_DB_HOST', '127.0.0.1'),
      tenantPort: r.int('TENANT_DB_PORT', 3306, 1, 65535),
      tenantPrefix,
      tenantPoolSize: r.int('TENANT_DB_POOL_SIZE', 5, 1, 50),
      tenantClientMax: r.int('TENANT_CLIENT_MAX', 50, 1, 1000),
      tenantClientIdleMs: r.int('TENANT_CLIENT_IDLE_MS', 600_000, 1000, 86_400_000),
      registryCacheSeconds: r.int('TENANT_REGISTRY_CACHE_S', 30, 0, 3600),
      tenantDbKeys: r.keyRing('TENANT_DB_ENC_KEYS', 'TENANT_DB_ENC_KEY_ID'),
      tlsCaFile,
      provisionerUrl: kind === 'script' ? provisionerUrl : undefined,
      tenantAppHost: r.str('TENANT_DB_APP_HOST', '%'),
    },
    jobs: {
      runJobs: r.bool('RUN_JOBS', false),
      tenantConcurrency: r.int('JOB_TENANT_CONCURRENCY', 1, 1, 50),
      lockLeaseSeconds: r.int('JOB_LOCK_LEASE_S', 120, 10, 86_400),
      lockHeartbeatSeconds: r.int('JOB_LOCK_HEARTBEAT_S', 30, 1, 3600),
    },
    throttle: {
      webhookPerMinute: r.int('WEBHOOK_RATE_LIMIT_PER_MIN', 1000, 1, 1_000_000),
    },
    yesim: {
      url: r.real('YESIM_URL'),
      token: r.real('YESIM_TOKEN'),
      accountLabel: r.str('YESIM_ACCOUNT_LABEL', 'live-test'),
      timeoutMs: r.int('YESIM_TIMEOUT_MS', 30_000, 1000, 300_000),
      connectTimeoutMs: r.int('YESIM_CONNECT_TIMEOUT_MS', 10_000, 500, 120_000),
      allowWrites: r.bool('YESIM_ALLOW_WRITES', false),
      tokenKeys: r.optionalKeyRing('SUPPLIER_TOKEN_ENC_KEYS', 'SUPPLIER_TOKEN_ENC_KEY_ID'),
    },
    mail: {
      transport,
      from: r.str('MAIL_FROM', 'no-reply@localhost'),
    },
    seed: {
      tenantName: r.optional('SEED_TENANT_NAME'),
      tenantCurrency: r.str('SEED_TENANT_CURRENCY', 'EUR'),
      adminUsername: r.str('SEED_ADMIN_USERNAME', 'admin'),
      adminEmail: r.optional('SEED_ADMIN_EMAIL'),
    },
  };
  if (env.auth.jwtTtlSeconds <= 0) r.problems.push('JWT_TTL must be positive');
  if (env.yesim.url && !/^https?:\/\/[^/]+\/.+/.test(env.yesim.url)) {
    r.problems.push('YESIM_URL must be the full endpoint, e.g. https://ocs-api.yesim.app:7443/ocs-custo/as/v1');
  }
  if (r.problems.length) throw new EnvError(r.problems);
  return env;
}

/**
 * Loads `.env` from the working directory if present (values already in the environment win). Scripts also load
 * `.env.scripts`, the only place for MYSQL_PROVISIONER_URL: the API never reads it (A41).
 */
export function loadDotEnv(kind: ProcessKind = 'api'): void {
  for (const file of kind === 'script' ? ['.env', '.env.scripts'] : ['.env']) {
    try {
      process.loadEnvFile(file);
    } catch {
      // File absent: the environment alone is used.
    }
  }
}

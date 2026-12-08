// Configuration (docs/configuration.md). .env holds only what must be set now (.env.example); every other
// setting has a code default here and can still be overridden by an environment variable. Validated once at boot;
// the app refuses to start on bad config. Only scripts use MYSQL_PROVISIONER_URL: the API drops it (D101).
import { hkdfSync } from 'node:crypto';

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
  /** APP_ORIGIN: the frontend's address. Allowed CORS/Origin, base of emailed links, passkey origin. */
  appOrigin: string;
  corsOrigins: string[];
  appBaseUrl: string;
  webauthn: { rpId: string; rpName: string; origins: string[] };
  auth: {
    jwtSecret: string;
    jwtTtlSeconds: number;
    cookieSameSite: 'strict' | 'lax';
    cookieDomain: string | undefined;
    cookieSecure: boolean;
    mfaRequiredEnforced: boolean;
    mfaKeys: KeyRing; // derived from ENCRYPTION_KEY ("mfa")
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
    tenantDbKeys: KeyRing; // derived from ENCRYPTION_KEY ("tenant-db")
    tlsCaFile: string | undefined; // A-DBTLS: verify the server certificate when set
    provisionerUrl: string | undefined; // scripts only
    tenantAppHost: string;
  };
  jobs: {
    runJobs: boolean;
    tenantConcurrency: number;
    lockLeaseSeconds: number;
    lockHeartbeatSeconds: number;
    crons: {
      usageMeter: string;
      usageRating: string;
      usagePosting: string;
      fundingQueue: string;
      priceListSync: string;
    };
  };
  throttle: {
    webhookPerMinute: number;
  };
  /** Yesim (D97, D98): the two typed values, read only by scripts so far (tenant:supplier, yesim:smoke). */
  yesim: {
    url: string | undefined;
    token: string | undefined;
    accountLabel: string;
    timeoutMs: number;
    connectTimeoutMs: number;
    debug: boolean; // YESIM_DEBUG: scripts print each request (token masked)
    allowWrites: boolean;
    dailySaleLimit: number;
    maxTotalSales: number | null; // null = unlimited
    maxConcurrency: number;
    minIntervalMs: number;
    logRetentionDays: number;
    webhookIps: string[];
    listSubscriberFieldStyle: 'prefix' | 'plain';
    tokenKeys: KeyRing; // derived from ENCRYPTION_KEY ("supplier-token")
  };
  /** Selling, reconcile and usage values used from Phase 3/4 (docs/configuration.md). */
  sales: {
    eSimSelection: 'account' | 'pool';
    poolLowThreshold: number;
    lowStockThreshold: number;
    orderPendingStaleMin: number;
    waitingPlanCancelDays: number;
    packageStateAlertMin: number;
    usageSyncGraceDays: number;
  };
  reconcile: {
    minAgeMin: number;
    clockSkewMin: number;
    matchWindowMin: number;
    maxCandidates: number;
    giveUpMin: number;
  };
  mail: {
    transport: MailTransport;
    from: string;
    smtp: { host: string | undefined; port: number; user: string | undefined; pass: string | undefined };
  };
  seed: {
    tenantName: string | undefined;
    tenantCurrency: string;
    adminUsername: string;
    adminEmail: string | undefined;
    adminPassword: string | undefined;
  };
}

/** Purposes of the keys derived from ENCRYPTION_KEY (HKDF-SHA256). Never reuse a label for another purpose. */
export type KeyPurpose = 'tenant-db' | 'supplier-token' | 'mfa';
/** Internal key version stored with every ciphertext (enc_key_id), so a rotation can be added later. */
export const CURRENT_KEY_VERSION = 'v1';
const HKDF_SALT = 'esim-platform/encryption-key/v1';

export function deriveKeyRing(masterKey: Buffer, purpose: KeyPurpose): KeyRing {
  const key = Buffer.from(hkdfSync('sha256', masterKey, HKDF_SALT, purpose, 32));
  return { keys: new Map([[CURRENT_KEY_VERSION, key]]), currentKeyId: CURRENT_KEY_VERSION };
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

  /** ENCRYPTION_KEY: base64 of at least 32 random bytes (openssl rand -base64 32). */
  masterKey(name: string): Buffer {
    const v = this.real(name);
    if (!v) {
      this.problems.push(`${name} is required (generate it with: openssl rand -base64 32)`);
      return Buffer.alloc(32);
    }
    const key = Buffer.from(v, 'base64');
    if (key.length < 32) this.problems.push(`${name} must be base64 of at least 32 random bytes (openssl rand -base64 32)`);
    return key;
  }

  list(name: string, fallback: string[]): string[] {
    const v = this.optional(name);
    return v ? v.split(',').map((s) => s.trim()).filter(Boolean) : fallback;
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
  const production = nodeEnv === 'production';
  // A41, D101: the API never uses the provisioner account. Locally it shares .env with the scripts and ignores it
  // (loadDotEnv also drops it from process.env); in production the server must not be given it at all.
  const provisionerUrl = kind === 'script' ? r.optional('MYSQL_PROVISIONER_URL') : undefined;
  if (kind === 'api' && production && r.optional('MYSQL_PROVISIONER_URL')) {
    r.problems.push('MYSQL_PROVISIONER_URL is set: the production API must never be given the provisioner account (A41)');
  }

  // Required secrets: the app refuses to start without them (in every mode, so also in production).
  const jwtSecret = r.real('JWT_SECRET') ?? '';
  if (!jwtSecret) r.problems.push('JWT_SECRET is required (generate it with: openssl rand -base64 32)');
  else if (jwtSecret.length < 32) r.problems.push('JWT_SECRET must be a random string of at least 32 characters (openssl rand -base64 32)');
  const masterKey = r.masterKey('ENCRYPTION_KEY');
  const platformUrl = r.str('PLATFORM_DATABASE_URL');

  const appOrigin = r.str('APP_ORIGIN', 'http://localhost:3000').replace(/\/+$/, '');
  let rpId = 'localhost';
  try {
    rpId = new URL(appOrigin).hostname;
  } catch {
    r.problems.push('APP_ORIGIN must be a URL like http://localhost:3000');
  }
  const tenantPrefix = r.str('TENANT_DB_PREFIX', 'esim_t_');
  if (!/^[a-z][a-z0-9]{0,12}_t_$/.test(tenantPrefix)) {
    r.problems.push('TENANT_DB_PREFIX must match ^[a-z][a-z0-9]{0,12}_t_$');
  }
  const tlsCaFile = r.optional('DB_TLS_CA_FILE');
  if (production && !tlsCaFile) {
    r.problems.push('DB_TLS_CA_FILE is required in production: database certificates must be verified (A-DBTLS)');
  }
  const transport = r.oneOf('MAIL_TRANSPORT', ['log', 'memory'] as const, nodeEnv === 'test' ? 'memory' : 'log');
  if (production) {
    r.problems.push('Production mail delivery (SMTP) arrives in Phase 5; NODE_ENV=production is not supported yet');
  }
  const maxTotal = r.str('YESIM_MAX_TOTAL_SALES', '15');
  const maxTotalSales = maxTotal === 'unlimited' ? null : r.int('YESIM_MAX_TOTAL_SALES', 15, 0, 1_000_000);
  const seedPassword = r.real('SEED_ADMIN_PASSWORD');
  if (seedPassword && seedPassword.length < 10) r.problems.push('SEED_ADMIN_PASSWORD must have at least 10 characters');

  const env: AppEnv = {
    nodeEnv,
    port: r.int('PORT', 4000, 1, 65535),
    appOrigin,
    corsOrigins: [appOrigin],
    appBaseUrl: appOrigin,
    webauthn: { rpId, rpName: r.str('WEBAUTHN_RP_NAME', 'eSIM Platform'), origins: [appOrigin] },
    auth: {
      jwtSecret,
      jwtTtlSeconds: r.durationSeconds('JWT_TTL', '8h'),
      cookieSameSite: r.oneOf('COOKIE_SAMESITE', ['Strict', 'Lax'] as const, 'Strict') === 'Lax' ? 'lax' : 'strict',
      cookieDomain: r.optional('COOKIE_DOMAIN'),
      cookieSecure: nodeEnv !== 'development' && nodeEnv !== 'test',
      mfaRequiredEnforced: r.bool('MFA_REQUIRED_ENFORCED', production),
      mfaKeys: deriveKeyRing(masterKey, 'mfa'),
    },
    db: {
      platformUrl,
      platformPoolSize: r.int('PLATFORM_DB_POOL_SIZE', 5, 1, 100),
      tenantHost: r.str('TENANT_DB_HOST', '127.0.0.1'),
      tenantPort: r.int('TENANT_DB_PORT', 3306, 1, 65535),
      tenantPrefix,
      tenantPoolSize: r.int('TENANT_DB_POOL_SIZE', 5, 1, 50),
      tenantClientMax: r.int('TENANT_CLIENT_MAX', 50, 1, 1000),
      tenantClientIdleMs: r.int('TENANT_CLIENT_IDLE_MS', 600_000, 1000, 86_400_000),
      registryCacheSeconds: r.int('TENANT_REGISTRY_CACHE_S', 30, 0, 3600),
      tenantDbKeys: deriveKeyRing(masterKey, 'tenant-db'),
      tlsCaFile,
      provisionerUrl: kind === 'script' ? provisionerUrl : undefined,
      tenantAppHost: r.str('TENANT_DB_APP_HOST', '%'),
    },
    jobs: {
      runJobs: r.bool('RUN_JOBS', false),
      tenantConcurrency: r.int('JOB_TENANT_CONCURRENCY', 1, 1, 50),
      lockLeaseSeconds: r.int('JOB_LOCK_LEASE_S', 120, 10, 86_400),
      lockHeartbeatSeconds: r.int('JOB_LOCK_HEARTBEAT_S', 30, 1, 3600),
      crons: {
        usageMeter: r.str('USAGE_METER_CRON', '*/15 * * * *'),
        usageRating: r.str('USAGE_RATING_CRON', '0 1 * * *'),
        usagePosting: r.str('USAGE_POSTING_CRON', '30 1 * * *'),
        fundingQueue: r.str('FUNDING_QUEUE_CRON', '*/5 * * * *'),
        priceListSync: r.str('PRICE_LIST_SYNC_CRON', '10 2 * * *'),
      },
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
      debug: r.bool('YESIM_DEBUG', false),
      allowWrites: r.bool('YESIM_ALLOW_WRITES', false),
      dailySaleLimit: r.int('YESIM_DAILY_SALE_LIMIT', 3, 0, 100_000),
      maxTotalSales,
      maxConcurrency: r.int('YESIM_MAX_CONCURRENCY', 2, 1, 50),
      minIntervalMs: r.int('YESIM_MIN_INTERVAL_MS', 250, 0, 60_000),
      logRetentionDays: r.int('YESIM_LOG_RETENTION_DAYS', 90, 1, 3650),
      webhookIps: r.list('YESIM_WEBHOOK_IPS', []),
      listSubscriberFieldStyle: r.oneOf('YESIM_LIST_SUBSCRIBER_FIELD_STYLE', ['prefix', 'plain'] as const, 'prefix'),
      tokenKeys: deriveKeyRing(masterKey, 'supplier-token'),
    },
    sales: {
      eSimSelection: r.oneOf('SALE_ESIM_SELECTION', ['account', 'pool'] as const, 'account'),
      poolLowThreshold: r.int('POOL_LOW_THRESHOLD', 20, 0, 1_000_000),
      lowStockThreshold: r.int('LOW_STOCK_THRESHOLD', 50, 0, 1_000_000),
      orderPendingStaleMin: r.int('ORDER_PENDING_STALE_MIN', 5, 1, 1440),
      waitingPlanCancelDays: r.int('WAITING_PLAN_CANCEL_DAYS', 30, 1, 365),
      packageStateAlertMin: r.int('PACKAGE_STATE_ALERT_MIN', 15, 1, 1440),
      usageSyncGraceDays: r.int('USAGE_SYNC_GRACE_DAYS', 3, 0, 30),
    },
    reconcile: {
      minAgeMin: r.int('RECONCILE_MIN_AGE_MIN', 2, 0, 1440),
      clockSkewMin: r.int('RECONCILE_CLOCK_SKEW_MIN', 5, 0, 1440),
      matchWindowMin: r.int('RECONCILE_MATCH_WINDOW_MIN', 30, 1, 1440),
      maxCandidates: r.int('RECONCILE_MAX_CANDIDATES', 200, 1, 100_000),
      giveUpMin: r.int('RECONCILE_GIVE_UP_MIN', 60, 1, 10_080),
    },
    mail: {
      transport,
      from: r.str('MAIL_FROM', 'no-reply@localhost'),
      smtp: { host: r.optional('SMTP_HOST'), port: r.int('SMTP_PORT', 587, 1, 65535), user: r.optional('SMTP_USER'), pass: r.optional('SMTP_PASS') },
    },
    seed: {
      tenantName: r.real('SEED_TENANT_NAME'),
      tenantCurrency: r.str('SEED_TENANT_CURRENCY', 'EUR'),
      adminUsername: r.str('SEED_ADMIN_USERNAME', 'admin'),
      adminEmail: r.real('SEED_ADMIN_EMAIL'),
      adminPassword: seedPassword,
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
 * Loads `.env` from the working directory if present (values already in the environment win). One file for the
 * API and the scripts (D101). Outside production the API then drops MYSQL_PROVISIONER_URL from its environment,
 * so nothing in the API process can reach the provisioner account (A41); in production parseEnv refuses it.
 */
export function loadDotEnv(kind: ProcessKind = 'api', file = '.env'): void {
  try {
    process.loadEnvFile(file);
  } catch {
    // File absent: the environment alone is used.
  }
  if (kind === 'api' && process.env.NODE_ENV !== 'production') delete process.env.MYSQL_PROVISIONER_URL;
}

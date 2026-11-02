// YesimClient: the only code that sends commands to Yesim (CONVENTIONS "Yesim", architecture §6.1). One endpoint,
// YESIM_URL (V1 only, D97), always POST, body { "<command>": payload }, auth ?token=. This is the read-only core
// used by the scripts; Phase 2 adds the write switch, yesim_api_logs and the per-tenant rate limiter.
import { isNoAnswer, YesimStatusError, YesimTransportError } from './errors';

/** Commands that only read. Anything else is refused here until Phase 2's write switch exists. */
export const READ_COMMANDS: ReadonlySet<string> = new Set([
  'getResellerInfo', 'listResellerAccount', 'listSponsor', 'listNetworkProfile', 'esimStatusPerAccount',
  'listPrepaidPackageTemplate', 'listDetailedLocationZone', 'listSubscriber', 'getSingleSubscriber',
  'listSubscriberPrepaidPackages', 'listResellerTariff', 'listTariffRule', 'getCustomerTariff', 'subscriberUsageOverPeriod',
]);
const WRITE_PATTERN = /^(affect|modify|delete|clean|create|move|change|set|send|push|reset|hlrSet)/;

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) =>
  Promise<{ status: number; text(): Promise<string> }>;

export interface YesimClientOptions {
  url: string;
  token: string;
  timeoutMs?: number;
  fetch?: FetchLike;
  /** YESIM_DEBUG: print each request (token masked) and Yesim's status. Off by default. */
  debug?: boolean;
  /** Where debug lines go (default: stderr). */
  log?: (line: string) => void;
}

export const REQUEST_HEADERS: Readonly<Record<string, string>> = { 'Content-Type': 'application/json' };

/**
 * The exact request body: {"<command>": <data>} and nothing else. No payload (undefined or null) is sent as {};
 * a BigInt (raw INT UNSIGNED from MySQL) is sent as a plain number when it is a safe integer, otherwise refused.
 */
export function requestBody(command: string, payload: unknown): string {
  return JSON.stringify({ [command]: payload ?? {} }, (_key, value: unknown) => {
    if (typeof value !== 'bigint') return value;
    if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
      throw new Error(`${command}: ${value} is too large to send as a JSON number`);
    }
    return Number(value);
  });
}

export class YesimClient {
  private readonly endpoint: string;
  private readonly fetchImpl: FetchLike;

  constructor(private readonly opts: YesimClientOptions) {
    if (!/^https?:\/\/[^/]+\/.+/.test(opts.url)) throw new Error('YESIM_URL must be the full endpoint, e.g. https://ocs-api.yesim.app:7443/ocs-custo/as/v1');
    if (!opts.token) throw new Error('YESIM_TOKEN is empty');
    this.endpoint = opts.url.replace(/\/+$/, '');
    this.fetchImpl = opts.fetch ?? defaultFetch;
  }

  /** Sends one read command; returns the answer under the command's key. */
  async read<T = unknown>(command: string, payload: unknown = {}): Promise<T> {
    if (!READ_COMMANDS.has(command) || WRITE_PATTERN.test(command)) {
      throw new Error(`Refusing to send "${command}": only read commands are allowed here`);
    }
    const body = requestBody(command, payload);
    const url = `${this.endpoint}?token=${encodeURIComponent(this.opts.token)}`;
    this.debug(() => [
      `POST ${this.endpoint}?token=***`,
      ...Object.entries(REQUEST_HEADERS).map(([k, v]) => `  ${k}: ${v}`),
      `  body (${Buffer.byteLength(body)} bytes): ${body}`,
    ]);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.opts.timeoutMs ?? 30_000);
    try {
      const res = await this.fetchImpl(url, { method: 'POST', headers: { ...REQUEST_HEADERS }, body, signal: controller.signal });
      const text = await res.text();
      let json: Record<string, unknown>;
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        this.debug(() => [`  <- HTTP ${res.status}, not JSON: ${text.slice(0, 2000)}`]);
        throw new YesimTransportError(command, `HTTP ${res.status}, non-JSON answer (${text.length} bytes)`, false);
      }
      const status = json.status as { code?: number; msg?: string } | undefined;
      // A success can hold activation codes and other customer data: only an error answer is printed in full.
      this.debug(() => [status?.code === 0
        ? `  <- HTTP ${res.status}, status 0 ${status.msg ?? ''} (${text.length} bytes)`
        : `  <- HTTP ${res.status}: ${this.redact(text).slice(0, 2000)}`]);
      if (status?.code !== 0) throw new YesimStatusError(command, Number(status?.code ?? -1), this.redact(String(status?.msg ?? 'no status')));
      return json[command] as T;
    } catch (err) {
      if (err instanceof YesimStatusError || err instanceof YesimTransportError) throw err;
      const e = err as Error & { cause?: { code?: string; message?: string } };
      const reason = e.name === 'AbortError' ? `timed out after ${this.opts.timeoutMs ?? 30_000} ms` : e.message;
      const cause = e.cause ? ` (${e.cause.code ?? e.cause.message})` : '';
      throw new YesimTransportError(command, this.redact(`${reason}${cause}`), isNoAnswer(err));
    } finally {
      clearTimeout(timer);
    }
  }

  private debug(lines: () => string[]): void {
    if (!this.opts.debug) return;
    const log = this.opts.log ?? ((line: string) => process.stderr.write(`${line}\n`));
    for (const line of lines()) log(`[yesim debug] ${this.redact(line)}`);
  }

  private redact(text: string): string {
    return text.split(this.opts.token).join('***').split(encodeURIComponent(this.opts.token)).join('***');
  }
}

const defaultFetch: FetchLike = (url, init) => {
  if (process.env.NODE_ENV === 'test') throw new Error('Tests must never reach Yesim: inject a fetch (CONVENTIONS "Yesim")');
  return fetch(url, init);
};

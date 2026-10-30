#!/usr/bin/env node
'use strict';

/*
 * Read-only smoke test against the configured Yesim account.
 *
 *   node scripts/yesim-smoke.js            # reads .env from the repo root if present
 *   node scripts/yesim-smoke.js --json     # machine-readable summary
 *
 * Runs ONLY these read commands and prints a short summary:
 *   getResellerInfo, listResellerAccount, esimStatusPerAccount,
 *   listPrepaidPackageTemplate, listDetailedLocationZone, listSubscriber {accountId}
 *
 * It refuses any other command, whatever YESIM_ALLOW_WRITES says. It never prints the token,
 * activation codes, LPA strings, PIN or PUK.
 *
 * Yesim only accepts calls from whitelisted IPs, which today means our VPN: connect it first. Connection
 * errors and Yesim error 9 (SRC_IP_NOT_AUTHORISED) print a hint saying so.
 *
 * Phase 0 note: this script has its own minimal fetch call because services/yesim/yesimClient.js does
 * not exist yet. In Phase 2 it is switched to yesimClient (read-only mode), so the rule "only yesimClient
 * calls Yesim" holds from then on.
 */

const fs = require('fs');
const path = require('path');

// The only commands this script may ever send. Frozen; no write command can be added at runtime.
const READ_ONLY_COMMANDS = Object.freeze(new Set([
  'getResellerInfo',
  'listResellerAccount',
  'esimStatusPerAccount',
  'listPrepaidPackageTemplate',
  'listDetailedLocationZone',
  'listSubscriber',
]));

// Same prefixes the real client treats as writes. A second, independent guard.
const WRITE_PATTERN = /^(affect|modify|delete|clean|create|move|change|set|send|push|reset|hlrSet)/;

const BYTES_PER_MB = 1024 * 1024;

function loadEnv() {
  const envPath = path.join(__dirname, '..', '.env');
  if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envPath); // does not override variables already set in the shell
  }
}

function readConfig() {
  // Same names as .env, npm run postman:env and YesimClient: src/config/yesim-env.json (D96).
  const required = require('../src/config/yesim-env.json').settings.filter((s) => s.required).map((s) => s.env);
  const missing = required.filter((k) => !process.env[k] || /^<.*>$/.test(process.env[k]));
  if (missing.length) {
    throw new Error(`Missing env: ${missing.join(', ')}`);
  }
  const accountId = Number(process.env.YESIM_ACCOUNT_ID);
  if (!Number.isInteger(accountId) || accountId <= 0) {
    throw new Error('YESIM_ACCOUNT_ID must be a positive integer');
  }
  return {
    baseUrl: process.env.YESIM_BASE_URL.replace(/\/+$/, ''),
    path: process.env.YESIM_PATH.startsWith('/') ? process.env.YESIM_PATH : `/${process.env.YESIM_PATH}`,
    token: process.env.YESIM_TOKEN,
    accountId,
    resellerId: process.env.YESIM_RESELLER_ID ? Number(process.env.YESIM_RESELLER_ID) : null,
    label: process.env.YESIM_ACCOUNT_LABEL || '(unlabelled)',
    timeoutMs: Number(process.env.YESIM_TIMEOUT_MS) || 30000,
  };
}

function redact(text, token) {
  return token ? String(text).split(token).join('***') : String(text);
}

const VPN_HINT = 'check the VPN connection / whitelisted IP';

// Errors that mean we never got an answer from Yesim: usually the VPN is down or our IP isn't whitelisted.
const CONNECTION_ERROR_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH',
  'EPIPE', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET',
]);

// Extra advice for the codes we are most likely to hit on first contact.
const STATUS_HINTS = {
  1: 'command name or URL path is wrong; check YESIM_PATH',
  8: 'ask Yesim to enable API access for this reseller',
  9: VPN_HINT, // SRC_IP_NOT_AUTHORISED
  10: 'check YESIM_RESELLER_ID',
  11: 'the account/reseller ID is not visible to this token; check YESIM_ACCOUNT_ID',
};

async function callRead(cfg, command, payload) {
  if (!READ_ONLY_COMMANDS.has(command) || WRITE_PATTERN.test(command)) {
    throw new Error(`Refusing to send "${command}": this script only runs read commands`);
  }
  const url = `${cfg.baseUrl}${cfg.path}?token=${encodeURIComponent(cfg.token)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ [command]: payload }),
      signal: controller.signal,
    });
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`HTTP ${res.status}, non-JSON body (${text.length} bytes)`);
    }
    const code = json && json.status ? json.status.code : undefined;
    if (code !== 0) {
      const msg = json && json.status ? json.status.msg : 'no status';
      const hint = STATUS_HINTS[code] ? ` (${STATUS_HINTS[code]})` : '';
      throw new Error(`Yesim code ${code}: ${msg}${hint}`);
    }
    return { data: json[command], ms: Date.now() - started };
  } catch (err) {
    const cause = err.cause ? ` (${err.cause.code || err.cause.message})` : '';
    const reason = err.name === 'AbortError' ? `timed out after ${cfg.timeoutMs} ms` : err.message;
    const noAnswer = err.name === 'AbortError'
      || (err.cause && CONNECTION_ERROR_CODES.has(err.cause.code))
      || err.message === 'fetch failed';
    const hint = noAnswer ? ` - ${VPN_HINT}` : '';
    throw new Error(redact(`${reason}${cause}${hint}`, cfg.token));
  } finally {
    clearTimeout(timer);
  }
}

// Yesim returns balances as numbers or as strings like "8870,59".
function toNumber(value) {
  if (value === null || value === undefined) return null;
  const n = Number(String(value).replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  return value === null || value === undefined ? [] : [value];
}

const steps = [
  {
    command: 'getResellerInfo',
    payload: () => ({}),
    summarise: (d, ctx) => {
      if (d && d.id && !ctx.resellerId) ctx.resellerId = d.id;
      return {
        resellerId: d && d.id,
        name: d && d.name,
        parentId: d && d.parentId,
        balance: toNumber(d && d.balance),
      };
    },
  },
  {
    command: 'listResellerAccount',
    payload: () => ({}),
    summarise: (d, ctx) => {
      const accounts = asArray(d && d.reseller).flatMap((r) =>
        asArray(r.account).map((a) => ({ resellerId: r.id, id: a.id, name: a.name, balance: toNumber(a.balance) })));
      const configured = accounts.find((a) => a.id === ctx.accountId);
      return {
        accountCount: accounts.length,
        configuredAccountFound: Boolean(configured),
        configuredAccount: configured || null,
      };
    },
  },
  {
    command: 'esimStatusPerAccount',
    payload: (ctx) => ({ accountId: ctx.accountId }),
    summarise: (d) => {
      const counts = {};
      for (const account of asArray(d && d.account)) {
        for (const sponsor of asArray(account.sponsor)) {
          for (const s of asArray(sponsor.esim && sponsor.esim.status)) {
            counts[s.statusStr] = (counts[s.statusStr] || 0) + (Number(s.count) || 0);
          }
        }
      }
      return { esimCountsByStatus: counts };
    },
  },
  {
    command: 'listPrepaidPackageTemplate',
    payload: () => ({}),
    summarise: (d) => {
      const templates = asArray(d && d.template);
      const live = templates.filter((t) => !t.deleted);
      const smallest = live
        .filter((t) => Number(t.databyte) > 0)
        .sort((a, b) => Number(a.databyte) - Number(b.databyte) || Number(a.perioddays) - Number(b.perioddays))
        .slice(0, 5)
        .map((t) => ({
          templateId: t.prepaidpackagetemplateid,
          name: t.prepaidpackagetemplatename,
          dataMB: Math.round((Number(t.databyte) / BYTES_PER_MB) * 10) / 10,
          days: t.perioddays,
          zone: t.rdbLocationZones && t.rdbLocationZones.locationzonename,
          cost: toNumber(t.cost),
        }));
      return { templateCount: templates.length, notDeleted: live.length, smallestFive: smallest };
    },
  },
  {
    command: 'listDetailedLocationZone',
    payload: (ctx) => {
      if (!ctx.resellerId) throw new Error('No reseller ID (set YESIM_RESELLER_ID or let getResellerInfo succeed)');
      return ctx.resellerId; // this command takes a plain number
    },
    summarise: (d) => {
      const zones = asArray(d);
      const countries = new Set();
      for (const z of zones) for (const op of asArray(z.operators)) if (op.countryIso2) countries.add(op.countryIso2);
      return { zoneCount: zones.length, distinctCountries: countries.size };
    },
  },
  {
    command: 'listSubscriber',
    payload: (ctx) => ({ accountId: ctx.accountId }),
    summarise: (d) => {
      const subs = asArray(d && d.subscriberList);
      const bySimStatus = {};
      for (const s of subs) {
        const status = (s.sim && s.sim.status) || 'UNKNOWN';
        bySimStatus[status] = (bySimStatus[status] || 0) + 1;
      }
      return { subscriberCount: subs.length, bySimStatus };
    },
  },
];

async function main() {
  if (process.env.NODE_ENV === 'test') {
    throw new Error('Refusing to run with NODE_ENV=test: tests must never reach Yesim');
  }
  const asJson = process.argv.includes('--json');
  loadEnv();
  const cfg = readConfig();
  const ctx = { accountId: cfg.accountId, resellerId: cfg.resellerId };
  const results = [];

  for (const step of steps) {
    try {
      const { data, ms } = await callRead(cfg, step.command, step.payload(ctx));
      results.push({ command: step.command, ok: true, ms, summary: step.summarise(data, ctx) });
    } catch (err) {
      results.push({ command: step.command, ok: false, error: err.message });
    }
  }

  const failed = results.filter((r) => !r.ok).length;
  if (asJson) {
    console.log(JSON.stringify({ account: cfg.label, accountId: cfg.accountId, results }, null, 2));
  } else {
    console.log(`Yesim smoke test - account "${cfg.label}" (#${cfg.accountId}) at ${cfg.baseUrl}${cfg.path}`);
    console.log('Read-only. No write command can be sent by this script.\n');
    for (const r of results) {
      if (r.ok) {
        console.log(`  OK    ${r.command.padEnd(28)} ${String(r.ms).padStart(6)} ms  ${JSON.stringify(r.summary)}`);
      } else {
        console.log(`  FAIL  ${r.command.padEnd(28)}            ${r.error}`);
      }
    }
    console.log(`\n${results.length - failed}/${results.length} commands succeeded.`);
  }
  process.exitCode = failed ? 1 : 0;
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`yesim-smoke: ${err.message}`);
    process.exitCode = 2;
  });
}

module.exports = { callRead, READ_ONLY_COMMANDS };

#!/usr/bin/env node
'use strict';

/*
 * npm run postman:env [-- --without-token] [--env-file <path>] [--out <dir>]
 *
 * Writes local Postman environments from the local .env (D96), into postman/local/ (git-ignored):
 *   - Yesim_test_account.local.postman_environment.json: YESIM_URL -> yesimUrl and YESIM_TOKEN -> yesimToken, as
 *     defined in src/config/yesim-env.json (token as type "secret"; --without-token leaves it empty). Every ID is a
 *     collection variable filled by the collection's "0 Start here" folder (D98).
 *   - esim-platform.local.postman_environment.json: baseUrl, origin, username for our own API. Never passwords.
 * Prints variable names only, never values.
 */

const fs = require('fs');
const path = require('path');
const { parseEnv } = require('util');

const root = path.join(__dirname, '..');
function option(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const envFile = path.resolve(option('--env-file') ?? path.join(root, '.env'));
const outDir = path.resolve(option('--out') ?? path.join(root, 'postman', 'local'));
const settings = require('../src/config/yesim-env.json').settings;

function readEnv() {
  if (!fs.existsSync(envFile)) throw new Error('No .env found: cp .env.example .env and fill in section 0 (Yesim test account)');
  return parseEnv(fs.readFileSync(envFile, 'utf8'));
}

/** Placeholders like <API token from Yesim> count as empty. */
function clean(value) {
  if (value === undefined) return '';
  const v = String(value).trim();
  return /^<.*>$/.test(v) ? '' : v;
}

function readJson(file) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

function write(file, env) {
  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${JSON.stringify(env, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

function yesimEnvironment(env, withToken) {
  const template = readJson(path.join(root, 'postman', 'yesim', 'Yesim_test_account.postman_environment.json'));
  const file = path.join(outDir, 'Yesim_test_account.local.postman_environment.json');
  const previous = new Map((readJson(file)?.values ?? []).map((v) => [v.key, v.value]));
  const mapped = new Map(settings.filter((s) => s.postman).map((s) => [s.postman, s]));
  const filled = [];
  const missing = [];
  const values = template.values.map((v) => {
    const setting = mapped.get(v.key);
    if (!setting) return { ...v, value: previous.get(v.key) ?? '' };
    const value = setting.secret && !withToken ? '' : clean(env[setting.env]);
    (value ? filled : missing).push(`${v.key} <- ${setting.env}`);
    return { key: v.key, value, type: setting.secret ? 'secret' : 'default', enabled: true };
  });
  write(file, { id: 'b7d0e7a4-5d0c-4f3e-8f51-6a2b1c9e7d10', name: 'Yesim test account (local)', values, _postman_variable_scope: 'environment' });
  return { file, filled, missing };
}

function backendEnvironment(env) {
  const template = path.join(root, 'postman', 'esim-platform.postman_environment.json');
  if (!fs.existsSync(template)) return null;
  const file = path.join(outDir, 'esim-platform.local.postman_environment.json');
  const port = clean(env.PORT) || '4000';
  const origin = (clean(env.CORS_ORIGINS) || 'http://localhost:3000').split(',')[0].trim();
  const values = [
    { key: 'baseUrl', value: `http://localhost:${port}`, type: 'default', enabled: true },
    { key: 'origin', value: origin, type: 'default', enabled: true },
    { key: 'username', value: clean(env.SEED_ADMIN_USERNAME) || 'admin', type: 'default', enabled: true },
    { key: 'password', value: '', type: 'secret', enabled: true },
    { key: 'totpCode', value: '', type: 'default', enabled: true },
  ];
  write(file, { id: 'c2a9f1e8-0b4d-4a6c-9e3f-5d7b8a1c2e40', name: 'eSIM Platform (local)', values, _postman_variable_scope: 'environment' });
  return file;
}

function main() {
  const withToken = !process.argv.includes('--without-token');
  const env = readEnv();
  const yesim = yesimEnvironment(env, withToken);
  const backend = backendEnvironment(env);
  const rel = (f) => path.relative(process.cwd(), f);
  console.log(`Wrote ${rel(yesim.file)}`);
  console.log(`  filled:  ${yesim.filled.join(', ') || 'none'}`);
  console.log(`  empty:   ${yesim.missing.join(', ') || 'none'}${withToken ? '' : ' (token left out: --without-token)'}`);
  if (backend) console.log(`Wrote ${rel(backend)} (baseUrl, origin, username; password stays empty)`);
  console.log('\nImport the file(s) in Postman. Keep the token only in the "Current value" column; clear its "Initial value"');
  console.log('(initial values sync to Postman\'s cloud). Connect the VPN before any Yesim request.');
}

try {
  main();
} catch (err) {
  console.error(`postman:env: ${err.message}`);
  process.exitCode = 1;
}

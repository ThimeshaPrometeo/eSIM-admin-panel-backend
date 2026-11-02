#!/usr/bin/env node
'use strict';

/*
 * npm run postman:env [-- --without-token] [--env-file <path>] [--out <dir>] [--root <repo dir>]
 *
 * Writes the one local Postman environment, postman/local/esim.local.postman_environment.json (git-ignored), from
 * the local .env (D96, D100). Both collections use it:
 *   - our backend: baseUrl, origin, username. Never passwords.
 *   - Yesim: YESIM_URL -> yesimUrl and YESIM_TOKEN -> yesimToken, as defined in src/config/yesim-env.json (token as
 *     type "secret"; --without-token leaves it empty). Every Yesim ID is a collection variable filled by
 *     "0 Start here" (D98).
 * It keeps the template's id and name, so importing it replaces the template in Postman instead of adding a copy.
 * Prints variable names only, never values.
 */

const fs = require('fs');
const path = require('path');
const { parseEnv } = require('util');

function option(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
// Where the committed Postman templates are read from (tests point this at a temporary copy).
const root = path.resolve(option('--root') ?? path.join(__dirname, '..'));
const envFile = path.resolve(option('--env-file') ?? path.join(root, '.env'));
const outDir = path.resolve(option('--out') ?? path.join(root, 'postman', 'local'));
const settings = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'config', 'yesim-env.json'), 'utf8')).settings;

function readEnv() {
  if (!fs.existsSync(envFile)) throw new Error('No .env found: cp .env.example .env and fill in YESIM_URL and YESIM_TOKEN');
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

/** Values for our backend, derived from .env (never passwords). */
function backendValues(env) {
  const port = clean(env.PORT) || '4000';
  return {
    baseUrl: `http://localhost:${port}`,
    origin: (clean(env.APP_ORIGIN) || 'http://localhost:3000').replace(/\/+$/, ''),
    username: clean(env.SEED_ADMIN_USERNAME) || 'admin',
    password: '',
    totpCode: '',
  };
}

function environment(env, withToken) {
  const template = readJson(path.join(root, 'postman', 'esim.postman_environment.json'));
  const file = path.join(outDir, 'esim.local.postman_environment.json');
  const previous = new Map((readJson(file)?.values ?? []).map((v) => [v.key, v.value]));
  const yesim = new Map(settings.filter((s) => s.postman).map((s) => [s.postman, s]));
  const backend = backendValues(env);
  const filled = [];
  const missing = [];
  const values = template.values.map((v) => {
    const setting = yesim.get(v.key);
    if (setting) {
      const value = setting.secret && !withToken ? '' : clean(env[setting.env]);
      (value ? filled : missing).push(`${v.key} <- ${setting.env}`);
      return { key: v.key, value, type: setting.secret ? 'secret' : 'default', enabled: true };
    }
    if (v.key in backend) return { ...v, value: backend[v.key] };
    return { ...v, value: previous.get(v.key) ?? '' };
  });
  write(file, { id: template.id, name: template.name, values, _postman_variable_scope: 'environment' });
  return { file, name: template.name, filled, missing };
}

function main() {
  const withToken = !process.argv.includes('--without-token');
  const result = environment(readEnv(), withToken);
  console.log(`Wrote ${path.relative(process.cwd(), result.file)}  ->  environment "${result.name}"`);
  console.log('  our backend: baseUrl, origin, username (password stays empty)');
  console.log(`  Yesim filled: ${result.filled.join(', ') || 'none'}`);
  console.log(`  Yesim empty:  ${result.missing.join(', ') || 'none'}${withToken ? '' : ' (token left out: --without-token)'}`);
  console.log('\nImport it in Postman. Keep the token and password only in the "Current value" column; clear their "Initial value"');
  console.log('(initial values sync to Postman\'s cloud). Yesim requests work only from the office network.');
}

try {
  main();
} catch (err) {
  console.error(`postman:env: ${err.message}`);
  process.exitCode = 1;
}

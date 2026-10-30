import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type PostmanEnv = { values: Array<{ key: string; value: string; type: string }> };

describe('npm run postman:env', () => {
  let dir: string;
  const run = (...args: string[]) => execFileSync(process.execPath, [path.join(__dirname, 'postman-env.js'), '--env-file', path.join(dir, '.env'), '--out', path.join(dir, 'out'), ...args], { encoding: 'utf8' });
  const read = (name: string) => JSON.parse(fs.readFileSync(path.join(dir, 'out', name), 'utf8')) as PostmanEnv;
  const value = (env: PostmanEnv, key: string) => env.values.find((v) => v.key === key);

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postman-env-'));
    fs.writeFileSync(path.join(dir, '.env'), [
      'YESIM_BASE_URL=https://ocs.example.test:7443', 'YESIM_PATH=/ocs-custo/as/v1', 'YESIM_V2_PATH=<v2 path from Yesim>',
      'YESIM_TOKEN=fake-token-for-test   # secret', 'YESIM_RESELLER_ID=11', 'YESIM_ACCOUNT_ID=22', 'YESIM_SPONSOR_ID=33',
      'YESIM_NETWORK_PROFILE_ID=587', 'PORT=4100', 'CORS_ORIGINS=http://localhost:3000,http://other.test', 'SEED_ADMIN_USERNAME=boss',
      'SEED_ADMIN_PASSWORD=never-exported',
    ].join('\n'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('maps the Yesim settings, token as secret, placeholders as empty, and never prints values', () => {
    const out = run();
    expect(out).not.toContain('fake-token-for-test');
    expect(out).not.toContain('ocs.example.test');
    const env = read('Yesim_test_account.local.postman_environment.json');
    expect(value(env, 'yesimBaseUrl')?.value).toBe('https://ocs.example.test:7443');
    expect(value(env, 'yesimToken')).toEqual({ key: 'yesimToken', value: 'fake-token-for-test', type: 'secret', enabled: true });
    expect(value(env, 'yesimV2Path')?.value).toBe('');
    expect(value(env, 'resellerId')?.value).toBe('11');
    expect(value(env, 'accountId')?.value).toBe('22');
    expect(value(env, 'sponsorId')?.value).toBe('33');
    expect(value(env, 'networkProfileId')?.value).toBe('587');
    expect(value(env, 'iccid')?.value).toBe('');
    expect((fs.statSync(path.join(dir, 'out', 'Yesim_test_account.local.postman_environment.json')).mode & 0o777).toString(8)).toBe('600');
  });

  it('keeps values of the other variables between runs, and --without-token leaves the token out', () => {
    run();
    const file = path.join(dir, 'out', 'Yesim_test_account.local.postman_environment.json');
    const env = read('Yesim_test_account.local.postman_environment.json');
    value(env, 'iccid')!.value = '8900000000000000001';
    fs.writeFileSync(file, JSON.stringify(env));
    run('--without-token');
    const again = read('Yesim_test_account.local.postman_environment.json');
    expect(value(again, 'iccid')?.value).toBe('8900000000000000001');
    expect(value(again, 'yesimToken')?.value).toBe('');
  });

  it('writes the backend environment without any password', () => {
    run();
    const env = read('esim-platform.local.postman_environment.json');
    expect(Object.fromEntries(env.values.map((v) => [v.key, v.value]))).toEqual({
      baseUrl: 'http://localhost:4100', origin: 'http://localhost:3000', username: 'boss', password: '', totpCode: '',
    });
    expect(JSON.stringify(env)).not.toContain('never-exported');
  });
});

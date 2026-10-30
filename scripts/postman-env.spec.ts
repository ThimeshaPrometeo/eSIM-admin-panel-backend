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
      'YESIM_URL=https://ocs.example.test:7443/ocs-custo/as/v1', 'YESIM_TOKEN=fake-token-for-test   # secret', 'PORT=4100', 'CORS_ORIGINS=http://localhost:3000,http://other.test', 'SEED_ADMIN_USERNAME=boss',
      'SEED_ADMIN_PASSWORD=never-exported',
    ].join('\n'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('maps exactly YESIM_URL and YESIM_TOKEN (token as secret) and never prints values', () => {
    const out = run();
    expect(out).not.toContain('fake-token-for-test');
    expect(out).not.toContain('ocs.example.test');
    const env = read('Yesim_test_account.local.postman_environment.json');
    expect(env.values).toEqual([
      { key: 'yesimUrl', value: 'https://ocs.example.test:7443/ocs-custo/as/v1', type: 'default', enabled: true },
      { key: 'yesimToken', value: 'fake-token-for-test', type: 'secret', enabled: true },
    ]);
    expect((fs.statSync(path.join(dir, 'out', 'Yesim_test_account.local.postman_environment.json')).mode & 0o777).toString(8)).toBe('600');
  });

  it('--without-token leaves the token out; placeholders count as empty', () => {
    run('--without-token');
    expect(value(read('Yesim_test_account.local.postman_environment.json'), 'yesimToken')?.value).toBe('');
    fs.writeFileSync(path.join(dir, '.env'), 'YESIM_URL=<full endpoint>\nYESIM_TOKEN=<API token from Yesim>\n');
    run();
    const env = read('Yesim_test_account.local.postman_environment.json');
    expect(env.values.map((v) => v.value)).toEqual(['', '']);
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

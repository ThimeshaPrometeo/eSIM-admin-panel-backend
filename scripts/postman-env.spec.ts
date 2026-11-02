import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type PostmanEnv = { id: string; name: string; values: Array<{ key: string; value: string; type: string }> };

describe('npm run postman:env', () => {
  let dir: string;
  const FILE = 'esim.local.postman_environment.json';
  const run = (...args: string[]) => execFileSync(process.execPath, [path.join(__dirname, 'postman-env.js'), '--root', dir, '--env-file', path.join(dir, '.env'), '--out', path.join(dir, 'out'), ...args], { encoding: 'utf8' });
  const read = (name: string) => JSON.parse(fs.readFileSync(path.join(dir, 'out', name), 'utf8')) as PostmanEnv;
  const value = (env: PostmanEnv, key: string) => env.values.find((v) => v.key === key);

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postman-env-'));
    // Templates as the repository defines them, independent of what's currently in postman/.
    fs.mkdirSync(path.join(dir, 'postman'), { recursive: true });
    const keys = ['baseUrl', 'origin', 'username', 'password', 'totpCode', 'yesimUrl', 'yesimToken'];
    const values = keys.map((key) => ({ key, value: '', type: 'default', enabled: true }));
    fs.writeFileSync(path.join(dir, 'postman', 'esim.postman_environment.json'), JSON.stringify({ id: 'env-id', name: 'eSIM local + Yesim test account', values }));
    fs.writeFileSync(path.join(dir, '.env'), [
      'YESIM_URL=https://ocs.example.test:7443/ocs-custo/as/v1', 'YESIM_TOKEN=fake-token-for-test   # secret', 'PORT=4100', 'APP_ORIGIN=http://localhost:3000', 'SEED_ADMIN_USERNAME=boss',
      'SEED_ADMIN_PASSWORD=never-exported',
    ].join('\n'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('maps exactly YESIM_URL and YESIM_TOKEN (token as secret) and never prints values', () => {
    const out = run();
    expect(out).not.toContain('fake-token-for-test');
    expect(out).not.toContain('ocs.example.test');
    const env = read(FILE);
    expect(env.values.slice(-2)).toEqual([
      { key: 'yesimUrl', value: 'https://ocs.example.test:7443/ocs-custo/as/v1', type: 'default', enabled: true },
      { key: 'yesimToken', value: 'fake-token-for-test', type: 'secret', enabled: true },
    ]);
    expect((fs.statSync(path.join(dir, 'out', FILE)).mode & 0o777).toString(8)).toBe('600');
  });

  it('--without-token leaves the token out; placeholders count as empty', () => {
    run('--without-token');
    expect(value(read(FILE), 'yesimToken')?.value).toBe('');
    fs.writeFileSync(path.join(dir, '.env'), 'YESIM_URL=<full endpoint>\nYESIM_TOKEN=<API token from Yesim>\n');
    run();
    const env = read(FILE);
    expect(env.values.slice(-2).map((v) => v.value)).toEqual(['', '']);
  });

  it('puts our backend values in the same environment, without any password', () => {
    run('--without-token');
    const env = read(FILE);
    expect(Object.fromEntries(env.values.map((v) => [v.key, v.value]))).toEqual({
      baseUrl: 'http://localhost:4100', origin: 'http://localhost:3000', username: 'boss', password: '', totpCode: '',
      yesimUrl: 'https://ocs.example.test:7443/ocs-custo/as/v1', yesimToken: '',
    });
    expect(JSON.stringify(env)).not.toContain('never-exported');
  });

  it("writes one environment with the template's id and name", () => {
    run();
    expect(fs.readdirSync(path.join(dir, 'out'))).toEqual([FILE]);
    const { id, name } = read(FILE);
    expect({ id, name }).toEqual({ id: 'env-id', name: 'eSIM local + Yesim test account' });
  });

});

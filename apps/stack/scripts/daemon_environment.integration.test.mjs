import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createStartableRuntimeSnapshotFixture, runNode, waitForHealth } from './testkit/runtime_snapshot_start_testkit.mjs';
import { MARKED_ENVIRONMENT_VALUE, readMarkedEnvironments } from './testkit/core/marked_environment.mjs';
import { resolveStackCredentialPaths } from './utils/auth/credentials_paths.mjs';
import { buildStackStableScopeId } from './utils/auth/stable_scope_id.mjs';

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));

const SERVER_SETTINGS = [
  'DATABASE_URL', 'DIRECT_URL', 'REDIS_URL', 'HANDY_MASTER_SECRET',
  'HAPPIER_SERVER_AUTH_KEYRING', 'HAPPIER_SERVER_STORAGE_KEYRING',
  'S3_HOST', 'S3_BUCKET', 'S3_ACCESS_KEY', 'S3_SECRET_KEY',
  'VOICE_BRIDGE_INTERNAL_SECRET', 'VOICE_BRIDGE_SIGNING_SECRET',
  'HAPPIER_AUTH_EMAIL_SMTP_HOST', 'HAPPIER_AUTH_EMAIL_SMTP_USERNAME', 'HAPPIER_AUTH_EMAIL_SMTP_PASSWORD',
  'GITHUB_CLIENT_SECRET', 'POLAR_ACCESS_TOKEN', 'HAPPIER_SENTRY_DSN',
  'HAPPIER_STACK_PG_PASSWORD', 'HAPPIER_STACK_HANDY_MASTER_SECRET_FILE',
  'COMPANY_SIGN_IN_VALUE',
];
// What a person's Agents and the daemon itself rely on.
const DAEMON_SETTINGS = ['ANTHROPIC_API_KEY', 'AWS_REGION', 'HAPPIER_GITHUB_REPO', 'HAPPIER_FEATURE_FIXTURE__ENABLED'];

test('every daemon the Stack starts gets its own settings while the Server keeps the Server settings', {
  skip: process.platform === 'win32', timeout: 240_000,
}, async t => {
  const fixture = await createStartableRuntimeSnapshotFixture(t, { stackName: 'runtime-daemon-environment' });
  const capturePath = join(fixture.root, 'marked-environments.jsonl');
  const value = name => name.endsWith('DATABASE_URL') || name === 'DIRECT_URL'
    ? `file:${join(fixture.stackDir, `${MARKED_ENVIRONMENT_VALUE}.sqlite`)}` : MARKED_ENVIRONMENT_VALUE;
  const providersPath = join(fixture.root, 'auth-providers.json');
  await writeFile(providersPath, JSON.stringify([{ id: 'company', clientSecretEnv: 'COMPANY_SIGN_IN_VALUE' }]));
  await appendFile(join(fixture.stackDir, 'env'), [
    `AUTH_PROVIDERS_CONFIG_PATH=${providersPath}`,
    `HAPPIER_TEST_MARKED_ENV_CAPTURE_PATH=${capturePath}`,
    ...[...SERVER_SETTINGS, ...DAEMON_SETTINGS].map(name => `${name}=${value(name)}`), '',
  ].join('\n'));

  const identity = 'account-b';
  const identityHome = join(fixture.stackDir, 'cli-identities', identity);
  const credentials = resolveStackCredentialPaths({ cliHomeDir: identityHome, serverUrl: fixture.baseUrl,
    env: { HAPPIER_ACTIVE_SERVER_ID: buildStackStableScopeId({ stackName: fixture.stackName, cliIdentity: identity }) } });
  for (const path of [credentials.serverScopedPath, credentials.hostPortServerScopedPath, credentials.urlHashServerScopedPath]) {
    if (!path) continue;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, 'fixture-credential\n');
  }
  await writeFile(join(identityHome, 'settings.json'), `${JSON.stringify({ machineId: 'fixture-identity-machine' })}\n`);

  const env = { ...fixture.env, HAPPIER_STACK_CLI_ROOT_DISABLE: '1' };
  const hstack = async (...args) => {
    const result = await runNode([join(rootDir, 'bin', 'hstack.mjs'), ...args], { cwd: rootDir, env });
    assert.equal(result.code, 0, `${args.join(' ')}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  };
  const start = ['stack', 'start', fixture.stackName, '--background', '--runtime', '--no-browser'];
  t.after(() => runNode([join(rootDir, 'bin', 'hstack.mjs'), 'stack', 'stop', fixture.stackName, '--yes'], { cwd: rootDir, env }));

  await hstack(...start);
  await waitForHealth(fixture.baseUrl);
  await hstack('stack', 'daemon', fixture.stackName, 'start', '--runtime', `--identity=${identity}`, '--json');
  await hstack('stack', 'daemon', fixture.stackName, 'restart', '--runtime', '--json');
  await hstack(...start, '--restart');
  await waitForHealth(fixture.baseUrl);
  await hstack('stack', 'happier', fixture.stackName, '--', 'daemon', 'start');

  const records = readMarkedEnvironments(capturePath);
  const servers = records.filter(record => record.role === 'server');
  const cli = records.filter(record => record.role === 'cli');
  const daemonStarts = cli.filter(record => record.args[0] === 'daemon' && record.args[1] === 'start');
  assert.equal(servers.length, 2);
  assert.ok(daemonStarts.filter(record => record.home === fixture.cliHomeDir).length >= 4, 'start, restart, Stack restart and direct command');
  assert.ok(daemonStarts.some(record => record.home === identityHome), 'the named identity');
  for (const server of servers) {
    assert.deepEqual(SERVER_SETTINGS.filter(name => !server.names.includes(name)), []);
  }
  for (const { args, names } of cli) {
    assert.deepEqual(SERVER_SETTINGS.filter(name => names.includes(name)), [], args.join(' '));
    assert.deepEqual(DAEMON_SETTINGS.filter(name => !names.includes(name)), [], args.join(' '));
  }
});

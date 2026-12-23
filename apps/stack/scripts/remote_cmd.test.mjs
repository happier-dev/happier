import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runRemoteDaemonSetupWithDeps, runRemoteServerSetupWithDeps } from './remote_cmd.mjs';

test('remote daemon setup delegates to happier machine setup with relay targeting and user service defaults', async () => {
  const invocations = [];

  await runRemoteDaemonSetupWithDeps(
    ['daemon', 'setup', '--ssh', 'dev@example.test', '--ssh-config-file', '/tmp/lima-ssh.config', '--server-url', 'https://relay.example.test', '--webapp-url', 'https://app.example.test', '--json'],
    {
      runLocalMachineBootstrap: async (params) => {
        invocations.push(params);
      },
    },
  );

  assert.equal(invocations.length, 1);
  assert.deepEqual(invocations[0].args, [
    'machine',
    'setup',
    '--ssh',
    'dev@example.test',
    '--service-mode=user',
    '--ssh-config-file=/tmp/lima-ssh.config',
    '--server-url=https://relay.example.test',
    '--webapp-url=https://app.example.test',
    '--json',
  ]);
});

test('remote daemon setup forwards service none and release channel flags to happier machine setup', async () => {
  const invocations = [];

  await runRemoteDaemonSetupWithDeps(
    ['daemon', 'setup', '--ssh', 'dev@example.test', '--ssh-config-file=/tmp/lima-ssh.config', '--service', 'none', '--preview'],
    {
      runLocalMachineBootstrap: async (params) => {
        invocations.push(params);
      },
    },
  );

  assert.equal(invocations.length, 1);
  assert.deepEqual(invocations[0].args, [
    'machine',
    'setup',
    '--ssh',
    'dev@example.test',
    '--channel=preview',
    '--service-mode=none',
    '--ssh-config-file=/tmp/lima-ssh.config',
  ]);
});

test('remote daemon setup forwards --yes to happier machine setup for non-interactive prompts', async () => {
  const invocations = [];

  await runRemoteDaemonSetupWithDeps(
    ['daemon', 'setup', '--ssh', 'dev@example.test', '--yes', '--json'],
    {
      runLocalMachineBootstrap: async (params) => {
        invocations.push(params);
      },
    },
  );

  assert.equal(invocations.length, 1);
  assert.deepEqual(invocations[0].args, [
    'machine',
    'setup',
    '--ssh',
    'dev@example.test',
    '--service-mode=user',
    '--yes',
    '--json',
  ]);
});

test('remote daemon setup rejects --known-hosts-path when daemon setup does not forward it', async () => {
  await assert.rejects(
    runRemoteDaemonSetupWithDeps(
      ['daemon', 'setup', '--ssh', 'dev@example.test', '--known-hosts-path', '/tmp/lima-known_hosts'],
      {
        runLocalMachineBootstrap: async () => {},
      },
    ),
    /known-hosts-path/i,
  );
});

test('remote server setup forwards ssh trust flags to happier relay host install', async () => {
  const invocations = [];

  await runRemoteServerSetupWithDeps(
    [
      'server',
      'setup',
      '--ssh',
      'dev@example.test',
      '--ssh-config-file',
      '/tmp/lima-ssh.config',
      '--known-hosts-path',
      '/tmp/lima-known_hosts',
      '--mode',
      'system',
      '--server-binary',
      '/tmp/happier-server',
      '--env',
      'HAPPIER_DB_PROVIDER=postgres',
      '--json',
    ],
    {
      runRelayHostInstall: async (params) => {
        invocations.push(params);
      },
    },
  );

  assert.equal(invocations.length, 1);
  assert.deepEqual(invocations[0].args, [
    'relay',
    'host',
    'install',
    '--ssh',
    'dev@example.test',
    '--channel=stable',
    '--mode=system',
    '--ssh-config-file=/tmp/lima-ssh.config',
    '--known-hosts-path=/tmp/lima-known_hosts',
    '--server-binary',
    '/tmp/happier-server',
    '--env',
    'HAPPIER_DB_PROVIDER=postgres',
    '--json',
  ]);
});

test('remote daemon setup leaves out Server settings when the compiled packages are out of date', {
  skip: process.platform === 'win32',
}, t => {
  const root = mkdtempSync(join(tmpdir(), 'happier-remote-stale-packages-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const capturePath = join(root, 'names.json');
  writeFileSync(join(root, 'happier'), `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify(Object.keys(process.env)));\n`, { mode: 0o755 });
  // Compiled files of these two packages come from an old build: the registry it had, and no newer exports.
  writeFileSync(join(root, 'stale-packages.mjs'), `
    import { registerHooks } from 'node:module';
    import { readFileSync } from 'node:fs';
    registerHooks({ resolve(specifier, context, next) {
      const [, name, subpath] = /^@happier-dev\\/(cli-common|protocol)\\/(.+)$/.exec(specifier) ?? [];
      if (!name) return next(specifier, context);
      const exported = JSON.parse(readFileSync(new URL(name + '/package.json', ${JSON.stringify(new URL('../../../packages/', import.meta.url).href)}), 'utf8')).exports;
      const target = (exported['./' + subpath] ?? exported['./*']).default;
      if (!target.startsWith('./dist/')) return next(specifier, context);
      const source = subpath === 'serverConfig/registry' ? "export const SERVER_CONFIG = { DATABASE_URL: { key: 'DATABASE_URL' } };" : 'export {};';
      return { url: 'data:text/javascript,' + encodeURIComponent(source), format: 'module', shortCircuit: true };
    } });`);
  const result = spawnSync(process.execPath, [
    '--conditions=happier-source', '--import', fileURLToPath(new URL('../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url)),
    '--import', join(root, 'stale-packages.mjs'),
    fileURLToPath(new URL('./remote_cmd.mjs', import.meta.url)), 'daemon', 'setup', '--ssh', 'dev@example.test',
  ], { encoding: 'utf8', env: { ...process.env, PATH: `${root}${delimiter}${process.env.PATH}`, DATABASE_URL: 'fixture', OPENAI_API_KEY: 'fixture' } });
  assert.equal(result.status, 0, result.stderr);
  const names = JSON.parse(readFileSync(capturePath, 'utf8'));
  assert.deepEqual(['DATABASE_URL', 'OPENAI_API_KEY'].filter(name => names.includes(name)), ['OPENAI_API_KEY']);
});

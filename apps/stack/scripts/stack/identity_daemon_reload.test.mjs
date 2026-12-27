import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  readRunningStackIdentityDaemons,
  restartStackIdentityDaemons,
} from './identity_daemon_reload.mjs';

test('reload captures and restarts exactly the running named identity daemons', async () => {
  const observed = new Map([
    ['account-a', 'running'],
    ['account-b', 'running'],
    ['stopped', 'stopped'],
  ]);
  const runtimeState = {
    daemon: { desiredStateByIdentity: {
      'account-a': 'running',
      'account-b': 'running',
      stopped: 'stopped',
    } },
  };
  const identities = await readRunningStackIdentityDaemons({
    runtimeState,
    cliHomeDir: '/tmp/identity-reload/cli',
    stackName: 'identity-reload',
    serverUrl: 'http://127.0.0.1:3010',
    env: {},
  }, {
    checkDaemonStateImpl: async (_home, { env }) => ({ status: observed.get(env.HAPPIER_STACK_CLI_IDENTITY) }),
  });

  const restarted = [];
  const result = await restartStackIdentityDaemons({
    rootDir: '/repo/apps/stack',
    stackName: 'identity-reload',
    identities,
    env: {},
  }, {
    startIdentityDaemonImpl: async (identity) => {
      restarted.push(identity);
      return { ok: true, cliIdentity: identity, loaded: 'new-runtime' };
    },
  });

  assert.deepEqual(identities, ['account-a', 'account-b']);
  assert.deepEqual(restarted, ['account-a', 'account-b']);
  assert.deepEqual(result, {
    started: ['account-a', 'account-b'],
    failures: [],
  });
});

test('identity restart reports a typed failure without retrying', async () => {
  const attempts = [];
  const result = await restartStackIdentityDaemons({
    stackName: 'identity-reload',
    identities: ['account-a'],
  }, {
    startIdentityDaemonImpl: async (identity) => {
      attempts.push(identity);
      return { ok: false, error: 'auth_required' };
    },
  });

  assert.deepEqual(attempts, ['account-a']);
  assert.deepEqual(result, {
    started: [],
    failures: [{ identity: 'account-a', reason: 'auth_required' }],
  });
});

// Fixture homes can predate the desired-state map or survive a stale runtime file.
test('reload discovers running identity homes even with stale runtime intent', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'identity-reload-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const identity of ['fixture-a', 'fixture-b', 'stale', 'stopped']) {
    await mkdir(join(root, 'cli-identities', identity), { recursive: true });
  }
  const identities = await readRunningStackIdentityDaemons({
    runtimeState: { daemon: { desiredStateByIdentity: { 'fixture-a': 'running', stopped: 'stopped' } } },
    cliHomeDir: join(root, 'cli'), stackName: 'identity-reload', env: {},
  }, {
    checkDaemonStateImpl: async (home) => ({
      status: ['fixture-a', 'fixture-b'].some(id => home.endsWith(id)) ? 'running' : 'stopped',
    }),
  });
  assert.deepEqual(identities.sort(), ['fixture-a', 'fixture-b']);
});

for (const unavailable of ['unreachable', 'throws']) test(`identity reload reports a failed probe (${unavailable}) and restores reachable identities`, async (t) => {
  const warnings = [];
  t.mock.method(console, 'warn', line => warnings.push(line));
  const root = await mkdtemp(join(tmpdir(), 'identity-retry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'cli-identities', 'never-started'), { recursive: true });
  const runtimeState = { daemon: { desiredStateByIdentity: {
    unreachable: 'running', healthy: 'running', crashed: 'running',
  } } };
  const skipped = [];
  const failures = [];
  const identities = await readRunningStackIdentityDaemons({
    runtimeState, cliHomeDir: join(root, 'cli'), stackName: 'identity-reload', env: {}, skipped, failures,
  }, { checkDaemonStateImpl: async (_home, { env }) => {
    switch (env.HAPPIER_STACK_CLI_IDENTITY) {
      case 'never-started': return { status: 'stopped' };
      case 'crashed': return { status: 'stale_state' };
      case 'unreachable':
        if (unavailable === 'throws') throw Object.assign(new Error('private diagnostic'), { code: 'scope_unavailable' });
        return { status: 'unreachable', reason: 'scope_unavailable' };
      default: return { status: 'running' };
    }
  } });
  const restored = await restartStackIdentityDaemons({ identities, failures }, {
    startIdentityDaemonImpl: async identity => {
      assert.equal(identity, 'healthy');
      return { started: true };
    },
  });
  assert.deepEqual(restored, {
    started: ['healthy'],
    failures: [{ identity: 'unreachable', reason: 'scope_unavailable' }],
  });
  assert.match(warnings.join('\n'), /identity daemon unreachable refused.*scope_unavailable/);
  assert.doesNotMatch(warnings.join('\n'), /private diagnostic/);
  assert.deepEqual(skipped, [
    { identity: 'crashed', reason: 'stale_state' },
    { identity: 'never-started', reason: 'stopped' },
  ]);
});

for (const thrown of [false, true]) test(`a refresh says one outcome per named identity (throws=${thrown})`, async (t) => {
  const lines = [];
  for (const method of ['log', 'warn']) t.mock.method(console, method, line => lines.push(line));
  const identities = await readRunningStackIdentityDaemons({
    runtimeState: { daemon: { desiredStateByIdentity: { restored: 'running', refused: 'running', stopped: 'stopped' } } },
    cliHomeDir: '/tmp/outcomes/cli', stackName: 'outcomes', env: {},
  }, { checkDaemonStateImpl: async () => ({ status: 'running' }) });
  const result = await restartStackIdentityDaemons({ stackName: 'outcomes', identities }, {
    startIdentityDaemonImpl: async identity => {
      if (identity === 'restored') return { started: true };
      const refusal = { ok: false, code: 'SOURCE_RUNTIME_RELOAD_REQUIRED', reason: 'closure_changed' };
      if (thrown) throw Object.assign(new Error('private diagnostic'), refusal);
      return refusal;
    },
  });
  assert.deepEqual(result.failures, [{ identity: 'refused', code: 'SOURCE_RUNTIME_RELOAD_REQUIRED', reason: 'closure_changed' }]);
  assert.equal(lines.length, 3);
  assert.match(lines.find(line => line.includes('identity daemon restored ')), /restored/);
  assert.match(lines.find(line => line.includes('identity daemon stopped ')), /skipped.*owner_stopped/);
  assert.match(lines.find(line => line.includes('identity daemon refused ')), /refused.*SOURCE_RUNTIME_RELOAD_REQUIRED.*closure_changed/);
  assert.doesNotMatch(lines.join('\n'), /private diagnostic/);
});

test('a daemon start that did not start is never reported restored', async () => {
  const result = await restartStackIdentityDaemons({ identities: ['failed'] }, {
    startIdentityDaemonImpl: async () => ({ started: false }),
  });
  assert.deepEqual(result.started, []);
  assert.deepEqual(result.failures, [{ identity: 'failed', reason: 'daemon_start_failed' }]);
});

test('reload reports the redacted cause when a named identity cannot restart', async (t) => {
  const lines = [];
  t.mock.method(console, 'warn', line => lines.push(line));
  const result = await restartStackIdentityDaemons({ stackName: 'outcomes', identities: ['refused', 'threw'] }, {
    startIdentityDaemonImpl: async identity => {
      if (identity === 'refused') return { ok: false, reason: 'Daemon status read failed\nBearer fake-auth-value' };
      throw new Error('Replacement daemon could not be verified');
    },
  });
  assert.deepEqual(result.failures, [
    { identity: 'refused', reason: 'daemon_start_failed' },
    { identity: 'threw', reason: 'daemon_start_failed' },
  ]);
  assert.match(lines[0], /refused.*daemon_start_failed.*Daemon status read failed Bearer <redacted>/);
  assert.doesNotMatch(lines[0], /fake-auth-value/);
  assert.match(lines[1], /threw.*daemon_start_failed.*Replacement daemon could not be verified/);
});

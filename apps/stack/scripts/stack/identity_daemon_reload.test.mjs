import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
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
  const restored = await restartStackIdentityDaemons({ identities, skipped, failures, stackBaseDir: root }, {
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

for (const thrown of [false, true]) test(`reload publishes exactly one outcome per named identity (throws=${thrown})`, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'identity-outcomes-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'source-runtime'), { recursive: true });
  if (thrown) await writeFile(join(root, 'source-runtime/reload.json'), JSON.stringify({ status: 'ready', logPath: '/existing-log' }));
  const lines = [];
  const log = console.log, warn = console.warn;
  console.log = console.warn = line => lines.push(line);
  t.after(() => { console.log = log; console.warn = warn; });
  const skipped = [];
  const identities = await readRunningStackIdentityDaemons({
    runtimeState: { daemon: { desiredStateByIdentity: { current: 'running', restored: 'running', refused: 'running', stopped: 'stopped' } } },
    cliHomeDir: join(root, 'cli'), stackName: 'outcomes', env: {}, skipped,
  }, { checkDaemonStateImpl: async () => ({ status: 'running' }) });
  const result = await restartStackIdentityDaemons({ stackName: 'outcomes', identities, skipped, stackBaseDir: root }, {
    startIdentityDaemonImpl: async identity => {
      if (identity === 'current') return { ok: true, started: false, reason: 'already_selected' };
      if (identity === 'restored') return { started: true };
      const refusal = { ok: false, code: 'SOURCE_RUNTIME_RELOAD_REQUIRED', reason: 'closure_changed' };
      if (thrown) throw Object.assign(new Error('private diagnostic'), refusal);
      return refusal;
    },
  });
  assert.deepEqual(result.failures, [{ identity: 'refused', code: 'SOURCE_RUNTIME_RELOAD_REQUIRED', reason: 'closure_changed' }]);
  for (const identity of ['current', 'restored', 'refused', 'stopped']) {
    assert.equal(lines.filter(line => line.includes(`identity daemon ${identity} `)).length, 1);
  }
  assert.match(lines.find(line => line.includes('identity daemon restored ')), /restored/);
  assert.match(lines.find(line => line.includes('identity daemon stopped ')), /skipped.*owner_stopped/);
  assert.match(lines.find(line => line.includes('identity daemon refused ')), /refused.*SOURCE_RUNTIME_RELOAD_REQUIRED.*closure_changed/);
  assert.doesNotMatch(lines.join('\n'), /private diagnostic/);
  const status = JSON.parse(await readFile(join(root, 'source-runtime/reload.json'), 'utf8'));
  assert.equal(status.status, thrown ? 'ready' : undefined);
  assert.equal(status.logPath, thrown ? '/existing-log' : undefined);
  assert.deepEqual(status.identityRestore.failures, result.failures);
  assert.deepEqual(status.identityRestore.skipped, [
    { identity: 'stopped', reason: 'owner_stopped' },
    { identity: 'current', reason: 'already_selected' },
  ]);
});

test('a daemon start that did not start is never reported restored', async () => {
  const result = await restartStackIdentityDaemons({ identities: ['stopped', 'failed'] }, {
    startIdentityDaemonImpl: async identity => identity === 'stopped'
      ? { ok: true, started: false, reason: 'daemon-stopped-by-owner' } : { started: false },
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

test('a reload stops a daemon that ran no work for six hours of reloads, and keeps every other one', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'identity-unused-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const observed = {
    unused: { startupSource: 'self-restart', workObserved: false },
    worked: { startupSource: 'self-restart', workObserved: true },
    'started-by-owner': { startupSource: 'manual', workObserved: false },
    'older-version': { startupSource: 'self-restart', workObserved: null },
  };
  const reload = async nowMs => {
    const skipped = [];
    const identities = await readRunningStackIdentityDaemons({
      runtimeState: { daemon: { desiredStateByIdentity: Object.fromEntries(Object.keys(observed).map(id => [id, 'running'])) } },
      cliHomeDir: join(root, 'cli'), stackName: 'identity-reload', env: {}, skipped,
    }, {
      checkDaemonStateImpl: async (_home, { env }) => ({ status: 'running', ...observed[env.HAPPIER_STACK_CLI_IDENTITY] }),
    });
    const stopped = [];
    const result = await restartStackIdentityDaemons({ stackName: 'identity-reload', identities, skipped, stackBaseDir: root, env: {} }, {
      startIdentityDaemonImpl: async () => ({ ok: true }),
      stopIdentityDaemonImpl: async identity => { stopped.push(identity); return { ok: true }; },
      now: () => nowMs,
    });
    assert.deepEqual(result.failures, []);
    return { started: result.started.sort(), stopped, skipped };
  };
  await mkdir(join(root, 'source-runtime'));
  const hour = 3_600_000;
  const everyone = { started: ['older-version', 'started-by-owner', 'unused', 'worked'], stopped: [], skipped: [] };
  assert.deepEqual(await reload(0), everyone);
  assert.deepEqual(await reload(5 * hour), everyone);
  observed.unused.workObserved = true;
  assert.deepEqual(await reload(5.5 * hour), everyone);
  observed.unused.workObserved = false;
  assert.deepEqual(await reload(7 * hour), everyone, 'work in between starts the time again');
  assert.deepEqual(await reload(13 * hour), { started: ['older-version', 'started-by-owner', 'worked'],
    stopped: ['unused'], skipped: [{ identity: 'unused', reason: 'unused_since_reload' }] });
});

test('an unused daemon that could not be stopped is reported, and the others still restart', async (t) => {
  const stackBaseDir = await mkdtemp(join(tmpdir(), 'identity-unstoppable-'));
  t.after(() => rm(stackBaseDir, { recursive: true, force: true }));
  await mkdir(join(stackBaseDir, 'source-runtime'));
  await writeFile(join(stackBaseDir, 'source-runtime/reload.json'), JSON.stringify({ identityRestore: { unusedSince: { unused: 1 } } }));
  const result = await restartStackIdentityDaemons({ stackName: 'identity-reload', identities: ['worked'], stackBaseDir,
    skipped: [{ identity: 'unused', reason: 'unused_since_reload' }], env: {} }, {
    startIdentityDaemonImpl: async () => ({ ok: true }),
    stopIdentityDaemonImpl: async () => { throw Object.assign(new Error('private diagnostic'), { code: 'STOP_FAILED' }); },
  });
  assert.deepEqual(result, { started: ['worked'], failures: [{ identity: 'unused', code: 'STOP_FAILED', reason: 'STOP_FAILED' }] });
});

import test from 'node:test';
import assert from 'node:assert/strict';

import { hasExplicitStackRuntimeModeArg, resolveStackRuntimeMode } from './runtime_mode.mjs';

test('resolveStackRuntimeMode defaults to source mode', () => {
  const resolved = resolveStackRuntimeMode({ argv: [], env: {} });

  assert.equal(resolved.mode, 'source');
  assert.equal(resolved.source, 'default');
});

test('named QA uses a revision by default and repo-dev stays committed after its source daemon starts', () => {
  const qa = { HAPPIER_STACK_STACK: 'agent-qa-example' };
  assert.equal(resolveStackRuntimeMode({ env: qa }).mode, 'source-snapshot');
  assert.equal(resolveStackRuntimeMode({ argv: ['--runtime=built'], env: qa }).mode, 'require');
  const dev = { HAPPIER_STACK_STACK: 'repo-dev-a1cc5e0671', HAPPIER_STACK_RUNTIME_MODE: 'committed' };
  assert.deepEqual(resolveStackRuntimeMode({ env: dev, activeRuntimeState: { sourceRuntimeIdentities: {
    daemon: { loaded: 'old-revision' },
  } } }), { mode: 'source', source: 'env', committed: true });
});

test('controlled source snapshots and explicit built runtime stay separate', () => {
  assert.deepEqual(resolveStackRuntimeMode({ argv: ['--runtime=source'], env: { HAPPIER_STACK_RUNTIME_MODE: 'require' } }),
    { mode: 'source-snapshot', source: 'flag' });
  assert.deepEqual(resolveStackRuntimeMode({ argv: ['--runtime=built'], env: { HAPPIER_STACK_RUNTIME_MODE: 'source-snapshot' } }),
    { mode: 'require', source: 'flag' });
  assert.deepEqual(resolveStackRuntimeMode({ env: { HAPPIER_STACK_RUNTIME_MODE: 'source-snapshot' } }),
    { mode: 'source-snapshot', source: 'env' });
  assert.deepEqual(resolveStackRuntimeMode({ env: { HAPPIER_STACK_RUNTIME_MODE: 'require' }, activeRuntimeState: {
    runtimeSnapshotId: null, sourceRuntimeIdentities: { daemon: { selected: 'code', loaded: 'code' } },
  } }), { mode: 'source-snapshot', source: 'active-runtime' });
  assert.equal(hasExplicitStackRuntimeModeArg(['--runtime=source', '--', 'status']), true);
  assert.throws(() => resolveStackRuntimeMode({ argv: ['--runtime=other'], env: {} }), /invalid.*runtime/i);
});

test('resolveStackRuntimeMode reads prefer mode from stack env', () => {
  const resolved = resolveStackRuntimeMode({
    argv: [],
    env: { HAPPIER_STACK_RUNTIME_MODE: 'prefer' },
  });

  assert.equal(resolved.mode, 'prefer');
  assert.equal(resolved.source, 'env');
});

test('resolveStackRuntimeMode lets --runtime override source env mode', () => {
  const resolved = resolveStackRuntimeMode({
    argv: ['--runtime'],
    env: { HAPPIER_STACK_RUNTIME_MODE: 'source' },
  });

  assert.equal(resolved.mode, 'require');
  assert.equal(resolved.source, 'flag');
});

test('--runtime follows an active source snapshot while --runtime=built still selects a built snapshot', () => {
  const activeRuntimeState = {
    runtimeSnapshotId: null,
    sourceRuntimeIdentities: { daemon: { selected: 'loaded-source', loaded: 'loaded-source' } },
  };
  assert.deepEqual(resolveStackRuntimeMode({ argv: ['--runtime'], env: {}, activeRuntimeState }),
    { mode: 'source-snapshot', source: 'flag' });
  assert.deepEqual(resolveStackRuntimeMode({ argv: ['--runtime=built'], env: {}, activeRuntimeState }),
    { mode: 'require', source: 'flag' });
  assert.deepEqual(resolveStackRuntimeMode({ argv: ['--runtime'], env: {}, activeRuntimeState: {
    sourceRuntimeIdentities: { server: { selected: 'server-source', loaded: 'server-source' } },
  } }), { mode: 'require', source: 'flag' });
});

test('resolveStackRuntimeMode lets --source override prefer env mode', () => {
  const resolved = resolveStackRuntimeMode({
    argv: ['--source'],
    env: { HAPPIER_STACK_RUNTIME_MODE: 'prefer' },
  });

  assert.equal(resolved.mode, 'source');
  assert.equal(resolved.source, 'flag');
});

test('resolveStackRuntimeMode follows an active source-backed runtime before stack env mode', () => {
  const resolved = resolveStackRuntimeMode({
    argv: [],
    env: { HAPPIER_STACK_RUNTIME_MODE: 'require' },
    activeRuntimeState: { runtimeSnapshotId: null },
  });

  assert.equal(resolved.mode, 'source');
  assert.equal(resolved.source, 'active-runtime');
});

test('resolveStackRuntimeMode lets explicit runtime mode override an active source-backed runtime', () => {
  const resolved = resolveStackRuntimeMode({
    argv: ['--runtime'],
    env: { HAPPIER_STACK_RUNTIME_MODE: 'require' },
    activeRuntimeState: { runtimeSnapshotId: null },
  });

  assert.equal(resolved.mode, 'require');
  assert.equal(resolved.source, 'flag');
});

test('resolveStackRuntimeMode rejects conflicting launch flags', () => {
  assert.throws(
    () => resolveStackRuntimeMode({ argv: ['--runtime', '--source'], env: {} }),
    /cannot be used together/i,
  );
});

test('resolveStackRuntimeMode ignores forwarded child source flags', () => {
  const argv = ['--runtime', '--', 'tools', 'call', '--source', 'happier', '--tool', 'action_spec_search'];
  assert.deepEqual(resolveStackRuntimeMode({ argv, env: {} }), { mode: 'require', source: 'flag' });
  assert.equal(hasExplicitStackRuntimeModeArg(['--', 'tools', 'call', '--source', 'happier']), false);
});

test('hasExplicitStackRuntimeModeArg detects source/runtime flags', () => {
  assert.equal(hasExplicitStackRuntimeModeArg([]), false);
  assert.equal(hasExplicitStackRuntimeModeArg(['status', '--json']), false);
  assert.equal(hasExplicitStackRuntimeModeArg(['status', '--runtime', '--json']), true);
  assert.equal(hasExplicitStackRuntimeModeArg(['status', '--source', '--json']), true);
});

test('--runtime=source keeps a direct Stack on its checkout, unless a revision is named or a built runtime asked for', () => {
  const env = { HAPPIER_STACK_RUNTIME_MODE: 'direct' };
  assert.deepEqual(resolveStackRuntimeMode({ env }), { mode: 'source', source: 'env', direct: true });
  assert.deepEqual(resolveStackRuntimeMode({ argv: ['--runtime=source'], env }), { mode: 'source', source: 'flag', direct: true });
  assert.deepEqual(resolveStackRuntimeMode({ argv: ['--source'], env }), { mode: 'source', source: 'flag', direct: true });
  assert.deepEqual(resolveStackRuntimeMode({ argv: ['--runtime=source', '--rev=HEAD'], env }), { mode: 'source-snapshot', source: 'flag' });
  assert.deepEqual(resolveStackRuntimeMode({ argv: ['--runtime=built'], env }), { mode: 'require', source: 'flag' });
});

test('committed mode is live mode on a committed worktree; an explicit runtime flag leaves it', () => {
  const env = { HAPPIER_STACK_RUNTIME_MODE: 'committed' };
  assert.deepEqual(resolveStackRuntimeMode({ env }), { mode: 'source', source: 'env', committed: true });
  assert.deepEqual(resolveStackRuntimeMode({ argv: ['--source'], env }), { mode: 'source', source: 'flag', committed: true });
  assert.deepEqual(resolveStackRuntimeMode({ argv: ['--runtime=source'], env }), { mode: 'source-snapshot', source: 'flag' });
  assert.deepEqual(resolveStackRuntimeMode({ argv: ['--runtime=built'], env }), { mode: 'require', source: 'flag' });
});

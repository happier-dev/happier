// @happier-test-preparation source
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

import {
  applyCliRuntimeLaunchProvenanceEnv,
  resolveCliRuntimeLaunchProvenance,
  resolveCliRuntimeLaunchSpec,
} from './resolveCliRuntimeLaunchSpec.mjs';
import { resolveServerRuntimeLaunchSpec } from './resolveServerRuntimeLaunchSpec.mjs';
import { resolveStackRuntimeLaunchContext } from './resolveStackRuntimeLaunchContext.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { SOURCE_REVISION_TREE_MARKER } from '../../../../../packages/cli-common/sourceRuntimeDependencies.mjs';

test('a pinned QA daemon without a source selection asks for a stack reload before starting', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-qa-daemon-selection-' });
  const env = { HAPPIER_STACK_STACK: 'agent-qa-daemon-pinned', HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks'),
    HAPPIER_STACK_REPO_DIR: fixture.root };
  await assert.rejects(resolveStackRuntimeLaunchContext({ argv: ['--runtime=source'], env, purpose: 'daemon-start' }),
    { code: 'source_start_requires_explicit_selection' });
});

test('source CLI placement preserves the local loaded-graph guard', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-cli-host-' });
  const env = { HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks'), HAPPIER_STACK_STACK: 'consumer' };
  const activeRuntimeState = { placement: { daemon: 'target' },
    remoteTargets: { target: { services: { daemon: true } } },
    sourceRuntimeIdentities: { daemon: { selected: 'target-graph', loaded: 'target-graph' } } };
  await assert.rejects(resolveStackRuntimeLaunchContext({ argv: ['--runtime=source'], env, activeRuntimeState }),
    /loaded source CLI.*unavailable/i, 'a remote target without its retained source bundle fails closed');
  await assert.rejects(resolveStackRuntimeLaunchContext({ argv: ['--runtime=source'], env,
    activeRuntimeState: { ...activeRuntimeState, placement: { daemon: 'local' } } }),
  /loaded source CLI.*unavailable/i, 'remote metadata cannot waive the local loaded-daemon guard');
});

test('remote source-snapshot CLI uses the target loaded source bundle', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-remote-source-cli-' });
  const entrypoint = fixture.path('source-runtime/bin/happier.mjs');
  await mkdir(fixture.path('source-runtime/bin'), { recursive: true });
  await writeFile(entrypoint, 'export {}\n');
  const env = { HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks'), HAPPIER_STACK_STACK: 'consumer' };
  const activeRuntimeState = {
    runtimeMode: 'source-snapshot',
    placement: { daemon: 'target' },
    remoteTargets: { target: { services: { daemon: true }, runtimeMode: 'source-snapshot' } },
    sourceRuntimeLaunch: { entrypoint, cliDir: fixture.path('source-runtime') },
    sourceRuntimeIdentities: { daemon: { selected: 'capture-current', loaded: 'capture-current' } },
  };
  const context = await resolveStackRuntimeLaunchContext({ argv: ['--runtime'], env, activeRuntimeState });
  assert.equal(context.runtimeMode.mode, 'source-snapshot');
  assert.equal(context.cliLaunchSpec?.entrypoint, entrypoint);
  assert.equal(context.cliLaunchSpec?.sourceSnapshot, true);
});

test('only sign-in uses the CLI saved on this computer when the daemon runs on another one', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-remote-daemon-sign-in-' });
  const stackBaseDir = fixture.path('stacks', 'consumer');
  const cliDir = fixture.path('controller/apps/cli');
  const entrypoint = join(cliDir, 'src/index.mjs');
  await mkdir(join(cliDir, 'src'), { recursive: true });
  await writeFile(entrypoint, 'export {}\n');
  await mkdir(join(stackBaseDir, 'source-runtime'), { recursive: true });
  await writeFile(join(stackBaseDir, 'source-runtime/selected-daemon.json'), JSON.stringify({ entrypoint }));
  await writeFile(fixture.path('controller/source-bundle.json'), JSON.stringify({
    identity: 'controller-code', entrypoint, cliDir, env: {}, runtimeDependencyClosure: { captured: true } }));
  const env = { HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks'), HAPPIER_STACK_STACK: 'consumer' };
  const activeRuntimeState = { placement: { daemon: 'target' },
    remoteTargets: { target: { services: { daemon: true }, runtimeMode: 'source-snapshot' } },
    sourceRuntimeIdentities: { daemon: { selected: 'target-code', loaded: 'target-code' } } };
  const resolve = purpose => resolveStackRuntimeLaunchContext({ argv: ['--runtime=source'], env, activeRuntimeState, purpose });

  assert.equal((await resolve('sign-in')).cliLaunchSpec?.entrypoint, entrypoint);

  assert.equal((await resolve('stop')).cliLaunchSpec, undefined);
  for (const purpose of ['status', 'cli']) {
    await assert.rejects(resolve(purpose), /loaded source CLI.*unavailable/i, purpose);
  }
  // A start already used the saved selection before; it stays that way.
  assert.equal((await resolve('daemon-start')).sourceRuntimeLaunchUpdate.launch.entrypoint, entrypoint);
});

test('source server launch executes nonexecutable emitted JS through its managed runtime and honors disabled migrations', async t => {
  const serverDir = await mkdtemp(join(tmpdir(), 'hstack-source-launch-'));
  t.after(() => rm(serverDir, { recursive: true, force: true }));
  const entrypoint = join(serverDir, 'main.mjs');
  await writeFile(entrypoint, 'process.stdout.write(JSON.stringify(process.argv.slice(2)));\n');
  await chmod(entrypoint, 0o644);
  const sourceRuntimeLaunch = { runtimeCommand: entrypoint, entrypoint, serverDir, args: ['source-launch'],
    migration: { mode: 'external', command: join(serverDir, 'scripts/migrate.mjs'), args: [], cwd: serverDir } };
  const enabled = resolveServerRuntimeLaunchSpec({ sourceRuntimeLaunch, migrationsEnabled: true });
  const child = spawnSync(enabled.command, enabled.args, { encoding: 'utf8' });
  assert.equal(child.status, 0, child.error?.message ?? child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), ['source-launch']);
  assert.equal(enabled.command, process.execPath);
  assert.deepEqual(enabled.args, [entrypoint, 'source-launch']);
  assert.equal(enabled.migration.mode, 'external');
  const disabled = resolveServerRuntimeLaunchSpec({ sourceRuntimeLaunch, migrationsEnabled: false });
  assert.deepEqual(disabled.migration, { mode: 'disabled' });
  const retained = resolveServerRuntimeLaunchSpec({ sourceRuntimeLaunch: { ...sourceRuntimeLaunch, lastGreen: true }, migrationsEnabled: true });
  assert.deepEqual(retained.migration, { mode: 'disabled' }, 'last-green startup must not run old migrations against retained data');
});

test('source bundle CLI launch uses its retained entry without native snapshot provenance', async () => {
  const spec = await resolveCliRuntimeLaunchSpec({ sourceRuntimeLaunch: { cliDir: '/qa/source/cli', entrypoint: '/qa/source/cli/src/index.mjs' } });
  assert.equal(spec.command, process.execPath);
  assert.deepEqual(spec.args, ['/qa/source/cli/src/index.mjs']);
  assert.equal(spec.sourceSnapshot, true);
  assert.equal(resolveCliRuntimeLaunchProvenance(spec).runtimeBacked, false);
  const env = applyCliRuntimeLaunchProvenanceEnv({ cliLaunchSpec: spec, env: { HAPPIER_CLI_SUBPROCESS_RUNTIME_BACKED: '1' } });
  assert.equal(env.HAPPIER_CLI_SUBPROCESS_RUNTIME_BACKED, undefined);
  assert.equal(env.HAPPIER_CLI_SUBPROCESS_ENTRYPOINT, spec.entrypoint);
  assert.equal(env.HAPPIER_CLI_SUBPROCESS_PREFER_TSX, '0');
});

test('a selected daemon revision tree starts application Workers with its source runtime', async t => {
  const fixture = await createTempFixture(t);
  const tree = fixture.path('tree');
  const cliDir = join(tree, 'apps', 'cli');
  const entrypoint = join(cliDir, 'src', 'index.mjs');
  const loader = join(tree, 'packages', 'cli-common', 'registerSourceRuntime.mjs');
  await mkdir(join(cliDir, 'src'), { recursive: true });
  await mkdir(join(tree, 'packages', 'cli-common'), { recursive: true });
  const actualLoader = new URL('../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url);
  await writeFile(loader, `import ${JSON.stringify(actualLoader.href)};\n`);
  await writeFile(join(tree, SOURCE_REVISION_TREE_MARKER), '{}\n');
  await writeFile(join(cliDir, 'src', 'worker.mts'), `
import { parentPort } from 'node:worker_threads';
enum Status { SourceLoaded = 42 }
parentPort!.postMessage(Status.SourceLoaded);
`);
  await writeFile(entrypoint, `
await import(${JSON.stringify(pathToFileURL(loader).href)});
const { once } = await import('node:events');
const { Worker } = await import('node:worker_threads');
const worker = new Worker(new URL('./worker.mts', import.meta.url));
const exited = once(worker, 'exit');
const [status] = await once(worker, 'message');
if ((await exited)[0] !== 0) throw new Error('Source Worker failed');
console.log(status);
`);
  const launch = await resolveCliRuntimeLaunchSpec({ sourceRuntimeLaunch: { entrypoint, cliDir } });
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const child = spawnSync(launch.command, launch.args, { env, encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout.trim(), '42');
});

test('runtime launch refuses to invent a missing service entrypoint in a component snapshot', async () => {
  const snapshot = { snapshotPath: '/tmp/server-only', daemonDistClosureFingerprint: '1111111111111111',
    manifest: { source: { serverComponent: 'happier-server-light' }, components: {} } };
  assert.throws(() => resolveServerRuntimeLaunchSpec({ serverComponent: 'happier-server-light', snapshot }), /server.*entrypoint/);
  await assert.rejects(async () => await resolveCliRuntimeLaunchSpec({ snapshot }), /daemon.*entrypoint/);
});

test('resolveCliRuntimeLaunchSpec returns a runtime binary command from the snapshot', async () => {
  const resolved = await resolveCliRuntimeLaunchSpec({
    snapshot: {
      snapshotPath: '/tmp/stack/runtime/builds/snap-1',
      daemonDistClosureFingerprint: '1111111111111111',
      manifest: {
        components: {
          daemon: { entrypoint: 'cli/happier' },
        },
      },
    },
  });

  assert.deepEqual(resolved, {
    source: 'runtime',
    cliDir: '/tmp/stack/runtime/builds/snap-1/cli',
    entrypoint: '/tmp/stack/runtime/builds/snap-1/cli/happier',
    nodeEntrypoint: '/tmp/stack/runtime/builds/snap-1/cli/package-dist/index.mjs',
    command: '/tmp/stack/runtime/builds/snap-1/cli/happier',
    args: [],
    runtimeBacked: true,
    daemonDistClosureFingerprint: '1111111111111111',
  });
});

test('runtime CLI provenance is one canonical shape for daemon options and nested CLI environment', async () => {
  const launchSpec = await resolveCliRuntimeLaunchSpec({
    snapshot: {
      snapshotPath: '/tmp/runtime/builds/snap-a',
      launchPath: '/tmp/runtime/builds/snap-a',
      daemonDistClosureFingerprint: 'abcdef1234567890',
      manifest: {
        components: { daemon: { entrypoint: 'cli/happier' } },
      },
    },
  });

  assert.deepEqual(resolveCliRuntimeLaunchProvenance(launchSpec), {
    runtimeBacked: true,
    admittedDistClosureFingerprint: 'abcdef1234567890',
    distEntrypoint: '/tmp/runtime/builds/snap-a/cli/package-dist/index.mjs',
  });
  const projected = applyCliRuntimeLaunchProvenanceEnv({ env: {}, cliLaunchSpec: launchSpec });
  assert.equal(projected.HAPPIER_CLI_SUBPROCESS_RUNTIME_BACKED, '1');
  assert.equal(projected.HAPPIER_CLI_SUBPROCESS_DIST_ENTRYPOINT, '/tmp/runtime/builds/snap-a/cli/package-dist/index.mjs');
  assert.equal(projected.HAPPIER_CLI_SUBPROCESS_DAEMON_DIST_CLOSURE_FINGERPRINT, 'abcdef1234567890');
});

test('source CLI provenance clears inherited runtime-backed subprocess policy', () => {
  const projected = applyCliRuntimeLaunchProvenanceEnv({
    env: {
      HAPPIER_CLI_SUBPROCESS_RUNTIME_BACKED: '1',
      HAPPIER_CLI_SUBPROCESS_DIST_ENTRYPOINT: '/stale/runtime/index.mjs',
      HAPPIER_CLI_SUBPROCESS_DAEMON_DIST_CLOSURE_FINGERPRINT: 'abcdef1234567890',
      KEEP_ME: 'yes',
    },
    cliLaunchSpec: null,
  });
  assert.deepEqual(resolveCliRuntimeLaunchProvenance(null), {
    runtimeBacked: false,
    admittedDistClosureFingerprint: null,
    distEntrypoint: '',
  });
  assert.equal(projected.HAPPIER_CLI_SUBPROCESS_RUNTIME_BACKED, undefined);
  assert.equal(projected.HAPPIER_CLI_SUBPROCESS_DIST_ENTRYPOINT, undefined);
  assert.equal(projected.HAPPIER_CLI_SUBPROCESS_DAEMON_DIST_CLOSURE_FINGERPRINT, undefined);
  assert.equal(projected.KEEP_ME, 'yes');
});

test('resolveServerRuntimeLaunchSpec returns the runtime server binary command from the snapshot', () => {
  const resolved = resolveServerRuntimeLaunchSpec({
    serverComponent: 'happier-server-light',
    snapshot: {
      snapshotPath: '/tmp/stack/runtime/builds/snap-1',
      manifest: {
        source: { serverComponent: 'happier-server-light' },
        components: {
          server: { entrypoint: 'server/happier-server' },
        },
      },
    },
  });

  assert.deepEqual(resolved, {
    source: 'runtime',
    serverDir: '/tmp/stack/runtime/builds/snap-1/server',
    entrypoint: '/tmp/stack/runtime/builds/snap-1/server/happier-server',
    command: '/tmp/stack/runtime/builds/snap-1/server/happier-server',
    args: [],
    migration: { mode: 'in-process' },
  });
});

test('resolveServerRuntimeLaunchSpec rejects a snapshot without admitted server component metadata', () => {
  assert.throws(
    () => resolveServerRuntimeLaunchSpec({
      serverComponent: 'happier-server',
      snapshot: { snapshotPath: '/tmp/stack/runtime/builds/snap-1' },
    }),
    (error) => error.code === 'ERUNTIMESERVERCOMPONENTUNAVAILABLE'
      && error.reason === 'missing_admitted_server_component',
  );
});

test('resolveServerRuntimeLaunchSpec rejects both requested/admitted server component mismatch directions', () => {
  for (const [requested, admitted] of [
    ['happier-server-light', 'happier-server'],
    ['happier-server', 'happier-server-light'],
  ]) {
    assert.throws(
      () => resolveServerRuntimeLaunchSpec({
        serverComponent: requested,
        snapshot: {
          snapshotPath: '/tmp/stack/runtime/builds/snap-1',
          manifest: {
            source: { serverComponent: admitted },
            components: { server: { entrypoint: 'server/happier-server' } },
          },
        },
      }),
      (error) => error.code === 'ERUNTIMESERVERCOMPONENTMISMATCH'
        && error.requestedServerComponent === requested
        && error.admittedServerComponent === admitted,
      `${requested} must reject admitted ${admitted}`,
    );
  }
});

test('resolveServerRuntimeLaunchSpec derives the Windows full-server migration executable beside the admitted entrypoint', () => {
  const resolved = resolveServerRuntimeLaunchSpec({
    serverComponent: 'happier-server',
    dbProvider: 'postgres',
    snapshot: {
      snapshotPath: 'C:\\runtime\\builds\\snap-1',
      manifest: {
        source: { serverComponent: 'happier-server' },
        components: {
          server: { entrypoint: 'server/happier-server.exe' },
        },
      },
    },
  });

  assert.equal(resolved.migration.command, 'C:\\runtime\\builds\\snap-1/server/happier-server-migrate.exe');
  assert.deepEqual(resolved.migration.args, []);
  assert.equal(resolved.migration.cwd, 'C:\\runtime\\builds\\snap-1/server');
});

test('resolveServerRuntimeLaunchSpec derives packaged migrations from the provider, not the preset', () => {
  const snapshot = {
    snapshotPath: '/tmp/stack/runtime/builds/snap-1',
    manifest: {
      source: { serverComponent: 'happier-server-light' },
      components: { server: { entrypoint: 'server/happier-server' } },
    },
  };

  for (const dbProvider of ['postgres', 'mysql', 'pglite']) {
    const resolved = resolveServerRuntimeLaunchSpec({
      serverComponent: 'happier-server-light',
      dbProvider,
      snapshot,
    });
    assert.equal(resolved.migration.mode, 'packaged');
    assert.equal(resolved.migration.command, '/tmp/stack/runtime/builds/snap-1/server/happier-server-migrate');
  }

  assert.deepEqual(resolveServerRuntimeLaunchSpec({
    serverComponent: 'happier-server-light',
    dbProvider: 'sqlite',
    snapshot,
  }).migration, { mode: 'in-process' });
  assert.deepEqual(resolveServerRuntimeLaunchSpec({
    serverComponent: 'happier-server-light',
    dbProvider: 'postgres',
    migrationsEnabled: false,
    snapshot,
  }).migration, { mode: 'disabled' });
});

test('resolveCliRuntimeLaunchSpec rejects a manifest entrypoint that escapes the snapshot root', async () => {
  await assert.rejects(async () => await resolveCliRuntimeLaunchSpec({
    snapshot: {
      snapshotPath: '/tmp/stack/runtime/builds/snap-1',
      daemonDistClosureFingerprint: '1111111111111111',
      manifest: {
        components: {
          daemon: { entrypoint: '../outside-cli' },
        },
      },
    },
  }), /daemon entrypoint/);
});

test('resolveServerRuntimeLaunchSpec rejects a manifest entrypoint that escapes the snapshot root', () => {
  assert.throws(() => resolveServerRuntimeLaunchSpec({
    serverComponent: 'happier-server',
    dbProvider: 'postgres',
    snapshot: {
      snapshotPath: '/tmp/stack/runtime/builds/snap-1',
      manifest: {
        source: { serverComponent: 'happier-server' },
        components: {
          server: { entrypoint: '../outside-server' },
        },
      },
    },
  }), error => error.code === 'ERUNTIMESERVERCOMPONENTUNAVAILABLE' && error.reason === 'missing_admitted_server_entrypoint');
});

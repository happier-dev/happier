import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  cleanupProvisionalServerChild,
  createDevServerReloadDescriptors,
  createDevServerReloadExecutor,
  resolveStackOwnedServerListenPid,
  resolveStackOwnedServerRuntimePid,
  preflightDevServerRestart,
  startDevServer,
  stopStackOwnedServerForRestart,
} from './server.mjs';
import { resolveSpawnedProcessGroupListenPid } from '../server/listener_ownership.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { reclaimSourceBundles } from '../../build/build_source_runtime.mjs';
import { killProcessTree } from '../proc/proc.mjs';
import { startDevReloadCoordinator } from './devReloadCoordinator.mjs';

test('direct Home preflight prepares missing public viewer assets and rebuilds only after input changes', async (t) => {
  const root = await createTempFixture(t);
  const serverDir = root.path('apps/server');
  const scripts = join(serverDir, 'scripts');
  const input = root.path('viewer-input.ts');
  const dependency = root.path('node_modules', 'viewer-dependency.js');
  const output = join(serverDir, 'viewer.generated.mjs');
  const profile = join(serverDir, 'profile.generated.mjs');
  await mkdir(scripts, { recursive: true });
  await mkdir(join(root.root, 'node_modules'));
  await writeFile(input, 'first');
  await writeFile(dependency, 'export {};');
  await writeFile(join(scripts, 'publicRendererAssetPaths.mjs'),
    "export const PUBLIC_RENDERER_ASSET_PATHS = { share: 'viewer.generated.mjs', profile: 'profile.generated.mjs' };");
  await copyFile(new URL('../../../../server/scripts/preparePublicRendererAssets.mjs', import.meta.url),
    join(scripts, 'preparePublicRendererAssets.mjs'));
  await writeFile(join(scripts, 'buildPublicProfileRenderer.mjs'), `
    import { writeFile } from 'node:fs/promises';
    export async function buildPublicProfileRenderer({ sourcePrefix }) {
      await writeFile(${JSON.stringify(profile)}, (await sourcePrefix?.([]) ?? '') + 'export {};');
      return { inputPaths: [] };
    }
  `);
  const shareBuilder = join(scripts, 'buildPublicShareViewer.mjs');
  await writeFile(shareBuilder, `
    import { readFile, appendFile, chmod } from 'node:fs/promises';
    export async function buildPublicShareViewerBundle() {
      await chmod(${JSON.stringify(dependency)}, 0o644);
      await appendFile(${JSON.stringify(output)}, await readFile(${JSON.stringify(input)}));
      return { inputPaths: [${JSON.stringify(input)}, ${JSON.stringify(dependency)}] };
    }
  `);
  const errors = [];
  const preflight = () => preflightDevServerRestart({
    serverDir, serverComponentName: 'happier-server-light',
    serverEnv: { HAPPIER_STACK_RUNTIME_MODE: 'direct', RUN_MIGRATIONS: 'false' },
    sourceRuntimeOptions: { repoDir: root.root, stackBaseDir: root.path('stack'),
      logger: { log() {}, warn: message => errors.push(message) } },
  });
  const first = await preflight();
  assert.equal(first.sourceRuntimeLaunchSpec.source, 'runtime');
  assert.equal(await readFile(output, 'utf8'), 'first');
  await preflight();
  assert.equal(await readFile(output, 'utf8'), 'first');
  const descriptors = await createDevServerReloadDescriptors({ serverDir });
  const loadedSource = first.sourceRuntimeLaunchSpec.loadedSource;
  await writeFile(loadedSource.path, join(serverDir, 'sources', 'main.light.ts') + '\n');
  const executor = createDevServerReloadExecutor({
    enabled: true, serverDir, serverComponentName: 'happier-server-light',
    serverEnv: { HAPPIER_STACK_RUNTIME_MODE: 'direct', RUN_MIGRATIONS: 'false' },
    serverProcRef: { current: { pid: 1234, exitCode: null } },
    sourceRuntimeOptions: { repoDir: root.root, stackBaseDir: root.path('stack') },
    sourceRuntimeLaunchSpec: first.sourceRuntimeLaunchSpec,
  }, { preflightDevServerRestartImpl: preflight, logger: { log() {} } });
  let observed;
  let restarts = 0;
  const coordinator = startDevReloadCoordinator({ descriptors, executors: [{ ...executor,
    async restart() { restarts += 1; },
  }] }, { watchDebouncedImpl(options) { observed = options; return { close() {} }; } });
  t.after(() => coordinator.close());
  assert.deepEqual(await coordinator.reloadNow(), []);
  await writeFile(input, 'second');
  await observed.onChange({ eventType: 'change', watchPath: input, filename: 'viewer-input.ts' });
  assert.equal(restarts, 0, 'automatic watch leaves the Home serving');
  assert.equal(await readFile(output, 'utf8'), 'first');
  assert.deepEqual(await coordinator.reloadNow(), []);
  assert.equal(restarts, 1, 'explicit refresh replaces the Home with stale renderer assets');
  assert.equal(await readFile(output, 'utf8'), 'firstsecond');
  assert.deepEqual(await coordinator.reloadNow(), []);
  assert.equal(restarts, 1);

  await writeFile(shareBuilder, "throw new Error('viewer compile failure');");
  const failed = await preflight();
  assert.equal(failed.sourceRuntimeLaunchSpec.source, 'runtime');
  assert.match(errors.join('\n'), /viewer compile failure/);
});

test('server restart preflight delegates runtime validation to the package-manager owner', async (t) => {
  await withTempServerDir(t, async (serverDir) => {
    await writeFile(join(serverDir, 'package.json'), JSON.stringify({
      private: true,
      scripts: { build: 'full-build', 'typecheck:runtime': 'runtime-only-typecheck' },
    }));
    const directProcessCalls = [];
    const packageManagerCalls = [];
    const result = await preflightDevServerRestart(
      { serverDir, serverEnv: {}, consoleImpl: { log() {} } },
      {
        runImpl: async (...args) => directProcessCalls.push(args),
        ensureSourceServerWorkspacePackagesBuiltImpl: async () => {},
        pmExecScriptImpl: async (input) => packageManagerCalls.push(input),
      },
    );
    assert.deepEqual(result, { ran: true, reason: 'runtime-typecheck-ok' });
    assert.deepEqual(directProcessCalls, []);
    assert.equal(packageManagerCalls.length, 1);
    assert.equal(packageManagerCalls[0].script, 'typecheck:runtime');
  });
});

test('server restart preflight refreshes provider clients before runtime validation without coupling it to migration application', async (t) => {
  await withTempServerDir(t, async (serverDir) => {
    await writeFile(join(serverDir, 'package.json'), JSON.stringify({
      private: true,
      scripts: {
        'generate:providers': 'generate-all-provider-clients',
        'typecheck:runtime': 'runtime-only-typecheck',
      },
    }));
    const calls = [];
    const serverEnv = {};
    const boundary = {
      ensureSourceServerWorkspacePackagesBuiltImpl: async (input) => calls.push({ workspace: input }),
      pmExecScriptImpl: async ({ script }) => calls.push(script),
    };

    await preflightDevServerRestart(
      {
        serverDir,
        serverEnv,
        reloadMigrationMode: 'skip',
        consoleImpl: { log() {} },
      },
      boundary,
    );
    assert.deepEqual(
      calls,
      [
        {
          workspace: {
            runtimeBackedStart: false,
            serverDir,
            env: serverEnv,
            quiet: false,
          },
        },
        'generate:providers',
        'typecheck:runtime',
      ],
      'source workspace outputs must be published before generated provider inputs and the check-only typecheck',
    );

    calls.length = 0;
    await preflightDevServerRestart(
      {
        serverDir,
        serverEnv,
        reloadMigrationMode: 'apply',
        consoleImpl: { log() {} },
      },
      boundary,
    );
    assert.deepEqual(calls.map((call) => typeof call === 'string' ? call : 'workspace'), [
      'workspace',
      'generate:providers',
      'typecheck:runtime',
    ]);

    calls.length = 0;
    await preflightDevServerRestart(
      {
        serverDir,
        serverEnv,
        reloadMigrationMode: 'apply',
        consoleImpl: { log() {} },
      },
      boundary,
    );
    assert.deepEqual(calls.map((call) => typeof call === 'string' ? call : 'workspace'), [
      'workspace',
      'generate:providers',
      'typecheck:runtime',
    ]);
  });
});

test('server restart preflight stops before generation and validation when source workspace preparation fails', async (t) => {
  await withTempServerDir(t, async (serverDir) => {
    await writeFile(join(serverDir, 'package.json'), JSON.stringify({
      private: true,
      scripts: {
        'generate:providers': 'generate-all-provider-clients',
        'typecheck:runtime': 'runtime-only-typecheck',
      },
    }));
    const workspaceFailure = new Error('protocol output publication failed');
    const packageManagerCalls = [];

    await assert.rejects(
      () => preflightDevServerRestart(
        { serverDir, serverEnv: {}, consoleImpl: { log() {} } },
        {
          ensureSourceServerWorkspacePackagesBuiltImpl: async () => {
            throw workspaceFailure;
          },
          pmExecScriptImpl: async (input) => packageManagerCalls.push(input),
        },
      ),
      (error) => error === workspaceFailure,
    );
    assert.deepEqual(
      packageManagerCalls,
      [],
      'provider generation and runtime validation must not run against stale workspace outputs',
    );
  });
});

test('server restart preflight consumes the parent-start marker once before watcher reloads', async (t) => {
  await withTempServerDir(t, async (serverDir) => {
    await writeFile(join(serverDir, 'package.json'), JSON.stringify({
      private: true,
      scripts: { 'typecheck:runtime': 'runtime-only-typecheck' },
    }));
    const serverEnv = { HAPPIER_STACK_SERVER_RESTART_PREFLIGHT_ALREADY_DONE: '1' };
    const packageManagerCalls = [];
    const boundary = {
      ensureSourceServerWorkspacePackagesBuiltImpl: async () => {},
      pmExecScriptImpl: async (input) => packageManagerCalls.push(input),
    };

    assert.deepEqual(
      await preflightDevServerRestart({ serverDir, serverEnv, consoleImpl: { log() {} } }, boundary),
      { ran: false, reason: 'already-done' },
    );
    assert.equal(serverEnv.HAPPIER_STACK_SERVER_RESTART_PREFLIGHT_ALREADY_DONE, undefined);
    assert.deepEqual(
      await preflightDevServerRestart({ serverDir, serverEnv, consoleImpl: { log() {} } }, boundary),
      { ran: true, reason: 'runtime-typecheck-ok' },
    );
    assert.equal(packageManagerCalls.length, 1);
  });
});

test('disabled server restart preflight consumes the parent marker without invoking the package boundary', async (t) => {
  await withTempServerDir(t, async (serverDir) => {
    const serverEnv = {
      HAPPIER_STACK_SERVER_RESTART_PREFLIGHT: '0',
      HAPPIER_STACK_SERVER_RESTART_PREFLIGHT_ALREADY_DONE: '1',
    };
    let packageManagerCalls = 0;

    assert.deepEqual(
      await preflightDevServerRestart(
        { serverDir, serverEnv, consoleImpl: { log() {} } },
        { pmExecScriptImpl: async () => { packageManagerCalls += 1; } },
      ),
      { ran: false, reason: 'disabled' },
    );
    assert.equal(serverEnv.HAPPIER_STACK_SERVER_RESTART_PREFLIGHT_ALREADY_DONE, undefined);
    assert.equal(packageManagerCalls, 0);
  });
});

test('stopped-stack restart consumes parent preflight marker before spawn and preserves the next watcher preflight', async (t) => {
  await withTempServerDir(t, async (serverDir) => {
    await writeFile(join(serverDir, 'package.json'), JSON.stringify({
      private: true,
      scripts: { 'typecheck:runtime': 'runtime-only-typecheck' },
    }));
    const packageManagerCalls = [];
    const boundary = {
      ensureSourceServerWorkspacePackagesBuiltImpl: async () => {},
      pmExecScriptImpl: async (input) => packageManagerCalls.push(input),
    };
    let stopped = false;
    let workspaceAdmissions = 0;
    let spawnedEnv;
    const baseEnv = {
      HAPPIER_STACK_MANAGED_INFRA: '0',
      HAPPIER_STACK_PRISMA_MIGRATE: '0',
      HAPPIER_STACK_SERVER_RESTART_PREFLIGHT_ALREADY_DONE: '1',
    };

    await startDevServer(
      {
        serverComponentName: 'happier-server',
        serverDir,
        autostart: { stackName: 'start-test', baseDir: serverDir },
        baseEnv,
        serverPort: 34567,
        internalServerUrl: 'http://127.0.0.1:34567',
        publicServerUrl: 'http://localhost:34567',
        envPath: join(serverDir, 'env'),
        stackMode: true,
        runtimeStatePath: join(serverDir, 'stack.runtime.json'),
        serverAlreadyRunning: false,
        restart: true,
        children: [],
        quiet: true,
      },
      {
        ensureDepsInstalledImpl: async () => {},
        ensureSourceServerWorkspacePackagesBuiltImpl: async () => { workspaceAdmissions += 1; },
        preflightDevServerRestartImpl: async (input) => preflightDevServerRestart(input, boundary),
        stopStackOwnedServerForRestartImpl: async () => { stopped = true; },
        pmSpawnScriptImpl: async ({ env }) => {
          spawnedEnv = env;
          return { pid: 2001, exitCode: null };
        },
        waitForServerReadyImpl: async () => {},
        assertServerPortOwnedBySpawnedProcessGroupImpl: async () => 3001,
        recordStackRuntimeServerActivationImpl: async () => {},
      },
    );

    assert.equal(stopped, false, 'a stopped stack must not authorize destructive cleanup');
    assert.equal(spawnedEnv.HAPPIER_STACK_SERVER_RESTART_PREFLIGHT_ALREADY_DONE, undefined);
    assert.equal(baseEnv.HAPPIER_STACK_SERVER_RESTART_PREFLIGHT_ALREADY_DONE, undefined);
    assert.deepEqual(packageManagerCalls, [], 'the parent marker suppresses only the startup preflight');
    assert.equal(workspaceAdmissions, 1, 'already-completed preflight must fall back to source declaration admission');

    assert.deepEqual(
      await preflightDevServerRestart({ serverDir, serverEnv: spawnedEnv, consoleImpl: { log() {} } }, boundary),
      { ran: true, reason: 'runtime-typecheck-ok' },
    );
    assert.equal(packageManagerCalls.length, 1, 'the first watcher reload must run its own preflight');
  });
});

test('dev server startup gives the spawned server the stack-owned canonical origin, not the public ingress', async (t) => {
  await withTempServerDir(t, async (serverDir) => {
    let spawnedEnv;

    await startDevServer(
      {
        serverComponentName: 'happier-server',
        serverDir,
        autostart: { stackName: 'agent-qa', baseDir: serverDir },
        baseEnv: {
          HAPPIER_STACK_MANAGED_INFRA: '0',
          HAPPIER_STACK_PRISMA_MIGRATE: '0',
        },
        serverPort: 34567,
        internalServerUrl: 'http://127.0.0.1:34567',
        canonicalServerUrl: 'http://happier-agent-qa.localhost:34567',
        publicServerUrl: 'https://relay.example.test',
        envPath: join(serverDir, 'env'),
        stackMode: true,
        runtimeStatePath: join(serverDir, 'stack.runtime.json'),
        serverAlreadyRunning: false,
        restart: false,
        children: [],
        quiet: true,
      },
      {
        ensureDepsInstalledImpl: async () => {},
        ensureSourceServerWorkspacePackagesBuiltImpl: async () => {},
        preflightDevServerRestartImpl: async () => ({ ran: false, reason: 'disabled' }),
        stopStackOwnedServerForRestartImpl: async () => {},
        pmSpawnScriptImpl: async ({ env }) => {
          spawnedEnv = env;
          return { pid: 2001, exitCode: null };
        },
        waitForServerReadyImpl: async () => {},
        assertServerPortOwnedBySpawnedProcessGroupImpl: async () => 3001,
        recordStackRuntimeServerActivationImpl: async () => {},
      },
    );

    assert.equal(spawnedEnv.HAPPIER_CANONICAL_SERVER_URL, 'http://happier-agent-qa.localhost:34567');
    assert.equal(spawnedEnv.HAPPIER_PUBLIC_SERVER_URL, 'https://relay.example.test');
    // Local dev servers are not self-hosted installs; they stay out of the instance heartbeat count.
    assert.equal(spawnedEnv.HAPPIER_INSTANCE_PING, '0');
  });
});

test('disabled stopped-stack restart consumes the parent preflight marker from child and orchestration environments', async (t) => {
  await withTempServerDir(t, async (serverDir) => {
    const baseEnv = {
      HAPPIER_STACK_MANAGED_INFRA: '0',
      HAPPIER_STACK_PRISMA_MIGRATE: '0',
      HAPPIER_STACK_SERVER_RESTART_PREFLIGHT: '0',
      HAPPIER_STACK_SERVER_RESTART_PREFLIGHT_ALREADY_DONE: '1',
    };
    let stopped = false;
    let workspaceAdmissions = 0;
    let spawnedEnv;

    await startDevServer(
      {
        serverComponentName: 'happier-server',
        serverDir,
        autostart: { stackName: 'start-test', baseDir: serverDir },
        baseEnv,
        serverPort: 34567,
        internalServerUrl: 'http://127.0.0.1:34567',
        publicServerUrl: 'http://localhost:34567',
        envPath: join(serverDir, 'env'),
        stackMode: true,
        runtimeStatePath: join(serverDir, 'stack.runtime.json'),
        serverAlreadyRunning: false,
        restart: true,
        children: [],
        quiet: true,
      },
      {
        ensureDepsInstalledImpl: async () => {},
        ensureSourceServerWorkspacePackagesBuiltImpl: async () => { workspaceAdmissions += 1; },
        preflightDevServerRestartImpl: preflightDevServerRestart,
        stopStackOwnedServerForRestartImpl: async () => { stopped = true; },
        pmSpawnScriptImpl: async ({ env }) => {
          spawnedEnv = env;
          return { pid: 2001, exitCode: null };
        },
        waitForServerReadyImpl: async () => {},
        assertServerPortOwnedBySpawnedProcessGroupImpl: async () => 3001,
        recordStackRuntimeServerActivationImpl: async () => {},
      },
    );

    assert.equal(stopped, false);
    assert.equal(spawnedEnv.HAPPIER_STACK_SERVER_RESTART_PREFLIGHT_ALREADY_DONE, undefined);
    assert.equal(baseEnv.HAPPIER_STACK_SERVER_RESTART_PREFLIGHT_ALREADY_DONE, undefined);
    assert.equal(workspaceAdmissions, 1, 'disabled preflight must fall back to source declaration admission');
  });
});

test('stopped-stack restart delegates declaration admission once to a running runtime preflight', async (t) => {
  await withTempServerDir(t, async (serverDir) => {
    const calls = [];
    await startDevServer(
      {
        serverComponentName: 'happier-server',
        serverDir,
        autostart: { stackName: 'start-test', baseDir: serverDir },
        baseEnv: { HAPPIER_STACK_MANAGED_INFRA: '0', HAPPIER_STACK_PRISMA_MIGRATE: '0' },
        serverPort: 34567,
        internalServerUrl: 'http://127.0.0.1:34567',
        publicServerUrl: 'http://localhost:34567',
        envPath: join(serverDir, 'env'),
        stackMode: true,
        runtimeStatePath: join(serverDir, 'stack.runtime.json'),
        serverAlreadyRunning: false,
        restart: true,
        children: [],
        quiet: true,
      },
      {
        ensureDepsInstalledImpl: async () => { calls.push('deps'); },
        ensureSourceServerWorkspacePackagesBuiltImpl: async () => { calls.push('workspace'); },
        preflightDevServerRestartImpl: async () => {
          calls.push('preflight');
          return { ran: true, reason: 'runtime-typecheck-ok' };
        },
        stopStackOwnedServerForRestartImpl: async () => { calls.push('stop'); },
        pmSpawnScriptImpl: async () => {
          calls.push('spawn');
          return { pid: 2001, exitCode: null };
        },
        waitForServerReadyImpl: async () => { calls.push('ready'); },
        assertServerPortOwnedBySpawnedProcessGroupImpl: async () => 3001,
        recordStackRuntimeServerActivationImpl: async () => {},
      },
    );

    assert.deepEqual(calls, ['deps', 'preflight', 'spawn', 'ready']);
  });
});

test('watch startup admits last-green workspace output and leaves refresh to the reload owner', async (t) => {
  await withTempServerDir(t, async (serverDir) => {
    const calls = [];
    const child = { pid: 2001, exitCode: null };

    const result = await startDevServer(
      {
        serverComponentName: 'happier-server',
        serverDir,
        autostart: { stackName: 'start-test', baseDir: serverDir },
        baseEnv: { HAPPIER_STACK_MANAGED_INFRA: '0', HAPPIER_STACK_PRISMA_MIGRATE: '0' },
        serverPort: 34567,
        internalServerUrl: 'http://127.0.0.1:34567',
        publicServerUrl: 'http://localhost:34567',
        envPath: join(serverDir, 'env'),
        stackMode: true,
        runtimeStatePath: join(serverDir, 'stack.runtime.json'),
        serverAlreadyRunning: false,
        restart: true,
        admitPriorBuildsImmediately: true,
        children: [],
        quiet: true,
      },
      {
        ensureDepsInstalledImpl: async (_dir, _label, options) => {
          calls.push('deps');
          assert.equal(options.refreshExisting, false);
          assert.equal(options.prepareComponentOutputs, false);
        },
        ensureSourceServerWorkspacePackagesBuiltImpl: async ({ startup, refresh }) => {
          assert.equal(startup, true);
          assert.equal(refresh, null);
          calls.push('workspace');
        },
        preflightDevServerRestartImpl: async () => {
          throw new Error('watch startup must not run a runtime typecheck after current workspace publication');
        },
        pmSpawnScriptImpl: async () => {
          calls.push('spawn');
          return child;
        },
        waitForServerReadyImpl: async () => { calls.push('ready'); },
        assertServerPortOwnedBySpawnedProcessGroupImpl: async () => 3001,
        recordStackRuntimeServerActivationImpl: async () => {},
      },
    );

    assert.equal(result.serverProc, child);
    assert.deepEqual(calls, ['deps', 'workspace', 'spawn', 'ready']);
  });
});

test('watch startup exposes source workspace admission failures for the canonical reload owner', async (t) => {
  await withTempServerDir(t, async (serverDir) => {
    const workspaceFailure = new Error('current protocol declaration is not runnable');
    workspaceFailure.code = 'EEXIT';

    await assert.rejects(
      () => startDevServer(
        {
          serverComponentName: 'happier-server-light',
          serverDir,
          autostart: { stackName: 'start-test', baseDir: serverDir },
          baseEnv: {},
          serverPort: 34567,
          internalServerUrl: 'http://127.0.0.1:34567',
          publicServerUrl: 'http://localhost:34567',
          envPath: join(serverDir, 'env'),
          stackMode: true,
          runtimeStatePath: join(serverDir, 'stack.runtime.json'),
          serverAlreadyRunning: false,
          restart: true,
          admitPriorBuildsImmediately: true,
          children: [],
          quiet: true,
        },
        {
          ensureDepsInstalledImpl: async () => {},
          ensureSourceServerWorkspacePackagesBuiltImpl: async () => {
            throw workspaceFailure;
          },
        },
      ),
      (error) => (
        error === workspaceFailure
        && error.devServerWorkspaceAdmissionFailure?.stage === 'workspace-admission'
        && error.devServerWorkspaceAdmissionFailure.serverEnv
        && typeof error.devServerWorkspaceAdmissionFailure.serverScript === 'string'
      ),
    );
  });
});

test('watch startup preserves non-build workspace configuration failures', async (t) => {
  await withTempServerDir(t, async (serverDir) => {
    const configurationFailure = new Error('workspace package has no build script');

    await assert.rejects(
      () => startDevServer(
        {
          serverComponentName: 'happier-server-light',
          serverDir,
          autostart: { stackName: 'start-test', baseDir: serverDir },
          baseEnv: {},
          serverPort: 34567,
          internalServerUrl: 'http://127.0.0.1:34567',
          publicServerUrl: 'http://localhost:34567',
          envPath: join(serverDir, 'env'),
          stackMode: true,
          runtimeStatePath: join(serverDir, 'stack.runtime.json'),
          serverAlreadyRunning: false,
          restart: true,
          admitPriorBuildsImmediately: true,
          children: [],
          quiet: true,
        },
        {
          ensureDepsInstalledImpl: async () => {},
          ensureSourceServerWorkspacePackagesBuiltImpl: async () => {
            throw configurationFailure;
          },
        },
      ),
      (error) => error === configurationFailure && !error.devServerWorkspaceAdmissionFailure,
    );
  });
});

test('server reload owner cold-starts after a failed watch admission', async () => {
  const children = [];
  const serverProcRef = { current: null };
  const child = {
    pid: 2001,
    exitCode: null,
    once() {},
    off() {},
  };
  const spawned = [];
  const executor = createDevServerReloadExecutor(
    {
      enabled: true,
      stackMode: false,
      serverComponentName: 'happier-server-light',
      serverDir: '/tmp/server',
      serverPort: 34567,
      internalServerUrl: 'http://127.0.0.1:34567',
      serverScript: 'dev',
      serverEnv: {},
      runtimeStatePath: null,
      stackName: 'watch-test',
      envPath: '/tmp/watch-test/env',
      children,
      serverProcRef,
      isShuttingDown: () => false,
    },
    {
      pmSpawnScriptImpl: async (input) => {
        spawned.push(input);
        return child;
      },
      waitForServerReadyImpl: async () => {},
      listListenPidsWithStatusImpl: async () => ({ status: 'ok', supported: true, pids: [2001] }),
      getProcessGroupIdImpl: async () => 2001,
    },
  );

  const result = await executor.restart({
    generation: 1,
    changedDescriptors: ['server:app'],
    descriptorEvidenceConclusive: true,
    allowSupersededActivation: true,
  });

  assert.deepEqual(result, { restarted: true });
  assert.equal(serverProcRef.current, child);
  assert.deepEqual(children, [child]);
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].script, 'dev');
});

test('a watched source server restart reclaims its superseded bundle after activation',
  { skip: process.platform !== 'linux' }, async (t) => {
    const fixture = await createTempFixture(t);
    const stacksRoot = fixture.path('stacks');
    const stackBaseDir = fixture.path('stacks/dev');
    const [obsolete, successor] = await Promise.all(['old', 'new'].map(async (name, index) => {
      const serverDir = fixture.path('stacks/source-bundles', `runtime-${name}`);
      const entrypoint = join(serverDir, 'entry.mjs');
      const completion = join(serverDir, 'source-bundle.json');
      await mkdir(serverDir, { recursive: true });
      await writeFile(entrypoint, 'export {};');
      await writeFile(completion, JSON.stringify({ component: 'server', serverDir, entrypoint }));
      await utimes(completion, index + 1, index + 1);
      return { serverDir, entrypoint };
    }));
    await mkdir(stackBaseDir, { recursive: true });
    assert.deepEqual((await reclaimSourceBundles({ stacksRoot })).sharedRoots, [obsolete.serverDir]);
    const next = { pid: 2001, exitCode: null, once() {}, off() {} };
    const executor = createDevServerReloadExecutor({
      enabled: true,
      stackMode: true,
      serverComponentName: 'happier-server-light',
      serverDir: fixture.root,
      serverPort: 34567,
      internalServerUrl: 'http://127.0.0.1:34567',
      serverEnv: {},
      runtimeStatePath: join(stackBaseDir, 'stack.runtime.json'),
      stackName: 'dev',
      children: [],
      serverProcRef: { current: null },
      sourceRuntimeOptions: { stackBaseDir, repoDir: fixture.root },
      sourceRuntimeLaunchSpec: { ...successor, source: 'runtime', migration: { mode: 'disabled' } },
    }, {
      spawnPriorRuntimeServerImpl: async () => {
        assert.ok(existsSync(obsolete.entrypoint), 'reclamation waits for replacement activation');
        return next;
      },
      waitForServerReadyImpl: async () => {},
      listListenPidsWithStatusImpl: async () => ({ status: 'ok', supported: true, pids: [next.pid] }),
      getProcessGroupIdImpl: async () => next.pid,
      logger: { log() {}, error() {} },
    });
    assert.deepEqual(await executor.restart({ generation: 1, allowSupersededActivation: true }), { restarted: true });
    assert.ok(existsSync(successor.entrypoint));
    assert.equal(existsSync(obsolete.entrypoint), false);
  });

test('stopped-stack restart admits source declarations once when runtime preflight has no build script', async (t) => {
  await withTempServerDir(t, async (serverDir) => {
    await writeFile(join(serverDir, 'package.json'), JSON.stringify({ private: true, scripts: {} }));
    const calls = [];
    await startDevServer(
      {
        serverComponentName: 'happier-server',
        serverDir,
        autostart: { stackName: 'start-test', baseDir: serverDir },
        baseEnv: { HAPPIER_STACK_MANAGED_INFRA: '0', HAPPIER_STACK_PRISMA_MIGRATE: '0' },
        serverPort: 34567,
        internalServerUrl: 'http://127.0.0.1:34567',
        publicServerUrl: 'http://localhost:34567',
        envPath: join(serverDir, 'env'),
        stackMode: true,
        runtimeStatePath: join(serverDir, 'stack.runtime.json'),
        serverAlreadyRunning: false,
        restart: true,
        children: [],
        quiet: true,
      },
      {
        ensureDepsInstalledImpl: async () => {},
        ensureSourceServerWorkspacePackagesBuiltImpl: async () => { calls.push('workspace'); },
        preflightDevServerRestartImpl: async (input) => {
          const result = await preflightDevServerRestart(input);
          calls.push(result.reason);
          return result;
        },
        pmSpawnScriptImpl: async () => {
          calls.push('spawn');
          return { pid: 2001, exitCode: null };
        },
        waitForServerReadyImpl: async () => {},
        assertServerPortOwnedBySpawnedProcessGroupImpl: async () => 3001,
        recordStackRuntimeServerActivationImpl: async () => {},
      },
    );

    assert.deepEqual(calls, ['missing-build-script', 'workspace', 'spawn']);
  });
});

async function withTempServerDir(t, fn) {
  const dir = await mkdtemp(join(tmpdir(), 'hstack-dev-server-watch-'));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return await fn(dir);
}

test('startDevServer prepares dependencies before full-server infrastructure and migration side effects', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ status: 'ok', service: 'happier-server' }));
  await withTempServerDir(t, async (serverDir) => {
    const sideEffects = [];
    await startDevServer(
      {
        serverComponentName: 'happier-server',
        serverDir,
        autostart: { stackName: 'start-test', baseDir: serverDir },
        baseEnv: {
          HAPPIER_STACK_MANAGED_INFRA: '1',
          HAPPIER_STACK_PRISMA_MIGRATE: '1',
        },
        serverPort: 34567,
        internalServerUrl: 'http://127.0.0.1:34567',
        internalServerUrl: 'http://127.0.0.1:34567',
        publicServerUrl: 'http://localhost:34567',
        envPath: join(serverDir, 'env'),
        stackMode: true,
        runtimeStatePath: join(serverDir, 'stack.runtime.json'),
        serverAlreadyRunning: true,
        restart: false,
        children: [],
        quiet: true,
      },
      {
        ensureDepsInstalledImpl: async () => sideEffects.push('dependencies'),
        ensureHappyServerManagedInfraImpl: async () => {
          sideEffects.push('infrastructure');
          return { env: {} };
        },
        applyHappyServerMigrationsImpl: async () => sideEffects.push('migration'),
      },
    );

    assert.deepEqual(sideEffects, ['dependencies', 'infrastructure', 'migration']);
  });
});

test('startDevServer admits migrations from the resolved server env, including shared database ownership', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ status: 'ok', service: 'happier-server' }));
  await withTempServerDir(t, async (serverDir) => {
    const sourceEnvPath = join(serverDir, 'source.env');
    await writeFile(sourceEnvPath, 'HAPPIER_DB_PROVIDER=postgres\nDATABASE_URL=postgresql://fixture@host/dev\nHANDY_MASTER_SECRET=fixture-only-secret\n');
    for (const overrides of [
      { HAPPIER_STACK_SHARED_DB_SOURCE_STACK: 'dev', HAPPIER_STACK_SHARED_DB_SOURCE_ENV_FILE: sourceEnvPath },
      { RUN_MIGRATIONS: 'false' },
    ]) {
      const migrations = [];
      await startDevServer({
        serverComponentName: 'happier-server', serverDir,
        internalServerUrl: 'http://127.0.0.1:34567',
        autostart: { stackName: 'start-test', baseDir: serverDir },
        baseEnv: { HAPPIER_STACK_MANAGED_INFRA: '0', HAPPIER_STACK_PRISMA_MIGRATE: '1', ...overrides },
        serverPort: 34567, internalServerUrl: 'http://127.0.0.1:34567',
        publicServerUrl: 'http://localhost:34567', envPath: join(serverDir, 'env'),
        stackMode: true, runtimeStatePath: join(serverDir, 'stack.runtime.json'),
        serverAlreadyRunning: true, restart: false, children: [], quiet: true,
      }, {
        // Dependency installation and database deployment are external side effects.
        ensureDepsInstalledImpl: async () => {},
        applyHappyServerMigrationsImpl: async () => migrations.push('deployment'),
      });
      assert.deepEqual(migrations, []);
    }
  });
});

test('cold start of a captured SQLite server runs its external migration once', async (t) => {
  await assertCapturedColdStartMigration(t, 'sqlite');
});

test('cold start of a captured PGlite server still migrates after preflight defers', async (t) => {
  await assertCapturedColdStartMigration(t, 'pglite');
});

async function assertCapturedColdStartMigration(t, dbProvider) {
  await withTempServerDir(t, async (stackBaseDir) => {
    const bundleDir = join(stackBaseDir, 'bundle');
    const serverDir = join(bundleDir, 'apps', 'server');
    const entrypoint = join(serverDir, 'dist', 'main.mjs');
    const migrationScript = join(serverDir, 'scripts', 'migrate.mjs');
    const invocations = join(stackBaseDir, 'migration-invocations');
    const identity = 'fixture-source-generation';
    await mkdir(join(serverDir, 'dist'), { recursive: true });
    await mkdir(join(serverDir, 'scripts'), { recursive: true });
    await mkdir(join(stackBaseDir, 'source-runtime'));
    // Use real child processes. The fixture sidecar records each invocation instead of opening a database.
    await writeFile(entrypoint, 'process.stdin.resume(); setInterval(() => {}, 60_000);\n');
    await writeFile(migrationScript, `import { appendFileSync } from 'node:fs';
      appendFileSync(${JSON.stringify(invocations)}, 'migration\\n');\n`);
    await writeFile(join(bundleDir, 'source-bundle.json'), JSON.stringify({ identity, entrypoint, serverDir,
      serverComponent: 'happier-server-light', dbProvider,
      migration: { mode: 'external', command: migrationScript, cwd: serverDir } }));
    await writeFile(join(stackBaseDir, 'source-runtime', 'selected-server.json'), JSON.stringify({ entrypoint }));

    const children = [];
    try {
      await startDevServer({
        autostart: { baseDir: stackBaseDir, stackName: 'captured-server-fixture' },
        baseEnv: { HAPPIER_DB_PROVIDER: dbProvider, RUN_MIGRATIONS: '1' },
        serverDir,
        serverComponentName: 'happier-server-light',
        serverPort: 34567,
        internalServerUrl: 'http://127.0.0.1:34567',
        sourceRuntimeOptions: { stackBaseDir, logger: { log() {} } },
        preparedSourceIdentity: identity,
        children,
        quiet: true,
      }, {
        // The fixture uses no listener. Keep OS readiness and port ownership outside the test.
        waitForServerReadyImpl: async () => {},
        assertServerPortOwnedBySpawnedProcessGroupImpl: async () => null,
      });
      assert.equal(await readFile(invocations, 'utf8'), 'migration\n');
    } finally {
      for (const child of children) await killProcessTree(child, 'SIGTERM');
    }
  });
}

test('startDevServer validates workspace package exports before spawning a server process', async (t) => {
  await withTempServerDir(t, async (serverDir) => {
    const calls = [];
    const child = { pid: 2001, exitCode: null, kill() {} };
    let spawnOnLine = null;

    const result = await startDevServer(
      {
        serverComponentName: 'happier-server',
        serverDir,
        autostart: { stackName: 'start-test', baseDir: serverDir },
        baseEnv: { HAPPIER_STACK_MANAGED_INFRA: '0', HAPPIER_STACK_PRISMA_MIGRATE: '0' },
        serverPort: 34567,
        internalServerUrl: 'http://127.0.0.1:34567',
        publicServerUrl: 'http://localhost:34567',
        envPath: join(serverDir, 'env'),
        stackMode: true,
        runtimeStatePath: join(serverDir, 'stack.runtime.json'),
        serverAlreadyRunning: false,
        restart: false,
        admitPriorBuildsImmediately: true,
        children: [],
        quiet: true,
      },
      {
        ensureDepsInstalledImpl: async (_dir, _label, options) => {
          calls.push('deps');
          assert.equal(options.refreshExisting, false);
          assert.equal(options.prepareComponentOutputs, false);
        },
        ensureSourceServerWorkspacePackagesBuiltImpl: async ({ serverDir: dir }) => {
          calls.push('workspace');
          assert.equal(dir, serverDir);
        },
        pmSpawnScriptImpl: async ({ options }) => {
          calls.push('spawn');
          spawnOnLine = options?.onLine;
          spawnOnLine?.({ line: '{"happierStackTransition":"migration_started"}' });
          return child;
        },
        waitForServerReadyImpl: async (_url, options) => {
          calls.push('ready');
          assert.equal(options?.startupDeadline?.getPhase(), 'migration');
          spawnOnLine?.({ line: '{"happierStackTransition":"migration_completed"}' });
          assert.equal(options?.startupDeadline?.getPhase(), 'readiness');
        },
        assertServerPortOwnedBySpawnedProcessGroupImpl: async () => {
          calls.push('ownership');
        },
        recordStackRuntimeServerActivationImpl: async () => {
          calls.push('record');
        },
      },
    );

    assert.equal(result.serverProc, child);
    assert.equal(typeof spawnOnLine, 'function');
    assert.deepEqual(calls, ['deps', 'workspace', 'spawn', 'ready', 'ownership', 'record']);
  });
});

test('startDevServer boots an admitted prior runtime before source preparation and leaves source reload env current', async (t) => {
  for (const serverComponentName of ['happier-server-light', 'happier-server']) {
  await withTempServerDir(t, async (serverDir) => {
    const calls = [];
    const child = { pid: 2001, exitCode: null, kill() {} };
    const runtimeServerDir = join(serverDir, 'prior-runtime', 'server');
    const priorRuntimeServerLaunchSpec = {
      source: 'runtime',
      serverDir: runtimeServerDir,
      command: join(runtimeServerDir, 'happier-server'),
      args: [],
    };

    const result = await startDevServer(
      {
        serverComponentName,
        serverDir,
        autostart: { stackName: 'start-test', baseDir: serverDir },
        baseEnv: { HAPPIER_STACK_MANAGED_INFRA: '0',
          ...(serverComponentName === 'happier-server' ? {
            HAPPIER_DB_PROVIDER: 'postgres', DATABASE_URL: 'postgresql://fixture@localhost/lastgreen',
          } : {}) },
        serverPort: 34567,
        internalServerUrl: 'http://127.0.0.1:34567',
        publicServerUrl: 'http://localhost:34567',
        envPath: join(serverDir, 'env'),
        stackMode: true,
        runtimeStatePath: join(serverDir, 'stack.runtime.json'),
        serverAlreadyRunning: false,
        restart: false,
        admitPriorBuildsImmediately: true,
        priorRuntimeServerLaunchSpec,
        children: [],
        quiet: true,
      },
      {
        ensureDepsInstalledImpl: async () => {
          throw new Error('source dependency preparation must stay in the background refresh');
        },
        applyHappyServerMigrationsImpl: async () => {
          throw new Error('current source migrations must stay in the background refresh');
        },
        ensureSourceServerWorkspacePackagesBuiltImpl: async () => {
          throw new Error('source workspace builds must stay in the background refresh');
        },
        pmSpawnScriptImpl: async () => {
          throw new Error('the source server must not be the cold-start availability gate');
        },
        spawnPriorRuntimeServerImpl: ({ launchSpec, env }) => {
          calls.push('spawn-runtime');
          assert.equal(launchSpec, priorRuntimeServerLaunchSpec);
          assert.equal(env.HAPPIER_SQLITE_AUTO_MIGRATE, '0');
          assert.equal(env.RUN_MIGRATIONS, 'false');
          if (serverComponentName === 'happier-server-light') {
            assert.equal(env.HAPPIER_SQLITE_MIGRATIONS_DIR, join(runtimeServerDir, 'prisma', 'sqlite', 'migrations'));
          }
          return child;
        },
        waitForServerReadyImpl: async () => calls.push('ready'),
        assertServerPortOwnedBySpawnedProcessGroupImpl: async () => {
          calls.push('ownership');
          return 3001;
        },
        recordStackRuntimeServerActivationImpl: async () => calls.push('record'),
      },
    );

    assert.equal(result.serverProc, child);
    assert.equal(result.bootstrapSource, 'runtime');
    assert.equal(result.serverEnv.DATABASE_URL, serverComponentName === 'happier-server'
      ? 'postgresql://fixture@localhost/lastgreen' : undefined);
    assert.equal(result.serverEnv.HAPPIER_SQLITE_MIGRATIONS_DIR, undefined);
    assert.deepEqual(calls, ['spawn-runtime', 'ready', 'ownership', 'record']);
  });
  }
});

test('startDevServer keeps prior runtime availability while publishing current source outputs before source fallback', async (t) => {
  await withTempServerDir(t, async (serverDir) => {
    const calls = [];
    const children = [];
    const priorChild = { pid: 2001, exitCode: 1 };
    const sourceChild = { pid: 2002, exitCode: null, kill() {} };
    const runtimeServerDir = join(serverDir, 'prior-runtime', 'server');
    let readyCount = 0;

    const result = await startDevServer(
      {
        serverComponentName: 'happier-server-light',
        serverDir,
        autostart: { stackName: 'start-test', baseDir: serverDir },
        baseEnv: {},
        serverPort: 34567,
        internalServerUrl: 'http://127.0.0.1:34567',
        publicServerUrl: 'http://localhost:34567',
        envPath: join(serverDir, 'env'),
        stackMode: true,
        runtimeStatePath: join(serverDir, 'stack.runtime.json'),
        serverAlreadyRunning: false,
        restart: false,
        admitPriorBuildsImmediately: true,
        priorRuntimeServerLaunchSpec: {
          source: 'runtime',
          serverDir: runtimeServerDir,
          command: join(runtimeServerDir, 'happier-server'),
          args: [],
        },
        children,
        quiet: true,
      },
      {
        ensureDepsInstalledImpl: async (_dir, _label, options) => {
          calls.push(options.refreshExisting === false ? 'deps:prior' : 'deps:fresh');
        },
        ensureSourceServerWorkspacePackagesBuiltImpl: async () => {
          calls.push('workspace:fresh');
        },
        spawnPriorRuntimeServerImpl: async () => {
          calls.push('spawn:runtime');
          return priorChild;
        },
        pmSpawnScriptImpl: async () => {
          calls.push('spawn:source');
          return sourceChild;
        },
        waitForServerReadyImpl: async () => {
          readyCount += 1;
          calls.push(`ready:${readyCount}`);
          if (readyCount === 1) throw new Error('prior runtime failed after restart');
        },
        assertServerPortOwnedBySpawnedProcessGroupImpl: async () => 3002,
        recordStackRuntimeServerActivationImpl: async () => calls.push('record'),
        killProcessGroupOwnedByStackImpl: async () => ({ killed: false, reason: 'already-exited' }),
      },
    );

    assert.equal(result.serverProc, sourceChild);
    assert.equal(result.bootstrapSource, 'source');
    assert.deepEqual(children, [sourceChild]);
    assert.deepEqual(calls, [
      'spawn:runtime',
      'ready:1',
      'deps:prior',
      'workspace:fresh',
      'spawn:source',
      'ready:2',
      'record',
    ]);
  });
});

test('startDevServer refreshes current source outputs before retrying a failed admitted generation', async (t) => {
  await withTempServerDir(t, async (serverDir) => {
    const calls = [];
    const children = [];
    const firstChild = { pid: 2001, exitCode: 1 };
    const secondChild = { pid: 2002, exitCode: null };
    let spawnCount = 0;
    let readyCount = 0;

    const result = await startDevServer(
      {
        serverComponentName: 'happier-server',
        serverDir,
        autostart: { stackName: 'start-test', baseDir: serverDir },
        baseEnv: { HAPPIER_STACK_MANAGED_INFRA: '0', HAPPIER_STACK_PRISMA_MIGRATE: '0' },
        serverPort: 34567,
        internalServerUrl: 'http://127.0.0.1:34567',
        publicServerUrl: 'http://localhost:34567',
        envPath: join(serverDir, 'env'),
        stackMode: true,
        runtimeStatePath: join(serverDir, 'stack.runtime.json'),
        serverAlreadyRunning: false,
        restart: false,
        admitPriorBuildsImmediately: true,
        children,
        quiet: true,
      },
      {
        ensureDepsInstalledImpl: async (_dir, _label, options) => {
          calls.push(options.refreshExisting === false ? 'deps:prior' : 'deps:fresh');
        },
        ensureSourceServerWorkspacePackagesBuiltImpl: async () => {
          calls.push('workspace:fresh');
        },
        pmSpawnScriptImpl: async () => {
          spawnCount += 1;
          calls.push(`spawn:${spawnCount}`);
          return spawnCount === 1 ? firstChild : secondChild;
        },
        waitForServerReadyImpl: async () => {
          readyCount += 1;
          calls.push(`ready:${readyCount}`);
          if (readyCount === 1) throw new Error('prior generation is incompatible');
        },
        assertServerPortOwnedBySpawnedProcessGroupImpl: async () => 3002,
        recordStackRuntimeServerActivationImpl: async () => calls.push('record'),
        killProcessGroupOwnedByStackImpl: async () => ({ killed: false, reason: 'already-exited' }),
      },
    );

    assert.equal(result.serverProc, secondChild);
    assert.deepEqual(children, [secondChild]);
    assert.deepEqual(calls, [
      'deps:prior',
      'workspace:fresh',
      'spawn:1',
      'ready:1',
      'deps:fresh',
      'workspace:fresh',
      'spawn:2',
      'ready:2',
      'record',
    ]);
  });
});

test('startDevServer surfaces typed cleanup-incomplete truth when provisional termination is unconfirmed', async (t) => {
  await withTempServerDir(t, async (serverDir) => {
    const child = { pid: 2001, exitCode: null };
    const children = [];
    const readinessError = Object.assign(new Error('readiness failed'), { code: 'ESERVERREADINESS' });

    await assert.rejects(
      () => startDevServer(
        {
          serverComponentName: 'happier-server',
          serverDir,
          autostart: { stackName: 'start-test', baseDir: serverDir },
          baseEnv: { HAPPIER_STACK_MANAGED_INFRA: '0', HAPPIER_STACK_PRISMA_MIGRATE: '0' },
          serverPort: 34567,
          internalServerUrl: 'http://127.0.0.1:34567',
          publicServerUrl: 'http://localhost:34567',
          envPath: join(serverDir, 'env'),
          stackMode: true,
          runtimeStatePath: join(serverDir, 'stack.runtime.json'),
          serverAlreadyRunning: false,
          restart: false,
          children,
          quiet: true,
        },
        {
          ensureDepsInstalledImpl: async () => {},
          ensureSourceServerWorkspacePackagesBuiltImpl: async () => {},
          pmSpawnScriptImpl: async () => child,
          waitForServerReadyImpl: async () => { throw readinessError; },
          killProcessGroupOwnedByStackImpl: async () => ({ killed: true, reason: 'killed_pid_only' }),
          killSpawnedChildImpl: async () => ({ ok: false }),
        },
      ),
      (error) => error?.code === 'ESERVERPROVISIONINGCLEANUPINCOMPLETE'
        && error?.cause === readinessError,
    );

    assert.deepEqual(children, [child], 'unconfirmed child ownership must remain visible for operator attention');
  });
});

test('startDevServer records the listener pid separately from the server wrapper pid', async (t) => {
  await withTempServerDir(t, async (serverDir) => {
    const child = { pid: 2001, exitCode: null, kill() {} };
    const updates = [];

    await startDevServer(
      {
        serverComponentName: 'happier-server',
        serverDir,
        autostart: { stackName: 'start-test', baseDir: serverDir },
        baseEnv: { HAPPIER_STACK_MANAGED_INFRA: '0', HAPPIER_STACK_PRISMA_MIGRATE: '0' },
        serverPort: 34567,
        internalServerUrl: 'http://127.0.0.1:34567',
        publicServerUrl: 'http://localhost:34567',
        envPath: join(serverDir, 'env'),
        stackMode: true,
        runtimeStatePath: join(serverDir, 'stack.runtime.json'),
        serverAlreadyRunning: false,
        restart: false,
        children: [],
        quiet: true,
      },
      {
        ensureDepsInstalledImpl: async () => {},
        ensureSourceServerWorkspacePackagesBuiltImpl: async () => {},
        pmSpawnScriptImpl: async () => child,
        waitForServerReadyImpl: async () => {},
        assertServerPortOwnedBySpawnedProcessGroupImpl: async () => 3001,
        recordStackRuntimeServerActivationImpl: async (_statePath, activation) => {
          updates.push(activation);
        },
      },
    );

    assert.deepEqual(updates, [
      {
        listenerPid: 3001,
        wrapperPid: 2001,
        stablePort: 34567,
        backendPort: null,
        proxyPid: null,
        drainingPid: null,
        mode: 'direct',
        restartMode: null,
        reloadGeneration: null,
        fallbackReason: null,
        clearProxyState: true,
      },
    ]);
  });
});

test('startDevServer directFallback activation does not publish proxy backend authority', async (t) => {
  await withTempServerDir(t, async (serverDir) => {
    const updates = [];

    await startDevServer(
      {
        serverComponentName: 'happier-server',
        serverDir,
        autostart: { stackName: 'start-test', baseDir: serverDir },
        baseEnv: { HAPPIER_STACK_MANAGED_INFRA: '0', HAPPIER_STACK_PRISMA_MIGRATE: '0' },
        serverPort: 34567,
        serverBindPort: 34567,
        internalServerUrl: 'http://127.0.0.1:34567',
        publicServerUrl: 'http://localhost:34567',
        envPath: join(serverDir, 'env'),
        stackMode: true,
        runtimeStatePath: join(serverDir, 'stack.runtime.json'),
        serverAlreadyRunning: false,
        restart: false,
        children: [],
        quiet: true,
        serverProxyRuntime: {
          enabled: true,
          proxyPid: null,
          mode: 'directFallback',
          fallbackReason: 'proxy unavailable',
        },
      },
      {
        ensureDepsInstalledImpl: async () => {},
        ensureSourceServerWorkspacePackagesBuiltImpl: async () => {},
        pmSpawnScriptImpl: async () => ({ pid: 2001, exitCode: null }),
        waitForServerReadyImpl: async () => {},
        assertServerPortOwnedBySpawnedProcessGroupImpl: async () => 3001,
        recordStackRuntimeServerActivationImpl: async (_path, activation) => {
          updates.push(activation);
        },
      },
    );

    assert.equal(updates[0]?.listenerPid, 3001);
    assert.equal(updates[0]?.wrapperPid, 2001);
    assert.equal(updates[0]?.proxyPid, null);
    assert.equal(updates[0]?.backendPort, null);
    assert.equal(updates[0]?.stablePort, 34567);
    assert.equal(updates[0]?.mode, 'directFallback');
    assert.equal(updates[0]?.fallbackReason, 'proxy unavailable');
  });
});

for (const mode of ['direct', 'proxy', 'directFallback']) {
  test(`startDevServer surfaces ${mode} runtime publication failure without terminating the active child`, async (t) => {
    await withTempServerDir(t, async (serverDir) => {
      const children = [];
      const killedPids = [];
      const child = {
        pid: 2001,
        exitCode: null,
        kill() {
          killedPids.push(this.pid);
        },
      };

      await assert.rejects(
        () => startDevServer(
          {
            serverComponentName: 'happier-server',
            serverDir,
            autostart: { stackName: 'start-test', baseDir: serverDir },
            baseEnv: { HAPPIER_STACK_MANAGED_INFRA: '0', HAPPIER_STACK_PRISMA_MIGRATE: '0' },
            serverPort: 34567,
            serverBindPort: mode === 'proxy' ? 34568 : 34567,
            internalServerUrl: `http://127.0.0.1:${mode === 'proxy' ? 34568 : 34567}`,
            publicServerUrl: 'http://localhost:34567',
            envPath: join(serverDir, 'env'),
            stackMode: true,
            runtimeStatePath: join(serverDir, 'stack.runtime.json'),
            serverAlreadyRunning: false,
            restart: false,
            children,
            quiet: true,
            serverProxyRuntime: mode === 'proxy'
              ? { enabled: true, proxyPid: 4001, mode: 'proxy' }
              : mode === 'directFallback'
                ? { enabled: true, proxyPid: null, mode: 'directFallback', fallbackReason: 'proxy unavailable' }
                : null,
          },
          {
            ensureDepsInstalledImpl: async () => {},
            ensureSourceServerWorkspacePackagesBuiltImpl: async () => {},
            pmSpawnScriptImpl: async () => child,
            waitForServerReadyImpl: async () => {},
            assertServerPortOwnedBySpawnedProcessGroupImpl: async () => 3001,
            recordStackRuntimeServerActivationImpl: async (_statePath, activation) => {
              const error = new Error('runtime publication unavailable');
              error.code = 'ESERVERRUNTIMEPROJECTION';
              error.serverActivationCommitted = true;
              error.authoritativeServerPid = activation.listenerPid;
              error.authoritativeServerWrapperPid = activation.wrapperPid;
              error.serverMode = activation.mode;
              throw error;
            },
          },
        ),
        (error) => error?.code === 'ESERVERRUNTIMEPROJECTION'
          && error?.serverActivationCommitted === true
          && error?.authoritativeServerPid === 3001
          && error?.authoritativeServerWrapperPid === 2001
          && error?.serverMode === mode
          && /runtime publication unavailable/.test(error.message),
      );

      assert.deepEqual(children, [child]);
      assert.deepEqual(killedPids, []);
    });
  });
}

test('resolveStackOwnedServerListenPid returns a stack-owned listener for stale runtime repair', async () => {
  const pid = await resolveStackOwnedServerListenPid(
    { serverPort: 34567, stackName: 'watch-test', envPath: '/tmp/watch-test/env' },
    {
      listListenPidsImpl: async () => [2222],
      isPidOwnedByStackImpl: async (candidate) => Number(candidate) === 2222,
      getProcessGroupIdImpl: async () => 2222,
    },
  );

  assert.equal(pid, 2222);
});

test('resolveStackOwnedServerRuntimePid requires alive runtime PID ownership and listener evidence', async () => {
  const pid = await resolveStackOwnedServerRuntimePid(
    { runtimeServerPid: 1234, serverPort: 34567, stackName: 'watch-test', envPath: '/tmp/watch-test/env' },
    {
      isPidAliveImpl: () => true,
      isPidOwnedByStackImpl: async () => false,
      resolveStackOwnedServerListenPidImpl: async () => null,
    },
  );

  assert.equal(pid, null);
});

test('resolveStackOwnedServerRuntimePid repairs stale runtime PID from stack-owned listener evidence', async () => {
  const pid = await resolveStackOwnedServerRuntimePid(
    { runtimeServerPid: 1234, serverPort: 34567, stackName: 'watch-test', envPath: '/tmp/watch-test/env' },
    {
      isPidAliveImpl: () => false,
      isPidOwnedByStackImpl: async () => false,
      resolveStackOwnedServerListenPidImpl: async () => 2222,
    },
  );

  assert.equal(pid, 2222);
});

test('resolveStackOwnedServerRuntimePid returns the listener identity when a wrapper leads the listener process group', async () => {
  const pid = await resolveStackOwnedServerRuntimePid(
    { runtimeServerPid: 1234, serverPort: 34567, stackName: 'watch-test', envPath: '/tmp/watch-test/env' },
    {
      isPidAliveImpl: () => true,
      isPidOwnedByStackImpl: async () => true,
      listListenPidsImpl: async () => [2222],
      getProcessGroupIdImpl: async (candidate) => {
        if (Number(candidate) === 1234 || Number(candidate) === 2222) return 7000;
        return Number(candidate);
      },
      resolveStackOwnedServerListenPidImpl: async () => null,
    },
  );

  assert.equal(pid, 2222);
});

test('stopStackOwnedServerForRestart terminates through the listener identity when a wrapper leads the process group', async () => {
  const killed = [];
  const result = await stopStackOwnedServerForRestart(
    { pid: 1234, serverPort: 34567, stackName: 'watch-test', envPath: '/tmp/watch-test/env', label: 'server' },
    {
      isPidAliveImpl: () => true,
      isPidOwnedByStackImpl: async () => true,
      listListenPidsImpl: async () => [2222],
      getProcessGroupIdImpl: async (candidate) => {
        if (Number(candidate) === 1234 || Number(candidate) === 2222) return 7000;
        return Number(candidate);
      },
      killProcessGroupOwnedByStackImpl: async (pid) => {
        killed.push(Number(pid));
        return { killed: Number(pid) === 2222 };
      },
      waitForTcpPortFreeImpl: async () => ({ status: 'free' }),
    },
  );

  assert.deepEqual(killed, [2222]);
  assert.deepEqual(result, { stopped: true, pid: 1234 });
});

test('stopStackOwnedServerForRestart repairs stale stack-owned listeners before waiting for port release', async () => {
  const killed = [];
  const waited = [];

  const result = await stopStackOwnedServerForRestart(
    { pid: 1234, serverPort: 34567, stackName: 'watch-test', envPath: '/tmp/watch-test/env', label: 'server' },
    {
      isPidAliveImpl: () => true,
      isPidOwnedByStackImpl: async () => true,
      listListenPidsWithStatusImpl: async (_port, options) => ({
        status: 'ok',
        supported: true,
        pids: options.processGroupId ? [] : [2222],
      }),
      getProcessGroupIdImpl: async (candidate) => Number(candidate),
      observeTcpPortAvailabilityImpl: async () => ({ status: 'occupied', reason: 'address-in-use' }),
      killProcessGroupOwnedByStackImpl: async (pid) => {
        killed.push(pid);
        return { killed: pid === 2222, reason: pid === 2222 ? 'killed_pgid' : 'not_owned' };
      },
      resolveStackOwnedServerListenPidImpl: async () => 2222,
      waitForTcpPortFreeImpl: async (port) => {
        waited.push(port);
        return { status: 'free' };
      },
    },
  );

  assert.equal(result.stopped, true);
  assert.deepEqual(killed, [2222]);
  assert.deepEqual(waited, [34567]);
});

test('post-stop release refuses legacy Boolean evidence', async () => {
  await assert.rejects(
    () => stopStackOwnedServerForRestart(
      { pid: null, serverPort: 34567, stackName: 'watch-test', envPath: '/tmp/watch-test/env' },
      {
        waitForTcpPortFreeImpl: async () => true,
      },
    ),
    (error) => error?.code === 'ESERVERBACKENDPORTOCCUPIED',
  );
});

test('provisional cleanup uses the canonical tree terminator instead of direct child kill', async () => {
  const child = { pid: 201, exitCode: null, kill() { assert.fail('direct child kill is not tree-safe'); } };
  const children = [child];
  const treeSignals = [];

  const cleaned = await cleanupProvisionalServerChild({
    child,
    children,
    stackName: 'watch-test',
    envPath: '/tmp/watch-test.env',
    env: { HAPPIER_SERVER_SHUTDOWN_DEADLINE_MS: '1200' },
    killProcessGroupOwnedByStackImpl: async () => ({ killed: false }),
    killSpawnedChildImpl: async (_child, signal, options) => {
      treeSignals.push([signal, options]);
      child.exitCode = 0;
      return { ok: true, signal };
    },
  });

  assert.equal(cleaned, true);
  assert.deepEqual(treeSignals, [['SIGTERM', { graceMs: 1450 }]]);
  assert.deepEqual(children, []);
});

test('successful provisional ownership cleanup consumes canonical server grace without fallback', async () => {
  const child = { pid: 202, exitCode: null };
  const children = [child];
  const ownershipKills = [];

  const cleaned = await cleanupProvisionalServerChild({
    child,
    children,
    stackName: 'watch-test',
    envPath: '/tmp/watch-test.env',
    env: { HAPPIER_SERVER_SHUTDOWN_DEADLINE_MS: '1200' },
    killProcessGroupOwnedByStackImpl: async (pid, options) => {
      ownershipKills.push({ pid, options });
      return { killed: true, reason: 'killed_pgid' };
    },
    killSpawnedChildImpl: async () => assert.fail('successful ownership cleanup must not call fallback'),
  });

  assert.equal(cleaned, true);
  assert.deepEqual(ownershipKills, [{
    pid: 202,
    options: {
      stackName: 'watch-test',
      envPath: '/tmp/watch-test.env',
      label: 'server',
      json: false,
      graceMs: 1450,
    },
  }]);
  assert.deepEqual(children, []);
});

test('startDevServer keeps a ready server when listener-ownership discovery is inconclusive', async (t) => {
  await withTempServerDir(t, async (serverDir) => {
    const child = { pid: 2001, exitCode: null, kill() {} };
    const killed = [];
    const spawns = [];
    let recorded = null;

    const result = await startDevServer(
      {
        serverComponentName: 'happier-server',
        serverDir,
        autostart: { stackName: 'start-test', baseDir: serverDir },
        baseEnv: { HAPPIER_STACK_MANAGED_INFRA: '0', HAPPIER_STACK_PRISMA_MIGRATE: '0' },
        serverPort: 34567,
        internalServerUrl: 'http://127.0.0.1:34567',
        publicServerUrl: 'http://localhost:34567',
        envPath: join(serverDir, 'env'),
        stackMode: true,
        runtimeStatePath: join(serverDir, 'stack.runtime.json'),
        serverAlreadyRunning: false,
        restart: false,
        admitPriorBuildsImmediately: true,
        children: [],
        quiet: true,
      },
      {
        ensureDepsInstalledImpl: async () => {},
        ensureSourceServerWorkspacePackagesBuiltImpl: async () => {},
        pmSpawnScriptImpl: async () => {
          spawns.push('server');
          return child;
        },
        waitForServerReadyImpl: async () => {},
        // Only the OS listener-discovery boundary is stubbed; the ownership decision below it is real.
        assertServerPortOwnedBySpawnedProcessGroupImpl: async ({ serverPort, spawnedPid }) => (
          await resolveSpawnedProcessGroupListenPid(
            { port: serverPort, spawnedPid },
            {
              listenerOwnershipTimeoutMs: 60,
              listenerOwnershipRetryDelayMs: 0,
              listListenPidsWithStatusImpl: async () => ({
                status: 'timeout',
                supported: true,
                pids: [],
                reason: 'listener-discovery-timeout',
              }),
              getProcessGroupIdImpl: async () => 4242,
            },
          )
        ),
        killProcessGroupOwnedByStackImpl: async (pid) => {
          killed.push(pid);
          return { killed: true };
        },
        killSpawnedChildImpl: async (pid) => {
          killed.push(pid);
          return { killed: true };
        },
        recordStackRuntimeServerActivationImpl: async (_statePath, activation) => {
          recorded = activation;
        },
      },
    );

    assert.equal(result.serverProc, child, 'a server that already passed readiness must survive an inconclusive probe');
    assert.deepEqual(killed, [], 'an inconclusive diagnostic must not terminate the server it failed to describe');
    assert.deepEqual(spawns, ['server'], 'the ready server must not be discarded and respawned');
    assert.equal(recorded?.listenerPid, null, 'an unproven listener PID must never be recorded as a kill target');
    assert.equal(recorded?.wrapperPid, child.pid, 'the PID we actually spawned stays recorded so stop/restart remain complete');
  });
});

// ORCH-INFRA 2026-12-23: main-live restarted its Home every ~40 s while every reload
// selected the same captured generation, dropping daemon sockets for no new code.
test('a server reload that prepares the running source generation keeps the running server', async () => {
  const running = { pid: 2101, exitCode: null, once() {}, off() {} };
  const launch = identity => ({ identity, source: 'runtime', serverDir: '/tmp/server', migration: { mode: 'disabled' } });
  let prepared = launch('gen-a');
  const spawned = [];
  const executor = createDevServerReloadExecutor({
    enabled: true, stackMode: false, serverComponentName: 'happier-server-light', serverDir: '/tmp/server',
    serverPort: 34567, internalServerUrl: 'http://127.0.0.1:34567', serverEnv: {}, runtimeStatePath: null,
    stackName: 'watch-test', children: [running], serverProcRef: { current: running },
    sourceRuntimeOptions: { stackBaseDir: '/tmp/watch-test', repoDir: '/tmp' }, sourceRuntimeLaunchSpec: launch('gen-a'),
  }, {
    preflightDevServerRestartImpl: async () => ({ sourceRuntimeLaunchSpec: prepared }),
    spawnPriorRuntimeServerImpl: async () => { spawned.push(true); return running; },
    logger: { log() {}, error() {} },
  });
  const unchanged = await executor.build({ generation: 2, changedDescriptors: ['shared:protocol'] });
  assert.equal(unchanged.skipped, true);
  assert.equal(spawned.length, 0);

  prepared = launch('gen-b');
  const changed = await executor.build({ generation: 3, changedDescriptors: ['server:app'] });
  assert.notEqual(changed.skipped, true);
});

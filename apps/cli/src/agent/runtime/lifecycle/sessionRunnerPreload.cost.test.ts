import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

import { projectPath } from '@/projectPath';
import { withTempDir } from '@/testkit/fs/tempDir';

const cliRoot = projectPath();
const repoRoot = resolve(cliRoot, '../..');
const { build } = createRequire(join(cliRoot, 'package.json'))('esbuild') as typeof import('esbuild');
const execFileAsync = promisify(execFile);

const SESSION_RUNNER_PRELOAD = 'src/agent/runtime/lifecycle/sessionRunnerPreload.ts';

/** Only code loaded at start counts: a dynamic import, or a `require` inside a source function, waits for its first use. */
const leaveLazyCodeOut: import('esbuild').Plugin = {
  name: 'leave-lazy-code-out',
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /.*/ }, ({ kind, importer, path }) => {
      const source = importer.replaceAll('\\', '/');
      const lazy = kind === 'dynamic-import' || (kind === 'require-call' && source.endsWith('.ts'));
      return lazy && !source.endsWith(SESSION_RUNNER_PRELOAD) ? { path, external: true } : undefined;
    });
  },
};

async function readEagerStaticGraphs(
  entryPoints: readonly string[],
): Promise<ReadonlyMap<string, readonly string[]>> {
  const { metafile } = await build({
    absWorkingDir: cliRoot,
    entryPoints: [...entryPoints],
    outdir: 'unused-preload-runner-cost',
    platform: 'node',
    format: 'esm',
    bundle: true,
    splitting: true,
    write: false,
    metafile: true,
    conditions: ['happier-source'],
    external: ['onnxruntime-node', '*.node'],
    logLevel: 'silent',
    plugins: [leaveLazyCodeOut],
  });
  const inputs = metafile!.inputs;
  const result = new Map<string, readonly string[]>();
  for (const entryPoint of entryPoints) {
    const eager = new Set<string>();
    const pending = [entryPoint];
    if (entryPoint === SESSION_RUNNER_PRELOAD) {
      for (const dep of inputs[SESSION_RUNNER_PRELOAD]?.imports ?? []) {
        if (dep.kind === 'dynamic-import' && !dep.external) pending.push(dep.path);
      }
    }
    while (pending.length > 0) {
      const current = pending.pop()!;
      if (eager.has(current)) continue;
      eager.add(current);
      for (const dep of inputs[current]?.imports ?? []) {
        if (!dep.external && dep.kind !== 'dynamic-import') pending.push(dep.path);
      }
    }
    result.set(entryPoint, [...eager].map((p) => p.replaceAll('\\', '/')));
  }
  return result;
}

describe('session runner preload module graph and lazy-boundary cost contracts', () => {
  it('keeps cold-unused registry, workflow, session-holder, and attach subtrees out of preloadSessionRunner and slimmed leaves', async () => {
    const entries = [
      SESSION_RUNNER_PRELOAD,
      'src/agent/runtime/bridges/session/SessionHostBridge.ts',
      'src/plugins/projection/registry/projectManifestAgentContribution.ts',
      'src/agent/runtime/session/process/runnerAgentSessionBootstrap.ts',
      'src/capabilities/cliAuth/shared.ts',
      'src/capabilities/cliAuth/probeNativeLoginMetadata.ts',
      'src/capabilities/cliAuth/githubCliFallback.ts',
      'src/daemon/spawn/sessionInitialAccessFile.ts',
      'src/plugins/projection/registry/merged.ts',
    ] as const;
    const graphs = await readEagerStaticGraphs(entries);

    const preload = graphs.get(SESSION_RUNNER_PRELOAD)!;
    const forbiddenInPreload = [
      'packages/protocol/src/workflows/workflowPluginSourceV1.ts',
      'src/plugins/projection/registry/builtIn/snapshot.ts',
      'src/plugins/runtime/reload/controller.ts',
      'src/subprocess/supervision/sessionHolder.ts',
      'src/agent/runtime/sessionAttach.ts',
      'packages/iroh-native/',
    ];
    for (const token of forbiddenInPreload) {
      expect(
        preload.filter((p) => p.includes(token)),
        `preloadSessionRunner must not eagerly pull ${token}`,
      ).toEqual([]);
    }
    // 2,240 files on 25 December 2026. About 270 are the whole Agents package: loading only the part needed here
    // saved memory but made the first start of a Session slower, so it stays.
    expect(preload.length).toBeLessThanOrEqual(2_300);

    const bridge = graphs.get('src/agent/runtime/bridges/session/SessionHostBridge.ts')!;
    expect(bridge.filter((p) =>
      p.includes('sessionAttach')
      || p.includes('runtimeLease')
      || p.includes('withHostSession')
      || p.includes('packages/protocol/')
      || p.includes('/zod/'),
    )).toEqual([]);
    expect(bridge.length).toBeLessThanOrEqual(10);

    const manifestAgent = graphs.get('src/plugins/projection/registry/projectManifestAgentContribution.ts')!;
    expect(manifestAgent.filter((p) =>
      p.includes('sessionHolder')
      || p.includes('packages/iroh-native/')
      || p.includes('packages/cli-common/src/agents/'),
    )).toEqual([]);
    expect(manifestAgent.length).toBeLessThanOrEqual(220);

    const runnerBootstrap = graphs.get('src/agent/runtime/session/process/runnerAgentSessionBootstrap.ts')!;
    expect(runnerBootstrap.filter((p) =>
      p.includes('agentRuntimeRunnerProtocol')
      || p.includes('privateBearerFile')
      || p.includes('/zod/'),
    )).toEqual([]);
    expect(runnerBootstrap.length).toBeLessThanOrEqual(10);

    const cliAuthShared = graphs.get('src/capabilities/cliAuth/shared.ts')!;
    expect(cliAuthShared.filter((p) =>
      p.includes('sessionHolder')
      || p.includes('terminateProcessTree')
      || p.includes('packages/cli-common/src/agents/')
      || p.includes('packages/cli-common/src/process/'),
    )).toEqual([]);
    expect(cliAuthShared.length).toBeLessThanOrEqual(10);

    const probeNative = graphs.get('src/capabilities/cliAuth/probeNativeLoginMetadata.ts')!;
    expect(probeNative.filter((p) =>
      p.includes('packages/cli-common/src/agents/')
      || p.includes('plugin-sdk/dist/fs')
      || p.includes('githubCliFallback'),
    )).toEqual([]);
    expect(probeNative.length).toBeLessThanOrEqual(10);

    const ghFallback = graphs.get('src/capabilities/cliAuth/githubCliFallback.ts')!;
    expect(ghFallback.filter((p) => p.includes('packages/cli-common/src/agents/index.ts'))).toEqual([]);

    const initialAccess = graphs.get('src/daemon/spawn/sessionInitialAccessFile.ts')!;
    expect(initialAccess.filter((p) =>
      p.includes('sessionInitialAccessDraftV1') || p.includes('/zod/'),
    )).toEqual([]);
    expect(initialAccess.length).toBeLessThanOrEqual(25);

    const merged = graphs.get('src/plugins/projection/registry/merged.ts')!;
    expect(merged.filter((p) =>
      p.includes('resolveBuiltInContributions')
      || p.includes('workflowPluginSourceV1')
      || p.endsWith('/selected.ts'),
    )).toEqual([]);
    expect(merged.length).toBeLessThanOrEqual(10);
  }, 180_000);

  it('evaluates preloadSessionRunner in a fresh subprocess without loading deferred heavy modules', async () => {
    const preloadUrl = pathToFileURL(resolve(cliRoot, SESSION_RUNNER_PRELOAD)).href;
    await withTempDir('happier-preload-cost-', async (home) => {
      const script = `
        import { registerHooks } from 'node:module';
        const forbidden = [
          'workflowPluginSourceV1',
          'builtIn/snapshot',
          'reload/controller',
          'sessionHolder',
          '/sessionAttach.ts',
          'iroh-native',
        ];
        const hits = new Set();
        registerHooks({
          load(url, context, next) {
            for (const token of forbidden) {
              if (url.includes(token)) hits.add(token);
            }
            return next(url, context);
          },
        });
        const { preloadSessionRunner } = await import(${JSON.stringify(preloadUrl)});
        await preloadSessionRunner();
        console.log('FORBIDDEN_HITS=' + JSON.stringify([...hits].sort()));
      `;
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([k]) => !k.startsWith('HAPPIER_') && k !== 'NODE_OPTIONS' && k !== 'DEBUG'),
      );
      const { stdout } = await execFileAsync(process.execPath, [
        '--conditions=happier-source',
        '--import', resolve(repoRoot, 'packages/cli-common/registerSourceRuntime.mjs'),
        '--input-type=module', '-e', script,
      ], {
        cwd: repoRoot,
        env: {
          ...env,
          HAPPIER_HOME_DIR: home,
          HAPPIER_SERVER_URL: 'https://runner.test.invalid',
          TSX_TSCONFIG_PATH: resolve(cliRoot, 'tsconfig.json'),
        },
      });
      const line = stdout.split('\n').find((l) => l.startsWith('FORBIDDEN_HITS='));
      expect(line, stdout).toBeDefined();
      expect(JSON.parse(line!.slice('FORBIDDEN_HITS='.length))).toEqual([]);
    });
  }, 120_000);

  it('preserves runtime behavior on deferred async boundaries', async () => {
    const { runAddedHostedSession } = await import('./hostedSessionScope');
    const { readRunnerAgentSessionBootstrap } = await import('@/agent/runtime/session/process/runnerAgentSessionBootstrap');
    const admittedBootstrap = {
      v: 1,
      descriptor: { agentId: 'test-agent', backendId: 'test-agent', pluginId: 'happier.agent.test' },
    } as never;
    const fast = await runAddedHostedSession(
      {
        environment: { ...process.env },
        workingDirectory: process.cwd(),
        end: () => {},
        runnerBootstrap: { path: '/nonexistent/admitted-bootstrap.json', bootstrap: admittedBootstrap },
      },
      () => readRunnerAgentSessionBootstrap('/nonexistent/admitted-bootstrap.json'),
    );
    expect(fast).toBe(admittedBootstrap);

    const { createSessionInitialAccessFile, consumeSessionInitialAccessFile } = await import('@/daemon/spawn/sessionInitialAccessFile');
    await withTempDir('happier-initial-access-', async (home) => {
      const draft = {
        grants: [{ subject: { kind: 'account' as const, accountId: 'recipient' }, accessLevel: 'edit' as const, canApprovePermissions: true }],
      };
      const created = await createSessionInitialAccessFile(home, draft);
      try {
        const consumed = await consumeSessionInitialAccessFile(created.path);
        expect(consumed).toEqual(draft);
      } finally {
        await created.cleanup();
      }
    });

    const { runCliCommandBestEffort } = await import('@/capabilities/cliAuth/shared');
    const probe = await runCliCommandBestEffort({
      resolvedPath: process.execPath,
      args: ['-e', 'process.stdout.write("deferred-ok")'],
      timeoutMs: 10_000,
    });
    expect(probe.ok).toBe(true);
    expect(probe.stdout).toBe('deferred-ok');
  }, 60_000);
});

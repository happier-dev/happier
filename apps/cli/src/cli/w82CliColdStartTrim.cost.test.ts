import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORGANIZATION_POLICY_CLI_ROOT } from '@happier-dev/protocol/actions/specs/organizationPolicyActionIdsV1';
import { BUNDLED_ACTION_CLI_COMMAND_ROOTS } from '@/plugins/projection/registry/sources/generatedBundledPluginManifests';
import { staticCommandDescriptors } from './commandDescriptors';
import { projectPath } from '@/projectPath';
import { captureConsoleLogAndMuteStdout } from '@/testkit/logger/captureOutput';
import {
  copyCliBinRuntimeFiles,
  createCliBinPreflightSandbox,
  runHappierBin,
  writeCliProjectFixture,
} from '../../scripts/__tests__/testkit/cliBinPreflightSandbox';

const cliRoot = projectPath();
const repoRoot = resolve(cliRoot, '../..');
const requireFromCli = createRequire(join(cliRoot, 'package.json'));
const { build } = requireFromCli('esbuild') as typeof import('esbuild');
const cliDistBuildManifest: typeof import('@happier-dev/cli-common/cliDistBuildManifest') =
  requireFromCli('@happier-dev/cli-common/cliDistBuildManifest');
const execFileAsync = promisify(execFile);

async function readEagerStaticGraphs(
  entryPoints: readonly string[],
): Promise<ReadonlyMap<string, readonly string[]>> {
  const { metafile } = await build({
    absWorkingDir: cliRoot,
    entryPoints: [...entryPoints],
    outdir: 'unused-w82-cold-start-cost',
    platform: 'node',
    format: 'esm',
    bundle: true,
    splitting: true,
    write: false,
    metafile: true,
    conditions: ['happier-source'],
    external: ['onnxruntime-node', '*.node'],
    logLevel: 'silent',
  });
  const inputs = metafile!.inputs;
  const result = new Map<string, readonly string[]>();
  for (const entryPoint of entryPoints) {
    const eager = new Set<string>();
    const pending = [entryPoint];
    while (pending.length > 0) {
      const current = pending.pop()!;
      if (eager.has(current)) continue;
      eager.add(current);
      for (const dep of inputs[current]?.imports ?? []) {
        if (!dep.external && dep.kind !== 'dynamic-import') {
          pending.push(dep.path);
        }
      }
    }
    result.set(entryPoint, [...eager].map((p) => p.replaceAll('\\', '/')));
  }
  return result;
}

describe('CLI cold-start trims (bin preflight, index fast dispatch, help lazy load, slim controlClient)', () => {
  afterEach(() => {
    vi.doUnmock('@/plugins/projection/registry/sources/generatedBundledPluginManifests');
    vi.doUnmock('@happier-dev/protocol/actions/specs/organizationPolicyActionIdsV1');
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('defers bin/happier.mjs eager require.resolve preflight on manifest-backed built-dist fast path', () => {
    const { rootDir: tmp, cleanup } = createCliBinPreflightSandbox('happier-bin-fast-path-');
    try {
      const projectRoot = join(tmp, 'apps', 'cli');
      const { binDir } = writeCliProjectFixture({
        projectRoot,
        entrypointDir: 'dist',
        entrypointContent: 'console.log("fast-dist-ok");\n',
      });
      cliDistBuildManifest.writeCliDistBuildManifest(join(projectRoot, 'dist', 'index.mjs'), {
        outputDir: join(projectRoot, 'dist'),
        builtAt: '2026-12-10T00:00:00.000Z',
      });
      copyCliBinRuntimeFiles({ binDir, cliRoot, repoRoot });

      // Intentionally omit @happier-dev/protocol, tweetnacl, base64-js, @noble/hashes:
      // a manifest-backed built-dist fast path must not eagerly walk node_modules before importing index.mjs.
      const res = runHappierBin({ binDir, cwd: projectRoot, args: ['--version'] });
      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout).toContain('fast-dist-ok');
      expect(res.stderr).toBe('');
    } finally {
      cleanup();
    }
  });

  it('still reports helpful missing-dependency reinstall message when manifest-backed dist import fails', () => {
    const { rootDir: tmp, cleanup } = createCliBinPreflightSandbox('happier-bin-fast-error-');
    try {
      const projectRoot = join(tmp, 'apps', 'cli');
      const { binDir } = writeCliProjectFixture({
        projectRoot,
        entrypointDir: 'dist',
        entrypointContent: 'import "@happier-dev/protocol";\nconsole.log("unreachable");\n',
      });
      cliDistBuildManifest.writeCliDistBuildManifest(join(projectRoot, 'dist', 'index.mjs'), {
        outputDir: join(projectRoot, 'dist'),
        builtAt: '2026-12-10T00:00:00.000Z',
      });
      copyCliBinRuntimeFiles({ binDir, cliRoot, repoRoot });

      const res = runHappierBin({ binDir, cwd: projectRoot, args: ['daemon', 'status'] });
      expect(res.status).toBe(1);
      expect(res.stderr).toContain('Missing bundled package: @happier-dev/protocol');
      expect(res.stderr).toContain('Reinstall @happier-dev/cli to repair your installation.');
    } finally {
      cleanup();
    }
  });

  it('enables compile cache before protocol imports and skips organizationPolicyActionIdsV1 on --help and plugins --help', async () => {
    expect(ORGANIZATION_POLICY_CLI_ROOT).toBe('policy');

    const entry = resolve(cliRoot, 'src/index.ts');
    for (const cliArgs of [['--help'], ['plugins', '--help'], ['daemon', '--help']]) {
      const home = mkdtempSync(join(tmpdir(), 'happier-w82-index-help-'));
      try {
        const script = `
          import { writeSync } from 'node:fs';
          import { registerHooks } from 'node:module';
          const forbidden = [
            'organizationPolicyActionIdsV1',
            'generatedBundledPluginManifests',
            '/zod/',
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
          process.on('exit', () => writeSync(2, '\\nW82_FORBIDDEN_HITS=' + JSON.stringify([...hits]) + '\\n'));
          process.argv = [process.execPath, ${JSON.stringify(entry)}, ...${JSON.stringify(cliArgs)}];
          await import(${JSON.stringify(pathToFileURL(entry).href)});
        `;
        const cleanEnv = Object.fromEntries(
          Object.entries(process.env).filter(([k]) => !k.startsWith('HAPPIER_') && k !== 'NODE_OPTIONS' && k !== 'DEBUG'),
        );
        const { stdout, stderr } = await execFileAsync(process.execPath, [
          '--conditions=happier-source',
          '--import', resolve(repoRoot, 'packages/cli-common/registerSourceRuntime.mjs'),
          '--input-type=module', '-e', script,
        ], {
          cwd: repoRoot,
          env: {
            ...cleanEnv,
            HAPPIER_HOME_DIR: home,
            HAPPIER_CLI_RUNTIME_DISABLE: '1',
            HAPPIER_CLI_UPDATE_CHECK: '0',
            TSX_TSCONFIG_PATH: resolve(cliRoot, 'tsconfig.json'),
          },
        });
        expect(stdout.length).toBeGreaterThan(20);
        const line = stderr.split('\n').find((l) => l.startsWith('W82_FORBIDDEN_HITS='));
        expect(line, stderr).toBeDefined();
        const hits: string[] = JSON.parse(line!.slice('W82_FORBIDDEN_HITS='.length));
        if (cliArgs[0] === '--help') {
          // Root help legitimately reads bundled command metadata, but must never load organizationPolicyActionIdsV1 or Zod.
          expect(hits.filter((h) => h !== 'generatedBundledPluginManifests')).toEqual([]);
        } else {
          // Direct static family help (plugins --help, daemon --help) must not load policy protocol, bundled plugin manifests, or Zod.
          expect(hits, `args=${JSON.stringify(cliArgs)}`).toEqual([]);
        }
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }
  }, 120_000);

  it('keeps direct static family help free of generatedBundledPluginManifests and preserves action-root parity', async () => {
    // Parity invariant: no static descriptor with a dedicated help handler is overridden by a root-level Action.
    for (const [root, descriptor] of Object.entries(staticCommandDescriptors)) {
      if (!descriptor.help) continue;
      const route = Object.hasOwn(BUNDLED_ACTION_CLI_COMMAND_ROOTS, root)
        ? BUNDLED_ACTION_CLI_COMMAND_ROOTS[root]
        : undefined;
      if (!route) continue;
      expect(route.hasRootCommand, `static help root "${root}" unexpectedly has hasRootCommand=true`).toBe(false);
      expect(route.secondWords, `static help root "${root}" unexpectedly has secondWords=null`).not.toBeNull();
    }

    vi.resetModules();
    vi.doMock('@/plugins/projection/registry/sources/generatedBundledPluginManifests', () => {
      throw new Error('Direct static family help must not eagerly load generatedBundledPluginManifests');
    });
    const { tryPrintFamilyHelp } = await import('./familyHelp');
    const output = captureConsoleLogAndMuteStdout();
    try {
      expect(await tryPrintFamilyHelp(['plugins', '--help'])).toBe(true);
      expect(await tryPrintFamilyHelp(['daemon', '--help'])).toBe(true);
      const text = [...output.logs, ...output.stdoutChunks].join('\n');
      expect(text).toContain('plugins create <name>');
      expect(text).toContain('happier daemon');
    } finally {
      output.restore();
    }
  });

  it('slims controlHttp, controlLiveness, listDaemonSessions, controlClientCore, controlClient, familyHelp, and pluginsHelp static graphs', async () => {
    const corePath = resolve(cliRoot, 'src/daemon/controlClientCore.ts');
    expect(existsSync(corePath), 'src/daemon/controlClientCore.ts must exist as the canonical lean daemon control owner').toBe(true);

    const entries = [
      'src/cli/familyHelp.ts',
      'src/cli/commands/pluginsHelp.ts',
      'src/daemon/controlHttp.ts',
      'src/daemon/controlLiveness.ts',
      'src/daemon/listDaemonSessions.ts',
      'src/daemon/controlClientCore.ts',
      'src/daemon/controlClient.ts',
    ] as const;
    const graphs = await readEagerStaticGraphs(entries);

    const familyHelp = graphs.get('src/cli/familyHelp.ts')!;
    expect(familyHelp.filter((p) => p.includes('generatedBundledPluginManifests'))).toEqual([]);
    expect(familyHelp.filter((p) => p.includes('resolveCliHappyHomeDir'))).toEqual([]);
    expect(familyHelp.length).toBeLessThanOrEqual(15);

    const pluginsHelp = graphs.get('src/cli/commands/pluginsHelp.ts')!;
    expect(pluginsHelp.filter((p) => p.includes('actions/specs/pluginDevelopment') || p.includes('generatedBundledPluginManifests'))).toEqual([]);
    expect(pluginsHelp.length).toBeLessThanOrEqual(20);
    expect(pluginsHelp.filter((p) => p.includes('/zod/'))).toEqual([]);

    const controlHttp = graphs.get('src/daemon/controlHttp.ts')!;
    expect(controlHttp.filter((p) => p.includes('/zod/'))).toEqual([]);
    expect(controlHttp.filter((p) => p.includes('packages/protocol/'))).toEqual([]);
    expect(controlHttp.filter((p) => p.endsWith('hostedSessionScope.ts'))).toEqual([]);
    expect(controlHttp.length).toBeLessThanOrEqual(25);

    const listSessions = graphs.get('src/daemon/listDaemonSessions.ts')!;
    expect(listSessions.filter((p) => p.includes('/zod/'))).toEqual([]);
    expect(listSessions.filter((p) => p.includes('packages/protocol/'))).toEqual([]);
    expect(listSessions.length).toBeLessThanOrEqual(25);

    const controlLiveness = graphs.get('src/daemon/controlLiveness.ts')!;
    expect(controlLiveness.filter((p) => p.includes('/zod/'))).toEqual([]);
    expect(controlLiveness.filter((p) => p.includes('packages/protocol/'))).toEqual([]);
    expect(controlLiveness.length).toBeLessThanOrEqual(60);

    const controlClientCore = graphs.get('src/daemon/controlClientCore.ts')!;
    expect(controlClientCore.filter((p) => p.includes('/zod/'))).toEqual([]);
    expect(controlClientCore.filter((p) => p.includes('packages/protocol/'))).toEqual([]);
    expect(controlClientCore.filter((p) => p.includes('src/plugins/'))).toEqual([]);
    expect(controlClientCore.length).toBeLessThanOrEqual(80);

    const controlClient = graphs.get('src/daemon/controlClient.ts')!;
    const forbiddenInControlClient = [
      'src/prompts/skills/store/controlRoutes.ts',
      'src/prompts/skills/store/skillStore.ts',
      'src/daemon/connectedServices/runs/materializeContract.ts',
      'src/daemon/sessions/stopSessionContract.ts',
      'src/daemon/sessions/sessionActivityChangedContract.ts',
      'src/daemon/agentRuntime/foregroundAdmissionContract.ts',
      'packages/protocol/src/sessions/control/sessionRunnerRestartV1.ts',
      'packages/protocol/src/sessions/control/sessionRunnerRestartV2.ts',
      'src/plugins/daemon/controlClient.ts',
      'src/daemon/externalActions/signedRootActionClient.ts',
      'src/daemon/resolveComparableCliVersion.ts',
      'src/persistence.ts',
      'src/ui/logger.ts',
    ];
    for (const forbidden of forbiddenInControlClient) {
      expect(
        controlClient.filter((p) => p.endsWith(forbidden)),
        `controlClient.ts must not eagerly import ${forbidden}`,
      ).toEqual([]);
    }
    expect(controlClient.length).toBeLessThanOrEqual(800);
  }, 180_000);

  it('exposes single-owner canonical functions shared between controlClientCore and controlClient', async () => {
    const core = await import('@/daemon/controlClientCore');
    const full = await import('@/daemon/controlClient');
    expect(full.inspectDaemonRunningStateAndCleanupStaleState).toBe(core.inspectDaemonRunningStateAndCleanupStaleState);
    expect(full.checkIfDaemonRunningAndCleanupStaleState).toBe(core.checkIfDaemonRunningAndCleanupStaleState);
    expect(full.stopDaemonHttp).toBe(core.stopDaemonHttp);
    expect(full.restartDaemonHttp).toBe(core.restartDaemonHttp);
    expect(full.stopDaemon).toBe(core.stopDaemon);
    expect(full.forceStopKnownDaemonPid).toBe(core.forceStopKnownDaemonPid);
    expect(full.cleanupDaemonState).toBe(core.cleanupDaemonState);
    expect(full.DaemonStopIncompleteError).toBe(core.DaemonStopIncompleteError);
    expect(full.isDaemonStopIncompleteError).toBe(core.isDaemonStopIncompleteError);

    const home = mkdtempSync(join(tmpdir(), 'happier-w82-core-inspect-'));
    try {
      vi.stubEnv('HAPPIER_HOME_DIR', home);
      const { reloadConfiguration } = await import('@/configuration');
      reloadConfiguration();
      const status = await core.inspectDaemonRunningStateAndCleanupStaleState();
      expect(status).toEqual({ status: 'not-running' });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

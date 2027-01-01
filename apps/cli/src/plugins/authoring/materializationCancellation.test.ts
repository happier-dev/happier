import { existsSync, readFileSync } from 'node:fs';
import nativeFs, { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { projectRuntimePackageContents } from '@happier-dev/cli-common/componentArtifacts';
import { getHappierTempRoot } from '@happier-dev/cli-common/tempDirs';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createDaemonPathPluginChangePreparer } from '@/plugins/daemon/pathChangePreparer';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { createDaemonPluginRegistryRuntimeLifecycle } from '@/plugins/runtime/reload/registryRuntimeLifecycle';
import { executePluginDevLoopAction } from '@/plugins/devLoop/actions';

import { materializeAuthorPackagesInChild } from './materializationProcess';
import { emitSourceAuthorDeclarations } from './sourceDeclarations';
import { materializePrepublicationAuthorWorkspacePackages } from './toolchain';

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException | null)?.code !== 'ESRCH';
  }
}

function isPidRunning(pid: number): boolean {
  if (!isPidAlive(pid)) return false;
  if (process.platform === 'linux') {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const closeParen = stat.lastIndexOf(')');
      if (closeParen >= 0 && stat.slice(closeParen + 2, closeParen + 3) === 'Z') {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

function forceKillPid(pid: number | undefined): void {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 1) return;
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // Already exited.
  }
}

async function waitForPidFile<T>(filePath: string, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(filePath)) {
      const raw = await readFile(filePath, 'utf8').catch(() => '');
      if (raw.trim().endsWith('}')) {
        return JSON.parse(raw) as T;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for child PID file ${filePath}`);
}

async function raceWithCancelTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Timed out waiting for ${label} cancellation after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function listScopedHappierTempEntries(scopedTmp: string): Promise<string[]> {
  const root = getHappierTempRoot(scopedTmp);
  try {
    return await readdir(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return [];
    throw error;
  }
}

async function createMinimalSdkFixture(sdkRoot: string, opts: Readonly<{ withSourceCapture?: boolean }> = {}): Promise<void> {
  await mkdir(join(sdkRoot, 'dist'), { recursive: true });
  const manifest = {
    name: '@happier-dev/plugin-sdk',
    version: '0.0.0',
    type: 'module',
    main: 'dist/index.js',
    types: 'dist/index.d.ts',
    files: ['dist'],
    happier: { publicSdkRelease: { posture: 'developer_preview' } },
  };
  await writeFile(join(sdkRoot, 'package.json'), JSON.stringify(manifest), 'utf8');
  await writeFile(join(sdkRoot, 'dist', 'index.js'), 'export const marker = "p7-cancel";\n', 'utf8');
  await writeFile(join(sdkRoot, 'dist', 'index.d.ts'), 'export declare const marker: string;\n', 'utf8');
  if (opts.withSourceCapture) {
    const sourceRoot = join(sdkRoot, 'dist', '.happier-source');
    await mkdir(join(sourceRoot, 'src'), { recursive: true });
    await writeFile(join(sourceRoot, 'package.json'), JSON.stringify(manifest), 'utf8');
    await writeFile(join(sourceRoot, 'src', 'index.ts'), 'export const marker = "p7-cancel";\n', 'utf8');
    await writeFile(join(sourceRoot, 'tsconfig.json'), JSON.stringify({
      compilerOptions: {
        target: 'es2022',
        module: 'nodenext',
        declaration: true,
        emitDeclarationOnly: true,
        noCheck: true,
        rootDir: '../../src',
        outDir: '..',
      },
      files: ['../../src/index.ts'],
    }), 'utf8');
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('plugin author prepublication materialization & declaration cancellation', () => {
  it.each(['a full disk', 'a cancel'] as const)('leaves nothing that counts as ready after %s while it unpacks the types', async (cause) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-author-unpack-'));
    const scopedTmp = join(root, 'tmp');
    const projectRoot = join(root, 'author');
    const packageName = '@happier-dev/plugin-sdk';
    const srcDir = join(root, 'cli', 'node_modules', packageName);
    // The filesystem is the system boundary: one of the files in the archive meets the fault, the others unpack.
    const open = nativeFs.open;
    const controller = new AbortController();
    let met = 0;
    let packed = false;
    const fault = vi.spyOn(nativeFs, 'open').mockImplementation(async (...args) => {
      if (packed && String(args[0]).includes('.author-declarations-') && String(args[0]).endsWith('second.d.ts')) {
        met += 1;
        if (cause === 'a full disk') throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
        controller.abort();
      }
      return await open(...args);
    });
    // `tar` imports the functions by name.
    syncBuiltinESMExports();
    const repair = () => { fault.mockRestore(); syncBuiltinESMExports(); };
    try {
      await createMinimalSdkFixture(srcDir);
      await writeFile(join(srcDir, 'dist', 'second.d.ts'), 'export declare const second: string;\n', 'utf8');
      await projectRuntimePackageContents(join(root, 'cli'));
      packed = true;
      await Promise.all([mkdir(scopedTmp), mkdir(projectRoot)]);
      vi.stubEnv('TMPDIR', scopedTmp);
      vi.stubEnv('HAPPIER_CLI_SUBPROCESS_PREFER_TSX', '1');
      const materialize = (signal?: AbortSignal) => materializePrepublicationAuthorWorkspacePackages({
        projectRoot, packageNames: [packageName], bundles: [{ packageName, srcDir, destDir: join(root, 'unused') }], ...(signal ? { signal } : {}),
      });

      await expect(materialize(controller.signal)).rejects.toMatchObject({ code: cause === 'a full disk' ? 'ENOSPC' : 'ABORT_ERR' });
      expect(met).toBe(1);
      expect(await readdir(projectRoot)).toEqual([]);
      expect((await listScopedHappierTempEntries(scopedTmp)).filter((name) => name.includes('plugin-author-packages'))).toEqual([]);

      repair();
      const installed = await materialize();
      await expect(readFile(join(installed.packageRootsByName.get(packageName)!, 'dist', 'second.d.ts'), 'utf8')).resolves.toContain('second');
      await installed.cleanup();
    } finally {
      repair();
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it('skips child worker, compiler spawn, and temp staging dirs when AbortSignal is already aborted', async () => {
    const root = await mkdtemp(join(tmpdir(), 'p7-preaborted-'));
    const scopedTmp = join(root, 'tmp');
    const sdkRoot = join(root, 'sdk');
    const projectRoot = join(root, 'author');
    const spawnMarkerPath = join(root, 'spawned.marker');
    const fakeWorkerScript = join(root, 'fake-worker.mjs');
    try {
      await Promise.all([
        mkdir(scopedTmp, { recursive: true }),
        mkdir(projectRoot, { recursive: true }),
        createMinimalSdkFixture(sdkRoot, { withSourceCapture: true }),
      ]);
      await writeFile(fakeWorkerScript, [
        `import { writeFileSync } from 'node:fs';`,
        `writeFileSync(${JSON.stringify(spawnMarkerPath)}, 'spawned');`,
        `process.stdout.write(JSON.stringify({ ok: true, packageNames: ['@happier-dev/plugin-sdk'] }));`,
      ].join('\n'), 'utf8');

      vi.stubEnv('TMPDIR', scopedTmp);
      vi.stubEnv('HAPPIER_CLI_SUBPROCESS_ENTRYPOINT', fakeWorkerScript);
      vi.stubEnv('HAPPIER_CLI_SUBPROCESS_PREFER_TSX', '0');

      const controller = new AbortController();
      controller.abort();

      // 1. Direct worker call must reject before spawning child.
      await expect(
        (materializeAuthorPackagesInChild as unknown as (
          input: Parameters<typeof materializeAuthorPackagesInChild>[0],
          options?: Readonly<{ signal?: AbortSignal }>,
        ) => Promise<readonly string[]>)({
          bundles: [{ packageName: '@happier-dev/plugin-sdk', srcDir: sdkRoot, destDir: join(root, 'unused') }],
          rootPackageNames: ['@happier-dev/plugin-sdk'],
        }, { signal: controller.signal }),
      ).rejects.toMatchObject({ name: 'AbortError', code: 'ABORT_ERR' });
      expect(existsSync(spawnMarkerPath)).toBe(false);

      // 2. Direct declaration emitter must reject before creating temp dir or invoking compiler.
      const compile = vi.fn(async () => undefined);
      await expect(
        (emitSourceAuthorDeclarations as unknown as (
          roots: readonly string[],
          compileFn: typeof compile,
          options?: Readonly<{ signal?: AbortSignal }>,
        ) => Promise<void>)([sdkRoot], compile, { signal: controller.signal }),
      ).rejects.toMatchObject({ name: 'AbortError', code: 'ABORT_ERR' });
      expect(compile).not.toHaveBeenCalled();

      // 3. Top-level materializer must reject before creating temp staging dir or spawning worker.
      await expect(
        (materializePrepublicationAuthorWorkspacePackages as unknown as (
          params: Parameters<typeof materializePrepublicationAuthorWorkspacePackages>[0] & Readonly<{ signal?: AbortSignal }>,
        ) => ReturnType<typeof materializePrepublicationAuthorWorkspacePackages>)({
          projectRoot,
          packageNames: ['@happier-dev/plugin-sdk'],
          bundles: [{ packageName: '@happier-dev/plugin-sdk', srcDir: sdkRoot, destDir: join(root, 'unused') }],
          signal: controller.signal,
        }),
      ).rejects.toMatchObject({ name: 'AbortError', code: 'ABORT_ERR' });
      expect(existsSync(spawnMarkerPath)).toBe(false);
      expect(await listScopedHappierTempEntries(scopedTmp)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('kills a hanging materialization worker process tree on mid-flight abort, cleans staging dir, and settles with AbortError', async () => {
    const root = await mkdtemp(join(tmpdir(), 'p7-worker-abort-'));
    const scopedTmp = join(root, 'tmp');
    const sdkRoot = join(root, 'sdk');
    const projectRoot = join(root, 'author');
    const pidFile = join(root, 'worker-pids.json');
    const hangingWorkerScript = join(root, 'hanging-worker.mjs');
    let observedPids: { workerPid: number; grandchildPid: number } | undefined;
    try {
      await Promise.all([
        mkdir(scopedTmp, { recursive: true }),
        mkdir(projectRoot, { recursive: true }),
        createMinimalSdkFixture(sdkRoot),
      ]);
      await writeFile(hangingWorkerScript, [
        `import { spawn } from 'node:child_process';`,
        `import { writeFileSync } from 'node:fs';`,
        `const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });`,
        `writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ workerPid: process.pid, grandchildPid: grandchild.pid }));`,
        `setInterval(() => {}, 1000);`,
      ].join('\n'), 'utf8');

      vi.stubEnv('TMPDIR', scopedTmp);
      vi.stubEnv('HAPPIER_CLI_SUBPROCESS_ENTRYPOINT', hangingWorkerScript);
      vi.stubEnv('HAPPIER_CLI_SUBPROCESS_PREFER_TSX', '0');

      const controller = new AbortController();
      const pending = (materializePrepublicationAuthorWorkspacePackages as unknown as (
        params: Parameters<typeof materializePrepublicationAuthorWorkspacePackages>[0] & Readonly<{ signal?: AbortSignal }>,
      ) => ReturnType<typeof materializePrepublicationAuthorWorkspacePackages>)({
        projectRoot,
        packageNames: ['@happier-dev/plugin-sdk'],
        bundles: [{ packageName: '@happier-dev/plugin-sdk', srcDir: sdkRoot, destDir: join(root, 'unused') }],
        signal: controller.signal,
      });

      observedPids = await waitForPidFile<{ workerPid: number; grandchildPid: number }>(pidFile);
      expect(isPidAlive(observedPids.workerPid)).toBe(true);
      expect(isPidAlive(observedPids.grandchildPid)).toBe(true);

      const abortStartedAt = performance.now();
      controller.abort();

      await expect(
        raceWithCancelTimeout(pending, 4_000, 'materializeAuthorPackagesInChild'),
      ).rejects.toMatchObject({ name: 'AbortError', code: 'ABORT_ERR' });
      const abortElapsedMs = Math.round((performance.now() - abortStartedAt) * 10) / 10;

      // Immediately after settlement: worker and grandchild must not be running (zero live orphans).
      expect(isPidRunning(observedPids.workerPid), `worker PID ${observedPids.workerPid} survived after ${abortElapsedMs}ms`).toBe(false);
      expect(isPidRunning(observedPids.grandchildPid), `grandchild PID ${observedPids.grandchildPid} survived after ${abortElapsedMs}ms`).toBe(false);
      await vi.waitFor(() => {
        expect(isPidAlive(observedPids!.workerPid)).toBe(false);
        expect(isPidAlive(observedPids!.grandchildPid)).toBe(false);
      }, { timeout: 2_000 });
      expect(await listScopedHappierTempEntries(scopedTmp)).toEqual([]);
      expect(existsSync(join(projectRoot, 'node_modules', '.cache', 'happier', 'plugin-author-packages'))).toBe(false);
      console.info(JSON.stringify({ metric: 'p7_worker_abort_cancel', abortElapsedMs, workerDead: true, grandchildDead: true }));
    } finally {
      forceKillPid(observedPids?.grandchildPid);
      forceKillPid(observedPids?.workerPid);
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);

  it('kills a SIGTERM-ignoring declaration compiler process tree on mid-flight abort and cleans up all temp dirs', async () => {
    const root = await mkdtemp(join(tmpdir(), 'p7-compiler-abort-'));
    const scopedTmp = join(root, 'tmp');
    const sdkRoot = join(root, 'sdk');
    const projectRoot = join(root, 'author');
    const sourceRuntimeRoot = join(root, 'source-runtime');
    const nativeTsPkg = join(sourceRuntimeRoot, 'node_modules', '@typescript', 'native');
    const pidFile = join(root, 'compiler-pids.json');
    let observedPids: { compilerPid: number; grandchildPid: number } | undefined;
    try {
      await Promise.all([
        mkdir(scopedTmp, { recursive: true }),
        mkdir(projectRoot, { recursive: true }),
        mkdir(join(nativeTsPkg, 'bin'), { recursive: true }),
        createMinimalSdkFixture(sdkRoot, { withSourceCapture: true }),
      ]);
      await writeFile(join(sourceRuntimeRoot, 'package.json'), JSON.stringify({
        name: '@happier-dev/cli', version: '0.0.0',
      }), 'utf8');
      await writeFile(join(nativeTsPkg, 'package.json'), JSON.stringify({
        name: '@typescript/native', version: '7.0.0', bin: { tsc: './bin/tsc.mjs' },
      }), 'utf8');
      await writeFile(join(nativeTsPkg, 'bin', 'tsc.mjs'), [
        `import { spawn } from 'node:child_process';`,
        `import { writeFileSync } from 'node:fs';`,
        `process.on('SIGTERM', () => {});`,
        `const grandchild = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"], { stdio: 'ignore' });`,
        `writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ compilerPid: process.pid, grandchildPid: grandchild.pid }));`,
        `setInterval(() => {}, 1000);`,
      ].join('\n'), 'utf8');

      vi.stubEnv('TMPDIR', scopedTmp);
      vi.stubEnv('HAPPIER_JS_RUNTIME_PATH', process.execPath);
      vi.stubEnv('HAPPIER_CLI_SUBPROCESS_PREFER_TSX', '1');
      vi.stubEnv('HAPPIER_CLI_SUBPROCESS_ENTRYPOINT', '');

      const controller = new AbortController();
      const pending = (materializePrepublicationAuthorWorkspacePackages as unknown as (
        params: Parameters<typeof materializePrepublicationAuthorWorkspacePackages>[0] & Readonly<{ signal?: AbortSignal }>,
      ) => ReturnType<typeof materializePrepublicationAuthorWorkspacePackages>)({
        projectRoot,
        packageNames: ['@happier-dev/plugin-sdk'],
        bundles: [{ packageName: '@happier-dev/plugin-sdk', srcDir: sdkRoot, destDir: join(root, 'unused') }],
        sourceRuntimeRoot,
        signal: controller.signal,
      });

      observedPids = await waitForPidFile<{ compilerPid: number; grandchildPid: number }>(pidFile, 20_000);
      expect(isPidAlive(observedPids.compilerPid)).toBe(true);
      expect(isPidAlive(observedPids.grandchildPid)).toBe(true);

      const abortStartedAt = performance.now();
      controller.abort();

      await expect(
        raceWithCancelTimeout(pending, 5_000, 'emitSourceAuthorDeclarations compiler'),
      ).rejects.toMatchObject({ name: 'AbortError', code: 'ABORT_ERR' });
      const abortElapsedMs = Math.round((performance.now() - abortStartedAt) * 10) / 10;

      // Both SIGTERM-trapping compiler and its grandchild must be terminated via bounded escalation.
      expect(isPidRunning(observedPids.compilerPid), `compiler PID ${observedPids.compilerPid} survived after ${abortElapsedMs}ms`).toBe(false);
      expect(isPidRunning(observedPids.grandchildPid), `grandchild PID ${observedPids.grandchildPid} survived after ${abortElapsedMs}ms`).toBe(false);
      await vi.waitFor(() => {
        expect(isPidAlive(observedPids!.compilerPid)).toBe(false);
        expect(isPidAlive(observedPids!.grandchildPid)).toBe(false);
      }, { timeout: 2_000 });
      expect(await listScopedHappierTempEntries(scopedTmp)).toEqual([]);
      expect(existsSync(join(projectRoot, 'node_modules', '.cache', 'happier', 'plugin-author-packages'))).toBe(false);
      console.info(JSON.stringify({ metric: 'p7_compiler_abort_cancel', abortElapsedMs, compilerDead: true, grandchildDead: true }));
    } finally {
      forceKillPid(observedPids?.grandchildPid);
      forceKillPid(observedPids?.compilerPid);
      await rm(root, { recursive: true, force: true });
    }
  }, 45_000);

  it('stops emitSourceAuthorDeclarations between packages on mid-flight abort and cleans up working temp dir', async () => {
    const root = await mkdtemp(join(tmpdir(), 'p7-decl-between-'));
    const scopedTmp = join(root, 'tmp');
    const pkgA = join(root, 'pkg-a');
    const pkgB = join(root, 'pkg-b');
    try {
      await Promise.all([
        mkdir(scopedTmp, { recursive: true }),
        createMinimalSdkFixture(pkgA, { withSourceCapture: true }),
        createMinimalSdkFixture(pkgB, { withSourceCapture: true }),
      ]);
      vi.stubEnv('TMPDIR', scopedTmp);

      const controller = new AbortController();
      const compiledDirs: string[] = [];
      await expect(
        (emitSourceAuthorDeclarations as unknown as (
          roots: readonly string[],
          compileFn: (projectPath: string, workingDirectory: string, options?: Readonly<{ signal?: AbortSignal }>) => Promise<void>,
          options?: Readonly<{ signal?: AbortSignal }>,
        ) => Promise<void>)([pkgA, pkgB], async (_projectPath, workingDirectory, options) => {
          compiledDirs.push(workingDirectory);
          expect(options?.signal).toBe(controller.signal);
          controller.abort();
        }, { signal: controller.signal }),
      ).rejects.toMatchObject({ name: 'AbortError', code: 'ABORT_ERR' });

      expect(compiledDirs).toHaveLength(1);
      expect(await listScopedHappierTempEntries(scopedTmp)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('forwards AbortSignal through plugins.install --dev action and pathChangePreparer UI build', async () => {
    const controller = new AbortController();
    const requestUserPluginChange = vi.fn(async () => ({ kind: 'cancelled' as const }));

    await executePluginDevLoopAction({
      actionId: 'plugins.install',
      input: { path: '/tmp/fixture-plugin', dev: true },
      context: { signal: controller.signal },
    }, { requestUserPluginChange });

    expect(requestUserPluginChange).toHaveBeenCalledWith(expect.objectContaining({
      request: { kind: 'development', sourceRootPath: '/tmp/fixture-plugin' },
      approval: 'none',
      signal: controller.signal,
    }));

    // Verify pathChangePreparer forwards signal to runPluginUiArtifactBuild too.
    const root = await mkdtemp(join(tmpdir(), 'p7-preparer-ui-signal-'));
    const happyHomeDir = join(root, 'home');
    const pluginRoot = join(root, 'plugin');
    const reloadController = createPluginReloadController({ happyHomeDir });
    try {
      await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
      await mkdir(join(pluginRoot, 'dist'), { recursive: true });
      await writeFile(join(pluginRoot, 'package.json'), JSON.stringify({
        name: 'fixture-dev-signal', version: '0.1.0', type: 'module',
      }), 'utf8');
      await writeFile(join(pluginRoot, 'dist', 'index.js'), 'export function activate() {}\n', 'utf8');
      await writeFile(join(pluginRoot, '.happier-plugin', 'plugin.json'), JSON.stringify(
        createPluginManifestV2Fixture({ id: 'acme.dev.signal', entrypoints: { development: './dist/index.js' } }),
      ), 'utf8');
      const runPluginUiArtifactBuild = vi.fn(async () => ({
        ok: true as const,
        projectRoot: pluginRoot,
        built: false,
      }));
      const preparer = createDaemonPathPluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: createDaemonPluginRegistryRuntimeLifecycle({ happyHomeDir, reloadController }),
        runManagedPluginPnpm: async () => ({
          ok: true,
          result: { exitCode: 0, signal: null, stdout: '', stderr: '' },
        }),
        runPluginUiArtifactBuild,
      });

      const prepared = await preparer({ kind: 'development', sourceRootPath: pluginRoot }, controller.signal);
      await prepared.cleanup();
      expect(runPluginUiArtifactBuild).toHaveBeenCalledWith(expect.objectContaining({
        projectRoot: pluginRoot,
        development: true,
        signal: controller.signal,
      }));
    } finally {
      await reloadController.shutdown();
      await rm(root, { recursive: true, force: true });
    }
  });
});

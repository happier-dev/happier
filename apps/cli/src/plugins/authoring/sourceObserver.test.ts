import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  inspectPluginDevelopmentSource,
  startPluginDevelopmentSourceObserver,
  type PluginDevelopmentSourceObservationDelivery,
  type PluginDevelopmentSourceObservation,
  type StartWatchingPluginDirectory,
} from './sourceObserver';

async function writeProject(projectRoot: string): Promise<void> {
  await mkdir(join(projectRoot, '.happier-plugin'), { recursive: true });
  await mkdir(join(projectRoot, 'src', 'nested'), { recursive: true });
  await writeFile(join(projectRoot, 'package.json'), JSON.stringify({
    name: 'happier-plugin-acme-observer',
    version: '0.1.0',
    dependencies: { '@happier-dev/plugin-sdk': '0.1.0' },
  }), 'utf8');
  await writeFile(join(projectRoot, '.happier-plugin', 'plugin.json'), JSON.stringify({
    schemaVersion: 2,
    id: 'acme.observer',
    version: '0.1.0',
    displayName: 'Observer',
    engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 },
    entrypoints: { daemon: './dist/index.js', development: './src/index.ts' },
    contributes: {
      actions: [{
        id: 'hello', title: 'Hello', scopes: ['global'], surfaces: ['cli'],
        execution: { target: 'daemon' },
        placementBindings: ['commandPalette'], dangerLevel: 'safe',
      }],
    },
  }), 'utf8');
  await writeFile(
    join(projectRoot, 'src', 'index.ts'),
    "import { message } from './nested/message.js';\nglobalThis.__pluginObserverExecuted = true;\nexport { message };\n",
    'utf8',
  );
  await writeFile(join(projectRoot, 'src', 'nested', 'message.ts'), "export const message = 'one';\n", 'utf8');
}

describe('plugin development source observation', () => {
  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as { __pluginObserverExecuted?: boolean }).__pluginObserverExecuted;
  });

  it('validates and inventories the source/dependency closure without importing plugin modules', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-source-observer-'));
    try {
      await writeProject(projectRoot);
      const canonicalProjectRoot = await realpath(projectRoot);
      const observation = await inspectPluginDevelopmentSource({
        projectRoot,
        sdkRegistryOrigin: 'https://registry.example.test',
      });

      expect(observation).toMatchObject({
        ok: true,
        request: {
          kind: 'development',
          projectRoot: canonicalProjectRoot,
          sdkRegistryOrigin: 'https://registry.example.test',
        },
      });
      if (!observation.ok) return;
      expect(observation.developmentEntryPath).toBe(join(canonicalProjectRoot, 'src', 'index.ts'));
      expect(observation.observedRelativePaths).toEqual(expect.arrayContaining([
        '.happier-plugin/plugin.json',
        'package.json',
        'src/index.ts',
        'src/nested/message.ts',
      ]));
      expect(observation.declaredDependencies).toEqual({ '@happier-dev/plugin-sdk': '0.1.0' });
      expect((globalThis as { __pluginObserverExecuted?: boolean }).__pluginObserverExecuted).toBeUndefined();
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('preserves attributed Settings refusal on a watched descriptor refresh', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-source-settings-refresh-'));
    const callbacks = new Map<string, () => void>();
    let resolveRefresh!: (observation: PluginDevelopmentSourceObservation) => void;
    const refreshed = new Promise<PluginDevelopmentSourceObservation>(resolve => { resolveRefresh = resolve; });
    let handle: Awaited<ReturnType<typeof startPluginDevelopmentSourceObserver>> | undefined;
    const authoredValue = 'private-refresh-default';
    try {
      await writeProject(projectRoot);
      // Keep this a descriptor source rather than selecting conventional code.
      await rename(join(projectRoot, 'src', 'index.ts'), join(projectRoot, 'src', 'plugin.ts'));
      const manifestPath = join(projectRoot, '.happier-plugin', 'plugin.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>;
      manifest.entrypoints = { daemon: './dist/index.js', development: './src/plugin.ts' };
      await writeFile(manifestPath, JSON.stringify(manifest));
      const observations: PluginDevelopmentSourceObservation[] = [];
      handle = await startPluginDevelopmentSourceObserver({
        projectRoot,
        startWatchingDirectory: (directoryPath, onChange) => {
          callbacks.set(directoryPath, () => onChange(manifestPath));
          return { ready: Promise.resolve(), stop() {} };
        },
        onObservation(observation) {
          observations.push(observation);
          if (!observation.ok) resolveRefresh(observation);
          return observation.ok ? 'adopted' : 'retained';
        },
      });
      expect(observations).toMatchObject([{ ok: true }]);
      manifest.contributes = {
        settings: [{ id: 'preferences', title: 'Preferences', scope: 'daemon', target: { kind: 'plugin' },
          fields: [{ id: 'enabled', title: 'Enabled', schema: { type: 'boolean' }, default: authoredValue }] }],
      };
      await writeFile(manifestPath, JSON.stringify(manifest));
      const notify = callbacks.get(join(await realpath(projectRoot), '.happier-plugin'));
      expect(notify).toBeTypeOf('function');
      notify!();

      const observation = await refreshed;
      expect(observation).toMatchObject({ ok: false, diagnostics: [{
        code: 'PLUGIN_SETTINGS_DEFAULT_INVALID',
        message: expect.stringMatching(/acme\.observer.*preferences.*enabled/u),
      }] });
      expect(JSON.stringify(observation)).not.toContain(authoredValue);
    } finally {
      handle?.stop();
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('observes a built manifest root whose dev entry is its TypeScript source', async () => {
    // A generated manifest is a projection of the package's author source,
    // so the observer keeps that source authoritative after a build.
    const projectRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-source-built-manifest-'));
    try {
      await writeProject(projectRoot);
      const manifestPath = join(projectRoot, '.happier-plugin', 'plugin.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>;
      manifest.entrypoints = { daemon: './dist/index.js' };
      await writeFile(manifestPath, JSON.stringify(manifest), 'utf8');
      await mkdir(join(projectRoot, 'dist'), { recursive: true });
      await writeFile(join(projectRoot, 'dist', 'index.js'), 'export function activate() {}\n', 'utf8');
      const canonicalProjectRoot = await realpath(projectRoot);

      const observation = await inspectPluginDevelopmentSource({ projectRoot });

      expect(observation).toMatchObject({
        ok: true,
        authoringKind: 'code',
        sourceRootPath: canonicalProjectRoot,
        request: { kind: 'development', projectRoot: canonicalProjectRoot },
      });
      if (!observation.ok) return;
      expect(observation.observedRelativePaths).toEqual(expect.arrayContaining([
        '.happier-plugin/plugin.json',
        'src/index.ts',
      ]));
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('still reports a declared development entrypoint that escapes the project root', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-source-escaping-dev-entry-'));
    try {
      await writeProject(projectRoot);
      await rename(join(projectRoot, 'src', 'index.ts'), join(projectRoot, 'src', 'plugin.ts'));
      const manifestPath = join(projectRoot, '.happier-plugin', 'plugin.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>;
      manifest.entrypoints = { daemon: './dist/index.js', development: '../outside/index.ts' };
      await writeFile(manifestPath, JSON.stringify(manifest), 'utf8');

      const observation = await inspectPluginDevelopmentSource({ projectRoot });

      expect(observation).toEqual(expect.objectContaining({
        ok: false,
        diagnostics: [expect.objectContaining({ code: 'plugin_dev_entry_outside_project' })],
      }));
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it.each(['ts', 'mts', 'js', 'mjs'] as const)(
    'observes a literal .%s file without evaluating it or requiring author JSON',
    async (extension) => {
      const projectRoot = await mkdtemp(join(tmpdir(), `happier-plugin-source-one-file-${extension}-`));
      try {
        const sourcePath = join(projectRoot, `plugin.${extension}`);
        await writeFile(
          sourcePath,
          'globalThis.__pluginObserverExecuted = true;\nexport const manifest = {};\nexport function activate() {}\n',
          'utf8',
        );
        const canonicalSourcePath = await realpath(sourcePath);

        const observation = await inspectPluginDevelopmentSource({ projectRoot: sourcePath });

        expect(observation).toMatchObject({
          ok: true,
          sourceKind: 'singleFile',
          request: {
            kind: 'development',
            projectRoot: canonicalSourcePath,
          },
          developmentEntryPath: canonicalSourcePath,
          observedRelativePaths: [`plugin.${extension}`],
          declaredDependencies: {},
          observedDirectoryPaths: [canonicalSourcePath],
        });
        expect((observation as { request?: { pluginId?: string } }).request?.pluginId).toBeUndefined();
        expect((globalThis as { __pluginObserverExecuted?: boolean }).__pluginObserverExecuted).toBeUndefined();
      } finally {
        await rm(projectRoot, { recursive: true, force: true });
      }
    },
  );

  it('is ready to report the first literal-file revision when startup resolves', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-source-one-file-watch-'));
    const sourcePath = join(projectRoot, 'plugin.mjs');
    await writeFile(sourcePath, 'export const sentinel = 1;\n', 'utf8');
    const changedPathObservations: Array<readonly string[] | undefined> = [];
    const handle = await startPluginDevelopmentSourceObserver({
      projectRoot: sourcePath,
      debounceMs: 25,
      onObservation(observation) {
        if (observation.ok) changedPathObservations.push(observation.request.changedPaths);
        return 'adopted';
      },
    });
    try {
      expect(changedPathObservations).toEqual([undefined]);
      await writeFile(sourcePath, 'export const sentinel = 2;\n', 'utf8');
      await vi.waitFor(
        () => expect(changedPathObservations.at(-1)).toEqual(['plugin.mjs']),
        { timeout: 10_000, interval: 50 },
      );
    } finally {
      handle.stop();
      await rm(projectRoot, { recursive: true, force: true });
    }
  }, 15_000);

  it('resolves the declared development entry through the canonical portable path contract', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-source-portable-entry-'));
    try {
      await writeProject(projectRoot);
      await rename(join(projectRoot, 'src', 'index.ts'), join(projectRoot, 'src', 'plugin.ts'));
      const manifestPath = join(projectRoot, '.happier-plugin', 'plugin.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
        entrypoints: { daemon: string; development: string };
      };
      manifest.entrypoints.development = '.\\src\\plugin.ts';
      await writeFile(manifestPath, JSON.stringify(manifest), 'utf8');

      const canonicalProjectRoot = await realpath(projectRoot);
      await expect(inspectPluginDevelopmentSource({ projectRoot })).resolves.toMatchObject({
        ok: true,
        developmentEntryPath: join(canonicalProjectRoot, 'src', 'plugin.ts'),
      });
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('stops attached directory watchers when startup readiness fails', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-source-watch-unavailable-'));
    const stops: Array<ReturnType<typeof vi.fn>> = [];
    try {
      await writeProject(projectRoot);
      await expect(startPluginDevelopmentSourceObserver({
        projectRoot,
        startWatchingDirectory: () => {
          const stop = vi.fn();
          stops.push(stop);
          return { ready: Promise.reject(new Error('watcher unavailable')), stop };
        },
        onObservation: () => 'adopted',
      })).rejects.toThrow('watcher unavailable');
      expect(stops.length).toBeGreaterThan(0);
      expect(stops.every((stop) => stop.mock.calls.length === 1)).toBe(true);
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('settles the handle failure and stops watchers when a scheduled refresh rejects', async () => {
    vi.useFakeTimers();
    const projectRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-source-observer-refresh-failure-'));
    const callbacks = new Map<string, (changedPath: string) => void>();
    const stopped = new Map<string, ReturnType<typeof vi.fn>>();
    const startWatchingDirectory: StartWatchingPluginDirectory = (directoryPath, onChange) => {
      callbacks.set(directoryPath, onChange);
      const stop = vi.fn();
      stopped.set(directoryPath, stop);
      return { ready: Promise.resolve(), stop };
    };
    try {
      await writeProject(projectRoot);
      const canonicalProjectRoot = await realpath(projectRoot);
      let observationCount = 0;
      const handle = await startPluginDevelopmentSourceObserver({
        projectRoot,
        debounceMs: 10,
        startWatchingDirectory,
        onObservation: async (): Promise<PluginDevelopmentSourceObservationDelivery> => {
          observationCount += 1;
          if (observationCount === 1) return 'adopted';
          throw new Error('post-start refresh failure');
        },
      });

      await writeFile(join(projectRoot, 'src', 'index.ts'), "export const message = 'break';\n", 'utf8');
      callbacks.get(join(canonicalProjectRoot, 'src'))?.(join(canonicalProjectRoot, 'src', 'index.ts'));
      await vi.advanceTimersByTimeAsync(10);

      // The scheduled refresh must not become an unhandled rejection: its
      // failure settles the handle exactly once and stops the watcher set.
      await expect(handle.failure).rejects.toThrow('post-start refresh failure');
      expect(observationCount).toBe(2);
      expect([...stopped.values()].every((stop) => stop.mock.calls.length === 1)).toBe(true);

      // The owner's stop is a no-op after the failure stopped the observer,
      // and a later watcher event must not schedule another refresh.
      handle.stop();
      callbacks.get(join(canonicalProjectRoot, 'src'))?.(join(canonicalProjectRoot, 'src', 'index.ts'));
      await vi.advanceTimersByTimeAsync(50);
      expect(observationCount).toBe(2);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('observes transitive edits and newly created nested modules with portable directory watches', async () => {
    vi.useFakeTimers();
    const projectRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-source-watch-'));
    const callbacks = new Map<string, (changedPath: string) => void>();
    const stopped = new Map<string, ReturnType<typeof vi.fn>>();
    const startWatchingDirectory: StartWatchingPluginDirectory = (directoryPath, onChange) => {
      callbacks.set(directoryPath, onChange);
      const stop = vi.fn();
      stopped.set(directoryPath, stop);
      return { ready: Promise.resolve(), stop };
    };
    try {
      await writeProject(projectRoot);
      const canonicalProjectRoot = await realpath(projectRoot);
      const observations: string[][] = [];
      const changedPathObservations: Array<readonly string[] | undefined> = [];
      const handle = await startPluginDevelopmentSourceObserver({
        projectRoot,
        debounceMs: 10,
        startWatchingDirectory,
        onObservation: async (
          observation,
        ): Promise<PluginDevelopmentSourceObservationDelivery> => {
          if (observation.ok) {
            observations.push([...observation.observedRelativePaths]);
            changedPathObservations.push(observation.request.changedPaths);
          }
          return 'adopted';
        },
      });

      expect(observations).toHaveLength(1);
      expect(changedPathObservations).toEqual([undefined]);
      await writeFile(join(projectRoot, 'src', 'nested', 'message.ts'), "export const message = 'two';\n", 'utf8');
      callbacks.get(join(canonicalProjectRoot, 'src', 'nested'))?.(join(canonicalProjectRoot, 'src', 'nested', 'message.ts'));
      await vi.advanceTimersByTimeAsync(10);
      await vi.waitFor(() => expect(observations).toHaveLength(2));
      expect(changedPathObservations[1]).toEqual(['src/nested/message.ts']);

      await writeFile(join(projectRoot, 'src', 'nested', 'message.ts'), "export const message = 'three';\n", 'utf8');
      callbacks.get(canonicalProjectRoot)?.(canonicalProjectRoot);
      callbacks.get(join(canonicalProjectRoot, 'src'))?.(join(canonicalProjectRoot, 'src'));
      callbacks.get(join(canonicalProjectRoot, 'src', 'nested'))?.(join(canonicalProjectRoot, 'src', 'nested'));
      await vi.advanceTimersByTimeAsync(10);
      await vi.waitFor(() => expect(observations).toHaveLength(3));
      expect(changedPathObservations[2]).toEqual(['src/nested/message.ts']);

      const messagePath = join(projectRoot, 'src', 'nested', 'message.ts');
      const priorMetadata = await lstat(messagePath);
      await writeFile(messagePath, "export const message = 'other';\n", 'utf8');
      await utimes(messagePath, priorMetadata.atime, priorMetadata.mtime);
      callbacks.get(canonicalProjectRoot)?.(canonicalProjectRoot);
      callbacks.get(join(canonicalProjectRoot, 'src'))?.(join(canonicalProjectRoot, 'src'));
      await vi.advanceTimersByTimeAsync(10);
      await vi.waitFor(() => expect(observations).toHaveLength(4));
      expect(changedPathObservations[3]).toEqual(['src/nested/message.ts']);

      callbacks.get(canonicalProjectRoot)?.(canonicalProjectRoot);
      callbacks.get(join(canonicalProjectRoot, 'src'))?.(join(canonicalProjectRoot, 'src'));
      await vi.advanceTimersByTimeAsync(10);
      expect(observations).toHaveLength(4);

      await mkdir(join(projectRoot, 'src', 'new', 'deep'), { recursive: true });
      await writeFile(join(projectRoot, 'src', 'new', 'deep', 'module.ts'), "export const value = 1;\n", 'utf8');
      callbacks.get(join(canonicalProjectRoot, 'src'))?.(join(canonicalProjectRoot, 'src', 'new'));
      await vi.advanceTimersByTimeAsync(10);

      await vi.waitFor(() => expect(observations.at(-1)).toContain('src/new/deep/module.ts'));
      expect(changedPathObservations.at(-1)).toEqual(['src/new/deep/module.ts']);
      expect(callbacks.has(join(canonicalProjectRoot, 'src', 'new'))).toBe(true);
      expect(callbacks.has(join(canonicalProjectRoot, 'src', 'new', 'deep'))).toBe(true);

      await writeFile(join(projectRoot, 'package.json'), JSON.stringify({
        name: 'happier-plugin-acme-observer',
        version: '0.1.0',
        dependencies: {
          '@happier-dev/plugin-sdk': '0.1.0',
          'fixture-dependency': '1.0.0',
        },
      }), 'utf8');
      callbacks.get(canonicalProjectRoot)?.(canonicalProjectRoot);
      await vi.advanceTimersByTimeAsync(10);

      await vi.waitFor(() => expect(changedPathObservations).toHaveLength(6));
      expect(changedPathObservations.at(-1)).toEqual(['package.json']);

      handle.stop();
      expect([...stopped.values()].every((stop) => stop.mock.calls.length === 1)).toBe(true);
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('retains a failed dependency batch without a timer and retries only after the next watcher edit', async () => {
    vi.useFakeTimers();
    const projectRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-source-observer-retained-signatures-'));
    const callbacks = new Map<string, (changedPath: string) => void>();
    const startWatchingDirectory: StartWatchingPluginDirectory = (directoryPath, onChange) => {
      callbacks.set(directoryPath, onChange);
      return { ready: Promise.resolve(), stop: () => undefined };
    };
    try {
      await writeProject(projectRoot);
      const canonicalProjectRoot = await realpath(projectRoot);
      const changedPathObservations: Array<readonly string[] | undefined> = [];
      let dependencyPreparationAttempts = 0;
      const handle = await startPluginDevelopmentSourceObserver({
        projectRoot,
        debounceMs: 10,
        startWatchingDirectory,
        onObservation: async (observation) => {
          if (!observation.ok) return 'retained';
          changedPathObservations.push(observation.request.changedPaths);
          if (observation.request.changedPaths?.includes('package.json') !== true) return 'adopted';
          dependencyPreparationAttempts += 1;
          // The daemon rejected this exact dependency candidate. Its source
          // baseline must stay retained, but the observer must not retry it
          // until a real subsequent filesystem observation arrives.
          return dependencyPreparationAttempts === 1 ? 'retained' : 'adopted';
        },
      });

      await writeFile(join(projectRoot, 'package.json'), JSON.stringify({
        name: 'happier-plugin-acme-observer',
        version: '0.1.0',
        dependencies: {
          '@happier-dev/plugin-sdk': '0.1.0',
          'fixture-dependency': '1.0.0',
        },
      }), 'utf8');
      callbacks.get(canonicalProjectRoot)?.(canonicalProjectRoot);
      await vi.advanceTimersByTimeAsync(10);
      await vi.waitFor(() => expect(changedPathObservations.at(-1)).toEqual(['package.json']));
      expect(dependencyPreparationAttempts).toBe(1);

      // A silent watcher is not a retry signal. The observer must not retain a
      // timer that replays the unchanged candidate and advances its baseline
      // before the author makes the source edit that should rejoin the batch.
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(1_001);
      expect(dependencyPreparationAttempts).toBe(1);

      await writeFile(join(projectRoot, 'src', 'index.ts'), "export const retry = 'after-failed-dependency-preparation';\n", 'utf8');
      callbacks.get(join(canonicalProjectRoot, 'src'))?.(join(canonicalProjectRoot, 'src', 'index.ts'));
      await vi.advanceTimersByTimeAsync(10);

      await vi.waitFor(() => expect(changedPathObservations.at(-1)).toEqual([
        'package.json',
        'src/index.ts',
      ]));
      expect(dependencyPreparationAttempts).toBe(2);
      handle.stop();
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('adopts no unchanged-byte settle cycles and exactly one real source change', async () => {
    vi.useFakeTimers();
    const projectRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-settled-bytes-'));
    const callbacks = new Map<string, (changedPath: string) => void>();
    let inspections = 0;
    const adopted: Array<readonly string[] | undefined> = [];
    let handle: Awaited<ReturnType<typeof startPluginDevelopmentSourceObserver>> | undefined;
    try {
      await writeProject(projectRoot);
      const canonicalRoot = await realpath(projectRoot);
      const messagePath = join(canonicalRoot, 'src', 'nested', 'message.ts');
      const original = await readFile(messagePath, 'utf8');
      handle = await startPluginDevelopmentSourceObserver({
        projectRoot,
        debounceMs: 10,
        startWatchingDirectory: (directoryPath, onChange) => {
          callbacks.set(directoryPath, onChange);
          return {
            get ready() {
              if (directoryPath === canonicalRoot) inspections += 1;
              return Promise.resolve();
            },
            stop() {},
          };
        },
        onObservation: (observation) => {
          if (observation.ok) adopted.push(observation.request.changedPaths);
          return 'adopted';
        },
      });
      expect(adopted).toEqual([undefined]);
      const settle = async () => {
        const previousInspections = inspections;
        callbacks.get(canonicalRoot)!(messagePath);
        await vi.advanceTimersByTimeAsync(10);
        await vi.waitFor(() => expect(inspections).toBeGreaterThan(previousInspections));
      };

      for (let cycle = 0; cycle < 4; cycle += 1) {
        if (cycle % 2 === 0) {
          await utimes(messagePath, new Date(0), new Date(1_000 + cycle));
        } else {
          const replacementPath = `${messagePath}.replacement`;
          await writeFile(replacementPath, original);
          await rename(replacementPath, messagePath);
        }
        await settle();
      }
      expect(adopted).toEqual([undefined]);

      const metadata = await lstat(messagePath);
      await writeFile(messagePath, original.replace('one', 'two'));
      await utimes(messagePath, metadata.atime, metadata.mtime);
      await settle();
      await vi.waitFor(() => expect(adopted).toEqual([undefined, ['src/nested/message.ts']]));
      await settle();
      expect(adopted).toHaveLength(2);
    } finally {
      handle?.stop();
      vi.useRealTimers();
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it.each(['invalid manifest', 'retained candidate'] as const)('observes a revert after %s', async (failure) => {
    vi.useFakeTimers();
    const projectRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-source-revert-'));
    let handle: Awaited<ReturnType<typeof startPluginDevelopmentSourceObserver>> | undefined;
    try {
      await writeProject(projectRoot);
      const root = await realpath(projectRoot);
      const manifestPath = join(root, '.happier-plugin', 'plugin.json');
      await rename(join(root, 'src', 'index.ts'), join(root, 'src', 'plugin.ts'));
      const original = (await readFile(manifestPath, 'utf8')).replace('./src/index.ts', './src/plugin.ts');
      await writeFile(manifestPath, original);
      let notify!: (changedPath: string) => void;
      let reconciliations = 0;
      const outcomes: string[] = [];
      handle = await startPluginDevelopmentSourceObserver({
        projectRoot,
        debounceMs: 10,
        startWatchingDirectory(directory, onChange) {
          if (directory === root) notify = onChange;
          return {
            get ready() {
              if (directory === root) reconciliations += 1;
              return Promise.resolve();
            },
            stop() {},
          };
        },
        onObservation(observation) {
          const outcome = !observation.ok ? 'invalid manifest'
            : observation.request.changedPaths?.length ? 'retained candidate' : 'active';
          outcomes.push(outcome);
          return outcome === 'active' ? 'adopted' : 'retained';
        },
      });
      const save = async (contents: string) => {
        await writeFile(manifestPath, contents);
        notify(manifestPath);
        await vi.advanceTimersByTimeAsync(10);
      };

      expect(outcomes).toEqual(['active']);
      await save(failure === 'invalid manifest' ? '{' : original + '\n');
      await vi.waitFor(() => expect(outcomes).toEqual(['active', failure]));

      const beforeRevert = reconciliations;
      await save(original);
      await vi.waitFor(() => expect(reconciliations).toBeGreaterThan(beforeRevert));
      expect(outcomes).toEqual(['active', failure, 'active']);

      const beforeIdenticalSave = reconciliations;
      await save(original);
      await vi.waitFor(() => expect(reconciliations).toBeGreaterThan(beforeIdenticalSave));
      expect(outcomes).toEqual(['active', failure, 'active']);
    } finally {
      await handle?.stop();
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it.each(['adopted', 'retained'] as const)('does not resubmit unchanged inputs after preparation writes (%s)', async (delivery) => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-preparation-feedback-'));
    let releasePreparation!: () => void;
    const preparing = new Promise<void>((resolve) => { releasePreparation = resolve; });
    let startedPreparation!: () => void;
    const started = new Promise<void>((resolve) => { startedPreparation = resolve; });
    const observations: Array<readonly string[] | undefined> = [];
    let handle: Awaited<ReturnType<typeof startPluginDevelopmentSourceObserver>> | undefined;
    try {
      await writeProject(projectRoot);
      const starting = startPluginDevelopmentSourceObserver({
        projectRoot,
        debounceMs: 10,
        onObservation: async (observation) => {
          if (!observation.ok) return 'retained';
          observations.push(observation.request.changedPaths);
          if (observations.length === 1) {
            startedPreparation();
            await preparing;
          }
          return delivery;
        },
      });
      await started;
      // Use the real filesystem watcher, including root events for excluded
      // node_modules and transient install configuration while preparation runs.
      await mkdir(join(projectRoot, 'node_modules', '.pnpm'), { recursive: true });
      await writeFile(join(projectRoot, 'pnpm-workspace.yaml'), '# Happier transient public author workspace\noverrides: {}\n');
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
      await rm(join(projectRoot, 'pnpm-workspace.yaml'));
      releasePreparation();
      handle = await starting;
      await new Promise<void>((resolve) => setTimeout(resolve, 150));
      expect(observations).toEqual([undefined]);

      await writeFile(join(projectRoot, 'src', 'index.ts'), 'export const changed = true;\n');
      await vi.waitFor(() => expect(observations).toHaveLength(2));
      expect(observations[1]).toEqual(delivery === 'adopted' ? ['src/index.ts'] : undefined);
    } finally {
      releasePreparation();
      handle?.stop();
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('ignores marker-owned install configuration while preserving author-owned configuration changes', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-transient-config-'));
    const observations: Array<readonly string[] | undefined> = [];
    let handle: Awaited<ReturnType<typeof startPluginDevelopmentSourceObserver>> | undefined;
    try {
      await writeProject(projectRoot);
      handle = await startPluginDevelopmentSourceObserver({
        projectRoot, debounceMs: 10,
        onObservation: (observation) => {
          if (observation.ok) observations.push(observation.request.changedPaths);
          return 'adopted';
        },
      });
      await writeFile(join(projectRoot, 'pnpm-workspace.yaml'), '# Happier transient public author workspace\noverrides: {}\n');
      await new Promise<void>((resolve) => setTimeout(resolve, 150));
      expect(observations).toEqual([undefined]);
      await rm(join(projectRoot, 'pnpm-workspace.yaml'));
      await new Promise<void>((resolve) => setTimeout(resolve, 150));
      expect(observations).toEqual([undefined]);
      await writeFile(join(projectRoot, 'pnpm-workspace.yaml'), 'packages:\n  - plugins/*\n');
      await vi.waitFor(() => expect(observations).toHaveLength(2));
      expect(observations[1]).toEqual(['pnpm-workspace.yaml']);
    } finally {
      handle?.stop();
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('observes the first package edit immediately after the real filesystem observer starts', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-source-watch-live-'));
    try {
      await writeProject(projectRoot);
      const observations: Array<Readonly<{
        paths: readonly string[];
        changedPaths: readonly string[] | undefined;
      }>> = [];
      const handle = await startPluginDevelopmentSourceObserver({
        projectRoot,
        debounceMs: 25,
        onObservation: async (
          observation,
        ): Promise<PluginDevelopmentSourceObservationDelivery> => {
          if (observation.ok) observations.push({
            paths: [...observation.observedRelativePaths],
            changedPaths: observation.request.changedPaths,
          });
          return 'adopted';
        },
      });

      try {
        expect(observations).toHaveLength(1);

        await writeFile(join(projectRoot, 'src', 'nested', 'message.ts'), "export const message = 'live-two';\n", 'utf8');
        await vi.waitFor(
          () => expect(observations.length).toBeGreaterThan(1),
          { timeout: 10_000, interval: 50 },
        );
        expect(observations.at(-1)?.changedPaths).toEqual(['src/nested/message.ts']);
        const afterTransitiveEdit = observations.length;

        await mkdir(join(projectRoot, 'src', 'live-new', 'deep'), { recursive: true });
        await writeFile(
          join(projectRoot, 'src', 'live-new', 'deep', 'module.ts'),
          "export const value = 'live';\n",
          'utf8',
        );
        await vi.waitFor(
          () => expect(
            observations.slice(afterTransitiveEdit).some((observation) => (
              observation.paths.includes('src/live-new/deep/module.ts')
            )),
          ).toBe(true),
          { timeout: 10_000, interval: 50 },
        );
      } finally {
        handle.stop();
      }
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  }, 25_000);

});

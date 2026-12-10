import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { resolvePluginAuthorTypeScriptConfigBoundary } from './typescriptConfigBoundary';
import { stagePluginDaemonRuntime } from './bundleDaemonRuntime';
import { runPluginAuthorToolchain } from './toolchain';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const REPO_ROOT = resolve(import.meta.dirname, '../../../../..');

describe('W79 plugin authoring DX & build perf cost contracts', () => {
  it('does not load the TypeScript compiler when no tsconfig.json exists inside the package root', async () => {
    const root = await mkdtemp(join(tmpdir(), 'w79-no-tsconfig-'));
    roots.push(root);
    const entry = join(root, 'index.ts');
    await writeFile(entry, 'export {};\n', 'utf8');

    const modUrl = pathToFileURL(resolve(import.meta.dirname, 'typescriptConfigBoundary.ts')).href;
    const probe = spawnSync(
      process.execPath,
      [
        '--conditions=happier-source',
        '--import',
        pathToFileURL(resolve(REPO_ROOT, 'packages/cli-common/registerSourceRuntime.mjs')).href,
        '--input-type=module',
        '-e',
        `
        import { createRequire } from 'node:module';
        const req = createRequire(import.meta.url);
        const { resolvePluginAuthorTypeScriptConfigBoundary } = await import(${JSON.stringify(modUrl)});
        const res = await resolvePluginAuthorTypeScriptConfigBoundary({
          packageRootPath: ${JSON.stringify(root)},
          entryPath: ${JSON.stringify(entry)},
        });
        const loaded = Object.keys(req.cache);
        const loadedTs = loaded.some((k) => k.includes('/typescript/lib/typescript.js') || k.includes('\\\\typescript\\\\lib\\\\typescript.js'));
        console.log(JSON.stringify({ tsconfigPath: res.tsconfigPath, loadedTs }));
        `,
      ],
      { cwd: resolve(REPO_ROOT, 'apps/cli'), encoding: 'utf8' },
    );
    expect(probe.status, probe.stderr).toBe(0);
    const parsed = JSON.parse(probe.stdout.trim().split('\n').at(-1)!);
    expect(parsed).toEqual({ tsconfigPath: null, loadedTs: false });
  });

  it('stagePluginDaemonRuntime avoids intercepting file-namespace modules in inputNamespacesPlugin and writes portable labels', async () => {
    const root = await mkdtemp(join(tmpdir(), 'w79-daemon-stage-'));
    roots.push(root);
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'w79-daemon-fixture', type: 'module' }), 'utf8');
    await writeFile(join(root, 'src/helper.ts'), 'export const answer = 42;\n', 'utf8');
    await writeFile(join(root, 'src/index.ts'), 'import { answer } from "./helper"; export function activate() { return answer; }\n', 'utf8');

    let observedFileOnLoad = 0;
    const { build: realBuild } = await import('esbuild');
    const instrumentedBuild: typeof realBuild = (async (options: Parameters<typeof realBuild>[0]) => {
      const wrappedPlugins = (options.plugins ?? []).map((p) => {
        if (p.name !== 'happier-plugin-daemon-input-namespaces') return p;
        return {
          name: p.name,
          setup(pb: Parameters<typeof p.setup>[0]) {
            const origOnLoad = pb.onLoad.bind(pb);
            pb.onLoad = ((filterOpts, cb) => {
              if (!filterOpts.namespace || filterOpts.namespace === 'file') {
                observedFileOnLoad += 1;
              }
              return origOnLoad(filterOpts, cb);
            }) as typeof pb.onLoad;
            return p.setup(pb);
          },
        };
      });
      return await realBuild({ ...options, plugins: wrappedPlugins });
    }) as typeof realBuild;

    const staged = await stagePluginDaemonRuntime(
      {
        sourceRootPath: root,
        sourceEntryPath: join(root, 'src/index.ts'),
        stagedRootPath: root,
        daemonEntrypoint: './dist/daemon.mjs',
      },
      { build: instrumentedBuild },
    );
    expect(observedFileOnLoad).toBe(0);
    expect(staged.outputRelativePaths).toEqual(['dist/daemon.mjs']);
    const emitted = await readFile(join(root, 'dist/daemon.mjs'), 'utf8');
    expect(emitted).toContain('42');
  });

  it('evaluates plugin author source module ONCE (not twice) during default dev build', async () => {
    const root = await mkdtemp(join(tmpdir(), 'w79-single-eval-build-'));
    roots.push(root);
    const counterPath = join(root, 'eval-count.txt');
    await mkdir(join(root, 'src'), { recursive: true });
    await mkdir(join(root, 'node_modules/@happier-dev/plugin-sdk'), { recursive: true });
    await writeFile(join(root, 'node_modules/@happier-dev/plugin-sdk/package.json'), JSON.stringify({ name: '@happier-dev/plugin-sdk', version: '0.0.0' }), 'utf8');
    await writeFile(join(root, 'package.json'), JSON.stringify({
      name: 'w79-single-eval-plugin',
      version: '0.1.0',
      type: 'module',
      dependencies: { '@happier-dev/plugin-sdk': '0.0.0' },
    }), 'utf8');
    await writeFile(join(root, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2022', noEmit: true },
    }), 'utf8');
    await writeFile(join(root, 'src/index.ts'), `
      import { appendFileSync } from 'node:fs';
      appendFileSync(${JSON.stringify(counterPath)}, '1\\n');
      export const manifest = {
        schemaVersion: 2,
        id: 'w79.single.eval',
        version: '0.1.0',
        displayName: 'W79 Single Eval',
        engines: { happier: '>=0.3.0' },
        runtime: { apiVersion: 1 },
        entrypoints: { daemon: './dist/daemon.mjs' },
        contributes: {
          actions: [{
            id: 'ping',
            title: 'Ping',
            description: 'Ping action',
            surfaces: ['cli'], scopes: ['global'], dangerLevel: 'safe',
            execution: { target: 'daemon' },
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
            resultSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false },
          }],
        },
      };
      export const actionContracts = Object.freeze({
        ping: Object.freeze({ pluginId: 'w79.single.eval', localId: 'ping' }),
      });
      export function activate(api: { actions: { register: (id: string, fn: () => unknown) => void } }) {
        api.actions.register('ping', () => ({ ok: true }));
      }
    `, 'utf8');

    const result = await runPluginAuthorToolchain(
      { operation: 'build', projectRoot: root },
      {
        ensureManagedPnpmCommand: async () => '/happier/tools/pnpm/current/bin/pnpm',
        managedPnpmBinPath: () => '/happier/tools/pnpm/current/bin/pnpm',
        managedJavaScriptRuntimeBinPath: () => '/happier/tools/js-runtime/current/bin/happier-js-runtime',
        buildManagedPnpmEnvironment: (env = {}) => env,
        ensureManagedJavaScriptRuntimeCommand: async () => '/happier/tools/js-runtime/current/bin/happier-js-runtime',
        resolveNativeTypeScriptBin: () => '/fixture/tsc',
        resolvePluginUiBuildBin: () => null,
        spawn: async () => ({ exitCode: 0, signal: null, stdout: '', stderr: '' }),
        processEnv: {},
      },
    );
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, operation: 'build' });
    const evalCount = (await readFile(counterPath, 'utf8')).trim().split('\n').filter(Boolean).length;
    expect(evalCount).toBe(1);
    await expect(readFile(join(root, 'dist/actions/index.js'), 'utf8')).resolves.toContain('"ping"');
    await expect(readFile(join(root, 'dist/daemon.mjs'), 'utf8')).resolves.toContain('w79.single.eval');
  });
});

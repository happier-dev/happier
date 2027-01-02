import { chmod, cp, mkdtemp, mkdir, writeFile, readFile, readdir, rm, stat, symlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build, transform } from 'esbuild';
import { createRequire, findPackageJSON } from 'node:module';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { bundleCliSourceSidecars, createWorkspaceSourceResolver, readCliSourceEntries, readWorkspacePackages, resolveWorkspaceSource, workspaceSourceCompilerPaths } from '../sourceRuntimeEntries.mjs';

import { CLI_RUNTIME_SIDECAR_ENTRIES } from '../cliRuntimeSidecars.mjs';

import { initialize, resolve as resolveSourceImport } from '../sourceRuntimeEntries.mjs';

function sourceRuntimeEnv() {
  const env = { ...process.env };
  // The worker launcher opts into its own one-shot transform cache. These
  // fixtures launch the source runtime in its ordinary mode.
  delete env.HAPPIER_SOURCE_RUNTIME_ONE_SHOT;
  delete env.HAPPIER_SOURCE_RUNTIME_TRANSFORM_DIR;
  return env;
}

describe('CLI source entry ownership', () => {
  it.each([
    ['the tsx CLI', createRequire(import.meta.url).resolve('tsx/cli')],
    ['the Server tsx launcher', fileURLToPath(new URL('../../../apps/server/scripts/runTsx.mjs', import.meta.url))],
  ])('keeps the dependency channel and lets %s exit with the source preload', async (_, launcher) => {
    const fixture = await mkdtemp(join(tmpdir(), 'happier-source-tsx-cli-'));
    try {
      const entry = join(fixture, 'entry.mts');
      await writeFile(entry, 'enum FixtureValue { Ready = 42 }\nconsole.log(FixtureValue.Ready);\n');
      const preload = new URL('../registerSourceRuntime.mjs', import.meta.url).href;
      const connected = join(fixture, 'connected');
      const observer = join(fixture, 'observe-parent.mjs');
      // Observe the real child connection used to report dependency changes to tsx watch.
      await writeFile(observer, `
import net from 'node:net';
import { writeFileSync } from 'node:fs';
const createConnection = net.createConnection;
net.createConnection = function(target, ...args) {
  const socket = createConnection.call(this, target, ...args);
  if (process.argv[1] === ${JSON.stringify(entry)} && String(target).endsWith(process.ppid + '.pipe')) {
    socket.once('connect', () => writeFileSync(${JSON.stringify(connected)}, 'connected'));
  }
  return socket;
};
`);
      const env = { ...sourceRuntimeEnv(), HAPPIER_STACK_TOOLING_PACKAGES: 'live' };
      delete env.NODE_OPTIONS;
      const run = promisify(execFile);
      const args = [launcher, entry];
      const control = await run(process.execPath, args, { env, timeout: 12_000 });
      expect(control.stdout.trim()).toBe('42');
      const inherited = await run(process.execPath, args, {
        env: { ...env, NODE_OPTIONS: `--import=${pathToFileURL(observer).href} --import=${preload}` },
        timeout: 12_000,
      });
      expect(inherited.stdout.trim()).toBe(control.stdout.trim());
      expect(existsSync(connected), 'tsx watch must receive dependencies from its child').toBe(true);
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  }, 30_000);

  it.skipIf(process.platform !== 'linux')('reaps source transform helpers after Workers close', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'happier-source-worker-reaping-'));
    const esmWorker = join(fixture, 'worker.mts');
    const cjsWorker = join(fixture, 'worker.cts');
    const parent = join(fixture, 'parent.mjs');
    try {
      await writeFile(esmWorker, `
import { parentPort, workerData } from 'node:worker_threads';
enum FixtureValue { Ready = 42 }
parentPort!.postMessage(FixtureValue.Ready);
if (workerData.hold) parentPort!.on('message', () => {});
`);
      await writeFile(cjsWorker, `
const { parentPort, workerData } = require('node:worker_threads');
enum FixtureValue { Ready = 42 }
parentPort.postMessage(FixtureValue.Ready);
if (workerData.hold) parentPort.on('message', () => {});
`);
      await writeFile(parent, String.raw`
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';

const preload = process.argv[2];
const execArgv = preload ? ['--import', preload] : process.execArgv;
for (let i = 0; i < 6; i += 1) {
  const extension = i % 2 === 0 ? 'mts' : 'cts';
  const hold = i % 3 === 1;
  const worker = new Worker(new URL('./worker.' + extension, import.meta.url), { execArgv, workerData: { hold } });
  const exit = once(worker, 'exit');
  assert.deepEqual(await once(worker, 'message'), [42]);
  if (hold) await worker.terminate();
  assert.deepEqual(await exit, [hold ? 1 : 0]);
}
const zombies = new Set();
for (const tid of await readdir('/proc/self/task')) {
  try {
    const children = await readFile('/proc/self/task/' + tid + '/children', 'utf8');
    for (const pid of children.trim().split(/\s+/u).filter(Boolean)) {
      try {
        const stat = await readFile('/proc/' + pid + '/stat', 'utf8');
        if (/^\d+ \(esbuild\) Z /u.test(stat)) zombies.add(pid);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
assert.equal(zombies.size, 0, 'defunct esbuild children after six source Worker closes');
`);
      const preload = fileURLToPath(new URL('../registerSourceRuntime.mjs', import.meta.url));
      const env = { ...process.env, HAPPIER_STACK_TOOLING_PACKAGES: 'live' };
      delete env.NODE_OPTIONS;
      for (const args of [['--import', preload, parent], [parent, preload]]) {
        await promisify(execFile)(process.execPath, args, { env, timeout: 25_000 });
      }
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  }, 60_000);

  it('builds sidecars from read-only source without changing source permissions', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'happier-sidecars-readonly-'));
    const source = join(fixture, 'apps/cli/scripts');
    const output = join(fixture, 'payload/scripts');
    const content = 'module.exports = { answer: 43 };\n';
    const bundledContent = "module.exports = require('@happier-dev/example');\n";
    async function writable(directory) {
      await chmod(directory, 0o700);
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) await writable(path);
        else await chmod(path, 0o600);
      }
    }
    try {
      await mkdir(source, { recursive: true });
      const dependency = join(fixture, 'packages/example');
      await mkdir(dependency, { recursive: true });
      await writeFile(join(dependency, 'package.json'), JSON.stringify({
        name: '@happier-dev/example',
        exports: { '.': { 'happier-source': './value.cjs' } },
      }));
      await writeFile(join(dependency, 'value.cjs'), content);
      for (const [name] of CLI_RUNTIME_SIDECAR_ENTRIES) {
        const path = join(source, name);
        if (name.includes('.')) await writeFile(path, name === 'childProcessOptions.cjs' ? bundledContent : content, { mode: 0o444 });
        else {
          await mkdir(path);
          await writeFile(join(path, 'nested.cjs'), content, { mode: 0o444 });
          await chmod(path, 0o555);
        }
      }
      await chmod(source, 0o555);
      await bundleCliSourceSidecars({ repoDir: fixture, outputDir: output, build,
        workspacePackages: await readWorkspacePackages(fixture), requireFromProject: createRequire(import.meta.url) });
      const require = createRequire(import.meta.url);
      expect(require(join(output, 'childProcessOptions.cjs')).answer).toBe(43);
      expect(require(join(output, 'runtime/nested.cjs')).answer).toBe(43);
      expect(await readFile(join(source, 'childProcessOptions.cjs'), 'utf8')).toBe(bundledContent);
      if (process.platform !== 'win32') {
        expect((await stat(join(source, 'childProcessOptions.cjs'))).mode & 0o777).toBe(0o444);
        expect((await stat(join(source, 'runtime'))).mode & 0o777).toBe(0o555);
      }
    } finally {
      await writable(fixture);
      await rm(fixture, { recursive: true, force: true });
    }
  });
  it('keeps source module-format lookup from parsing the publication export map', async () => {
    const source = new URL('../../protocol/src/zodRuntimePolicy.ts', import.meta.url);
    const scope = JSON.parse(await readFile(findPackageJSON(source), 'utf8'));
    const published = JSON.parse(await readFile(new URL('../../protocol/package.json', import.meta.url), 'utf8'));
    expect(Object.keys(scope.exports ?? {}), 'publication exports parsed per source format lookup').toHaveLength(0);
    expect(scope.type).toBe(published.type);
  });

  it('resolves authored workspace exports without repeating Node package-scope resolution per import', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'happier-source-resolution-cost-'));
    try {
      const owner = join(fixture, 'packages/example');
      await mkdir(owner, { recursive: true });
      await writeFile(join(owner, 'package.json'), JSON.stringify({
        name: '@happier-dev/example',
        exports: { './value': { 'happier-source': './value.ts', default: './dist/value.js' } },
      }));
      await writeFile(join(owner, 'value.ts'), 'export const value = 42;');
      await initialize(fixture);
      let delegated = 0;
      const nextResolve = (specifier) => { delegated++; return { url: specifier }; };
      for (const entry of ['cold.ts', 'warm.ts']) {
        const result = resolveSourceImport('@happier-dev/example/value', {
          conditions: ['node', 'import'], parentURL: pathToFileURL(join(owner, entry)).href,
        }, nextResolve);
        expect(result.url).toBe(pathToFileURL(join(owner, 'value.ts')).href);
        expect(result.shortCircuit).toBe(true);
      }
      expect(delegated, 'authored workspace targets need zero generic package-scope resolutions').toBe(0);
      resolveSourceImport('node:fs', { conditions: ['node', 'import'] }, nextResolve);
      expect(delegated).toBe(1);
    } finally { await rm(fixture, { recursive: true, force: true }); }
  });

  it('keeps source-tool registration out of the CJS daemon runtime graph', async () => {
    const result = await build({
      entryPoints: [fileURLToPath(new URL('../sourceRuntimeEntries.mjs', import.meta.url))],
      bundle: true, packages: 'external', platform: 'node', format: 'cjs',
      write: false, metafile: true, logLevel: 'silent',
    });
    expect(Object.keys(result.metafile.inputs).some((path) => path.endsWith('/registerSourceRuntime.mjs'))).toBe(false);
  });

  it('loads newly reachable CLI aliases in daemon and generator entries from every caller cwd', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'happier-source-entry-alias-'));
    const repoDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
    try {
      const common = join(fixture, 'packages/cli-common');
      const cli = join(fixture, 'apps/cli');
      const ui = join(fixture, 'apps/ui');
      for (const directory of [common, join(cli, 'scripts/build-owned'), join(cli, 'src/daemon'),
        join(cli, 'src/cli/actions'), join(cli, 'src/cli/commands/shared'), join(ui, 'sources'), join(ui, 'scripts')]) {
        await mkdir(directory, { recursive: true });
      }
      for (const name of ['registerSourceRuntime.mjs', 'tsx-esbuild-proxy.cjs', 'sourceRuntimeEntries.mjs', 'sourceRuntimeDependencies.mjs', 'packageExportMatch.cjs', 'cliRuntimeSidecars.mjs', 'cliSourceLoader.mjs']) {
        await cp(join(repoDir, 'packages/cli-common', name), join(common, name));
      }
      await cp(join(repoDir, 'apps/cli/src/cli/readStartedByArg.mjs'), join(cli, 'src/cli/readStartedByArg.mjs'));
      await symlink(join(repoDir, 'node_modules'), join(fixture, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
      await writeFile(join(fixture, 'package.json'), JSON.stringify({ type: 'module' }));
      await writeFile(join(cli, 'package.json'), JSON.stringify({ name: '@happier-dev/cli', type: 'module' }));
      await writeFile(join(cli, 'tsconfig.json'), JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }));
      await writeFile(join(cli, 'tsconfig.runtime.json'), JSON.stringify({ extends: './tsconfig.json' }));
      await writeFile(join(cli, 'src/cli/commands/shared/argvFlags.ts'), 'export const value = 42;');
      await writeFile(join(cli, 'src/cli/actions/newFile.ts'),
        "export { value } from '@/cli/commands/shared/argvFlags';");
      await writeFile(join(cli, 'src/cli/actions/newFile.cts'),
        "module.exports = require('@/cli/commands/shared/argvFlags');");
      await writeFile(join(cli, 'src/daemon/startDaemon.ts'), "export { value } from '../cli/actions/newFile';");
      await writeFile(join(cli, 'src/index.ts'), `import { createRequire } from 'node:module';
import { value } from './daemon/startDaemon';
const cjs = createRequire(import.meta.url)('./cli/actions/newFile.cts');
console.log(value, cjs.value, process.env.TSX_TSCONFIG_PATH === '');`);
      const generator = join(cli, 'scripts/build-owned/generator.ts');
      await writeFile(generator, `import '../../../../packages/cli-common/registerSourceRuntime.mjs';
const { value } = await import('../../src/daemon/startDaemon.ts'); console.log(value);`);
      await writeFile(join(ui, 'tsconfig.json'), JSON.stringify({ compilerOptions: { paths: { '@/*': ['./sources/*'] } } }));
      await writeFile(join(ui, 'sources/value.ts'), 'export const value = 43;');
      await writeFile(join(ui, 'sources/index.ts'), "import { value } from '@/value'; console.log(value);");
      const prebuild = join(ui, 'scripts/prebuild.mjs');
      await writeFile(prebuild, `import { createCliSourceLoader } from '../../../packages/cli-common/cliSourceLoader.mjs';
const loader = await createCliSourceLoader('fixture-ui-prebuild');
try {
  await loader.import(${JSON.stringify(pathToFileURL(generator).href)}, import.meta.url);
  await import('../sources/index.ts');
}
finally { await loader.unregister(); }`);
      for (const cwd of [fixture, cli, ui]) {
        for (const entry of [join(cli, 'src/index.ts'), generator, join(ui, 'sources/index.ts'), prebuild]) {
          const { stdout } = await promisify(execFile)(process.execPath, [
            '--experimental-strip-types', '--import', join(common, 'registerSourceRuntime.mjs'), entry,
          ], { cwd, env: { ...process.env, NODE_OPTIONS: '', TSX_TSCONFIG_PATH: '', TMPDIR: fixture, TEMP: fixture, TMP: fixture } });
          const expected = entry === join(cli, 'src/index.ts') ? '42 42 true'
            : entry === join(ui, 'sources/index.ts') ? '43' : entry === prebuild ? '42\n43' : '42';
          expect(stdout.trim()).toBe(expected);
        }
      }
    } finally { await rm(fixture, { recursive: true, force: true }); }
  });

  it('links source-only SDK exports before tsx can select stale UI declaration paths', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'happier-source-ui-declarations-'));
    const repoDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
    try {
      const common = join(fixture, 'packages/cli-common');
      const ui = join(fixture, 'apps/ui');
      await mkdir(common, { recursive: true });
      await mkdir(ui, { recursive: true });
      for (const name of ['registerSourceRuntime.mjs', 'tsx-esbuild-proxy.cjs', 'sourceRuntimeEntries.mjs', 'sourceRuntimeDependencies.mjs', 'packageExportMatch.cjs', 'cliRuntimeSidecars.mjs']) {
        await cp(join(repoDir, 'packages/cli-common', name), join(common, name));
      }
      await symlink(join(repoDir, 'node_modules'), join(fixture, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
      await writeFile(join(ui, 'tsconfig.json'), JSON.stringify({ compilerOptions: { paths: {
        '@happier-dev/plugin-sdk/*': ['../../packages/plugin-sdk/dist/*/index.d.ts'],
      } } }));
      const stale = 'export const stale = true;';
      const sources = [
        ['plugin-sdk', 'sessions', 'SessionInputForgeEvidenceV1Schema'],
        ['plugin-sdk', 'protocol', 'ScmHostingRepositoryIdentityV1ProtocolSchema'],
        ['protocol', 'evidence', 'sourceProtocolEvidence'],
      ];
      for (const directory of ['plugin-sdk', 'protocol']) {
        const root = join(fixture, 'packages', directory);
        const exports = {};
        for (const [, subpath, name] of sources.filter(([owner]) => owner === directory)) {
          await mkdir(join(root, 'src', subpath), { recursive: true });
          await mkdir(join(root, 'dist', subpath), { recursive: true });
          exports[`./${subpath}`] = { 'happier-source': `./src/${subpath}/index.ts`, default: `./dist/${subpath}/index.js` };
          await writeFile(join(root, 'src', subpath, 'index.ts'), `export const ${name} = ${JSON.stringify(name)};`);
          await writeFile(join(root, 'dist', subpath, 'index.d.ts'), 'export declare const stale: boolean;');
          await writeFile(join(root, 'dist', subpath, 'index.js'), stale);
        }
        await writeFile(join(root, 'package.json'), JSON.stringify({ name: `@happier-dev/${directory}`, type: 'module', exports }));
      }
      const manifest = join(ui, 'manifest.mjs');
      await writeFile(manifest, sources.map(([owner, subpath, name]) => `import { ${name} } from '@happier-dev/${owner}/${subpath}';`).join('\n')
        + `\nexport const evidence = [${sources.map(([, , name]) => name).join(',')}];`);
      const { stdout } = await promisify(execFile)(process.execPath, [
        '--conditions=happier-source', '--import', join(common, 'registerSourceRuntime.mjs'),
        '--input-type=module', '-e', `
import { createRequire } from 'node:module';
const imported = await import(${JSON.stringify(pathToFileURL(manifest).href)});
const required = createRequire(import.meta.url)(${JSON.stringify(manifest)});
console.log(JSON.stringify([imported.evidence, required.evidence]));
`,
      ], { cwd: ui, env: { ...process.env, NODE_OPTIONS: '', TSX_TSCONFIG_PATH: join(ui, 'tsconfig.json') } });
      const expected = sources.map(([, , name]) => name);
      expect(JSON.parse(stdout)).toEqual([expected, expected]);
      for (const [owner, subpath] of sources) {
        expect(await readFile(join(fixture, 'packages', owner, 'dist', subpath, 'index.js'), 'utf8')).toBe(stale);
      }
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('retains importer dependencies and conditions across a host dependency relayout', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-source-import-owner-'));
    try {
      const plugin = join(root, 'installed plugin#owner');
      const host = join(root, 'apps/cli');
      const outputRoot = join(root, 'runtime');
      const output = join(outputRoot, 'apps/cli');
      for (const directory of [root, plugin]) {
        const dependency = join(directory, 'node_modules', 'fixture-css');
        await mkdir(dependency, { recursive: true });
        await writeFile(join(dependency, 'package.json'), JSON.stringify({ name: 'fixture-css', type: 'module',
          exports: { import: './index.js', require: './index.cjs' } }));
        const owner = directory === plugin ? 'plugin' : 'host';
        await writeFile(join(dependency, 'index.js'), `export const generate = '${owner}-import';`);
        await writeFile(join(dependency, 'index.cjs'), `module.exports = { generate: '${owner}-require' };`);
      }
      await writeFile(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
      await writeFile(join(plugin, 'shape.js'), "import { generate } from 'fixture-css'; export { generate }; export const required = require('fixture-css').generate;");
      await writeFile(join(plugin, 'index.js'), "export async function parse() { const shape = await import('./shape.js'); return [shape.generate, shape.required]; } export async function optional() { return import('fixture-uninstalled'); }");
      const nested = join(host, 'node_modules/fixture-relayout');
      await mkdir(nested, { recursive: true });
      await writeFile(join(nested, 'package.json'), JSON.stringify({ name: 'fixture-relayout', type: 'module',
        exports: { import: './index.js', require: './index.cjs' } }));
      await writeFile(join(nested, 'index.js'), "export const value = 'host-import';");
      await writeFile(join(nested, 'index.cjs'), "module.exports = { value: 'host-require' };");
      await writeFile(join(host, 'index.js'), `export { parse, optional } from '../../installed plugin#owner/index.js';
import { value } from 'fixture-relayout';
export const hostValues = [value, require('fixture-relayout').value];
export async function lazyHost() { return (await import('fixture-relayout')).value; }`);
      await mkdir(output, { recursive: true });
      await symlink(join(root, 'node_modules'), join(outputRoot, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
      await symlink(join(host, 'node_modules'), join(output, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
      await build({ entryPoints: [join(host, 'index.js')], outdir: output, bundle: true,
        splitting: true, format: 'esm', platform: 'node',
        banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
        plugins: [createWorkspaceSourceResolver({ workspacePackages: new Map(), requireFromProject: createRequire(join(host, 'package.json')) })],
      });
      // Native import observes the emitted graph without Vitest re-resolving it.
      const probe = async () => {
        const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
const m = await import(${JSON.stringify(pathToFileURL(join(output, 'index.js')).href)});
let missing; try { await m.optional(); } catch (e) { missing = e.code; }
console.log(JSON.stringify({ parsed: await m.parse(), missing, hostValues: m.hostValues, lazyHost: await m.lazyHost() }));
`]);
        expect(JSON.parse(stdout)).toEqual({ parsed: ['plugin-import', 'plugin-require'], missing: 'ERR_MODULE_NOT_FOUND',
          hostValues: ['host-import', 'host-require'], lazyHost: 'host-import' });
      };
      await probe();
      await cp(nested, join(root, 'node_modules/fixture-relayout'), { recursive: true });
      await rm(nested, { recursive: true });
      await probe();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('links named imports through a dynamically imported star re-export of a host package', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-source-star-reexport-'));
    try {
      const host = join(root, 'apps/cli');
      const dependency = join(root, 'node_modules/fixture-sdk');
      await mkdir(dependency, { recursive: true });
      await mkdir(join(host, 'sdk'), { recursive: true });
      await writeFile(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
      await writeFile(join(host, 'package.json'), JSON.stringify({ type: 'module' }));
      await writeFile(join(dependency, 'package.json'), JSON.stringify({ name: 'fixture-sdk', type: 'module', exports: { import: './index.js' } }));
      await writeFile(join(dependency, 'index.js'), "export class Client { name = 'sdk-client'; }");
      // The CLI's MCP SDK shims have this shape (apps/cli/src/mcp/sdk/*.ts); a dynamic import makes the shim a split entry.
      await writeFile(join(host, 'sdk/client.js'), "export * from 'fixture-sdk';");
      await writeFile(join(host, 'index.js'), `import { Client } from './sdk/client.js';
export const staticName = new Client().name;
export async function lazyName() { return new (await import('./sdk/client.js')).Client().name; }`);
      const output = join(root, 'runtime/apps/cli');
      await build({ entryPoints: [join(host, 'index.js')], outdir: output, bundle: true,
        splitting: true, format: 'esm', platform: 'node', logLevel: 'silent',
        plugins: [createWorkspaceSourceResolver({ workspacePackages: new Map(), requireFromProject: createRequire(join(host, 'package.json')) })],
      });
      const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
const m = await import(${JSON.stringify(pathToFileURL(join(output, 'index.js')).href)});
console.log(JSON.stringify([m.staticName, await m.lazyName()]));
`]);
      expect(JSON.parse(stdout)).toEqual(['sdk-client', 'sdk-client']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps a star re-exported package external when the build keeps all packages external', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-source-star-external-'));
    try {
      const dependency = join(root, 'node_modules/fixture-sdk');
      await mkdir(dependency, { recursive: true });
      await writeFile(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
      await writeFile(join(dependency, 'package.json'), JSON.stringify({ name: 'fixture-sdk', type: 'module', exports: { import: './index.js' } }));
      await writeFile(join(dependency, 'index.js'), "export const name = 'installed-sdk';");
      await writeFile(join(root, 'client.js'), "export * from 'fixture-sdk';");
      await writeFile(join(root, 'index.js'), "import { name } from './client.js'; console.log(name);");
      const outfile = join(root, 'out/index.js');
      await build({ entryPoints: [join(root, 'index.js')], outfile, bundle: true, packages: 'external',
        format: 'esm', platform: 'node', logLevel: 'silent',
        plugins: [createWorkspaceSourceResolver({ workspacePackages: new Map(), requireFromProject: createRequire(join(root, 'package.json')) })],
      });
      // The output must read the installed package, not a copy bundled into it.
      await writeFile(join(dependency, 'index.js'), "export const name = 'updated-sdk';");
      const { stdout } = await promisify(execFile)(process.execPath, [outfile]);
      expect(stdout.trim()).toBe('updated-sdk');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('loads Stack storage helpers without unrelated Home lifecycle and account schemas', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'happier-storage-imports-'));
    try {
      const loader = join(fixture, 'reject-unrelated-home.mjs');
      await writeFile(loader, `
export async function resolve(specifier, context, nextResolve) {
  const result = await nextResolve(specifier, context);
  if (/\\/(?:personalHome\\/bootAdmission|auth\\/accountDirectory)\\.(?:js|ts)$/.test(result.url)) {
    throw new Error('Stack storage loaded unrelated Home lifecycle/schema: ' + result.url);
  }
  return result;
}
`);
      const { stdout } = await promisify(execFile)(process.execPath, [
        '--no-warnings', '--experimental-loader', loader,
        '--import', fileURLToPath(new URL('../registerSourceRuntime.mjs', import.meta.url)),
        '--input-type=module', '-e', `
const { applyRuntimeServerDatabaseEnv } = await import(${JSON.stringify(new URL('../../../apps/stack/scripts/utils/server/apply_runtime_server_database_env.mjs', import.meta.url).href)});
const { hasRetainedServerData } = await import(${JSON.stringify(new URL('../../../apps/stack/scripts/utils/dev_targets/retained_server_data.mjs', import.meta.url).href)});
const env = { HAPPIER_SERVER_LIGHT_DATA_DIR: ${JSON.stringify(join(fixture, 'server-data'))} };
applyRuntimeServerDatabaseEnv({ env, serverDir: ${JSON.stringify(fixture)} });
console.log(JSON.stringify({ databaseUrl: env.DATABASE_URL, retained: await hasRetainedServerData(${JSON.stringify(join(fixture, 'missing'))}) }));
`,
      ], { env: { ...process.env, NODE_OPTIONS: '' } });
      const result = JSON.parse(stdout);
      expect(result.databaseUrl).toMatch(/happier-server-light\.sqlite/);
      expect(result.retained).toBe(false);
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('loads ESM and CommonJS tools without indexing or probing sockets in the shared tsx directory', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'happier-source-cache-'));
    try {
      const marker = join(fixture, 'cache-indexed');
      const socketProbe = join(fixture, 'socket-probed');
      const observer = join(fixture, 'observe-cache.mjs');
      // Observe filesystem and socket access without replacing tsx or its transforms.
      await writeFile(observer, `
import fs from 'node:fs';
import net from 'node:net';
import { basename } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
const createConnection = net.createConnection;
net.createConnection = function(target, ...args) {
  const path = typeof target === 'string' ? target : target?.path;
  if (path?.includes(${JSON.stringify(fixture)})) fs.writeFileSync(${JSON.stringify(socketProbe)}, path);
  return createConnection.call(this, target, ...args);
};
const readdirSync = fs.readdirSync;
fs.readdirSync = function(path, ...args) {
  if (basename(String(path)).startsWith('tsx-')) fs.writeFileSync(${JSON.stringify(marker)}, 'indexed');
  return readdirSync.call(this, path, ...args);
};
syncBuiltinESMExports();
`);
      const esm = join(fixture, 'source.mts');
      const cjs = join(fixture, 'source.cts');
      await writeFile(esm, 'export enum Value { answer = 42 }');
      await writeFile(cjs, 'export enum Value { answer = 43 }');
      const { stdout } = await promisify(execFile)(process.execPath, [
        '--import', observer,
        '--import', fileURLToPath(new URL('../registerSourceRuntime.mjs', import.meta.url)),
        '--input-type=module', '-e', `
import { createRequire } from 'node:module';
const esm = await import(${JSON.stringify(pathToFileURL(esm).href)});
const cjs = createRequire(import.meta.url)(${JSON.stringify(cjs)});
console.log(JSON.stringify([esm.Value.answer, cjs.Value.answer, (await import('node:os')).tmpdir()]));
`,
      ], { env: { ...sourceRuntimeEnv(), NODE_OPTIONS: '', TSX_DISABLE_CACHE: '', TMPDIR: fixture, TEMP: fixture, TMP: fixture } });
      expect(JSON.parse(stdout)).toEqual([42, 43, fixture]);
      expect(existsSync(marker), 'source-tool bootstrap must not retain the shared cache directory index').toBe(false);
      expect(existsSync(socketProbe), 'non-CLI tools must not look up a parent socket in the shared cache').toBe(false);
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('reuses finite CLI source transforms while scoping daemon-hosted cache indexes', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'happier-finite-source-cache-'));
    const repoDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
    try {
      const common = join(fixture, 'packages/cli-common');
      const cli = join(fixture, 'apps/cli/src');
      await mkdir(common, { recursive: true });
      await mkdir(join(cli, 'cli'), { recursive: true });
      for (const name of ['registerSourceRuntime.mjs', 'tsx-esbuild-proxy.cjs', 'sourceRuntimeEntries.mjs', 'sourceRuntimeDependencies.mjs',
        'packageExportMatch.cjs', 'cliRuntimeSidecars.mjs']) {
        await cp(join(repoDir, 'packages/cli-common', name), join(common, name));
      }
      await cp(join(repoDir, 'apps/cli/src/cli/readStartedByArg.mjs'), join(cli, 'cli/readStartedByArg.mjs'));
      await symlink(join(repoDir, 'node_modules'), join(fixture, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
      await writeFile(join(fixture, 'package.json'), JSON.stringify({ type: 'module' }));
      const indexed = join(fixture, 'cache-indexed');
      const reused = join(fixture, 'cache-read');
      const observer = join(fixture, 'observe-cache.mjs');
      // Observe tsx's real cache IO; transforms and source resolution stay real.
      await writeFile(observer, `
import fs from 'node:fs';
import { basename, dirname } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
const readdirSync = fs.readdirSync;
fs.readdirSync = function(path, ...args) {
  if (basename(String(path)).startsWith('tsx-')) fs.writeFileSync(${JSON.stringify(indexed)}, String(path));
  return readdirSync.call(this, path, ...args);
};
const readFileSync = fs.readFileSync;
fs.readFileSync = function(path, ...args) {
  if (basename(dirname(String(path))).startsWith('tsx-')) fs.writeFileSync(${JSON.stringify(reused)}, 'read');
  return readFileSync.call(this, path, ...args);
};
syncBuiltinESMExports();
`);
      const entry = join(cli, 'index.mjs');
      const value = join(cli, 'value.mts');
      await writeFile(entry, `await import(${JSON.stringify(pathToFileURL(join(common, 'registerSourceRuntime.mjs')).href)});
const { tmpdir } = await import('node:os');
console.log(JSON.stringify({ value: (await import('./value.mts')).Value.answer, temp: tmpdir() }));`);
      await writeFile(value, 'export enum Value { answer = 42 }');
      const run = async (args = ['actions', 'invoke', 'inbox.get']) => {
        const { stdout } = await promisify(execFile)(process.execPath, ['--import', observer, entry, ...args], {
          env: { ...sourceRuntimeEnv(), NODE_OPTIONS: '', TSX_DISABLE_CACHE: '1', TMPDIR: fixture, TEMP: fixture, TMP: fixture },
        });
        const result = JSON.parse(stdout);
        expect(result.temp).toBe(fixture);
        return String(result.value);
      };
      expect(await run()).toBe('42');
      expect(existsSync(indexed), 'finite CLI must reuse tsx-owned disk transforms').toBe(true);
      await rm(reused, { force: true });
      expect(await run()).toBe('42');
      expect(existsSync(reused), 'a subsequent finite invocation must read the existing transform').toBe(true);
      await writeFile(value, 'export enum Value { answer = 43 }');
      expect(await run()).toBe('43');
      for (const args of [['daemon', 'start-sync'], ['daemon', 'background-service-worker'],
        ['codex', '--started-by', 'daemon'], ['codex', '--started-by=daemon']]) {
        await rm(indexed, { force: true });
        expect(await run(args)).toBe('43');
        expect(dirname(await readFile(indexed, 'utf8'))).toBe(join(fixture, '.happier', 'tsx-cache'));
      }

      await writeFile(join(fixture, '.happier-revision-tree-ref.json'), JSON.stringify({ revision: 'a'.repeat(40) }));
      await rm(indexed, { force: true });
      await rm(reused, { force: true });
      expect(await run(['daemon', 'start-sync'])).toBe('43');
      expect(existsSync(indexed), 'an immutable revision host must index its own cache').toBe(true);
      const scopedTempDir = join(fixture, '.happier-tsx-cache');
      expect(dirname(await readFile(indexed, 'utf8'))).toBe(scopedTempDir);
      expect(existsSync(reused), 'a cold revision must not reuse the ambient cache').toBe(false);
      expect(await run(['session-host'])).toBe('43');
      expect(dirname(await readFile(indexed, 'utf8'))).toBe(scopedTempDir);
      expect(existsSync(reused), 'the second host must read the revision transform').toBe(true);
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('compiler source paths retain authored JavaScript types without using built declarations', () => {
    const root = resolve('fixture-compiler-source');
    const packages = new Map([['fixture-compiler-source', { root, manifest: { exports: {
      './javascript': { types: './javascript.d.mts', default: './javascript.mjs' },
      './typescript': { types: './dist/typescript.d.ts', 'happier-source': './src/typescript.ts' },
      './generated-types': { types: './dist/generated.d.mts', 'happier-source': './src/generated.mjs' },
    } } }]]);
    expect(workspaceSourceCompilerPaths(packages)).toEqual({
      'fixture-compiler-source/javascript': [join(root, 'javascript.d.mts')],
      'fixture-compiler-source/typescript': [join(root, 'src/typescript.ts')],
      'fixture-compiler-source/generated-types': [join(root, 'src/generated.mjs')],
    });
    expect(resolveWorkspaceSource(packages, 'fixture-compiler-source/javascript')).toBe(join(root, 'javascript.mjs'));
  });

  it('selects the declared portable SDK source while preserving Node source ownership', async () => {
    const repoDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
    const packages = await readWorkspacePackages(repoDir);
    const sdkRoot = join(repoDir, 'packages/plugin-sdk');
    expect(resolveWorkspaceSource(packages, '@happier-dev/plugin-sdk', {
      conditions: ['react-native', 'browser'],
    })).toBe(join(sdkRoot, 'src/index.browser.ts'));
    expect(resolveWorkspaceSource(packages, '@happier-dev/plugin-sdk/contributions', {
      conditions: ['react-native', 'browser'],
    })).toBe(join(sdkRoot, 'src/contributions/index.browser.ts'));
    expect(resolveWorkspaceSource(packages, '@happier-dev/plugin-sdk')).toBe(join(sdkRoot, 'src/index.ts'));
    expect(workspaceSourceCompilerPaths(packages)['@happier-dev/plugin-sdk']).toEqual([join(sdkRoot, 'src/index.ts')]);
    expect(resolveWorkspaceSource(packages, '@happier-dev/plugin-sdk/async', {
      conditions: ['react-native', 'browser'],
    })).toBe(resolveWorkspaceSource(packages, '@happier-dev/plugin-sdk/async'));
    expect(resolveWorkspaceSource(packages, '@happier-dev/plugin-sdk/voice/client', {
      conditions: ['react-native', 'browser'],
    })).toBe(join(sdkRoot, 'src/voice/client/index.ts'));
  });

  it('preserves conditional wildcard exports without accepting a built-dist portable branch', () => {
    const root = resolve('fixture-author-root');
    const packages = new Map([['fixture-author', { root, manifest: { exports: {
      './portable/*': {
        browser: { 'happier-source': './src/browser/*.ts', default: './dist/browser/*.js' },
        'happier-source': './src/node/*.ts', default: './dist/node/*.js',
      },
      './published-only': {
        browser: { default: './dist/browser/published.js' },
        'happier-source': './src/node/published.ts',
      },
    } } }]]);
    expect(resolveWorkspaceSource(packages, 'fixture-author/portable/migration', {
      conditions: ['browser'],
    })).toBe(join(root, 'src/browser/migration.ts'));
    expect(resolveWorkspaceSource(packages, 'fixture-author/portable/migration')).toBe(join(root, 'src/node/migration.ts'));
    expect(() => resolveWorkspaceSource(packages, 'fixture-author/published-only', {
      conditions: ['browser'],
    })).toThrow('Source runtime requires an explicit source export');
  });

  it('bundles from an installed package copy that has no checkout beside it', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'happier-installed-cli-common-'));
    try {
      const packageRoot = join(fixture, 'node_modules/@happier-dev/cli-common');
      await mkdir(packageRoot, { recursive: true });
      const source = fileURLToPath(new URL('..', import.meta.url));
      for (const name of (await readdir(source)).filter(name => name.endsWith('.mjs') && !name.includes('.test.'))) {
        await cp(join(source, name), join(packageRoot, name));
      }
      const outfile = join(fixture, 'bundle.mjs');
      // The Runner core is compiled this way: one standalone file from the installed copy.
      await build({ entryPoints: [join(packageRoot, 'sourceRuntimeEntries.mjs')], outfile,
        bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' });
      expect(await import(pathToFileURL(outfile).href)).toHaveProperty('readCliSourceEntries');
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('includes a bundled plugin native worker declared by its package imports', async () => {
    const repoDir = await mkdtemp(join(tmpdir(), 'happier-plugin-native-entries-'));
    try {
      const cliDir = join(repoDir, 'apps/cli');
      const locatorDir = join(cliDir, 'src/plugins/projection/registry/sources');
      const pluginDir = join(repoDir, 'packages/plugins/native-worker');
      await mkdir(locatorDir, { recursive: true });
      await mkdir(join(pluginDir, 'src/machine'), { recursive: true });
      await writeFile(join(pluginDir, 'src/index.ts'), 'export const activate = () => {};');
      await writeFile(join(pluginDir, 'src/machine/worker.ts'), 'export const value = 1;');
      await writeFile(join(pluginDir, 'package.json'), JSON.stringify({
        name: '@happier-dev/plugins-native-worker',
        exports: { '.': { 'happier-source': './src/index.ts', default: './dist/index.js' } },
        imports: { '#native-worker': { 'happier-source': './src/machine/worker.ts', default: './dist/machine/worker.js' } },
      }));
      await writeFile(join(locatorDir, 'generatedBundledPluginManifests.ts'),
        `export const BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS = ${JSON.stringify([{
          daemonEntryPath: './.happier-plugin/daemon.js',
          sourceSpec: { locator: '@happier-dev/plugins-native-worker' },
          manifest: { entrypoints: { daemon: './.happier-plugin/daemon.js' }, runtime: {} },
        }])};`);
      const { entries } = await readCliSourceEntries({ repoDir, manifest: {}, transform });
      expect(entries['packages/plugins/native-worker/dist/machine/worker']).toBe(join(pluginDir, 'src/machine/worker.ts'));
      expect(entries['packages/plugins/native-worker/.happier-plugin/daemon']).toBe(join(pluginDir, 'src/index.ts'));
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });

  it.each(['indexed', 'legacy'])('uses a %s bundled manifest for source entry and package metadata', async format => {
    const repoDir = await mkdtemp(join(tmpdir(), 'happier-indexed-plugin-source-'));
    try {
      const projectionRoot = join(repoDir, 'projection');
      const cliDir = join(projectionRoot, 'apps/cli');
      const locatorDir = join(cliDir, 'src/plugins/projection/registry/sources');
      const assetDir = join(cliDir, 'assets/bundled-plugin-manifests');
      const pluginDir = join(repoDir, 'packages/plugins/test-indexed');
      for (const directory of [locatorDir, assetDir, join(pluginDir, 'src')]) {
        await mkdir(directory, { recursive: true });
      }
      const { renderIndexedBundledDeclaration } = await import('../../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs');
      const daemon = './.happier-plugin/daemon.js';
      const inputSchema = { type: 'object' };
      const manifest = {
        entrypoints: { daemon },
        runtime: {},
        contributes: { actions: [{ id: 'test-indexed.inspect', inputSchema: format === 'indexed' ? null : inputSchema }] },
      };
      await writeFile(join(assetDir, 'test-indexed.json'), format === 'legacy' ? JSON.stringify(manifest) : renderIndexedBundledDeclaration({
        summary: { v: 1, declarationDigest: 'fixture', canonicalDeclarationDigest: 'fixture', manifest, inputHintsByActionId: {} },
        inputSchema: { valuesByActionId: { 'test-indexed.inspect': inputSchema } },
        resultSchema: { valuesByActionId: {} },
      }));
      await writeFile(join(pluginDir, 'package.json'), JSON.stringify({
        name: '@happier-dev/plugins-test-indexed',
        exports: {
          '.': { 'happier-source': './src/index.ts', default: './dist/index.js' },
          './daemon': { 'happier-source': './src/daemon.ts', default: './dist/daemon.js' },
        },
      }));
      await writeFile(join(pluginDir, 'src/index.ts'), 'export const manifest = {};');
      await writeFile(join(pluginDir, 'src/daemon.ts'), 'export const activate = () => {};');
      await writeFile(join(locatorDir, 'generatedBundledPluginManifests.ts'),
        `export const BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS = ${JSON.stringify([{
          daemonEntryPath: daemon,
          sourceSpec: { locator: '@happier-dev/plugins-test-indexed' },
          manifestRelativePath: 'assets/bundled-plugin-manifests/test-indexed.json',
        }])};`);
      const { entries, pluginMetadata } = await readCliSourceEntries({ repoDir, projectionRoot, manifest: {}, transform });
      expect(entries['packages/plugins/test-indexed/dist/index']).toBe(join(pluginDir, 'src/index.ts'));
      expect(entries['packages/plugins/test-indexed/.happier-plugin/daemon']).toBe(join(pluginDir, 'src/daemon.ts'));
      expect(entries['packages/plugins/test-indexed/dist/daemon']).toBe(join(pluginDir, 'src/daemon.ts'));
      expect(pluginMetadata[0].manifest.contributes.actions[0].inputSchema).toEqual(inputSchema);
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });

  it('compiles a file for a page anew when the store has it for Node', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'happier-source-page-'));
    try {
      await writeFile(join(fixture, 'callback.mts'), 'export const callback = () => { const inner = (x: number) => x; return inner(1); };\n');
      const runtime = new URL('../registerSourceRuntime.mjs', import.meta.url).href;
      const page = `(await import(${JSON.stringify(runtime)})).disableSourceRuntimeKeepNamesForDirectory(${JSON.stringify(fixture)});`;
      const usesHelper = before => execFileSync(process.execPath, ['--conditions=happier-source', '--import', runtime, '--input-type=module', '-e',
        `${before} const { callback } = await import(${JSON.stringify(pathToFileURL(join(fixture, 'callback.mts')).href)}); console.log(callback.toString().includes('__name'));`], {
        env: { ...sourceRuntimeEnv(), HAPPIER_SOURCE_RUNTIME_ONE_SHOT: '1', HAPPIER_SOURCE_RUNTIME_TRANSFORM_DIR: join(fixture, 'store') }, encoding: 'utf8',
      }).trim();
      await mkdir(join(fixture, 'store'));
      expect([usesHelper(''), usesHelper(page), usesHelper(''), usesHelper(page)]).toEqual(['true', 'false', 'true', 'false']);
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  });
});

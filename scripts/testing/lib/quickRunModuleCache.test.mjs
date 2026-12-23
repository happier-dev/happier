import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { quickRunModuleCacheEnv, trimSharedModuleCache } from './quickRunModuleCache.mjs';

const repoRoot = resolve(import.meta.dirname, '../../..');
const linux = { skip: process.platform !== 'linux', timeout: 180_000 };

async function createSlot(t) {
  const root = await mkdtemp(join(tmpdir(), 'quick-module-cache-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scratch = join(root, 'hstack-slot03');
  const source = join(scratch, 'focused-source');
  const write = async (path, text) => {
    await mkdir(dirname(join(source, path)), { recursive: true });
    await writeFile(join(source, path), text);
  };
  await write('package.json', '{"name":"fixture","type":"module"}');
  await write('.gitignore', 'node_modules\ngenerated.ts\n');
  await write('apps/ui/package.json', '{"name":"ui","type":"module","imports":{"#lib":"./src/first.ts"}}');
  await write('apps/ui/plugin.ts', "export const marker = { name: 'marker', transform: (code: string) => code.replace('PLUGIN', 'plugin-1') };\n");
  await write('apps/ui/vitest.config.ts', "import { marker } from './plugin';\nexport default { plugins: [marker], define: { __FLAG__: JSON.stringify(process.env.FIXTURE_FLAG ?? 'flag-0') } };\n");
  await write('apps/ui/src/first.ts', "export default 'lib-1';\n");
  await write('apps/ui/src/second.ts', "export default 'lib-2';\n");
  await write('apps/ui/src/value/index.ts', "export const value = 'value-1';\n");
  await write('apps/ui/src/generated.ts', "export const generated = 'generated-1';\n");
  await write('apps/ui/src/all.ts', "import lib from '#lib';\nimport { value } from './value';\nimport { generated } from './generated';\nexport const all = [value, generated, lib, 'PLUGIN', __FLAG__].join(' ');\n");
  await write('apps/ui/src/all.test.ts', "import { expect, it } from 'vitest';\nimport { all } from './all';\nit('prints', () => { console.log('SEEN=' + all); expect(all).toBeTruthy(); });\n");
  await symlink(join(repoRoot, 'node_modules'), join(source, 'node_modules'), 'dir');
  const git = (...args) => execFileSync('git', args, { cwd: source, encoding: 'utf8' });
  git('init', '--quiet');
  let installIdentity = 'install-1';
  const run = (environment = {}) => {
    git('add', '--all');
    const cache = quickRunModuleCacheEnv({ scratch, source, installIdentity, environment });
    const result = spawnSync(process.execPath, [join(repoRoot, 'node_modules/vitest/vitest.mjs'), 'run', 'src/all.test.ts'], {
      cwd: join(source, 'apps/ui'), encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: root, NO_COLOR: '1', VITEST_FS_MODULE_CACHE: '0', ...environment, ...cache } });
    const seen = /SEEN=(.*)/u.exec(result.stdout)?.[1];
    return { seen, output: result.stdout + result.stderr, cache: cache.VITEST_FS_MODULE_CACHE_PATH };
  };
  return { root, scratch, source, write, run, install: identity => { installIdentity = identity; } };
}

test('a quick run reuses modules of the previous run in its slot', linux, async t => {
  const { run } = await createSlot(t);
  const first = run();
  assert.equal(first.seen, 'value-1 generated-1 lib-1 plugin-1 flag-0', first.output);
  const entries = (await readdir(first.cache)).sort();
  assert.ok(entries.length > 3, 'the first run stored its transformed modules');
  const second = run();
  assert.equal(second.seen, first.seen, second.output);
  assert.equal(second.cache, first.cache);
  assert.deepEqual((await readdir(second.cache)).sort(), entries, 'an unchanged run transforms nothing again');
});

test('a warm cache never hides a change that alters what a test loads', linux, async t => {
  const { run, write, source, install } = await createSlot(t);
  const expectSeen = (expected, message, environment) => {
    const result = run(environment);
    assert.equal(result.seen, expected, `${message}\n${result.output}`);
    return result;
  };
  const base = expectSeen('value-1 generated-1 lib-1 plugin-1 flag-0', 'first run');
  await write('apps/ui/src/value/index.ts', "export const value = 'value-2';\n");
  expectSeen('value-2 generated-1 lib-1 plugin-1 flag-0', 'a changed source file');
  await write('apps/ui/src/generated.ts', "export const generated = 'generated-2';\n");
  expectSeen('value-2 generated-2 lib-1 plugin-1 flag-0', 'a changed generated file');
  await write('apps/ui/plugin.ts', "export const marker = { name: 'marker', transform: (code: string) => code.replace('PLUGIN', 'plugin-2') };\n");
  expectSeen('value-2 generated-2 lib-1 plugin-2 flag-0', 'a changed plugin');
  expectSeen('value-2 generated-2 lib-1 plugin-2 flag-1', 'a config value from the command environment', { FIXTURE_FLAG: 'flag-1' });
  await write('apps/ui/package.json', '{"name":"ui","type":"module","imports":{"#lib":"./src/second.ts"}}');
  expectSeen('value-2 generated-2 lib-2 plugin-2 flag-0', 'a package mapping that leads elsewhere');
  await write('apps/ui/src/value.ts', "export const value = 'shadow';\n");
  expectSeen('shadow generated-2 lib-2 plugin-2 flag-0', 'a new file that wins an existing import');
  await rm(join(source, 'apps/ui/src/value.ts'));
  expectSeen('value-2 generated-2 lib-2 plugin-2 flag-0', 'the winning file is gone again');
  await rename(join(source, 'apps/ui/src/value/index.ts'), join(source, 'apps/ui/src/value.ts'));
  expectSeen('value-2 generated-2 lib-2 plugin-2 flag-0', 'a moved file');
  await rm(join(source, 'apps/ui/src/value.ts'));
  assert.equal(run().seen, undefined, 'an import whose file was deleted fails');
  await write('apps/ui/tsconfig.json', '{"compilerOptions":{"target":"es2022"},"files":["src/all.ts"]}');
  const typed = run().cache;
  await write('apps/ui/tsconfig.json', '{"compilerOptions":{"target":"es2022"},"files":["src/all.ts","src/first.ts"]}');
  assert.equal(run().cache, typed, 'a longer file list for the type check keeps the cache');
  await write('apps/ui/tsconfig.json', '{"compilerOptions":{"target":"es2020"},"files":["src/all.ts"]}');
  assert.notEqual(run().cache, typed, 'a changed compiler option starts a new cache');
  await write('apps/ui/tsconfig.vitest.json', '{"include":["src/**/*"]}');
  const mapped = run().cache;
  await write('apps/ui/tsconfig.vitest.json', '{"include":["src/all.ts"]}');
  assert.notEqual(run().cache, mapped, 'the lists of the config a path plugin reads count');
  install('install-2');
  assert.notEqual(run().cache, base.cache, 'changed dependencies start a new cache');
});

test('only a fixed slot path uses the cache, within its size, and the host can switch it off', linux, async t => {
  const { root, scratch, source } = await createSlot(t);
  execFileSync('git', ['add', '--all'], { cwd: source });
  const cacheFor = (installIdentity, options) => quickRunModuleCacheEnv({ scratch, source, installIdentity, ...options }).VITEST_FS_MODULE_CACHE_PATH;
  assert.deepEqual(quickRunModuleCacheEnv({ scratch: join(root, 'hstack-Ab12Cd'), source, installIdentity: 'a' }), {});
  const older = cacheFor('a');
  const newer = cacheFor('b');
  const entry = async (directory, name, writtenAt, readAt) => {
    await writeFile(join(directory, name), 'x'.repeat(25));
    await utimes(join(directory, name), readAt, writtenAt);
  };
  await entry(older, 'reused', 100, 200);
  await entry(older, 'unread', 300, 300);
  await entry(newer, 'reused', 400, 500);
  await entry(newer, 'unread', 600, 600);
  cacheFor('b', { maxBytes: 100 });
  assert.equal((await readdir(older)).length + (await readdir(newer)).length, 4, 'nothing goes while the slot is within its size');
  cacheFor('b', { maxBytes: 80 });
  assert.deepEqual([await readdir(older), await readdir(newer)], [['reused'], ['reused']], 'entries no run read back go first');
  cacheFor('b', { maxBytes: 40 });
  assert.deepEqual([await readdir(older), await readdir(newer)], [[], ['reused']], 'then the oldest');
  await writeFile(join(dirname(dirname(newer)), 'off'), '');
  assert.deepEqual(quickRunModuleCacheEnv({ scratch, source, installIdentity: 'b' }), {});
});

test('trimming a shared cache bounds all its folders and drops what no test read for longest', linux, async t => {
  const root = await mkdtemp(join(tmpdir(), 'shared-module-cache-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const entry = async (folder, name, writtenAt, readAt) => {
    await mkdir(join(root, folder, '_metadata.json'), { recursive: true });
    await writeFile(join(root, folder, name), 'x'.repeat(25));
    await utimes(join(root, folder, name), readAt, writtenAt);
  };
  const left = async () => (await Promise.all(['older', 'newer'].map(folder => readdir(join(root, folder)))))
    .flat().filter(name => name !== '_metadata.json').sort();
  await writeFile(join(root, 'trimmed'), '');
  await entry('older', 'read-long-ago', 100, 200);
  await entry('older', 'old-but-read', 50, 500);
  await entry('newer', 'unread', 300, 300);
  await entry('newer', 'new', 600, 600);
  trimSharedModuleCache(root, 100);
  assert.equal((await left()).length, 4, 'a cache within its size stays');
  await readFile(join(root, 'older', 'read-long-ago'));
  trimSharedModuleCache(root, 80);
  assert.deepEqual(await left(), ['new', 'read-long-ago'], 'the latest read counts, in both folders');
});

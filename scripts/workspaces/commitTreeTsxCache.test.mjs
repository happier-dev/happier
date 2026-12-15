import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as scratch from '../../apps/stack/scripts/utils/dev_targets/registered_scratch.mjs';

function fixtureRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'happier-transform-cache-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('the controller cache cap evicts older transforms and preserves IPC and foreign files', { skip: process.platform !== 'linux' }, async t => {
  const root = fixtureRoot(t);
  const cache = join(root, `tsx-${process.geteuid()}`);
  mkdirSync(cache);
  const transform = (id, seconds) => {
    const file = join(cache, `20000-${id.repeat(40)}`);
    writeFileSync(file, 'fixture');
    utimesSync(file, seconds, seconds);
    return file;
  };
  const oldest = transform('a', 1);
  const warmer = transform('b', 2);
  const newest = transform('c', 3);
  const alias = join(cache, `20000-${'d'.repeat(40)}`);
  symlinkSync(newest, alias);
  const foreign = join(cache, 'foreign-file');
  writeFileSync(foreign, 'other');
  const socket = join(cache, '123.pipe');
  const server = createServer().listen(socket);
  await once(server, 'listening');
  t.after(() => server.close());
  const allocated = statSync(newest).blocks * 512;

  scratch.trimTsxTransformCache(root, { maxEntries: 2, maxBytes: 3 * allocated });
  assert.equal(existsSync(oldest), false);
  assert.equal(existsSync(warmer), true);
  scratch.trimTsxTransformCache(root, { maxEntries: 2, maxBytes: allocated });
  assert.equal(existsSync(warmer), false);
  for (const file of [newest, alias, foreign, socket]) assert.equal(existsSync(file), true, file);
});

test('disposable publication CLI transforms do not index or populate the host cache', { skip: process.platform !== 'linux' }, t => {
  const root = fixtureRoot(t);
  const tsxRoot = join(root, `tsx-${process.geteuid()}`);
  const common = join(root, 'packages/cli-common');
  const cli = join(root, 'apps/cli/src');
  mkdirSync(common, { recursive: true });
  mkdirSync(join(cli, 'cli'), { recursive: true });
  mkdirSync(tsxRoot);
  symlinkSync(fileURLToPath(new URL('../../node_modules', import.meta.url)), join(root, 'node_modules'));
  for (const name of ['registerSourceRuntime.mjs', 'sourceRuntimeEntries.mjs', 'sourceRuntimeDependencies.mjs',
    'packageExportMatch.cjs', 'cliRuntimeSidecars.mjs']) {
    cpSync(new URL('../../packages/cli-common/' + name, import.meta.url), join(common, name));
  }
  cpSync(new URL('../../apps/cli/src/cli/readStartedByArg.mjs', import.meta.url), join(cli, 'cli/readStartedByArg.mjs'));
  const entry = join(cli, 'index.mjs');
  writeFileSync(entry, "console.log((await import('./value.mts')).Value.answer);");
  writeFileSync(join(cli, 'value.mts'), 'export enum Value { answer = 42 }');
  const run = (oneShot, extra = {}) => execFileSync(process.execPath, ['--import', join(common, 'registerSourceRuntime.mjs'), entry], {
    cwd: root, encoding: 'utf8',
    env: { ...process.env, NODE_OPTIONS: '', TMPDIR: root, HAPPIER_SOURCE_RUNTIME_ONE_SHOT: oneShot, ...extra },
  });
  assert.equal(run('1').trim(), '42');
  assert.deepEqual(readdirSync(tsxRoot), []);
  // Isolated plugin inspectors reuse the same source inside one publication.
  const scoped = join(root, 'publication');
  mkdirSync(scoped);
  const published = { HAPPIER_SOURCE_RUNTIME_TRANSFORM_DIR: scoped };
  assert.equal(run('1', published).trim(), '42');
  const cache = join(scoped, `tsx-${process.geteuid()}`);
  assert.ok(existsSync(cache) && readdirSync(cache).length, 'first inspector did not seed the private cache');
  const writes = () => readdirSync(cache).sort().map(name => [name, statSync(join(cache, name)).mtimeMs]);
  const first = writes();
  assert.equal(run('1', published).trim(), '42');
  assert.deepEqual(writes(), first, 'second inspector rewrote unchanged transforms');
  writeFileSync(join(cli, 'value.mts'), 'export enum Value { answer = 43 }');
  assert.equal(run('1', published).trim(), '43');
  assert.deepEqual(readdirSync(tsxRoot), []);
  assert.equal(run('').trim(), '43');
  assert.ok(readdirSync(tsxRoot).length > 0, 'ordinary finite CLI calls still create reusable transforms');
});

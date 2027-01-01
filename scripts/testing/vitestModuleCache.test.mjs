import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packages = fileURLToPath(new URL('../../node_modules', import.meta.url));

// A worker sets the cache for its runs.
const ownEnvironment = () => {
  const { VITEST_FS_MODULE_CACHE, VITEST_FS_MODULE_CACHE_PATH, VITEST_FS_MODULE_CACHE_FOLDERS, NODE_TEST_CONTEXT, FORCE_COLOR, CI, ...env } = process.env;
  return env;
};

// Our patch to Vitest. Its cache is shared by all runs of a checkout, so a wrong entry would stay for everybody.
// The hook edits the file after Vitest made the key of its cache entry (load), or after Vite read the old text (transform).
for (const [title, before, hook, edit] of [
  ['a file edited while a run starts and then put back is not loaded with the edit', 'landed', 'load(id)', 'edited'],
  ['a file edited after a run read it is not loaded without the edit', 'old', 'transform(code, id)', 'landed'],
]) test(title, t => {
  const folder = mkdtempSync(join(tmpdir(), 'vitest-module-cache-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  symlinkSync(packages, join(folder, 'node_modules'));
  const write = (name, text) => writeFileSync(join(folder, name), text);
  write('package.json', '{"type":"module"}');
  write('value.test.js', `import { expect, test } from 'vitest';
import { value } from './value.js';
test('value', () => { expect(value).toBe('landed'); });
`);
  write('vitest.config.js', `import { writeFileSync } from 'node:fs';
export default { plugins: [{ name: 'edit', enforce: 'pre', ${hook} {
  if (process.env.EDIT && id.endsWith('/value.js')) writeFileSync(id, 'export const value = "${edit}";');
} }], test: { fsModuleCache: true, fsModuleCachePath: './cache' } };
`);
  const env = ownEnvironment();
  const run = (value, edit) => {
    write('value.js', `export const value = "${value}";`);
    const result = spawnSync(process.execPath, [join(packages, 'vitest/vitest.mjs'), 'run'], { cwd: folder, env: { ...env, NO_COLOR: '1', EDIT: edit }, encoding: 'utf8' });
    return `${result.stdout}${result.stderr}`;
  };
  assert.match(run(before, '1'), /expected '(edited|old)' to be 'landed'/);
  assert.match(run('landed', ''), /Tests +1 passed/);
});

test('a file that is made while its importer is translated is made again where it is missing', t => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'vitest-module-cache-')));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  symlinkSync(packages, join(folder, 'node_modules'));
  const write = (name, text) => writeFileSync(join(folder, name), text);
  write('package.json', '{"type":"module"}');
  write('load.js', "export const load = () => import('./made.js');");
  write('value.test.js', `import { expect, test } from 'vitest';
import { load } from './load.js';
test('value', async () => { expect((await load()).value).toBe('made'); });
`);
  write('vitest.config.js', `import { writeFileSync } from 'node:fs';
export default { plugins: [{ name: 'make', enforce: 'pre', transform(code, id) {
  if (id.endsWith('/load.js')) writeFileSync(new URL('made.js', import.meta.url), 'export const value = "made";');
} }], test: { fsModuleCache: true, fsModuleCachePath: './cache' } };
`);
  for (const round of ['first', 'second']) {
    const { stdout, stderr } = spawnSync(process.execPath, [join(packages, 'vitest/vitest.mjs'), 'run'], { cwd: folder, env: { ...ownEnvironment(), NO_COLOR: '1' }, encoding: 'utf8' });
    assert.match(`${stdout}${stderr}`, /Tests +1 passed/, `the ${round} round`);
    rmSync(join(folder, 'made.js'));
  }
});

test('copies of a checkout in different folders share what was translated, and each runs its own files', t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'vitest-module-cache-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const run = name => {
    const folder = join(base, name), write = (file, text) => writeFileSync(join(folder, file), text);
    mkdirSync(join(folder, 'app'), { recursive: true });
    symlinkSync(packages, join(folder, 'node_modules'));
    write('package.json', '{"type":"module"}');
    // Outside of Vite's root, so that Vite names it by its full path.
    write('outside.js', 'export const place = import.meta.url;');
    write('app/value.test.js', `import { expect, test } from 'vitest';
import { place } from '../outside.js';
test('place', () => { expect([place, import.meta.url]).toEqual([process.env.OUTSIDE, process.env.INSIDE]); });
`);
    write('app/vitest.config.js', `import { appendFileSync } from 'node:fs';
export default { plugins: [{ name: 'count', enforce: 'pre', transform(code, id) { appendFileSync(process.env.TRANSLATED, id + '\\n'); } }],
  test: { fsModuleCache: true, fsModuleCachePath: process.env.CACHE } };
`);
    const translated = join(base, `translated-${name}`), url = file => pathToFileURL(join(folder, file)).href;
    writeFileSync(translated, '');
    const { stdout, stderr } = spawnSync(process.execPath, [join(packages, 'vitest/vitest.mjs'), 'run'], { cwd: join(folder, 'app'), encoding: 'utf8',
      env: { ...ownEnvironment(), NO_COLOR: '1', CACHE: join(base, 'cache'), TRANSLATED: translated, OUTSIDE: url('outside.js'), INSIDE: url('app/value.test.js'), VITEST_FS_MODULE_CACHE_FOLDERS: JSON.stringify([folder]) } });
    assert.match(`${stdout}${stderr}`, /Tests +1 passed/);
    return readFileSync(translated, 'utf8').split('\n').filter(id => id.startsWith(folder)).length;
  };
  assert.equal(run('one'), 2);
  assert.equal(run('another'), 0);
});

test('what several configurations translated the same way is kept once', t => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'vitest-module-cache-')));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  symlinkSync(packages, join(folder, 'node_modules'));
  writeFileSync(join(folder, 'package.json'), '{"type":"module"}');
  writeFileSync(join(folder, 'value.test.js'), `import { expect, test } from 'vitest';
test('value', () => { expect(1).toBe(1); });
`);
  for (const name of ['one', 'another', 'one']) {
    writeFileSync(join(folder, `${name}.config.js`), `export default { plugins: [{ name: '${name}' }], test: { fsModuleCache: true, fsModuleCachePath: './cache' } };`);
    const { stdout, stderr } = spawnSync(process.execPath, [join(packages, 'vitest/vitest.mjs'), 'run', '--config', `${name}.config.js`], { cwd: folder, env: { ...ownEnvironment(), NO_COLOR: '1' }, encoding: 'utf8' });
    assert.match(`${stdout}${stderr}`, /Tests +1 passed/);
  }
  const cache = join(folder, 'cache'), kept = readdirSync(cache).filter(name => /^[0-9a-f]{40}$/.test(name));
  assert.equal(kept.length, 2);
  assert.equal(new Set(kept.map(name => statSync(join(cache, name)).ino)).size, 1);
});

// A package can have its own copy of Vitest. `test` of one copy does not know the tests that the other one runs.
test('a run does not load what another copy of Vitest translated', t => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'vitest-module-cache-')));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const own = realpathSync(join(packages, 'vitest')), beside = join(own, '..');
  mkdirSync(join(folder, 'node_modules'));
  for (const name of readdirSync(beside)) if (name !== 'vitest') symlinkSync(join(beside, name), join(folder, 'node_modules', name));
  cpSync(own, join(folder, 'node_modules/vitest'), { recursive: true });
  writeFileSync(join(folder, 'package.json'), '{"type":"module"}');
  writeFileSync(join(folder, 'value.test.js'), `import { expect, test } from 'vitest';
test('value', () => { expect(1).toBe(1); });
`);
  writeFileSync(join(folder, 'vitest.config.js'), "export default { test: { fsModuleCache: true, fsModuleCachePath: './cache' } };");
  for (const copy of [own, join(folder, 'node_modules/vitest')]) {
    const { stdout, stderr } = spawnSync(process.execPath, [join(copy, 'vitest.mjs'), 'run'], { cwd: folder, env: { ...ownEnvironment(), NO_COLOR: '1' }, encoding: 'utf8' });
    assert.match(`${stdout}${stderr}`, /Tests +1 passed/);
  }
});

test('a removed disk transform is recreated before it is served again', t => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'vitest-module-cache-')));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  symlinkSync(packages, join(folder, 'node_modules'));
  writeFileSync(join(folder, 'value.ts'), 'export const value: number = 42;');
  writeFileSync(join(folder, 'vitest.config.mjs'), 'export default {};');
  const entry = join(folder, 'recover.mjs');
  writeFileSync(entry, `
import assert from 'node:assert/strict';
import { unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { createVitest } from 'vitest/node';

async function withTransform(run) {
  const vitest = await createVitest('test', {
    root: process.cwd(), config: 'vitest.config.mjs', watch: false,
    fsModuleCache: true, fsModuleCachePath: resolve('cache'),
  });
  try {
    const [project] = vitest.projects;
    await run(() => project._transformService.transform(resolve('value.ts'), project.vite.environments.ssr));
  } finally {
    await vitest.close();
  }
}

await withTransform(async transform => assert.match((await transform()).code, /42/));
await withTransform(async transform => {
  const cached = await transform();
  unlinkSync(cached.__vitestTmp);
  assert.match((await transform()).code, /42/);
});
`);
  const { status, stdout, stderr } = spawnSync(process.execPath, [entry], {
    cwd: folder, env: ownEnvironment(), encoding: 'utf8',
  });
  assert.equal(status, 0, stdout + stderr);
});

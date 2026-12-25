import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const packages = fileURLToPath(new URL('../../node_modules', import.meta.url));

// Our patch to Vitest. Its cache is shared by all runs of a checkout, so a wrong entry would stay for everybody.
test('a file edited while a run starts and then put back is not loaded with the edit', t => {
  const folder = mkdtempSync(join(tmpdir(), 'vitest-module-cache-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  symlinkSync(packages, join(folder, 'node_modules'));
  const write = (name, text) => writeFileSync(join(folder, name), text);
  write('package.json', '{"type":"module"}');
  write('value.test.js', `import { expect, test } from 'vitest';
import { value } from './value.js';
test('value', () => { expect(value).toBe('landed'); });
`);
  // Vite asks this plugin for the file after Vitest made the key of its cache entry, and then reads it.
  write('vitest.config.js', `import { writeFileSync } from 'node:fs';
export default { plugins: [{ name: 'edit', enforce: 'pre', load(id) {
  if (process.env.EDIT && id.endsWith('/value.js')) writeFileSync(id, 'export const value = "edited";');
} }], test: { fsModuleCache: true, fsModuleCachePath: './cache' } };
`);
  // A worker switches the cache off for its runs.
  const { VITEST_FS_MODULE_CACHE, VITEST_FS_MODULE_CACHE_PATH, NODE_TEST_CONTEXT, FORCE_COLOR, CI, ...env } = process.env;
  const run = edit => {
    write('value.js', 'export const value = "landed";');
    const result = spawnSync(process.execPath, [join(packages, 'vitest/vitest.mjs'), 'run'], { cwd: folder, env: { ...env, NO_COLOR: '1', EDIT: edit }, encoding: 'utf8' });
    return `${result.stdout}${result.stderr}`;
  };
  assert.match(run('1'), /expected 'edited' to be 'landed'/);
  assert.match(run(''), /Tests +1 passed/);
});

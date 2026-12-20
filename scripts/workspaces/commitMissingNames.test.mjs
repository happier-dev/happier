// @happier-test-preparation source
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

import { createTempFixture } from '../../apps/stack/scripts/testkit/core/temp_fixture.mjs';

test('commit missing names follows oxlint after the installed generation rotates', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-missing-names-rollover-' });
  const git = (args, input) => execFileSync('git', args, { cwd: fixture.root, input, encoding: 'utf8' }).trim();
  git(['init', '--quiet']);
  const path = 'example.ts';
  const makeTree = source => {
    const blob = git(['hash-object', '-w', '--stdin'], source);
    return git(['mktree'], `100644 blob ${blob}\t${path}\n`);
  };
  const base = makeTree('export const value = 1;\n');
  const candidate = makeTree('export const value = newMissing();\n');

  // Load the real gate under a fixture checkout in a single process. Its
  // dependencies use the normal repository layout and real implementations.
  await mkdir(fixture.path('scripts/workspaces'), { recursive: true });
  for (const file of ['commitMissingNames.mjs', 'commitSourceSyntax.mjs', 'commitGateScratch.mjs', 'commitGateDiskFloor.mjs']) {
    await copyFile(new URL(`./${file}`, import.meta.url), fixture.path('scripts/workspaces', file));
  }
  for (const directory of ['apps', 'packages']) {
    await symlink(fileURLToPath(new URL(`../../${directory}/`, import.meta.url)), fixture.path(directory), 'junction');
  }

  // Two CLI stand-ins model the external executable and its JSON/exit contract.
  const install = async (label, diagnostics) => {
    const pkg = fixture.path('.happier/deps', label, 'node_modules/oxlint');
    await mkdir(`${pkg}/bin`, { recursive: true });
    await writeFile(`${pkg}/package.json`, '{"name":"oxlint","exports":{"./package.json":"./package.json"}}');
    await writeFile(`${pkg}/bin/oxlint`, `console.log(${JSON.stringify(JSON.stringify({ diagnostics }))});\n`
      + `process.exitCode = ${diagnostics.length ? 1 : 0};\n`);
    return pkg;
  };
  const old = await install('old', []);
  const current = await install('current', [{ filename: `after/${path}`, code: 'eslint(no-undef)', severity: 'error',
    message: "'newMissing' is not defined.", labels: [{ span: { line: 1 } }] }]);
  await mkdir(fixture.path('node_modules'));
  const installed = fixture.path('node_modules/oxlint');
  await symlink(old, installed, 'junction');
  const { commitMissingNames } = await import(pathToFileURL(fixture.path('scripts/workspaces/commitMissingNames.mjs')));
  const check = tree => commitMissingNames({ repo: fixture.root, base, tree, paths: [{ path, status: 'M' }] });
  assert.deepEqual(await check(base), []);

  await rm(installed, { recursive: true });
  await symlink(current, installed, 'junction');
  await rm(fixture.path('.happier/deps/old'), { recursive: true });
  assert.deepEqual(await check(candidate), [`${path}:1: 'newMissing' is not defined.`]);

  await rm(`${current}/bin/oxlint`);
  await assert.rejects(check(candidate), error => error.code === 1 && /MODULE_NOT_FOUND/u.test(error.stderr));
});

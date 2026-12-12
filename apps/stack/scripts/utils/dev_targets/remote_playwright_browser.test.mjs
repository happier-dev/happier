// @happier-test-preparation source
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';

const bootstrap = fileURLToPath(new URL('./remote_dependency_bootstrap.mjs', import.meta.url));

async function installFixture(t, { bundled = false } = {}) {
  const fixture = await createTempFixture(t);
  const repo = fixture.path('command-replica');
  const consumer = join(repo, 'packages', 'tests');
  const modules = fixture.path('dependency-publication', 'node_modules');
  const cache = fixture.path('user-browser-cache');
  const executable = join(cache, bundled ? 'overlay-browser' : 'locked-browser');
  const invocations = fixture.path('installer-invocations');
  await mkdir(consumer, { recursive: true });
  await mkdir(modules, { recursive: true });
  await symlink(modules, join(consumer, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');

  const files = {
    '@playwright/test/package.json': JSON.stringify({ exports: { './cli': './cli.js' } }),
    '@playwright/test/cli.js': `
      const fs = require('node:fs');
      fs.appendFileSync(${JSON.stringify(invocations)}, JSON.stringify(process.argv.slice(2)) + '\\n');
      if (process.env.PLAYWRIGHT_DOWNLOAD_FAIL) process.exit(37);
      fs.mkdirSync(process.env.PLAYWRIGHT_BROWSERS_PATH, { recursive: true });
      fs.writeFileSync(${JSON.stringify(executable)}, 'browser');
    `,
    'playwright/package.json': JSON.stringify({ exports: { './package.json': './package.json' } }),
    'playwright-core/package.json': JSON.stringify({ exports: {
      [bundled ? './lib/coreBundle' : './lib/server/registry/index']: './registry.cjs',
    } }),
    'playwright-core/registry.cjs': `
      const path = require('node:path');
      const registry = {
        findExecutable: name => name === 'chromium-headless-shell' && {
          executablePath: () => path.join(process.env.PLAYWRIGHT_BROWSERS_PATH, ${JSON.stringify(bundled ? 'overlay-browser' : 'locked-browser')}),
        },
      };
      module.exports = ${bundled ? '{ registry: { registry } }' : '{ registry }'};
    `,
  };
  for (const [name, contents] of Object.entries(files)) {
    const path = join(modules, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, contents);
  }
  return {
    executable, invocations,
    prepare: (env = {}) => spawnSync(process.execPath, [bootstrap, '--prepare-playwright', `--repo-dir=${repo}`], {
      cwd: repo, env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: cache, ...env }, encoding: 'utf8',
    }),
  };
}

for (const bundled of [false, true]) {
  test(`prepares the selected ${bundled ? 'overlay' : 'lockfile'} browser and makes zero warm installer calls`, async t => {
    const { executable, invocations, prepare } = await installFixture(t, { bundled });
    const result = prepare();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(await readFile(executable, 'utf8'), 'browser');
    assert.equal(prepare().status, 0);
    assert.deepEqual((await readFile(invocations, 'utf8')).trim().split('\n').map(JSON.parse), [
      ['install', 'chromium-headless-shell'],
    ]);
  });
}

test('browser installer failure emits a typed warning and leaves dependency preparation usable', async t => {
  const { executable, prepare } = await installFixture(t);
  const result = prepare({ PLAYWRIGHT_DOWNLOAD_FAIL: '1' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /HSTACK_PLAYWRIGHT_BROWSER_INSTALL_FAILED.*exit 37/u);
  assert.equal(prepare().status, 0);
  assert.equal(await readFile(executable, 'utf8'), 'browser');
});

import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { isDependencyRefreshLockActive } from './dependency_refresh.mjs';
import { ensureDepsInstalled } from './pm.mjs';

async function writePnpmInstallStub(binDir) {
  await mkdir(binDir, { recursive: true });
  const pnpmPath = join(binDir, 'pnpm');
  await writeFile(
    pnpmPath,
    [
      '#!/usr/bin/env node',
      "const { appendFileSync, mkdirSync, writeFileSync } = require('node:fs');",
      "if (process.argv[2] === '--version') {",
      "  process.stdout.write('12.14.0\\n');",
      '  process.exit(0);',
      '}',
      "if (process.argv[2] === 'install') {",
      "  appendFileSync(process.env.HAPPIER_SCOPE_LOG, `${process.env.HAPPIER_INSTALL_SCOPE || ''}\\n`);",
      "  mkdirSync('node_modules', { recursive: true });",
      "  writeFileSync('node_modules/.pnpm-integrity', 'fixture\\n');",
      '}',
    ].join('\n') + '\n',
    'utf-8',
  );
  await chmod(pnpmPath, 0o755);
}

test('ensureDepsInstalled retains cold output exclusion and runs subsequent warm readiness outside the writer', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-dependency-ready-action-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const componentDir = join(root, 'apps', 'ui');
  const binDir = join(root, 'bin');
  const cliLockPath = join(root, '.project', 'tmp', 'cli-dist-build.lock');
  await Promise.all([
    writeFile(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n'),
    mkdir(componentDir, { recursive: true }),
    mkdir(join(root, 'apps', 'cli'), { recursive: true }),
    mkdir(join(root, 'apps', 'server'), { recursive: true }),
  ]);
  await Promise.all([
    writeFile(join(root, 'package.json'), JSON.stringify({
      name: 'fixture',
      private: true,
      workspaces: ['apps/*'],
    }) + '\n', 'utf-8'),
    writeFile(join(root, 'pnpm-lock.yaml'), '# fixture\n', 'utf-8'),
    writeFile(join(root, 'apps', 'ui', 'package.json'), '{"name":"@happier-dev/ui"}\n', 'utf-8'),
    writeFile(join(root, 'apps', 'cli', 'package.json'), '{"name":"@happier-dev/cli"}\n', 'utf-8'),
    writeFile(join(root, 'apps', 'server', 'package.json'), '{"name":"@happier-dev/server"}\n', 'utf-8'),
  ]);
  await writePnpmInstallStub(binDir);

  const env = {
    ...process.env,
    PATH: [binDir, String(process.env.PATH ?? '')].filter(Boolean).join(delimiter),
    npm_execpath: '',
    CI: '1',
    // This checkout owns a cold installation. Exact-tree's borrowed view
    // disables refresh only for the test runner's enclosing checkout.
    HAPPIER_DEV_TARGET_EXECUTION: '',
    HAPPIER_STACK_SKIP_REFRESH_DEPS: '0',
    HAPPIER_STACK_DISABLE_REFRESH_DEPS: '0',
    HAPPIER_INSTALL_SCOPE: '',
    HAPPIER_STACK_HOME_DIR: root,
    HAPPIER_STACK_ENV_FILE: '',
    HAPPIER_STACK_PM_CACHE_BASE_DIR: join(root, 'cache'),
    HAPPIER_SCOPE_LOG: join(root, 'scope.log'),
  };
  const events = [];
  let releaseFirstAction;
  const releaseFirstActionPromise = new Promise((resolve) => {
    releaseFirstAction = resolve;
  });
  t.after(() => releaseFirstAction());
  let markFirstActionStarted;
  const firstActionStarted = new Promise((resolve) => {
    markFirstActionStarted = resolve;
  });

  const firstEnsure = ensureDepsInstalled(componentDir, 'fixture', {
    quiet: true,
    env,
    onDependenciesReady: async () => {
      assert.equal(isDependencyRefreshLockActive({ installDir: root, env }), true);
      await assert.rejects(() => stat(cliLockPath), { code: 'ENOENT' });
      events.push('first:action:start');
      markFirstActionStarted();
      await releaseFirstActionPromise;
      events.push('first:action:end');
    },
  });
  await Promise.race([
    firstActionStarted,
    firstEnsure.then(() => assert.fail('the cold install finished before its readiness action started')),
    // Remote test lanes can spend more than 500ms scheduling the Pnpm stub under
    // machine load. This deadline guards a real deadlock without racing setup.
    delay(5_000).then(() => {
      throw new Error('timed out waiting for the dependency-ready action');
    }),
  ]);

  const secondEnsure = ensureDepsInstalled(componentDir, 'fixture', {
    quiet: true,
    env,
    onDependenciesReady: async () => {
      assert.equal(isDependencyRefreshLockActive({ installDir: root, env }), false);
      await assert.rejects(() => stat(cliLockPath), { code: 'ENOENT' });
      events.push('second:action');
    },
  });
  await delay(150);
  assert.deepEqual(events, ['first:action:start']);

  releaseFirstAction();
  await Promise.all([firstEnsure, secondEnsure]);
  assert.deepEqual(events, ['first:action:start', 'first:action:end', 'second:action']);
  assert.deepEqual(
    (await readFile(join(root, 'scope.log'), 'utf8')).trimEnd().split('\n'),
    ['cli'],
    'one cold install selects the CLI lifecycle scope and warm readiness reuses it',
  );
});

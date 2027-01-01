import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVitest } from 'vitest/node';
import { createTestTempDirectory } from './process/temporaryDirectories.mjs';
import { assertTestHomePath, createTestHomeEnvironment, resolveTestHomeEnvironment } from './testHomeEnvironment.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const configs = [
  'apps/cli/vitest.config.ts',
  'apps/cli/vitest.integration.config.ts',
  'apps/cli/vitest.slow.config.ts',
  'apps/cli/vitest.x1.config.ts',
  'apps/server/vitest.config.ts',
  'apps/server/vitest.integration.config.ts',
  'apps/server/vitest.dbcontract.config.ts',
  'apps/server/vitest.externalSessionMaterialize.integration.config.ts',
  'packages/cli-common/vitest.config.ts',
  'apps/ui/vitest.config.ts',
  'apps/server/vitest.ui.integration.config.ts',
];

test('test Home clears an ambient Stack dependency root and runtime identity', () => {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { realpathSync } from 'node:fs';
    import { dirname, join } from 'node:path';
    import { resolveRuntimeDependencyRoots } from './packages/cli-common/workspaceRuntimeDependencies.mjs';
    import { installTestHomeEnvironment } from './scripts/testing/testHomeEnvironment.mjs';
    const root = realpathSync(process.cwd());
    const lender = join(dirname(root), 'worker-install');
    Object.assign(process.env, {
      HAPPIER_STACK_REPO_DIR: root,
      HAPPIER_WORKSPACE_CAPTURE_SOURCE_REPO_DIR: lender, HAPPIER_STACK_NAME: 'ambient',
      HAPPIER_STACK_RUNTIME_IDENTITY_REPO_DIR: dirname(root),
    });
    const home = installTestHomeEnvironment();
    try {
      assert.notEqual(resolveRuntimeDependencyRoots({ physicalApprovedRoot: root }).dependencyRootDir, lender);
      assert.equal(process.env.HAPPIER_STACK_REPO_DIR, undefined);
      assert.equal(process.env.HAPPIER_STACK_NAME, undefined);
      assert.equal(process.env.HAPPIER_STACK_RUNTIME_IDENTITY_REPO_DIR, undefined);
    } finally { home.cleanup(); }
  `], { cwd: repoRoot, encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});

test('test Home clears inherited Session MCP inputs before tests can opt in', () => {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { join } from 'node:path';
    import { SESSION_MCP_BEARER_ENV, SESSION_MCP_CONTEXT_FILE_ENV, SESSION_MCP_REGISTRATION_ENV } from './apps/cli/src/mcp/runtime/sessionMcpEnvironment.ts';
    import { createTestTempDirectory } from './scripts/testing/process/temporaryDirectories.mjs';
    import { createTestHomeEnvironment, installTestHomeEnvironment } from './scripts/testing/testHomeEnvironment.mjs';
    const fixture = createTestTempDirectory('happier-ambient-session-');
    Object.assign(process.env, {
      [SESSION_MCP_CONTEXT_FILE_ENV]: join(fixture.root, 'no-session.json'),
      [SESSION_MCP_BEARER_ENV]: 'fixture-bearer',
      [SESSION_MCP_REGISTRATION_ENV]: 'fixture-registration',
    });
    const configHome = createTestHomeEnvironment();
    const sessionKeys = [SESSION_MCP_CONTEXT_FILE_ENV, SESSION_MCP_BEARER_ENV, SESSION_MCP_REGISTRATION_ENV];
    try {
      const configEnv = { ...process.env, ...configHome.env };
      assert.equal(sessionKeys.some(key => Boolean(configEnv[key])), false, 'configuration inherited a Session');
      const workerHome = installTestHomeEnvironment();
      try {
        // Left out, not empty: a real relay refuses an empty context file.
        assert.equal(sessionKeys.some(key => key in process.env), false, 'worker inherited a Session');
      } finally { workerHome.cleanup(); }
    } finally {
      configHome.cleanup();
      fixture.cleanup();
    }
  `], { cwd: repoRoot, encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});

test('an isolated user Home can be the native process working directory', () => {
  const home = createTestHomeEnvironment();
  try {
    assertTestHomePath(home.env.HOME, home.env.HAPPIER_TEST_HOME_ROOT);
    const result = spawnSync(process.execPath, ['-e', 'process.stdout.write(process.cwd())'], {
      cwd: home.env.HOME, env: { ...process.env, ...home.env }, encoding: 'utf8',
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(resolve(result.stdout), resolve(home.env.HOME));
  } finally {
    home.cleanup();
  }
});

test('isolated native guests can promote and extract a compressed payload', { skip: process.platform === 'win32' }, () => {
  const temporary = createTestTempDirectory('happier-native-payload-tools-');
  const partial = join(temporary.root, 'payload.tar.gz.partial');
  const archive = join(temporary.root, 'payload.tar.gz');
  const destination = join(temporary.root, 'installed');
  try {
    writeFileSync(join(temporary.root, 'payload.txt'), 'native payload');
    const packed = spawnSync('tar', ['-czf', partial, '-C', temporary.root, 'payload.txt'], { encoding: 'utf8' });
    assert.ifError(packed.error);
    assert.equal(packed.status, 0, packed.stderr);
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { mkdirSync, readFileSync } from 'node:fs';
      import { spawnSync } from 'node:child_process';
      import { installTestHomeEnvironment } from './scripts/testing/testHomeEnvironment.mjs';
      const home = installTestHomeEnvironment({ isolateExecutables: true });
      try {
        mkdirSync(${JSON.stringify(destination)});
        const delivered = spawnSync('/bin/sh', ['-c', 'mv "$1" "$2" && tar -xf "$2" -C "$3"',
          'native-payload', ${JSON.stringify(partial)}, ${JSON.stringify(archive)}, ${JSON.stringify(destination)}], { encoding: 'utf8' });
        assert.ifError(delivered.error);
        assert.equal(delivered.status, 0, delivered.stderr);
        assert.equal(readFileSync(${JSON.stringify(join(destination, 'payload.txt'))}, 'utf8'), 'native payload');
      } finally { home.cleanup(); }
    `], { cwd: repoRoot, encoding: 'utf8' });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  } finally { temporary.cleanup(); }
});

test('executable isolation keeps only the disposable bin and Windows system directories', () => {
  const systemRoot = process.env.SystemRoot ?? join(repoRoot, 'fixture-system-root');
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { delimiter, join } from 'node:path';
    import { installTestHomeEnvironment } from './scripts/testing/testHomeEnvironment.mjs';
    const home = installTestHomeEnvironment({ isolateExecutables: true });
    try {
      const expected = [join(home.env.HAPPIER_TEST_HOME_ROOT, 'bin')];
      if (process.platform === 'win32') {
        const systemDirectory = join(process.env.SystemRoot, 'System32');
        expected.push(systemDirectory, join(systemDirectory, 'WindowsPowerShell', 'v1.0'));
      }
      assert.deepEqual(process.env.PATH.split(delimiter), expected);
    } finally { home.cleanup(); }
  `], { cwd: repoRoot, encoding: 'utf8', env: { ...process.env, SystemRoot: systemRoot } });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});

for (const [command, args] of [
  ['go', ['env', '-json', 'GOVERSION']],
  ['setfacl', ['--version']],
  // The terminal relay is started by python3; machine trust makes and reads keys with ssh-keygen.
  ['python3', ['--version']],
  ['ssh-keygen', ['-l']],
]) {
  test(`executable isolation keeps ${command} available to native CLI tests`, { skip: process.platform === 'win32' }, () => {
    const tools = createTestTempDirectory('happier-native-cli-tools-');
    try {
      writeFileSync(join(tools.root, command), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
      const env = { ...process.env, PATH: [tools.root, process.env.PATH].join(delimiter) };
      const host = spawnSync(command, args, { env, encoding: 'utf8' });
      assert.equal(host.status, 0, host.stderr);
      assert.equal(host.stdout, args.join('\n') + '\n');

      const worker = spawnSync(process.execPath, ['--input-type=module', '-e', `
        import { spawnSync } from 'node:child_process';
        import { installTestHomeEnvironment } from './scripts/testing/testHomeEnvironment.mjs';
        const home = installTestHomeEnvironment({ isolateExecutables: true });
        try {
          const [command, ...args] = process.argv.slice(1);
          const tool = spawnSync(command, args, { encoding: 'utf8' });
          process.stdout.write(JSON.stringify({ status: tool.status, error: tool.error?.code, stdout: tool.stdout }));
        } finally { home.cleanup(); }
      `, '--', command, ...args], { cwd: repoRoot, env, encoding: 'utf8' });
      assert.ifError(worker.error);
      assert.equal(worker.status, 0, worker.stderr);
      assert.deepEqual(JSON.parse(worker.stdout), { status: 0, stdout: host.stdout });
    } finally { tools.cleanup(); }
  });
}

test('package harnesses isolate even a configuration import before worker setup', async () => {
  const sentinel = createTestTempDirectory('happier-home-sentinel-');
  const before = { ...process.env };
  try {
    await import('./process/registerCliSourceRuntime.mjs');
    const { workspacePackageSourcesPlugin } = await import('../../apps/cli/scripts/vitestWorkspacePackageResolution.ts');
    for (const config of configs) {
      process.env.HAPPIER_HOME_DIR = sentinel.root;
      const ctx = await createVitest('test', {
        config: resolve(repoRoot, config), root: dirname(resolve(repoRoot, config)),
        watch: false, include: [],
      }, {
        // This fixture imports CLI source through harnesses that do not own its dependency graph.
        plugins: [workspacePackageSourcesPlugin],
        resolve: { alias: [{ find: /^@\//u, replacement: `${resolve(repoRoot, 'apps/cli/src')}/` }] },
      });
      try {
        // Vitest installs config.env before loading setup-file dependencies.
        // Deliberately capture configuration before any worker setup/reload.
        Object.assign(process.env, ctx.config.env);
        const { configuration } = await ctx.import(resolve(repoRoot, 'apps/cli/src/configuration.ts'));
        assertTestHomePath(configuration.happyHomeDir);
        writeFileSync(join(configuration.happyHomeDir, 'fixture-write'), 'disposable fixture', { flag: 'wx' });
        assert.deepEqual(readdirSync(sentinel.root), [], config);
        assert.notEqual(configuration.happyHomeDir, sentinel.root, config);
        if (config === 'apps/cli/vitest.config.ts') {
          process.env.HAPPIER_TEST_HOME_ROOT = join(configuration.happyHomeDir, 'different-root');
          await assert.rejects(ctx.import(resolve(repoRoot, 'apps/cli/src/vitestHomeGuard.ts')), /escaped its disposable/);
        }
      } finally {
        await ctx.close();
      }
    }
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
    Object.assign(process.env, before);
    sentinel.cleanup();
  }
});

test('an isolated Home keeps the browsers the runner installed for Playwright', () => {
  const before = Object.fromEntries(['HOME', 'USERPROFILE', 'PLAYWRIGHT_BROWSERS_PATH', 'XDG_CACHE_HOME']
    .map(key => [key, process.env[key]]));
  try {
    delete process.env.PLAYWRIGHT_BROWSERS_PATH;
    delete process.env.XDG_CACHE_HOME;
    process.env.HOME = join(repoRoot, 'runner-user');
    process.env.USERPROFILE = process.env.HOME;
    const first = resolveTestHomeEnvironment(join(repoRoot, 'temporary'));
    assert.match(first.PLAYWRIGHT_BROWSERS_PATH, /ms-playwright$/u);
    assert.ok(first.PLAYWRIGHT_BROWSERS_PATH.includes('runner-user') || process.platform === 'win32');
    assert.ok(!first.PLAYWRIGHT_BROWSERS_PATH.includes('temporary'));
    if (process.platform === 'linux') {
      process.env.XDG_CACHE_HOME = join(repoRoot, 'runner-cache');
      assert.equal(resolveTestHomeEnvironment(join(repoRoot, 'temporary')).PLAYWRIGHT_BROWSERS_PATH,
        join(process.env.XDG_CACHE_HOME, 'ms-playwright'));
    }
    // A worker resolving again from the isolated Home keeps the same location.
    process.env.PLAYWRIGHT_BROWSERS_PATH = first.PLAYWRIGHT_BROWSERS_PATH;
    process.env.HOME = first.HOME;
    assert.equal(resolveTestHomeEnvironment(join(repoRoot, 'temporary-2')).PLAYWRIGHT_BROWSERS_PATH, first.PLAYWRIGHT_BROWSERS_PATH);
  } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test('Home guard refuses escaped and sibling-prefix paths', () => {
  assert.doesNotThrow(() => assertTestHomePath(join(repoRoot, 'temporary', 'cli'), join(repoRoot, 'temporary')));
  assert.throws(() => assertTestHomePath(join(repoRoot, 'temporary-other', 'cli'), join(repoRoot, 'temporary')), /escaped/);
  assert.throws(() => assertTestHomePath(repoRoot, join(repoRoot, 'temporary')), /escaped/);
  assert.throws(() => assertTestHomePath(repoRoot, ''), /escaped/);
});

test('native cli-common lane isolates Home before importing its persistence owner', () => {
  const sentinel = createTestTempDirectory('happier-native-home-sentinel-');
  const packageRoot = resolve(repoRoot, 'packages/cli-common');
  const command = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')).scripts['test:dist:local'].split(/\s+/u);
  const nodeOptions = command.slice(1, command.indexOf('--test'));
  try {
    const result = spawnSync(process.execPath, [...nodeOptions, '--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { writeFileSync } from 'node:fs';
      import { join, relative } from 'node:path';
      import { homedir } from 'node:os';
      import { assertTestHomePath } from '../../scripts/testing/testHomeEnvironment.mjs';
      import { resolveFirstPartyInstallLayout, resolvePersonalHomeRuntimeLayout } from './dist/firstPartyRuntime/index.js';
      const captured = resolveFirstPartyInstallLayout({ componentId: 'happier-cli' });
      assert.ok(process.env.HAPPIER_TEST_HOME_ROOT, 'native test lane inherited the ambient Happier Home');
      assert.equal(relative(process.env.HAPPIER_TEST_HOME_ROOT, captured.happyHomeDir), 'cli');
      assert.equal(relative(process.env.HAPPIER_TEST_HOME_ROOT, homedir()), 'user', 'default user Home escaped isolation');
      const explicitHome = join(process.env.HAPPIER_TEST_HOME_ROOT, 'explicit-user');
      const personalHome = resolvePersonalHomeRuntimeLayout({ homeDir: explicitHome, platform: process.platform, mode: 'user', channel: 'stable' });
      assertTestHomePath(personalHome.configDir, explicitHome);
      assertTestHomePath(personalHome.installRoot, explicitHome);
      assertTestHomePath(personalHome.logsDir, explicitHome);
      writeFileSync(join(captured.happyHomeDir, 'native-fixture'), 'disposable fixture', { flag: 'wx' });
    `], {
      cwd: packageRoot,
      env: { ...process.env, HAPPIER_HOME_DIR: sentinel.root, HAPPIER_TEST_HOME_ROOT: '',
        HAPPIER_SELF_HOST_INSTALL_ROOT: join(sentinel.root, 'install'),
        HAPPIER_SELF_HOST_CONFIG_DIR: join(sentinel.root, 'config'),
        HAPPIER_SELF_HOST_LOG_DIR: join(sentinel.root, 'logs') },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readdirSync(sentinel.root), []);
  } finally { sentinel.cleanup(); }
});

test('drops borrowed program paths but keeps a path given to the tests themselves', () => {
  const module = JSON.stringify(new URL('./testHomeEnvironment.mjs', import.meta.url).href);
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    const { installTestHomeEnvironment } = await import(${module});
    installTestHomeEnvironment({ isolateExecutables: true });
    console.log(JSON.stringify([process.env.HAPPIER_QWEN_PATH, process.env.HAPPIER_TEST_IROH_NODE_ADDON_PATH].map(value => value ?? null)));
  `], { encoding: 'utf8', env: { ...process.env, HAPPIER_QWEN_PATH: '/borrowed/qwen', HAPPIER_TEST_IROH_NODE_ADDON_PATH: '/built/addon.node' } });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout.trim().split('\n').at(-1)), [null, '/built/addon.node']);
});

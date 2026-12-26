import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import * as cache from './package_manager_cache.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { resolvePackageManagerCachePaths } from './package_manager_cache.mjs';

test('source installs share one host-user pnpm store and package index while other caches stay scoped', () => {
  const base = resolve('fixture-cache');
  const env = { HAPPIER_STACK_CANONICAL_HOME_DIR: resolve('fixture-host-home') };
  const expectedStore = join(env.HAPPIER_STACK_CANONICAL_HOME_DIR, 'pnpm-store');
  assert.deepEqual(resolvePackageManagerCachePaths(base, { env }), {
    XDG_CACHE_HOME: join(base, 'xdg'),
    pnpm_config_store_dir: expectedStore,
    pnpm_config_cache_dir: join(env.HAPPIER_STACK_CANONICAL_HOME_DIR, 'pnpm-cache'),
    npm_config_cache: join(base, 'npm'),
    npm_config_prefix: join(base, 'pnpm-toolchain'),
  });
  assert.equal(resolvePackageManagerCachePaths(resolve('another-stack-cache'), { env }).pnpm_config_store_dir, expectedStore);
  assert.equal(resolvePackageManagerCachePaths(undefined, { env }).pnpm_config_store_dir, expectedStore);
  for (const HOME of ['/old-stack/home', '/another-stack/home']) {
    const inherited = { ...env, HOME, pnpm_config_store_dir: '/old-stack/store', PNPM_CONFIG_STORE_DIR: '/another-stack/store' };
    cache.applyPackageManagerCachePaths(inherited, base);
    assert.equal(inherited.pnpm_config_store_dir, expectedStore);
    assert.equal(inherited.PNPM_CONFIG_STORE_DIR, undefined);
  }
  const invocation = { command: 'pnpm.cmd', args: ['install'] };
  assert.equal(cache.resolvePnpmStoreInvocation(invocation, { platform: 'win32' }), invocation);
});

test('pnpm installs preserve store hardlinks across restrictive caller masks and repaired legacy modes', { skip: process.platform === 'win32' }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-pnpm-store-proof-' });
  const pkg = fixture.path('package');
  await mkdir(pkg);
  await writeFile(join(pkg, 'package.json'), JSON.stringify({ name: 'store-proof', version: '1.0.0', bin: { proof: 'bin.js' } }));
  await writeFile(join(pkg, 'index.js'), 'module.exports = 42;\n');
  await writeFile(join(pkg, 'bin.js'), '#!/usr/bin/env node\nconsole.log(42);\n');
  await chmod(join(pkg, 'bin.js'), 0o755);
  execFileSync('tar', ['-czf', fixture.path('package.tgz'), '-C', fixture.root, 'package']);
  const env = { ...process.env, HAPPIER_STACK_CANONICAL_HOME_DIR: fixture.path('host'), HOME: fixture.root,
    PNPM_CONFIG_MANAGE_PACKAGE_MANAGER_VERSIONS: 'false' };
  const { pnpm_config_store_dir: storeDir } = resolvePackageManagerCachePaths(undefined, { env });
  env.pnpm_config_store_dir = storeDir;
  const findFiles = async dir => {
    const files = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) files.push(...await findFiles(path));
      else if (entry.isFile()) files.push(path);
    }
    return files;
  };
  const install = async name => {
    const dir = fixture.path(name);
    await mkdir(dir);
    await writeFile(join(dir, 'package.json'), JSON.stringify({ dependencies: { 'store-proof': `file:${fixture.path('package.tgz')}` },
      scripts: { mask: `"${process.execPath}" mask.mjs` } }));
    await writeFile(join(dir, 'mask.mjs'), 'process.stdout.write(process.umask().toString(8));\n');
    const invocation = cache.resolvePnpmStoreInvocation({ command: 'pnpm', args: ['install', '--ignore-scripts'] });
    // The real caller's restrictive mask stays outside the production invocation.
    execFileSync('/bin/sh', ['-c', 'umask 077; exec "$@"', 'proof', invocation.command, ...invocation.args], { cwd: dir, env, stdio: 'pipe' });
    return join(dir, 'node_modules', 'store-proof');
  };
  const first = await install('first install');
  const script = cache.resolvePnpmStoreInvocation({ command: 'pnpm', args: ['run', '--silent', 'mask'] });
  const inheritedMask = execFileSync('/bin/sh', ['-c', 'umask 077; exec "$@"', 'proof', script.command, ...script.args],
    { cwd: fixture.path('first install'), env, encoding: 'utf8' });
  assert.equal(inheritedMask.trim(), '77', 'package scripts retain their caller mask');
  assert.equal((await stat(join(first, 'index.js'))).mode & 0o777, 0o644, 'restrictive caller masks must not privatize shared content');
  const content = await findFiles(join(storeDir, 'v11', 'files'));
  for (const path of content) await chmod(path, path.endsWith('-exec') ? 0o770 : 0o660);
  const outside = fixture.path('outside-store');
  await writeFile(outside, 'untouched');
  await chmod(outside, 0o600);
  await symlink(outside, join(storeDir, 'outside-link'));
  const owner = fileURLToPath(new URL('./package_manager_cache.mjs', import.meta.url));
  const repair = args => JSON.parse(execFileSync(process.execPath, [owner, `--store-dir=${storeDir}`, ...args], { encoding: 'utf8' }));
  const dryRun = repair([]);
  assert.ok(dryRun?.changed > 0);
  assert.equal((await stat(join(first, 'index.js'))).mode & 0o777, 0o660, 'dry run must not change linked files');
  const applied = repair(['--apply']);
  assert.equal(applied.changed, dryRun.changed);
  assert.equal((await stat(outside)).mode & 0o777, 0o600, 'repair must not follow store symlinks');
  const second = await install('second install');
  for (const name of ['index.js', 'bin.js']) {
    const [a, b] = await Promise.all([stat(join(first, name)), stat(join(second, name))]);
    assert.equal(a.dev, b.dev);
    assert.equal(a.ino, b.ino, `${name} must share its store inode across installs`);
    assert.ok(a.nlink >= 3);
  }
  assert.equal((await stat(join(second, 'bin.js'))).mode & 0o777, 0o755);
  assert.equal(await readFile(join(second, 'index.js'), 'utf8'), 'module.exports = 42;\n');
  assert.equal(repair([]).changed, 0, 'a repaired store stays normalized after the next install');
  t.diagnostic('pnpm real files: regular 0644 and executable 0755, matching dev+ino across two installations, nlink >= 3');
});

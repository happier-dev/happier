// @happier-test-preparation source
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { access, mkdir, mkdtemp, readdir, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const helper = new URL('./temporaryDirectories.mjs', import.meta.url).href;

const run = async (source, env = {}) => {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `import { createTestTempDirectory } from ${JSON.stringify(helper)};\n${source}`],
    { env: { ...process.env, HAPPIER_TEST_HOME_ROOT: '', ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  const [, signal] = await once(child, 'close');
  return { signal, output: output.trim() };
};

test('a later run removes what terminated processes left, after an hour, and nothing else', { skip: process.platform === 'win32' }, async t => {
  const parent = await mkdtemp(join(tmpdir(), 'temporary-directories-abandoned-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const leave = `const { root } = createTestTempDirectory('home-', ${JSON.stringify(parent)}); console.log(root); process.kill(process.pid, 'SIGTERM'); setInterval(() => {}, 1000);`;
  const [old, recent] = [await run(leave), await run(leave)].map(result => { assert.equal(result.signal, 'SIGTERM'); return result.output; });
  const running = join(parent, `home-p${process.pid.toString(36)}_abcdef`);
  const foreign = join(parent, 'somebody-abcdef');
  for (const path of [running, foreign]) await mkdir(path);
  const longAgo = new Date(Date.now() - 2 * 3_600_000);
  for (const path of [old, running, foreign]) await utimes(path, longAgo, longAgo);
  await run(`createTestTempDirectory('home-', ${JSON.stringify(parent)});`);
  for (let i = 0; i < 100 && existsSync(old); i += 1) await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual((await readdir(parent)).map(name => join(parent, name)).sort(), [recent, running, foreign].sort());
});

test('test temporary roots disappear on normal process exit, including failure exit', async t => {
  const parent = await mkdtemp(join(tmpdir(), 'temporary-directories-test-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  for (const code of [0, 1]) {
    const child = spawn(process.execPath, ['--input-type=module', '-e', `import { createTestTempDirectory } from ${JSON.stringify(helper)}; const fixture = createTestTempDirectory('happier-stack-unit-', ${JSON.stringify(parent)}); console.log(fixture.root); process.exit(${code});`], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '', error = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { error += chunk; });
    assert.deepEqual(await once(child, 'close'), [code, null], error);
    assert.ok(output.trim().startsWith(parent), error);
    await assert.rejects(access(output.trim()), { code: 'ENOENT' });
  }
});

test('owned read-only module trees are removable without changing external link targets', { skip: process.platform === 'win32' }, async t => {
  const parent = await mkdtemp(join(tmpdir(), 'temporary-directories-readonly-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { createTestTempDirectory } from ${JSON.stringify(helper)};
    const fixture = createTestTempDirectory('happier-stack-unit-', ${JSON.stringify(parent)});
    const moduleRoot = join(fixture.root, 'user', 'go', 'pkg', 'mod', 'example.test', 'module@v1');
    const external = join(${JSON.stringify(parent)}, 'outside-fixture');
    mkdirSync(moduleRoot, { recursive: true });
    mkdirSync(external);
    writeFileSync(join(moduleRoot, 'go.mod'), 'module example.test/module');
    writeFileSync(join(external, 'keep'), 'external bytes');
    linkSync(join(external, 'keep'), join(moduleRoot, 'external-file'));
    symlinkSync(external, join(fixture.root, 'external'));
    chmodSync(join(external, 'keep'), 0o444);
    chmodSync(join(moduleRoot, 'go.mod'), 0o444);
    chmodSync(moduleRoot, 0o555);
    chmodSync(external, 0o555);
    try {
      fixture.cleanup();
      assert.equal(existsSync(fixture.root), false);
      assert.equal(statSync(external).mode & 0o777, 0o555);
      assert.equal(statSync(join(external, 'keep')).mode & 0o777, 0o444);
      assert.equal(readFileSync(join(external, 'keep'), 'utf8'), 'external bytes');
    } finally {
      if (existsSync(moduleRoot)) chmodSync(moduleRoot, 0o755);
      chmodSync(external, 0o755);
    }
  `], { stdio: ['ignore', 'pipe', 'pipe'] });
  let error = '';
  child.stderr.on('data', chunk => { error += chunk; });
  assert.deepEqual(await once(child, 'close'), [0, null], error);
});

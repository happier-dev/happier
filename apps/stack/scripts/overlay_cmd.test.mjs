import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import test from 'node:test';
import { createTempFixture } from './testkit/core/temp_fixture.mjs';
import { runNodeCapture } from './testkit/core/run_node_capture.mjs';

const launcher = new URL('../bin/hstack.mjs', import.meta.url).pathname;

async function setup(t) {
  const fixture = await createTempFixture(t, { prefix: 'hstack-overlay-' });
  const repoDir = fixture.path('repo');
  await mkdir(repoDir);
  const git = async (...args) => (await promisify(execFile)('git', ['-C', repoDir, ...args])).stdout;
  await git('init', '--quiet');
  await git('config', 'user.email', 'test@example.invalid');
  await git('config', 'user.name', 'test');
  const original = Array.from({ length: 30 }, (_, i) => `line ${i + 1}\n`).join('');
  await writeFile(fixture.path('repo/shared.txt'), original);
  await git('add', 'shared.txt');
  await git('commit', '--quiet', '-m', 'base');
  const run = (...args) => runNodeCapture([launcher, `--sandbox-dir=${fixture.path('sandbox')}`, 'overlay', 'compute', ...args], {
    cwd: repoDir,
    env: { ...process.env, HAPPIER_STACK_CLI_ROOT_DISABLE: '1', HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
      HAPPIER_STACK_INVOKED_CWD: repoDir, HAPPIER_STACK_SYNC_BUNDLED_WORKSPACES: '0' },
  });
  return { fixture, git, original, run };
}

test('overlay compute includes explicit untracked paths and merges owned HEAD hunks from lane reports', async t => {
  const { fixture, git, original, run } = await setup(t);
  const first = original.replace('line 2\n', '[authored content](missing.patch)\n');
  await writeFile(fixture.path('repo/shared.txt'), first);
  const firstPatch = await git('diff', '--no-ext-diff', 'HEAD', '--', 'shared.txt');
  await writeFile(fixture.path('first.md'), `# Lane A\n\n\`\`\`diff\n${firstPatch}\`\`\`\n\n## Overlay paths\n- \`new file.txt\`\n`);
  await writeFile(fixture.path('repo/shared.txt'), original.replace('line 28\n', 'second lane\n'));
  await writeFile(fixture.path('second.patch'), await git('diff', '-U0', 'HEAD', '--', 'shared.txt'));
  await writeFile(fixture.path('second.md'), '# Lane B\n\n[Owned hunks](second.patch)\n');
  await writeFile(fixture.path('repo/shared.txt'), first.replace('line 28\n', 'second lane\n'));
  await writeFile(fixture.path('repo/new file.txt'), 'untracked authored source\n');
  const indexBefore = await git('ls-files', '--stage');
  const result = await run('--paths-from', fixture.path('first.md'), fixture.path('second.md'), '--json');
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).paths, ['new file.txt', 'shared.txt']);
  const plain = await run(`--paths-from=${fixture.path('first.md')}`, `--paths-from=${fixture.path('second.md')}`);
  assert.equal(plain.code, 0, plain.stderr);
  assert.equal(plain.stdout.trim(), 'new file.txt,shared.txt');
  assert.equal(await git('ls-files', '--stage'), indexBefore, 'the shared index stays unchanged');
});

test('overlay compute refuses a path carrying a HEAD hunk absent from its lane report', async t => {
  const { fixture, git, original, run } = await setup(t);
  const owned = original.replace('line 2\n', 'owned\n');
  await writeFile(fixture.path('repo/shared.txt'), owned);
  const patch = await git('diff', 'HEAD', '--', 'shared.txt');
  await writeFile(fixture.path('lane.md'), `# Lane\n\n\`\`\`patch\n${patch}\`\`\`\n`);
  const control = await run('--paths-from', fixture.path('lane.md'), '--json');
  assert.equal(control.code, 0, control.stderr);
  await writeFile(fixture.path('repo/shared.txt'), owned.replace('line 28\n', 'foreign\n'));
  const refused = await run('--paths-from', fixture.path('lane.md'), '--json');
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr, /source_overlay_foreign_hunks/);
  assert.match(refused.stderr, /shared\.txt/);
  assert.equal(refused.stdout, '');
});

test('a bare tracked path and stale patch cannot claim current working hunks', async t => {
  const { fixture, git, original, run } = await setup(t);
  await writeFile(fixture.path('repo/shared.txt'), original.replace('line 2\n', 'owned\n'));
  await writeFile(fixture.path('lane.md'), '## Overlay paths\n- `shared.txt`\n');
  const bare = await run('--paths-from', fixture.path('lane.md'));
  assert.notEqual(bare.code, 0);
  assert.match(bare.stderr, /source_overlay_foreign_hunks.*shared\.txt/s);
  const patch = await git('diff', 'HEAD', '--', 'shared.txt');
  await writeFile(fixture.path('lane.md'), `\`\`\`diff\n${patch}\`\`\`\n`);
  await git('add', 'shared.txt');
  await git('commit', '--quiet', '-m', 'advance HEAD');
  const stale = await run('--paths-from', fixture.path('lane.md'));
  assert.notEqual(stale.code, 0);
  assert.match(stale.stderr, /source_overlay_patch_stale.*shared\.txt/s);
});

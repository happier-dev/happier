import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { namedTestCommand } from './namedTestCommand.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url)).replace(/\/$/u, '');
const launcher = `${root}/apps/stack/bin/hstack-exec`;

test('a run of named Vitest files is refused at once with the finished new line', t => {
  const folder = mkdtempSync(join(tmpdir(), 'named-tests-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(join(folder, 'it\'s.patch'), '');
  const result = spawnSync(process.execPath, [join(root, 'scripts/testing/runExactTree.mjs'), '--base', 'HEAD', '--component', 'apps/cli',
    '--repo', root, '--patch', "it's.patch", '--', 'pnpm', 'exec', 'vitest', 'run', 'src/a.test.ts', '-t', 'two words'],
  { cwd: folder, encoding: 'utf8' });
  assert.equal(result.status, 1);
  const line = result.stderr.split('\n').find(text => text.includes('hstack-exec --base'));
  assert.equal(line.trim(), `${launcher} --base=HEAD '--patch=${folder}/it'\\''s.patch' --cwd=apps/cli -- pnpm exec vitest run src/a.test.ts -t 'two words'`);

  const lines = (...argv) => namedTestCommand(argv, root);
  assert.deepEqual(lines('--base', 'abc', '--component', 'apps/cli', '--red-patch', '/r', '--patch', '/g', '--test', 'src/a.test.ts', '--test', 'src/b.integration.test.ts'), [
    `${launcher} --base=abc --patch=/r --cwd=apps/cli -- pnpm exec vitest run src/a.test.ts`,
    `${launcher} --base=abc --patch=/r --cwd=apps/cli -- pnpm exec vitest run --config vitest.source.integration.config.ts src/b.integration.test.ts`,
    `${launcher} --base=abc --patch=/g --cwd=apps/cli -- pnpm exec vitest run src/a.test.ts`,
    `${launcher} --base=abc --patch=/g --cwd=apps/cli -- pnpm exec vitest run --config vitest.source.integration.config.ts src/b.integration.test.ts`,
  ]);
  assert.deepEqual(namedTestCommand(['--base', 'abc', '--component', 'apps/cli', '--test', 'src/a.test.ts'], join(root, 'apps/cli')),
    [`${launcher} --base=abc --cwd=apps/cli -- pnpm exec vitest run src/a.test.ts`]);
  assert.deepEqual(lines('--foreground', '--focused-worktree', root, 'packages/protocol', '--', 'pnpm', 'exec', 'vitest', 'run', 'src/a.test.ts'),
    [`${launcher} --worker --cwd=packages/protocol -- pnpm exec vitest run src/a.test.ts`]);
});

test('runs that the new line cannot replace are not refused', () => {
  const base = ['--base', 'HEAD', '--component', 'apps/cli'];
  const vitest = ['--', 'pnpm', 'exec', 'vitest', 'run', 'src/a.test.ts'];
  for (const argv of [
    [...base, '--', 'pnpm', 'exec', 'vitest', 'run', '-c', 'vitest.integration.config.ts', 'src/a.integration.test.ts'],
    [...base, '--windows-target', 'w', ...vitest],
    [...base, '--', 'pnpm', 'run', 'typecheck'],
    [...base, '--', 'pnpm', 'exec', 'vitest', 'run', 'src/daemon'],
    [...base, '--patch', '/x/UPGRADE-1223/patches/a.patch', ...vitest],
    ['--worker', '--ref=r'], ['--agent-service', ...base, ...vitest], ['--retry-stale=1', ...base, ...vitest],
    [...base, '--server-source', ...vitest],
    ['--repo', tmpdir(), ...base, ...vitest],
    ['--unknown', ...vitest], [],
  ]) assert.equal(namedTestCommand(argv, root), undefined, argv.join(' '));
  assert.equal(namedTestCommand([...base, ...vitest], '/x/.upgrade-1223-lane'), undefined);
});

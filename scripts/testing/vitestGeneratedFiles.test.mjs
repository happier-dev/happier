import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

// Says something only where the file is missing, as in a fresh copy of a commit.
test('a named App test gets the generated file it loads', () => {
  const run = spawnSync('pnpm', ['exec', 'vitest', 'run', 'sources/components/plugins/hostedWeb/hostedHtmlKit.dom.test.ts'], {
    cwd: resolve(repoRoot, 'apps/ui'), encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.ok(existsSync(resolve(repoRoot, 'apps/ui/sources/components/plugins/hostedWeb/guestBootstrap.generated.ts')));
});

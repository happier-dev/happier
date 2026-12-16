import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));

test('the release coordinator starts from a checkout with nothing installed or built', (t) => {
  const checkout = mkdtempSync(join(tmpdir(), 'release-cold-start-'));
  t.after(() => rmSync(checkout, { recursive: true, force: true }));
  const files = execFileSync('git', ['ls-files', '-coz', '--exclude-standard', 'package.json', 'scripts', 'packages', 'apps/cli/scripts', ':(glob)apps/ui/*', '.github/workflows'],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0');
  for (const file of files) {
    if (/\.(?:mjs|cjs|ts|json|yml)$/u.test(file) && !file.includes('.test.') && existsSync(join(root, file))) {
      cpSync(join(root, file), join(checkout, file), { recursive: true });
    }
  }
  const loaded = spawnSync(process.execPath, ['--input-type=module', '-e',
    "await import('./scripts/pipeline/release/run-release-operation.mjs')"], { cwd: checkout, encoding: 'utf8' });
  assert.equal(loaded.status, 0, loaded.stderr);
});

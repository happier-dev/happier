// @ts-check

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

test('release control scripts load the source runtime from any checkout path', async (t) => {
  // A folder name that only survives as a file URL, as every path on Windows does.
  const root = join(mkdtempSync(join(tmpdir(), 'release-arguments-')), 'work#space');
  t.after(() => rmSync(dirname(root), { recursive: true, force: true }));
  const owner = join(root, 'scripts/pipeline/release/lib/release-script-arguments.mjs');
  const loader = join(root, 'packages/cli-common/registerSourceRuntime.mjs');
  mkdirSync(dirname(owner), { recursive: true });
  mkdirSync(dirname(loader), { recursive: true });
  cpSync(fileURLToPath(new URL('./release-script-arguments.mjs', import.meta.url)), owner);
  writeFileSync(loader, 'globalThis.sourceRuntimeLoaded = true;\n');

  const { releaseControlNodeArgs } = await import(pathToFileURL(owner).href);
  const output = execFileSync(process.execPath, releaseControlNodeArgs(['-p', 'globalThis.sourceRuntimeLoaded']), { encoding: 'utf8' });
  assert.equal(output.trim(), 'true');
});

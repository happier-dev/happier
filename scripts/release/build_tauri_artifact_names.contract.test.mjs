import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');

test('build-tauri workflow names updater assets as happier-ui-desktop-*', () => {
  const workflow = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'build-tauri.yml'), 'utf8');
  assert.match(workflow, /node scripts\/pipeline\/run\.mjs tauri-collect-updater-artifacts/);

  for (const [channel, expected] of [
    ['preview', 'happier-ui-desktop-preview-linux-x64'],
    ['dev', 'happier-ui-desktop-dev-linux-x64'],
    ['alpha', 'happier-ui-desktop-alpha-linux-x64'],
    ['production', 'happier-ui-desktop-linux-x64-v0.3.0'],
  ]) {
    const output = execFileSync(process.execPath, ['scripts/pipeline/run.mjs', 'tauri-collect-updater-artifacts',
      '--environment', channel, '--platform-key', 'linux-x64', '--ui-version', '0.3.0', '--dry-run'],
    { cwd: repoRoot, encoding: 'utf8' });
    assert.equal(output.split('\n').find((line) => line.startsWith('[dry-run] out_base: ')), `[dry-run] out_base: ${expected}`);
  }
});

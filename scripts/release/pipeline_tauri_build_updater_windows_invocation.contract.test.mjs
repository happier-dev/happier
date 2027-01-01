import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  resolveTauriPrepareBuildInvocation,
  resolveTauriCliInvocation,
} from '../pipeline/tauri/build-updater-artifacts.mjs';

test('Windows Tauri updater build invokes native pnpm directly for preparation', () => {
  const prepare = resolveTauriPrepareBuildInvocation({
    platform: 'win32',
    nodeExecPath: 'C:\\node.exe',
    npmExecPath: 'C:\\Program Files\\pnpm\\pnpm.exe',
  });

  assert.deepEqual(prepare, {
    cmd: 'C:\\Program Files\\pnpm\\pnpm.exe',
    args: ['run', '--silent', 'tauri:prepare:build'],
  });
});

test('the Tauri CLI that builds are started with is the installed one', () => {
  const absUiDir = fileURLToPath(new URL('../../apps/ui', import.meta.url));
  const tauri = resolveTauriCliInvocation(absUiDir);
  assert.equal(tauri.cmd, process.execPath);
  assert.ok(tauri.args[0].endsWith(path.join('@tauri-apps', 'cli', 'tauri.js')));
  assert.ok(existsSync(tauri.args[0]), tauri.args[0]);
});

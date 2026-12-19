import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

test('a Node Worker that a test starts with its own environment still starts under the exact Vitest preload', () => {
  const directory = mkdtempSync(join(tmpdir(), 'exact-vitest-body-'));
  try {
    const preload = new URL('./exactVitestTestBody.mjs', import.meta.url).href;
    // Production code may start a Worker with a replacement env; the Worker inherits this preload.
    const child = spawnSync(process.execPath, [`--import=${preload}`, '--input-type=module', '-e', [
      "import { Worker } from 'node:worker_threads';",
      "const worker = new Worker(\"import('node:worker_threads').then(({ parentPort }) => parentPort.postMessage('started'))\", { eval: true, env: { ONLY: '1' } });",
      "worker.once('message', message => { console.log(message); process.exit(0); });",
      "worker.once('error', error => { console.error(String(error)); process.exit(1); });",
    ].join('\n')], {
      encoding: 'utf8',
      env: { ...process.env, HAPPIER_EXACT_VITEST_MANIFEST: pathToFileURL(join(directory, 'package.json')).href },
    });
    assert.equal(child.status, 0, child.stderr);
    assert.match(child.stdout, /started/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

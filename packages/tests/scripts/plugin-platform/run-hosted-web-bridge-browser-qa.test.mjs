import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const scriptUrl = new URL('./run-hosted-web-bridge-browser-qa.mjs', import.meta.url);

test('hosted-web bridge browser QA releases the run temp directory when bundling fails', async (t) => {
  const parent = await mkdtemp(join(tmpdir(), 'happier-browser-qa-teardown-test-'));
  t.after(() => rm(parent, { recursive: true, force: true }));

  await assert.rejects(promisify(execFile)(process.execPath, [fileURLToPath(scriptUrl)], {
    env: { ...process.env, TMPDIR: parent, TMP: parent, TEMP: parent, ESBUILD_BINARY_PATH: process.execPath },
  }), /The service was stopped/u);

  assert.deepEqual(await readdir(parent), []);
});

// @happier-test-preparation source
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const vitest = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url));
const reporter = fileURLToPath(new URL('./vitestHeartbeatReporter.mjs', import.meta.url));

test('prints case and suite errors before Vitest reaches its run summary', async t => {
  const root = await mkdtemp(join(tmpdir(), 'happier-reporter-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const boundary = join(root, 'summary-boundary.mjs');
  await writeFile(boundary, `
    export default class {
      onTestRunEnd() { console.error('run summary starts here'); }
    }
  `);
  await writeFile(join(root, 'failure.test.mjs'), `
    test('case failure', () => { throw new Error('early case error'); });
    describe('suite failure', () => {
      beforeAll(() => { throw new Error('early suite error'); });
      test('unreached case', () => {});
    });
  `);

  await assert.rejects(execFileAsync(process.execPath, [
    vitest, 'run', '--root', root, '--globals', '--no-color',
    '--reporter', boundary, '--reporter', reporter, '--reporter', 'default',
  ]), error => {
    assert.equal(error.code, 1);
    const boundaryIndex = error.stderr.indexOf('run summary starts here');
    assert.ok(boundaryIndex >= 0, error.stderr);
    const liveErrors = error.stderr.slice(0, boundaryIndex);
    assert.match(liveErrors, /early case error/);
    assert.match(liveErrors, /early suite error/);
    return true;
  });
});

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const cli = require.resolve('@playwright/test/cli');
const api = require.resolve('@playwright/test');
const reporter = fileURLToPath(new URL('./playwrightCiFlakeSummary.mjs', import.meta.url));

test('prints each unexpected attempt before the suite summary and still reports flaky tests', async t => {
  const root = await mkdtemp(join(tmpdir(), 'happier-playwright-reporter-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'summary-boundary.mjs'), `
    export default class {
      onEnd() { console.error('run summary starts here'); }
    }
  `);
  await writeFile(join(root, 'playwright.config.cjs'), `
    module.exports = {
      retries: 1,
      workers: 1,
      reporter: [
        ['./summary-boundary.mjs'],
        ['list'],
        ['html', { open: 'never' }],
        [${JSON.stringify(reporter)}],
      ],
    };
  `);
  await writeFile(join(root, 'attempts.spec.cjs'), `
    const { test } = require(${JSON.stringify(api)});
    test.describe('setup suite', () => {
      test.beforeAll(({}, info) => {
        if (info.retry === 0) throw new Error('early beforeAll error');
      });
      test('passes on retry', () => {});
    });
    test('fails both attempts', () => { throw new Error('early case error'); });
    test('expected failure', () => {
      test.fail();
      throw new Error('expected negative control');
    });
  `);

  const summaryPath = join(root, 'github-summary.md');
  await assert.rejects(execFileAsync(process.execPath, [cli, 'test'], {
    cwd: root,
    env: { ...process.env, CI: '1', GITHUB_STEP_SUMMARY: summaryPath },
  }), error => {
    assert.equal(error.code, 1, error.stderr);
    const boundaryIndex = error.stderr.indexOf('run summary starts here');
    assert.ok(boundaryIndex >= 0, error.stderr);
    const liveErrors = error.stderr.slice(0, boundaryIndex);
    assert.match(liveErrors, /attempts\.spec\.cjs:\d+:\d+.*passes on retry/u);
    assert.match(liveErrors, /early beforeAll error/u);
    assert.equal(liveErrors.match(/early case error/gu)?.length, 2);
    assert.match(liveErrors, /fails both attempts.*attempt 2/u);
    assert.doesNotMatch(liveErrors, /expected negative control/u);
    return true;
  });
  const summary = await readFile(summaryPath, 'utf8');
  assert.match(summary, /Flaky tests \(passed on retry\): \*\*1\*\*/u);
  assert.match(summary, /passes on retry/u);
});

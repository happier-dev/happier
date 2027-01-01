import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const reporter = fileURLToPath(new URL('../../packages/tests/scripts/vitestHeartbeatReporter.mjs', import.meta.url));
const vitest = fileURLToPath(new URL('../../node_modules/vitest/vitest.mjs', import.meta.url));

test('decisive skips and expected failures are reported separately and fail the suite', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'happier-vitest-verdict-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const diagnosticPath = join(root, 'diagnostic.ndjson');
  const spec = join(root, 'fixture.test.mjs');
  writeFileSync(join(root, 'vitest.config.mjs'), "export default { test: { tags: [{ name: 'decisive' }] } };\n");
  const run = (cases, ...filters) => {
    writeFileSync(diagnosticPath, '');
    writeFileSync(spec, `import { describe, expect, it } from ${JSON.stringify(import.meta.resolve('vitest'))};
describe('required journey', { tags: ['decisive'] }, () => {
  it('passing control', () => expect(true).toBe(true));
  ${cases}
});
`);
    return spawnSync(process.execPath, [vitest, 'run', '--root', root, '--reporter', 'default', '--reporter', reporter, ...filters], {
      encoding: 'utf8',
      env: { ...process.env, HAPPIER_CI_DIAGNOSTIC_PATH: diagnosticPath },
    });
  };
  const unprovenCases = `
    it.fails('expected failure', () => expect(false).toBe(true));
    it.skip('skipped scenario', () => {});
  `;
  const readVerdict = () => readFileSync(diagnosticPath, 'utf8').trim().split('\n').map(JSON.parse);
  const failed = run(unprovenCases);
  const records = readVerdict();
  assert.ok(records.some((record) => record.event === 'test-case-result' && record.testName.endsWith('passing control') && record.state === 'passed'), failed.stdout + failed.stderr);
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  const summary = records.find(({ event }) => event === 'test-run-verdict');
  assert.equal(summary.passed, 1);
  assert.equal(summary.expectedFailures, 1);
  assert.equal(summary.skipped, 1);
  const clean = run('');
  assert.equal(clean.status, 0, clean.stderr);

  const focused = run(unprovenCases, '-t', '^required journey > passing control$');
  assert.equal(focused.status, 0, focused.stdout + focused.stderr);
  const focusedVerdict = readVerdict().find(({ event }) => event === 'test-run-verdict');
  assert.equal(focusedVerdict.passed, 1);
  assert.deepEqual(focusedVerdict.unproven, []);

  const selectedSkip = run(unprovenCases, '-t', '^required journey > skipped scenario$');
  assert.equal(selectedSkip.status, 1, selectedSkip.stdout + selectedSkip.stderr);
  const skippedVerdict = readVerdict().find(({ event }) => event === 'test-run-verdict');
  assert.equal(skippedVerdict.unproven.length, 1);
  assert.match(skippedVerdict.unproven[0], /required journey > skipped scenario/);
});

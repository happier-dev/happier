import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('source contracts run candidate tests without GitHub credentials or proof inputs', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'release-source-contracts-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'scripts', 'release'), { recursive: true });
  writeFileSync(join(cwd, 'scripts', 'release', 'candidate.test.mjs'), `
    import assert from 'node:assert/strict';
    import test from 'node:test';
    test('candidate executed', () => {
      for (const key of ['GH_TOKEN', 'RELEASE_BOT_PRIVATE_KEY', 'SOURCE_SHA', 'SOURCE_BRANCH', 'SOURCE_PROFILE']) {
        assert.equal(process.env[key], undefined, key);
      }
      assert.equal(process.env.HAPPIER_EMBEDDED_POLICY_ENV, 'production');
    });
  `);
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./run-source-contracts.mjs', import.meta.url))], {
    cwd, encoding: 'utf8', env: { ...env, GH_TOKEN: 'test-token', RELEASE_BOT_PRIVATE_KEY: 'test-key',
      SOURCE_SHA: 'n/a', SOURCE_BRANCH: 'dev', SOURCE_PROFILE: 'stable' },
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /candidate executed/u);
});

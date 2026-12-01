import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import YAML from 'yaml';

test('post-channel Latest promotion uses exact immutable identities and refuses invalid versions before writing', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-latest-'));
  const log = join(root, 'gh.jsonl');
  writeFileSync(join(root, 'gh'), `#!/usr/bin/env node
require('node:fs').appendFileSync(process.env.LATEST_TEST_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');
`, { mode: 0o755 });
  const env = {
    ...process.env, PATH: `${root}:${process.env.PATH ?? ''}`, LATEST_TEST_LOG: log, GH_REPO: 'test/test',
    CLI_VERSION: '1.2.3', STACK_VERSION: '', SERVER_VERSION: '2.3.4', RUNNER_VERSION: '', UI_WEB_VERSION: '3.4.5',
  };
  const script = new URL('../pipeline/github/promote-release-latest.mjs', import.meta.url).pathname;
  try {
    const run = spawnSync(process.execPath, [script], { env, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)), [
      ['release', 'edit', 'cli-v1.2.3', '--repo', 'test/test', '--latest'],
      ['release', 'edit', 'server-v2.3.4', '--repo', 'test/test', '--latest'],
      ['release', 'edit', 'ui-web-v3.4.5', '--repo', 'test/test', '--latest'],
    ]);
    writeFileSync(log, '');
    const invalid = spawnSync(process.execPath, [script], { env: { ...env, SERVER_VERSION: '2.3.4-preview.1' }, encoding: 'utf8' });
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stderr, /2\.3\.4-preview\.1/);
    assert.equal(readFileSync(log, 'utf8'), '', 'validate the complete version selection before any Latest mutation');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('post-channel Latest promotion prepares trusted release tooling before loading its script', () => {
  const workflow = YAML.parse(readFileSync(new URL('../../.github/workflows/release-channel.yml', import.meta.url), 'utf8'));
  const steps = workflow.jobs.promote_github_latest.steps;
  const install = steps.findIndex((step) => step.uses === './.github/actions/install-pnpm-dependencies' && step.with?.['release-tooling'] === 'true');
  const promote = steps.findIndex((step) => step.run === 'node scripts/pipeline/github/promote-release-latest.mjs');
  assert.ok(install >= 0 && install < promote);
});

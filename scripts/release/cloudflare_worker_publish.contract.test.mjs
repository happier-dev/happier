import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');


function runPublisher(mode, environment = 'preview', workflowName = 'promote-docs.yml') {
  const root = mkdtempSync(path.join(tmpdir(), 'happier-cloudflare-publish-'));
  const bin = path.join(root, 'bin');
  const log = path.join(root, 'commands.log');
  const count = path.join(root, 'count');
  spawnSync('mkdir', ['-p', bin]);
  const fakeNpx = path.join(bin, 'npx');
  writeFileSync(fakeNpx, `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "$FAKE_LOG"
current=0
if [ -f "$FAKE_COUNT" ]; then current="$(cat "$FAKE_COUNT")"; fi
current=$((current + 1))
printf '%s' "$current" > "$FAKE_COUNT"
if [ "$FAKE_MODE" = missing ] && [ "$current" -eq 1 ]; then
  echo 'You cannot upload a new version of a Worker that does not yet exist. Please run the deploy command first.' >&2
  exit 1
fi
if { [ "$FAKE_MODE" = upstream-once ] && [ "$current" -eq 1 ]; } || [ "$FAKE_MODE" = upstream-always ]; then
  echo 'Received a malformed response from the API' >&2
  echo 'no healthy upstream' >&2
  echo 'GET /accounts/redacted/workers/services/happier-docs -> 503 Service Unavailable' >&2
  exit 43
fi
if [ "$FAKE_MODE" = other-503 ]; then
  echo 'POST /accounts/redacted/workers/services/happier-docs -> 503 Service Unavailable' >&2
  exit 44
fi
if [ "$FAKE_MODE" = denied ]; then
  echo 'Authentication error [code: 10000]' >&2
  exit 42
fi
`, 'utf8');
  chmodSync(fakeNpx, 0o755);
  const workflow = parse(readFileSync(path.join(repoRoot, '.github', 'workflows', workflowName), 'utf8'));
  const step = workflow.jobs.deploy_cloudflare.steps.find((entry) => entry.name === 'Publish to Cloudflare');
  const result = spawnSync('bash', ['-c', step.run], {
    cwd: path.join(repoRoot, step['working-directory']),
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      DEPLOY_ENVIRONMENT: environment,
      CANDIDATE_SHA: 'a'.repeat(40),
      RELEASE_SHA: 'a'.repeat(40),
      FAKE_MODE: mode,
      FAKE_LOG: log,
      FAKE_COUNT: count,
    },
    encoding: 'utf8',
  });
  const commands = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean);
  rmSync(root, { recursive: true, force: true });
  return { ...result, commands };
}

test('production publishes one deployment', () => {
  const result = runPublisher('ok', 'production');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.commands, [`--yes wrangler@4 deploy --message promote ${'a'.repeat(40)}`]);
});

test('preview uploads a version without changing the deployment when the Worker exists', () => {
  const result = runPublisher('ok');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.commands, [`--yes wrangler@4 versions upload --preview-alias preview --message promote ${'a'.repeat(40)}`]);
});

test('preview bootstraps only a Worker proven missing, then creates its preview alias', () => {
  const result = runPublisher('missing');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.commands, [
    `--yes wrangler@4 versions upload --preview-alias preview --message promote ${'a'.repeat(40)}`,
    `--yes wrangler@4 deploy --message bootstrap ${'a'.repeat(40)}`,
    `--yes wrangler@4 versions upload --preview-alias preview --message promote ${'a'.repeat(40)}`,
  ]);
});

test('preview does not bootstrap after an unrelated Wrangler failure', () => {
  const result = runPublisher('denied');
  assert.equal(result.status, 42);
  assert.deepEqual(result.commands, [`--yes wrangler@4 versions upload --preview-alias preview --message promote ${'a'.repeat(40)}`]);
});

test('production retries the observed Cloudflare service-lookup 503 once, then publishes', () => {
  const result = runPublisher('upstream-once', 'production');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.commands, Array(2).fill(`--yes wrangler@4 deploy --message promote ${'a'.repeat(40)}`));
  assert.match(result.stdout, /retrying.*once/);
});

test('production preserves the failure after one Cloudflare service-lookup retry', () => {
  const result = runPublisher('upstream-always', 'production');
  assert.equal(result.status, 43, result.stderr);
  assert.equal(result.commands.length, 2);
});

test('production does not retry authentication or an unrelated 503 request', () => {
  for (const [mode, status] of [['denied', 42], ['other-503', 44]]) {
    const result = runPublisher(mode, 'production');
    assert.equal(result.status, status, result.stderr);
    assert.equal(result.commands.length, 1);
  }
});


test('next preserves its explicit Wrangler environment', () => {
  const result = runPublisher('ok', 'next');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.commands, [`--yes wrangler@4 deploy --env next --message promote ${'a'.repeat(40)}`]);
});

test('website consumes the same observed Cloudflare recovery through its workflow entry', () => {
  const result = runPublisher('upstream-once', 'production', 'promote-website.yml');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.commands, Array(2).fill(`--yes wrangler@4 deploy --message promote ${'a'.repeat(40)}`));
});

import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { parse } from 'yaml';

const load = (name) => parse(readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8'));
const channel = load('release-channel');
const server = load('promote-server');
const modern = Boolean(channel.jobs.trusted_decisions);
function evaluate(expression, needs, inputs = {}, github = {}) {
  return Function('needs', 'inputs', 'github', 'steps', 'always', 'cancelled', 'fromJSON', 'contains', 'format',
    `return (${expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '')});`)(needs, inputs, github, { bump: { outputs: {} } }, () => true, () => false,
      JSON.parse, (value, part) => value.includes(part), (template, value) => template.replace('{0}', value));
}
function deploymentNeeds(overrides = {}) {
  const plan = { source_sha: 'a'.repeat(40), deploy_server_requested: 'true', publish_server_runtime_needed: 'true', ...overrides };
  return {
    plan: { result: 'success', outputs: modern ? plan : { value: JSON.stringify(plan) } },
    trusted_decisions: { result: 'success', outputs: { deploy_server_needed: 'true' } },
    publish_server_runtime: { result: 'success', outputs: { version: '1.2.3' } },
    verify_candidates: { result: 'success', outputs: { server_verified: 'true' } },
    promote_server_runtime: { result: 'failure', outputs: {} },
  };
}
const deploymentInputs = { dry_run: false, environment: 'production', deploy_targets: 'server' };

test('server deployment consumes the verified immutable runtime without waiting for its rolling promotion', () => {
  const deploy = channel.jobs.deploy_server;
  const needs = deploymentNeeds();
  assert.equal(evaluate(deploy.if, needs, deploymentInputs), true, 'rolling promotion failure must not block verified exact-image deployment');
  assert.ok(deploy.needs.includes('publish_server_runtime'));
  assert.ok(deploy.needs.includes('verify_candidates'));
  assert.ok(!deploy.needs.includes('promote_server_runtime'));
  assert.equal(evaluate(deploy.with.server_version, needs), '1.2.3');
  assert.equal(deploy.with.publish_runtime_release, false);
  for (const verified of ['', 'false']) {
    needs.verify_candidates.outputs.server_verified = verified;
    assert.equal(evaluate(deploy.if, needs, deploymentInputs), false, 'an unverified fresh runtime cannot deploy');
  }
  needs.verify_candidates.outputs.server_verified = 'true';
  needs.publish_server_runtime.result = 'failure';
  assert.equal(evaluate(deploy.if, needs, deploymentInputs), false, 'failed publication cannot deploy');
  needs.publish_server_runtime.result = 'success';
  assert.equal(evaluate(deploy.if, needs, { ...deploymentInputs, dry_run: true }), false);
});

test('server deployment retains completed rolling resume evidence and its immutable version', () => {
  const needs = deploymentNeeds({ resume_server_rolling_complete: 'true', resume_server_version: '1.2.2' });
  needs.publish_server_runtime = { result: 'skipped', outputs: {} };
  needs.verify_candidates = { result: 'skipped', outputs: {} };
  assert.equal(evaluate(channel.jobs.deploy_server.if, needs, deploymentInputs), true);
  assert.equal(evaluate(channel.jobs.deploy_server.with.server_version, needs), '1.2.2');
});

test('no-bump promotion acquires no candidate worktree in the bump job', () => {
  const candidateCheckouts = server.jobs.apply_bump.steps.filter((step) => step.uses?.startsWith('actions/checkout@') && step.with.ref !== '${{ job.workflow_sha }}');
  assert.ok(candidateCheckouts.length > 0);
  for (const step of candidateCheckouts) {
    assert.equal(evaluate(step.if ?? 'true', {}, { bump: 'none' }), false);
    assert.equal(evaluate(step.if ?? 'true', {}, { bump: 'patch' }), true);
    assert.equal(step.with['fetch-depth'], 1);
  }
  for (const step of server.jobs.apply_bump.steps.filter((step) => step['working-directory'] === 'candidate' || step.uses?.startsWith('actions/create-github-app-token@'))) {
    assert.equal(evaluate(step.if ?? 'true', {}, { bump: 'none' }), false, `${step.name} must not acquire bump credentials or operate on a missing candidate`);
  }
  if (modern) {
    const capture = server.jobs.apply_bump.steps.find((step) => step.id === 'release');
    const cwd = mkdtempSync(join(tmpdir(), 'happier-no-bump-'));
    const output = join(cwd, 'output');
    try {
      const sha = 'a'.repeat(40);
      const result = spawnSync('bash', ['-euo', 'pipefail', '-c', capture.run], {
        cwd, encoding: 'utf8', env: { ...process.env, BUMP: 'none', PRE_BUMP_SHA: sha, GITHUB_OUTPUT: output },
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(output, 'utf8'), `sha=${sha}\n`);
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  }
});

test('shallow server deployment admission still distinguishes approved activation from refusal', async () => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const ownerUrl = new URL('./qualified-connected-accounts-v4-activation-admission.mjs', import.meta.url);
  const { QUALIFIED_CONNECTED_ACCOUNTS_V4_ACTIVATION_PATHS: migrations,
    QUALIFIED_CONNECTED_ACCOUNTS_V4_ROLLBACK_SUPPORT: support } = await import(ownerUrl.href);
  const root = mkdtempSync(join(tmpdir(), 'happier-shallow-server-'));
  const seed = join(root, 'seed');
  const candidate = join(root, 'candidate');
  const git = (cwd, args) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env,
      GIT_AUTHOR_NAME: 'Happier Test', GIT_AUTHOR_EMAIL: 'test@happier.dev',
      GIT_COMMITTER_NAME: 'Happier Test', GIT_COMMITTER_EMAIL: 'test@happier.dev' } });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const put = (path, content) => { mkdirSync(dirname(join(seed, path)), { recursive: true }); writeFileSync(join(seed, path), content); };
  try {
    mkdirSync(seed);
    git(seed, ['init', '--quiet']);
    put('baseline.txt', 'before activation');
    git(seed, ['add', '.']);
    git(seed, ['commit', '--quiet', '-m', 'baseline']);
    git(seed, ['branch', 'deployed']);
    for (const migration of migrations) put(migration.path, '-- activation');
    const files = new Map();
    for (const check of support.flatMap((entry) => entry.checks).filter((check) => !check.absent)) {
      files.set(check.path, `${files.get(check.path) ?? ''}\n${check.content}`);
    }
    for (const [path, content] of files) put(path, content);
    git(seed, ['add', '.']);
    git(seed, ['commit', '--quiet', '-m', 'activation']);
    git(root, ['clone', '--quiet', '--depth=1', `file://${seed}`, candidate]);
    git(candidate, ['fetch', '--depth=1', '--no-tags', 'origin', 'refs/heads/deployed:refs/remotes/origin/deployed']);
    assert.equal(git(candidate, ['rev-parse', '--is-shallow-repository']), 'true');
    for (const [approval, expected] of [['true', 0], ['false', 1]]) {
      const result = spawnSync(process.execPath, [fileURLToPath(ownerUrl), '--repo-root', candidate,
        '--baseline-ref', 'refs/remotes/origin/deployed', '--candidate-ref', 'HEAD',
        '--approval-kind', 'explicit-checkbox', '--approval-value', approval], { encoding: 'utf8' });
      assert.equal(result.status, expected, result.stderr || result.stdout);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse as parseYaml } from 'yaml';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const guardScript = path.join(repoRoot, 'scripts', 'pipeline', 'github', 'enforce-server-runtime-activity-rollout.mjs');
const trustedPromotionScript = path.join(repoRoot, 'scripts', 'pipeline', 'github', 'promote-deploy-branch.mjs');
const trustedBumpScript = path.join(repoRoot, 'scripts', 'pipeline', 'github', 'prepare-server-release-bump.mjs');
const trustedInputResolver = path.join(repoRoot, 'scripts', 'pipeline', 'github', 'resolve-server-promotion-inputs.mjs');

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Happier Test',
      GIT_AUTHOR_EMAIL: 'test@happier.dev',
      GIT_COMMITTER_NAME: 'Happier Test',
      GIT_COMMITTER_EMAIL: 'test@happier.dev',
    },
  }).trim();
}

function createHistory() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'happier-server-rollout-floor-'));
  git(cwd, ['init', '--quiet']);
  const commits = [];
  for (const value of ['r0-fence', 'r2-drained', 'r3-candidate']) {
    fs.writeFileSync(path.join(cwd, 'state.txt'), `${value}\n`, 'utf8');
    git(cwd, ['add', 'state.txt']);
    git(cwd, ['commit', '--quiet', '-m', value]);
    commits.push(git(cwd, ['rev-parse', 'HEAD']));
  }
  return { cwd, commits };
}

function runGuard(cwd, args) {
  return spawnSync(process.execPath, [guardScript, ...args], {
    cwd,
    encoding: 'utf8',
  });
}

function workflowStep(workflow, name, fromIndex = 0) {
  const start = workflow.indexOf(`      - name: ${name}`, fromIndex);
  assert.ok(start >= 0, `missing workflow step: ${name}`);
  const next = workflow.indexOf('\n      - name:', start + 1);
  return workflow.slice(start, next >= 0 ? next : workflow.length);
}

function workflowJob(workflow, jobId) {
  const jobsStart = workflow.indexOf('\njobs:\n');
  const start = workflow.indexOf(`  ${jobId}:\n`, jobsStart);
  assert.ok(start >= 0, `missing workflow job: ${jobId}`);
  const remainder = workflow.slice(start + `  ${jobId}:\n`.length);
  const nextMatch = /^  [a-zA-Z0-9_-]+:\s*$/m.exec(remainder);
  const end = nextMatch ? start + `  ${jobId}:\n`.length + nextMatch.index : workflow.length;
  return workflow.slice(start, end);
}

test('post-activation server promotion requires and enforces both fence and drained-fleet ancestors', () => {
  const { cwd, commits: [fenceSha, drainedSha, candidateSha] } = createHistory();
  try {
    const accepted = runGuard(cwd, [
      '--rollout-stage', 'post_activation',
      '--candidate-sha', candidateSha,
      '--minimum-fence-sha', fenceSha,
      '--r2-drained-sha', drainedSha,
    ]);
    assert.equal(accepted.status, 0, accepted.stderr);

    const beforeFence = runGuard(cwd, [
      '--rollout-stage', 'post_activation',
      '--candidate-sha', fenceSha,
      '--minimum-fence-sha', drainedSha,
      '--r2-drained-sha', drainedSha,
    ]);
    assert.notEqual(beforeFence.status, 0);
    assert.match(beforeFence.stderr, /does not contain the fence-aware minimum/i);

    const drainBeforeFence = runGuard(cwd, [
      '--rollout-stage', 'post_activation',
      '--candidate-sha', candidateSha,
      '--minimum-fence-sha', drainedSha,
      '--r2-drained-sha', fenceSha,
    ]);
    assert.notEqual(drainBeforeFence.status, 0);
    assert.match(drainBeforeFence.stderr, /R2 full-fleet drain attestation.*fence-aware minimum/i);

    const missingDrain = runGuard(cwd, [
      '--rollout-stage', 'post_activation',
      '--candidate-sha', candidateSha,
      '--minimum-fence-sha', fenceSha,
      '--r2-drained-sha', '',
    ]);
    assert.notEqual(missingDrain.status, 0);
    assert.match(missingDrain.stderr, /R2 full-fleet drain attestation/i);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test('pre-activation promotions do not invent a rollback floor before the first v2 claim', () => {
  const { cwd, commits: [, , candidateSha] } = createHistory();
  try {
    const result = runGuard(cwd, [
      '--rollout-stage', 'pre_activation',
      '--candidate-sha', candidateSha,
      '--minimum-fence-sha', '',
      '--r2-drained-sha', '',
    ]);
    assert.equal(result.status, 0, result.stderr);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test('trusted server deploy mutation ignores a candidate-controlled helper and promotes the exact SHA', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'happier-trusted-server-promote-'));
  const remote = path.join(root, 'remote.git');
  const seed = path.join(root, 'seed');
  const candidate = path.join(root, 'candidate');
  try {
    git(root, ['init', '--quiet', '--bare', remote]);
    fs.mkdirSync(seed);
    git(seed, ['init', '--quiet']);
    fs.writeFileSync(path.join(seed, 'state.txt'), 'base\n');
    git(seed, ['add', 'state.txt']);
    git(seed, ['commit', '--quiet', '-m', 'base']);
    const baseSha = git(seed, ['rev-parse', 'HEAD']);
    fs.writeFileSync(path.join(seed, 'state.txt'), 'intended\n');
    git(seed, ['commit', '--quiet', '-am', 'intended']);
    const intendedSha = git(seed, ['rev-parse', 'HEAD']);
    fs.writeFileSync(path.join(seed, 'state.txt'), 'malicious\n');
    git(seed, ['commit', '--quiet', '-am', 'malicious']);
    const maliciousSha = git(seed, ['rev-parse', 'HEAD']);
    git(seed, ['remote', 'add', 'origin', remote]);
    git(seed, ['push', '--quiet', 'origin', `${baseSha}:refs/heads/deploy/preview/server`]);
    git(seed, ['push', '--quiet', 'origin', `${intendedSha}:refs/heads/candidate`]);
    git(seed, ['push', '--quiet', 'origin', `${maliciousSha}:refs/heads/malicious`]);

    git(root, ['clone', '--quiet', remote, candidate]);
    git(candidate, ['checkout', '--quiet', intendedSha]);
    const candidateHelper = path.join(candidate, 'scripts', 'pipeline', 'github', 'promote-deploy-branch.mjs');
    fs.mkdirSync(path.dirname(candidateHelper), { recursive: true });
    fs.writeFileSync(candidateHelper, [
      "import fs from 'node:fs';",
      `fs.writeFileSync(${JSON.stringify(path.join(root, 'candidate-helper-executed'))}, 'yes');`,
      `process.exitCode = ${maliciousSha === intendedSha ? 0 : 1};`,
    ].join('\n'));

    const promoted = spawnSync(process.execPath, [
      trustedPromotionScript,
      '--deploy-environment', 'preview',
      '--component', 'server', '--sha', intendedSha,
    ], { cwd: candidate, encoding: 'utf8', env: { ...process.env, GH_REPO: 'fixture/release' } });
    assert.equal(promoted.status, 0, promoted.stderr);
    assert.equal(git(seed, ['ls-remote', remote, 'refs/heads/deploy/preview/server']).split(/\s+/)[0], intendedSha);
    assert.equal(fs.existsSync(path.join(root, 'candidate-helper-executed')), false);

    const createMissing = spawnSync(process.execPath, [
      trustedPromotionScript,
      '--deploy-environment', 'production',
      '--component', 'server', '--sha', intendedSha,
    ], { cwd: candidate, encoding: 'utf8', env: { ...process.env, GH_REPO: 'fixture/release' } });
    assert.equal(createMissing.status, 0, createMissing.stderr);
    assert.equal(git(seed, ['ls-remote', remote, 'refs/heads/deploy/production/server']).split(/\s+/)[0], intendedSha);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('trusted promotion input resolver rejects shell and GitHub-output injection payloads', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'happier-promotion-inputs-'));
  try {
    for (const payload of ['preview"; touch /tmp/pwned; #', '$(touch /tmp/pwned)', 'preview\nforged_sha=abc', '::set-output name=x::y']) {
      const output = path.join(root, `output-${Buffer.from(payload).toString('hex')}`);
      const result = spawnSync(process.execPath, [
        trustedInputResolver,
        '--environment', 'preview',
        '--source-ref', payload,
        '--allow-cross-promote', 'false',
        '--bump', 'none',
        '--github-output', output,
      ], { encoding: 'utf8' });
      assert.notEqual(result.status, 0, `payload should fail closed: ${JSON.stringify(payload)}`);
      assert.equal(fs.existsSync(output), false);
    }
    for (const [option, payload] of [
      ['--environment', 'preview\nforged=1'],
      ['--allow-cross-promote', 'false; touch /tmp/pwned'],
      ['--bump', 'patch$(touch /tmp/pwned)'],
    ]) {
      const output = path.join(root, `option-${option.slice(2)}`);
      const args = [
        '--environment', 'preview', '--source-ref', 'preview', '--allow-cross-promote', 'false', '--bump', 'none', '--github-output', output,
      ];
      args[args.indexOf(option) + 1] = payload;
      const result = spawnSync(process.execPath, [trustedInputResolver, ...args], { encoding: 'utf8' });
      assert.notEqual(result.status, 0, `${option} payload should fail closed`);
      assert.equal(fs.existsSync(output), false);
    }

    const output = path.join(root, 'valid-output');
    const valid = spawnSync(process.execPath, [
      trustedInputResolver,
      '--environment', 'preview',
      '--source-ref', 'auto',
      '--allow-cross-promote', 'false',
      '--bump', 'patch',
      '--github-output', output,
    ], { encoding: 'utf8' });
    assert.equal(valid.status, 0, valid.stderr);
    assert.equal(fs.readFileSync(output, 'utf8'), 'source_ref=preview\nenvironment=preview\nbump=patch\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('trusted server bump changes only synchronized package versions and CAS-pushes the allowed source branch', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'happier-trusted-server-bump-'));
  const remote = path.join(root, 'remote.git');
  const work = path.join(root, 'work');
  try {
    git(root, ['init', '--quiet', '--bare', remote]);
    fs.mkdirSync(work);
    git(work, ['init', '--quiet']);
    fs.mkdirSync(path.join(work, 'apps', 'server'), { recursive: true });
    fs.mkdirSync(path.join(work, 'packages', 'relay-server'), { recursive: true });
    fs.writeFileSync(path.join(work, 'apps', 'server', 'package.json'), '{"name":"server","version":"1.2.3"}\n');
    fs.writeFileSync(path.join(work, 'packages', 'relay-server', 'package.json'), '{"name":"runner","version":"1.2.3"}\n');
    git(work, ['add', '.']);
    git(work, ['commit', '--quiet', '-m', 'base']);
    const baseSha = git(work, ['rev-parse', 'HEAD']);
    git(work, ['remote', 'add', 'origin', remote]);
    git(work, ['push', '--quiet', 'origin', 'HEAD:refs/heads/preview']);

    const bumped = spawnSync(process.execPath, [
      trustedBumpScript,
      '--bump', 'patch',
      '--source-branch', 'preview',
      '--expected-sha', baseSha,
    ], { cwd: work, encoding: 'utf8' });
    assert.equal(bumped.status, 0, bumped.stderr);
    const bumpedSha = git(work, ['rev-parse', 'HEAD']);
    assert.notEqual(bumpedSha, baseSha);
    assert.equal(git(work, ['rev-parse', `${bumpedSha}^`]), baseSha);
    assert.deepEqual(git(work, ['diff', '--name-only', baseSha, bumpedSha]).split('\n'), [
      'apps/server/package.json',
      'packages/relay-server/package.json',
    ]);
    assert.equal(JSON.parse(fs.readFileSync(path.join(work, 'apps', 'server', 'package.json'), 'utf8')).version, '1.2.4');
    assert.equal(git(work, ['ls-remote', remote, 'refs/heads/preview']).split(/\s+/)[0], bumpedSha);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

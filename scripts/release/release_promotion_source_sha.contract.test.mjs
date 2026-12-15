import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { parse } from 'yaml';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createReleaseCliDryRunEnv, RELEASE_CLI_DRY_RUN_TIMEOUT_MS } from './releaseCliDryRunTestkit.mjs';
import { evaluate } from './releaseConditionsTestkit.mjs';
import { validateReleaseDispatch } from '../pipeline/release/validate-release-dispatch.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const pipelineCli = resolve(repoRoot, 'scripts', 'pipeline', 'run.mjs');

test('legacy 0.2 callers cannot activate Qualified V4 through the local release command', () => {
  const stub = createReleaseCliDryRunEnv();
  try {
    const result = spawnSync(process.execPath, [
      pipelineCli, 'release', '--confirm', 'release dev to main',
      '--repository', 'happier-dev/happier', '--deploy-environment', 'production',
      '--qualified-v4-activation-approval', 'true', '--dry-run', '--json',
    ], { cwd: repoRoot, env: stub.env, encoding: 'utf8', timeout: RELEASE_CLI_DRY_RUN_TIMEOUT_MS });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /not supported by this release line/);
    assert.equal(result.stdout, '');
  } finally {
    stub.cleanup();
  }
});

test('release dry-run JSON resolves the actual promotion source independently of workflow-control HEAD', () => {
  const stub = createReleaseCliDryRunEnv();
  try {
    const raw = execFileSync(
      process.execPath,
      [
        pipelineCli,
        'release',
        '--confirm',
        'release preview to main',
        '--repository',
        'happier-dev/happier',
        '--deploy-environment',
        'production',
        '--dry-run',
        '--json',
        '--operation-id',
        'rel_candidate_20260809',
        '--release-notes-id',
        '2026-08-09.1',
        '--qualified-v4-activation-approval',
        'false',
      ],
      {
        cwd: repoRoot,
        env: { ...stub.env, GH_TOKEN: '', GH_REPO: '', GITHUB_REPOSITORY: '' },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: RELEASE_CLI_DRY_RUN_TIMEOUT_MS,
      },
    );

    const { hostedDispatch, ...semanticPlan } = JSON.parse(raw);
    assert.equal(hostedDispatch.ref, 'dev');
    assert.deepEqual(semanticPlan, {
      kind: 'happier.release-dispatch-plan.v3',
      schemaVersion: 3,
      sourceBranch: 'preview',
      productionPromotionMode: 'fast-forward',
      authorizedPromotionSourceSha: '3333333333333333333333333333333333333333',
      effectiveDeployTargets: ['ui', 'server', 'website', 'docs'],
      uiExpoAction: 'none',
      desktopMode: 'none',
      validationProfile: 'stable',
      operationId: 'rel_candidate_20260809',
      releaseNotesId: '2026-08-09.1',
      approvals: { qualifiedV4Activation: false },
      overrides: {
        waiveCi: false,
        includeValidationSuiteIds: [],
        waiveValidationSuiteIds: [],
        reason: '',
      },
    });
  } finally {
    stub.cleanup();
  }
});

test('release dry-run JSON records an explicit production reset without changing the authorized preview source', () => {
  const stub = createReleaseCliDryRunEnv();
  try {
    const raw = execFileSync(
      process.execPath,
      [
        pipelineCli,
        'release',
        '--confirm',
        'reset main from preview',
        '--repository',
        'happier-dev/happier',
        '--deploy-environment',
        'production',
        '--dry-run',
        '--json',
        '--operation-id',
        'rel_reset_20260902',
        '--release-notes-id',
        '2026-08-29.1',
      ],
      {
        cwd: repoRoot,
        env: { ...stub.env, GH_TOKEN: '', GH_REPO: '', GITHUB_REPOSITORY: '' },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: RELEASE_CLI_DRY_RUN_TIMEOUT_MS,
      },
    );
    const { hostedDispatch, ...semanticPlan } = JSON.parse(raw);
    assert.equal(hostedDispatch.ref, 'dev');
    assert.deepEqual(semanticPlan, {
      kind: 'happier.release-dispatch-plan.v3',
      schemaVersion: 3,
      sourceBranch: 'preview',
      productionPromotionMode: 'reset',
      authorizedPromotionSourceSha: '3333333333333333333333333333333333333333',
      effectiveDeployTargets: ['ui', 'server', 'website', 'docs'],
      uiExpoAction: 'none',
      desktopMode: 'none',
      validationProfile: 'stable',
      operationId: 'rel_reset_20260902',
      releaseNotesId: '2026-08-29.1',
      approvals: { qualifiedV4Activation: false },
      overrides: {
        waiveCi: false,
        includeValidationSuiteIds: [],
        waiveValidationSuiteIds: [],
        reason: '',
      },
    });
  } finally {
    stub.cleanup();
  }
});

test('release dry-run JSON requires a canonical conductor operation ID before resolving a source', () => {
  const stub = createReleaseCliDryRunEnv();
  try {
    const result = spawnSync(
      process.execPath,
      [
        pipelineCli,
        'release',
        '--confirm',
        'release preview to main',
        '--repository',
        'happier-dev/happier',
        '--deploy-environment',
        'production',
        '--dry-run',
        '--json',
        '--release-notes-id',
        '2026-08-09.1',
      ],
      {
        cwd: repoRoot,
        env: { ...stub.env, GH_TOKEN: '', GH_REPO: '', GITHUB_REPOSITORY: '' },
        encoding: 'utf8',
        timeout: RELEASE_CLI_DRY_RUN_TIMEOUT_MS,
      },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--operation-id is required with --dry-run --json/);
  } finally {
    stub.cleanup();
  }
});

test('release dry-run JSON requires a project release-notes ID before resolving a source', () => {
  const stub = createReleaseCliDryRunEnv();
  try {
    const result = spawnSync(
      process.execPath,
      [
        pipelineCli,
        'release',
        '--confirm',
        'release preview to main',
        '--repository',
        'happier-dev/happier',
        '--deploy-environment',
        'production',
        '--dry-run',
        '--json',
        '--operation-id',
        'rel_candidate_20260809',
      ],
      {
        cwd: repoRoot,
        env: { ...stub.env, GH_TOKEN: '', GH_REPO: '', GITHUB_REPOSITORY: '' },
        encoding: 'utf8',
        timeout: RELEASE_CLI_DRY_RUN_TIMEOUT_MS,
      },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--release-notes-id is required/);
  } finally {
    stub.cleanup();
  }
});

test('direct Dev to production dry-run binds one exact dev source and stable validation profile', () => {
  const stub = createReleaseCliDryRunEnv();
  try {
    const raw = execFileSync(
      process.execPath,
      [
        pipelineCli,
        'release',
        '--confirm',
        'release dev to main',
        '--repository',
        'happier-dev/happier',
        '--deploy-environment',
        'production',
        '--dry-run',
        '--json',
        '--operation-id',
        'rel_combined_20260907',
        '--release-notes-id',
        '2026-09-07.1',
      ],
      {
        cwd: repoRoot,
        env: { ...stub.env, GH_TOKEN: '', GH_REPO: '', GITHUB_REPOSITORY: '' },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: RELEASE_CLI_DRY_RUN_TIMEOUT_MS,
      },
    );
    const plan = JSON.parse(raw);
    assert.equal(plan.kind, 'happier.release-dispatch-plan.v3');
    assert.equal(plan.sourceBranch, 'dev');
    assert.equal(plan.productionPromotionMode, 'fast-forward');
    assert.equal(plan.authorizedPromotionSourceSha, '2222222222222222222222222222222222222222');
    assert.equal(plan.validationProfile, 'stable');
    assert.equal(plan.operationId, 'rel_combined_20260907');
  } finally {
    stub.cleanup();
  }
});

test('new production release plans stay at an explicitly selected candidate after dev advances', () => {
  const root = mkdtempSync(resolve(tmpdir(), 'happier-release-pinned-target-'));
  const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(root, ['init', 'work']);
  const work = resolve(root, 'work');
  git(work, ['config', 'user.name', 'Release Test']);
  git(work, ['config', 'user.email', 'release-test@example.invalid']);
  mkdirSync(resolve(work, 'apps/ui'), { recursive: true });
  writeFileSync(resolve(work, 'apps/ui/package.json'), JSON.stringify({ version: '0.2.1' }));
  git(work, ['add', '--', 'apps/ui/package.json']);
  git(work, ['commit', '-m', 'validated candidate']);
  const candidate = git(work, ['rev-parse', 'HEAD']);
  git(work, ['commit', '--allow-empty', '-m', 'later merge']);
  const tip = git(work, ['rev-parse', 'HEAD']);
  git(root, ['init', '--bare', 'remote.git']);
  git(work, ['remote', 'add', 'origin', resolve(root, 'remote.git')]);
  git(work, ['push', 'origin', 'HEAD:refs/heads/dev']);
  const plan = (sourceArgs) => JSON.parse(execFileSync(process.execPath, [
    pipelineCli, 'release', '--confirm', 'release dev to main',
    '--repository', 'happier-dev/happier',
    '--deploy-environment', 'production', '--dry-run', '--json',
    '--operation-id', 'rel_pinned_candidate', '--release-notes-id', '2026-10-08.1', ...sourceArgs,
  ], { cwd: work, env: { ...process.env, HAPPIER_PIPELINE_REPO_ROOT: work }, encoding: 'utf8' }));
  assert.equal(plan(['--source-sha', candidate]).authorizedPromotionSourceSha, candidate);
  assert.equal(plan([]).authorizedPromotionSourceSha, tip);
  git(work, ['commit', '--allow-empty', '-m', 'another merge']);
  git(work, ['push', 'origin', 'HEAD:refs/heads/dev']);
  assert.equal(plan(['--source-sha', candidate]).authorizedPromotionSourceSha, candidate);
});

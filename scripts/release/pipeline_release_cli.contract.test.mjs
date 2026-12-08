import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createReleaseCliDryRunEnv, RELEASE_CLI_DRY_RUN_TIMEOUT_MS } from './releaseCliDryRunTestkit.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

test('pipeline CLI release dry-run reports hosted deploy inputs without predicting deploy jobs', async () => {
  const stub = createReleaseCliDryRunEnv();
  try {
    const out = execFileSync(
      process.execPath,
      [
        resolve(repoRoot, 'scripts', 'pipeline', 'run.mjs'),
        'release',
        '--confirm',
        'release dev to main',
        '--deploy-environment',
        'production',
        '--deploy-targets',
        'server',
        '--force-deploy',
        'true',
        '--repository',
        'happier-dev/happier',
        '--release-notes-id',
        'test-release',
        '--dry-run',
      ],
      {
        cwd: repoRoot,
        env: {
          ...stub.env,
          DEPLOY_WEBHOOK_URL: 'https://ci.example.com/api/deploy',
          CF_WEBHOOK_DEPLOY_CLIENT_ID: 'cf-id',
          CF_WEBHOOK_DEPLOY_CLIENT_SECRET: 'cf-secret',
          HAPPIER_SERVER_API_DEPLOY_WEBHOOKS: 'server-api',
          HAPPIER_SERVER_WORKER_DEPLOY_WEBHOOKS: 'server-worker',
          GH_TOKEN: '',
          GH_REPO: '',
          GITHUB_REPOSITORY: '',
        },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: RELEASE_CLI_DRY_RUN_TIMEOUT_MS,
      },
    );

    assert.match(out, /\[pipeline\] release: environment=production confirm=release dev to main/);
    assert.match(out, /\[pipeline\] dry-run: hosted dispatch inputs/);
    assert.match(out, /- deploy_targets: server/);
    assert.match(out, /- release_profile: stable/);
    assert.match(out, /- checks_profile: full/);
    assert.match(out, /- force_deploy: true/);
    assert.doesNotMatch(out, /runDeployServer|runPublish/);
  } finally {
    stub.cleanup();
  }
});

test('release planning rejects unknown validation suites before emitting transport', () => {
  const stub = createReleaseCliDryRunEnv();
  const plan = (suite) => spawnSync(process.execPath, [resolve(repoRoot, 'scripts', 'pipeline', 'run.mjs'), 'release',
    '--confirm', 'release dev to main', '--repository', 'happier-dev/happier', '--deploy-environment', 'production',
    '--release-notes-id', 'test-release', '--operation-id', 'rel_suite_validation', '--attempt-id', 'attempt_1',
    '--include-validation-suites', suite, '--dry-run', '--json'], {
    cwd: repoRoot, env: stub.env, encoding: 'utf8', timeout: RELEASE_CLI_DRY_RUN_TIMEOUT_MS,
  });
  try {
    assert.equal(plan('installers-smoke').status, 0);
    const unknown = plan('no-such-suite');
    assert.notEqual(unknown.status, 0);
    assert.equal(unknown.stdout.trim(), '');
  } finally {
    stub.cleanup?.();
  }
});

// Owner decision (2026-12-06): preview plumbing remains, but receives no updates.
test('retired preview targets refuse publication without emitting a plan or dispatching', () => {
  const stub = createReleaseCliDryRunEnv(process.env, { captureWorkflowDispatch: true });
  try {
    for (const [environment, confirm] of [
      ['preview', 'release dev to preview'],
      ['preview-and-production', 'release dev to preview and main'],
    ]) {
      for (const dryRun of [false, true]) {
        const result = spawnSync(process.execPath, [resolve(repoRoot, 'scripts/pipeline/run.mjs'), 'release',
          '--confirm', confirm, '--repository', 'happier-dev/happier', '--deploy-environment', environment,
          '--release-notes-id', 'retired-preview', ...(dryRun ? ['--dry-run', '--json'] : [])], {
          cwd: repoRoot, env: stub.env, encoding: 'utf8',
        });
        assert.equal(result.status, 1);
        assert.equal(result.stdout, '');
        assert.equal(existsSync(stub.workflowDispatchArgsPath), false);
      }
    }
  } finally { stub.cleanup(); }
});

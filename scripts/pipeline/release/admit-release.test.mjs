import test from 'node:test';
import assert from 'node:assert/strict';

import { admitRelease } from './admit-release.mjs';
import { validateReleaseDispatchFromEnvironment } from './validate-release-dispatch.mjs';
import { DEFAULT_RELEASE_CI_LANES } from './verify-existing-ci.mjs';

const base = {
  sourceSha: 'a'.repeat(40),
  validatedSourceSha: 'a'.repeat(40),
  ciGateResult: 'success',
  checksProfile: 'fast',
  environment: 'dev',
  publishServerRuntimeNeeded: true,
  publishCliBinariesNeeded: true,
  publishStack: false,
  sourceChecksWaived: false,
  risks: { mysqlContract: false, platformServices: false, trustRoots: false },
  gates: { mysql: 'skipped', platform: 'skipped', trustRoots: 'skipped' },
};

test('refuses a release environment outside dev, alpha and production', () => {
  for (const environment of ['preview', 'staging', '']) {
    assert.throws(() => admitRelease({ ...base, environment }), /release environment/i);
  }
  for (const environment of ['dev', 'alpha']) {
    assert.deepEqual(admitRelease({ ...base, environment }), { admitted: true });
  }
  assert.deepEqual(admitRelease({ ...base, environment: 'production', checksProfile: 'full' }), { admitted: true });
});

test('admits a dev release when no heavy risk gate applies', () => {
  assert.deepEqual(admitRelease(base), { admitted: true });
});

test('requires platform evidence when a stack artifact changes the self-host runtime', () => {
  assert.throws(() => admitRelease({
    ...base,
    publishServerRuntimeNeeded: false,
    publishCliBinariesNeeded: false,
    publishStack: true,
    risks: { ...base.risks, platformServices: true },
    gates: { ...base.gates, platform: 'skipped' },
  }), /platform gates/);
});

test('an explicit source-CI waiver also waives source-only MySQL and platform gates but not artifact trust', () => {
  assert.deepEqual(admitRelease({
    ...base,
    sourceChecksWaived: true,
    risks: { mysqlContract: true, platformServices: true, trustRoots: false },
  }), { admitted: true });

  assert.throws(() => admitRelease({
    ...base,
    sourceChecksWaived: true,
    risks: { mysqlContract: true, platformServices: true, trustRoots: true },
  }), /trust validation/);
});

test('requires full checks for production and successful selected risk gates', () => {
  assert.throws(() => admitRelease({ ...base, environment: 'production' }), /checks_profile=full/);
  assert.throws(() => admitRelease({
    ...base,
    risks: { ...base.risks, mysqlContract: true },
    gates: { ...base.gates, mysql: 'failure' },
  }), /MySQL gate/);
  assert.throws(() => admitRelease({
    ...base,
    risks: { ...base.risks, trustRoots: true },
    gates: { ...base.gates, trustRoots: 'skipped' },
  }), /trust validation/);
});


test('channel admission binds successful shared source evidence to its exact planned source', () => {
  const sourceSha = 'a'.repeat(40);
  const shared = { sourceSha, validatedSourceSha: sourceSha, ciGateResult: 'success' };
  assert.deepEqual(admitRelease({ ...base, ...shared }), { admitted: true });
  assert.throws(() => admitRelease({ ...base, ...shared, validatedSourceSha: 'b'.repeat(40) }), /source/i);
  assert.throws(() => admitRelease({ ...base, ...shared, ciGateResult: 'failure' }), /CI/i);
});

test('channel admission refuses missing planned source even when source CI is waived', () => {
  for (const missingSource of [undefined, '']) {
    assert.throws(() => admitRelease({ ...base, sourceSha: missingSource }), /source/i);
  }
});

test('local control refuses a dirty checkout or committed bytes unavailable on an admitted remote branch', async (t) => {
  const { assertLocalReleaseControl, assertPushedReleaseControl } = await import('./admit-release.mjs');
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync, rmSync, unlinkSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const repoRoot = mkdtempSync(join(tmpdir(), 'release-control-'));
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
  git('init', '--quiet', '--initial-branch=work');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '--quiet', '--allow-empty', '-m', 'published control');
  const published = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/heads/dev', published);
  git('remote', 'add', 'origin', repoRoot);
  assert.equal(assertLocalReleaseControl({ repoRoot, controlSha: published }), published);
  writeFileSync(join(repoRoot, 'dirty'), 'uncommitted');
  assert.throws(() => assertLocalReleaseControl({ repoRoot, controlSha: published }), /dirty/u);
  unlinkSync(join(repoRoot, 'dirty'));
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '--quiet', '--allow-empty', '-m', 'unpublished control');
  const unpushed = git('rev-parse', 'HEAD');
  assert.throws(() => assertLocalReleaseControl({ repoRoot, controlSha: unpushed }), /reachable/u);
  assert.throws(() => assertLocalReleaseControl({ repoRoot, controlSha: published }), /control SHA/u);
  assert.throws(() => assertPushedReleaseControl({ repoRoot, controlSha: unpushed }), /reachable/u);
  git('update-ref', 'refs/heads/dev', unpushed);
  assert.equal(assertPushedReleaseControl({ repoRoot, controlSha: published }), published);
});

test('a valid approved intent cannot admit different local control or source bytes', async () => {
  const operationId = 'rel_bad_binding';
  const approvedIntent = {
    kind: 'happier.release-dispatch-plan.v3', schemaVersion: 3,
    hostedDispatch: { repository: 'happier-dev/happier', inputs: {
      environment: 'production', validation_profile: 'stable', confirm: 'release dev to main',
      authorized_promotion_source_sha: 'a'.repeat(40), workflow_control_sha: 'b'.repeat(40),
      ci_run_id: '23', hmaint_operation_id: operationId, hmaint_attempt_id: 'attempt_1',
      release_notes_id: '2026-12-14',
    } },
  };
  await assert.rejects(admitRelease({
    entry: 'local', repository: 'happier-dev/happier', environment: 'production', profile: 'stable', operationId,
    sourceSha: 'c'.repeat(40), controlSha: 'b'.repeat(40), ciRunId: '23',
    dispatch: { confirm: 'release dev to main', releaseNotesId: '2026-12-14' },
    approvedIntent, dispatchPlan: structuredClone(approvedIntent),
  }), /approved release.*binding/iu);
});

test('stable resume admits exact immutable versions already on main without waiving fresh version checks', async (t) => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { dirname, join } = await import('node:path');
  const repoRoot = mkdtempSync(join(tmpdir(), 'stable-resume-'));
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', ...args],
    { cwd: repoRoot, encoding: 'utf8' }).trim();
  git('init', '-qb', 'main');
  for (const path of ['apps/ui/package.json', 'apps/cli/package.json', 'apps/stack/package.json', 'packages/relay-server/package.json']) {
    const file = join(repoRoot, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '{"version":"1.2.3"}');
  }
  git('add', 'apps', 'packages');
  git('commit', '-qm', 'already promoted');
  git('remote', 'add', 'origin', repoRoot);
  const sourceSha = git('rev-parse', 'HEAD');
  const repository = 'happier-dev/happier';
  const classifiers = ['ui', 'server', 'cli', 'stack', 'ui_e2e', 'server_db_contract', 'release_contracts',
    'installers_smoke', 'binary_smoke', 'cli_daemon_e2e', 'e2e_core', 'typecheck'];
  const run = { id: 21, head_sha: sourceSha, head_branch: 'dev', head_repository: { full_name: repository },
    path: '.github/workflows/tests.yml', event: 'push', status: 'completed', conclusion: 'success' };
  const summary = { schemaVersion: 1, runId: '21', sourceSha, failures: [], lanes: [
    ...DEFAULT_RELEASE_CI_LANES.map((id) => ({ id, result: 'success', ...(id === 'ci_plan' && {
      outputs: Object.fromEntries(classifiers.map((name) => [`run_${name}`, 'false'])),
    }) })),
  ] };
  writeFileSync(join(repoRoot, 'gh'), `#!/usr/bin/env node
if (process.argv[2] === 'api') console.log(JSON.stringify(${JSON.stringify(run)}));
else if (process.argv[2] === 'run' && process.argv[3] === 'download') {
  require('node:fs').writeFileSync(require('node:path').join(process.argv.at(-1), 'ci-summary.json'), JSON.stringify(${JSON.stringify(summary)}));
} else process.exit(91);
`, { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${repoRoot}:${oldPath}`;
  t.after(() => { process.env.PATH = oldPath; });
  git('branch', 'dev');
  const dispatch = validateReleaseDispatchFromEnvironment({
    ENVIRONMENT: 'production', VALIDATION_PROFILE: 'stable', CONFIRM: 'release dev to main',
    DEPLOY_TARGETS: 'cli,stack,server_runner', AUTHORIZED_PROMOTION_SOURCE_SHA: sourceSha, RELEASE_NOTES_ID: 'fixture',
  });
  const input = { repoRoot, repository, environment: 'production', sourceSha, profile: 'stable',
    entry: 'hosted', ciRunId: '21', dispatch,
    sourceValidation: { validatedSourceSha: sourceSha, sourceContractsResult: 'success' } };
  await assert.rejects(admitRelease(input), /without a version change/u);
  const { bumpPlan } = await admitRelease({ ...input, resumeVersions: { cli: '1.2.3', stack: '1.2.3', server: '1.2.3' } });
  assert.equal(bumpPlan.publish_cli, true);
  assert.equal(bumpPlan.publish_stack, true);
  assert.equal(bumpPlan.publish_server_runtime_needed, true);
});

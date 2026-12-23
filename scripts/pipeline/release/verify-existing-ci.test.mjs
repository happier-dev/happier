import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { DEFAULT_RELEASE_CI_LANES, readClassifierLaneGroups, requiredReleaseCiLanes, validateCiLaneSummary, validateCanonicalCiRun } from './verify-existing-ci.mjs';

const sha = 'a'.repeat(40);
const expected = {
  repository: 'happier-dev/happier',
  sourceSha: sha,
  sourceBranch: 'dev',
  runId: '42',
};

test('default release admission requires the complete fast source CI set', () => {
  assert.deepEqual(DEFAULT_RELEASE_CI_LANES, [
    'ci_plan', 'trusted_ref_guard',
    'ui-unit', 'ui-integration', 'ui', 'shared-packages-unit',
    'server', 'cli', 'stack', 'typecheck', 'e2e-core',
  ]);
});

test('hotfix admission rejects successful push summaries missing any minimum core execution', () => {
  const core = ['typecheck', 'e2e-core', 'ui-e2e', 'release-contracts'];
  const outputs = Object.fromEntries(Object.keys(readClassifierLaneGroups()).map(key => [key, 'false']));
  const summary = {
    schemaVersion: 1, runId: expected.runId, sourceSha: sha, failures: [],
    lanes: ['ci_plan', 'trusted_ref_guard', ...core].map(id => ({
      id, result: 'success', outputs: id === 'ci_plan' ? outputs : {},
    })),
  };
  const hotfix = { ...expected, requiredLanes: requiredReleaseCiLanes('hotfix') };
  assert.doesNotThrow(() => validateCiLaneSummary(summary, hotfix));
  for (const missing of core) {
    const lanes = summary.lanes.map(lane => lane.id === missing ? { ...lane, result: 'skipped' } : lane);
    assert.throws(() => validateCiLaneSummary({ ...summary, lanes }, hotfix), new RegExp(missing));
  }
});

test('admits only the explicitly named successful canonical push CI run', () => {
  assert.doesNotThrow(() => validateCanonicalCiRun({
    id: 42,
    path: '.github/workflows/tests.yml',
    head_sha: sha,
    head_branch: 'dev',
    event: 'push',
    status: 'completed',
    conclusion: 'success',
    head_repository: { full_name: 'happier-dev/happier' },
  }, expected));

  for (const run of [
    { id: 43, path: '.github/workflows/tests.yml', head_sha: sha, head_branch: 'dev', event: 'push', status: 'completed', conclusion: 'success', head_repository: { full_name: 'happier-dev/happier' } },
    { id: 42, path: '.github/workflows/other.yml', head_sha: sha, head_branch: 'dev', event: 'push', status: 'completed', conclusion: 'success', head_repository: { full_name: 'happier-dev/happier' } },
    { id: 42, path: '.github/workflows/tests.yml', head_sha: sha, head_branch: 'dev', event: 'push', status: 'completed', conclusion: 'failure', head_repository: { full_name: 'happier-dev/happier' } },
  ]) {
    assert.throws(() => validateCanonicalCiRun(run, expected), /not a successful canonical push CI/);
  }
});

test('reuses canonical exact-SHA CI evidence only forward through the public promotion chain', () => {
  const run = {
    id: 42,
    path: '.github/workflows/tests.yml',
    head_sha: sha,
    head_branch: 'dev',
    event: 'push',
    status: 'completed',
    conclusion: 'success',
    head_repository: { full_name: 'happier-dev/happier' },
  };

  assert.doesNotThrow(() => validateCanonicalCiRun(run, { ...expected, sourceBranch: 'preview' }));
  assert.doesNotThrow(() => validateCanonicalCiRun(run, { ...expected, sourceBranch: 'main' }));
  assert.doesNotThrow(() => validateCanonicalCiRun({ ...run, head_branch: 'preview' }, { ...expected, sourceBranch: 'main' }));

  assert.throws(
    () => validateCanonicalCiRun({ ...run, head_branch: 'preview' }, expected),
    /not a successful canonical push CI/,
  );
  assert.throws(
    () => validateCanonicalCiRun({ ...run, head_branch: 'main' }, { ...expected, sourceBranch: 'preview' }),
    /not a successful canonical push CI/,
  );
  assert.throws(
    () => validateCanonicalCiRun({ ...run, head_branch: 'feature/release' }, { ...expected, sourceBranch: 'main' }),
    /not a successful canonical push CI/,
  );
});

test('rejects noncanonical workflow paths', () => {
  assert.throws(() => validateCanonicalCiRun({
    id: 42,
    path: '.github/workflows/tests-dispatch.yml',
    head_sha: sha,
    head_branch: 'dev',
    event: 'push',
    status: 'completed',
    conclusion: 'success',
    head_repository: { full_name: 'happier-dev/happier' },
  }, expected), /not a successful canonical push CI/);
});

test('validates the CI lane attestation and required release lanes', () => {
  const summary = {
    schemaVersion: 1,
    runId: '42',
    sourceSha: sha,
    workflow: 'CI — Tests',
    lanes: [
      { id: 'typecheck', result: 'success', conclusion: null, outputs: {} },
      { id: 'server', result: 'success', conclusion: null, outputs: {} },
      { id: 'stress', result: 'skipped', conclusion: null, outputs: {} },
    ],
    failures: [],
  };
  assert.deepEqual(
    validateCiLaneSummary(summary, { runId: '42', sourceSha: sha, requiredLanes: ['typecheck', 'server'] }),
    summary,
  );
});

test('rejects a path-selected docs-only summary as whole-source release evidence', () => {
  const classifierOutputs = Object.fromEntries(Object.keys({
    run_ui: 0,
    run_server: 0,
    run_cli: 0,
    run_stack: 0,
    run_ui_e2e: 0,
    run_server_db_contract: 0,
    run_release_contracts: 0,
    run_installers_smoke: 0,
    run_binary_smoke: 0,
    run_cli_daemon_e2e: 0,
    run_e2e_core: 0,
    run_typecheck: 0,
  }).map((key) => [key, 'false']));
  const summary = {
    schemaVersion: 1,
    runId: '42',
    sourceSha: sha,
    workflow: 'CI — Tests',
    lanes: [
      { id: 'ci_plan', result: 'success', conclusion: null, outputs: classifierOutputs },
      { id: 'trusted_ref_guard', result: 'success', conclusion: null, outputs: {} },
    ],
    failures: [],
  };
  assert.throws(
    () => validateCiLaneSummary(summary, { runId: '42', sourceSha: sha, requiredLanes: [...DEFAULT_RELEASE_CI_LANES] }),
    /required lane ui-unit did not succeed/,
  );

  const notesSummary = structuredClone(summary);
  Object.assign(notesSummary.lanes[0].outputs, { notes_only: 'true', notes_base_sha: 'b'.repeat(40), notes_base_run_id: '41' });
  assert.throws(() => validateCiLaneSummary(notesSummary, { runId: '42', sourceSha: sha, requiredLanes: [...DEFAULT_RELEASE_CI_LANES] }), /build-smoke/);
  notesSummary.lanes.push({ id: 'build-smoke', result: 'success', conclusion: null, outputs: {} });
  Object.assign(notesSummary.lanes[0].outputs, { run_build_smoke: 'true' });
  assert.doesNotThrow(() => validateCiLaneSummary(notesSummary, { runId: '42', sourceSha: sha, requiredLanes: [...DEFAULT_RELEASE_CI_LANES] }));
  for (const result of ['skipped', 'failure']) {
    const invalid = structuredClone(notesSummary);
    invalid.lanes.find((lane) => lane.id === 'build-smoke').result = result;
    assert.throws(() => validateCiLaneSummary(invalid, { runId: '42', sourceSha: sha, requiredLanes: [...DEFAULT_RELEASE_CI_LANES] }), /build-smoke/);
  }
  assert.throws(() => validateCiLaneSummary(notesSummary, { runId: '42', sourceSha: sha, requiredLanes: [...DEFAULT_RELEASE_CI_LANES], allowNotesOnly: false }), /required lane ui-unit/);
  assert.throws(() => validateCiLaneSummary(notesSummary, { runId: '42', sourceSha: sha, requiredLanes: ['cli'] }), /required lane cli/);
  for (const invalid of [{ notes_base_sha: sha }, { notes_base_sha: '' }, { notes_base_run_id: '0' }, { notes_base_run_id: '42' }, { run_cli: 'true' }]) {
    const changed = structuredClone(notesSummary);
    Object.assign(changed.lanes[0].outputs, invalid);
    assert.throws(() => validateCiLaneSummary(changed, { runId: '42', sourceSha: sha, requiredLanes: [...DEFAULT_RELEASE_CI_LANES] }));
  }
});

test('rejects CI evidence whose classifier-selected lane is not successful', () => {
  const classifierOutputs = Object.fromEntries([
    'run_ui', 'run_server', 'run_cli', 'run_stack', 'run_ui_e2e', 'run_server_db_contract',
    'run_release_contracts', 'run_installers_smoke', 'run_binary_smoke', 'run_cli_daemon_e2e',
    'run_e2e_core', 'run_typecheck', 'run_mobile_native',
  ].map((key) => [key, key === 'run_server' ? 'true' : 'false']));
  const summary = {
    schemaVersion: 1,
    runId: '42',
    sourceSha: sha,
    workflow: 'CI — Tests',
    lanes: [
      { id: 'ci_plan', result: 'success', conclusion: null, outputs: classifierOutputs },
      { id: 'trusted_ref_guard', result: 'success', conclusion: null, outputs: {} },
      { id: 'server', result: 'skipped', conclusion: null, outputs: {} },
      { id: 'pre-release-mobile-native', result: 'skipped', conclusion: null, outputs: {} },
    ],
    failures: [],
  };
  const verify = () => validateCiLaneSummary(summary, { runId: '42', sourceSha: sha, requiredLanes: ['ci_plan', 'trusted_ref_guard'] });
  assert.throws(
    verify,
    /classifier-selected lane server did not succeed/,
  );
  summary.lanes.find(({ id }) => id === 'server').result = 'success';
  assert.doesNotThrow(verify);
  classifierOutputs.run_mobile_native = 'true';
  assert.throws(verify, /classifier-selected lane pre-release-mobile-native did not succeed/);
});

test('rejects mismatched, failed, malformed, or skipped required CI evidence', () => {
  const base = {
    schemaVersion: 1,
    runId: '42',
    sourceSha: sha,
    workflow: 'CI — Tests',
    lanes: [{ id: 'typecheck', result: 'success', conclusion: null, outputs: {} }],
    failures: [],
  };
  for (const [summary, pattern] of [
    [{ ...base, schemaVersion: 2 }, /schema version/],
    [{ ...base, runId: '41' }, /run ID/],
    [{ ...base, sourceSha: 'b'.repeat(40) }, /source SHA/],
    [{ ...base, failures: [{ id: 'server', result: 'failure' }] }, /reports failed lanes/],
    [{ ...base, lanes: [{ id: 'typecheck', result: 'skipped' }] }, /required lane typecheck/],
    [{ ...base, lanes: [] }, /required lane typecheck/],
  ]) {
    assert.throws(() => validateCiLaneSummary(summary, { runId: '42', sourceSha: sha, requiredLanes: ['typecheck'] }), pattern);
  }
});

test('requires an explicit run ID and the machine-readable summary artifact', () => {
  const source = readFileSync(new URL('./verify-existing-ci.mjs', import.meta.url), 'utf8');
  assert.match(source, /--run-id is required/);
  assert.match(source, /ci-lane-summary/);
  assert.doesNotMatch(source, /actions\/workflows\/.+\/runs\?/s, 'admission must not scan workflow runs');
});


test('hotfix admits only canonical exact-SHA push CI from a prepared hotfix branch', () => {
  const run = { id: 42, path: '.github/workflows/tests.yml', head_sha: sha, head_branch: 'hotfix/0.2.28', event: 'push', status: 'completed', conclusion: 'success', head_repository: { full_name: expected.repository } };
  assert.doesNotThrow(() => validateCanonicalCiRun(run, { ...expected, sourceProfile: 'hotfix' }));
  assert.throws(() => validateCanonicalCiRun(run, expected));
  for (const invalid of [{ head_branch: 'feature/fix' }, { event: 'pull_request' }, { head_sha: 'b'.repeat(40) }, { path: '.github/workflows/other.yml' }, { head_repository: { full_name: 'fork/happier' } }]) {
    assert.throws(() => validateCanonicalCiRun({ ...run, ...invalid }, { ...expected, sourceProfile: 'hotfix' }));
  }
});

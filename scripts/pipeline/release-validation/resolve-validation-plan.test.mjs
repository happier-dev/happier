import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveReleaseValidationPlan } from './resolve-validation-plan.mjs';
import * as validation from './resolve-validation-plan.mjs';

test('desktop build gate selects only production candidates and uses the immutable CLI source', () => {
  const gate = (overrides = {}) => validation.resolveReleaseValidationSuiteGate({
    suiteId: 'desktop-setup', hasDesktopCandidate: true, candidateCliVersion: '0.3.0',
    candidateChannel: 'production', ...overrides,
  });
  assert.deepEqual(gate(), { run: 'true', skip_reason: '', timeout_minutes: '20', cli_source: 'published-tag', cli_ref: 'cli-v0.3.0' });
  assert.equal(gate({ candidateCliVersion: '' }).cli_ref, 'stable');
  for (const candidateChannel of ['alpha', 'preview', 'dev']) {
    assert.equal(gate({ candidateChannel }).run, 'false');
    assert.match(gate({ candidateChannel }).skip_reason, /predecessor/);
  }
  assert.equal(gate({ hasDesktopCandidate: false }).skip_reason, 'no desktop candidate');
});

test('validation plan keeps fast evidence and selects heavy suites only from changed seams', () => {
  assert.deepEqual(resolveReleaseValidationPlan({
    profileId: 'integrated',
    hasCliCandidate: true,
    hasServerCandidate: true,
    hasPublishedRelayPredecessor: true,
    risks: { cliUpgrade: false, sessionContinuity: false, relayUpgrade: false },
  }), {
    run_installers_smoke: 'false',
    run_artifact_verify: 'true',
    run_binary_smoke: 'true',
    run_cli_update_continuity: 'false',
    run_daemon_continuity: 'false',
    run_session_continuity: 'false',
    run_release_assets_docker: 'false',
    run_self_host_systemd: 'false',
    run_self_host_launchd: 'false',
    run_self_host_schtasks: 'false',
    run_self_host_daemon: 'false',
    waivedSuiteIds: [],
  });

  const affected = resolveReleaseValidationPlan({
    profileId: 'stable',
    hasCliCandidate: true,
    hasServerCandidate: true,
    hasPublishedRelayPredecessor: true,
    risks: { cliUpgrade: true, sessionContinuity: true, relayUpgrade: true },
  });
  assert.equal(affected.run_cli_update_continuity, 'true');
  assert.equal(affected.run_session_continuity, 'true');
  assert.equal(affected.run_release_assets_docker, 'true');
});

test('validation plan treats risk classification as defaults that an authorized release packet may refine', () => {
  const result = resolveReleaseValidationPlan({
    profileId: 'stable',
    hasCliCandidate: true,
    hasServerCandidate: true,
    hasPublishedRelayPredecessor: true,
    risks: { cliUpgrade: true, sessionContinuity: true, relayUpgrade: true },
    includeSuiteIds: ['installers-smoke'],
    waiveSuiteIds: ['docker-release-assets'],
  });
  assert.equal(result.run_installers_smoke, 'true');
  assert.equal(result.run_cli_update_continuity, 'true');
  assert.equal(result.run_release_assets_docker, 'false');
  assert.deepEqual(result.waivedSuiteIds, ['docker-release-assets']);
});

test('validation plan rejects unknown and intrinsically fast suite waivers', () => {
  const common = {
    profileId: 'integrated',
    hasCliCandidate: true,
    hasServerCandidate: false,
    hasPublishedRelayPredecessor: false,
    risks: { cliUpgrade: false, sessionContinuity: false, relayUpgrade: false },
  };
  assert.throws(() => resolveReleaseValidationPlan({ ...common, waiveSuiteIds: ['unknown'] }), /Unknown release validation suite/);
  for (const suiteId of ['artifact-verify', 'installers-smoke']) {
    assert.throws(() => resolveReleaseValidationPlan({ ...common, waiveSuiteIds: [suiteId] }), /cannot be waived/);
  }
});

test('matching admitted source Binary Smoke replaces only the general source-built suite', () => {
  const input = { profileId: 'integrated', hasCliCandidate: true, hasServerCandidate: true,
    hasPublishedRelayPredecessor: false, risks: { cliUpgrade: false, sessionContinuity: false, relayUpgrade: false } };
  assert.equal(resolveReleaseValidationPlan(input).run_binary_smoke, 'true');
  const reused = resolveReleaseValidationPlan({ ...input, sourceBinarySmokeValidated: true });
  assert.equal(reused.run_binary_smoke, 'false');
  assert.equal(reused.run_artifact_verify, 'true');
});

test('one suite union preserves each product verdict when a sibling artifact or suite fails', () => {
  assert.equal(typeof validation.resolveReleaseValidationProductResults, 'function');
  const input = {
    plan: { profileId: 'integrated', hasPublishedRelayPredecessor: true,
      risks: { cliUpgrade: true, sessionContinuity: true, relayUpgrade: true } },
    candidateResults: { cli: 'true', stack: 'true', server: 'true', runner: 'true', ui_web: 'true' },
    suiteResults: { run_binary_smoke: true, run_cli_update_continuity: false,
      run_session_continuity: true, run_release_assets_docker: true },
  };
  assert.deepEqual(validation.resolveReleaseValidationProductResults(input),
    { cli: false, stack: true, server: true, runner: true, ui_web: true });
  input.suiteResults.run_cli_update_continuity = true;
  input.candidateResults.server = 'false';
  assert.deepEqual(validation.resolveReleaseValidationProductResults(input),
    { cli: true, stack: true, server: false, runner: true, ui_web: true });
  delete input.suiteResults.run_binary_smoke;
  assert.equal(validation.resolveReleaseValidationProductResults(input).cli, false, 'missing selected evidence fails closed');
});

test('admitted immutable proof reuses only the exact product version and leaves new products to verification', () => {
  const resolved = validation.resolveReleaseVerificationReuse({
    versions: { cli: '0.3.0-preview.73', server: '0.3.0-preview.74', stack: '', runner: '', ui_web: '' },
    admittedVersions: { cli: '0.3.0-preview.73', server: '0.3.0-preview.70' },
  });
  assert.deepEqual(resolved, { cli: true, server: false, stack: false, runner: false, ui_web: false });
  const products = validation.resolveReleaseValidationProductResults({
    plan: { profileId: 'integrated', hasPublishedRelayPredecessor: true,
      risks: { cliUpgrade: true, sessionContinuity: true, relayUpgrade: true } },
    candidateResults: { cli: 'false', server: 'true' }, suiteResults: {}, reusedProducts: resolved,
  });
  assert.deepEqual(products, { cli: true, server: false });
});

test('stable and hotfix require installers for a CLI candidate while alpha can include the suite', () => {
  for (const policy of [
    { profileId: 'stable' },
    { profileId: 'hotfix' },
    { profileId: 'integrated', includeSuiteIds: ['installers-smoke'] },
  ]) {
    const plan = { ...policy, hasPublishedRelayPredecessor: false, sourceBinarySmokeValidated: true,
      risks: { cliUpgrade: false, sessionContinuity: false, relayUpgrade: false } };
    assert.equal(resolveReleaseValidationPlan({ ...plan, hasCliCandidate: true, hasServerCandidate: false }).run_installers_smoke, 'true');
    assert.equal(resolveReleaseValidationPlan({ ...plan, hasCliCandidate: false, hasServerCandidate: true }).run_installers_smoke, 'false');
    const candidateResults = { cli: 'true', server: 'true' };
    for (const suiteResults of [{}, { run_installers_smoke: false }, { run_installers_smoke: true }]) {
      assert.deepEqual(validation.resolveReleaseValidationProductResults({ plan, candidateResults, suiteResults }),
        { cli: suiteResults.run_installers_smoke === true, server: true });
    }
  }
});

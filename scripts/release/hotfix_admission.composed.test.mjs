import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { validateReleaseDispatch } from '../pipeline/release/validate-release-dispatch.mjs';
import { buildReleaseChangeAnalysis, resolveHotfixReleasePlan } from '../pipeline/release/analyze-release-change.mjs';
import { validateCanonicalCiRun } from '../pipeline/release/verify-existing-ci.mjs';
import { resolveReleaseValidationPlan } from '../pipeline/release-validation/resolve-validation-plan.mjs';
import { projectSourceSuiteReuse } from '../pipeline/release/source-suite-evidence.mjs';
import { evaluate } from './releaseConditionsTestkit.mjs';

const workflow = async name => parse(await readFile(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8'));

test('server schema and OTA hotfixes traverse dispatch, canonical CI, missing seam execution and selected artifact planning', async t => {
  const sourceSha = 'a'.repeat(40);
  const ci = await workflow('tests.yml');
  const source = await workflow('release-source-validation.yml');
  const scratch = await mkdtemp(join(tmpdir(), 'hotfix-admission-'));
  t.after(() => rm(scratch, {recursive: true, force: true}));
  for (const fixture of [
    {target: 'server', paths: ['apps/server/prisma/schema.prisma'], action: 'none'},
    {target: 'ui', paths: ['apps/ui/sources/components/Session.tsx'], action: 'ota'},
  ]) {
    const dispatch = validateReleaseDispatch({
      authorizedPromotionSourceSha: sourceSha, operationId: 'rel_release01', attemptId: 'attempt_1',
      releaseNotesId: '2026.12.09-hotfix', bump: 'none', confirm: 'release dev to main',
      deployTargets: fixture.target, uiExpoAction: fixture.action, desktopMode: 'none', environment: 'production',
      dryRun: false, eventName: 'workflow_dispatch', refName: 'dev', validationProfile: 'hotfix', hotfixBaseRef: 'server-v0.2.0',
    });
    const analysis = buildReleaseChangeAnalysis({base: dispatch.baseRef, head: dispatch.sourceRef, releaseChannel: 'stable',
      paths: fixture.paths, profileId: 'hotfix', nativeRuntime: {storeBuildRequired: false},
      hasCliCandidate: false, hasServerCandidate: fixture.target === 'server', hasPublishedRelayPredecessor: true});
    const run = {id: 123, path: '.github/workflows/tests.yml', head_sha: sourceSha, head_branch: `hotfix/${fixture.target}`,
      event: 'push', head_repository: {full_name: 'happier-dev/happier'}, status: 'completed', conclusion: 'success'};
    validateCanonicalCiRun(run, {repository: 'happier-dev/happier', sourceSha, sourceBranch: dispatch.sourceBranch, runId: '123', sourceProfile: 'hotfix'});
    const expected = {sourceSha, runId: '123', profile: 'hotfix'};
    const summary = {schemaVersion: 1, runId: '123', sourceSha, failures: [], lanes: [
      {id: 'release-contracts', result: 'success', outputs: {...ci.jobs['release-contracts'].outputs, source_sha: sourceSha}},
      ...(fixture.target === 'server' ? [{id: 'binary-smoke', result: 'success', outputs: {...ci.jobs['binary-smoke'].outputs, source_sha: sourceSha}}] : []),
    ]};
    const proof = projectSourceSuiteReuse(summary, expected);
    assert.equal(proof.source_contracts_production, 'success');
    assert.throws(() => projectSourceSuiteReuse({...summary, sourceSha: 'b'.repeat(40)}, expected), /Hotfix.*release-contracts/);
    const flags = {mysql: analysis.risks.mysqlContract, platform: analysis.risks.platformServices, trust_roots: analysis.risks.trustRoots};
    const needs = {source_plan: {result: 'success', outputs: Object.fromEntries(Object.entries(flags).map(([id, value]) => [`run_${id}`, String(value)]))}, ci: {result: 'success', outputs: proof}};
    const results = {};
    for (const [id, required] of Object.entries(flags)) {
      const selected = evaluate(source.jobs[id].if, {validation_profile: 'hotfix', dry_run: false, waive_ci: false}, needs);
      assert.equal(selected, required, `${fixture.target}:${id}`);
      // GitHub's completed source-suite job is the external execution boundary.
      results[id] = selected ? 'success' : 'skipped';
    }
    const project = source.jobs.results.steps.find(step => step.id === 'evidence');
    const output = join(scratch, fixture.target);
    const projected = spawnSync('bash', ['-c', project.run], {encoding: 'utf8', env: {...process.env,
      SOURCE_PROFILE: 'hotfix', SOURCE_PLAN_RESULT: 'success', SOURCE_SHA: sourceSha, CI_RESULT: 'success', DRY_RUN: 'false', WAIVE_CI: 'false',
      SOURCE_CONTRACTS_RESULT: 'skipped', RUN_MYSQL: String(flags.mysql), RUN_PLATFORM: String(flags.platform), RUN_TRUST_ROOTS: String(flags.trust_roots),
      MYSQL_RESULT: results.mysql, PLATFORM_RESULT: results.platform, TRUST_ROOTS_RESULT: results.trust_roots,
      CI_MYSQL_RESULT: proof.mysql_result, CI_PLATFORM_RESULT: proof.platform_result, CI_TRUST_ROOTS_RESULT: proof.trust_roots_result,
      GITHUB_OUTPUT: output}});
    assert.equal(projected.status, 0, `${fixture.target}: ${projected.stderr}`);
    assert.match(await readFile(output, 'utf8'), /^ci_result=success$/m);
    const plan = resolveHotfixReleasePlan(analysis, dispatch.deployTargets, {prepared: true, uiExpoAction: fixture.action,
      desktopMode: 'none', publishUiWeb: fixture.target === 'ui'});
    assert.deepEqual(plan.deployTargets, [fixture.target]);
    assert.equal(plan.uiExpoAction, fixture.action);
    assert.equal(plan.publishUiWeb, fixture.target === 'ui');
    assert.equal(plan.desktopMode, 'none');
    const channel = await workflow('release-channel.yml');
    const smokeValidated = evaluate(channel.jobs.verify_candidates.with.source_binary_smoke_validated,
      {environment: 'production', shared_binary_smoke_production: proof.binary_smoke_production}, {});
    const validationInput = {profileId: 'hotfix', hasCliCandidate: false, hasServerCandidate: fixture.target === 'server',
      hasPublishedRelayPredecessor: true, risks: analysis.risks};
    assert.equal(resolveReleaseValidationPlan({...validationInput, sourceBinarySmokeValidated: smokeValidated}).run_binary_smoke, 'false');
    if (fixture.target === 'server') {
      assert.equal(smokeValidated, true);
      assert.equal(resolveReleaseValidationPlan({...validationInput, sourceBinarySmokeValidated: false}).run_binary_smoke, 'true', 'missing genuine smoke proof preserves required production smoke');
    }

  }
});

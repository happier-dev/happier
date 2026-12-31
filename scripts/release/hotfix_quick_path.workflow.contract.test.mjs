import assert from 'node:assert/strict';
import {readFileSync, mkdtempSync, rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {parse} from 'yaml';
import {evaluate} from './releaseConditionsTestkit.mjs';
import {validateReleaseDispatch} from '../pipeline/release/validate-release-dispatch.mjs';
import {deriveHotfixScope, resolveHotfixReleasePlan} from '../pipeline/release/analyze-release-change.mjs';
import {projectSourceSuiteReuse} from '../pipeline/release/source-suite-evidence.mjs';
import {resolveReleaseValidationPlan} from '../pipeline/release-validation/resolve-validation-plan.mjs';

const workflow = file => parse(readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8'));
const condition = expression => expression.replaceAll('needs.gate-prepare', "needs['gate-prepare']");
const bumpPlan = (targets, extra = []) => {
  const result = spawnSync(process.execPath, [new URL('../pipeline/release/resolve-bump-plan.mjs', import.meta.url).pathname,
    '--environment', 'production', '--validation-profile', 'hotfix', '--bump-preset', 'none', '--deploy-targets', targets,
    '--changed-ui', 'true', '--changed-cli', 'true', '--changed-stack', 'false', '--changed-server', 'true',
    '--changed-website', 'false', '--changed-shared', 'true', ...extra], {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};

test('native comparison preflight restores dependency stores before fingerprint admission', () => {
  const preflight = workflow('release.yml').jobs.release_preflight;
  assert.equal(preflight['timeout-minutes'], undefined, 'full snapshot installs use the containing hosted-job deadline');
  const steps = preflight.steps;
  assert.equal(steps.some(step => /^actions\/cache(?:@|\/save@)/u.test(step.uses ?? '')), false, 'admission must not persist snapshot cache writes');
  const dispatch = steps.findIndex(step => step.id === 'dispatch');
  const setup = steps.findIndex(step => step.run?.includes('scripts/ci/setup-pnpm.mjs'));
  assert.ok(setup >= 0 && setup < dispatch, 'pinned manager setup must precede fingerprint installs');
  const caches = steps.slice(setup, dispatch).filter(step => step.uses?.startsWith('actions/cache/restore@'));
  assert.ok(caches.some(step => step.with.path.includes('pnpm')), 'comparison pnpm installs reuse the existing store');
  assert.equal(caches.some(step => step.with.path.includes('yarn')), false, 'no restore without a matching writer');
});

test('hotfix source contracts run separately and non-UI gates do not select the UI compiler', () => {
  const {jobs} = workflow('tests.yml');
  const inputs = {select_jobs_explicitly: false};
  const github = {event_name: 'push', ref_name: 'hotfix/server'};
  for (const packages of ['["server"]', '["cli"]', '[]', '["ui"]']) {
    const needs = {'gate-prepare': {result: 'success', outputs: {packages, metadata_only: 'false'}}};
    assert.equal(evaluate(condition(jobs['gate-compiler'].if), inputs, needs, github), packages.includes('ui'));
    assert.equal(evaluate(condition(jobs['release-contracts'].if), inputs, needs, github), true);
  }
  assert.ok(jobs.gate.needs.includes('release-contracts'));
  assert.equal(jobs['gate-compiler'].steps.some(step => step.run?.includes('test:release:contracts')), false);
  assert.equal(jobs['release-contracts'].outputs.source_profile, 'stable');
  assert.equal(jobs['release-contracts'].outputs.source_policy, 'production');
});

test('release contracts can run when Gate preparation fails and honor explicit job selection', () => {
  const job = workflow('tests.yml').jobs['release-contracts'];
  const needs = {'gate-prepare': {result: 'failure', outputs: {}}};
  assert.equal(evaluate(condition(job.if), {select_jobs_explicitly: false}, needs), true);
  assert.equal(evaluate(condition(job.if), {select_jobs_explicitly: true, run_release_contracts: true}, needs), true);
  assert.equal(evaluate(condition(job.if), {select_jobs_explicitly: true, run_release_contracts: false}, needs), false);
  assert.equal(job.needs, undefined);
});

test('the affected gate accepts only a deliberately skipped non-UI compiler and requires contracts', t => {
  const {jobs} = workflow('tests.yml');
  const script = jobs.gate.steps.find(step => step.env?.NEEDS_JSON).run;
  const cwd = mkdtempSync(join(tmpdir(), 'happier-hotfix-gate-'));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  const needs = {'gate-prepare': {result: 'success', outputs: {packages: '["server"]', metadata_only: 'false'}},
    'gate-compiler': {result: 'skipped'}, 'release-contracts': {result: 'success'}};
  const run = () => spawnSync('bash', ['-c', script], {cwd, encoding: 'utf8', env: {...process.env, NEEDS_JSON: JSON.stringify(needs)}});
  assert.equal(run().status, 0);
  needs['release-contracts'].result = 'skipped';
  assert.notEqual(run().status, 0);
  needs['release-contracts'].result = 'success';
  needs['gate-prepare'].outputs.packages = '["ui"]';
  assert.notEqual(run().status, 0);
});

test('bump-plan owns artifact selection and force cannot introduce excluded products', () => {
  const plan = bumpPlan('website', ['--force-deploy', 'true', '--changed-runner', 'true']);
  for (const key of ['publish_cli_binaries', 'publish_server_runtime', 'publish_runner_binaries']) assert.equal(plan[key], false, key);
  const {outputs, steps} = workflow('release-channel-plan.yml').jobs.plan;
  const projection = steps.find(step => step.id === 'result');
  for (const product of ['cli_binaries', 'server_runtime', 'runner_binaries']) {
    assert.ok(outputs[`publish_${product}_needed`].includes(`steps.bump_plan.outputs.publish_${product}`));
    assert.equal(projection.env[`PLAN_publish_${product}_needed`], outputs[`publish_${product}_needed`]);
  }
  for (const target of ['server', 'server_runner']) assert.equal(bumpPlan(target).publish_server_runtime, true);
  assert.equal(bumpPlan('server', ['--changed-server', 'false', '--changed-shared', 'false']).publish_server_runtime, true,
    'an explicit hotfix server addition must publish even without a server source change');
  assert.equal(bumpPlan('website', ['--validation-profile', 'stable', '--changed-runner', 'true']).publish_runner_binaries, true,
    'standard Runner change detection is preserved');
  assert.equal(bumpPlan('website', ['--validation-profile', 'stable', '--candidate-run-id', '123']).publish_cli_binaries, true,
    'an explicit standard CLI candidate retains artifact publication without a CLI diff');
});

for (const surface of ['server', 'ui']) test(`${surface} hotfix dispatch composes exact production CI proof with only selected publication`, () => {
  const sourceSha = 'a'.repeat(40);
  const hotfixScope = deriveHotfixScope([surface === 'server' ? 'apps/server/sources/fix.ts' : 'apps/ui/sources/fix.tsx'], {storeBuildRequired: false});
  const dispatch = validateReleaseDispatch({authorizedPromotionSourceSha: sourceSha, candidateRunId: '', candidateVersion: '',
    candidateSourceSha: '', resumeRunId: '', operationId: 'rel_abcdefgh', attemptId: 'attempt_1', releaseNotesId: 'hotfix-fixture',
    bump: 'none', confirm: 'release dev to main', deployTargets: hotfixScope.deployTargets.join(','), environment: 'production',
    dryRun: false, eventName: 'workflow_dispatch', refName: 'dev', validationProfile: 'hotfix', waiveCi: false,
    publicSdkReleaseApproval: JSON.stringify({hotfixBaseRef: 'server-v0.2.0'})});
  const admitted = resolveHotfixReleasePlan({hotfixScope}, dispatch.deployTargets,
    {prepared: true, uiExpoAction: hotfixScope.uiExpoAction, desktopMode: hotfixScope.desktopMode, publishUiWeb: hotfixScope.publishUiWeb});
  const producer = workflow('tests.yml').jobs['release-contracts'];
  const summary = {schemaVersion: 1, runId: '123', sourceSha, failures: [], lanes: [
    {id: 'release-contracts', result: 'success', outputs: {...producer.outputs, source_sha: sourceSha}},
  ]};
  assert.equal(projectSourceSuiteReuse(summary, {runId: '123', sourceSha, profile: 'hotfix'}).source_contracts_production, 'success');
  const smoke = workflow('tests.yml').jobs['binary-smoke'];
  const validation = {profileId: 'hotfix', hasCliCandidate: false, hasServerCandidate: surface === 'server',
    hasPublishedRelayPredecessor: false, risks: {cliUpgrade: false, sessionContinuity: false, relayUpgrade: false}};
  const missingSmoke = resolveReleaseValidationPlan(validation);
  assert.equal(missingSmoke.run_binary_smoke, String(surface === 'server'));
  summary.lanes.push({id: 'binary-smoke', result: 'success', outputs: {...smoke.outputs, source_sha: sourceSha}});
  const reuse = projectSourceSuiteReuse(summary, {runId: '123', sourceSha, profile: 'hotfix'});
  const channel = workflow('release-channel.yml').jobs.verify_candidates;
  const smokeValidated = evaluate(channel.with.source_binary_smoke_validated,
    {environment: 'production', shared_binary_smoke_production: reuse.binary_smoke_production});
  assert.equal(smokeValidated, true);
  const selected = resolveReleaseValidationPlan({...validation, sourceBinarySmokeValidated: smokeValidated});
  assert.equal(selected.run_binary_smoke, 'false');
  assert.equal(selected.run_artifact_verify, missingSmoke.run_artifact_verify);
  const plan = bumpPlan(admitted.deployTargets.join(','));
  assert.equal(plan.publish_server_runtime, surface === 'server');
  assert.equal(plan.publish_ui_web, surface === 'ui');
  assert.equal(admitted.uiExpoAction, surface === 'ui' ? 'ota' : 'none');
  for (const product of ['cli_binaries', 'runner_binaries']) assert.equal(plan[`publish_${product}`], false, product);
  const planner = workflow('release-channel-plan.yml').jobs.plan;
  const steps = {request: {outputs: {request_json: JSON.stringify({environment: 'production', validation_profile: 'hotfix',
    deploy_targets: admitted.deployTargets.join(','), force_deploy: true})}},
    resolve_resume: {outputs: {}}, bump_plan: {outputs: Object.fromEntries(Object.entries(plan).map(([key, value]) => [key, String(value)]))}};
  const inputs = {environment: 'production'};
  assert.equal(String(evaluate(planner.outputs.publish_server_runtime_needed, inputs, {}, {}, steps)), String(surface === 'server'));
  assert.equal(String(evaluate(planner.outputs.publish_cli_binaries_needed, inputs, {}, {}, steps)), 'false');
  assert.equal(String(evaluate(planner.outputs.publish_runner_binaries_needed, inputs, {}, {}, steps)), 'false');
  assert.equal(Boolean(evaluate(planner.outputs.publish_homebrew_tap_needed, inputs, {}, {}, steps, {HOMEBREW_TAP_REPO_NAME: 'happier'})), false);
  const performance = workflow('release.yml').jobs.performance;
  assert.equal(evaluate(performance.if, inputs, {release_preflight: {result: 'success', outputs: {validation_profile: 'hotfix'}},
    prepare_release_candidate: {result: 'skipped', outputs: {}}}), false);
});

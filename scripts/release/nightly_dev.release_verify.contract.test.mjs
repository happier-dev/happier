import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import YAML from 'yaml';
const workflow = file => YAML.parse(readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8'));
const dependencies = job => Array.isArray(job.needs) ? job.needs : [job.needs];
test('dev and standard enter release.yml and consume a single admitted plan before shared source proof', () => {
  const entry = workflow('release.yml');
  assert.deepEqual(entry.on.schedule, [{ cron: '17 0 * * *' }]);
  assert.equal(existsSync(new URL('../../.github/workflows/nightly-dev.yml', import.meta.url)), false);
  for (const name of ['plan_dev', 'plan_production']) assert.equal(entry.jobs[name].uses, './.github/workflows/release-channel-plan.yml');
  assert.equal(entry.jobs.release_channels.uses, './.github/workflows/release-channel.yml');
  assert.ok(dependencies(entry.jobs.release_channels).includes('source_validation'));
  assert.match(entry.jobs.release_channels.with.shared_plan_json, /plan_\{0\}/);
  assert.ok(entry.jobs.performance, '0.3 informational performance remains reachable');
  const plan = workflow('release-channel-plan.yml').jobs.plan;
  assert.equal(plan.steps.some(step => step.name === 'Validate release dispatch'), false, 'admitted dispatch is consumed, not re-admitted');
  assert.ok(plan.steps.some(step => step.id === 'public_sdk_analysis'), '0.3 public SDK planning remains intact');
});
test('alpha keeps its cross-ref ingress and source policy while consuming shared execution without native products', () => {
  const alpha = workflow('nightly-alpha.yml');
  assert.equal(alpha.on.schedule, undefined);
  assert.equal(alpha.on.workflow_dispatch.inputs.source_ref.default, 'v0.3');
  assert.equal(alpha.jobs.release_channel.uses, './.github/workflows/release-channel.yml');
  assert.equal(alpha.jobs.release_channel.with.environment, 'alpha');
  assert.equal(alpha.jobs.release_channel.with.ui_expo_action, 'none');
  assert.equal(alpha.jobs.release_channel.with.desktop_mode, 'none');
  assert.ok(alpha.jobs.performance);
});
test('shared channel retains trusted decisions and runner, and dev mobile waits for all verified candidates', () => {
  const channel = workflow('release-channel.yml');
  assert.ok(channel.jobs.trusted_decisions);
  assert.ok(channel.jobs.publish_runner_binaries);
  assert.ok(channel.jobs.promote_runner_binaries);
  assert.ok(dependencies(channel.jobs.publish_ui_mobile).includes('verify_release_candidates'));
  assert.match(channel.jobs.publish_ui_mobile.if, /verify_release_candidates.result == 'success'/);
  assert.match(channel.jobs.publish_ui_mobile.if, /environment == 'dev'/);
  assert.match(channel.jobs.publish_ui_desktop.if, /environment == 'dev'/);
  assert.match(channel.jobs.release_status.steps.find(step => step.name === 'Upload release status artifact').with.name, /environment/);
});

import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluate } from './releaseConditionsTestkit.mjs';
import { validateReleaseEntryInputs } from '../pipeline/release/validate-release-dispatch.mjs';

test('admitted plan outputs real GitHub output records for dev and standard requests', () => {
  const steps = workflow('release-channel-plan.yml').jobs.plan.steps;
  const request = steps.find(step => step.id === 'request');
  const result = steps.find(step => step.id === 'result');
  const directory = mkdtempSync(join(tmpdir(), 'happier-shared-plan-'));
  try {
    for (const environment of ['dev', 'production']) {
      const output = join(directory, environment);
      const admission = { source_sha: 'a'.repeat(40), validation_profile: 'integrated' };
      const run = spawnSync('bash', ['-c', request.run], { encoding: 'utf8', env: { ...process.env,
        REQUEST_JSON: JSON.stringify({ validation_profile: 'auto', force_deploy: true }),
        ADMISSION_JSON: JSON.stringify(admission), RELEASE_ENVIRONMENT: environment, GITHUB_OUTPUT: output,
      } });
      assert.equal(run.status, 0, run.stderr);
      const text = readFileSync(output, 'utf8');
      assert.equal(text.endsWith('\n'), true, 'GitHub output must end with an actual newline');
      const admitted = JSON.parse(text.slice('request_json='.length));
      assert.equal(admitted.authorized_promotion_source_sha, admission.source_sha);
      assert.equal(admitted.force_deploy, environment === 'production');
    }
    const output = join(directory, 'plan');
    const run = spawnSync('bash', ['-c', result.run], { encoding: 'utf8', env: { ...process.env,
      GITHUB_OUTPUT: output, PLAN_source_sha: 'a'.repeat(40), PLAN_publish_cli: 'true',
    } });
    assert.equal(run.status, 0, run.stderr);
    const text = readFileSync(output, 'utf8');
    assert.equal(text.endsWith('\n'), true);
    assert.deepEqual(JSON.parse(text.slice('plan_json='.length)), { source_sha: 'a'.repeat(40), publish_cli: 'true' });
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('issue advancement passes each snapshotted issue set to the canonical reconciler', () => {
  const step = workflow('release-channel.yml').jobs.advance_release_issues.steps.at(-1);
  const directory = mkdtempSync(join(tmpdir(), 'happier-shared-issues-'));
  try {
    writeFileSync(join(directory, 'node'), '#!/bin/sh\nprintf "CALL\\n" >> "$ARGV"\nprintf "%s\\n" "$@" >> "$ARGV"\n', { mode: 0o755 });
    const output = join(directory, 'args');
    const run = spawnSync('bash', ['-c', step.run], { encoding: 'utf8', env: { ...process.env,
      PATH: `${directory}:${process.env.PATH}`, ARGV: output, GITHUB_REPOSITORY: 'happier-dev/happier',
      SOURCE_ISSUES_JSON: '[1, 2]', DEV_ISSUES_JSON: '[3]', PREVIEW_ISSUES_JSON: '[4]',
      INCLUDE_PREVIEW_STAGE: 'true', TO_STAGE: 'stage:stable',
    } });
    assert.equal(run.status, 0, run.stderr);
    const calls = readFileSync(output, 'utf8').trim().split('CALL\n').filter(Boolean).map(call => call.trim().split('\n'));
    assert.deepEqual(calls, ['stage:source', 'stage:dev', 'stage:preview'].map((from, index) => [
      'scripts/pipeline/github/reconcile-issue-stage.mjs', 'advance', '--repo', 'happier-dev/happier',
      '--issues-json', ['[1, 2]', '[3]', '[4]'][index], '--from-stage', from, '--to-stage', 'stage:stable',
    ]));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('every channel advances issues only to a later stage', () => {
  const channel = workflow('release-channel.yml');
  const job = channel.jobs.advance_release_issues;
  const step = job.steps.find(candidate => candidate.env?.SOURCE_ISSUES_JSON);
  // Empty snapshots validate every transition in the real reconciler without any GitHub request.
  for (const environment of ['dev', 'production']) {
    const run = spawnSync('bash', ['-c', step.run], { encoding: 'utf8', cwd: new URL('../../', import.meta.url), env: { ...process.env,
      GITHUB_REPOSITORY: 'happier-dev/happier', GITHUB_TOKEN: 'unused',
      SOURCE_ISSUES_JSON: '[]', DEV_ISSUES_JSON: '[]', PREVIEW_ISSUES_JSON: '[]',
      INCLUDE_PREVIEW_STAGE: String(evaluate(step.env.INCLUDE_PREVIEW_STAGE, { environment }, {})),
      TO_STAGE: evaluate(step.env.TO_STAGE, { environment }, {}),
    } });
    assert.equal(run.status, 0, `${environment}: ${run.stderr}`);
  }
  assert.equal(Boolean(evaluate(job.if, { environment: 'alpha' }, {
    snapshot_release_issues: { result: 'success', outputs: { eligible: 'true' } },
    release_verify: { result: 'success' }, release_status: { result: 'success' },
  })), false, 'alpha has no issue stage to advance to');
});

test('dev source decisions preserve exact HEAD, canonical manual CI, no-op and blocked CI outcomes', () => {
  const entry = workflow('release.yml');
  const selection = entry.jobs.prepare_release_candidate.steps.find(step => step.id === 'ci_evidence');
  const decision = entry.jobs.prepare_release_candidate.steps.find(step => step.id === 'release_need');
  const directory = mkdtempSync(join(tmpdir(), 'happier-shared-dev-ci-'));
  const head = 'a'.repeat(40), prior = 'b'.repeat(40);
  try {
    writeFileSync(join(directory, 'gh'), `#!/bin/sh
case "$2" in
  *actions/workflows/tests.yml/runs*) printf '%s\\n' "$CI_EVIDENCE" ;;
  *actions/runs/*) printf '%s\\n' "$RUN_FACTS" ;;
  *git/ref/tags/*) printf 'commit %s\\n' "$ROLLING_SHA" ;;
  *compare/*) printf '%s\\n' "$COMPARE_RESULT" ;;
  *) exit 93 ;;
esac
`, { mode: 0o755 });
    const run = (step, env) => {
      const output = join(directory, 'output'); writeFileSync(output, '');
      const result = spawnSync('bash', ['-c', step.run], { encoding: 'utf8', env: { ...process.env,
        PATH: `${directory}:${process.env.PATH}`, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(directory, 'summary'),
        GITHUB_REPOSITORY: 'happier-dev/happier', EVENT_NAME: 'schedule', HEAD_SHA: head,
        PINNED_SOURCE: '', REQUESTED_CI_RUN_ID: '', COMPARE_RESULT: 'ahead', ...env,
      } });
      return { result, output: Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').filter(Boolean).map(line => line.split('='))) };
    };
    const absent = run(selection, { CI_EVIDENCE: '' });
    assert.equal(absent.result.status, 0, absent.result.stderr);
    assert.equal(absent.output.ci_available, 'false');
    const blocked = run(decision, { CI_AVAILABLE: 'false', SOURCE_SHA: head });
    assert.deepEqual(blocked.output, { release_needed: 'false', waiting_for_ci: 'true', decision: 'blocked_ci' });
    const exact = run(selection, { CI_EVIDENCE: `123 ${head}` });
    assert.equal(exact.result.status, 0, exact.result.stderr);
    assert.deepEqual(exact.output, { ci_run_id: '123', source_sha: head, ci_available: 'true' });
    assert.notEqual(run(selection, { CI_EVIDENCE: `123 ${prior}` }).result.status, 0, 'a successful ancestor cannot replace 0.3 HEAD binding');
    const manual = { EVENT_NAME: 'workflow_dispatch', REQUESTED_CI_RUN_ID: '456', PINNED_SOURCE: head };
    assert.equal(run(selection, { ...manual, RUN_FACTS: `${head} dev push completed success .github/workflows/tests.yml` }).result.status, 0);
    for (const facts of [`${prior} dev push completed success .github/workflows/tests.yml`, `${head} other push completed success .github/workflows/tests.yml`, `${head} dev pull_request completed success .github/workflows/tests.yml`, `${head} dev push completed failure .github/workflows/tests.yml`, `${head} dev push completed success .github/workflows/other.yml`]) assert.notEqual(run(selection, { ...manual, RUN_FACTS: facts }).result.status, 0, facts);
    assert.notEqual(run(selection, { ...manual, REQUESTED_CI_RUN_ID: '4;6' }).result.status, 0);
    const auto = run(selection, { EVENT_NAME: 'workflow_dispatch', PINNED_SOURCE: head, REQUESTED_CI_RUN_ID: '', CI_EVIDENCE: '456', RUN_FACTS: `${head} dev push completed success .github/workflows/tests.yml` });
    assert.equal(auto.result.status, 0, auto.result.stderr);
    assert.deepEqual(auto.output, { ci_run_id: '456', source_sha: head, ci_available: 'true' });
    const missing = run(selection, { EVENT_NAME: 'workflow_dispatch', PINNED_SOURCE: head, REQUESTED_CI_RUN_ID: '', CI_EVIDENCE: '' });
    assert.equal(missing.result.status, 0, missing.result.stderr);
    assert.equal(missing.output.ci_available, 'false');
    const manualBlocked = run(decision, { EVENT_NAME: 'workflow_dispatch', CI_AVAILABLE: missing.output.ci_available, SOURCE_SHA: head });
    assert.equal(manualBlocked.output.decision, 'blocked_ci');
    for (const compare of ['behind', 'diverged']) assert.notEqual(run(decision, { EVENT_NAME: 'workflow_dispatch', CI_AVAILABLE: 'true', SOURCE_SHA: head, ROLLING_SHA: prior, COMPARE_RESULT: compare }).result.status, 0, `manual dev refuses ${compare}`);
    for (const rolling of [head, prior]) assert.equal(run(decision, { EVENT_NAME: 'workflow_dispatch', CI_AVAILABLE: 'true', SOURCE_SHA: head, ROLLING_SHA: rolling }).output.decision, 'publish', 'manual repair republishes current or forward source');
    assert.equal(run(decision, { CI_AVAILABLE: 'true', SOURCE_SHA: head, ROLLING_SHA: head }).output.decision, 'already_current');
    assert.equal(run(decision, { CI_AVAILABLE: 'true', SOURCE_SHA: head, ROLLING_SHA: prior }).output.decision, 'publish');
    assert.notEqual(run(decision, { CI_AVAILABLE: 'true', SOURCE_SHA: head, ROLLING_SHA: prior, COMPARE_RESULT: 'behind' }).result.status, 0);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('rolling promotion consumes product-specific verification and native publication consumes full candidate verification', () => {
  const channel = workflow('release-channel.yml');
  for (const [product, promote] of [['cli','promote_cli_binaries'], ['stack','promote_hstack_binaries'], ['runner','promote_runner_binaries'], ['server','promote_server_runtime'], ['ui_web','promote_ui_web']]) {
    assert.ok(dependencies(channel.jobs[promote]).includes('verify_candidates'));
    assert.match(channel.jobs[promote].if, new RegExp(product + "_verified == 'true'"));
    assert.equal(dependencies(channel.jobs[promote]).includes('verify_release_candidates'), false, 'a failed sibling cannot suppress a verified product');
  }
  assert.ok(dependencies(channel.jobs.publish_ui_mobile).includes('verify_release_candidates'));
  assert.ok(dependencies(channel.jobs.publish_ui_desktop).includes('verify_candidates'));
  for (const native of ['publish_ui_mobile', 'publish_ui_desktop']) assert.ok(dependencies(channel.jobs.release_verify).includes(native));
});

test('every shared dev and alpha reusable call supplies exactly its declared inputs and required values', () => {
  for (const file of ['release.yml', 'nightly-alpha.yml', 'release-channel.yml']) for (const [name, job] of Object.entries(workflow(file).jobs)) {
    if (!job.uses?.startsWith('./.github/workflows/')) continue;
    const called = workflow(job.uses.split('/').at(-1)).on.workflow_call.inputs ?? {};
    for (const key of Object.keys(job.with ?? {})) assert.ok(Object.hasOwn(called, key), `${file}/${name}: unknown ${key}`);
    for (const [key, spec] of Object.entries(called)) if (spec.required) assert.ok(Object.hasOwn(job.with ?? {}, key), `${file}/${name}: missing ${key}`);
  }
});

test('dev issue snapshot advances only after the terminal verified channel and replays admitted risks', () => {
  const channel = workflow('release-channel.yml');
  const advance = channel.jobs.advance_release_issues;
  assert.ok(dependencies(advance).includes('release_status'));
  assert.match(advance.if, /needs.release_verify.result == 'success'/);
  assert.match(advance.if, /needs.release_status.result == 'success'/);
  const plan = workflow('release-channel-plan.yml').jobs.plan;
  const inputs = { environment: 'dev' };
  for (const admitted of [false, true]) {
    const steps = { request: { outputs: { request_json: JSON.stringify(inputs) } }, resolve_resume: { outputs: { verification_risks_json: JSON.stringify({ cliUpgrade: admitted, sessionContinuity: admitted, relayUpgrade: admitted }) } }, rolling_risk: { outputs: { risk_cli_upgrade: 'true', risk_session_continuity: 'true', risk_relay_upgrade: 'true' } }, plan: { outputs: {} } };
    for (const key of ['risk_cli_upgrade', 'risk_session_continuity', 'risk_relay_upgrade']) assert.equal(evaluate(plan.outputs[key], inputs, {}, {}, steps), String(admitted));
    assert.equal(evaluate(plan.steps.find(step => step.id === 'rolling_risk').if, inputs, {}, {}, steps), false);
  }
});

// Run 2 owner ruling: reuse environment without expanding the dispatch schema.
test('manual dev reuses environment and pins the dispatched dev commit behind actor and ref admission', () => {
  const entry = workflow('release.yml');
  const inputs = entry.on.workflow_dispatch.inputs;
  assert.equal(Object.keys(inputs).length, 25);
  assert.ok(inputs.environment.options.includes('dev'));
  assert.equal(inputs.channel, undefined);
  assert.equal(inputs.source_ref, undefined);
  const defaults = Object.fromEntries(Object.entries(inputs).map(([key, spec]) => [key, spec.default ?? '']));
  assert.doesNotThrow(() => validateReleaseEntryInputs({ ...defaults, environment: 'dev' }));
  const event = { event_name: 'workflow_dispatch', sha: 'a'.repeat(40), ref: 'refs/heads/dev' };
  assert.equal(evaluate(entry.jobs.prepare_release_candidate.if, { environment: 'dev', deploy_targets: '' }, {}, event), true);
  assert.equal(evaluate(entry.jobs.prepare_release_candidate.if, { environment: 'production', deploy_targets: '' }, {}, event), false);
  assert.equal(evaluate(entry.jobs.release_preflight.if, { environment: 'dev', deploy_targets: '' }, {}, event), false);
  const source = entry.jobs.prepare_release_candidate.steps.find(step => step.id === 'identity');
  assert.equal(evaluate(source.env.SOURCE, { environment: 'dev', deploy_targets: '' }, {}, event, {resolve: {outputs: {source_sha: ''}}}), event.sha);
  const resume = entry.jobs.prepare_release_candidate.steps.find(step => step.id === 'resolve');
  assert.equal(evaluate(resume.with.expected_source_sha, { environment: 'dev', deploy_targets: '' }, {}, event), event.sha);
  const admission = entry.jobs.prepare_release_candidate;
  assert.ok(admission.steps.some(step => step.uses === './.github/actions/release-actor-guard'));
  const guard = admission.steps.find(step => step.name === 'Reject cross-repository or untrusted nightly control');
  for (const ref of ['dev', 'v0.3', 'preview', 'main', 'topic']) {
    const result = spawnSync('bash', ['-c', guard.run], { encoding: 'utf8', env: { ...process.env,
      CALLER_REPOSITORY: 'happier-dev/happier', WORKFLOW_REPOSITORY: 'happier-dev/happier',
      WORKFLOW_REF: `happier-dev/happier/.github/workflows/release.yml@refs/heads/${ref}`,
      EVENT_NAME: 'workflow_dispatch',
    } });
    assert.equal(result.status === 0, ref === 'dev', ref);
  }
});

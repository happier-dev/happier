import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';
import { resolveCandidateVerificationTargets } from '../pipeline/release/verify-release-candidate-identity.mjs';
import { projectReleaseStatus } from '../pipeline/release/project-release-status.mjs';

const workflow = () => parse(readFileSync(new URL('../../.github/workflows/release-channel.yml', import.meta.url), 'utf8'));
const planner = () => parse(readFileSync(new URL('../../.github/workflows/release-channel-plan.yml', import.meta.url), 'utf8'));
const products = [
  ['cli', 'publish_cli_binaries', 'promote_cli_binaries', 'publish_cli_binaries_needed'],
  ['stack', 'publish_hstack_binaries', 'promote_hstack_binaries', 'publish_stack'],
  ['server', 'publish_server_runtime', 'promote_server_runtime', 'publish_server_runtime_needed'],
  ['runner', 'publish_runner_binaries', 'promote_runner_binaries', 'publish_runner_binaries_needed'],
  ['ui_web', 'publish_ui_web', 'promote_ui_web', 'publish_ui_web_needed'],
];

function context(source) {
  const needs = Object.fromEntries(Object.keys(source.jobs).map((id) => [id, {
    result: 'success', outputs: new Proxy({}, { get: (value, key) => value[key] ?? '' }),
  }]));
  for (const [, , , requested] of products) needs.plan.outputs[requested] = 'false';
  Object.assign(needs.plan.outputs, { bump_app: 'none', publish_plugin_sdk: 'false', publish_sdk: 'false' });
  const steps = Object.fromEntries(planner().jobs.plan.steps.filter((step) => step.id).map((step) => [step.id, { outputs: new Proxy({}, { get: (value, key) => value[key] ?? '' }) }]));
  const inputs = { dry_run: false, environment: 'preview', deploy_targets: 'website', force_deploy: false, ui_expo_action: 'none', desktop_mode: 'none' };
  steps.request.outputs.request_json = JSON.stringify(inputs);
  return { needs, steps, inputs };
}

function evaluate(expression, state) {
  if (typeof expression !== 'string') return expression;
  const body = expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '').replaceAll('needs.*.result', 'Object.values(needs).map(job => job.result)');
  if (!expression.startsWith('${{')) return expression;
  return Function('inputs', 'needs', 'steps', 'always', 'cancelled', 'contains', 'format', 'fromJSON', 'github', `return (${body});`)(
    state.inputs, state.needs, state.steps, () => true, () => false, (value, part) => value.includes(part),
    (pattern, ...args) => pattern.replace(/\{(\d+)\}/g, (_, index) => args[Number(index)]), JSON.parse, { run_id: 42 },
  );
}

test('shared rolling workflow status preserves actual candidate and delivery outcomes through its producer', () => {
  const source = workflow();
  const projection = source.jobs.release_status.steps.find(step => step.name === 'Project release status facts');
  for (const channel of ['dev', 'alpha']) {
    const state = context(source);
    state.inputs.environment = channel;
    Object.assign(state.needs.plan.outputs, { source_sha: 'a'.repeat(40), publish_runner_binaries_needed: 'true' });
    state.needs.publish_runner_binaries.outputs.version = `0.3.0-${channel}.7`;
    state.needs.verify_candidates.outputs.runner_verified = 'true';
    state.needs.publish_ui_desktop.result = 'failure';
    const env = { RELEASE_RUN: '42', RELEASE_RUN_URL: 'https://github.com/happier-dev/happier/actions/runs/42', RELEASE_RUN_NAME: 'RELEASE' };
    for (const name of ['RELEASE_CHANNEL', 'SOURCE_SHA', 'CANDIDATE_RESULT', 'IMMUTABLE_VERIFICATION_RESULT',
      'REQUEST_RUNNER', 'RUNNER_CANDIDATE_RESULT', 'RUNNER_VERSION', 'RUNNER_RESUME_VERIFIED',
      'REQUEST_UI_MOBILE', 'REQUEST_UI_DESKTOP', 'MOBILE_RESULT', 'DESKTOP_RESULT', 'DESKTOP_ORIGIN_RUN_ID',
      'UI_MOBILE_RESUME_COMPLETE', 'UI_DESKTOP_RESUME_COMPLETE']) {
      env[name] = String(evaluate(projection.env[name], state) ?? '');
    }
    const status = projectReleaseStatus(evaluate(projection.env.RELEASE_STATUS_MODE, state), env);
    assert.equal(status.surfaces.find(surface => surface.id === 'runner-immutable-candidate').state, 'complete');
    if (channel === 'dev') {
      assert.equal(status.surfaces.find(surface => surface.id === 'ui_mobile').state, 'published');
      assert.equal(status.surfaces.find(surface => surface.id === 'ui_desktop').state, 'failed');
      assert.equal(status.surfaces.find(surface => surface.id === 'ui_desktop').identity.candidateOriginRunId, 42);
      Object.assign(state.needs.plan.outputs, { resume_desktop_origin_run_id: '37', resume_ui_desktop_complete: 'true' });
      state.needs.publish_ui_desktop.result = 'skipped';
      for (const name of ['DESKTOP_RESULT', 'DESKTOP_ORIGIN_RUN_ID', 'UI_DESKTOP_RESUME_COMPLETE']) {
        env[name] = String(evaluate(projection.env[name], state));
      }
      const resumed = projectReleaseStatus('standard', env).surfaces.find(surface => surface.id === 'ui_desktop');
      assert.equal(resumed.state, 'published');
      assert.equal(resumed.identity.candidateOriginRunId, 37);
    } else assert.equal(status.surfaces.some(surface => ['ui_mobile', 'ui_desktop'].includes(surface.id)), false);
  }
});

test('UI-web publication and status consume the canonical fresh or resumed request decision', () => {
  const source = workflow();
  const state = context(source);
  state.steps.resolve_resume.outputs.ui_web_requested = 'true';
  assert.ok(source.jobs.plan.outputs.publish_ui_web_needed, 'UI-web publisher must have an active request producer');
  assert.equal(source.jobs.plan.outputs.publish_ui_web_needed, '${{ fromJSON(inputs.shared_plan_json).publish_ui_web_needed }}');
  assert.equal(evaluate(planner().jobs.plan.outputs.publish_ui_web_needed, state), 'true');
  state.needs.plan.outputs.publish_ui_web_needed = 'true';
  assert.equal(evaluate(source.jobs.publish_ui_web.if, state), true);
  const projection = source.jobs.release_status.steps.find((step) => step.name === 'Project release status facts');
  assert.equal(projection.env.REQUEST_UI_WEB, "${{ needs.plan.outputs.publish_ui_web_needed == 'true' }}");
});

test('immutable verification cannot accept a skipped requested product publisher', () => {
  const source = workflow();
  for (const [, publisher, , requested] of products) {
    const state = context(source);
    state.needs.plan.outputs[requested] = 'true';
    state.needs[publisher].result = 'skipped';
    assert.equal(evaluate(source.jobs.verify_release_candidates.if, state), false, publisher);
  }
});

test('final verification requires each requested rolling publication or admitted resume and rechecks its mutable ref', () => {
  const source = workflow();
  const verify = source.jobs.release_verify;
  const identity = verify.steps.find((step) => step.name === 'Verify release candidate identity');
  for (const [product, publisher, promotion, requested] of products) {
    for (const resumed of [false, true]) {
      const state = context(source);
      state.needs.plan.outputs[requested] = 'true';
      state.needs[publisher].outputs.version = '0.3.0-preview.1';
      state.needs[promotion].result = resumed ? 'skipped' : 'success';
      state.needs.plan.outputs[`resume_${product}_rolling_complete`] = String(resumed);
      assert.equal(evaluate(verify.if, state), true, `${product} resumed=${resumed}`);
      assert.equal(evaluate(identity.env[`VERIFY_${product.toUpperCase()}_RELEASE`], state), true, `${product} must verify the current rolling ref`);
      const productId = product.replace('_', '-');
      const targets = resolveCandidateVerificationTargets({
        channel: 'preview', versions: { [productId]: identity.env[`CANDIDATE_${product.toUpperCase()}_VERSION`] },
        verifyDeploy: { ui: false, server: false, website: false, docs: false },
        verifyRelease: { cli: false, stack: false, server: false, runner: false, 'ui-web': false, [productId]: true },
      });
      assert.deepEqual(targets.tags, [`${productId}-preview`]);
      state.needs.plan.outputs[`resume_${product}_rolling_complete`] = 'false';
      state.needs[promotion].result = 'skipped';
      assert.equal(evaluate(verify.if, state), false, `${product} skipped without completion must block verification`);
    }
  }
});

test('Runner rolling completion is consumed by promotion and projected into the next resume', () => {
  const source = workflow();
  const state = context(source);
  state.needs.publish_runner_binaries.outputs.version = '0.3.0-preview.1';
  state.needs.plan.outputs.resume_runner_rolling_complete = 'true';
  assert.equal(evaluate(source.jobs.promote_runner_binaries.if, state), false);
  const projection = source.jobs.release_status.steps.find((step) => step.name === 'Project release status facts');
  assert.equal(projection.env.RUNNER_ROLLING_RESUME_COMPLETE, '${{ needs.plan.outputs.resume_runner_rolling_complete }}');
});

test('resumed UI work consumes effective plan intent even when UI is absent from current targets', () => {
  const source = workflow();
  const state = context(source);
  Object.assign(state.steps.resolve_resume.outputs, {
    deploy_ui_requested: 'true', deploy_ui_complete: 'false', deploy_ui_intent_recorded: 'true',
    deploy_ui_expo_action: 'ota', deploy_ui_desktop_mode: 'none', deploy_ui_web_requested: 'false', ui_ota_complete: 'true',
  });
  Object.assign(state.needs.plan.outputs, {
    deploy_ui_requested: 'true', deploy_ui_resume_complete: 'false', deploy_ui_web: 'false', deploy_ui_expo_action: 'ota', deploy_ui_desktop_mode: 'none',
  });
  state.needs.trusted_decisions.outputs.deploy_ui_requested = 'true';
  state.needs.plan.outputs.resume_ui_ota_complete = 'true';
  state.needs.plan.outputs.resume_deploy_ui_expo_action = 'ota';
  assert.equal(evaluate(source.jobs.deploy_ui.if, state), true);
  assert.equal(evaluate(source.jobs.deploy_ui.with.ui_ota_complete, state), true);
  const projection = source.jobs.release_status.steps.find((step) => step.name === 'Project release status facts');
  assert.equal(projection.env.REQUEST_DEPLOY_UI, "${{ needs.trusted_decisions.outputs.deploy_ui_requested == 'true' }}");
  state.steps.resolve_resume.outputs.deploy_ui_complete = 'true';
  state.steps.resolve_resume.outputs.deploy_ui_intent_recorded = 'false';
  assert.equal(evaluate(planner().jobs.plan.outputs.deploy_ui_resume_complete, state), false, 'unknown legacy UI intent cannot suppress a requested flow');
});

test('a fresh preview mobile or desktop request runs the canonical UI intent producer', () => {
  const source = workflow();
  const state = context(source);
  state.inputs.deploy_targets = 'ui';
  state.inputs.ui_expo_action = 'ota';
  state.steps.deploy_plan = { outputs: { deploy_ui_needed: 'true' } };
  assert.equal(evaluate(source.jobs.trusted_decisions.outputs.deploy_ui_requested, state), true);
});

test('every channel job reads outputs only from existing directly declared dependencies', () => {
  const source = workflow();
  const missing = [];
  for (const [id, job] of Object.entries(source.jobs)) {
    const dependencies = Array.isArray(job.needs) ? job.needs : job.needs ? [job.needs] : [];
    for (const dependency of dependencies) {
      if (!source.jobs[dependency]) missing.push(`${id} requires undefined ${dependency}`);
    }
    const references = new Set([...JSON.stringify(job).matchAll(/needs\.([a-z_]+)\./g)].map((match) => match[1]));
    for (const reference of references) {
      if (!dependencies.includes(reference)) missing.push(`${id} reads undeclared ${reference}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('rolling verification receives retained versions solely from the admitted resume owner', () => {
  const source = workflow();
  const verifier = parse(readFileSync(new URL('../../.github/workflows/release-verify.yml', import.meta.url), 'utf8'));
  const identity = verifier.jobs.verify_candidate_identity.steps.find((step) => step.name === 'Verify release candidate identity');
  for (const product of ['cli', 'stack', 'server', 'runner']) {
    const input = `retained_${product}_version`;
    const rolling = source.jobs.release_verify.steps.find((step) => step.name === 'Verify release candidate identity');
    assert.equal(rolling.env[`RETAINED_${product.toUpperCase()}_VERSION`], `\${{ needs.plan.outputs.resume_${product}_version }}`);
    assert.equal(verifier.on.workflow_call.inputs[input]?.default, '');
    assert.equal(identity.env[`RETAINED_${product.toUpperCase()}_VERSION`], `\${{ inputs.${input} }}`);
    assert.ok(identity.run.includes(`--retained-${product}-version`));
  }
});

test('desktop finalization overlaps verification and a resumed dev release forwards one source of evidence', () => {
  const source = workflow();
  const state = context(source);
  const { finalize_ui: finalize, publish_ui_desktop: publish } = source.jobs;
  Object.assign(state.inputs, { environment: 'dev', resume_run_id: '37', shared_desktop_prepared: true });
  Object.assign(state.needs.plan.outputs, { resume_ui_desktop_complete: 'false', publish_cli_binaries_needed: 'true' });
  state.needs.prepare_ui.result = 'skipped';
  state.needs.verify_candidates.result = 'pending';
  assert.equal(evaluate(finalize.if, state), true, 'dev signs and notarizes while its candidates verify');
  assert.ok(!finalize.needs.includes('verify_candidates'));
  for (const [label, change, undo] of [
    ['unsigned preparation failed', () => state.inputs.shared_desktop_prepared = false, () => state.inputs.shared_desktop_prepared = true],
    ['CLI publication failed', () => state.needs.publish_cli_binaries.result = 'failure', () => state.needs.publish_cli_binaries.result = 'success'],
    ['source admission failed', () => state.needs.plan.result = 'failure', () => state.needs.plan.result = 'success'],
    ['trusted decisions failed', () => state.needs.trusted_decisions.result = 'failure', () => state.needs.trusted_decisions.result = 'success'],
    ['dry run', () => state.inputs.dry_run = true, () => state.inputs.dry_run = false],
    ['desktop already published', () => state.needs.plan.outputs.resume_ui_desktop_complete = 'true', () => state.needs.plan.outputs.resume_ui_desktop_complete = 'false'],
    ['alpha has no desktop', () => state.inputs.environment = 'alpha', () => state.inputs.environment = 'dev'],
  ]) {
    change(); assert.equal(evaluate(finalize.if, state), false, label); undo();
  }
  for (const job of Object.values(source.jobs).filter(job => job.uses === './.github/workflows/build-tauri.yml')) {
    assert.ok(!(job.with.resume_run_id && job.with.resume_source_sha), 'build-tauri refuses a resume that names both a run and its forwarded evidence');
  }

  state.needs.verify_candidates.outputs.cli_verified = 'true';
  assert.equal(evaluate(publish.if, state), true);
  assert.equal(publish.with.publication_only, true, 'publication consumes the finalized bytes instead of signing them again');
  state.needs.verify_candidates.outputs.cli_verified = 'false';
  assert.equal(evaluate(publish.if, state), false, 'CLI identity or signature failed');
  state.needs.verify_candidates.outputs.cli_verified = 'true';
  for (const result of ['failure', 'skipped', 'cancelled']) {
    state.needs.finalize_ui.result = result;
    assert.equal(evaluate(publish.if, state), false, `finalization ${result}`);
  }

  state.needs.publish_ui_desktop.result = 'success';
  const projection = source.jobs.release_status.steps.find(step => step.name === 'Project release status facts');
  assert.equal(String(evaluate(projection.env.DESKTOP_ORIGIN_RUN_ID, state)), '42');

  state.inputs.environment = 'production';
  Object.assign(state.needs.plan.outputs, { deploy_ui_desktop_mode: 'build_and_publish' });
  state.needs.prepare_ui.result = 'success';
  assert.equal(evaluate(finalize.if, state), true);
  state.needs.prepare_ui.result = 'failure';
  assert.equal(evaluate(finalize.if, state), false, 'standard preparation still required');
});

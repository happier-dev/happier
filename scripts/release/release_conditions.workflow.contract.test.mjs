import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';

const workflow = parse(readFileSync(new URL('../../.github/workflows/release-channel.yml', import.meta.url), 'utf8'));
const ci = parse(readFileSync(new URL('../../.github/workflows/tests.yml', import.meta.url), 'utf8'));

// Like the existing workflow contracts, evaluate only the expressions these jobs use.
function evaluate(expression, inputs, needs) {
  return Function('inputs', 'needs', 'always', `return (${expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '')});`)(inputs, needs, () => true);
}

function context({ waive_ci = false, resume = false, dry_run = false } = {}) {
  const needs = Object.fromEntries(Object.keys(workflow.jobs).map(id => [id, { result: 'success', outputs: {} }]));
  Object.assign(needs.plan.outputs, {
    publish_server_runtime_needed: 'true', publish_ui_web_needed: 'true',
    publish_cli_binaries_needed: 'true', publish_stack: 'true',
    publish_docker_needed: 'true', publish_npm_needed: 'true', publish_homebrew_tap_needed: 'true',
    npm_publish_cli_needed: 'true', npm_publish_stack_needed: 'true', npm_publish_server_needed: 'true',
  });
  Object.assign(needs.verify_candidates.outputs, { cli_verified: 'true', stack_verified: 'true', server_verified: 'true' });
  needs.deploy_plan.outputs.deploy_ui_expo_action = 'native_submit';
  needs.publish_cli_binaries.outputs.version = '0.2.27';
  return { needs, inputs: { waive_ci, resume_run_id: resume ? '46757004913' : '', dry_run,
    shared_ci_result: waive_ci ? 'skipped' : 'success', environment: 'production' } };
}

test('admission reaches its CI decision owner and requested publishers run for fresh, waived, and resumed releases', () => {
  const publishers = Object.entries(workflow.jobs).filter(([id]) => id.startsWith('publish_'));
  assert.ok(publishers.length > 0);
  for (const waive_ci of [false, true]) for (const resume of [false, true]) for (const dry_run of [false, true]) {
    const { inputs, needs } = context({ waive_ci, resume, dry_run });
    const scenario = JSON.stringify({ waive_ci, resume, dry_run });
    const admitted = evaluate(workflow.jobs.release_admission.if, inputs, needs);
    if (!dry_run) assert.equal(admitted, true, `admission must reach admit-release.mjs: ${scenario}`);
    needs.release_admission.result = admitted ? 'success' : 'skipped';
    // Candidate preparation is downstream of admission, as on Actions.
    needs.prepare_release_candidate.result = admitted && !dry_run ? 'success' : 'skipped';
    for (const [id, job] of publishers) assert.equal(evaluate(job.if, inputs, needs), !dry_run, `${id}: ${scenario}`);
  }
});

test('admission owns failed or skipped CI results instead of its job condition re-deciding them', () => {
  for (const shared_ci_result of ['failure', 'cancelled', 'skipped']) {
    const { inputs, needs } = context();
    inputs.shared_ci_result = shared_ci_result;
    assert.equal(evaluate(workflow.jobs.release_admission.if, inputs, needs), true, shared_ci_result);
  }
  const { inputs, needs } = context();
  needs.plan.result = 'failure';
  assert.equal(evaluate(workflow.jobs.release_admission.if, inputs, needs), false);
});

test('completed npm and Docker resume work is skipped while unfinished work remains eligible', () => {
  const { inputs, needs } = context({ resume: true, waive_ci: true });
  for (const [id, output] of [['publish_npm', 'npm_complete'], ['publish_docker', 'docker_complete']]) {
    assert.equal(evaluate(workflow.jobs[id].if, inputs, needs), true, id);
    needs.resolve_resume.outputs[output] = 'true';
    assert.equal(evaluate(workflow.jobs[id].if, inputs, needs), false, id);
  }
});

test('every workflow change selects the CI release contracts lane', () => {
  assert.ok(ci.on.push);
  assert.ok(ci.on.pull_request);
  assert.equal(ci.on.push.paths, undefined);
  assert.equal(ci.on.pull_request.paths, undefined);
  const filter = ci.jobs.ci_plan.steps.find(step => step.id === 'changes');
  assert.ok(parse(filter.with.filters).release_contracts.includes('.github/**'));
  const job = ci.jobs['release-contracts'];
  const admitted = Function('inputs', 'needs', `return (${job.if.replace(/^\$\{\{\s*|\s*\}\}$/g, '')});`);
  assert.equal(admitted({}, { ci_plan: { outputs: { run_release_contracts: 'true' } } }), true);
  assert.ok(job.steps.some(step => step.run?.includes('test:release:contracts')));
});

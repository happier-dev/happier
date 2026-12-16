import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';

const workflow = () => parse(readFileSync(new URL('../../.github/workflows/release-channel.yml', import.meta.url), 'utf8'));

function context(source) {
  const state = {
    inputs: { dry_run: false, force_deploy: false, environment: 'production' },
    needs: Object.fromEntries(Object.keys(source.jobs).map((id) => [id, {
      result: 'success', outputs: new Proxy({}, { get: (value, key) => value[key] ?? '' }),
    }])),
  };
  state.needs.plan.outputs.publish_plugins = '[]';
  return state;
}

function evaluate(expression, { inputs, needs }) {
  const body = expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '');
  return Function('inputs', 'needs', 'always', `return (${body});`)(inputs, needs, () => true);
}

test('accepted completed Docker writes are skipped through admitted resume evidence', () => {
  const source = workflow();
  for (const [jobName, completion] of [['publish_docker', 'docker_complete']]) {
    const state = context(source);
    state.needs.plan.outputs.publish_cli = 'true';
    state.needs.verify_candidates.outputs.cli_verified = 'true';
    assert.equal(evaluate(source.jobs[jobName].if, state), true, `${jobName} fresh write remains enabled`);
    state.needs.plan.outputs[`resume_${completion}`] = 'true';
    assert.equal(evaluate(source.jobs[jobName].if, state), false, `${jobName} must not repeat an accepted completed write`);
    assert.ok(source.jobs[jobName].needs.includes('plan'));
    state.needs.plan.outputs[`resume_${completion}`] = 'false';
    state.needs.plan.result = 'failure';
    assert.equal(evaluate(source.jobs[jobName].if, state), false, `${jobName} rejects failed resume admission`);
  }
});

test('skipped completed deploys still request fresh external verification rather than treating acceptance as verified', () => {
  const source = workflow();
  for (const surface of ['ui', 'server', 'website', 'docs']) {
    const state = context(source);
    const identity = source.jobs.release_verify.steps.find((step) => step.name === 'Verify release candidate identity');
    const flag = identity.env[`VERIFY_DEPLOY_${surface.toUpperCase()}`];
    assert.equal(evaluate(flag, state), true, `fresh production ${surface}`);
    state.needs[`deploy_${surface}`].result = 'skipped';
    assert.equal(evaluate(flag, state), false, `unrequested ${surface}`);
    if (surface === 'ui') state.needs.plan.outputs.deploy_ui_resume_complete = 'true';
    else state.needs.plan.outputs[`resume_deploy_${surface}_complete`] = 'true';
    assert.equal(evaluate(flag, state), true, `accepted completed ${surface} requires verification`);
    if (surface === 'ui') {
      state.inputs.environment = 'preview';
      assert.equal(evaluate(flag, state), false, 'preview preserves the existing UI deploy verification scope');
    }
  }
});

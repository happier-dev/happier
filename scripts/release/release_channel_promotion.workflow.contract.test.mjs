import { devIosNodeIds, planGraph } from '../pipeline/release/release-graph.mjs';
import { evaluate as evaluateCondition } from './releaseConditionsTestkit.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';

const { jobs } = parse(readFileSync(new URL('../../.github/workflows/release-channel.yml', import.meta.url), 'utf8'));
const evaluate = (expression, needs, environment = 'preview') => evaluateCondition(expression, { dry_run: false, resume_run_id: '', environment }, needs);
function ancestors(id, seen = new Set(), visiting = new Set()) {
  assert.ok(jobs[id], `unknown dependency ${id}`);
  assert.ok(!visiting.has(id), `dependency cycle at ${id}`);
  visiting.add(id);
  for (const parent of jobs[id].needs ?? []) {
    if (seen.has(parent)) continue;
    ancestors(parent, seen, visiting);
    seen.add(parent);
  }
  visiting.delete(id);
  return seen;
}
for (const id of Object.keys(jobs)) ancestors(id);

test('channel branches move only after every selected publication and deployment settles successfully', () => {
  const effects = Object.keys(jobs).filter((id) => /^(publish_|deploy_)/.test(id) && id !== 'deploy_plan');
  for (const [id, environment] of [['promote_main', 'production']]) {
    const dependencies = ancestors(id);
    for (const effect of effects) {
      assert.ok(dependencies.has(effect), `${id} must wait for ${effect}`);
    }
    assert.ok(!ancestors('plan').has(id), 'candidate publication must precede channel promotion');
    const needs = Object.fromEntries(Object.keys(jobs).map((name) => [name, { result: 'success', outputs: {} }]));
    assert.equal(evaluate(jobs[id].if, needs, environment), true);
    needs.release_graph.result = 'failure';
    needs.release_verify.result = 'skipped';
    assert.equal(evaluate(jobs[id].if, needs, environment), false, 'failed CLI finalization cannot advance the channel');
    needs.release_graph.result = 'success';
    needs.release_verify.result = 'success';
    for (const effect of effects) {
      needs[effect].result = 'failure';
      assert.equal(evaluate(jobs.release_verify.if, needs, environment), false, `${effect} failure cannot pass channel verification`);
      needs.release_verify.result = 'skipped';
      assert.equal(evaluate(jobs[id].if, needs, environment), false, `${effect} failure cannot advance the channel`);
      needs.release_verify.result = 'success';
      needs[effect].result = 'skipped';
      assert.equal(evaluate(jobs[id].if, needs, environment), true, `${effect} may be unselected or completed on resume`);
      needs[effect].result = 'success';
    }
  }
});

test('GitHub Latest is promoted only after the production channel and final status observes it', () => {
  assert.ok(jobs.promote_github_latest, 'Latest has a post-channel promotion step');
  assert.ok(ancestors('promote_github_latest').has('promote_main'));
  const needs = Object.fromEntries(Object.keys(jobs).map((id) => [id, { result: 'success', outputs: {} }]));
  assert.equal(evaluate(jobs.promote_github_latest.if, needs, 'production'), true);
  for (const result of ['failure', 'skipped', 'cancelled']) {
    needs.promote_main.result = result;
    assert.equal(evaluate(jobs.promote_github_latest.if, needs, 'production'), false);
  }
  needs.promote_main.result = 'success';
  assert.equal(evaluate(jobs.promote_github_latest.if, needs, 'preview'), false, 'prereleases cannot be GitHub Latest');
  for (const id of ['promote_main', 'promote_github_latest']) assert.ok(jobs.release_status.needs.includes(id));
});

test('terminal release gates consume graph publication outcomes while TestFlight stays asynchronous', () => {
  for (const id of ['release_verify', 'release_status', 'promote_main', 'promote_github_latest', 'advance_release_issues']) {
    assert.ok(ancestors(id).has('release_graph'), `${id} must retain graph publication evidence`);
  }
  const graph = planGraph({ environment: 'production', uiExpoAction: 'full', deployTargets: ['cli', 'ui'] });
  const { deps } = graph.find(({ id }) => id === 'terminal:main');
  assert.ok(deps.includes('mobile:publish-ota') && deps.includes('mobile:publish-apk'));
  assert.ok(deps.includes('mobile:submit-ios') && deps.includes('mobile:submit-android'));
  assert.ok(!deps.includes('mobile:testflight'));
});

test('dev TestFlight is dispatched after its original build and submit', () => {
  const graph = planGraph({ environment: 'dev', deployTargets: ['ui'] }, { resumeNodeIds: devIosNodeIds(true) });
  const testflight = graph.find(({ id }) => id === 'mobile:testflight');
  assert.equal(testflight.detach, true);
  assert.equal(testflight.nonBlocking, true);
  assert.deepEqual(testflight.deps, ['mobile:build-ios', 'mobile:submit-ios']);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
function plan(extra) {
  const result = spawnSync(process.execPath, [
    'scripts/pipeline/release/resolve-bump-plan.mjs',
    '--environment', 'production', '--bump-preset', 'none', '--deploy-targets', 'ui',
    '--changed-ui', 'true', '--changed-cli', 'false', '--changed-stack', 'false',
    '--changed-server', 'false', '--changed-website', 'false', '--changed-shared', 'true',
    ...extra,
  ], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
for (const mode of ['native', 'native_submit']) {
  test(`${mode} with desktop none excludes web even with UI/shared changes`, () => {
    assert.equal(plan(['--ui-expo-action', mode, '--desktop-mode', 'none']).publish_ui_web, false);
  });
}
test('web remains selected for ordinary UI releases and full mode', () => {
  assert.equal(plan([]).publish_ui_web, true);
  assert.equal(plan(['--ui-expo-action', 'full', '--desktop-mode', 'none']).publish_ui_web, true);
});
test('explicit web exclusion is respected for all UI modes', () => {
  assert.equal(plan(['--publish-ui-web', 'false', '--ui-expo-action', 'full']).publish_ui_web, false);
});

test('native-only planning output suppresses web publication and deployment; resume consumes admitted web', () => {
  const workflow = parse(readFileSync(new URL('../../.github/workflows/release-channel-plan.yml', import.meta.url), 'utf8'));
  const inputs = { deploy_targets: 'ui', ui_expo_action: 'native_submit', desktop_mode: 'none', publish_ui_web: true, environment: 'production' };
  const needs = {};
  const steps = { request: { outputs: { request_json: JSON.stringify(inputs) } }, resolve_resume: { outputs: {} }, bump_plan: { outputs: { publish_ui_web: String(plan(['--ui-expo-action', 'native_submit']).publish_ui_web) } } };
  const expression = workflow.jobs.plan.outputs.publish_ui_web_needed.replace(/^\$\{\{\s*|\s*\}\}$/g, '');
  const selected = evaluate(workflow.jobs.plan.outputs.publish_ui_web_needed, inputs, needs, {}, steps);
  assert.equal(String(selected), 'false');
  const deployed = evaluate(workflow.jobs.plan.outputs.deploy_ui_web, inputs, needs, {}, steps);
  assert.ok(deployed === false || deployed === 'false' || deployed === undefined);
  steps.resolve_resume.outputs = { deploy_ui_complete: 'true', deploy_ui_intent_recorded: 'true', deploy_ui_web_requested: 'false', deploy_ui_expo_action: 'native_submit', deploy_ui_desktop_mode: 'none' };
  assert.equal(evaluate(workflow.jobs.plan.outputs.deploy_ui_resume_complete, inputs, needs, {}, steps), true, 'completed native-only deployment resumes without requiring web');
  steps.resolve_resume.outputs = { ui_web_requested: 'true', deploy_ui_web_requested: 'true' };
  assert.equal(String(evaluate(workflow.jobs.plan.outputs.publish_ui_web_needed, inputs, needs, {}, steps)), 'true');
  const resumed = evaluate(workflow.jobs.plan.outputs.deploy_ui_web, inputs, needs, {}, steps);
  assert.ok(resumed === true || resumed === 'true');
});

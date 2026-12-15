import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { planGraph } from '../pipeline/release/release-graph.mjs';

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

test('native-only planning excludes web and resume can reuse an admitted web candidate', () => {
  const request = { environment: 'production', deployTargets: ['ui'], uiExpoAction: 'native_submit',
    bumpPlan: { publish_ui_web_needed: plan(['--ui-expo-action', 'native_submit']).publish_ui_web } };
  const ids = (input) => planGraph(input).map(({ id }) => id);
  assert.ok(ids(request).includes('mobile:submit-android'));
  assert.ok(!ids(request).includes('deploy:ui'));
  const resumed = ids({ ...request, resumeVersions: { 'ui-web': '1.2.3' } });
  assert.ok(resumed.includes('ui-web:verify'));
  assert.ok(resumed.includes('deploy:ui'));
  assert.ok(!resumed.includes('ui-web:build'));
});

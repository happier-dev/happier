import { readFileSync as readChannelPlanFile } from 'node:fs';
import { parse as parseChannelPlan } from 'yaml';
const channelPlan = parseChannelPlan(readChannelPlanFile(new URL('../../.github/workflows/release-channel-plan.yml', import.meta.url), 'utf8')).jobs.plan;
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test from 'node:test';
import YAML from 'yaml';
import { createReleaseCliDryRunEnv, RELEASE_CLI_DRY_RUN_TIMEOUT_MS } from './releaseCliDryRunTestkit.mjs';
import { evaluate } from './releaseConditionsTestkit.mjs';

const repoRoot = resolve(import.meta.dirname, '../..');
const sourceSha = '2'.repeat(40);
const otherSha = '5'.repeat(40);
const version = '0.2.99';

test('workflow candidate planning loads before package installation', () => {
  const root = mkdtempSync(resolve(tmpdir(), 'happier-ui-web-planning-'));
  try {
    // The planning job has checked-in tooling and the release-ring CJS catalog,
    // but no installed workspace dependencies or built workspace packages.
    for (const relative of ['scripts/pipeline', 'scripts/plugins', 'packages/release-runtime/releaseRings.cjs']) {
      const source = resolve(repoRoot, relative);
      if (!existsSync(source)) continue;
      const destination = resolve(root, relative);
      mkdirSync(resolve(destination, '..'), { recursive: true });
      cpSync(source, destination, { recursive: true });
    }
    const result = spawnSync(process.execPath, [resolve(root, 'scripts/pipeline/release/resolve-ui-web-candidate.mjs'),
      '--environment', 'production', '--web-selected', 'false', '--source-sha', sourceSha], {
      cwd: root, encoding: 'utf8', timeout: RELEASE_CLI_DRY_RUN_TIMEOUT_MS,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).reuseVersion, '');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function plan(stub, extra = []) {
  return spawnSync(process.execPath, [resolve(repoRoot, 'scripts/pipeline/run.mjs'), 'release',
    '--confirm', 'release dev to main', '--repository', 'happier-dev/happier',
    '--deploy-environment', 'production', '--deploy-targets', 'ui',
    '--ui-expo-action', 'none', '--desktop-mode', 'none',
    '--release-notes-id', 'test-release', '--operation-id', 'rel_web_collision',
    '--dry-run', '--json', ...extra], {
    cwd: repoRoot, env: stub.env, encoding: 'utf8', timeout: RELEASE_CLI_DRY_RUN_TIMEOUT_MS,
  });
}

test('public planning rejects a selected immutable web version from another source before emitting transport', () => {
  const stub = createReleaseCliDryRunEnv(process.env, { uiWebVersion: version, uiWebTagSha: otherSha });
  try {
    const result = plan(stub);
    assert.notEqual(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), '');
    assert.match(result.stderr, /UI_WEB_VERSION_SOURCE_CONFLICT:/);
    assert.match(result.stderr, /ui-web-v0\.2\.99/);
    assert.match(result.stderr, new RegExp(otherSha));
    assert.match(result.stderr, new RegExp(sourceSha));
  } finally { stub.cleanup(); }
});

for (const tagSha of [undefined, sourceSha]) {
  test(`public planning accepts selected web with ${tagSha ? 'the same immutable source' : 'an unpublished exact version'}`, () => {
    const stub = createReleaseCliDryRunEnv(process.env, { uiWebVersion: version, uiWebTagSha: tagSha });
    try {
      const result = plan(stub);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(JSON.parse(result.stdout).authorizedPromotionSourceSha, sourceSha);
    } finally { stub.cleanup(); }
  });
}

for (const action of ['native', 'native_submit']) {
  test(`public planning ignores web collision when only ${action} is selected`, () => {
    const stub = createReleaseCliDryRunEnv(process.env, { uiWebVersion: version, uiWebTagSha: otherSha });
    try {
      const result = plan(stub, ['--ui-expo-action', action]);
      assert.equal(result.status, 0, result.stderr);
    } finally { stub.cleanup(); }
  });
}

test('the workflow candidate command emits the same-source version and preserves an admitted resume', () => {
  const stub = createReleaseCliDryRunEnv(process.env, { uiWebVersion: version, uiWebTagSha: sourceSha });
  const run = (extra) => spawnSync(process.execPath, [resolve(repoRoot, 'scripts/pipeline/release/resolve-ui-web-candidate.mjs'),
    '--environment', 'production', '--web-selected', 'true', '--source-sha', sourceSha, ...extra], {
    cwd: repoRoot, env: stub.env, encoding: 'utf8', timeout: RELEASE_CLI_DRY_RUN_TIMEOUT_MS,
  });
  try {
    const same = run([]);
    assert.equal(same.status, 0, same.stderr);
    assert.equal(JSON.parse(same.stdout).reuseVersion, version);
    const resumed = run(['--resume-version', '0.2.98']);
    assert.equal(resumed.status, 0, resumed.stderr);
    assert.equal(JSON.parse(resumed.stdout).reuseVersion, '0.2.98');
  } finally { stub.cleanup(); }
});

test('channel planning sends an existing same-source web version through signed immutable reuse', () => {
  const jobs = YAML.parse(readFileSync(resolve(repoRoot, '.github/workflows/release-channel.yml'), 'utf8')).jobs;
  const candidate = channelPlan.steps.find(step => step.id === 'ui_web_candidate');
  assert.ok(candidate);
  assert.equal(candidate.env.WEB_SELECTED, '${{ steps.bump_plan.outputs.publish_ui_web }}');
  assert.equal(candidate.env.SOURCE_SHA, '${{ steps.planning_source.outputs.source_sha }}');
  assert.equal(candidate.env.RESUME_VERSION, '${{ steps.resolve_resume.outputs.ui_web_version }}');
  assert.match(candidate.run, /resolve-ui-web-candidate\.mjs/);
  assert.equal(channelPlan.outputs.reuse_ui_web_version, '${{ steps.ui_web_candidate.outputs.reuse_version }}');
  assert.equal(evaluate(jobs.publish_ui_web.with.resume_version, {}, { plan: { outputs: { value: JSON.stringify({ resume_ui_web_version: '', reuse_ui_web_version: version }) } } }), version);
  assert.equal(evaluate(jobs.publish_ui_web.with.resume_version, {}, { plan: { outputs: { value: JSON.stringify({ resume_ui_web_version: '0.2.98', reuse_ui_web_version: version }) } } }), '0.2.98');
});

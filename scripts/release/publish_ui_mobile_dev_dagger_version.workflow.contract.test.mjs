import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');

test('publish-ui-mobile-dev installs the Dagger CLI version declared by the local module', () => {
  const workflow = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'publish-ui-mobile-dev.yml'), 'utf8');
  const daggerConfig = JSON.parse(fs.readFileSync(path.join(repoRoot, 'dagger', 'dagger.json'), 'utf8'));
  const expectedVersion = String(daggerConfig.engineVersion ?? '').replace(/^v/, '');

  assert.match(expectedVersion, /^\d+\.\d+\.\d+$/);
  assert.match(workflow, new RegExp(`version:\\s*["']${expectedVersion.replaceAll('.', '\\.')}["']`));
});

test('dev APK publishing uses a fresh write-scoped App token after the native build', () => {
  const workflow = YAML.parse(fs.readFileSync(path.join(repoRoot, '.github/workflows/publish-ui-mobile-dev.yml'), 'utf8'));
  const steps = workflow.jobs.publish.steps;
  const builds = steps.filter((step) => step.run?.includes('node scripts/pipeline/run.mjs ui-mobile-release'));
  assert.equal(builds.length, 2, 'cloud and local build paths must share the publication boundary');
  for (const build of builds) {
    assert.match(build.run, /--publish-apk-release false/);
  }
  const token = steps.find((step) => step.name === 'Create GitHub App token (APK publishing)');
  const publish = steps.find((step) => step.name === 'Publish built dev APK');
  assert.ok(token && publish);
  assert.equal(token.with['permission-contents'], 'write');
  assert.ok(steps.indexOf(token) > Math.max(...builds.map((step) => steps.indexOf(step))));
  assert.ok(steps.indexOf(publish) > steps.indexOf(token));
  assert.equal(publish.env.GH_TOKEN, '${{ steps.apk_token.outputs.token }}');
  assert.match(publish.run, /scripts\/pipeline\/expo\/publish-apk-release\.mjs/);
  assert.match(publish.run, /--target-sha "\$AUTHORIZED_SHA"/);
  assert.match(publish.run, /--release-message(?:=|\s+)"\$RELEASE_MESSAGE"/);
});

test('legacy local fingerprint admission reads with the existing read token and unchanged builds skip APK publication', () => {
  const workflow = YAML.parse(fs.readFileSync(path.join(repoRoot, '.github/workflows/publish-ui-mobile-dev.yml'), 'utf8'));
  const steps = workflow.jobs.publish.steps;
  const readToken = steps.find(step => step.id === 'app_token');
  const localBuild = steps.find(step => step.run?.includes('--native-local-runtime dagger'));
  const publish = steps.find(step => step.name === 'Publish built dev APK');
  assert.equal(readToken.with['permission-contents'], 'read');
  assert.equal(localBuild.env.GH_TOKEN, '${{ steps.app_token.outputs.token }}');
  assert.match(publish.run, /--build-json "\/tmp\/eas_build\.json"/);
  const root = fs.mkdtempSync(path.join(tmpdir(), 'dev-native-skip-'));
  try {
    const result = path.join(root, 'build.json');
    const summary = path.join(root, 'summary');
    fs.writeFileSync(result, JSON.stringify({ mode: 'local', platform: 'android', skipped: true }));
    const run = spawnSync('bash', ['-c', publish.run.replaceAll('/tmp/eas_build.json', result)], {
      cwd: root, env: { ...process.env, GITHUB_STEP_SUMMARY: summary, EAS_BUILDER: 'eas_local' }, encoding: 'utf8',
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(fs.readFileSync(summary, 'utf8'), /fingerprint unchanged/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import YAML from 'yaml';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const KEYS = { POSTHOG_API_KEY: 'phc_test', SENTRY_DSN: `https://${'a'.repeat(32)}@o1.ingest.de.sentry.io/1` };

const BUILDS = {
  desktop: ['scripts/pipeline/run.mjs', 'tauri-build-updater-artifacts', '--secrets-source', 'env'],
  mobile: ['scripts/pipeline/run.mjs', 'ui-mobile-release', '--action', 'native', '--platform', 'android',
    '--profile', 'production', '--native-build-mode', 'local', '--secrets-source', 'env'],
  'over-the-air update': ['scripts/pipeline/expo/ota-update.mjs', '--phase', 'prepare', '--platform', 'android'],
};

// The PATH holds no tools, so a run that passes the key check stops at its first build command.
function runProductionBuild([script, ...args], env, { ci = 'true' } = {}) {
  return spawnSync(process.execPath, [path.join(repoRoot, script), ...args, '--environment', 'production'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { PATH: '/nonexistent', HOME: '/nonexistent', GITHUB_ACTIONS: ci, EXPO_TOKEN: 'test', ...env },
  });
}

for (const [name, build] of Object.entries(BUILDS)) {
  test(`a production ${name} build refuses missing or wrong public app keys before building`, () => {
    for (const [variable, wrong] of [['POSTHOG_API_KEY', ''], ['POSTHOG_API_KEY', 'phx_personal_api_key'], ['SENTRY_DSN', ''], ['SENTRY_DSN', 'not-a-dsn']]) {
      const result = runProductionBuild(build, { ...KEYS, [variable]: wrong });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, new RegExp(`${variable} is missing`), `${variable}=${JSON.stringify(wrong)} must be refused`);
    }
    assert.doesNotMatch(runProductionBuild(build, { ...KEYS, POSTHOG_API_KEY: 'phx_personal_api_key' }).stderr, /phx_personal_api_key/,
      'a misplaced private key must not reach the log');
    assert.doesNotMatch(runProductionBuild(build, KEYS).stderr, /is missing/);
    // A fork or a maintainer building outside the release workflows may ship without them.
    assert.doesNotMatch(runProductionBuild(build, {}, { ci: '' }).stderr, /is missing/);
  });
}

test('every app build job that compiles in GitHub Actions passes the public app key variables', () => {
  const read = (file) => YAML.parse(fs.readFileSync(path.join(repoRoot, '.github/workflows', file), 'utf8')).jobs;
  const mobile = read('build-ui-mobile-local.yml');
  const jobs = [read('build-tauri.yml').build, mobile.build_android, mobile.build_ios, mobile.ota_update,
    read('promote-ui.yml').validate_candidate, read('publish-ui-mobile-dev.yml').prepare_ota];
  for (const job of jobs) {
    assert.equal(job.env.POSTHOG_API_KEY, '${{ vars.POSTHOG_API_KEY }}');
    assert.equal(job.env.SENTRY_DSN, '${{ vars.SENTRY_DSN }}');
  }
});

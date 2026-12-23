import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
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


function runGraphBuild({ id, controlRoot, output, env, environment = 'production', ci = 'true' }) {
  // Run the real graph executor in a child so its build subprocess output is observable.
  return spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import { join } from 'node:path';
    import { createReleaseNodeExecutor } from './scripts/pipeline/release/release-node.mjs';
    import { RELEASE_NODES } from './scripts/pipeline/release/release-graph.mjs';
    const [id, controlRoot, output, environment] = process.argv.slice(1);
    const executor = createReleaseNodeExecutor({
      controlRoot,
      candidateRoot: async () => controlRoot,
      trustedRoot: async () => controlRoot,
      env: process.env,
      secrets: async () => ({ env: process.env, secretValues: [] }),
      artifactDir: () => join(output, 'artifact'),
    });
    await executor.execute(RELEASE_NODES.find(node => node.id === id), {
      admitted: {
        environment, repository: 'happier-dev/happier', sourceSha: 'a'.repeat(40),
        versions: { desktop: '1.2.3', mobile: '1.2.3' }, baseVersions: { desktop: '1.2.3' },
      },
    });
  `, id, controlRoot, output, environment], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { PATH: '/nonexistent', HOME: '/nonexistent', GITHUB_ACTIONS: ci, ...env },
  });
}

for (const [id, worker] of [
  ['desktop:build-linux-x86_64', 'tauri/build-updater-artifacts'],
  ['mobile:build-android', 'expo/native-build'],
  ['mobile:prepare-ota', null],
]) {
  test(`the ${id} executor refuses invalid production app keys before handing off to the build`, (t) => {
    const output = fs.mkdtempSync(path.join(os.tmpdir(), 'happier-production-app-keys-'));
    t.after(() => fs.rmSync(output, { recursive: true, force: true }));
    // Native workers stop at the process boundary. OTA runs its real worker with
    // no build tools on PATH and stops at the first fingerprint or Git command.
    const controlRoot = worker ? path.join(output, 'control') : repoRoot;
    if (worker) {
      const file = path.join(controlRoot, 'scripts/pipeline', `${worker}.mjs`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `
        console.log('native build reached', JSON.stringify([
          process.env.EXPO_PUBLIC_POSTHOG_KEY, process.env.EXPO_PUBLIC_SENTRY_DSN,
        ]));
        process.exit(31);
      `);
    }
    const run = (env, options) => runGraphBuild({ id, controlRoot, output, env, ...options });
    const good = run(KEYS);
    assert.notEqual(good.status, 0);
    if (worker) {
      assert.match(good.stdout, /native build reached/);
    } else {
      assert.match(good.stderr, /spawnSync (?:yarn|git) ENOENT/);
    }

    for (const [variable, wrong] of [
      ['POSTHOG_API_KEY', ''], ['POSTHOG_API_KEY', 'phx_personal_api_key'],
      ['SENTRY_DSN', ''], ['SENTRY_DSN', 'not-a-dsn'],
    ]) {
      const result = run({ ...KEYS, [variable]: wrong });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, new RegExp(`${variable} is missing`));
      assert.doesNotMatch(result.stdout, /native build reached/);
      assert.doesNotMatch(result.stderr, /phx_personal_api_key|spawnSync (?:yarn|git) ENOENT/);
    }

    if (worker) {
      assert.ok(good.stdout.includes(JSON.stringify([KEYS.POSTHOG_API_KEY, KEYS.SENTRY_DSN])));
    }
    const local = run({}, { ci: '' });
    assert.match(local.stderr, /POSTHOG_API_KEY is missing.*SENTRY_DSN is missing/u);
    assert.doesNotMatch(local.stdout, /native build reached/);
    assert.doesNotMatch(local.stderr, /spawnSync (?:yarn|git) ENOENT/);

    const dev = run({}, { environment: 'dev', ci: '' });
    if (worker) {
      assert.match(dev.stdout, /native build reached/);
    } else {
      assert.match(dev.stderr, /spawnSync (?:yarn|git) ENOENT/);
    }
  });
}

test('every app build job that compiles in GitHub Actions passes the public app key variables', () => {
  const read = (file) => YAML.parse(fs.readFileSync(path.join(repoRoot, '.github/workflows', file), 'utf8')).jobs;
  const graph = read('release.yml');
  const appBuildEnvs = [
    read('build-tauri.yml').build.env,
    ...[graph.release_node_linux_untrusted, graph.release_node_ui].map((job) =>
      job.steps.find((step) => /node scripts\/pipeline\/run\.mjs release-node --request\b/.test(step.run ?? '')).env),
  ];
  for (const env of appBuildEnvs) {
    assert.equal(env.POSTHOG_API_KEY, '${{ vars.POSTHOG_API_KEY }}');
    assert.equal(env.SENTRY_DSN, '${{ vars.SENTRY_DSN }}');
  }
});

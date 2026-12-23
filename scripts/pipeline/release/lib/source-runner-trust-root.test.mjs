import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  SOURCE_RUNNER_PUBLIC_KEY_EXPO_ENV,
  SOURCE_RUNNER_PUBLIC_KEY_FILE_OPTION,
  readSourceRunnerPublicKey,
  resolveRunnerReleaseAssetsDir,
  resolveSourceRunnerServerDefine,
  withoutSourceRunnerPublicKey,
} from './source-runner-trust-root.mjs';
import { resolveUiWebExportEnv } from '../build-ui-web-bundle.mjs';
import { resolveBaseTauriEnv } from '../../tauri/build-updater-artifacts.mjs';
import { resolveOtaEasCommandEnv } from '../../expo/ota-update.mjs';
import { resolveEasBuildProfileEnv } from '../../expo/resolve-eas-build-profile-env.mjs';
import { buildStackTauriExportEnv, buildStackWebExportEnv } from '../../../../apps/stack/scripts/utils/ui/ui_export_env.mjs';
import { buildExpoDevEnv } from '../../../../apps/stack/scripts/utils/dev/expo_dev.mjs';

const repoRoot = resolve(import.meta.dirname, '..', '..', '..', '..');
const NAME = SOURCE_RUNNER_PUBLIC_KEY_EXPO_ENV;
// A test-only public key line (zero key bytes); builders must never pass any inherited value through.
const KEY_LINE = Buffer.concat([Buffer.from('Ed'), Buffer.alloc(40, 1)]).toString('base64');
const inherited = Object.freeze({ PATH: process.env.PATH ?? '', [NAME]: KEY_LINE });

test('the app reads its source Runner key from the variable the builders own', () => {
  const adapter = readFileSync(join(repoRoot, 'apps/ui/sources/sync/domains/ephemeralRunner/package/runnerArtifactTrustRoots.ts'), 'utf8');
  // Expo inlines only a literal `process.env.EXPO_PUBLIC_*` member read.
  assert.ok(adapter.includes(`process.env.${NAME}`));
});

test('every release and Stack UI builder blanks a source Runner key inherited from its caller', () => {
  const builders = {
    'scripts/pipeline/release/build-ui-web-bundle.mjs': resolveUiWebExportEnv({ baseEnv: inherited, channel: 'stable' }),
    // Tauri children run with process.env overlaid by this base env.
    'scripts/pipeline/tauri/build-updater-artifacts.mjs': { ...inherited, ...resolveBaseTauriEnv({ environment: 'production', baseEnv: inherited }) },
    'scripts/pipeline/expo/ota-update.mjs': resolveOtaEasCommandEnv({ baseEnv: inherited, appEnvironment: 'production',
      nodeEnvironment: 'production', updateLane: 'production', isAlpha: false, injectedEnv: {} }),
    'apps/stack buildStackWebExportEnv': buildStackWebExportEnv({ baseEnv: inherited }),
    'apps/stack buildStackTauriExportEnv': buildStackTauriExportEnv({ baseEnv: inherited, tauriServerUrl: 'https://home.example.test' }),
    // The Stack's Metro dev server (web and dev client) bundles on request.
    'apps/stack buildExpoDevEnv': buildExpoDevEnv({ baseEnv: inherited, apiServerUrl: 'http://localhost:3010', wantDevClient: true,
      wantWeb: true, stackMode: true, stackName: 'qa' }),
  };
  for (const [builder, env] of Object.entries(builders)) {
    assert.equal(env[NAME], '', builder);
  }
});

test('every EAS build profile blanks the source Runner key', () => {
  const easJsonPath = join(repoRoot, 'apps/ui/eas.json');
  const profiles = Object.keys(JSON.parse(readFileSync(easJsonPath, 'utf8')).build);
  assert.ok(profiles.length > 0);
  for (const profileId of profiles) {
    // EAS refuses an empty value, so the profiles set a space. It must be set, to override an inherited key.
    const value = resolveEasBuildProfileEnv({ easJsonPath, profileId })[NAME];
    assert.equal(typeof value, 'string', profileId);
    assert.equal(value.trim(), '', profileId);
  }
});

test('the Docker web app stage blanks the source Runner key before its Expo export', () => {
  const dockerfile = readFileSync(join(repoRoot, 'Dockerfile'), 'utf8');
  const stageStart = dockerfile.indexOf(' AS webapp-builder');
  const exportAt = dockerfile.indexOf('expo export', stageStart);
  assert.ok(stageStart > 0 && exportAt > stageStart);
  assert.match(dockerfile.slice(stageStart, exportAt), new RegExp(`^ENV ${NAME}=""$`, 'mu'));
});

test('an empty inherited value keeps apps/ui/.env files from supplying a key to the export', () => {
  // Expo's export loads apps/ui/.env* through @expo/env; it is the dotenv boundary.
  const { loadProjectEnv } = createRequire(join(repoRoot, 'apps/ui/package.json'))('@expo/env');
  const project = mkdtempSync(join(tmpdir(), 'happier-source-runner-dotenv-'));
  try {
    writeFileSync(join(project, '.env'), `${NAME}=${KEY_LINE}\n`);
    const unblanked = { NODE_ENV: 'production' };
    loadProjectEnv(project, { systemEnv: unblanked, force: true, silent: true });
    assert.equal(unblanked[NAME], KEY_LINE, 'fixture .env must reach the loader');
    const blanked = withoutSourceRunnerPublicKey({ NODE_ENV: 'production' });
    loadProjectEnv(project, { systemEnv: blanked, force: true, silent: true });
    assert.equal(blanked[NAME], '');
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('a source builder compiles in only a public key from the file its explicit option names', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'happier-source-runner-key-'));
  try {
    assert.equal(await readSourceRunnerPublicKey({ [NAME]: KEY_LINE }), null, 'never inherited from the environment');
    const publicKeyFile = join(dir, 'runner.pub');
    writeFileSync(publicKeyFile, `untrusted comment: minisign public key\n${KEY_LINE}\n`);
    const key = await readSourceRunnerPublicKey({ [SOURCE_RUNNER_PUBLIC_KEY_FILE_OPTION]: publicKeyFile });
    assert.equal(key?.split('\n')[1], KEY_LINE);
    const secretKeyFile = join(dir, 'runner.key');
    const secretLine = Buffer.concat([Buffer.from('EdScB2'), Buffer.alloc(152, 3)]).toString('base64');
    writeFileSync(secretKeyFile, `untrusted comment: minisign encrypted secret key\n${secretLine}\n`);
    await assert.rejects(readSourceRunnerPublicKey({ [SOURCE_RUNNER_PUBLIC_KEY_FILE_OPTION]: secretKeyFile }), (error) => {
      assert.doesNotMatch(String(error?.message), new RegExp(secretLine.slice(0, 16)));
      return true;
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the source server build defines the key and its producer-owned publication only when the option names a key', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'happier-source-runner-define-'));
  try {
    assert.deepEqual(await resolveSourceRunnerServerDefine({ env: { [NAME]: KEY_LINE }, repoDir: dir }), {});
    const publicKeyFile = join(dir, 'runner.pub');
    writeFileSync(publicKeyFile, `${KEY_LINE}\n`);
    const define = await resolveSourceRunnerServerDefine({ env: { [SOURCE_RUNNER_PUBLIC_KEY_FILE_OPTION]: publicKeyFile }, repoDir: dir });
    assert.equal(JSON.parse(define.__HAPPIER_SOURCE_RUNNER_PUBLIC_KEY__).split('\n')[1], KEY_LINE);
    assert.equal(JSON.parse(define.__HAPPIER_SOURCE_RUNNER_PUBLICATION_DIR__), resolveRunnerReleaseAssetsDir(dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

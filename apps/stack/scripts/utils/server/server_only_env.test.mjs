// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { listServerSourceFiles, scanServerConfigReads } from '../../../../server/scripts/serverConfig/serverConfigCoverage.ts';
import { DAEMON_SHARED_SERVER_ENV_NAMES, isServerOnlyEnvName, omitServerOnlyEnv } from './server_only_env.mjs';

const repoPath = path => fileURLToPath(new URL(`../../../../../${path}`, import.meta.url));

test('every setting the Server reads is either Server-only or listed as shared', () => {
  const names = new Set();
  for (const file of listServerSourceFiles(repoPath('apps/server/sources'))) {
    for (const read of scanServerConfigReads(file, { featureEnvKeys: {}, constants: {} }).reads) names.add(read.name);
  }
  assert.ok(names.size > 100, 'the scan found the Server settings');
  assert.deepEqual([...names].filter(name => !isServerOnlyEnvName(name)
    && !DAEMON_SHARED_SERVER_ENV_NAMES.includes(name) && !name.startsWith('HAPPIER_FEATURE_')), [],
  'add a new Server setting to the Protocol registry or server_only_env.mjs');
});

test('Windows spellings of a Server setting are recognized', () => {
  assert.deepEqual(omitServerOnlyEnv({ Database_Url: 'fixture', Path: 'fixture', OPENAI_API_KEY: 'fixture' }),
    { Path: 'fixture', OPENAI_API_KEY: 'fixture' });
});

test('loading the list reads the settings registry and the small modules its defaults come from', () => {
  // A new process shows the real module graph; this test file has already loaded much more.
  const child = spawnSync(process.execPath, [
    '--conditions=happier-source', '--import', repoPath('packages/cli-common/registerSourceRuntime.mjs'), '--input-type=module', '--eval', `
      import { registerHooks } from 'node:module';
      const loaded = [];
      registerHooks({ load(url, context, next) { loaded.push(url); return next(url, context); } });
      await import(${JSON.stringify(new URL('./server_only_env.mjs', import.meta.url).href)});
      console.log(JSON.stringify(loaded));
    `], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  const outsideRegistry = JSON.parse(child.stdout)
    .map(url => url.replace(/^.*\/(?=node_modules\/)/, '').replace(/^.*\/packages\/protocol\/src\//, ''))
    .filter(path => !path.startsWith('serverConfig/') && !path.endsWith('/server_only_env.mjs'));
  assert.deepEqual(outsideRegistry.sort(), [
    'account/publicProfileReportUrl.ts', 'actions/externalActionLimits.ts', 'auth/accountDirectoryLimits.ts',
    'crypto/accountScopedCipherEnvelope.ts', 'crypto/base64.ts',
    'features/buildPolicy.ts', 'features/catalog.ts', 'features/embeddedFeaturePolicies.generated.ts',
    'features/embeddedFeaturePolicy.ts', 'features/featureIds.ts',
    'machines/machinePresenceTiming.ts', 'node_modules/base64-js/index.js',
    'plugins/contributions/deferredDeclarationFields.ts', 'plugins/contributions/strictJsonValue.ts',
    'providers/claude/oauthProfile.ts', 'providers/codex/oauth.ts',
  ], 'every Stack command that starts the CLI loads these; import a constant from the module that defines it');
});

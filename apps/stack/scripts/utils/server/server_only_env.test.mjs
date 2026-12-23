// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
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

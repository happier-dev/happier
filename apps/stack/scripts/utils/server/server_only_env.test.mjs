import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { omitServerOnlyEnv } from './server_only_env.mjs';

test('Windows spellings of a Server setting are recognized', () => {
  assert.deepEqual(omitServerOnlyEnv({ Database_Url: 'fixture', Path: 'fixture', OPENAI_API_KEY: 'fixture' }),
    { Path: 'fixture', OPENAI_API_KEY: 'fixture' });
});

test('a client secret kept under an operator-chosen name stays with the Server', t => {
  const dir = mkdtempSync(join(tmpdir(), 'hstack-server-env-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = JSON.stringify([{ id: 'acme', clientSecretEnv: ' ACME_OIDC_SECRET ' }]);
  const path = join(dir, 'providers.json');
  writeFileSync(path, config);
  for (const setting of [{ AUTH_PROVIDERS_CONFIG_JSON: config }, { AUTH_PROVIDERS_CONFIG_PATH: path }]) {
    assert.deepEqual(omitServerOnlyEnv({ ...setting, ACME_OIDC_SECRET: 'fixture', KEPT: 'fixture' }), { KEPT: 'fixture' });
  }
});

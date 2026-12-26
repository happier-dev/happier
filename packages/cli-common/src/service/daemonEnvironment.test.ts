import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { omitServerOnlyEnv } from '../../daemonEnvironment.mjs';

const folders: string[] = [];
afterEach(async () => { for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true }); });

const PROVIDERS = JSON.stringify([{ id: 'okta', clientId: 'fixture', clientSecretEnv: ' OKTA_VALUE ' }, { id: 'other', clientSecret: 'fixture' }]);
const KEPT = { PATH: '/usr/bin', OPENAI_API_KEY: 'fixture' };

describe('omitServerOnlyEnv', () => {
  it('leaves out the variables that sign-in providers in the environment name', () => {
    expect(omitServerOnlyEnv({ ...KEPT, Okta_Value: 'fixture', DATABASE_URL: 'fixture', AUTH_PROVIDERS_CONFIG_JSON: PROVIDERS })).toEqual(KEPT);
  });

  it('keeps Wallet signing configuration on the Server', () => {
    expect(omitServerOnlyEnv({
      ...KEPT,
      APPLE_WALLET_PASS_TYPE_ID: 'fixture',
      APPLE_WALLET_TEAM_ID: 'fixture',
      APPLE_WALLET_SIGNER_CERT_PEM: 'fixture',
      APPLE_WALLET_SIGNER_KEY_PEM: 'fixture',
      APPLE_WALLET_WWDR_CERT_PEM: 'fixture',
      GOOGLE_WALLET_ISSUER_ID: 'fixture',
      GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL: 'fixture',
      GOOGLE_WALLET_PRIVATE_KEY_PEM: 'fixture',
    })).toEqual(KEPT);
  });

  it('reads the provider file first, as the Server does', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'happier-daemon-environment-')); folders.push(folder);
    await writeFile(join(folder, 'providers.json'), PROVIDERS);
    expect(omitServerOnlyEnv({ ...KEPT, OKTA_VALUE: 'fixture', AUTH_PROVIDERS_CONFIG_JSON: '[]',
      AUTH_PROVIDERS_CONFIG_PATH: join(folder, 'providers.json') })).toEqual(KEPT);
  });

  it.each(['not json', '{}', '[null, 1]'])('still leaves out the Server settings when the providers are %s', (providers) => {
    expect(omitServerOnlyEnv({ ...KEPT, DATABASE_URL: 'fixture', AUTH_PROVIDERS_CONFIG_JSON: providers })).toEqual(KEPT);
  });
});

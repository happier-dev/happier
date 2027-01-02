import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createTestAuth } from '../../src/testkit/auth';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { bootstrapAccountSettingsContext } from '../../../../apps/cli/src/settings/accountSettings/bootstrapAccountSettingsContext';
import { createCliProfileStore } from '../../../../apps/cli/src/settings/profiles/profileStore';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const run = createRunDirs({ runLabel: 'core' });

describe('core e2e: cli profiles list', () => {
  let server: StartedServer | null = null;

  afterEach(async () => {
    await server?.stop().catch(() => {});
    server = null;
  });

  it('lists built-in profiles and saved Account Presets', async () => {
    const testDir = run.testDir(`cli-profiles-list-${randomUUID()}`);
    server = await startServerLight({
      testDir,
      extraEnv: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      },
    });
    const auth = await createTestAuth(server.baseUrl, { allowPlain: true });

    const now = Date.now();
    const profile = LaunchProfileV2Schema.parse({
      v: SESSION_PRESET_BODY_VERSION,
      id: randomUUID(),
      name: 'Work',
      createdAt: now,
      updatedAt: now,
      extraEnvironmentVariables: [{ name: 'WORK_BASE_URL', value: 'https://example.com' }],
      envVarRequirements: [
        { name: 'WORK_TOKEN', kind: 'secret', required: true },
        { name: 'WORK_HOST', kind: 'config', required: true },
      ],
    });
    const saved = await runWithServerHttpBaseUrl(server.baseUrl, async () => {
      const credentials = { token: auth.token, encryption: null };
      await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', expectedAccountEncryptionMode: 'plain' });
      return createCliProfileStore({ credentials }).writeRecord({
        operation: 'create',
        expectedRevision: 'absent',
        record: { v: 1, id: profile.id, definition: { kind: 'inline', profile }, enabled: true, secretBindings: {}, promptStack: [] },
      });
    });
    expect(saved.status).toBe('updated');

    const cliHome = resolve(join(testDir, 'cli-home'));
    await mkdir(cliHome, { recursive: true });
    await seedCliAuthForTestAccount({ cliHome, serverUrl: server.baseUrl, auth, mode: 'tokenOnly' });

    const cliEnvelope = await runCliJson({
      testDir,
      cliHomeDir: cliHome,
      serverUrl: server.baseUrl,
      webappUrl: server.baseUrl,
      env: {
        ...process.env,
        CI: '1',
        HAPPIER_VARIANT: 'dev',
        HAPPIER_E2E_CLI_SNAPSHOT_NODE_MODULES_MODE: 'symlink',
      },
      label: 'profiles.list',
      args: ['profiles', 'list', '--refresh-settings', '--json'],
      timeoutMs: 120_000,
      launchOptions: {
        preferSourceEntrypoint: true,
        skipSourceFreshnessCheck: true,
        skipSharedDepsBuild: true,
      },
    });

    expect(cliEnvelope.ok).toBe(true);
    expect(cliEnvelope.kind).toBe('profiles_list');

    const data = cliEnvelope.data as any;
    expect(data?.authenticated).toBe(true);
    expect(data?.profiles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'builtin:code', isBuiltIn: true }),
        expect.objectContaining({
          id: profile.id,
          isBuiltIn: false,
          requiredSecretEnvVarNames: expect.arrayContaining(['WORK_TOKEN']),
          requiredConfigEnvVarNames: expect.arrayContaining(['WORK_HOST']),
        }),
      ]),
    );
  }, 240_000);
});

import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { createTestAccountRecoveryAuth, createTestAuth } from '../../src/testkit/auth';
import {
  createConnectedServiceProfile,
  createQualifiedConnectedAccountGroup,
  fetchQualifiedConnectedAccountGroup,
  patchQualifiedConnectedAccountGroupMemberExhaustion,
} from '../../src/testkit/connectedServicesRecovery';
import { fetchJson } from '../../src/testkit/http';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';

const run = createRunDirs({ runLabel: 'core' });

type UnknownRecord = Record<string, unknown>;

const CONNECTED_SERVICE_RECOVERY_ENV = {
  HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED: '1',
  HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_GROUPS__ENABLED: '1',
  HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_FALLBACK__ENABLED: '1',
  HAPPIER_FEATURE_SESSIONS_USAGE_LIMIT_RECOVERY__ENABLED: '1',
} as const;

function asRecord(value: unknown): UnknownRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as UnknownRecord;
}

describe('core e2e: connected-service quota switch and recovery contracts', () => {
  let server: StartedServer | null = null;

  afterEach(async () => {
    await server?.stop().catch(() => {});
    server = null;
  });

  it('persists auth-group runtime exhaustion across restart and blocks selection until reset', async () => {
    const testDir = run.testDir(`connected-service-auth-group-runtime-state-${randomUUID()}`);
    server = await startServerLight({
      testDir,
      dbProvider: 'sqlite',
      extraEnv: CONNECTED_SERVICE_RECOVERY_ENV,
    });
    const auth = await createTestAuth(server.baseUrl);
    const fixture = {
      serverBaseUrl: server.baseUrl,
      auth,
      accountSecret: auth.accountSigningSeed,
      machineKey: auth.accountMachineKey,
    };
    const serviceId = 'openai-codex';
    const groupId = 'codex-main';

    await createConnectedServiceProfile({
      fixture,
      serviceId,
      profileId: 'primary',
      providerEmail: 'primary@example.test',
    });
    await createConnectedServiceProfile({
      fixture,
      serviceId,
      profileId: 'backup',
      providerEmail: 'backup@example.test',
    });
    const created = await createQualifiedConnectedAccountGroup({
      serverBaseUrl: server.baseUrl,
      authToken: auth.token,
      legacyServiceId: serviceId,
      groupId,
      activeConnectedAccountId: 'backup',
      memberConnectedAccountIds: ['primary', 'backup'],
    });
    expect(created).toMatchObject({ activeConnectedAccountId: 'backup' });

    const resetAtMs = Date.now() + 60_000;
    await patchQualifiedConnectedAccountGroupMemberExhaustion({
      serverBaseUrl: server.baseUrl,
      authToken: auth.token,
      group: created,
      expectedRuntimeStateRevision: created.runtimeStateRevision,
      connectedAccountId: 'primary',
      quotaExhaustedUntilMs: resetAtMs,
    });

    await server.stop();
    server = await startServerLight({
      testDir,
      dbProvider: 'sqlite',
      extraEnv: CONNECTED_SERVICE_RECOVERY_ENV,
      preserveExistingDataDir: true,
    });
    const restartedAuth = await createTestAccountRecoveryAuth(server.baseUrl, auth, undefined, undefined, { requireExistingAccount: true });

    const restarted = await fetchQualifiedConnectedAccountGroup({
      serverBaseUrl: server.baseUrl,
      authToken: restartedAuth.token,
      legacyServiceId: serviceId,
      groupId,
    });
    expect(restarted).toMatchObject({
      activeConnectedAccountId: 'backup',
      members: expect.arrayContaining([
        expect.objectContaining({
          connectedAccountId: 'primary',
          state: expect.objectContaining({ quotaExhaustedUntilMs: resetAtMs }),
        }),
      ]),
    });

    const blocked = await fetchJson<unknown>(`${server.baseUrl}/v4/connect/qualified/group/active-account`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${restartedAuth.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        group: restarted.ref,
        connectedAccountId: 'primary',
        expectedGeneration: restarted.generation,
        expectedIncarnation: restarted.incarnation,
        expectedRuntimeStateRevision: restarted.runtimeStateRevision,
      }),
      timeoutMs: 20_000,
    });
    expect(blocked.status).toBe(409);
    expect(blocked.data).toEqual({ error: 'connect_group_profile_runtime_cooldown', resetAtMs });

    const cleared = await patchQualifiedConnectedAccountGroupMemberExhaustion({
      serverBaseUrl: server.baseUrl,
      authToken: restartedAuth.token,
      group: restarted,
      expectedRuntimeStateRevision: restarted.runtimeStateRevision,
      connectedAccountId: 'primary',
      quotaExhaustedUntilMs: null,
    });
    const switched = await fetchJson<unknown>(
      `${server.baseUrl}/v4/connect/qualified/group/active-account`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${restartedAuth.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          group: cleared.ref,
          connectedAccountId: 'primary',
          expectedGeneration: cleared.generation,
          expectedIncarnation: cleared.incarnation,
          expectedRuntimeStateRevision: cleared.runtimeStateRevision,
        }),
        timeoutMs: 20_000,
      },
    );
    expect(switched.status).toBe(200);
    expect(asRecord(switched.data)?.group).toMatchObject({
      activeConnectedAccountId: 'primary',
      generation: cleared.generation + 1,
    });
  }, 240_000);
});

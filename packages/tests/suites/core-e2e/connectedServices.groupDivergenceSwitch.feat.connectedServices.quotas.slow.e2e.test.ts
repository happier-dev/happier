import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';

import {
  buildConnectedServiceCredentialRecord,
  QualifiedConnectedAccountGroupResponseV4Schema,
  sealAccountScopedBlobCiphertext,
  type ConnectedServiceId,
  type QualifiedConnectedAccountGroupV4,
} from '@happier-dev/protocol';

import {
  startConnectedServicesCodexDaemon,
  startFakeTokenServer,
  type FakeTokenServerRequest,
  type StartedConnectedServicesCodexDaemonFixture,
} from '../../src/testkit/connectedServicesCodexDaemon';
import {
  createQualifiedConnectedAccountGroup,
  fetchQualifiedConnectedAccountGroup,
  patchQualifiedConnectedAccountGroupMemberExhaustion,
} from '../../src/testkit/connectedServicesRecovery';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { fetchJson } from '../../src/testkit/http';
import { resolveTestDbProvider, type StartedServer } from '../../src/testkit/process/serverLight';
import { startConnectedAccountTlsRecordingProxy, writeConnectedAccountTlsProxyPreload } from '../../src/testkit/providers/connectedAccountTlsRecordingProxy';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });
const serviceId: ConnectedServiceId = 'openai-codex';

async function createConnectedServiceProfile(params: Readonly<{
  fixture: StartedConnectedServicesCodexDaemonFixture;
  profileId: string;
  providerEmail: string;
}>): Promise<void> {
  const now = Date.now();
  const record = buildConnectedServiceCredentialRecord({
    now,
    serviceId,
    profileId: params.profileId,
    kind: 'oauth',
    expiresAt: now + 60 * 60_000,
    oauth: {
      accessToken: `access-${params.profileId}`,
      refreshToken: `refresh-${params.profileId}`,
      idToken: `id-${params.profileId}`,
      scope: null,
      tokenType: null,
      providerAccountId: `acct-${params.profileId}`,
      providerEmail: params.providerEmail,
    },
  });
  const ciphertext = sealAccountScopedBlobCiphertext({
    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
    kind: 'connected_service_credential',
    material: { type: 'legacy', secret: params.fixture.accountSecret },
    payload: record,
    randomBytes: (length) => randomBytes(length),
  });

  const response = await fetchJson<{ success?: boolean }>(
    `${params.fixture.serverBaseUrl}/v2/connect/${serviceId}/profiles/${params.profileId}/credential`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.fixture.auth.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        sealed: { format: 'account_scoped_v1', ciphertext },
        expectedCredentialRevision: null,
        metadata: {
          kind: 'oauth',
          providerEmail: params.providerEmail,
          providerAccountId: `acct-${params.profileId}`,
          expiresAt: record.expiresAt,
        },
      }),
      timeoutMs: 20_000,
    },
  );

  expect(response.status).toBe(200);
  expect(response.data?.success).toBe(true);
}

async function switchActiveAccount(params: Readonly<{
  fixture: StartedConnectedServicesCodexDaemonFixture;
  group: QualifiedConnectedAccountGroupV4;
  connectedAccountId: string;
}>): Promise<QualifiedConnectedAccountGroupV4> {
  const response = await fetchJson<unknown>(
    `${params.fixture.serverBaseUrl}/v4/connect/qualified/group/active-account`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.fixture.auth.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        group: params.group.ref,
        connectedAccountId: params.connectedAccountId,
        expectedGeneration: params.group.generation,
        expectedIncarnation: params.group.incarnation,
        expectedRuntimeStateRevision: params.group.runtimeStateRevision,
      }),
      timeoutMs: 20_000,
    },
  );

  expect(response.status, JSON.stringify(response.data)).toBe(200);
  return QualifiedConnectedAccountGroupResponseV4Schema.parse(response.data).group;
}

async function spawnConnectedCodexGroupSession(params: Readonly<{
  fixture: StartedConnectedServicesCodexDaemonFixture;
  groupId: string;
  sessionId: string;
}>): Promise<string> {
  const response = await daemonControlPostJson<{
    success?: boolean;
    sessionId?: string;
    error?: string;
    errorCode?: string;
  }>({
    port: params.fixture.daemonPort,
    path: '/spawn-session',
    controlToken: params.fixture.controlToken,
    body: {
      directory: params.fixture.workspaceDir,
      agent: 'codex',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      sessionId: params.sessionId,
      terminal: { mode: 'plain' },
      experimentalCodexAcp: true,
      environmentVariables: {
        HAPPIER_HOME_DIR: params.fixture.daemonHomeDir,
        HAPPIER_SERVER_URL: params.fixture.daemonServerBaseUrl,
        HAPPIER_WEBAPP_URL: params.fixture.daemonServerBaseUrl,
        HAPPIER_VARIANT: 'dev',
        HAPPIER_EXPERIMENTAL_CODEX_ACP: '1',
        HAPPIER_CODEX_ACP_BIN: params.fixture.acpStubProvider,
      },
      connectedServices: {
        v: 1,
        bindingsByServiceId: {
          [serviceId]: { source: 'connected', selection: 'group', groupId: params.groupId },
        },
      },
    },
    timeoutMs: 150_000,
  });

  expect(response.status).toBe(200);
  expect(response.data).toMatchObject({ success: true });
  const spawnedSessionId = response.data?.sessionId;
  if (typeof spawnedSessionId !== 'string' || spawnedSessionId.length === 0) {
    throw new Error('Expected spawned connected-service session id');
  }
  return spawnedSessionId;
}

describe('core e2e: connected-service group divergence switching', () => {
  let fixture: StartedConnectedServicesCodexDaemonFixture | null = null;
  let server: StartedServer | null = null;
  let fakeTokenServer: Awaited<ReturnType<typeof startFakeTokenServer>> | null = null;
  let quotaProxy: Awaited<ReturnType<typeof startConnectedAccountTlsRecordingProxy>> | null = null;

  afterEach(async () => {
    await fixture?.daemon.stop().catch(() => {});
    await server?.stop().catch(() => {});
    await fakeTokenServer?.stop().catch(() => {});
    await quotaProxy?.stop();
    fixture = null;
    server = null;
    fakeTokenServer = null;
    quotaProxy = null;
  });

  it('selects an eligible member instead of blindly applying an exhausted active profile after divergence', async () => {
    const testDir = run.testDir('connected-services-group-divergence-switch');
    const groupId = 'codex-divergence';
    const originalProfileId = 'limited';
    const exhaustedActiveProfileId = 'already-exhausted';
    const eligibleProfileId = 'eligible';
    let quotaExhaustionObserved = false;
    quotaProxy = await startConnectedAccountTlsRecordingProxy({
      responseForRequest: (request) => {
        if (request.method !== 'GET' || request.path !== '/backend-api/wham/usage') {
          return { statusCode: 404, body: { error: 'unknown_quota_fixture_route' } };
        }
        const eligible = !quotaExhaustionObserved || request.accountHeader === `acct-${eligibleProfileId}`;
        return {
          statusCode: 200,
          body: {
            plan_type: 'pro',
            rate_limit: {
              allowed: eligible,
              limit_reached: !eligible,
              primary_window: {
                used_percent: eligible ? 20 : 100,
                limit_window_seconds: 18_000,
                reset_at: Math.floor(Date.now() / 1000) + 60,
              },
            },
          },
        };
      },
    });
    const quotaPreload = await writeConnectedAccountTlsProxyPreload(testDir, quotaProxy, ['chatgpt.com']);
    fakeTokenServer = await startFakeTokenServer({
      respond: (_request: FakeTokenServerRequest) => ({
        status: 200,
        body: {
          access_token: 'unused-refresh-access',
          refresh_token: 'unused-refresh-token',
          id_token: 'unused-id-token',
          expires_in: 3600,
        },
      }),
    });
    fixture = await startConnectedServicesCodexDaemon({
      testDir,
      testName: 'connected-services-group-divergence-switch',
      dbProvider: resolveTestDbProvider(process.env, { fallbackProvider: 'sqlite' }),
      tokenUrl: fakeTokenServer.tokenUrl,
      accessToken: 'work-access',
      refreshToken: 'work-refresh',
      idToken: 'work-id',
      expiresAt: Date.now() + 60 * 60_000,
      daemonExtraEnv: {
        NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${quotaPreload}`].filter(Boolean).join(' '),
      },
    });
    server = fixture.server;

    await createConnectedServiceProfile({
      fixture,
      profileId: originalProfileId,
      providerEmail: 'limited@example.test',
    });
    await createConnectedServiceProfile({
      fixture,
      profileId: exhaustedActiveProfileId,
      providerEmail: 'already-exhausted@example.test',
    });
    await createConnectedServiceProfile({
      fixture,
      profileId: eligibleProfileId,
      providerEmail: 'eligible@example.test',
    });

    const created = await createQualifiedConnectedAccountGroup({
      serverBaseUrl: fixture.serverBaseUrl,
      authToken: fixture.auth.token,
      legacyServiceId: serviceId,
      groupId,
      activeConnectedAccountId: originalProfileId,
      memberConnectedAccountIds: [originalProfileId, exhaustedActiveProfileId, eligibleProfileId],
    });
    expect(created.activeConnectedAccountId).toBe(originalProfileId);
    const initialGeneration = created.generation;

    const sessionId = await spawnConnectedCodexGroupSession({
      fixture,
      groupId,
      sessionId: 'connected-services-group-divergence-1',
    });

    const admittedGroup = await fetchQualifiedConnectedAccountGroup({
      serverBaseUrl: fixture.serverBaseUrl,
      authToken: fixture.auth.token,
      legacyServiceId: serviceId,
      groupId,
    });
    expect(admittedGroup.activeConnectedAccountId).toBe(originalProfileId);
    expect(admittedGroup.generation).toBe(initialGeneration);

    const divergedGroup = await switchActiveAccount({
      fixture,
      group: admittedGroup,
      connectedAccountId: exhaustedActiveProfileId,
    });
    expect(divergedGroup.activeConnectedAccountId).toBe(exhaustedActiveProfileId);
    expect(divergedGroup.generation).toBe(initialGeneration + 1);

    await patchQualifiedConnectedAccountGroupMemberExhaustion({
      serverBaseUrl: fixture.serverBaseUrl,
      authToken: fixture.auth.token,
      group: divergedGroup,
      expectedRuntimeStateRevision: divergedGroup.runtimeStateRevision,
      connectedAccountId: exhaustedActiveProfileId,
      quotaExhaustedUntilMs: Date.now() + 60_000,
    });
    quotaExhaustionObserved = true;

    const recovery = await daemonControlPostJson<{
      ok?: boolean;
      result?: {
        status?: string;
        result?: {
          status?: string;
          activeProfileId?: string;
          generation?: number;
        };
      };
    }>({
      port: fixture.daemonPort,
      path: '/connected-service-runtime-auth/failure',
      body: {
        sessionId,
        switchesThisTurn: 0,
        classification: {
          kind: 'usage_limit',
          limitCategory: 'quota',
          serviceId,
          profileId: originalProfileId,
          groupId,
          resetsAtMs: Date.now() + 60_000,
          retryAfterMs: 60_000,
          quotaScope: 'account',
          providerLimitId: 'session',
          planType: 'pro',
          rateLimits: null,
          source: 'structured_provider_error',
        },
      },
      controlToken: fixture.controlToken,
      timeoutMs: 120_000,
    });

    expect(recovery.status).toBe(200);
    expect(quotaProxy.entries()).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: '/backend-api/wham/usage', accountHeader: `acct-${eligibleProfileId}` }),
    ]));
    expect(recovery.data).toMatchObject({
      ok: true,
      result: {
        status: 'switch_attempted',
        result: {
          status: 'switched',
          activeProfileId: eligibleProfileId,
        },
      },
    });

    await waitFor(async () => {
      const group = await fetchQualifiedConnectedAccountGroup({
        serverBaseUrl: fixture!.serverBaseUrl,
        authToken: fixture!.auth.token,
        legacyServiceId: serviceId,
        groupId,
      });
      return group.activeConnectedAccountId === eligibleProfileId;
    }, {
      timeoutMs: 30_000,
      context: 'diverged runtime-auth recovery commits the eligible connected-service group profile',
    });

    const group = await fetchQualifiedConnectedAccountGroup({
      serverBaseUrl: fixture.serverBaseUrl,
      authToken: fixture.auth.token,
      legacyServiceId: serviceId,
      groupId,
    });
    expect(group.activeConnectedAccountId).toBe(eligibleProfileId);
    expect(group.generation).toBe(initialGeneration + 2);
  }, 300_000);
});

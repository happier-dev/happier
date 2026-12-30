import * as z from 'zod/mini';
import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';

import { readPreferredHostName } from '@happier-dev/cli-common/process';
import {
  SessionUsageLimitRecoveryOperationResultV1Schema,
  normalizeSessionUsageLimitRecoveryOperationResultV1,
  type ConnectedServiceId,
  type SessionRuntimeIssueV1,
} from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { createTestTerminalAuth } from '../../src/testkit/auth';
import {
  startConnectedServicesCodexDaemon,
  startFakeTokenServer,
  type FakeTokenServerRequest,
  type StartedConnectedServicesCodexDaemonFixture,
} from '../../src/testkit/connectedServicesCodexDaemon';
import { createInactiveConnectedServiceSession } from '../../src/testkit/connectedServiceInactiveSession';
import { createConnectedServiceProfile, createQualifiedConnectedAccountGroup } from '../../src/testkit/connectedServicesRecovery';
import { fetchJson } from '../../src/testkit/http';
import { createMachineInstallationIdentityFixture, registerMachineIdentity, replaceMachineManually } from '../../src/testkit/machineIdentity';
import { encryptLegacyBase64 } from '../../src/testkit/messageCrypto';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { createTestAccountMachineRpcClient, unwrapDataKeyRpcResult } from '../../src/testkit/syntheticAgent/rpcClient';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core', logsDir: process.env.HAPPIER_E2E_LOGS_DIR });

const CONNECTED_SERVICES_USAGE_LIMIT_FEATURE_ENV = {
  HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED: '1',
  HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_GROUPS__ENABLED: '1',
  HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_FALLBACK__ENABLED: '1',
  HAPPIER_FEATURE_SESSIONS_USAGE_LIMIT_RECOVERY__ENABLED: '1',
} satisfies Record<string, string>;

type UnknownRecord = Record<string, unknown>;
type SessionTurnMutationResponse = Readonly<{ success?: unknown; reason?: unknown }>;

function asRecord(value: unknown): UnknownRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as UnknownRecord;
}

async function postSessionTurnMutation(params: Readonly<{
  fixture: StartedConnectedServicesCodexDaemonFixture;
  sessionId: string;
  mutation: Readonly<Record<string, unknown>>;
}>): Promise<void> {
  const response = await fetchJson<SessionTurnMutationResponse>(
    `${params.fixture.serverBaseUrl}/v1/sessions/${params.sessionId}/turns/mutations`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.fixture.auth.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(params.mutation),
      timeoutMs: 20_000,
    },
  );
  if (response.status !== 200 || response.data?.success !== true) {
    throw new Error(`Failed to post session turn mutation (status=${response.status}, reason=${String(response.data?.reason)})`);
  }
}

function buildUsageLimitIssue(params: Readonly<{
  serviceId: ConnectedServiceId;
  profileId: string;
  groupId: string | null;
}>): SessionRuntimeIssueV1 {
  const occurredAt = Date.now();
  return {
    v: 1,
    scope: 'primary_session',
    status: 'failed',
    code: 'provider_usage_limit',
    source: 'usage_limit',
    agentId: 'codex',
    occurredAt,
    sanitizedPreview: 'Provider usage limit reached.',
    usageLimit: {
      v: 1,
      resetAtMs: occurredAt + 60_000,
      retryAfterMs: 60_000,
      quotaScope: 'account',
      recoverability: params.groupId ? 'switch_account' : 'wait',
      providerLimitId: 'primary',
      planType: 'pro',
      utilization: 100,
      action: { kind: 'settings' },
      connectedService: {
        serviceId: params.serviceId,
        profileId: params.profileId,
        groupId: params.groupId,
        ...(params.groupId ? { groupExhausted: true } : {}),
      },
    },
  };
}

async function createInactiveCodexUsageLimitSession(params: Readonly<{
  fixture: StartedConnectedServicesCodexDaemonFixture;
  serviceId: ConnectedServiceId;
  groupId: string | null;
  profileId: string;
  machine: Readonly<{
    machineId: string;
    terminalToken: string;
    host: string;
    homeDir: string;
  }>;
}>): Promise<string> {
  const metadata = {
    name: 'Inactive Codex usage-limit recovery e2e',
    path: params.fixture.workspaceDir,
    host: params.machine.host,
    homeDir: params.machine.homeDir,
    machineId: params.machine.machineId,
    flavor: 'codex',
    connectedServices: {
      v: 1,
      bindingsByServiceId: {
        [params.serviceId]: {
          source: 'connected',
          profileId: params.profileId,
          ...(params.groupId ? { selection: 'group', groupId: params.groupId } : { selection: 'profile' }),
        },
      },
    },
  };

  const { sessionId } = await createInactiveConnectedServiceSession({
    serverBaseUrl: params.fixture.serverBaseUrl,
    accountSecret: params.fixture.accountSecret,
    machineId: params.machine.machineId,
    terminalToken: params.machine.terminalToken,
  }, metadata);

  const turnId = `turn-${randomUUID()}`;
  const occurredAt = Date.now();
  await postSessionTurnMutation({
    fixture: params.fixture,
    sessionId,
    mutation: {
      v: 1,
      action: 'begin',
      sessionId,
      turnId,
      mutationId: `mutation-${randomUUID()}`,
      observedAt: occurredAt,
      provider: 'codex',
    },
  });
  await postSessionTurnMutation({
    fixture: params.fixture,
    sessionId,
    mutation: {
      v: 1,
      action: 'fail',
      sessionId,
      turnId,
      mutationId: `mutation-${randomUUID()}`,
      observedAt: occurredAt + 1,
      provider: 'codex',
      issue: buildUsageLimitIssue({
        serviceId: params.serviceId,
        profileId: params.profileId,
        groupId: params.groupId,
      }),
    },
  });

  await waitFor(async () => {
    const updated = await fetchSessionV2(params.fixture.serverBaseUrl, params.fixture.auth.token, sessionId);
    return updated.latestTurnStatus === 'failed'
      && updated.lastRuntimeIssue?.source === 'usage_limit'
      && updated.lastRuntimeIssue.usageLimit?.connectedService?.profileId === params.profileId
      && updated.lastRuntimeIssue.usageLimit.connectedService.groupId === params.groupId;
  }, {
    timeoutMs: 20_000,
    context: 'inactive Codex usage-limit issue persisted before recovery control',
  });

  return sessionId;
}

describe('core e2e: usage-limit recovery operation result roundtrip', () => {
  let fixture: StartedConnectedServicesCodexDaemonFixture | null = null;
  let tokenServer: Awaited<ReturnType<typeof startFakeTokenServer>> | null = null;

  afterEach(async () => {
    await fixture?.daemon.stop().catch(() => {});
    await fixture?.server.stop().catch(() => {});
    await tokenServer?.stop().catch(() => {});
    fixture = null;
    tokenServer = null;
  }, 60_000);

  it('returns a typed operation-result schema when switch-account-now is invoked through the machine RPC path', async () => {
    const serviceId = 'openai-codex' satisfies ConnectedServiceId;
    const groupId = `usage-limit-roundtrip-${randomUUID()}`;
    tokenServer = await startFakeTokenServer({
      respond: (_request: FakeTokenServerRequest) => ({
        status: 200,
        body: {
          access_token: 'usage-limit-roundtrip-access',
          refresh_token: 'usage-limit-roundtrip-refresh',
          id_token: 'usage-limit-roundtrip-id',
          expires_in: 3600,
          token_type: 'Bearer',
        },
      }),
    });

    fixture = await startConnectedServicesCodexDaemon({
      testDir: run.testDir('session-usage-limit-operation-result-roundtrip'),
      testName: 'session-usage-limit-operation-result-roundtrip',
      tokenUrl: tokenServer.tokenUrl,
      accessToken: 'usage-limit-roundtrip-initial',
      refreshToken: 'usage-limit-roundtrip-refresh-initial',
      idToken: 'usage-limit-roundtrip-id-initial',
      expiresAt: Date.now() + 60 * 60_000,
      authMode: 'dataKey',
      serverExtraEnv: CONNECTED_SERVICES_USAGE_LIMIT_FEATURE_ENV,
      daemonExtraEnv: CONNECTED_SERVICES_USAGE_LIMIT_FEATURE_ENV,
    });
    if (!fixture.machineKey) throw new Error('Expected data-key daemon fixture');

    await createConnectedServiceProfile({
      fixture,
      serviceId,
      profileId: 'backup',
      providerEmail: 'usage-limit-backup@example.test',
    });
    const createdGroup = await createQualifiedConnectedAccountGroup({
      serverBaseUrl: fixture.serverBaseUrl,
      authToken: fixture.auth.token,
      legacyServiceId: serviceId,
      groupId,
      activeConnectedAccountId: 'work',
      memberConnectedAccountIds: ['work', 'backup'],
    });
    expect(createdGroup).toMatchObject({ activeConnectedAccountId: 'work' });

    const sessionId = await createInactiveCodexUsageLimitSession({
      fixture,
      serviceId,
      groupId,
      profileId: 'work',
      machine: {
        machineId: fixture.machineId,
        terminalToken: fixture.terminalToken,
        host: await readPreferredHostName(),
        homeDir: fixture.agentHome,
      },
    });

    const machineRpc = createTestAccountMachineRpcClient({ auth: fixture.auth, token: fixture.terminalToken, serverUrl: fixture.serverBaseUrl });
    const rawResult = unwrapDataKeyRpcResult(
      await machineRpc.call(`${fixture.machineId}:${RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CHECK_NOW}`, {
        sessionId,
        provider: 'codex',
        operation: 'switch_account_now',
      }, 90_000),
      'usage-limit switch-account-now machine rpc',
    );

    const parsed = SessionUsageLimitRecoveryOperationResultV1Schema.safeParse(rawResult);
    if (!parsed.success) {
      throw new Error(`Expected raw RPC result to satisfy SessionUsageLimitRecoveryOperationResultV1: ${JSON.stringify({
        rawResult,
        error: z.formatError(parsed.error),
      })}`);
    }
    expect(normalizeSessionUsageLimitRecoveryOperationResultV1(rawResult, { sessionId })).toEqual(parsed.data);
  }, 360_000);

  it('starts an inactive usage-limit wait on the Machine that replaced the Session’s Machine', async () => {
    const serviceId = 'openai-codex' satisfies ConnectedServiceId;
    // A profile can arm a wait directly. A pool needs a daemon runtime-auth attempt.
    tokenServer = await startFakeTokenServer({
      respond: (_request: FakeTokenServerRequest) => ({
        status: 200,
        body: {
          access_token: 'usage-limit-stale-access',
          refresh_token: 'usage-limit-stale-refresh',
          id_token: 'usage-limit-stale-id',
          expires_in: 3600,
          token_type: 'Bearer',
        },
      }),
    });

    fixture = await startConnectedServicesCodexDaemon({
      testDir: run.testDir('session-usage-limit-stale-machine-routing'),
      testName: 'session-usage-limit-stale-machine-routing',
      tokenUrl: tokenServer.tokenUrl,
      accessToken: 'usage-limit-stale-initial',
      refreshToken: 'usage-limit-stale-refresh-initial',
      idToken: 'usage-limit-stale-id-initial',
      expiresAt: Date.now() + 60 * 60_000,
      authMode: 'dataKey',
      serverExtraEnv: CONNECTED_SERVICES_USAGE_LIMIT_FEATURE_ENV,
      daemonExtraEnv: CONNECTED_SERVICES_USAGE_LIMIT_FEATURE_ENV,
      requireMachineControlReady: true,
    });
    if (!fixture.machineKey) throw new Error('Expected data-key daemon fixture');

    const predecessorTerminal = await createTestTerminalAuth(fixture.serverBaseUrl, fixture.auth);
    // Both locality fields differ so the successor must use Home's actual replacement.
    const host = `predecessor-${randomUUID()}.invalid`;
    const homeDir = join(dirname(fixture.agentHome), 'predecessor-home');
    const predecessor = await registerMachineIdentity({
      baseUrl: fixture.serverBaseUrl,
      token: predecessorTerminal.token,
      installation: createMachineInstallationIdentityFixture(),
      metadata: encryptLegacyBase64({
        host,
        platform: process.platform,
        homeDir,
        happyHomeDir: join(homeDir, '.happier'),
        happyCliVersion: '0.0.0-e2e',
      }, fixture.accountSecret),
    });
    expect(predecessor.status, 'predecessor Machine registration').toBe(200);
    expect(predecessor.machine?.id).toBe(predecessor.machineId);
    const sessionId = await createInactiveCodexUsageLimitSession({
      fixture,
      serviceId,
      groupId: null,
      profileId: 'work',
      machine: { machineId: predecessor.machineId, terminalToken: predecessorTerminal.token, host, homeDir },
    });

    const replacement = await replaceMachineManually({
      baseUrl: fixture.serverBaseUrl,
      token: fixture.auth.token,
      oldMachineId: predecessor.machineId,
      replacementMachineId: fixture.machineId,
    });
    expect(replacement.status, 'Home accepted the Machine replacement').toBe(200);
    expect(asRecord(asRecord(replacement.data)?.machine)?.replacedByMachineId).toBe(fixture.machineId);

    const machineRpc = createTestAccountMachineRpcClient({ auth: fixture.auth, token: fixture.terminalToken, serverUrl: fixture.serverBaseUrl });
    const rawResult = unwrapDataKeyRpcResult(
      await machineRpc.call(`${fixture.machineId}:${RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE}`, {
        sessionId,
      }, 90_000),
      'usage-limit wait-resume enable stale-machine machine rpc',
    );
    const result = asRecord(rawResult);
    expect(JSON.stringify(result)).not.toContain('session_usage_limit_recovery_control_remote_unavailable');
    const parsed = SessionUsageLimitRecoveryOperationResultV1Schema.safeParse(rawResult);
    if (!parsed.success) {
      throw new Error(`Expected stale-machine wait-resume result to satisfy SessionUsageLimitRecoveryOperationResultV1: ${JSON.stringify({
        rawResult,
        error: z.formatError(parsed.error),
      })}`);
    }
    expect(parsed.data, parsed.data.ok ? undefined : parsed.data.errorCode).toMatchObject({
      ok: true,
      status: 'waiting',
      sessionId,
    });
  }, 360_000);
});

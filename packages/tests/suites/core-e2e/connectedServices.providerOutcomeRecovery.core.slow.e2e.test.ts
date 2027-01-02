// Provider-outcome recovery e2e coverage (plan section P8).
//
// These tests drive the REAL daemon recovery-coordination code through the
// daemon control endpoint `/connected-service-runtime-auth/failure`. Only the
// provider/transport BOUNDARY is faked: a fake OAuth token server plus a reverse
// proxy that injects transport-level failures in front of the server's
// connected-service auth-group endpoints. Nothing here mocks internal recovery
// logic — the durable `RuntimeAuthRecoveryScheduler`, the shared
// `recovery/providerOutcomeProof.ts` proof gate, the reactive clear gate
// (`resolveReactiveRuntimeAuthRecoveryClear`), the daemon-lifecycle /
// endpoint-availability gating, and the account-exhaustion suppression store all
// run for real.
//
// WHY THIS EXISTS / REAL-PROVIDER QA SUBSTITUTION:
// Live provider QA for these classes is [blocked: needs real provider failure
// conditions] (plan P9) — we cannot reliably exhaust a real Codex/ChatGPT usage
// limit, force a real local-endpoint outage during recovery, or kill a real
// provider mid-shutdown in CI. This suite is the deterministic substitute that
// makes the live failure classes impossible to regress without real providers,
// mirroring the live incidents captured in
// `.project/reviews/2026-06-06-connected-services-recovery/execution-ledger.md`:
//   - daemon-lifecycle / session-endpoint-unavailable during recovery
//     (Pi session cmpqr1z0u0jrntmgeevco06t6): a transient ECONNREFUSED / socket
//     hang up must stay degraded WAITING, never terminal, and must not burn the
//     dead-letter budget; a failure reported while the daemon is shutting down
//     must defer (no switch, intent untouched).
//   - same-account / no-fresh-candidate usage-limit loop (Codex
//     cmq27f6j80hshtmafd35nu936): a single-member group with no fresh candidate
//     must not storm and must not clear the recovery intent.
//   - fresh-candidate progress: a genuinely different eligible member is the
//     accepted proof that lets recovery progress (group active profile flips).
//
// The sibling suite `connectedServices.runtimeAuthRecoveryRequeue` already covers
// the transient-5xx-then-switch and the dead-letter-on-non-retryable paths; this
// suite covers the network/degraded-track and daemon-lifecycle edges plus the
// no-fresh-candidate no-storm invariant that the requeue suite does not exercise.

import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { decryptStoredSessionPayload, openSessionForRead } from '../../../../apps/cli/src/session/transport/encryption/sessionEncryptionContext';
import { callSessionRpc } from '../../../../apps/cli/src/session/transport/rpc/sessionRpc';
import { readSessionExplicitStopV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { requestSessionStop } from '../../../../apps/cli/src/session/services/requestSessionStop';
import { requestInactiveSessionResume } from '../../../../apps/cli/src/session/services/requestInactiveSessionResume';
import { recoverPendingSessionActivations } from '../../../../apps/cli/src/daemon/sessions/pendingSessionActivationRecovery';
import { fetchSessionById } from '../../../../apps/cli/src/session/transport/http/sessionsHttp';
import { sendUserMessage } from '../../src/testkit/sessionUserMessage';
import { storeFailedTurn } from '../../src/testkit/storedFailedTurn';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { decodeStoredCredentials, type StoredCredentials } from '../../../../apps/cli/src/persistence';
import { resolveSessionSnapshotRequestPurpose } from '../../../../apps/cli/src/api/session/sessionSnapshotRefreshReason';
import { updatePendingQueueV2RequestedAction } from '../../../../apps/cli/src/api/session/pendingQueueV2Transport';
import { buildTestAccountCliAuthCredentials } from '../../src/testkit/cliAuth';

import type { ConnectedServiceId } from '@happier-dev/protocol';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SessionConnectedServiceAuthSwitchOptionsResultSchema, SessionConnectedServiceAuthSwitchRpcParamsSchema } from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import {
  CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD,
  ConnectedAccountAttemptResponseSchema,
  type ConnectedAccountDaemonCommand,
} from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import { ANTHROPIC_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { QualifiedConnectedAccountCredentialHealthPatchV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { parsePendingDeliveryStatusV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { isContinuationLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { withWorkspaceSourceRuntime } from '../../src/testkit/process/tsxImportHook';

import {
  spawnConnectedCodexGroupSession,
  startConnectedServicesCodexDaemon,
  startFakeTokenServer,
  type FakeTokenServerRequest,
  type StartedConnectedServicesCodexDaemonFixture,
} from '../../src/testkit/connectedServicesCodexDaemon';
import {
  asRecord,
  CLAUDE_CODE_E2E_OAUTH_SCOPE,
  CLAUDE_SUBSCRIPTION_SERVICE_ID,
  createQualifiedConnectedAccountGroup,
  createConnectedServiceProfile,
  fetchQualifiedConnectedAccountGroup,
  patchQualifiedConnectedAccountGroupMemberExhaustion,
  readQualifiedConnectedServiceCredential,
  readRuntimeAuthRecoveryIntent,
  resolveQualifiedConnectedAccountServiceForLegacyServiceId,
  reportConnectedServiceRuntimeAuthFailure,
  spawnConnectedClaudeGroupSession,
  spawnConnectedClaudeSession,
  startConnectedServiceRecoveryTokenServer,
  startConnectedServicesClaudeDaemon,
  startConnectedServiceRecoveryProxy,
  type ConnectedServiceRecoveryProxy,
  type ConnectedServiceRecoveryTokenServer,
  type StartedConnectedServicesClaudeDaemonFixture,
} from '../../src/testkit/connectedServicesRecovery';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { callMachineRpc } from '../../../../apps/cli/src/session/transport/rpc/machineRpc';
import { fakeClaudeEchoResponseText, fakeClaudeFixturePath, readFakeClaudeLogEvents } from '../../src/testkit/fakeClaude';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchMessagesSince, fetchSessionV2 } from '../../src/testkit/sessions';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { sleep, waitFor } from '../../src/testkit/timing';

async function expectNoDaemonWake({ baseUrl, token, sessionId }: { baseUrl: string; token: string; sessionId: string }) {
  const wakes: string[] = [];
  await runWithServerHttpBaseUrl(baseUrl, () => recoverPendingSessionActivations({
    token,
    activate: async input => { if (input.sessionId === sessionId) wakes.push(input.requestId); },
    warn: (_message, _input, error) => { throw error; },
  }));
  expect(wakes).toEqual([]);
}

const run = createRunDirs({
  runLabel: 'core',
  ...(process.env.HAPPIER_E2E_LOGS_DIR ? { logsDir: process.env.HAPPIER_E2E_LOGS_DIR } : {}),
});

const SERVICE_ID = 'openai-codex' satisfies ConnectedServiceId;

type UnknownRecord = Record<string, unknown>;

/** Claude's sign-in host as the daemon uses it; usage and models stay unknown. */
function answerClaudeVendor(path: string, account: string, tokens: Readonly<{ access: string; refresh: string }>) {
  if (path === '/api/oauth/profile') return { status: 200, body: {
    account: { uuid: `acct-claude-${account}`, email_address: `claude-${account}@example.test`, has_claude_max: true },
    organization: { uuid: `org-claude-${account}`, organization_type: 'claude_max', rate_limit_tier: 'default_claude_max_20x' },
  } };
  if (path !== '/oauth/token') return { status: 503, body: {} };
  return { status: 200, body: { access_token: tokens.access, refresh_token: tokens.refresh, expires_in: 3600, token_type: 'Bearer', scope: CLAUDE_CODE_E2E_OAUTH_SCOPE } };
}

function withTemporaryEnv<T>(values: Readonly<Record<string, string>>, runWithEnv: () => Promise<T>): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, process.env[key]);
    process.env[key] = value;
  }
  return runWithEnv().finally(() => {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });
}

function buildUsageLimitClassification(params: Readonly<{
  profileId: string;
  groupId: string;
  retryAfterMs: number | null;
  resetsAtMs?: number | null;
}>): UnknownRecord {
  return {
    kind: 'usage_limit',
    limitCategory: 'quota',
    serviceId: SERVICE_ID,
    profileId: params.profileId,
    groupId: params.groupId,
    resetsAtMs: params.resetsAtMs ?? null,
    retryAfterMs: params.retryAfterMs,
    quotaScope: 'account',
    providerLimitId: 'weekly',
    action: null,
    planType: null,
    rateLimits: null,
    source: 'structured_provider_error',
  };
}

function buildClaudeAuthExpiredClassification(params: Readonly<{
  profileId: string;
  groupId: string;
}>): UnknownRecord {
  return {
    kind: 'auth_expired',
    limitCategory: 'auth',
    serviceId: CLAUDE_SUBSCRIPTION_SERVICE_ID,
    profileId: params.profileId,
    groupId: params.groupId,
    resetsAtMs: null,
    retryAfterMs: null,
    quotaScope: 'account',
    providerLimitId: null,
    action: null,
    planType: null,
    rateLimits: null,
    source: 'stable_provider_message',
  };
}

async function reportRuntimeAuthFailure(params: Readonly<{
  fixture: StartedConnectedServicesCodexDaemonFixture;
  sessionId: string;
  switchesThisTurn: number;
  classification: UnknownRecord;
}>): Promise<{ status: number; data: { ok?: boolean; result?: unknown } }> {
  return await daemonControlPostJson<{ ok?: boolean; result?: unknown }>({
    port: params.fixture.daemonPort,
    path: '/connected-service-runtime-auth/failure',
    controlToken: params.fixture.controlToken,
    body: {
      sessionId: params.sessionId,
      switchesThisTurn: params.switchesThisTurn,
      classification: params.classification,
    },
    timeoutMs: 90_000,
  });
}

// Seed a recovery group using the proven-eligible pattern: the active member is
// the fixture's default 'work' profile (already seeded + eligible at daemon
// start), plus extra seeded members. The server rejects group members that do
// not have a real credential, so EVERY member must be seeded. Waits until the
// group is readable before returning so spawn-time resolution does not race the
// group write.
const ACTIVE_PROFILE_ID = 'work';

async function seedRecoveryGroup(params: Readonly<{
  fixture: StartedConnectedServicesCodexDaemonFixture;
  groupId: string;
  extraMemberProfileIds: readonly string[];
}>): Promise<void> {
  for (const profileId of params.extraMemberProfileIds) {
    // eslint-disable-next-line no-await-in-loop
    await createConnectedServiceProfile({
      fixture: params.fixture,
      serviceId: SERVICE_ID,
      profileId,
      providerEmail: `${profileId}@example.test`,
    });
  }
  // Group creation validates that every member has a propagated credential;
  // newly-written profile credentials can lag the group POST, so retry until the
  // members are visible. NOTE: the server's group-create response can
  // intermittently fail RESPONSE serialization (FST_ERR_RESPONSE_SERIALIZATION)
  // even though the group WRITE succeeded — so on a create failure we re-fetch
  // the group and treat a readable, correctly-active group as success.
  await waitFor(async () => {
    try {
      await createQualifiedConnectedAccountGroup({
        serverBaseUrl: params.fixture.serverBaseUrl,
        authToken: params.fixture.auth.token,
        legacyServiceId: SERVICE_ID,
        groupId: params.groupId,
        activeConnectedAccountId: ACTIVE_PROFILE_ID,
        memberConnectedAccountIds: [ACTIVE_PROFILE_ID, ...params.extraMemberProfileIds],
      });
      return true;
    } catch {
      // The write may have landed despite a serialization error on the response.
      try {
        const group = await fetchQualifiedConnectedAccountGroup({
          serverBaseUrl: params.fixture.serverBaseUrl,
          authToken: params.fixture.auth.token,
          legacyServiceId: SERVICE_ID,
          groupId: params.groupId,
        });
        return group.activeConnectedAccountId === ACTIVE_PROFILE_ID;
      } catch {
        return false;
      }
    }
  }, { timeoutMs: 25_000, intervalMs: 250, context: 'connected-service auth group created (or readable after a serialization-only error)' });
  await waitFor(async () => {
    const group = await fetchQualifiedConnectedAccountGroup({
      serverBaseUrl: params.fixture.serverBaseUrl,
      authToken: params.fixture.auth.token,
      legacyServiceId: SERVICE_ID,
      groupId: params.groupId,
    });
    return group.activeConnectedAccountId === ACTIVE_PROFILE_ID;
  }, { timeoutMs: 20_000, intervalMs: 200, context: 'connected-service auth group resolvable before spawn' });
}

// Spawn a connected group session, retrying while the active member's credential
// health is still propagating (the daemon reports `no_eligible_member` until the
// materialized credential is healthy). Returns the resolved session id.
async function spawnConnectedCodexGroupSessionWhenEligible(params: Readonly<{
  fixture: StartedConnectedServicesCodexDaemonFixture;
  sessionId: string;
  groupId: string;
  profileId: string;
}>): Promise<string> {
  let resolvedSessionId: string | null = null;
  await waitFor(async () => {
    try {
      resolvedSessionId = await spawnConnectedCodexGroupSession(params);
      return true;
    } catch (error) {
      if (error instanceof Error && error.message.includes('no_eligible_member')) return false;
      throw error;
    }
  }, { timeoutMs: 40_000, intervalMs: 500, context: 'connected group session spawns once the active member is eligible' });
  if (!resolvedSessionId) throw new Error('Expected a spawned connected group session id');
  return resolvedSessionId;
}

async function spawnConnectedClaudeGroupSessionWhenEligible(params: Readonly<{
  fixture: StartedConnectedServicesClaudeDaemonFixture;
  sessionId: string;
  groupId: string;
  profileId: string;
  serviceId?: 'anthropic' | typeof CLAUDE_SUBSCRIPTION_SERVICE_ID;
  modelId?: string;
  environmentVariables?: Record<string, string>;
}>): Promise<string> {
  let resolvedSessionId: string | null = null;
  await waitFor(async () => {
    try {
      resolvedSessionId = await spawnConnectedClaudeGroupSession(params);
      return true;
    } catch (error) {
      if (error instanceof Error && error.message.includes('no_eligible_member')) return false;
      throw error;
    }
  }, { timeoutMs: 40_000, intervalMs: 500, context: 'Claude connected group session spawns once the active member is eligible' });
  if (!resolvedSessionId) throw new Error('Expected a spawned Claude connected group session id');
  return resolvedSessionId;
}

async function createQualifiedConnectedAccountGroupWhenReadable(
  params: Parameters<typeof createQualifiedConnectedAccountGroup>[0],
): Promise<void> {
  await waitFor(async () => {
    try {
      await createQualifiedConnectedAccountGroup(params);
      return true;
    } catch {
      try {
        const group = await fetchQualifiedConnectedAccountGroup({
          serverBaseUrl: params.serverBaseUrl,
          authToken: params.authToken,
          legacyServiceId: params.legacyServiceId,
          groupId: params.groupId,
        });
        return group.activeConnectedAccountId === params.activeConnectedAccountId;
      } catch {
        return false;
      }
    }
  }, {
    timeoutMs: 25_000,
    intervalMs: 250,
    context: 'connected-service auth group created or readable after a serialization-only response error',
  });
  await waitFor(async () => {
    const group = await fetchQualifiedConnectedAccountGroup({
      serverBaseUrl: params.serverBaseUrl,
      authToken: params.authToken,
      legacyServiceId: params.legacyServiceId,
      groupId: params.groupId,
    });
    return group.activeConnectedAccountId === params.activeConnectedAccountId;
  }, {
    timeoutMs: 20_000,
    intervalMs: 200,
    context: 'connected-service auth group resolvable before spawn',
  });
}

const TOKEN_RESPONSE = (label: string) => ({
  status: 200,
  body: {
    access_token: `${label}-access`,
    refresh_token: `${label}-refresh`,
    id_token: `${label}-id`,
    expires_in: 3600,
    token_type: 'Bearer',
  },
});

describe('core e2e: connected-service provider-outcome recovery', () => {
  let fixture: StartedConnectedServicesCodexDaemonFixture | null = null;
  let claudeFixture: StartedConnectedServicesClaudeDaemonFixture | null = null;
  let tokenServer: Awaited<ReturnType<typeof startFakeTokenServer>> | ConnectedServiceRecoveryTokenServer | null = null;
  let proxy: ConnectedServiceRecoveryProxy | null = null;

  afterEach(async () => {
    await fixture?.daemon.stop().catch(() => {});
    await fixture?.server.stop().catch(() => {});
    await claudeFixture?.daemon.stop().catch(() => {});
    await claudeFixture?.server.stop().catch(() => {});
    await tokenServer?.stop().catch(() => {});
    await proxy?.stop().catch(() => {});
    fixture = null;
    claudeFixture = null;
    tokenServer = null;
    proxy = null;
  }, 60_000);

  async function stopForegroundTurn(
    fixture: Awaited<ReturnType<typeof startConnectedServicesClaudeDaemon>>,
    sessionId: string,
    credentials: StoredCredentials = { token: fixture.auth.token, encryption: { type: 'legacy', secret: fixture.accountSecret } },
  ): Promise<unknown> {
    const { crypto } = await openSessionForRead({
      rawSession: await fetchSessionV2(fixture.serverBaseUrl, fixture.auth.token, sessionId),
      accountEncryptionMode: 'e2ee',
      credentials,
    });
    if (crypto?.mode !== 'e2ee') throw new Error('Expected the Session to be encrypted');
    return await runWithServerHttpBaseUrl(fixture.serverBaseUrl, () => callSessionRpc({
      token: credentials.token, sessionId, method: 'abort', request: { reason: 'Stop the current turn.' }, ctx: crypto.ctx,
    }));
  }

  it.each([
    'exhausted pool',
    'single refused account',
    'healthy answer',
  ] as const)('handles waiting messages after foreground Stop of a Claude %s', async mode => {
    const serviceId = ANTHROPIC_CONNECTED_ACCOUNT_SERVICE.localId;
    const healthy = mode === 'healthy answer';
    const pooled = mode === 'exhausted pool';
    const groupId = randomUUID();
    const marker = randomUUID();
    const input = (label: string) => ({ localId: randomUUID(), text: `${marker}-${label}` });
    const warm = input('warm');
    const interrupted = input('interrupted');
    const waiting = [input('waiting-one'), input('waiting-two')];
    const ordinary = input('ordinary');
    const release = Promise.withResolvers<void>();
    const submissions: Array<{ profile: string; localId: string | undefined; status: number }> = [];
    const key = (profile: string) => `sk-ant-synthetic-stop-${profile}`;
    const profiles = pooled ? ['first', 'second', 'chosen'] : ['first', 'chosen'];

    const vendor = tokenServer = await startConnectedServiceRecoveryTokenServer({
      respond: async ({ path, body }) => {
        if (path === '/v1/models') return { status: 200, body: { data: [{ id: 'claude-sonnet-4-6', display_name: 'Sonnet 4.6' }] } };
        if (path !== '/v1/messages') return { status: 404, body: {} };
        const { apiKey, userText } = JSON.parse(body);
        const profile = profiles.find(candidate => key(candidate) === apiKey) ?? 'unknown';
        const message = [warm, interrupted, ...waiting, ordinary].find(row => String(userText).includes(row.text));
        const status = healthy || profile === 'chosen' || message === warm ? 200 : 401;
        submissions.push({ profile, localId: message?.localId, status });
        if (profile === 'first' && message === interrupted) await release.promise;
        return { status, body: status === 401 ? { error: { type: 'authentication_error', message: 'Invalid authentication.' } } : {} };
      },
    });
    const testDir = run.testDir(`claude-foreground-stop-${marker}`);
    const fixture = claudeFixture = await startConnectedServicesClaudeDaemon({
      testDir, testName: 'claude-foreground-stop', tokenUrl: vendor.tokenUrl,
      fakeClaudePath: fakeClaudeFixturePath(), fakeClaudeLogPath: resolve(testDir, 'fake-claude.jsonl'),
      fakeClaudeScenario: 'auth-refused-while-stale-key',
      accountSettings: { claudeUnifiedTerminalEnabled: false },
      serverExtraEnv: { HAPPIER_API_RATE_LIMITS_ENABLED: '0' },
      extraEnv: { HAPPIER_E2E_FAKE_CLAUDE_INFERENCE_URL: new URL('/v1/messages', vendor.tokenUrl).href },
    });
    for (const profileId of profiles) {
      await createConnectedServiceProfile({
        fixture, serviceId, profileId, providerEmail: `claude-${profileId}@example.test`, apiKey: key(profileId),
      });
    }
    if (pooled) {
      await createQualifiedConnectedAccountGroupWhenReadable({
        serverBaseUrl: fixture.serverBaseUrl, authToken: fixture.auth.token, legacyServiceId: serviceId,
        groupId, activeConnectedAccountId: 'first', memberConnectedAccountIds: ['first', 'second'], preTurnProbeMode: 'never',
      });
    }
    const launch = { fixture, serviceId, profileId: 'first', sessionId: randomUUID(), modelId: 'claude-sonnet-4-6' };
    const sessionId = pooled
      ? await spawnConnectedClaudeGroupSessionWhenEligible({ ...launch, groupId })
      : await spawnConnectedClaudeSession(launch);
    const query = { baseUrl: fixture.serverBaseUrl, token: fixture.auth.token, sessionId };
    const snapshot = () => fetchSessionV2(query.baseUrl, query.token, sessionId);
    const pending = async () => (await listPendingQueueV2(query)).data.pending ?? [];
    const send = async (message: typeof warm, kind: 'send_now' | 'enqueue' = 'send_now') =>
      await sendUserMessage({ fixture, sessionId, ...message, requestedAction: { v: 1, kind } });
    const waitingIds = waiting.map(row => row.localId);
    const followerRequests = () => submissions.filter(row => waitingIds.some(id => row.localId === id));

    await send(warm);
    await waitFor(async () => (await snapshot()).latestTurnStatus === 'completed',
      { context: 'Claude answers on the initial account', timeoutMs: 65_000 });
    try {
      await send(interrupted);
      await waitFor(() => submissions.some(row => row.localId === interrupted.localId),
        { context: 'Claude receives the turn to stop', timeoutMs: 45_000 });
      for (const message of waiting) await send(message, 'enqueue');
      expect((await pending()).map(row => row.localId)).toEqual(waitingIds);
      if (healthy) {
        expect((await snapshot()).latestTurnStatus).toBe('in_progress');
        await stopForegroundTurn(fixture, sessionId);
      }
    } finally {
      release.resolve();
    }
    if (healthy) {
      await waitFor(async () => followerRequests().length >= waiting.length && (await pending()).length === 0,
        { context: 'ordinary Stop drains waiting messages without another Send', timeoutMs: 45_000 });
      expect(followerRequests().map(row => row.localId)).toEqual(waitingIds);
      return;
    }

    const recovery = { fixture, sessionId, serviceId, profileId: pooled ? 'second' : 'first', groupId: pooled ? groupId : null };
    await waitFor(async () => (await readRuntimeAuthRecoveryIntent(recovery))?.status === 'cancelled'
      && (await snapshot()).latestTurnStatus === 'failed',
    { context: 'the sign-in refusal is settled before Stop', timeoutMs: 65_000 });
    expect(await readRuntimeAuthRecoveryIntent(recovery)).toMatchObject({
      terminalReason: 'connected_service_credential_reconnect_required',
    });
    expect([...new Set(submissions.filter(row => row.status === 401).map(row => row.profile))])
      .toEqual(pooled ? ['first', 'second'] : ['first']);
    const refusedSession = await snapshot();
    expect(refusedSession.active).toBe(true);
    expect(followerRequests()).toEqual([]);
    const waitingBeforeStop = await pending();
    expect(waitingBeforeStop.map(row => row.localId)).toEqual(waitingIds);
    const heldInPlace = waitingBeforeStop.map(({ localId, position }) => expect.objectContaining({
      localId, position, deliveryStatus: expect.objectContaining({ status: 'blocked' }),
    }));

    await stopForegroundTurn(fixture, sessionId);
    await waitFor(async () => {
      const session = await snapshot();
      return session.latestTurnId === refusedSession.latestTurnId && session.latestTurnStatus === 'cancelled';
    }, { context: 'Home settles the refused turn as cancelled', timeoutMs: 45_000 });
    expect.soft(await pending(), 'Stop holds both unread messages in place at Home').toEqual(heldInPlace);
    expect.soft(followerRequests(), 'Stop sends no waiting message to the refused accounts').toEqual([]);

    const qualifiedServiceId = buildQualifiedPluginContributionKey(
      resolveQualifiedConnectedAccountServiceForLegacyServiceId(serviceId),
    );
    const switched = await daemonControlPostJson({
      port: fixture.daemonPort, controlToken: fixture.controlToken, path: '/connected-service-auth/session/switch',
      timeoutMs: 90_000, body: SessionConnectedServiceAuthSwitchRpcParamsSchema.parse({
        sessionId, agentId: 'claude', bindings: { v: 2, bindingsByServiceId: {
          [qualifiedServiceId]: { source: 'connected', selection: 'profile', profileId: 'chosen' },
        } },
      }),
    });
    expect(switched.status, JSON.stringify(switched.data)).toBe(200);
    expect(switched.data).toMatchObject({ ok: true, result: { ok: true } });
    expect.soft(await pending(), 'choosing a working account leaves both unread messages held').toEqual(heldInPlace);
    expect.soft(submissions.filter(row => row.profile === 'chosen'), 'account choice sends nothing on its own').toEqual([]);

    // Ordinary composer Send joins the queue and releases the hold. Send now is a separate action.
    await send(ordinary, 'enqueue');
    await waitFor(async () => submissions.some(row => row.localId === ordinary.localId && row.status === 200)
      && (await pending()).length === 0 && (await snapshot()).latestTurnStatus === 'completed',
    { context: 'the next Send finishes the held messages and the new message', timeoutMs: 65_000 }).catch(async cause => {
      const session = await snapshot();
      const queue = (await pending()).map(({ localId, position, deliveryStatus }) => ({ localId, position, deliveryStatus }));
      throw new Error(JSON.stringify({ turn: session.latestTurnStatus, issue: session.lastRuntimeIssue?.code,
        queue, submissions }), { cause });
    });
    expect(submissions.filter(row => row.profile === 'chosen')).toEqual(
      [...waitingIds, ordinary.localId].map(localId => ({ profile: 'chosen', localId, status: 200 })),
    );
  }, 420_000);

  async function checkPoolContinuation({ emitsPartialAnswer, warmHost, queueWaiting, creditRefusal = false, stopAt, stopCreditRecoveryAt }: Readonly<{
    emitsPartialAnswer: boolean;
    warmHost: boolean;
    queueWaiting: boolean;
    creditRefusal?: boolean;
    stopCreditRecoveryAt?: 'replacement attach' | 'turn admission' | 'provider submission' | 'provider continuation';
    stopAt?: 'during move' | 'during continuation admission' | 'during continuation admission with a new message';
  }>) {
    const groupId = `claude-pool-continuation-${randomUUID()}`;
    const serviceId = creditRefusal ? 'anthropic' as const : CLAUDE_SUBSCRIPTION_SERVICE_ID;
    let recoveryArmed = false;
    tokenServer = await startConnectedServiceRecoveryTokenServer({
      respond: ({ path, authorization }) => {
        if (path === '/api/oauth/usage' && stopAt === 'during move') {
          return { status: 200, body: {
            five_hour: {
              utilization: recoveryArmed && authorization === 'Bearer pool-continuation-account-a' ? 100 : 0,
              resets_at: new Date(Date.now() + 3_600_000).toISOString(),
            },
          } };
        }
        return answerClaudeVendor(path, 'a', {
          access: 'pool-continuation-account-a', refresh: 'pool-continuation-refresh-a',
        });
      },
    });
    const testDir = run.testDir(groupId);
    const refusalSignal = join(testDir, 'release-pool-refusal');
    const holdBeforeProvider = stopCreditRecoveryAt === 'turn admission' || stopCreditRecoveryAt === 'provider submission';
    const waiting = queueWaiting ? [
      { localId: randomUUID(), text: 'waiting maple' },
      { localId: randomUUID(), text: 'waiting oak' },
    ] : [];
    const continuationSignal = join(testDir, 'release-pool-continuation');
    const waitingBehindContinuation = creditRefusal ? [
      { localId: randomUUID(), text: 'waiting maple' },
      { localId: randomUUID(), text: 'waiting oak' },
    ] : [];
    const phase = (name: string) => {
      if (holdBeforeProvider) console.info('[pool Stop journey]', name);
    };
    const sendsDuringAdmission = stopAt === 'during continuation admission with a new message';
    const holdsAdmission = stopAt === 'during continuation admission' || sendsDuringAdmission;
    let stopSessionId: string | undefined;
    let replacementAttachEntered = false;
    const releaseReplacementAttach = Promise.withResolvers<void>();
    let continuationPostId: number | undefined;
    let continuationPostStatus: number | null = null;
    const releaseContinuationPost = Promise.withResolvers<void>();
    let recoveryEntered = false;
    const releaseRecovery = Promise.withResolvers<void>();
    let creditContinuationSessionId: string | undefined;
    let creditContinuationPostId: number | undefined;
    let creditContinuationPostStatus: number | null = null;
    const readHostLog = async (daemonHomeDir: string, pid: number) => {
      const dir = join(daemonHomeDir, 'logs');
      const name = (await readdir(dir)).find(file => file.endsWith(`-pid-${pid}.log`));
      return name ? readFile(join(dir, name), 'utf8') : '';
    };
    phase('starting Home and daemon');
    claudeFixture = await startConnectedServicesClaudeDaemon({
      testDir,
      testName: 'claude-pool-continuation',
      tokenUrl: tokenServer.tokenUrl,
      fakeClaudePath: fakeClaudeFixturePath(),
      fakeClaudeLogPath: resolve(testDir, 'fake-claude.jsonl'),
      fakeClaudeScenario: creditRefusal ? 'credit-refusal-on-pool-account' : 'usage-limit-on-pool-account',
      accountSettings: { claudeUnifiedTerminalEnabled: false },
      ...(creditRefusal ? { sessionEncryption: 'dataKey' } : {}),
      extraEnv: {
        ...(queueWaiting || creditRefusal || stopAt ? { HAPPIER_E2E_FAKE_CLAUDE_POOL_REFUSAL_SIGNAL: refusalSignal } : {}),
        ...(creditRefusal ? { HAPPIER_E2E_FAKE_CLAUDE_POOL_CONTINUATION_SIGNAL: continuationSignal } : {}),
        ...(holdBeforeProvider ? {
          HAPPIER_E2E_HOLD_CLAUDE_TURN_DIR: testDir,
          NODE_OPTIONS: [withWorkspaceSourceRuntime(process.env).NODE_OPTIONS,
            `--import=${new URL('../../src/fixtures/fake-claude-oauth-profile.mjs', import.meta.url).href}`,
            `--import=${new URL('../../src/fixtures/hold-claude-turn-before-provider.mjs', import.meta.url).href}`].join(' '),
        } : {}),
      },
      serverExtraEnv: { HAPPIER_API_RATE_LIMITS_ENABLED: '0' },
      ...(queueWaiting || creditRefusal || stopAt ? { homeRequestProxy: {
        beforeForwardResponse: async (request) => {
          if (request.id === continuationPostId) continuationPostStatus = request.statusCode;
          if (request.id === creditContinuationPostId) {
            creditContinuationPostStatus = request.statusCode;
            if (stopCreditRecoveryAt === 'replacement attach' && request.statusCode === 200) {
              replacementAttachEntered = true;
              await releaseReplacementAttach.promise;
            }
          }
        },
        onRequestStart: async (request) => {
          if (holdsAdmission && recoveryArmed && continuationPostId === undefined
            && request.method === 'POST' && request.path === `/v2/sessions/${stopSessionId}/pending`) {
            continuationPostId = request.id;
            await releaseContinuationPost.promise;
          }
          if (creditContinuationSessionId && creditContinuationPostId === undefined && request.method === 'POST'
            && request.path === `/v2/sessions/${creditContinuationSessionId}/pending`) {
            creditContinuationPostId = request.id;
          }
          const recoveryBoundaryReached = stopAt === 'during move'
            ? request.method === 'POST' && request.path === '/v4/connect/qualified/group/active-account'
            : request.method === 'GET' && request.path.startsWith('/v4/connect/qualified/group?');
          if (recoveryArmed && !recoveryEntered && recoveryBoundaryReached) {
            recoveryEntered = true;
            await releaseRecovery.promise;
          }
        },
      } } : {}),
    });
    phase('daemon started');
    const current = claudeFixture;
    for (const profileId of ['a', 'b']) {
      await createConnectedServiceProfile({
        fixture: creditRefusal ? { ...current, machineKey: current.auth.accountMachineKey } : current,
        serviceId, profileId, providerEmail: `claude-${profileId}@example.test`,
        providerAccountId: `acct-claude-${profileId}`, providerOrganizationId: `org-claude-${profileId}`,
        ...(creditRefusal ? { apiKey: `pool-continuation-account-${profileId}` } : {
          accessToken: `pool-continuation-account-${profileId}`, refreshToken: `pool-continuation-refresh-${profileId}`,
          idToken: null, scope: CLAUDE_CODE_E2E_OAUTH_SCOPE, tokenType: 'Bearer',
        }),
      });
    }
    const group = {
      serverBaseUrl: current.serverBaseUrl, authToken: current.auth.token, legacyServiceId: serviceId, groupId,
    };
    await createQualifiedConnectedAccountGroupWhenReadable({
      ...group, activeConnectedAccountId: 'a', memberConnectedAccountIds: ['a', 'b'], preTurnProbeMode: 'never',
    });
    const modelId = 'claude-sonnet-4-6';
    const siblingId = warmHost || creditRefusal
      ? await spawnConnectedClaudeSession({ fixture: current, sessionId: randomUUID(), profileId: 'b', modelId, serviceId })
      : null;
    const hostedPid = async (id: string) => {
      const { data } = await daemonControlPostJson<{ children: Array<{ happySessionId: string; pid: number }> }>({
        port: current.daemonPort, path: '/list', controlToken: current.controlToken, body: {},
      });
      return data.children.find(child => child.happySessionId === id)?.pid;
    };
    const sessionId = await spawnConnectedClaudeGroupSessionWhenEligible({
      fixture: current, sessionId: randomUUID(), groupId, profileId: 'a', modelId, serviceId,
    });
    const originalPid = siblingId ? await hostedPid(sessionId) : undefined;
    if (siblingId) {
      expect(originalPid).toEqual(expect.any(Number));
      expect(await hostedPid(siblingId)).toBe(originalPid);
    }
    const storedCredentials = creditRefusal
      ? decodeStoredCredentials(buildTestAccountCliAuthCredentials({ auth: current.auth, mode: 'dataKey' }))
      : null;
    if (creditRefusal) expect(storedCredentials?.encryption?.type).toBe('dataKey');
    const send = (input: Pick<Parameters<typeof sendUserMessage>[0], 'text' | 'localId' | 'requestedAction'>) =>
      sendUserMessage({ fixture: current, sessionId, ...input, ...(storedCredentials ? { credentials: storedCredentials } : {}) });
    const events = () => readFakeClaudeLogEvents(current.fakeClaudeLogPath);
    const query = { baseUrl: current.serverBaseUrl, token: current.auth.token, sessionId };
    const readSession = () => fetchSessionV2(query.baseUrl, query.token, sessionId);
    const providerInputs = async () => (await events()).filter(event => event.type === 'sdk_pool_input');
    if (creditRefusal) expect((await readSession()).dataEncryptionKey).toEqual(expect.any(String));
    phase('Session attached');
    await send({ text: 'pool continuation ash' });
    await waitFor(async () => (await providerInputs()).some(event => event.account === 'a' && event.input === 'pool continuation ash')
      && (await readSession()).latestTurnStatus === 'completed',
    { timeoutMs: 60_000, context: 'account A answers the control turn' });

    if (stopCreditRecoveryAt) {
      if (!storedCredentials) throw new Error('Expected account credentials for the encrypted Session');
      const refused = 'pool continuation birch after partial output';
      const continuation = 'Continue where you left off';
      const before = { localId: randomUUID(), text: 'queued fennel before Stop' };
      const next = { localId: randomUUID(), text: 'next dill' };
      const continued = async () => (await providerInputs()).filter(event => event.account === 'b' && event.input === continuation);
      const { crypto } = await openSessionForRead({
        rawSession: await readSession(), accountEncryptionMode: 'e2ee', credentials: storedCredentials,
      });
      if (crypto?.mode !== 'e2ee') throw new Error('Expected an encrypted Session transcript');
      const readAnswers = async () => (await fetchMessagesSince({ ...query, afterSeq: 0 }))
        .map(row => JSON.stringify(decryptStoredSessionPayload({ ...crypto, value: row.content.c })));
      let stop: unknown;
      let continuationLocalId: string | undefined;
      const readQueue = async () => (await listPendingQueueV2(query)).data.pending ?? [];
      phase('control turn answered');
      try {
        await send({ text: refused, requestedAction: { v: 1, kind: 'send_now' } });
        await waitFor(async () => (await providerInputs()).some(event => event.account === 'a'
          && event.input === refused && event.refused) && (await readSession()).latestTurnStatus === 'in_progress',
        { timeoutMs: 30_000, context: 'A receives the turn before sending its credit refusal' });
        stopSessionId = sessionId;
        creditContinuationSessionId = sessionId;
        if (holdBeforeProvider) {
          const priorEchoes = (await fetchMessagesSince({ ...query, afterSeq: 0 }))
            .map(row => row.localId).filter(localId => localId?.startsWith('claude-jsonl:main:user:'));
          await writeFile(join(testDir, 'hold'), JSON.stringify({
            boundary: stopCreditRecoveryAt,
            sessionId,
            gitIdentity: createHash('sha256').update(sessionId).digest('hex'),
            priorEchoes,
          }));
        }
        phase('releasing A refusal');
        await writeFile(refusalSignal, '');
        await waitFor(async () => (await fetchQualifiedConnectedAccountGroup(group)).activeConnectedAccountId === 'b',
          { timeoutMs: 45_000, context: 'the credit refusal moves the pool to B' });
        phase('B selected');
        if (stopCreditRecoveryAt === 'replacement attach') {
          await waitFor(() => replacementAttachEntered,
            { timeoutMs: 45_000, context: 'Home commits Continue before the replacement can launch' });
          expect(await continued()).toHaveLength(0);
        } else if (holdBeforeProvider) {
          await waitFor(async () => (await readdir(testDir)).includes('entered'),
            { timeoutMs: 45_000, context: `the replacement takes Continue into ${stopCreditRecoveryAt}` });
          phase(`${stopCreditRecoveryAt} held`);
          const claim = (await readQueue()).find(row => isContinuationLocalId(row.localId));
          expect(claim).toMatchObject({ status: 'queued', deliveryState: 'delivering' });
          continuationLocalId = claim?.localId;
          expect(await continued()).toHaveLength(0);
          await send({ ...before, requestedAction: { v: 1, kind: 'enqueue' } });
          expect((await readQueue()).map(row => row.localId)).toEqual([continuationLocalId, before.localId]);
        } else {
          await waitFor(async () => (await continued()).length > 0,
            { timeoutMs: 60_000, context: 'the automatic Continue reaches B' });
        }
        phase('calling Stop');
        stop = await stopForegroundTurn(current, sessionId, storedCredentials).catch((error: unknown) => ({
          ok: false, errorCode: readRpcErrorCode(error) ?? 'session_rpc_failed',
        }));
        phase('Stop returned');
      } finally {
        releaseReplacementAttach.resolve();
        if (holdBeforeProvider) await writeFile(join(testDir, 'release'), '');
        await writeFile(continuationSignal, '');
        await writeFile(refusalSignal, '');
      }
      const stopResponse = asRecord(stop);
      expect.soft(stop == null || stopResponse?.ok === true || stopResponse?.requested === true,
        `Home Stop returned ${JSON.stringify(stopResponse)}`).toBe(true);
      if (stopCreditRecoveryAt === 'replacement attach' && stopResponse?.ok === false) {
        // Observe what the refused Stop allowed before enqueueing anything that could supersede Continue.
        await waitFor(async () => (await readAnswers()).some(answer => answer?.includes(` replied to ${continuation}`)),
          { timeoutMs: 60_000, context: 'B answers the automatic Continue after Home refuses Stop' });
      }
      await waitFor(async () => (await readSession()).latestTurnStatus === 'cancelled',
        { timeoutMs: 45_000, context: 'Stop cancels the interrupted turn' });
      if (stopCreditRecoveryAt === 'replacement attach') {
        await waitFor(async () => !(await readSession()).active && !(await hostedPid(sessionId)),
          { timeoutMs: 45_000, context: 'Stop closes the opening replacement' });
        expect((await fetchQualifiedConnectedAccountGroup(group)).activeConnectedAccountId).toBe('b');
        expect((await providerInputs()).filter(event => event.account === 'b')).toEqual([]);
        expect(await hostedPid(siblingId!)).toBe(originalPid);
      }
      phase('sending next input');
      await send({ ...next, requestedAction: { v: 1, kind: 'enqueue' } });
      if (stopCreditRecoveryAt === 'replacement attach' || !(await readSession()).active) {
        const resumed = await runWithServerHttpBaseUrl(query.baseUrl, async () => {
          const rawSession = await fetchSessionById({ token: storedCredentials.token, sessionId, reason: 'session-control' });
          if (!rawSession) throw new Error('The stopped Session is missing from Home');
          const { ownerMetadata } = await openSessionForRead({
            credentials: storedCredentials, rawSession, accountEncryptionMode: 'e2ee',
          });
          if (!ownerMetadata) throw new Error('Cannot open the stopped Session metadata');
          return requestInactiveSessionResume({
            credentials: storedCredentials, sessionId, rawSession, metadata: ownerMetadata, requestId: next.localId,
            executionAuthority: 'present_user', crossesStopHold: true, waitForReady: true, timeoutMs: 90_000,
          });
        });
        expect(resumed).toMatchObject({ ok: true });
      }
      if (holdBeforeProvider) {
        await expect.poll(async () => {
          const session = await readSession();
          const queue = await readQueue();
          const row = asRecord(queue.find(row => row.localId === continuationLocalId));
          const typedInputs = (await providerInputs()).filter(event => event.input === before.text || event.input === next.text);
          const discarded = (await listPendingQueueV2({ ...query, includeDiscarded: true })).data.pending
            ?.find(row => row.localId === continuationLocalId && row.status === 'discarded');
          return {
            typedInputs: typedInputs.map(({ account, input }) => [account, input]),
            discardedReason: discarded?.discardedReason,
            continuation: row ? { status: row.status, deliveryStatus: row.deliveryStatus, failure: row.failure } : undefined,
            typedStillPending: queue.filter(row => row.localId === before.localId || row.localId === next.localId).map(row => row.localId),
            pendingCount: session.pendingCount,
            pendingBlockedCount: session.pendingBlockedCount,
            latestTurnStatus: session.latestTurnStatus,
          };
        }, { timeout: 45_000, message: 'B answers the next typed message and Stop leaves no blocked Continue' }).toMatchObject({
          typedInputs: [['b', before.text], ['b', next.text]],
          discardedReason: stopCreditRecoveryAt === 'turn admission'
            ? 'provider_rejected_before_acceptance'
            : 'provider_unavailable_before_acceptance',
          continuation: undefined, typedStillPending: [],
          pendingCount: 0, pendingBlockedCount: 0, latestTurnStatus: 'completed',
        });
      }
      await waitFor(async () => (await readAnswers()).some(answer => answer?.includes(` replied to ${next.text}`))
        && (await readSession()).latestTurnStatus === 'completed',
      { timeoutMs: 60_000, context: 'B answers the next message after the interrupted turn' });
      const answers = await readAnswers();
      if (holdBeforeProvider) expect(answers.filter(answer => answer?.includes(` replied to ${before.text}`))).toHaveLength(1);
      const maximumContinuations = stopCreditRecoveryAt === 'provider continuation' ? 1 : 0;
      expect.soft((await continued()).length).toBeLessThanOrEqual(maximumContinuations);
      expect(answers.filter(answer => answer?.includes(` replied to ${continuation}`))).toHaveLength(0);
      expect(answers.filter(answer => answer?.includes(` replied to ${next.text}`))).toHaveLength(1);
      expect((await providerInputs()).filter(event => event.input === next.text).map(event => event.account)).toEqual(['b']);
      return;
    }

    if (stopAt) {
      stopSessionId = sessionId;
      const stop = () => stopForegroundTurn(current, sessionId, storedCredentials ?? undefined);
      const old = { localId: randomUUID(), text: 'waiting alder before Stop' };
      const sendQueued = (row: typeof old) => send({ ...row, requestedAction: { v: 1, kind: 'enqueue' } });
      const text = 'pool continuation birch after partial output';
      const next = { localId: randomUUID(), text: 'next dill' };
      const afterReopen = { localId: randomUUID(), text: 'next elm after reopening' };
      const pending = async () => (await listPendingQueueV2(query)).data.pending ?? [];
      const vendorHistory = async () => (await providerInputs()).map(event => [event.account, event.input]);
      const inspect = async (stage: string) => {
        const queue = await pending();
        const history = await vendorHistory();
        if (stopAt === 'during continuation admission') {
          const archive = (await listPendingQueueV2({ ...query, includeDiscarded: true })).data.pending ?? [];
          console.info('STOPCONT', JSON.stringify({
            stage, continuationPostStatus, active: (await readSession()).active,
            pending: queue.map(row => ({ localId: row.localId, status: row.status })),
            archive: archive.map(row => ({ localId: row.localId, status: row.status })), history,
          }));
        }
        return { queue, history };
      };
      const reportPendingFailure = async () => {
        const pid = await hostedPid(sessionId).catch(() => undefined);
        const host = pid ? await readHostLog(current.daemonHomeDir, pid).catch(() => '') : '';
        const home = await readFile(current.server.proc.stdoutPath, 'utf8').catch(() => '');
        console.error('Stop during continuation admission', {
          testDir, pid,
          runner: host.split('\n').filter(line => /pendingQueue|INPUT-CONSUMER|materialize|foreground.*ready/i.test(line)).slice(-24),
          home: home.split('\n').filter(line => line.includes(sessionId) && /pending|admission/i.test(line)).slice(-24),
        });
      };
      const waitForAnswer = async (input: typeof next, previousTurnId: Awaited<ReturnType<typeof readSession>>['latestTurnId']) => {
        await waitFor(async () => {
          const session = await readSession();
          return Boolean(session.latestTurnId && session.latestTurnId !== previousTurnId
            && session.latestTurnStatus === 'completed'
            && (await providerInputs()).some(event => event.input === input.text)
            && !(await pending()).some(row => row.localId === input.localId));
        }, { timeoutMs: 45_000, context: `Home settles B's answer to ${input.text}` });
      };
      let turnBeforeSend: Awaited<ReturnType<typeof readSession>>['latestTurnId'] = null;
      try {
        await send({ text });
        await waitFor(async () => (await providerInputs()).some(event => event.input === text)
          && (await readSession()).latestTurnStatus === 'in_progress',
        { timeoutMs: 30_000, context: 'A is working before the controlled refusal' });
        if (stopAt === 'during move') {
          await sendQueued(old);
          expect((await pending()).map(row => row.localId)).toContain(old.localId);
        }
        recoveryArmed = true;
        await writeFile(refusalSignal, '');
        await waitFor(async () => recoveryEntered && (await providerInputs()).some(event => event.input === text && event.refused),
          { timeoutMs: 20_000, context: 'the real refusal reaches pool recovery' });
        if (stopAt === 'during move') {
          const stopped = await stop();
          const stopResponse = asRecord(stopped);
          expect(stopped == null || stopResponse?.ok === true || stopResponse?.requested === true,
            `Home Stop returned ${JSON.stringify(stopResponse)}`).toBe(true);
          await waitFor(async () => (await readSession()).latestTurnStatus === 'cancelled',
            { timeoutMs: 45_000, context: 'Home applies Stop before the pool commits the move' });
        }
        releaseRecovery.resolve();
        if (holdsAdmission) {
          await waitFor(() => continuationPostId !== undefined,
            { timeoutMs: 45_000, context: 'the daemon starts admitting the automatic continuation' });
          await stop();
          await waitFor(async () => (await readSession()).latestTurnStatus === 'cancelled',
            { timeoutMs: 45_000, context: 'Home applies Stop before continuation admission' });
          if (sendsDuringAdmission) {
            turnBeforeSend = (await readSession()).latestTurnId;
            await sendQueued(next);
            expect((await pending()).map(row => row.localId)).toEqual([next.localId]);
          }
          releaseContinuationPost.resolve();
          await waitFor(() => continuationPostStatus !== null,
            { timeoutMs: 45_000, context: 'Home handles the delayed continuation admission' });
        }
        await waitFor(async () => (await fetchQualifiedConnectedAccountGroup(group)).activeConnectedAccountId === 'b',
          { timeoutMs: 45_000, context: 'the pool moves to B after Stop' });
        if (sendsDuringAdmission) {
          expect(continuationPostStatus).toBe(200);
          await waitForAnswer(next, turnBeforeSend);
          expect((await providerInputs()).filter(event => event.account === 'b').map(event => event.input)).toEqual([next.text]);
          const transcript = await fetchMessagesSince({ ...query, afterSeq: 0 });
          const sentRows = transcript.filter(row => row.localId === next.localId);
          expect(sentRows).toHaveLength(1);
          expect(transcript.some(row => row.localId?.startsWith('connected-service-continuation:'))).toBe(false);
          if (!storedCredentials) throw new Error('Expected account credentials for the encrypted Session');
          const { crypto } = await openSessionForRead({
            rawSession: await readSession(), accountEncryptionMode: 'e2ee', credentials: storedCredentials,
          });
          if (crypto?.mode !== 'e2ee') throw new Error('Expected an encrypted Session transcript');
          const answers = transcript.filter(row => row.seq > sentRows[0]!.seq)
            .map(row => JSON.stringify(decryptStoredSessionPayload({ ...crypto, value: row.content.c })));
          expect(answers.filter(answer => answer?.includes(` replied to ${next.text}`))).toHaveLength(1);
          expect(await pending()).toEqual([]);
          return;
        }
        if (stopAt === 'during continuation admission') {
          expect(continuationPostStatus).toBe(400);
          await waitFor(async () => !(await readSession()).active && !(await hostedPid(sessionId)),
            { timeoutMs: 45_000, context: 'Stop closes the opening runner' });
          const afterStop = await inspect('after Stop');
          const expected = [['a', 'pool continuation ash'], ['a', text]];
          expect(afterStop.history).toEqual(expected);
          expect(afterStop.queue.every(row => row.localId.startsWith('connected-service-continuation:'))).toBe(true);
          if (!storedCredentials) throw new Error('Expected account credentials for the encrypted Session');
          const credentials = storedCredentials;
          const resume = (requestId: string) => runWithServerHttpBaseUrl(query.baseUrl, async () => {
            const rawSession = await fetchSessionById({ token: credentials.token, sessionId, reason: 'session-control' });
            if (!rawSession) throw new Error('The stopped Session is missing from Home');
            const { ownerMetadata } = await openSessionForRead({ credentials, rawSession, accountEncryptionMode: 'e2ee' });
            if (!ownerMetadata) throw new Error('Cannot open the stopped Session metadata');
            return requestInactiveSessionResume({
              credentials, sessionId, rawSession, metadata: ownerMetadata, requestId,
              executionAuthority: 'present_user', crossesStopHold: true, waitForReady: true, timeoutMs: 90_000,
            });
          });
          let afterNext: Awaited<ReturnType<typeof inspect>>;
          try {
            // The App queues the message and uses the same request ID to resume after a person's Stop.
            const previousTurnId = (await readSession()).latestTurnId;
            await send({ ...next, requestedAction: { v: 1, kind: 'enqueue' } });
            expect(await resume(next.localId)).toMatchObject({ ok: true });
            await waitForAnswer(next, previousTurnId);
          } catch (error) {
            await reportPendingFailure();
            throw error;
          } finally {
            afterNext = await inspect('after next message');
          }

          const stopped = await daemonControlPostJson({
            port: current.daemonPort, path: '/stop-session', controlToken: current.controlToken, body: { sessionId },
          });
          expect(stopped.status).toBe(200);
          await waitFor(async () => !(await readSession()).active && !(await hostedPid(sessionId)),
            { timeoutMs: 30_000, context: 'the agent has closed before reopening' });
          const reopened = await resume(randomUUID());
          expect(reopened).toMatchObject({ ok: true });
          await waitFor(async () => (await readSession()).active === true && !!(await hostedPid(sessionId)),
            { timeoutMs: 45_000, context: 'the same Session reopens' });
          const afterOpening = await inspect('after reopening without input');
          const turnBeforeReopenedSend = (await readSession()).latestTurnId;
          await send(afterReopen);
          try {
            await waitForAnswer(afterReopen, turnBeforeReopenedSend);
          } catch (error) {
            await reportPendingFailure();
            throw error;
          }
          const afterAnswer = await inspect('after reopening and another message');
          expect(afterNext).toEqual({ queue: [], history: [...expected, ['b', next.text]] });
          expect(afterOpening).toEqual({ queue: [], history: [...expected, ['b', next.text]] });
          expect(afterAnswer).toEqual({ queue: [], history: [...expected, ['b', next.text], ['b', afterReopen.text]] });
          return;
        }
        expect(await readSession()).toMatchObject({ latestTurnStatus: 'cancelled', lastRuntimeIssue: null });
        expect(await vendorHistory()).toEqual([['a', 'pool continuation ash'], ['a', text]]);
        expect(await pending()).toMatchObject([{ localId: old.localId, status: 'queued' }]);
        await sendQueued(next);
        await expect.poll(async () => {
          const session = await readSession();
          return {
            answers: (await providerInputs()).filter(event => event.account === 'b').map(event => event.input),
            queue: await pending(),
            turn: session.latestTurnStatus,
          };
        }, { timeout: 30_000, message: 'the next Send delivers both messages once in order on B' }).toMatchObject({
          answers: [old.text, next.text],
          queue: [],
          turn: 'completed',
        });
      } finally {
        await writeFile(refusalSignal, '');
        releaseRecovery.resolve();
        releaseContinuationPost.resolve();
        if (holdsAdmission) await writeFile(continuationSignal, '');
      }
      return;
    }

    const localId = randomUUID();
    const text = emitsPartialAnswer ? 'pool continuation birch after partial output' : 'pool continuation birch';
    try {
      await send({ localId, text, requestedAction: { v: 1, kind: creditRefusal ? 'send_now' : 'enqueue' } });
      if (creditRefusal) {
        expect(originalPid).toEqual(expect.any(Number));
        creditContinuationSessionId = sessionId;
        await writeFile(refusalSignal, '');
      }
      if (queueWaiting) {
        await waitFor(async () => (await providerInputs()).some(event => event.input === text),
          { timeoutMs: 40_000, context: 'account A receives the turn before the vendor refuses it' });
        for (const queued of waiting) {
          await sendUserMessage({ fixture: current, sessionId, ...queued, requestedAction: { v: 1, kind: 'enqueue' } });
        }
        expect((await listPendingQueueV2(query)).data.pending?.map(row => row.localId))
          .toEqual(waiting.map(row => row.localId));
        recoveryArmed = true;
        await writeFile(refusalSignal, '');
        await waitFor(() => recoveryEntered, { timeoutMs: 30_000, context: 'the daemon waits for the pool read' });
        await sleep(2_500);
        expect((await providerInputs()).filter(event => event.account === 'a').map(event => event.input))
          .toEqual(['pool continuation ash', text]);
        releaseRecovery.resolve();
      }
      await waitFor(async () => (await fetchQualifiedConnectedAccountGroup(group)).activeConnectedAccountId === 'b',
        { timeoutMs: 60_000, context: 'the real provider refusal moves the pool to B' });
    } finally {
      releaseRecovery.resolve();
    }

    if (creditRefusal) {
      await waitFor(async () => (await providerInputs()).some(event => event.account === 'b'
        && event.input === 'Continue where you left off'), {
        timeoutMs: 60_000, context: 'replacement claims the durable continuation',
      });
      expect(creditContinuationPostStatus).toBe(200);
      expect((await events()).some(event => event.type === 'sdk_pool_tool_result')).toBe(true);
      try {
        for (const queued of waitingBehindContinuation) {
          await send({ ...queued, requestedAction: { v: 1, kind: 'enqueue' } });
        }
        expect((await listPendingQueueV2(query)).data.pending?.map(row => row.localId))
          .toEqual(waitingBehindContinuation.map(row => row.localId));
      } finally {
        await writeFile(continuationSignal, '');
      }
    }

    const expectedInputs = [
      'Continue where you left off',
      ...waiting.map(row => row.text),
      ...waitingBehindContinuation.map(row => row.text),
    ];
    await waitFor(async () => (await providerInputs()).filter(event => event.account === 'b').length >= expectedInputs.length
      && (await readSession()).latestTurnStatus === 'completed'
      && (await listPendingQueueV2(query)).data.pending?.length === 0,
    { timeoutMs: 60_000, context: 'replacement claims the durable input and answers' });

    if (siblingId) {
      expect(await hostedPid(sessionId)).toBe(originalPid);
      expect(await hostedPid(siblingId)).toBe(originalPid);
    }
    expect((await readSession()).active).toBe(true);
    const history = await providerInputs();
    const refusal = history.find(event => event.account === 'a' && event.refused === true);
    expect(refusal).toMatchObject({ input: text, model: modelId });
    const answers = history.filter(event => event.account === 'b');
    expect(answers.map(event => ({ input: event.input, model: event.model })))
      .toEqual(expectedInputs.map(input => ({ input, model: modelId })));
    expect(answers[0]?.invocationId).not.toBe(refusal?.invocationId);
    const transcript = await fetchMessagesSince({ ...query, afterSeq: 0 });
    if (creditRefusal) {
      expect(refusal?.sessionId).toEqual(expect.any(String));
      expect(answers[0]?.resumeSessionId).toBe(refusal?.sessionId);
      expect(answers.map(event => event.sessionId)).toEqual(expectedInputs.map(() => refusal?.sessionId));
      if (!storedCredentials) throw new Error('Expected account credentials for the encrypted Session');
      const { crypto } = await openSessionForRead({
        rawSession: await readSession(), accountEncryptionMode: 'e2ee', credentials: storedCredentials,
      });
      if (crypto?.mode !== 'e2ee') throw new Error('Expected an encrypted Session transcript');
      const visibleReplies = transcript.map(row => JSON.stringify(decryptStoredSessionPayload({ ...crypto, value: row.content.c })))
        .flatMap(row => {
          const reply = expectedInputs.find(input => row?.includes(`Account B replied to ${input}`));
          return reply === undefined ? [] : [reply];
        });
      expect(visibleReplies).toEqual(expectedInputs);
    }
    for (const id of [localId, ...[...waiting, ...waitingBehindContinuation].map(row => row.localId)]) {
      expect(transcript.filter(row => row.localId === id)).toHaveLength(1);
    }
    expect(transcript.filter(row => row.localId?.startsWith('connected-service-continuation:')))
      .toHaveLength(1);
    expect((await listPendingQueueV2(query)).data.pending).toEqual([]);
  }

  it.each([
    { boundary: 'with no visible answer yet', emitsPartialAnswer: false, warmHost: false, queueWaiting: false },
    { boundary: 'with a partial answer in the same Session host', emitsPartialAnswer: true, warmHost: true, queueWaiting: false },
    { boundary: 'with two waiting messages', emitsPartialAnswer: true, warmHost: false, queueWaiting: true },
  ])('continues accepted input on the replacement pool account $boundary', checkPoolContinuation, 360_000);

  it.each(['during move', 'during continuation admission', 'during continuation admission with a new message'] as const)(
    'ends the turn and drains real messages on B when a person stops %s', async stopAt => {
      await checkPoolContinuation({
        emitsPartialAnswer: true, warmHost: false, queueWaiting: false, stopAt,
        creditRefusal: stopAt !== 'during move',
      });
    }, 360_000,
  );

  it.each(['replacement attach', 'turn admission', 'provider submission', 'provider continuation'] as const)(
    'stops API-key pool recovery at %s',
    async stopCreditRecoveryAt => {
      await checkPoolContinuation({
        emitsPartialAnswer: true, warmHost: false, queueWaiting: false, creditRefusal: true, stopCreditRecoveryAt,
      });
    },
    360_000,
  );

  it('continues after a credit refusal in a warm encrypted host with an API-key pool', async () => {
    await checkPoolContinuation({ emitsPartialAnswer: true, warmHost: false, queueWaiting: false, creditRefusal: true });
  }, 360_000);

  it.each([
    { title: 'reports an Anthropic API-key 401 before a manual account switch and answers each input once', replacementWorks: true },
    { title: 'keeps the sign-in diagnosis when a manual switch selects another refused key', replacementWorks: false },
  ])('$title', async ({ replacementWorks }) => {
    const refusedLocalId = randomUUID();
    const newerLocalId = randomUUID();
    const refusedText = `API_KEY_401_REFUSED_${refusedLocalId}`;
    const newerText = `API_KEY_NEWER_${newerLocalId}`;
    const serviceId = ANTHROPIC_CONNECTED_ACCOUNT_SERVICE.localId;
    const qualifiedServiceId = buildQualifiedPluginContributionKey(ANTHROPIC_CONNECTED_ACCOUNT_SERVICE);
    const credentialRequests: Array<{ method: string; path: string }> = [];
    const credentialHealthPath = '/v4/connect/qualified/credential/health';
    const credentialHealthWrites: Array<{
      ref: unknown;
      expectedCredentialRevision: string | null;
      status: string;
      reconnectRequired: boolean;
      httpStatus: number | null;
    }> = [];
    let observeCredentials = false;
    const refusedKey = 'sk-ant' + '-synthetic-stale-refused';
    const replacementKey = 'sk-ant' + '-synthetic-renewed-replacement';
    const submissions: Array<{ apiKey: string; userText: string; status: number }> = [];
    const releaseContinuedAnswer = Promise.withResolvers<void>();
    tokenServer = await startConnectedServiceRecoveryTokenServer({
      respond: async ({ path, body }) => {
        if (path === '/v1/messages') {
          const { apiKey, userText } = JSON.parse(body);
          const status = replacementWorks && apiKey === replacementKey ? 200 : 401;
          submissions.push({ apiKey, userText, status });
          if (status === 200 && userText.includes(refusedText)) await releaseContinuedAnswer.promise;
          return { status, body: status === 401 ? { error: { type: 'authentication_error', message: 'Invalid API key.' } } : {} };
        }
        return path === '/v1/models'
          ? { status: 200, body: { data: [{ id: 'claude-sonnet-4-6', display_name: 'Sonnet 4.6' }] } }
          : { status: 404, body: {} };
      },
    });
    const testDir = run.testDir(`claude-api-key-manual-switch-${randomUUID()}`);
    claudeFixture = await startConnectedServicesClaudeDaemon({
      testDir,
      testName: 'claude-api-key-manual-switch',
      tokenUrl: tokenServer.tokenUrl,
      fakeClaudePath: fakeClaudeFixturePath(),
      fakeClaudeLogPath: resolve(testDir, 'fake-claude.jsonl'),
      fakeClaudeScenario: 'auth-refused-while-stale-key',
      accountSettings: { claudeUnifiedTerminalEnabled: false },
      homeRequestProxy: {
        onRequestStart: request => {
          if (observeCredentials && request.path.startsWith('/v4/connect/qualified/credential')) {
            credentialRequests.push({ method: request.method, path: request.path });
          }
        },
        captureRequestBody: request => request.method === 'PATCH' && request.path === credentialHealthPath,
        beforeForwardResponse: request => {
          if (!observeCredentials || request.method !== 'PATCH' || request.path !== credentialHealthPath) return;
          const { ref, expectedCredentialRevision, health } = QualifiedConnectedAccountCredentialHealthPatchV4Schema.parse(
            JSON.parse(request.body?.text ?? 'null'),
          );
          credentialHealthWrites.push({
            ref, expectedCredentialRevision, status: health.status, reconnectRequired: health.reconnectRequired,
            httpStatus: request.statusCode,
          });
        },
      },
      serverExtraEnv: { HAPPIER_API_RATE_LIMITS_ENABLED: '0' },
      extraEnv: { HAPPIER_E2E_FAKE_CLAUDE_INFERENCE_URL: new URL('/v1/messages', tokenServer.tokenUrl).href },
    });
    const current = claudeFixture;
    const refusedCredentialRevision = await createConnectedServiceProfile({
      fixture: current,
      serviceId,
      profileId: 'refused-account',
      providerEmail: 'refused-account@example.test',
      apiKey: refusedKey,
    });
    const replacementCredentialRevision = await createConnectedServiceProfile({
      fixture: current,
      serviceId,
      profileId: 'replacement-account',
      providerEmail: 'replacement-account@example.test',
      apiKey: replacementKey,
    });

    const sessionId = await spawnConnectedClaudeSession({
      fixture: current,
      sessionId: randomUUID(),
      profileId: 'refused-account',
      serviceId,
      modelId: 'claude-sonnet-4-6',
    });
    const query = { baseUrl: current.serverBaseUrl, token: current.auth.token, sessionId };
    const events = () => readFakeClaudeLogEvents(current.fakeClaudeLogPath);
    const expectedHealthWrite = (accountId: string, expectedCredentialRevision: string) => ({
      ref: { service: resolveQualifiedConnectedAccountServiceForLegacyServiceId(serviceId), accountId },
      expectedCredentialRevision, status: 'needs_reauth', reconnectRequired: true, httpStatus: 200,
    });
    const refusedHealthWrite = expectedHealthWrite('refused-account', refusedCredentialRevision);
    const replacementHealthWrite = expectedHealthWrite('replacement-account', replacementCredentialRevision);
    const expectCredentialHealthWrites = (...expected: Array<ReturnType<typeof expectedHealthWrite>>) => {
      expect(credentialHealthWrites).toEqual(expected);
      expect(credentialRequests.filter(request => request.method !== 'GET'))
        .toEqual(expected.map(() => ({ method: 'PATCH', path: credentialHealthPath })));
    };
    observeCredentials = true;
    await sendUserMessage({ fixture: current, sessionId, localId: refusedLocalId, text: refusedText });
    await waitFor(async () => (await events()).some(event => event.type === 'sdk_auth_refused'
      && typeof event.userText === 'string' && event.userText.includes(refusedText))
      && (await fetchSessionV2(query.baseUrl, query.token, sessionId)).latestTurnStatus === 'failed', {
      timeoutMs: 90_000,
      context: 'the real Claude runner reports the stand-in 401 through control-server intake',
    });
    const refusedSession = await fetchSessionV2(query.baseUrl, query.token, sessionId);
    expect(refusedSession.lastRuntimeIssue).toMatchObject({
      source: 'auth_error', code: 'claude_authentication_failed',
      failureCause: { phase: 'authentication', failureReason: 'authentication_required', httpStatus: 401 },
      usageLimit: { connectedService: { serviceId: qualifiedServiceId, profileId: 'refused-account', groupId: null } },
    });
    expect(submissions).toEqual([
      { apiKey: refusedKey, userText: expect.stringContaining(refusedText), status: 401 },
      { apiKey: refusedKey, userText: expect.stringContaining(refusedText), status: 401 },
    ]);
    await waitFor(() => credentialRequests.some(request => {
      const url = new URL(request.path, query.baseUrl);
      const ref = asRecord(JSON.parse(url.searchParams.get('ref') ?? 'null'));
      return request.method === 'GET' && url.pathname === '/v4/connect/qualified/credential'
        && ref?.accountId === 'refused-account';
    }), { timeoutMs: 30_000, context: 'the daemon checks the exact credential reported by the runner' });
    const recovery = { fixture: current, sessionId, serviceId, profileId: 'refused-account', groupId: null };
    await waitFor(async () => (await readRuntimeAuthRecoveryIntent(recovery))?.status === 'cancelled', {
      timeoutMs: 30_000,
      context: 'a single refused key settles as requiring reconnection',
    });
    expect(await readRuntimeAuthRecoveryIntent(recovery)).toMatchObject({
      profileId: 'refused-account',
      terminalReason: 'connected_service_credential_reconnect_required',
      attemptCount: 0,
      nextRetryAtMs: null,
      switchesThisTurn: 0,
    });
    // Recovery awaits Home's health response before settling the reconnect intent.
    expectCredentialHealthWrites(refusedHealthWrite);
    const beforeSwitch = await events();
    expect(beforeSwitch.filter(event => event.type === 'sdk_auth_refused')).toHaveLength(1);
    expect(beforeSwitch.filter(event => event.type === 'sdk_auth_accepted')).toHaveLength(0);

    const credentials: StoredCredentials = {
      token: current.auth.token,
      encryption: { type: 'legacy', secret: current.accountSecret },
    };
    const opened = await openSessionForRead({
      rawSession: await fetchSessionV2(query.baseUrl, query.token, sessionId),
      accountEncryptionMode: 'e2ee',
      credentials,
    });
    const machineId = opened.ownerMetadata?.machineId;
    if (typeof machineId !== 'string') throw new Error('The Claude Session has no Machine');
    const choices = SessionConnectedServiceAuthSwitchOptionsResultSchema.parse(await callMachineRpc({
      credentials,
      serverUrl: query.baseUrl,
      machineId,
      method: RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_OPTIONS,
      request: { sessionId },
      timeoutMs: 30_000,
      authorization: { kind: 'session.read', sessionId },
    }));
    const switchTo = async (profileId: string) => {
      const choice = choices.ok && choices.options.find(({ routing }) => {
        const binding = routing.bindings.bindingsByServiceId[qualifiedServiceId];
        return binding?.source === 'connected' && binding.selection === 'profile' && binding.profileId === profileId;
      });
      if (!choice) throw new Error(`The Anthropic account ${profileId} was not offered: ${JSON.stringify(choices)}`);
      const { selectedServiceId: _selectedServiceId, ...routing } = choice.routing;
      return await daemonControlPostJson({
        port: current.daemonPort,
        controlToken: current.controlToken,
        path: '/connected-service-auth/session/switch',
        timeoutMs: 90_000,
        body: SessionConnectedServiceAuthSwitchRpcParamsSchema.parse({ sessionId, ...routing }),
      });
    };
    if (!replacementWorks) {
      const alreadyRefused = await switchTo('refused-account');
      expect(alreadyRefused.status, JSON.stringify(alreadyRefused.data)).toBe(200);
      expect(alreadyRefused.data, JSON.stringify(alreadyRefused.data)).toMatchObject({
        ok: true, result: {
          ok: false, errorCode: 'profile_action_required',
          diagnostics: { actionRequired: { kind: 'reconnect_profile', profileId: 'refused-account' } },
        },
      });
      expect(asRecord(asRecord(alreadyRefused.data)?.result)?.continuationV1).toBeUndefined();
      expect(submissions).toHaveLength(2);
      expect((await fetchSessionV2(query.baseUrl, query.token, sessionId)).lastRuntimeIssue)
        .toEqual(refusedSession.lastRuntimeIssue);
    }
    let switchResult: unknown;
    try {
      const switched = await switchTo('replacement-account');
      switchResult = switched.data;
      expect(switched.status, JSON.stringify(switched.data)).toBe(200);
      expect(switched.data).toMatchObject({ ok: true, result: { ok: true, continuationV1: { status: 'admitted' } } });
      if (!replacementWorks) {
        const replacementRecovery = { ...recovery, profileId: 'replacement-account' };
        await waitFor(async () => (await readRuntimeAuthRecoveryIntent(replacementRecovery))?.status === 'cancelled',
          { timeoutMs: 90_000, context: 'the replacement account also requires reconnection' });
        expect(await readRuntimeAuthRecoveryIntent(replacementRecovery)).toMatchObject({
          profileId: 'replacement-account',
          terminalReason: 'connected_service_credential_reconnect_required',
          attemptCount: 0,
          nextRetryAtMs: null,
          switchesThisTurn: 0,
        });
        expect((await fetchSessionV2(query.baseUrl, query.token, sessionId)).lastRuntimeIssue).toMatchObject({
          code: 'claude_authentication_failed',
          usageLimit: { connectedService: { serviceId: qualifiedServiceId, profileId: 'replacement-account', groupId: null } },
        });
        expect(submissions.map(({ apiKey, status }) => ({ apiKey, status }))).toEqual([
          { apiKey: refusedKey, status: 401 }, { apiKey: refusedKey, status: 401 },
          { apiKey: replacementKey, status: 401 }, { apiKey: replacementKey, status: 401 },
        ]);
        expect((await events()).filter(event => event.type === 'sdk_auth_refused')).toHaveLength(2);
        expectCredentialHealthWrites(refusedHealthWrite, replacementHealthWrite);
        return;
      }
      await waitFor(() => submissions.some(submission => submission.status === 200
        && submission.userText.includes(refusedText)), {
        timeoutMs: 30_000,
        context: 'the replacement account starts the refused turn',
      });
      await sendUserMessage({
        fixture: current,
        sessionId,
        localId: newerLocalId,
        text: newerText,
        requestedAction: { v: 1, kind: 'enqueue' },
      });
      await vi.waitFor(async () => expect((await listPendingQueueV2(query)).data.pending).toEqual([
        expect.objectContaining({ localId: newerLocalId, status: 'queued' }),
      ]), { timeout: 30_000, interval: 250 });
    } finally {
      releaseContinuedAnswer.resolve();
    }

    await waitFor(async () => {
      const accepted = (await events()).filter(event => event.type === 'sdk_auth_accepted');
      return accepted.some(event => typeof event.userText === 'string' && event.userText.includes(refusedText))
        && accepted.some(event => typeof event.userText === 'string' && event.userText.includes(newerText))
        && (await fetchSessionV2(query.baseUrl, query.token, sessionId)).latestTurnStatus === 'completed'
        && ((await listPendingQueueV2(query)).data.pending ?? []).length === 0;
    }, { timeoutMs: 45_000, context: 'the refused message is answered once before the newer queued message' }).catch(async error => {
      const session = await fetchSessionV2(query.baseUrl, query.token, sessionId);
      const pending = (await listPendingQueueV2(query)).data.pending?.map(({ localId, status }) => ({ localId, status }));
      const vendorHistory = submissions.map(({ status, userText }) => ({
        status, refusedInput: userText.includes(refusedText), newerInput: userText.includes(newerText),
      }));
      throw new Error(JSON.stringify({ switchResult, turn: session.latestTurnStatus,
        issue: session.lastRuntimeIssue, pending, vendorHistory }), { cause: error });
    });
    const acceptedSubmissions = submissions.filter(submission => submission.status === 200);
    expect(acceptedSubmissions).toEqual([
      { apiKey: replacementKey, userText: expect.stringContaining(refusedText), status: 200 },
      { apiKey: replacementKey, userText: expect.stringContaining(newerText), status: 200 },
    ]);
    const transcript = await fetchMessagesSince({ ...query, afterSeq: 0 });
    expect(transcript.filter(row => row.localId === refusedLocalId)).toHaveLength(1);
    expect(transcript.filter(row => row.localId === newerLocalId)).toHaveLength(1);
    const { crypto } = opened;
    if (crypto?.mode !== 'e2ee') throw new Error('Expected an encrypted Session transcript');
    const answers = transcript.map(row => JSON.stringify(decryptStoredSessionPayload({ ...crypto, value: row.content.c })));
    const [answerToRefused, answerToNewer] = acceptedSubmissions.map(({ userText }) => {
      const reply = fakeClaudeEchoResponseText(userText);
      const matchingAnswers = answers.filter(answer => answer?.includes(reply));
      expect(matchingAnswers).toHaveLength(1);
      return answers.indexOf(matchingAnswers[0]);
    });
    expect(answerToRefused).toBeLessThan(answerToNewer);
    expectCredentialHealthWrites(refusedHealthWrite);
  }, 420_000);

  it('keeps the Claude key connected after a bodiless 403', async () => {
    const serviceId = ANTHROPIC_CONNECTED_ACCOUNT_SERVICE.localId;
    const profileId = 'claude-forbidden-key';
    tokenServer = await startConnectedServiceRecoveryTokenServer({
      respond: ({ path }) => path === '/v1/messages' ? { status: 403, body: '' } : { status: 404, body: {} },
    });
    const testDir = run.testDir(profileId);
    const fixture = claudeFixture = await startConnectedServicesClaudeDaemon({
      testDir, testName: profileId, tokenUrl: tokenServer.tokenUrl,
      fakeClaudePath: fakeClaudeFixturePath(), fakeClaudeLogPath: resolve(testDir, 'fake-claude.jsonl'),
      fakeClaudeScenario: 'auth-refused-while-stale-key',
      accountSettings: { claudeUnifiedTerminalEnabled: false },
      serverExtraEnv: { HAPPIER_API_RATE_LIMITS_ENABLED: '0' },
      extraEnv: { HAPPIER_E2E_FAKE_CLAUDE_INFERENCE_URL: new URL('/v1/messages', tokenServer.tokenUrl).href },
    });
    const account = { fixture, serviceId, profileId, providerEmail: 'claude-forbidden@example.test' };
    await createConnectedServiceProfile({ ...account, apiKey: 'sk-' + 'ant-synthetic-forbidden' });
    const before = await readQualifiedConnectedServiceCredential(account);
    const sessionId = await spawnConnectedClaudeSession({
      fixture, serviceId, profileId, sessionId: randomUUID(), modelId: 'claude-sonnet-4-6',
    });
    await sendUserMessage({ fixture, sessionId, text: 'Send a request through the proxy.' });
    const snapshot = () => fetchSessionV2(fixture.serverBaseUrl, fixture.auth.token, sessionId);
    await waitFor(async () => (await snapshot()).lastRuntimeIssue?.failureCause?.httpStatus === 403,
      { context: 'Claude publishes the native 403', timeoutMs: 65_000 });
    const recovery = { fixture, sessionId, serviceId, profileId, groupId: null };
    await waitFor(async () => (await readRuntimeAuthRecoveryIntent(recovery))?.terminalReason === 'connected_service_credential_reconnect_required',
      { context: 'the daemon finishes handling the per-Session refusal', timeoutMs: 65_000 });
    const after = await readQualifiedConnectedServiceCredential(account);
    expect(after.credentialRevision).toBe(before.credentialRevision);
    expect(after.health?.status ?? 'connected').toBe('connected');
  }, 420_000);

  it.each([
    { mode: 'queued', waitAction: 'enqueue', stopFirst: false },
    { mode: 'steered', waitAction: 'steer_if_active', stopFirst: false },
    { mode: 'stopped', waitAction: 'enqueue', stopFirst: true },
  ] as const)('marks a refused Anthropic key and preserves waiting Claude inputs after Replace ($mode)', async ({ waitAction, stopFirst }) => {
    const serviceId = ANTHROPIC_CONNECTED_ACCOUNT_SERVICE.localId;
    const profileId = 'single-anthropic-key';
    const oldKey = 'sk-' + 'ant-synthetic-stale-single';
    const newKey = 'sk-' + 'ant-synthetic-renewed-single';
    const marker = randomUUID();
    const input = (label: string) => ({ localId: randomUUID(), text: `${marker}-${label}` });
    const warm = input('warm');
    const interrupted = input('interrupted');
    const waiting = [input('waiting-one'), input('waiting-two')];
    const ordinary = input('ordinary');
    const releaseRefusal = Promise.withResolvers<void>();
    const submissions: Array<{ key: string; input: string | null; status: number }> = [];
    tokenServer = await startConnectedServiceRecoveryTokenServer({
      respond: async ({ path, body }) => {
        if (path === '/v1/models') return { status: 200, body: { data: [{ id: 'claude-sonnet-4-6', display_name: 'Sonnet 4.6' }] } };
        if (path !== '/v1/messages') return { status: 404, body: {} };
        const { apiKey, userText } = JSON.parse(body);
        const input = [warm, interrupted, ...waiting, ordinary].find(({ text }) => String(userText).includes(text));
        const status = apiKey === newKey || (apiKey === oldKey && input === warm) ? 200 : 401;
        submissions.push({ key: apiKey, input: input?.localId ?? null, status });
        if (apiKey === oldKey && input === interrupted) {
          await releaseRefusal.promise;
        }
        return { status, body: status === 401 ? { error: { type: 'authentication_error', message: 'Invalid API key.' } } : {} };
      },
    });
    const testDir = run.testDir(`claude-single-api-key-replacement-${marker}`);
    const fixture = claudeFixture = await startConnectedServicesClaudeDaemon({
      testDir, testName: 'claude-single-api-key-replacement', tokenUrl: tokenServer.tokenUrl,
      fakeClaudePath: fakeClaudeFixturePath(), fakeClaudeLogPath: resolve(testDir, 'fake-claude.jsonl'),
      fakeClaudeScenario: 'auth-refused-while-stale-key',
      accountSettings: { claudeUnifiedTerminalEnabled: false },
      serverExtraEnv: { HAPPIER_API_RATE_LIMITS_ENABLED: '0' },
      extraEnv: { HAPPIER_E2E_FAKE_CLAUDE_INFERENCE_URL: new URL('/v1/messages', tokenServer.tokenUrl).href },
    });
    const account = { fixture, serviceId, profileId, providerEmail: 'single-key@example.test' };
    const originalRevision = await createConnectedServiceProfile({ ...account, apiKey: oldKey });
    const sessionId = await spawnConnectedClaudeSession({
      fixture, serviceId, profileId, sessionId: randomUUID(), modelId: 'claude-sonnet-4-6',
    });
    const query = { baseUrl: fixture.serverBaseUrl, token: fixture.auth.token, sessionId };
    const snapshot = () => fetchSessionV2(query.baseUrl, query.token, sessionId);
    const pending = async () => (await listPendingQueueV2(query)).data.pending ?? [];
    const send = async (input: { text: string; localId: string }, kind: 'send_now' | 'enqueue' | 'steer_if_active' = 'send_now') =>
      await sendUserMessage({ fixture, sessionId, ...input, requestedAction: { v: 1, kind } });

    await send(warm);
    await waitFor(async () => (await snapshot()).latestTurnStatus === 'completed',
      { context: 'the original key answers in the running Claude Session', timeoutMs: 65_000 });
    expect(submissions).toEqual([{ key: oldKey, input: warm.localId, status: 200 }]);
    try {
      await send(interrupted);
      await waitFor(() => submissions.some(row => row.input === interrupted.localId),
        { context: 'Claude sends the interrupted input before two later sends', timeoutMs: 45_000 });
      for (const input of waiting) await send(input, waitAction);
      if (waitAction === 'steer_if_active') {
        await waitFor(async () => (await readFakeClaudeLogEvents(fixture.fakeClaudeLogPath))
          .some(event => event.type === 'sdk_command_queued' && typeof event.userText === 'string' && event.userText.includes(waiting[0].text)),
        { context: 'Claude queues the first steer while the refused inference is still in flight', timeoutMs: 45_000 });
      }
    } finally {
      releaseRefusal.resolve();
    }

    const recovery = { fixture, sessionId, serviceId, profileId, groupId: null };
    await waitFor(async () => (await readRuntimeAuthRecoveryIntent(recovery))?.status === 'cancelled',
      { context: 'the daemon settles the native 401 as requiring the same account to sign in', timeoutMs: 45_000 });
    expect(await readRuntimeAuthRecoveryIntent(recovery)).toMatchObject({
      terminalReason: 'connected_service_credential_reconnect_required',
    });
    expect.soft(await pending(), 'later inputs stay queued through the refusal').toEqual(
      expect.arrayContaining(waiting.map(({ localId }) => expect.objectContaining({ localId, status: 'queued' }))),
    );
    expect.soft(submissions.filter(row => waiting.some(({ localId }) => row.input === localId)),
      'the later inputs never reach the refused key').toEqual([]);

    expect.soft((await readQualifiedConnectedServiceCredential(account)).health, 'Home marks the refused key')
      .toMatchObject({ status: 'needs_reauth', reconnectRequired: true });
    const credentials: StoredCredentials = {
      token: fixture.auth.token, encryption: { type: 'legacy', secret: fixture.accountSecret },
    };
    const opened = await openSessionForRead({ rawSession: await snapshot(), accountEncryptionMode: 'e2ee', credentials });
    const machineId = opened.ownerMetadata?.machineId;
    if (typeof machineId !== 'string') throw new Error('The Claude Session has no Machine');
    const authenticate = async (command: ConnectedAccountDaemonCommand) =>
      ConnectedAccountAttemptResponseSchema.parse(await callMachineRpc({
        credentials, serverUrl: query.baseUrl, machineId,
        method: CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD, request: { v: 1, machineId, command },
        timeoutMs: 30_000,
      }));
    if (stopFirst) {
      const stopped = await daemonControlPostJson({
        port: fixture.daemonPort, controlToken: fixture.controlToken, path: '/stop-session', body: { sessionId },
      });
      expect(stopped.status).toBe(200);
      await waitFor(async () => !(await snapshot()).active,
        { context: 'the person stops the Session before replacing the key', timeoutMs: 45_000 });
    }
    const attempt = await authenticate({
      operation: 'beginReconnect', account: { service: ANTHROPIC_CONNECTED_ACCOUNT_SERVICE, accountId: profileId },
    });
    if (attempt.status !== 'awaitingManual') throw new Error(`Replace did not request a key (${attempt.status}${'code' in attempt ? `/${attempt.code}` : ''})`);
    const replacement = await authenticate({ operation: 'submitManual', attemptId: attempt.attemptId, fields: { token: newKey } });
    if (replacement.status !== 'connected') throw new Error(`Replace did not connect (${replacement.status}${'code' in replacement ? `/${replacement.code}` : ''})`);
    const replaced = await readQualifiedConnectedServiceCredential(account);
    expect(replaced.credentialRevision).not.toBe(originalRevision);
    expect(replaced.health).toMatchObject({ status: 'connected', reconnectRequired: false });
    const accepted = () => submissions.filter(row => row.key === newKey && row.status === 200).map(row => row.input);
    if (stopFirst) {
      await waitFor(async () => (await pending()).length === waiting.length + 1,
        { context: 'Replace puts the refused turn ahead of the waiting inputs while stopped', timeoutMs: 45_000 });
      await expectNoDaemonWake(query);
      expect((await snapshot()).active).toBe(false);
      expect(accepted()).toEqual([]);
      await send(ordinary, 'enqueue');
      const resumed = await runWithServerHttpBaseUrl(query.baseUrl, async () => {
        const rawSession = await fetchSessionById({ token: credentials.token, sessionId, reason: 'session-control' });
        if (!rawSession) throw new Error('Home is missing the stopped Session');
        const { ownerMetadata } = await openSessionForRead({ credentials, rawSession, accountEncryptionMode: 'e2ee' });
        if (!ownerMetadata) throw new Error('Cannot open the stopped Session metadata');
        return requestInactiveSessionResume({
          credentials, sessionId, rawSession, metadata: ownerMetadata, requestId: ordinary.localId,
          executionAuthority: 'present_user', crossesStopHold: true, waitForReady: true, timeoutMs: 90_000,
        });
      });
      expect(resumed).toMatchObject({ ok: true });
    }
    const expected = stopFirst ? [interrupted, ...waiting, ordinary] : [interrupted, ...waiting];
    const resumed = await waitFor(async () => accepted().length >= expected.length
      && (await pending()).length === 0 && (await snapshot()).latestTurnStatus === 'completed',
    { context: 'the replacement wakes the interrupted input and drains the waiting inputs', timeoutMs: 45_000 })
      .then(() => true, () => false);
    expect.soft((await pending()).map(row => ({
      localId: row.localId, deliveryStatus: parsePendingDeliveryStatusV1(row.deliveryStatus),
    })), 'the replacement leaves no blocked or undelivered input').toEqual([]);
    expect.soft(resumed, 'the replacement key drains the waiting inputs').toBe(true);
    expect.soft(accepted(), 'the replacement key answers the inputs in order, exactly once').toEqual(
      expected.map(({ localId }) => localId),
    );

    expect.soft(submissions.filter(row => waiting.some(({ localId }) => row.input === localId)),
      'each waiting input reaches only the replacement key, once').toEqual(
      waiting.map(({ localId }) => ({ key: newKey, input: localId, status: 200 })),
    );

    if (!stopFirst) await send(ordinary);
    await waitFor(() => submissions.some(row => row.input === ordinary.localId),
      { context: 'the running Session sends an ordinary new input after key replacement', timeoutMs: 45_000 });
    expect(submissions.filter(row => row.input === ordinary.localId)).toEqual([
      { key: newKey, input: ordinary.localId, status: 200 },
    ]);
    await waitFor(async () => (await snapshot()).latestTurnStatus === 'completed',
      { context: 'the new input completes after key replacement', timeoutMs: 30_000 });
    const transcript = await fetchMessagesSince({ ...query, afterSeq: 0 });
    for (const input of [warm, interrupted, ...waiting, ordinary]) {
      expect(transcript.filter(row => row.localId === input.localId)).toHaveLength(1);
    }
  }, 420_000);

  it.each([
    { signIn: 'API key', timing: 'after both refuse' },
    { signIn: 'subscription', timing: 'after both refuse' },
    { signIn: 'API key', timing: 'after Stop' },
    { signIn: 'API key', timing: 'deferred on first refusal' },
    { signIn: 'subscription', timing: 'deferred on first refusal' },
  ] as const)(
    'answers the refused Claude $signIn input in order after the person chooses a working account ($timing)',
    async ({ signIn, timing }) => {
      const stopFirst = timing === 'after Stop';
      const deferred = timing === 'deferred on first refusal';
      const byKey = signIn === 'API key';
      const serviceId = byKey ? ANTHROPIC_CONNECTED_ACCOUNT_SERVICE.localId : CLAUDE_SUBSCRIPTION_SERVICE_ID;
      const qualifiedServiceId = buildQualifiedPluginContributionKey(
        resolveQualifiedConnectedAccountServiceForLegacyServiceId(serviceId),
      );
      const profiles = ['first', 'second', 'chosen'] as const;
      const marker = randomUUID();
      const makeInput = (label: string) => ({ localId: randomUUID(), text: `${marker}-${label}` });
      const warm = makeInput('warm');
      const interrupted = makeInput('interrupted');
      const waiting = makeInput('waiting');
      const ordinary = makeInput('ordinary');
      const inputs = [warm, interrupted, waiting, ordinary];
      const releaseFirstRefusal = Promise.withResolvers<void>();
      const submissions: Array<{ profile: string; input: string | null; continuation: boolean; status: number }> = [];
      const vendor = tokenServer = await startConnectedServiceRecoveryTokenServer({
        respond: async ({ path, body, authorization }) => {
          if (path === '/v1/messages') {
            const { apiKey, accessToken, userText } = JSON.parse(body);
            const profile = profiles.find(id => byKey ? apiKey === 'sk-' + `ant-synthetic-pool-${id}` : accessToken === `pool-${id}-access`);
            const input = inputs.find(row => String(userText).includes(row.text));
            const status = profile === 'chosen' || (profile === 'first' && input === warm) ? 200 : 401;
            submissions.push({ profile: profile ?? 'unknown', input: input?.localId ?? null,
              continuation: /Continue where you left off\s*$/u.test(String(userText)), status });
            if (profile === 'first' && input === interrupted) await releaseFirstRefusal.promise;
            return { status, body: status === 401 ? { error: { type: 'authentication_error', message: 'Invalid authentication.' } } : {} };
          }
          if (path === '/oauth/token') return { status: 400, body: { error: 'invalid_grant' } };
          if (path === '/v1/models') return { status: 200, body: { data: [{ id: 'claude-sonnet-4-6', display_name: 'Sonnet 4.6' }] } };
          const profile = profiles.find(id => authorization === `Bearer pool-${id}-access`);
          return answerClaudeVendor(path, profile ?? 'first', { access: '', refresh: '' });
        },
      });
      const testDir = run.testDir(`claude-refused-pool-${marker}`);
      const fixture = claudeFixture = await startConnectedServicesClaudeDaemon({
        testDir, testName: 'claude-refused-pool', tokenUrl: vendor.tokenUrl,
        fakeClaudePath: fakeClaudeFixturePath(), fakeClaudeLogPath: resolve(testDir, 'fake-claude.jsonl'),
        fakeClaudeScenario: byKey ? 'auth-refused-while-stale-key' : 'auth-refused-while-stale-token',
        accountSettings: { claudeUnifiedTerminalEnabled: false },
        serverExtraEnv: { HAPPIER_API_RATE_LIMITS_ENABLED: '0' },
        extraEnv: { HAPPIER_E2E_FAKE_CLAUDE_INFERENCE_URL: new URL('/v1/messages', vendor.tokenUrl).href },
      });
      for (const profileId of profiles) {
        await createConnectedServiceProfile({
          fixture, serviceId, profileId, providerEmail: `claude-${profileId}@example.test`,
          ...(byKey ? { apiKey: 'sk-' + `ant-synthetic-pool-${profileId}` } : {
            accessToken: `pool-${profileId}-access`, refreshToken: `pool-${profileId}-refresh`,
            idToken: null, scope: CLAUDE_CODE_E2E_OAUTH_SCOPE, tokenType: 'Bearer',
            providerAccountId: `acct-claude-${profileId}`, providerOrganizationId: `org-claude-${profileId}`,
          }),
        });
      }
      const group = {
        serverBaseUrl: fixture.serverBaseUrl, authToken: fixture.auth.token,
        legacyServiceId: serviceId, groupId: randomUUID(),
      };
      await createQualifiedConnectedAccountGroupWhenReadable({
        ...group, activeConnectedAccountId: 'first', memberConnectedAccountIds: ['first', 'second'], preTurnProbeMode: 'never',
      });
      const sessionId = await spawnConnectedClaudeGroupSessionWhenEligible({
        fixture, sessionId: randomUUID(), groupId: group.groupId, profileId: 'first', serviceId, modelId: 'claude-sonnet-4-6',
      });
      const query = { baseUrl: fixture.serverBaseUrl, token: fixture.auth.token, sessionId };
      const snapshot = () => fetchSessionV2(query.baseUrl, query.token, sessionId);
      const pending = async () => (await listPendingQueueV2(query)).data.pending ?? [];
      const send = async (input: typeof warm, kind: 'send_now' | 'enqueue' = 'send_now') =>
        await sendUserMessage({ fixture, sessionId, ...input, requestedAction: { v: 1, kind } });

      const credentials: StoredCredentials = {
        token: fixture.auth.token, encryption: { type: 'legacy', secret: fixture.accountSecret },
      };
      const choose = async () => {
        const opened = await openSessionForRead({ rawSession: await snapshot(), accountEncryptionMode: 'e2ee', credentials });
        const machineId = opened.ownerMetadata?.machineId;
        if (typeof machineId !== 'string') throw new Error('The Claude Session has no Machine');
        const choices = SessionConnectedServiceAuthSwitchOptionsResultSchema.parse(await callMachineRpc({
          credentials, serverUrl: query.baseUrl, machineId,
          method: RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_OPTIONS, request: { sessionId },
          timeoutMs: 30_000, authorization: { kind: 'session.read', sessionId },
        }));
        const choice = choices.ok && choices.options.find(({ routing }) => {
          const binding = routing.bindings.bindingsByServiceId[qualifiedServiceId];
          return binding?.source === 'connected' && binding.selection === 'profile' && binding.profileId === 'chosen';
        });
        if (!choice) throw new Error('The usable Claude account was not offered');
        const { selectedServiceId: _selectedServiceId, ...routing } = choice.routing;
        const switched = await daemonControlPostJson({
          port: fixture.daemonPort, controlToken: fixture.controlToken, path: '/connected-service-auth/session/switch',
          timeoutMs: 90_000, body: SessionConnectedServiceAuthSwitchRpcParamsSchema.parse({ sessionId, ...routing }),
        });
        expect(switched.status, JSON.stringify(switched.data)).toBe(200);
        expect(switched.data).toMatchObject({ ok: true, result: { ok: true } });
        return switched.data;
      };

      await send(warm);
      await waitFor(async () => (await snapshot()).latestTurnStatus === 'completed',
        { context: 'the first Claude account answers before it is refused', timeoutMs: 65_000 });
      expect(submissions).toEqual([{ profile: 'first', input: warm.localId, continuation: false, status: 200 }]);
      try {
        await send(interrupted);
        await waitFor(() => submissions.some(row => row.input === interrupted.localId),
          { context: 'the first account receives message 2', timeoutMs: 45_000 });
        await send(waiting, 'enqueue');
        const queued = await pending();
        expect(queued.find(row => row.localId === waiting.localId)?.status).toBe('queued');
        const submittedIds: readonly string[] = [warm.localId, interrupted.localId, waiting.localId];
        expect(queued.every(row => submittedIds.includes(row.localId))).toBe(true);
        expect(submissions.some(row => row.input === waiting.localId)).toBe(false);
        if (deferred) {
          const receipt = await choose();
          expect(receipt).toMatchObject({ ok: true, result: { ok: true, action: 'restart_requested' } });
          expect(receipt).not.toHaveProperty('result.continuationV1');
          expect(submissions.some(row => row.profile === 'chosen')).toBe(false);
        }
      } finally {
        releaseFirstRefusal.resolve();
      }
      if (!deferred) {
        const recovery = { fixture, sessionId, serviceId, profileId: 'second', groupId: group.groupId };
        await waitFor(async () => (await readRuntimeAuthRecoveryIntent(recovery))?.status === 'cancelled',
          { context: 'after the second refusal the daemon waits for the person', timeoutMs: 60_000 });
        expect(await readRuntimeAuthRecoveryIntent(recovery)).toMatchObject({
          terminalReason: 'connected_service_credential_reconnect_required',
        });
        // The Claude key fixture may repeat the HTTP request within one native attempt.
        const nativeRefusals = (await readFakeClaudeLogEvents(fixture.fakeClaudeLogPath))
          .filter(row => row.type === 'sdk_auth_refused');
        expect(nativeRefusals).toHaveLength(2);
        const refused = submissions.filter(row => row.status === 401);
        expect([...new Set(refused.map(row => row.profile))]).toEqual(['first', 'second']);
        expect(refused.filter(row => row.input !== interrupted.localId && !row.continuation)).toEqual([]);
        expect(await pending()).toContainEqual(expect.objectContaining({ localId: waiting.localId }));

        if (stopFirst) {
          const stopped = await daemonControlPostJson({
            port: fixture.daemonPort, controlToken: fixture.controlToken, path: '/stop-session', body: { sessionId },
          });
          expect(stopped.status).toBe(200);
          await waitFor(async () => !(await snapshot()).active,
            { context: 'the person stops the Session before choosing the working account', timeoutMs: 45_000 });
        }
        await choose();
      }
      const accepted = () => submissions.filter(row => row.profile === 'chosen' && row.status === 200)
        .map(row => row.continuation ? 'native-continuation' : row.input);
      if (stopFirst) {
        await expectNoDaemonWake(query);
        expect((await snapshot()).active).toBe(false);
        expect(accepted()).toEqual([]);
        const queue = await pending();
        expect(queue).toHaveLength(2);
        expect(queue).toContainEqual(expect.objectContaining({ localId: waiting.localId }));
        await send(ordinary, 'enqueue');
        const resumed = await runWithServerHttpBaseUrl(query.baseUrl, async () => {
          const rawSession = await fetchSessionById({ token: credentials.token, sessionId, reason: 'session-control' });
          if (!rawSession) throw new Error('Home is missing the stopped Session');
          const { ownerMetadata } = await openSessionForRead({ credentials, rawSession, accountEncryptionMode: 'e2ee' });
          if (!ownerMetadata) throw new Error('Cannot open the stopped Session metadata');
          return requestInactiveSessionResume({
            credentials, sessionId, rawSession, metadata: ownerMetadata, requestId: ordinary.localId,
            executionAuthority: 'present_user', crossesStopHold: true, waitForReady: true, timeoutMs: 90_000,
          });
        });
        expect(resumed).toMatchObject({ ok: true });
        await waitFor(async () => accepted().includes(ordinary.localId)
          && (await pending()).length === 0 && (await snapshot()).latestTurnStatus === 'completed',
        { context: 'the ordinary message reopens and drains the older two inputs first', timeoutMs: 65_000 });
        const continued = accepted()[0];
        expect([interrupted.localId, 'native-continuation']).toContain(continued);
        expect(accepted()).toEqual([continued, waiting.localId, ordinary.localId]);
        expect(await pending()).toEqual([]);
        return;
      }
      await waitFor(async () => accepted().length >= 2 && (await pending()).length === 0
        && (await snapshot()).latestTurnStatus === 'completed',
      { context: 'the chosen account finishes message 2, then message 3', timeoutMs: 60_000 });
      const continued = accepted()[0];
      expect([interrupted.localId, 'native-continuation']).toContain(continued);
      expect(accepted()).toEqual([continued, waiting.localId]);
      await send(ordinary);
      await waitFor(async () => accepted().includes(ordinary.localId) && (await snapshot()).latestTurnStatus === 'completed',
        { context: 'the live Session keeps the chosen account for message 4', timeoutMs: 45_000 });
      expect(accepted()).toEqual([continued, waiting.localId, ordinary.localId]);
    }, 420_000,
  );

  it.each([
    'pool switch', 'pool move with an unread steer', 'person chooses while automatic Continue is unread',
    'person stops while automatic Continue is unread', 'a second refusal needs a new Continue',
  ] as const)('moves an Anthropic API-key pool after one native refusal (%s)', async mode => {
    const steerDuringRefusal = mode === 'pool move with an unread steer';
    const chooses = mode !== 'pool switch' && !steerDuringRefusal;
    const refusesAgain = mode === 'a second refusal needs a new Continue';
    const stops = mode === 'person stops while automatic Continue is unread';
    const finalProfileId = 'final-account';
    const finalKey = 'sk-ant' + '-synthetic-final';
    const chosenProfileId = 'chosen-account';
    const chosenKey = 'sk-ant' + '-synthetic-chosen';
    const chosenSessionId = randomUUID();
    let holdUnread = false;
    const refusedLocalId = randomUUID();
    const refusedText = `API_KEY_401_REFUSED_${refusedLocalId}`;
    const serviceId = ANTHROPIC_CONNECTED_ACCOUNT_SERVICE.localId;
    const profileId = 'refused-account';
    const replacementProfileId = 'replacement-account';
    const refusedKey = 'sk-ant' + '-synthetic-stale-refused';
    const replacementKey = 'sk-ant' + '-synthetic-renewed-replacement';
    const warmText = 'WARM_BEFORE_POOL_REFUSAL_' + randomUUID();
    const waiting = { localId: randomUUID(), text: 'WAITING_BEHIND_POOL_REFUSAL_' + randomUUID() };
    const refusal = Promise.withResolvers<void>();
    const submissions: Array<{ apiKey: string; userText: string; status: number }> = [];
    tokenServer = await startConnectedServiceRecoveryTokenServer({
      respond: async ({ path, body }) => {
        if (path === '/v1/messages') {
          const { apiKey, userText } = JSON.parse(body);
          const warm = steerDuringRefusal && apiKey === refusedKey && userText.includes(warmText);
          const status = warm || apiKey === replacementKey || apiKey === finalKey || (apiKey === chosenKey && !refusesAgain)
            ? 200 : 401;
          if (chooses && apiKey === refusedKey) holdUnread = true;
          submissions.push({ apiKey, userText, status });
          if (steerDuringRefusal && status === 401 && userText.includes(refusedText)) await refusal.promise;
          return { status, body: status === 401 ? { error: { type: 'authentication_error', message: 'Invalid API key.' } } : {} };
        }
        return path === '/v1/models'
          ? { status: 200, body: { data: [{ id: 'claude-sonnet-4-6', display_name: 'Sonnet 4.6' }] } }
          : { status: 404, body: {} };
      },
    });
    const testDir = run.testDir(`claude-api-key-pool-${randomUUID()}`);
    claudeFixture = await startConnectedServicesClaudeDaemon({
      testDir,
      testName: 'claude-api-key-pool',
      tokenUrl: tokenServer.tokenUrl,
      fakeClaudePath: fakeClaudeFixturePath(),
      fakeClaudeLogPath: resolve(testDir, 'fake-claude.jsonl'),
      fakeClaudeScenario: 'auth-refused-while-stale-key',
      accountSettings: { claudeUnifiedTerminalEnabled: false },
      serverExtraEnv: { HAPPIER_API_RATE_LIMITS_ENABLED: '0' },
      extraEnv: { HAPPIER_E2E_FAKE_CLAUDE_INFERENCE_URL: new URL('/v1/messages', tokenServer.tokenUrl).href },
      ...(chooses ? { homeRequestProxy: {
        disconnectBeforeWebSocketMessage: (direction, message) => holdUnread && direction === 'fromGuest'
          && message.includes('"pending-materialize-next"') && message.includes(`"sid":"${chosenSessionId}"`),
      } } : {}),
    });
    const current = claudeFixture;
    const profiles = [[profileId, refusedKey], [replacementProfileId, replacementKey]];
    if (chooses) profiles.push([chosenProfileId, chosenKey]);
    if (refusesAgain) profiles.push([finalProfileId, finalKey]);
    for (const [id, apiKey] of profiles) {
      await createConnectedServiceProfile({
        fixture: { ...current, machineKey: current.auth.accountMachineKey },
        serviceId,
        profileId: id,
        providerEmail: `${id}@example.test`,
        apiKey,
      });
    }
    const group = {
      serverBaseUrl: current.serverBaseUrl, authToken: current.auth.token,
      legacyServiceId: serviceId, groupId: randomUUID(),
    };
    await createQualifiedConnectedAccountGroupWhenReadable({
      ...group, activeConnectedAccountId: profileId, memberConnectedAccountIds: [profileId, replacementProfileId],
      preTurnProbeMode: 'never',
    });
    const sessionId = await spawnConnectedClaudeGroupSessionWhenEligible({
      fixture: current, sessionId: chosenSessionId, groupId: group.groupId, profileId, serviceId, modelId: 'claude-sonnet-4-6',
    });
    const events = () => readFakeClaudeLogEvents(current.fakeClaudeLogPath);
    const query = { baseUrl: current.serverBaseUrl, token: current.auth.token, sessionId };
    const pending = async () => (await listPendingQueueV2(query)).data.pending ?? [];
    const readSession = () => fetchSessionV2(query.baseUrl, query.token, sessionId);
    if (steerDuringRefusal) {
      await sendUserMessage({ fixture: current, sessionId, text: warmText });
      await waitFor(async () => (await readSession()).latestTurnStatus === 'completed',
        { context: 'Claude answers on the first pool member', timeoutMs: 65_000 });
    }
    try {
      await sendUserMessage({ fixture: current, sessionId, localId: refusedLocalId, text: refusedText });
      if (steerDuringRefusal) {
        await waitFor(() => submissions.some(row => row.status === 401 && row.userText.includes(refusedText)),
          { context: 'the first pool member receives the input that it will refuse', timeoutMs: 45_000 });
        await sendUserMessage({ fixture: current, sessionId, ...waiting, requestedAction: { v: 1, kind: 'steer_if_active' } });
        await waitFor(async () => (await events()).some(event => event.type === 'sdk_command_queued'
          && typeof event.userText === 'string' && event.userText.includes(waiting.text)),
        { context: 'the old native process queues the second input before its refusal', timeoutMs: 45_000 });
        const row = (await pending()).find(item => item.localId === waiting.localId);
        expect(parsePendingDeliveryStatusV1(row?.deliveryStatus)).toMatchObject({ status: 'delivering' });
      }
    } finally {
      refusal.resolve();
    }
    await waitFor(async () => (await fetchQualifiedConnectedAccountGroup(group)).activeConnectedAccountId === replacementProfileId,
      { timeoutMs: 90_000, context: 'one native 401 refusal changes the active pool member' });
    expect((await events()).filter(event => event.type === 'sdk_auth_refused')).toEqual([
      expect.objectContaining({ userText: expect.stringContaining(refusedText) }),
    ]);
    expect(submissions.filter(submission => submission.status === 401)).toEqual([
      { apiKey: refusedKey, userText: expect.stringContaining(refusedText), status: 401 },
      { apiKey: refusedKey, userText: expect.stringContaining(refusedText), status: 401 },
    ]);
    expect(tokenServer.requests().filter(request => request.path === '/oauth/token')).toEqual([]);
    if (steerDuringRefusal) {
      const replacementRequests = () => submissions.filter(row => row.apiKey === replacementKey);
      const drained = await waitFor(async () => replacementRequests().length >= 2
        && (await pending()).length === 0 && (await readSession()).latestTurnStatus === 'completed',
      { context: 'the second pool member continues the refused input and drains the unread steer', timeoutMs: 65_000 })
        .then(() => true, () => false);
      expect.soft(await pending(), 'no pending or uncertain input after the pool move').toEqual([]);
      expect.soft(drained).toBe(true);
      expect(replacementRequests()).toEqual([refusedText, waiting.text].map(text => ({
        apiKey: replacementKey, userText: expect.stringContaining(text), status: 200,
      })));
      return;
    }
    if (!chooses) return;

    let automaticLocalId: string | undefined;
    await waitFor(async () => {
      automaticLocalId = (await pending()).find(row => row.status === 'queued' && isContinuationLocalId(row.localId))?.localId;
      return automaticLocalId !== undefined;
    }, { timeoutMs: 90_000, context: 'the automatic Continue is unread in Home Pending' });
    expect(submissions.filter(submission => submission.status === 200)).toEqual([]);
    const firstRefusedTurn = (await readSession()).latestTurnId;
    expect(firstRefusedTurn).toBeTruthy();
    const switchTo = async (profileId: string) => {
      const switched = await daemonControlPostJson({
        port: current.daemonPort, controlToken: current.controlToken,
        path: '/connected-service-auth/session/switch', timeoutMs: 90_000,
        body: SessionConnectedServiceAuthSwitchRpcParamsSchema.parse({
          sessionId, agentId: 'claude', bindings: { v: 2, bindingsByServiceId: {
            [buildQualifiedPluginContributionKey(ANTHROPIC_CONNECTED_ACCOUNT_SERVICE)]: {
              source: 'connected', selection: 'profile', profileId,
            },
          } },
        }),
      });
      expect(switched.status, JSON.stringify(switched.data)).toBe(200);
      expect(switched.data, JSON.stringify(switched.data)).toMatchObject({
        ok: true, result: { ok: true, ...(stops ? { action: 'metadata_updated' } : {}) },
      });
    };
    if (stops) {
      const credentials: StoredCredentials = {
        token: query.token, encryption: { type: 'legacy', secret: current.accountSecret },
      };
      const firstWaiting = { localId: randomUUID(), text: `WAITING_BEFORE_STOP_${randomUUID()}` };
      const ordinary = { localId: randomUUID(), text: `ORDINARY_AFTER_STOP_${randomUUID()}` };
      await sendUserMessage({ fixture: current, sessionId, ...firstWaiting, requestedAction: { v: 1, kind: 'enqueue' } });
      expect(await runWithServerHttpBaseUrl(query.baseUrl, () => requestSessionStop({
        credentials, idOrPrefix: sessionId, stopIntent: 'explicit_stop',
      }))).toMatchObject({ ok: true, stopped: true });
      await waitFor(async () => !(await readSession()).active,
        { context: 'Home confirms the runner stopped while Continue is unread', timeoutMs: 45_000 });
      const unread = (await pending()).filter(row => row.status === 'queued').map(row => row.localId);
      expect(unread).toHaveLength(2);
      expect(unread).toEqual(expect.arrayContaining([automaticLocalId, firstWaiting.localId]));
      holdUnread = false;
      await switchTo(chosenProfileId);
      const stoppedSession = await openSessionForRead({ credentials, rawSession: await readSession(), accountEncryptionMode: 'e2ee' });
      const service = buildQualifiedPluginContributionKey(ANTHROPIC_CONNECTED_ACCOUNT_SERVICE);
      const hold = readSessionExplicitStopV1FromMetadata(stoppedSession.ownerMetadata);
      expect(hold && !('status' in hold)).toBe(true);
      expect(stoppedSession.ownerMetadata?.connectedServices).toMatchObject({
        bindingsByServiceId: { [service]: { source: 'connected', selection: 'profile', profileId: chosenProfileId } },
      });
      expect((await readSession()).active).toBe(false);
      expect(submissions.filter(row => row.status === 200)).toEqual([]);
      expect((await pending()).filter(row => row.status === 'queued').map(row => row.localId)).toEqual(unread);

      await sendUserMessage({ fixture: current, sessionId, ...ordinary,
        requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true });
      await waitFor(async () => (await readSession()).latestTurnStatus === 'completed'
        && submissions.some(row => row.userText.includes(ordinary.text)) && (await pending()).length === 0,
      { context: 'the ordinary message opens and drains Continue and the earlier message', timeoutMs: 65_000 });
      const messages = [refusedText, firstWaiting.text, ordinary.text];
      expect(submissions.filter(row => row.status === 200).map(({ apiKey, userText }) => ({
        apiKey, message: messages.find(text => userText.includes(text)),
      }))).toEqual(messages.map(message => ({ apiKey: chosenKey, message })));
      expect((await fetchMessagesSince({ ...query, afterSeq: 0 }))
        .filter(row => isContinuationLocalId(row.localId)).map(row => row.localId)).toEqual([automaticLocalId]);
      return;
    }
    await switchTo(chosenProfileId);

    if (refusesAgain) {
      expect((await pending()).filter(row => row.status === 'queued' && isContinuationLocalId(row.localId))
        .map(row => row.localId)).toEqual([automaticLocalId]);
      holdUnread = false;
      await waitFor(async () => {
        const session = await readSession();
        return session.latestTurnStatus === 'failed' && session.latestTurnId !== firstRefusedTurn
          && submissions.some(submission => submission.apiKey === chosenKey && submission.status === 401);
      }, { timeoutMs: 90_000, context: 'the chosen account refuses the resumed Turn' });
      await switchTo(finalProfileId);
      await waitFor(async () => (await readSession()).latestTurnStatus === 'completed'
        && submissions.some(submission => submission.apiKey === finalKey),
      { timeoutMs: 90_000, context: 'a new Continue reaches the final account' });
      expect(submissions.filter(submission => submission.status === 200).map(submission => submission.apiKey))
        .toEqual([finalKey]);
      const ids = (await fetchMessagesSince({ ...query, afterSeq: 0 }))
        .filter(row => isContinuationLocalId(row.localId)).map(row => row.localId);
      expect(ids).toEqual([automaticLocalId, expect.any(String)]);
      expect(ids[1]).not.toBe(automaticLocalId);
      return;
    }

    // A later message must reach the chosen vendor after the automatic Continue.
    const firstWaiting = `AFTER_CHOICE_FIRST_${randomUUID()}`;
    const secondWaiting = `AFTER_CHOICE_SECOND_${randomUUID()}`;
    await sendUserMessage({ fixture: current, sessionId, text: firstWaiting, requestedAction: { v: 1, kind: 'enqueue' } });
    await sendUserMessage({ fixture: current, sessionId, text: secondWaiting, requestedAction: { v: 1, kind: 'enqueue' } });
    const stillUnread = (await pending()).filter(row => row.status === 'queued' && isContinuationLocalId(row.localId));
    holdUnread = false;
    await waitFor(() => submissions.some(submission => submission.userText.includes(secondWaiting)),
      { timeoutMs: 90_000, context: 'the chosen account reads both waiting messages' });
    expect(submissions.filter(submission => submission.status === 200).map(({ apiKey, userText }) => ({
      apiKey, message: [refusedText, firstWaiting, secondWaiting].find(text => userText.includes(text)),
    }))).toEqual([refusedText, firstWaiting, secondWaiting].map(message => ({ apiKey: chosenKey, message })));
    const expectedLocalIds = [automaticLocalId];
    expect(stillUnread.map(row => row.localId)).toEqual(expectedLocalIds);
    const delivered = await fetchMessagesSince({ ...query, afterSeq: 0 });
    expect(delivered.filter(row => isContinuationLocalId(row.localId)).map(row => row.localId)).toEqual(expectedLocalIds);
  }, 420_000);

  it('continues a Claude subscription turn after the person changes the refused sign-in', async () => {
    const refusedLocalId = randomUUID();
    const refusedText = `SUBSCRIPTION_REFUSED_${refusedLocalId}`;
    const serviceId = CLAUDE_SUBSCRIPTION_SERVICE_ID;
    const qualifiedServiceId = buildQualifiedPluginContributionKey(
      resolveQualifiedConnectedAccountServiceForLegacyServiceId(serviceId),
    );
    const vendor = await startConnectedServiceRecoveryTokenServer({
      respond: ({ path, body }) => {
        if (path === '/v1/messages') {
          const { accessToken } = JSON.parse(body);
          return { status: accessToken === 'claude-fresh-access-token' ? 200 : 401, body: {} };
        }
        if (path === '/oauth/token') return { status: 400, body: { error: 'invalid_grant' } };
        return answerClaudeVendor(path, 'refused-account', { access: '', refresh: '' });
      },
    });
    tokenServer = vendor;
    const testDir = run.testDir(`claude-subscription-manual-switch-${randomUUID()}`);
    const current = await startConnectedServicesClaudeDaemon({
      testDir,
      testName: 'claude-subscription-manual-switch',
      tokenUrl: vendor.tokenUrl,
      fakeClaudePath: fakeClaudeFixturePath(),
      fakeClaudeLogPath: resolve(testDir, 'fake-claude.jsonl'),
      fakeClaudeScenario: 'auth-refused-while-stale-token',
      accountSettings: { claudeUnifiedTerminalEnabled: false },
      serverExtraEnv: { HAPPIER_API_RATE_LIMITS_ENABLED: '0' },
      extraEnv: { HAPPIER_E2E_FAKE_CLAUDE_INFERENCE_URL: new URL('/v1/messages', vendor.tokenUrl).href },
    });
    claudeFixture = current;
    for (const [profileId, tokenState] of [['refused-account', 'stale'], ['replacement-account', 'fresh']]) {
      await createConnectedServiceProfile({
        fixture: current, serviceId, profileId, providerEmail: `claude-${profileId}@example.test`,
        accessToken: `claude-${tokenState}-access-token`, refreshToken: `claude-${tokenState}-refresh-token`,
        idToken: null, scope: CLAUDE_CODE_E2E_OAUTH_SCOPE, tokenType: 'Bearer',
        providerAccountId: `acct-claude-${profileId}`, providerOrganizationId: `org-claude-${profileId}`,
      });
    }
    const sessionId = await spawnConnectedClaudeSession({
      fixture: current, sessionId: randomUUID(), profileId: 'refused-account', serviceId, modelId: 'claude-sonnet-4-6',
    });
    const query = { baseUrl: current.serverBaseUrl, token: current.auth.token, sessionId };
    const events = () => readFakeClaudeLogEvents(current.fakeClaudeLogPath);
    await sendUserMessage({ fixture: current, sessionId, localId: refusedLocalId, text: refusedText });
    await waitFor(async () => (await events()).some(event => event.type === 'sdk_auth_refused')
      && (await fetchSessionV2(query.baseUrl, query.token, sessionId)).latestTurnStatus === 'failed', {
      timeoutMs: 90_000, context: 'the Session records the subscription refusal',
    });
    const refused = await fetchSessionV2(query.baseUrl, query.token, sessionId);
    expect(refused.lastRuntimeIssue).toMatchObject({
      source: 'auth_error',
      usageLimit: { connectedService: { serviceId: qualifiedServiceId, profileId: 'refused-account', groupId: null } },
    });

    const credentials: StoredCredentials = {
      token: current.auth.token,
      encryption: { type: 'legacy', secret: current.accountSecret },
    };
    const opened = await openSessionForRead({
      rawSession: await fetchSessionV2(query.baseUrl, query.token, sessionId),
      accountEncryptionMode: 'e2ee',
      credentials,
    });
    const machineId = opened.ownerMetadata?.machineId;
    if (typeof machineId !== 'string') throw new Error('The Claude Session has no Machine');
    const choices = SessionConnectedServiceAuthSwitchOptionsResultSchema.parse(await callMachineRpc({
      credentials,
      serverUrl: query.baseUrl,
      machineId,
      method: RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_OPTIONS,
      request: { sessionId },
      timeoutMs: 30_000,
      authorization: { kind: 'session.read', sessionId },
    }));
    const choice = choices.ok && choices.options.find(({ routing }) => {
      const binding = routing.bindings.bindingsByServiceId[qualifiedServiceId];
      return binding?.source === 'connected' && binding.selection === 'profile'
        && binding.profileId === 'replacement-account';
    });
    if (!choice) throw new Error(`The replacement Anthropic account was not offered: ${JSON.stringify(choices)}`);
    const { selectedServiceId: _selectedServiceId, ...routing } = choice.routing;
    const switched = await daemonControlPostJson({
      port: current.daemonPort,
      controlToken: current.controlToken,
      path: '/connected-service-auth/session/switch',
      timeoutMs: 90_000,
      body: SessionConnectedServiceAuthSwitchRpcParamsSchema.parse({ sessionId, ...routing }),
    });
    expect(switched.status, JSON.stringify(switched.data)).toBe(200);
    expect(switched.data).toMatchObject({ ok: true, result: { ok: true, continuationV1: { status: 'admitted' } } });
    await waitFor(async () => (await fetchSessionV2(query.baseUrl, query.token, sessionId)).latestTurnStatus === 'completed',
      { timeoutMs: 90_000, context: 'the subscription replacement completes the refused turn' });
    const nativeEvents = await events();
    expect(nativeEvents.filter(event => event.type === 'sdk_auth_refused')).toHaveLength(1);
    expect(nativeEvents.filter(event => event.type === 'sdk_auth_accepted')).toHaveLength(1);
    const messages = await fetchMessagesSince({ ...query, afterSeq: 0 });
    expect(messages.filter(row => row.localId === refusedLocalId)).toHaveLength(1);
    expect(vendor.requests().filter(request => request.path === '/v1/messages')
      .map(request => JSON.parse(request.body).accessToken))
      .toEqual(['claude-stale-access-token', 'claude-fresh-access-token']);
  }, 420_000);

  it.each([
    { title: 'renews refused Claude OAuth credentials across hosted Sessions and continues each native conversation once', mode: 'sequential' },
    { title: 'resumes the first Claude conversation of a cold host when the replacement attach reads an older snapshot', mode: 'cold' },
    { title: 'shares one single-use Claude OAuth refresh across two simultaneous hosted refusals', mode: 'simultaneous' },
  ] as const)('$title', async ({ mode }) => {
    const profileId = 'single-account';
    let coldSessionId: string | undefined;
    let beforeFirstTurn: unknown;
    let staleAttachReads = 0;
    let revision = 0;
    let accessToken = 'claude-test-access-0';
    let refusalPrompt: string | undefined;
    const simultaneousPrompts = ['Use the marker for Session A.', 'Use the marker for Session B.'];
    const arrived = new Set<string>();
    const bothAtVendor = Promise.withResolvers<void>();
    const vendor = await startConnectedServiceRecoveryTokenServer({
      respond: async ({ path, body }) => {
        if (path === '/v1/messages') {
          const request = asRecord(JSON.parse(body));
          const suppliedToken = request?.accessToken;
          const prompt = simultaneousPrompts.find(text => typeof request?.userText === 'string' && request.userText.includes(text));
          if (mode === 'simultaneous' && suppliedToken === 'claude-test-access-0' && prompt) {
            // Release both refused inferences together, before either can start a token exchange.
            arrived.add(prompt);
            if (arrived.size === simultaneousPrompts.length) bothAtVendor.resolve();
            await bothAtVendor.promise;
            return { status: 401, body: { error: { type: 'authentication_error', message: 'OAuth token has expired.' } } };
          }
          const matchesRefusal = refusalPrompt !== undefined
            && typeof request?.userText === 'string' && request.userText.includes(refusalPrompt);
          return matchesRefusal || suppliedToken !== accessToken
            ? { status: 401, body: { error: { type: 'authentication_error', message: 'OAuth token has expired.' } } }
            : { status: 200, body: {} };
        }
        if (path === '/oauth/token') {
          const suppliedRefreshToken = asRecord(JSON.parse(body))?.refresh_token;
          if (suppliedRefreshToken !== `claude-test-refresh-${revision}`) {
            return { status: 400, body: { error: 'invalid_grant' } };
          }
          revision += 1;
          accessToken = `claude-test-access-${revision}`;
          refusalPrompt = undefined;
        }
        return answerClaudeVendor(path, profileId, { access: accessToken, refresh: `claude-test-refresh-${revision}` });
      },
    });
    tokenServer = vendor;
    const testDir = run.testDir(`claude-single-account-recovery-${randomUUID()}`);
    const fixture = await startConnectedServicesClaudeDaemon({
      testDir,
      testName: 'claude-single-account-recovery',
      tokenUrl: vendor.tokenUrl,
      fakeClaudePath: fakeClaudeFixturePath(),
      fakeClaudeLogPath: resolve(testDir, 'fake-claude.jsonl'),
      fakeClaudeScenario: 'auth-refused-while-stale-token',
      accountSettings: { claudeUnifiedTerminalEnabled: false },
      serverExtraEnv: { HAPPIER_API_RATE_LIMITS_ENABLED: '0' },
      extraEnv: { HAPPIER_E2E_FAKE_CLAUDE_INFERENCE_URL: new URL('/v1/messages', vendor.tokenUrl).href },
      ...(mode === 'cold' ? { homeRequestProxy: { rewriteResponseBody: {
        when: request => revision > 0 && request.method === 'GET'
          && request.path.split('?')[0] === `/v2/sessions/${coldSessionId}`
          && request.headers['x-happier-request-purpose'] === resolveSessionSnapshotRequestPurpose('manual-recovery'),
        rewrite: (_request, body) => {
          const response = asRecord(JSON.parse(body));
          const session = asRecord(response?.session);
          if (!session || !beforeFirstTurn) return body;
          staleAttachReads += 1;
          return JSON.stringify({ ...response, session: { ...session, ownerMetadata: beforeFirstTurn } });
        },
      } } } : {}),
    });
    claudeFixture = fixture;
    await createConnectedServiceProfile({
      fixture, serviceId: CLAUDE_SUBSCRIPTION_SERVICE_ID, profileId,
      providerEmail: `claude-${profileId}@example.test`,
      providerAccountId: `acct-claude-${profileId}`,
      providerOrganizationId: `org-claude-${profileId}`,
      accessToken, refreshToken: 'claude-test-refresh-0', idToken: null,
      scope: CLAUDE_CODE_E2E_OAUTH_SCOPE, tokenType: 'Bearer',
    });

    const events = () => readFakeClaudeLogEvents(fixture.fakeClaudeLogPath);
    const renewals = () => vendor.requests().filter(request => request.path === '/oauth/token');
    const hostedSessions = async () => {
      const { data } = await daemonControlPostJson<{ children: Array<{ happySessionId: string; pid: number }> }>({
        port: fixture.daemonPort, path: '/list', controlToken: fixture.controlToken, body: {},
      });
      return data.children;
    };
    const hostedPid = async (id: string) => (await hostedSessions()).find(child => child.happySessionId === id)?.pid;
    const completed = async (sessionId: string) => (
      await fetchSessionV2(fixture.serverBaseUrl, fixture.auth.token, sessionId)
    ).latestTurnStatus === 'completed';

    async function openSession(label: string, previousSession?: string) {
      const firstPrompt = `Remember the conversation marker for ${label}.`;
      const sessionId = await spawnConnectedClaudeSession({
        fixture, sessionId: randomUUID(), profileId, modelId: 'claude-sonnet-4-6',
      });
      if (mode === 'cold') {
        coldSessionId = sessionId;
        const before = await fetchSessionV2(fixture.serverBaseUrl, fixture.auth.token, sessionId);
        beforeFirstTurn = before.ownerMetadata;
        expect(beforeFirstTurn).toBeDefined();
      }
      await sendUserMessage({ fixture, sessionId, text: firstPrompt });
      const pid = await hostedPid(sessionId);
      expect(pid, label).toEqual(expect.any(Number));
      if (previousSession) expect(pid, label).toBe(await hostedPid(previousSession));
      await waitFor(async () => await completed(sessionId), { timeoutMs: 90_000, context: `${label}: initial answer` });
      const original = (await events()).find(event => event.type === 'sdk_auth_accepted'
        && typeof event.userText === 'string' && event.userText.includes(firstPrompt));
      expect(original?.sessionId, label).toEqual(expect.any(String));
      return { sessionId, nativeId: original?.sessionId };
    }

    async function recoverNewSession(label: string, previousSession?: string) {
      const { sessionId, nativeId } = await openSession(label, previousSession);
      const vendorCallsBefore = vendor.requests().length;
      const renewalsBefore = renewals().length;
      const prompt = `Use that conversation marker for ${label}.`;
      const eventsBefore = (await events()).length;
      refusalPrompt = prompt;
      await sendUserMessage({ fixture, sessionId, text: prompt });
      await waitFor(async () => (await events()).some(event => event.type === 'sdk_auth_refused'
        && typeof event.userText === 'string' && event.userText.includes(prompt)), {
        timeoutMs: 45_000, context: `${label}: the prior token is refused by inference`,
      });
      const refusal = vendor.requests().slice(vendorCallsBefore).find(request => {
        if (request.path !== '/v1/messages') return false;
        const submitted = asRecord(JSON.parse(request.body))?.userText;
        return typeof submitted === 'string' && submitted.includes(prompt);
      });
      expect(refusal, label).toBeDefined();

      const continuations = async () => (await events()).slice(eventsBefore).filter(event => event.type === 'sdk_auth_accepted');
      const continued = await waitFor(async () => (await continuations()).length > 0 && await completed(sessionId), {
        // The cold path must open a new Session host before it can continue.
        timeoutMs: previousSession ? 65_000 : 90_000, intervalMs: 250, context: `${label}: automatic continuation finishes`,
      }).then(() => true, () => false);
      expect.soft(continued, label).toBe(true);
      expect.soft(renewals().length - renewalsBefore, label).toBe(1);
      expect.soft(await continuations(), label).toEqual([
        expect.objectContaining({ sessionId: nativeId }),
      ]);
      return { sessionId, refusedAt: refusal!.receivedAtMs, renewedAt: renewals().at(-1)?.receivedAtMs };
    }

    expect(await hostedSessions()).toEqual([]);
    if (mode === 'simultaneous') {
      const first = await openSession('Session A');
      const second = await openSession('Session B', first.sessionId);
      expect(first.nativeId).not.toBe(second.nativeId);
      const sessions = [first, second];
      const eventsBefore = (await events()).length;
      const vendorCallsBefore = vendor.requests().length;
      try {
        await Promise.all(sessions.map(({ sessionId }, index) =>
          sendUserMessage({ fixture, sessionId, text: simultaneousPrompts[index]! }),
        ));
        await waitFor(async () => {
          const accepted = (await events()).slice(eventsBefore).filter(event => event.type === 'sdk_auth_accepted');
          return accepted.length >= sessions.length && (await Promise.all(sessions.map(({ sessionId }) => completed(sessionId)))).every(Boolean);
        }, { timeoutMs: 90_000, context: 'both refused hosted turns complete after the shared exchange' });
      } finally {
        bothAtVendor.resolve();
      }
      expect([...arrived].sort()).toEqual([...simultaneousPrompts].sort());
      const requests = vendor.requests().slice(vendorCallsBefore);
      const exchangeIndex = requests.findIndex(request => request.path === '/oauth/token');
      const firstInferences = requests.slice(0, exchangeIndex).filter(request => request.path === '/v1/messages');
      expect(firstInferences.map(({ body }) => JSON.parse(body).accessToken)).toEqual([
        'claude-test-access-0', 'claude-test-access-0',
      ]);
      expect(requests.filter(request => request.path === '/oauth/token')).toHaveLength(1);
      expect(revision).toBe(1);
      const after = (await events()).slice(eventsBefore);
      expect(after.filter(event => event.type === 'sdk_auth_accepted').map(event => event.sessionId).sort())
        .toEqual(sessions.map(session => session.nativeId).sort());
      for (const [index, { nativeId }] of sessions.entries()) {
        expect(after.filter(event => event.type === 'sdk_auth_refused' &&
          typeof event.userText === 'string' && event.userText.includes(simultaneousPrompts[index]!)))
          .toEqual([expect.objectContaining({ sessionId: nativeId })]);
      }
      return;
    }
    const first = await recoverNewSession('first Session on a cold Session host');
    if (mode === 'cold') {
      expect(staleAttachReads).toBeGreaterThan(0);
      return;
    }
    const recent = await recoverNewSession('new Session shortly after renewal', first.sessionId);
    expect.soft(recent.refusedAt - (first.renewedAt ?? recent.refusedAt), 'recent refusal after renewal').toBeGreaterThan(0);
    expect.soft(recent.refusedAt - (first.renewedAt ?? 0), 'recent refusal after renewal').toBeLessThan(120_000);

    const after = recent.renewedAt ?? recent.refusedAt;
    await sleep(Math.max(0, after + 301_000 - Date.now()));
    const later = await recoverNewSession('new Session more than five minutes after renewal', recent.sessionId);
    expect(later.refusedAt - after, 'later refusal after renewal').toBeGreaterThan(300_000);
  }, 720_000);

  it.each([
    { mode: 'stored renewal', group: false, secondary: false, expected: 'stored' },
    { mode: 'automatic renewal', group: false, secondary: false, expected: 'renewed' },
    { mode: 'warm Stop', group: false, secondary: false, expected: 'renewed' },
    { mode: 'viable pool', group: true, secondary: true, expected: 'second' },
    { mode: 'exhausted pool', group: true, secondary: false, expected: null },
    { mode: 'revoked account', group: false, secondary: false, expected: null },
    { mode: 'alternate sign-in', group: true, secondary: true, expected: null },
    { mode: 'Stop before sign-in', group: false, secondary: false, expected: null },
    { mode: 'reconnected account', group: false, secondary: false, expected: null },
  ] as const)('settles the exact undated Claude refusal with $mode', async ({ mode, group, secondary, expected }) => {
    const localId = randomUUID();
    const refused = `Repeat the marker for ${localId}`;
    const waiting = `Waiting behind ${localId}`;
    const waitingAfterReconnect = mode === 'reconnected account' ? [
      { id: randomUUID(), text: `${waiting} (first)` },
      { id: randomUUID(), text: `${waiting} (second)` },
    ] : [];
    const storeBeforeExit = Promise.withResolvers<void>();
    const continueRecovery = Promise.withResolvers<void>();
    const exchanges: unknown[] = [];
    const submissions: Array<{ accessToken: unknown; userText: string }> = [];
    tokenServer = await startConnectedServiceRecoveryTokenServer({
      respond: async ({ path, body }) => {
        if (path === '/v1/messages') {
          const accessToken: unknown = JSON.parse(body).accessToken;
          const userText = String(JSON.parse(body).userText);
          submissions.push({ accessToken, userText });
          if (accessToken === 'first' && userText.includes(refused)) {
            await storeBeforeExit.promise;
            return { status: 401, body: {} };
          }
          return { status: 200, body: {} };
        }
        if (path === '/oauth/token') {
          exchanges.push(JSON.parse(body).refresh_token);
          if (group || mode === 'stored renewal' || !expected) {
            return { status: 400, body: { error: 'invalid_grant' } };
          }
        }
        return answerClaudeVendor(path, 'a', { access: 'renewed', refresh: 'renewed-refresh' });
      },
    });
    let homeReleaseObserved = false;
    const testDir = run.testDir(`claude-exact-refusal-${localId}`);
    const fixture = claudeFixture = await startConnectedServicesClaudeDaemon({
      testDir, testName: 'claude-exact-refusal', tokenUrl: tokenServer.tokenUrl,
      fakeClaudePath: fakeClaudeFixturePath(), fakeClaudeLogPath: resolve(testDir, 'fake-claude.jsonl'),
      fakeClaudeScenario: 'auth-exit-before-receipt',
      accountSettings: { claudeUnifiedTerminalEnabled: false },
      serverExtraEnv: { HAPPIER_API_RATE_LIMITS_ENABLED: '0' },
      ...(mode === 'warm Stop' ? { homeRequestProxy: {
        beforeForwardResponse: async (request) => {
          if (request.method !== 'PATCH' || !request.path.endsWith(`/pending/${localId}/action`)
            || request.statusCode !== 200 || homeReleaseObserved) return;
          homeReleaseObserved = true;
          await continueRecovery.promise;
        },
      } } : {}),
      extraEnv: { HAPPIER_E2E_FAKE_CLAUDE_INFERENCE_URL: new URL('/v1/messages', tokenServer.tokenUrl).href },
    });
    const store = (profileId: string, accessToken: string, expectedQualifiedCredentialRevision?: string) => createConnectedServiceProfile({
      fixture, serviceId: CLAUDE_SUBSCRIPTION_SERVICE_ID, profileId, accessToken, refreshToken: `${accessToken}-refresh`,
      ...(expectedQualifiedCredentialRevision ? { expectedQualifiedCredentialRevision } : {}),
      providerEmail: `claude-${profileId}@example.test`, providerAccountId: `acct-claude-${profileId}`,
      providerOrganizationId: `org-claude-${profileId}`, idToken: null, scope: CLAUDE_CODE_E2E_OAUTH_SCOPE, tokenType: 'Bearer',
    });
    const firstRevision = await store('a', 'first');
    const updateHealth = async (accountId: string, credentialRevision: string, status: 'needs_reauth' | 'connected') => {
      const result = await fetch(`${fixture.serverBaseUrl}/v4/connect/qualified/credential/health`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${fixture.auth.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ref: { service: resolveQualifiedConnectedAccountServiceForLegacyServiceId(CLAUDE_SUBSCRIPTION_SERVICE_ID), accountId },
          expectedCredentialRevision: credentialRevision,
          expectedConfigurationRevision: null,
          health: { v: 1, status, reconnectRequired: status === 'needs_reauth' },
        }),
      });
      expect(result.status).toBe(200);
    };
    if (secondary) {
      const secondRevision = await store('b', 'second');
      if (mode === 'alternate sign-in') await updateHealth('b', secondRevision, 'needs_reauth');
    }
    const start = { fixture, sessionId: randomUUID(), profileId: 'a', modelId: 'claude-sonnet-4-6' };
    const pool = { serverBaseUrl: fixture.serverBaseUrl, authToken: fixture.auth.token,
      legacyServiceId: CLAUDE_SUBSCRIPTION_SERVICE_ID, groupId: `claude-${localId}` };
    if (group) await createQualifiedConnectedAccountGroupWhenReadable({
      ...pool, activeConnectedAccountId: 'a', memberConnectedAccountIds: secondary ? ['a', 'b'] : ['a'], preTurnProbeMode: 'never',
    });
    const sessionId = group ? await spawnConnectedClaudeGroupSessionWhenEligible({ ...start, groupId: pool.groupId })
      : await spawnConnectedClaudeSession(start);
    const query = { baseUrl: fixture.serverBaseUrl, token: fixture.auth.token, sessionId };
    const snapshot = async () => V2SessionByIdResponseSchema.parse({ session: await fetchSessionV2(query.baseUrl, query.token, sessionId) }).session;
    const pending = async () => (await listPendingQueueV2(query)).data.pending ?? [];
    const send = (text: string, id?: string, kind: 'send_now' | 'enqueue' = 'send_now') =>
      sendUserMessage({ fixture, sessionId, text, ...(id ? { localId: id } : {}), requestedAction: { v: 1, kind } });

    await send('Remember this conversation marker');
    await waitFor(async () => (await snapshot()).latestTurnStatus === 'completed',
      { context: 'the original sign-in completes a warm turn', timeoutMs: 65_000 });
    const previousTurn = (await snapshot()).latestTurnId;
    expect(previousTurn).toBeTruthy();
    await send(refused, localId);
    try {
      await waitFor(() => submissions.some(row => row.accessToken === 'first' && row.userText.includes(refused)),
        { context: 'the old sign-in reaches the vendor', timeoutMs: 45_000 });
      if (mode === 'stored renewal') await store('a', 'stored', firstRevision);
      if (mode === 'viable pool') await send(waiting, undefined, 'enqueue');
    } finally {
      storeBeforeExit.resolve();
    }
    const submitted = () => submissions.filter(({ userText }) => userText.includes(localId)).map(({ accessToken }) => accessToken);
    if (mode === 'warm Stop') {
      const credentials: StoredCredentials = { token: query.token, encryption: { type: 'legacy', secret: fixture.accountSecret } };
      const readSession = async () => {
        const rawSession = await snapshot();
        const { ownerMetadata } = await openSessionForRead({ credentials, rawSession, accountEncryptionMode: 'e2ee' });
        if (!ownerMetadata) throw new Error('Cannot open the stopped Session metadata');
        return { rawSession, ownerMetadata };
      };
      let stopping: ReturnType<typeof requestSessionStop> | undefined;
      try {
        await waitFor(() => homeReleaseObserved,
          { context: 'Home reopens the input from the live runner refusal report', timeoutMs: 90_000 });
        expect(await snapshot()).toMatchObject({
          active: true, thinking: false, runtimeActivityState: 'unknown',
          latestTurnId: previousTurn, latestTurnStatus: 'completed',
        });
        expect((await pending()).find(row => row.localId === localId)).toMatchObject({
          status: 'queued', requestedAction: { v: 1, kind: 'enqueue' },
        });
        expect(submitted()).toEqual(['first']);
        // The Session menu issues this Stop when no foreground turn is running.
        stopping = runWithServerHttpBaseUrl(query.baseUrl, () => requestSessionStop({
          credentials, idOrPrefix: sessionId, stopIntent: 'explicit_stop',
        }));
        void stopping.catch(() => {});
        await waitFor(async () => readSessionExplicitStopV1FromMetadata((await readSession()).ownerMetadata) !== null,
          { context: 'Stop Session takes effect at Home before recovery can launch', timeoutMs: 30_000 });
      } finally {
        continueRecovery.resolve();
      }
      expect(await stopping).toMatchObject({ ok: true });
      await waitFor(async () => (await snapshot()).active === false,
        { context: 'the stopped Session stays inactive after release', timeoutMs: 45_000 });
      expect(submitted()).toEqual(['first']);
      expect((await pending()).find(row => row.localId === localId)).toMatchObject({
        status: 'queued', requestedAction: { v: 1, kind: 'enqueue' },
      });
      const { rawSession, ownerMetadata } = await readSession();
      const hold = readSessionExplicitStopV1FromMetadata(ownerMetadata);
      expect(hold && !('status' in hold)).toBe(true);
      const resumed = await runWithServerHttpBaseUrl(query.baseUrl, () => requestInactiveSessionResume({
        credentials, sessionId, rawSession, metadata: ownerMetadata, requestId: randomUUID(),
        executionAuthority: 'present_user', crossesStopHold: true, waitForReady: true, timeoutMs: 90_000,
      }));
      expect(resumed).toMatchObject({ ok: true });
    }
    if (!expected) {
      await waitFor(async () => (await pending()).some(row => {
        const deliveryStatus = parsePendingDeliveryStatusV1('deliveryStatus' in row ? row.deliveryStatus : undefined);
        return row.localId === localId && deliveryStatus?.status === 'blocked'
          && deliveryStatus.runtimeIssueV1?.code === 'connected_service_credential_reconnect_required';
      }),
      { context: 'credential recovery leaves exhausted account input blocked', timeoutMs: 80_000 });
      expect(submitted()).toEqual(['first']);
      expect(exchanges).toEqual(['first-refresh']);
      if (mode === 'Stop before sign-in') {
        const credentials: StoredCredentials = { token: query.token, encryption: { type: 'legacy', secret: fixture.accountSecret } };
        expect(await runWithServerHttpBaseUrl(query.baseUrl, () => requestSessionStop({
          credentials, idOrPrefix: sessionId, stopIntent: 'explicit_stop',
        }))).toMatchObject({ ok: true });
        const { ownerMetadata } = await openSessionForRead({ credentials, rawSession: await snapshot(), accountEncryptionMode: 'e2ee' });
        expect(ownerMetadata && readSessionExplicitStopV1FromMetadata(ownerMetadata)).toBeTruthy();
      }
      for (const { id, text } of waitingAfterReconnect) await send(text, id, 'enqueue');
      const accountId = mode === 'alternate sign-in' ? 'b' : 'a';
      const readCredential = () => readQualifiedConnectedServiceCredential({
        fixture, serviceId: CLAUDE_SUBSCRIPTION_SERVICE_ID, profileId: accountId,
      });
      const previousCredential = await readCredential();
      expect(previousCredential.credentialRevision).toBeTruthy();
      expect(previousCredential.health?.status).toBe('needs_reauth');
      const replacementRevision = await store(accountId, 'stored', previousCredential.credentialRevision ?? undefined);
      expect(replacementRevision).not.toBe(previousCredential.credentialRevision);
      expect(await readCredential()).toMatchObject({ credentialRevision: replacementRevision, health: { status: 'needs_reauth' } });
      expect(submitted()).toEqual(['first']);
      await updateHealth(accountId, replacementRevision, 'connected');
      if (mode === 'Stop before sign-in') {
        await waitFor(async () => (await snapshot()).active === false, {
          context: 'the explicit Stop still holds after sign-in', timeoutMs: 30_000,
        });
        expect(submitted()).toEqual(['first']);
        expect((await pending()).find(row => row.localId === localId)?.status).toBe('queued');
        return;
      }
      if (mode === 'reconnected account' || mode === 'alternate sign-in') {
        const expectedText = [refused, refused, ...waitingAfterReconnect.map(({ text }) => text)];
        await waitFor(async () => submitted().length >= expectedText.length && (await snapshot()).latestTurnStatus === 'completed'
          && (await pending()).length === 0, { context: 'reconnect answers the refused input and drains the queue', timeoutMs: 90_000 });
        const actual = submissions.filter(({ userText }) => userText.includes(localId));
        expect(actual.map(({ accessToken }) => accessToken)).toEqual(['first', ...expectedText.slice(1).map(() => 'stored')]);
        expect(actual.map(({ userText }, index) => userText.includes(expectedText[index]!))).toEqual(expectedText.map(() => true));
        if (mode === 'alternate sign-in') {
          expect((await fetchQualifiedConnectedAccountGroup(pool)).activeConnectedAccountId).toBe('b');
        }
        const transcript = await fetchMessagesSince({ ...query, afterSeq: 0 });
        const exact = transcript.filter(row => row.localId === localId);
        expect(exact).toHaveLength(1);
        const waitingIds = waitingAfterReconnect.map(({ id }) => id);
        expect(transcript.filter(row => waitingIds.some(id => row.localId === id))
          .sort((a, b) => a.seq - b.seq).map(row => row.localId)).toEqual(waitingIds);
        expect(transcript.every(row => !waitingIds.some(id => row.localId === id) || row.seq > exact[0]!.seq)).toBe(true);
        expect(transcript.some(row => row.seq > exact[0]!.seq && row.messageRole === 'agent')).toBe(true);
        return;
      }
      const resend = await runWithServerHttpBaseUrl(query.baseUrl, () => updatePendingQueueV2RequestedAction({
        token: query.token, sessionId, localId, requestedAction: { v: 1, kind: 'send_now' },
        resumeWhenAvailable: true, executionAuthority: 'present_user',
        resolveAuthorizationHeaders: () => ({ Authorization: `Bearer ${query.token}` }),
      }));
      expect(resend.didUpdate).toBe(true);
      await waitFor(async () => submitted().length >= 2 && (await snapshot()).latestTurnStatus === 'completed'
        && (await pending()).length === 0, { context: 'Send again answers the original input with the new sign-in', timeoutMs: 90_000 });
      expect(submitted()).toEqual(['first', 'stored']);
      const transcript = await fetchMessagesSince({ ...query, afterSeq: 0 });
      const exact = transcript.filter(row => row.localId === localId);
      expect(exact).toHaveLength(1);
      expect(transcript.some(row => row.seq > exact[0]!.seq && row.messageRole === 'agent')).toBe(true);
      return;
    }
    await waitFor(async () => submitted().length >= (secondary ? 3 : 2)
      && (await snapshot()).latestTurnStatus === 'completed' && (await pending()).length === 0,
    { context: 'the exact refused input is answered automatically before later work', timeoutMs: 90_000 });
    expect(submitted()).toEqual(secondary ? ['first', expected, expected] : ['first', expected]);
    if (secondary) expect(submissions.filter(row => row.userText.includes(localId)).map(row => row.userText.includes(refused)))
      .toEqual([true, true, false]);
    const transcript = await fetchMessagesSince({ ...query, afterSeq: 0 });
    const exact = transcript.filter(row => row.localId === localId);
    expect(exact).toHaveLength(1);
    expect(transcript.some(row => row.seq > exact[0]!.seq && row.messageRole === 'agent')).toBe(true);
    expect((await snapshot()).lastRuntimeIssue?.code).not.toBe('connected_service_credential_reconnect_required');
    if (!group) expect(exchanges).toEqual(mode === 'stored renewal' ? [] : ['first-refresh']);
  }, 720_000);

  // FAILURE CLASS: exact Claude group 401 recovery lifecycle — the daemon must
  // persist a durable runtime-auth recovery intent before it refreshes the active
  // group credential, then a restart-producing refresh must create a replay
  // attempt for the original user prompt, and provider activity under the exact
  // recovered service/group/profile identity must clear that recovery. This is the
  // deterministic fake-provider substitute for the live Claude group session that
  // refreshed/restarted and then idled without replaying the interrupted work.
  it('creates durable Claude group 401 recovery before refresh, continues the original work once, and closes it with the answer', async () => {
    const groupId = `claude-po-${randomUUID()}`;
    const profileId = 'primary';
    const originalPrompt = `E2E_CLAUDE_GROUP_401_ORIGINAL_PROMPT_${randomUUID()}`;
    const claudeTokenServer = await startConnectedServiceRecoveryTokenServer({
      respond: ({ path }) => answerClaudeVendor(path, 'primary', {
        access: 'claude-fresh-access-token',
        refresh: 'claude-fresh-refresh-token',
      }),
    });
    tokenServer = claudeTokenServer;

    const testDir = run.testDir(`provider-outcome-claude-401-${randomUUID()}`);
    claudeFixture = await startConnectedServicesClaudeDaemon({
      testDir,
      testName: 'provider-outcome-claude-401',
      tokenUrl: claudeTokenServer.tokenUrl,
      fakeClaudePath: fakeClaudeFixturePath(),
      fakeClaudeLogPath: resolve(join(testDir, 'fake-claude.jsonl')),
      fakeClaudeScenario: 'auth-refused-while-stale-token',
      accountSettings: { claudeUnifiedTerminalEnabled: false },
      extraEnv: {
        HAPPIER_CONNECTED_SERVICES_CONTINUATION_PROVIDER_ACTIVITY_TIMEOUT_MS: '90000',
      },
    });

    await createConnectedServiceProfile({
      fixture: claudeFixture,
      serviceId: CLAUDE_SUBSCRIPTION_SERVICE_ID,
      profileId,
      providerEmail: 'claude-primary@example.test',
      accessToken: 'claude-stale-access-token',
      refreshToken: 'claude-stale-refresh-token',
      idToken: null,
      scope: CLAUDE_CODE_E2E_OAUTH_SCOPE,
      tokenType: 'Bearer',
      providerAccountId: 'acct-claude-primary',
      providerOrganizationId: 'org-claude-primary',
      expiresAt: Date.now() + 60 * 60_000,
    });
    await createQualifiedConnectedAccountGroupWhenReadable({
      serverBaseUrl: claudeFixture.serverBaseUrl,
      authToken: claudeFixture.auth.token,
      legacyServiceId: CLAUDE_SUBSCRIPTION_SERVICE_ID,
      groupId,
      activeConnectedAccountId: profileId,
      memberConnectedAccountIds: [profileId],
      preTurnProbeMode: 'never',
    });

    const sessionId = await spawnConnectedClaudeGroupSessionWhenEligible({
      fixture: claudeFixture,
      sessionId: `claude-provider-outcome-${randomUUID()}`,
      groupId,
      profileId,
    });

    // The runner reports the refusal itself, as in a person's Session.
    await sendUserMessage({ fixture: claudeFixture, sessionId, text: originalPrompt });
    await waitFor(async () => (await readFakeClaudeLogEvents(claudeFixture!.fakeClaudeLogPath))
      .some((event) => event.type === 'sdk_auth_accepted'), {
      timeoutMs: 120_000,
      intervalMs: 500,
      context: 'the interrupted work goes on with the renewed sign-in',
    });

    const renewals = claudeTokenServer.requests().filter((request) => request.path === '/oauth/token');
    expect(renewals).toHaveLength(1);
    const intent = await readRuntimeAuthRecoveryIntent({
      fixture: claudeFixture,
      sessionId,
      serviceId: CLAUDE_SUBSCRIPTION_SERVICE_ID,
      profileId,
      groupId,
    });
    // Saved before the renewal, so a daemon that ends in between can go on.
    if (intent) expect(Number(intent.armedAtMs)).toBeLessThanOrEqual(renewals[0]!.receivedAtMs);

    await waitFor(async () => (
      await fetchSessionV2(claudeFixture!.serverBaseUrl, claudeFixture!.auth.token, sessionId)
    ).latestTurnStatus === 'completed', { timeoutMs: 90_000, intervalMs: 1_000, context: 'the continued work is finished' });
    const recovery = {
      fixture: claudeFixture, sessionId, serviceId: CLAUDE_SUBSCRIPTION_SERVICE_ID, profileId, groupId,
    } satisfies Parameters<typeof readRuntimeAuthRecoveryIntent>[0];
    await waitFor(async () => (await readRuntimeAuthRecoveryIntent(recovery))?.status === 'recovered',
      { timeoutMs: 30_000, intervalMs: 1_000, context: 'the finished answer closes the recovery' });
    const events = await readFakeClaudeLogEvents(claudeFixture.fakeClaudeLogPath);
    expect(events.filter((event) => event.type === 'sdk_auth_refused')).toHaveLength(1);
    expect(events.filter((event) => event.type === 'sdk_auth_accepted')).toHaveLength(1);
    expect(claudeTokenServer.requests().filter((request) => request.path === '/oauth/token')).toHaveLength(1);
  }, 360_000);

  // FAILURE CLASS: stale automatic continuation after manual supersession — once
  // a provider failure has created a pending original-message retry, a later
  // user-driven turn cancellation must supersede that retry before the delayed
  // restart gets a chance to replay stale work.
  it('does not replay the original Claude group prompt after the interrupted turn is cancelled', async () => {
    const groupId = `claude-po-cancel-${randomUUID()}`;
    const profileId = 'primary';
    const originalPrompt = `E2E_CLAUDE_GROUP_CANCELLED_ORIGINAL_PROMPT_${randomUUID()}`;
    const claudeTokenServer = await startConnectedServiceRecoveryTokenServer({
      respond: ({ path }) => answerClaudeVendor(path, 'cancel', {
        access: 'claude-cancel-fresh-access-token',
        refresh: 'claude-cancel-fresh-refresh-token',
      }),
    });
    tokenServer = claudeTokenServer;

    const testDir = run.testDir(`provider-outcome-claude-cancel-${randomUUID()}`);
    claudeFixture = await startConnectedServicesClaudeDaemon({
      testDir,
      testName: 'provider-outcome-claude-cancel',
      tokenUrl: claudeTokenServer.tokenUrl,
      fakeClaudePath: fakeClaudeFixturePath(),
      fakeClaudeLogPath: resolve(join(testDir, 'fake-claude-cancel.jsonl')),
      fakeClaudeScenario: 'auth-refused-while-stale-token',
      accountSettings: { claudeUnifiedTerminalEnabled: false },
      extraEnv: {
        HAPPIER_CONNECTED_SERVICES_AUTH_GROUP_RESTART_SIGNAL_DELAY_MS: '5000',
        HAPPIER_CONNECTED_SERVICES_CONTINUATION_PROVIDER_ACTIVITY_TIMEOUT_MS: '5000',
      },
    });

    await createConnectedServiceProfile({
      fixture: claudeFixture,
      serviceId: CLAUDE_SUBSCRIPTION_SERVICE_ID,
      profileId,
      providerEmail: 'claude-cancel@example.test',
      accessToken: 'claude-cancel-stale-access-token',
      refreshToken: 'claude-cancel-stale-refresh-token',
      idToken: null,
      scope: CLAUDE_CODE_E2E_OAUTH_SCOPE,
      tokenType: 'Bearer',
      providerAccountId: 'acct-claude-cancel',
      providerOrganizationId: 'org-claude-cancel',
      expiresAt: Date.now() + 60 * 60_000,
    });
    await createQualifiedConnectedAccountGroupWhenReadable({
      serverBaseUrl: claudeFixture.serverBaseUrl,
      authToken: claudeFixture.auth.token,
      legacyServiceId: CLAUDE_SUBSCRIPTION_SERVICE_ID,
      groupId,
      activeConnectedAccountId: profileId,
      memberConnectedAccountIds: [profileId],
      preTurnProbeMode: 'never',
    });

    const sessionId = await spawnConnectedClaudeGroupSessionWhenEligible({
      fixture: claudeFixture,
      sessionId: `claude-provider-outcome-cancel-${randomUUID()}`,
      groupId,
      profileId,
    });

    await sendUserMessage({ fixture: claudeFixture, sessionId, text: originalPrompt });
    await waitFor(async () => claudeTokenServer.requests().some((request) => request.path === '/oauth/token'), {
      timeoutMs: 120_000,
      intervalMs: 100,
      context: 'the refused sign-in is renewed',
    });
    await stopForegroundTurn(claudeFixture, sessionId);

    // Longer than the delayed restart and the wait for provider activity.
    await sleep(15_000);
    const events = await readFakeClaudeLogEvents(claudeFixture.fakeClaudeLogPath);
    expect(events.filter((event) => event.type === 'sdk_auth_refused')).toHaveLength(1);
    expect(events.filter((event) => event.type === 'sdk_auth_accepted')).toEqual([]);
  }, 360_000);

  // A late second report about the sign-in that was already replaced must not renew again: every renewal
  // makes the vendor drop the sign-in handed out before.
  it('renews a refused Claude pool sign-in once however often the same refusal is reported', async () => {
    const groupId = `claude-po-term-${randomUUID()}`;
    const profileId = 'primary';
    const claudeTokenServer = await startConnectedServiceRecoveryTokenServer({
      respond: ({ path }) => answerClaudeVendor(path, 'primary', {
        access: `claude-fresh-access-token-${randomUUID()}`,
        refresh: `claude-fresh-refresh-token-${randomUUID()}`,
      }),
    });
    tokenServer = claudeTokenServer;

    const testDir = run.testDir(`provider-outcome-claude-repeat-401-${randomUUID()}`);
    claudeFixture = await startConnectedServicesClaudeDaemon({
      testDir,
      testName: 'provider-outcome-claude-repeat-401',
      tokenUrl: claudeTokenServer.tokenUrl,
      fakeClaudePath: fakeClaudeFixturePath(),
      fakeClaudeLogPath: resolve(join(testDir, 'fake-claude-repeat-401.jsonl')),
    });
    const refusedRevision = await createConnectedServiceProfile({
      fixture: claudeFixture,
      serviceId: CLAUDE_SUBSCRIPTION_SERVICE_ID,
      profileId,
      providerEmail: 'claude-primary@example.test',
      accessToken: 'claude-repeat-stale-access-token',
      refreshToken: 'claude-repeat-stale-refresh-token',
      idToken: null,
      scope: CLAUDE_CODE_E2E_OAUTH_SCOPE,
      tokenType: 'Bearer',
      providerAccountId: 'acct-claude-primary',
      providerOrganizationId: 'org-claude-primary',
      expiresAt: Date.now() + 60 * 60_000,
    });
    await createQualifiedConnectedAccountGroupWhenReadable({
      serverBaseUrl: claudeFixture.serverBaseUrl,
      authToken: claudeFixture.auth.token,
      legacyServiceId: CLAUDE_SUBSCRIPTION_SERVICE_ID,
      groupId,
      activeConnectedAccountId: profileId,
      memberConnectedAccountIds: [profileId],
      preTurnProbeMode: 'never',
    });
    const sessionId = await spawnConnectedClaudeGroupSessionWhenEligible({
      fixture: claudeFixture,
      sessionId: `claude-provider-outcome-terminal-${randomUUID()}`,
      groupId,
      profileId,
    });

    await storeFailedTurn(claudeFixture, sessionId, 'claude');
    const reportRefusedSignIn = async (expectedCredentialRevision: string) => await reportConnectedServiceRuntimeAuthFailure({
      fixture: claudeFixture!,
      sessionId,
      classification: { ...buildClaudeAuthExpiredClassification({ profileId, groupId }), expectedCredentialRevision },
    });
    const first = await reportRefusedSignIn(refusedRevision);
    expect(first.status).toBe(200);
    expect(first.data).toMatchObject({ ok: true, result: { status: 'credential_refreshed' } });
    expect(claudeTokenServer.requests().filter((request) => request.path === '/oauth/token')).toHaveLength(1);

    const repeated = await reportRefusedSignIn(refusedRevision);
    expect(repeated.status).toBe(200);
    expect(repeated.data).toMatchObject({ ok: true, result: { status: 'recovery_superseded', reason: 'source_tuple_mismatch' } });
    expect(claudeTokenServer.requests().filter((request) => request.path === '/oauth/token')).toHaveLength(1);
  }, 360_000);

  // FAILURE CLASS: daemon-lifecycle / endpoint-unavailable during recovery —
  // a transient network outage (socket hang up / ECONNREFUSED) classifies as
  // `network` (degraded track), so recovery stays WAITING (never terminal) and
  // does NOT burn the dead-letter budget over a long outage. Substitutes for the
  // Pi cmpqr1z0u0jrntmgeevco06t6 live incident where the same ECONNREFUSED was
  // first enqueued retryable and then wrongly terminalized.
  it('keeps recovery in a degraded WAITING state under a sustained endpoint outage and does not dead-letter', async () => {
    const groupId = `provider-outcome-degraded-${randomUUID()}`;
    tokenServer = await startFakeTokenServer({
      respond: (_request: FakeTokenServerRequest) => TOKEN_RESPONSE('degraded'),
    });

    fixture = await withTemporaryEnv({
      HAPPIER_CONNECTED_SERVICES_DISABLE_CODEX_QUOTA_ENDPOINT: '1',
      HAPPIER_CONNECTED_SERVICES_RUNTIME_AUTH_RECOVERY_BASE_BACKOFF_MS: '250',
      HAPPIER_CONNECTED_SERVICES_RUNTIME_AUTH_RECOVERY_MAX_BACKOFF_MS: '500',
      // A small normal-track budget: if a network outage were (wrongly) counted
      // against it, recovery would dead-letter quickly. The degraded track has a
      // much larger separate budget, so a sustained outage must stay WAITING well
      // past this normal cap.
      HAPPIER_CONNECTED_SERVICES_RUNTIME_AUTH_RECOVERY_MAX_ATTEMPTS: '2',
      HAPPIER_CONNECTED_SERVICES_AUTH_GROUP_RESTART_SIGNAL_DELAY_MS: '0',
    }, async () => await startConnectedServicesCodexDaemon({
      testDir: run.testDir('provider-outcome-degraded'),
      testName: 'provider-outcome-degraded',
      tokenUrl: tokenServer!.tokenUrl,
      accessToken: 'degraded-initial',
      refreshToken: 'degraded-refresh-initial',
      idToken: 'degraded-id-initial',
      expiresAt: Date.now() + 60 * 60_000,
      resolveDaemonServerBaseUrl: async (serverBaseUrl) => {
        proxy = await startConnectedServiceRecoveryProxy({ targetBaseUrl: serverBaseUrl, serviceId: SERVICE_ID, groupId });
        return proxy.baseUrl;
      },
    }));

    await seedRecoveryGroup({ fixture, groupId, extraMemberProfileIds: ['backup'] });

    const sessionId = await spawnConnectedCodexGroupSessionWhenEligible({ fixture, sessionId: `degraded-session-${randomUUID()}`, groupId, profileId: ACTIVE_PROFILE_ID });

    // Sustain a network-level outage on the auth-group load for far more cycles
    // than the normal-track budget (2). Socket hang up → classified `network` →
    // degraded track.
    await storeFailedTurn(fixture, sessionId, 'codex');
    proxy?.armGroupLoadFailures(200, 'socket_hangup');

    const report = await reportRuntimeAuthFailure({
      fixture,
      sessionId,
      switchesThisTurn: 0,
      classification: buildUsageLimitClassification({ profileId: ACTIVE_PROFILE_ID, groupId, retryAfterMs: 30_000 }),
    });
    expect(report.status).toBe(200);
    expect(report.data.ok).toBe(true);

    // Let several normal-track backoff cycles elapse. If the outage burned the
    // normal budget, the intent would be `exhausted` by now (cap=2, backoff
    // 250ms). The degraded track must keep it WAITING instead.
    await sleep(3_000);

    const intent = await readRuntimeAuthRecoveryIntent({ fixture, sessionId, serviceId: SERVICE_ID, profileId: ACTIVE_PROFILE_ID, groupId });
    if (!intent) throw new Error('Expected a durable runtime-auth recovery intent under the outage');
    expect(intent.status).not.toBe('exhausted');
    expect(intent.status).not.toBe('terminal');
    expect(['waiting', 'checking']).toContain(intent.status);
    // The outage must not have advanced the normal attempt budget to its cap.
    expect(Number(intent.attemptCount ?? 0)).toBeLessThan(2);
    // The group must NOT have switched (no provider-outcome proof under the outage).
    const group = await fetchQualifiedConnectedAccountGroup({
      serverBaseUrl: fixture.serverBaseUrl,
      authToken: fixture.auth.token,
      legacyServiceId: SERVICE_ID,
      groupId,
    });
    expect(group.activeConnectedAccountId).toBe(ACTIVE_PROFILE_ID);
    expect(proxy?.activeAccountWriteCount()).toBe(0);

    // Give the outage even more time (well past several normal-track backoff
    // cycles). The hard, deterministic invariant for this class is that the
    // intent stays NON-TERMINAL on the separate, much larger degraded budget —
    // it never dead-letters on a transient local-endpoint outage. (The degraded
    // backoff is intentionally long, so we assert state durability rather than a
    // fast re-drive tick.)
    await sleep(3_000);
    const stillDegraded = await readRuntimeAuthRecoveryIntent({ fixture, sessionId, serviceId: SERVICE_ID, profileId: ACTIVE_PROFILE_ID, groupId });
    if (!stillDegraded) throw new Error('Expected the degraded recovery intent to persist under the outage');
    expect(stillDegraded.status).not.toBe('exhausted');
    expect(stillDegraded.status).not.toBe('terminal');
    expect(['waiting', 'checking']).toContain(stillDegraded.status);
    expect(Number(stillDegraded.attemptCount ?? 0)).toBeLessThan(2);
    // Still must not have switched the active profile while the outage persists.
    const stillGroup = await fetchQualifiedConnectedAccountGroup({
      serverBaseUrl: fixture.serverBaseUrl,
      authToken: fixture.auth.token,
      legacyServiceId: SERVICE_ID,
      groupId,
    });
    expect(stillGroup.activeConnectedAccountId).toBe(ACTIVE_PROFILE_ID);
    expect(proxy?.activeAccountWriteCount()).toBe(0);
  }, 360_000);

  // FAILURE CLASS: daemon-lifecycle deferral — a runtime-auth failure reported
  // while the daemon is shutting down must NOT run switch/restart/continuation,
  // must return a degraded `daemon_lifecycle_unavailable` result, and must leave
  // the recovery intent untouched (no clear, no terminal, no switch attempt). The
  // shutdown guard fires at the control endpoint BEFORE the handler runs, so this
  // does not depend on a live spawned session/group — it is exercised against the
  // bare control endpoint, which is the exact choke point the live incident hit.
  it('defers a runtime-auth failure reported during daemon shutdown', async () => {
    const groupId = `provider-outcome-shutdown-${randomUUID()}`;
    tokenServer = await startFakeTokenServer({
      respond: (_request: FakeTokenServerRequest) => TOKEN_RESPONSE('shutdown'),
    });

    fixture = await startConnectedServicesCodexDaemon({
      testDir: run.testDir('provider-outcome-shutdown'),
      testName: 'provider-outcome-shutdown',
      tokenUrl: tokenServer.tokenUrl,
      accessToken: 'shutdown-initial',
      refreshToken: 'shutdown-refresh-initial',
      idToken: 'shutdown-id-initial',
      expiresAt: Date.now() + 60 * 60_000,
    });

    const sessionId = `shutdown-session-${randomUUID()}`;

    // Request daemon shutdown, then immediately report a failure. The control
    // endpoint sets `isShuttingDown` after a 50ms grace; race the report against
    // it by retrying until we observe the deferral classification (the daemon is
    // still alive and answering control requests during the grace window).
    await daemonControlPostJson({
      port: fixture.daemonPort,
      path: '/stop',
      controlToken: fixture.controlToken,
      body: { stopSessions: false },
      timeoutMs: 20_000,
    });

    let deferred = false;
    let endpointClosed = false;
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      let report: Awaited<ReturnType<typeof reportRuntimeAuthFailure>>;
      try {
        report = await reportRuntimeAuthFailure({
          fixture,
          sessionId,
          switchesThisTurn: 0,
          classification: buildUsageLimitClassification({ profileId: ACTIVE_PROFILE_ID, groupId, retryAfterMs: 30_000 }),
        });
      } catch {
        // The control server stopped accepting connections — shutdown completed
        // (the strongest possible "no post-shutdown work" guarantee).
        endpointClosed = true;
        break;
      }
      const result = asRecord(report.data.result);
      if (result?.status === 'daemon_lifecycle_unavailable') {
        // The degraded deferral is a non-success, non-terminal, non-clearing
        // outcome — no switch attempt, no recovered state.
        expect(result.reason).toBe('recovery_deferred_shutdown');
        expect(report.data.ok).toBe(true);
        const sideEffect = await readRuntimeAuthRecoveryIntent({
          fixture,
          sessionId,
          serviceId: SERVICE_ID,
          profileId: ACTIVE_PROFILE_ID,
          groupId,
        });
        expect(sideEffect).toBeNull();
        deferred = true;
        break;
      }
      if (result?.status === 'session_not_found') {
        // `/stop` acknowledges before the daemon flips its shutdown flag. A
        // pre-grace report for this synthetic session can no-op; keep polling
        // until the shutdown guard defers recovery or the endpoint closes.
        const sideEffect = await readRuntimeAuthRecoveryIntent({
          fixture,
          sessionId,
          serviceId: SERVICE_ID,
          profileId: ACTIVE_PROFILE_ID,
          groupId,
        });
        expect(sideEffect).toBeNull();
        await sleep(20);
        continue;
      }
      if (report.status === 200 && report.data.ok === true) {
        throw new Error(`Runtime-auth failure was accepted during shutdown without deferral: ${JSON.stringify(report.data)}`);
      }
      const sideEffect = await readRuntimeAuthRecoveryIntent({
        fixture,
        sessionId,
        serviceId: SERVICE_ID,
        profileId: ACTIVE_PROFILE_ID,
        groupId,
      });
      expect(sideEffect).toBeNull();
      await sleep(20);
    }

    // Either we captured the explicit in-band deferral, or the control endpoint
    // closed during shutdown. Both are acceptable evidence that recovery work was
    // not accepted normally during teardown.
    expect(deferred || endpointClosed).toBe(true);
  }, 360_000);

  // FAILURE CLASS: no-fresh-candidate usage-limit loop — when a real readable
  // group has no eligible fresh member, recovery must NOT storm the endpoint and
  // must NOT clear/recover the intent on a metadata-only local substep. This is
  // the semantic selector path for the Codex cmq27f6j80hshtmafd35nu936 live loop
  // where every member was exhausted, so hot-applying the same account was not
  // real progress.
  it('does not storm or recover when no fresh candidate is reachable for the exhausted account', async () => {
    const groupId = `no-candidate-${randomUUID()}`;
    const backupProfileId = 'no-candidate-backup';
    tokenServer = await startFakeTokenServer({
      respond: (_request: FakeTokenServerRequest) => TOKEN_RESPONSE('no-candidate'),
    });

    fixture = await withTemporaryEnv({
      HAPPIER_CONNECTED_SERVICES_DISABLE_CODEX_QUOTA_ENDPOINT: '1',
      HAPPIER_CONNECTED_SERVICES_RUNTIME_AUTH_RECOVERY_BASE_BACKOFF_MS: '250',
      HAPPIER_CONNECTED_SERVICES_RUNTIME_AUTH_RECOVERY_MAX_BACKOFF_MS: '500',
      HAPPIER_CONNECTED_SERVICES_RUNTIME_AUTH_RECOVERY_MAX_ATTEMPTS: '3',
      HAPPIER_CONNECTED_SERVICES_AUTH_GROUP_RESTART_SIGNAL_DELAY_MS: '0',
    }, async () => await startConnectedServicesCodexDaemon({
      testDir: run.testDir('provider-outcome-no-candidate'),
      testName: 'provider-outcome-no-candidate',
      tokenUrl: tokenServer!.tokenUrl,
      accessToken: 'no-candidate-initial',
      refreshToken: 'no-candidate-refresh-initial',
      idToken: 'no-candidate-id-initial',
      expiresAt: Date.now() + 60 * 60_000,
      resolveDaemonServerBaseUrl: async (serverBaseUrl) => {
        proxy = await startConnectedServiceRecoveryProxy({ targetBaseUrl: serverBaseUrl, serviceId: SERVICE_ID, groupId });
        return proxy.baseUrl;
      },
    }));

    await seedRecoveryGroup({
      fixture,
      groupId,
      extraMemberProfileIds: [backupProfileId],
    });

    const sessionId = await spawnConnectedCodexGroupSessionWhenEligible({
      fixture,
      sessionId: `no-candidate-session-${randomUUID()}`,
      groupId,
      profileId: ACTIVE_PROFILE_ID,
    });

    await storeFailedTurn(fixture, sessionId, 'codex');
    const resetAtMs = Date.now() + 120_000;
    const seededGroup = await fetchQualifiedConnectedAccountGroup({
      serverBaseUrl: fixture.serverBaseUrl,
      authToken: fixture.auth.token,
      legacyServiceId: SERVICE_ID,
      groupId,
    });
    const activeExhaustedGroup = await patchQualifiedConnectedAccountGroupMemberExhaustion({
      serverBaseUrl: fixture.serverBaseUrl,
      authToken: fixture.auth.token,
      group: seededGroup,
      expectedRuntimeStateRevision: seededGroup.runtimeStateRevision,
      connectedAccountId: ACTIVE_PROFILE_ID,
      quotaExhaustedUntilMs: resetAtMs,
    });
    await patchQualifiedConnectedAccountGroupMemberExhaustion({
      serverBaseUrl: fixture.serverBaseUrl,
      authToken: fixture.auth.token,
      group: activeExhaustedGroup,
      expectedRuntimeStateRevision: activeExhaustedGroup.runtimeStateRevision,
      connectedAccountId: backupProfileId,
      quotaExhaustedUntilMs: resetAtMs,
    });

    const report = await reportRuntimeAuthFailure({
      fixture,
      sessionId,
      switchesThisTurn: 0,
      classification: buildUsageLimitClassification({
        profileId: ACTIVE_PROFILE_ID,
        groupId,
        retryAfterMs: 30_000,
        resetsAtMs: resetAtMs,
      }),
    });
    expect(report.status).toBe(200);
    expect(report.data.ok).toBe(true);
    // Both accounts are used up. The answer depends on whether a usage reading has arrived yet; neither one switches.
    expect(report.data.result).toMatchObject({
      status: 'switch_attempted',
      result: { status: expect.stringMatching(/^(no_eligible_member|quota_proof_unavailable)$/u) },
    });

    const loadAfterReport = proxy?.groupLoadCount() ?? 0;

    // Over the wait window the recovery must not hammer the endpoint (no
    // immediate-retry storm) and must never write an active-profile switch to a
    // candidate that is exhausted.
    await sleep(2_000);
    const loadDelta = (proxy?.groupLoadCount() ?? 0) - loadAfterReport;
    // A bounded number of backoff-paced reloads is acceptable; a storm would be
    // dozens within 2s at 250ms backoff. Cap generously but well below a storm.
    expect(loadDelta).toBeLessThanOrEqual(12);
    expect(proxy?.activeAccountWriteCount()).toBe(0);

    // The recovery intent must NOT be cleared/recovered without a fresh candidate:
    // it stays in a waiting lifecycle state (or dead-letters to a durable exhausted
    // state on its bounded degraded budget) — never silently `cancelled`/recovered.
    const intent = await readRuntimeAuthRecoveryIntent({ fixture, sessionId, serviceId: SERVICE_ID, profileId: ACTIVE_PROFILE_ID, groupId });
    if (!intent) throw new Error('Expected a durable recovery intent when no candidate is reachable');
    expect(['waiting', 'checking', 'exhausted']).toContain(intent.status);
    expect(intent.status).not.toBe('cancelled');
  }, 360_000);
});

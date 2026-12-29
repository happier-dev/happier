import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1 as usageLimitActions } from '@happier-dev/protocol/actions/actionIds';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ConnectedAccountServiceKeyIngressSchema, SessionUsageLimitRecoveryV1Schema } from '@happier-dev/protocol';
import { createRecoveryIntentFileStore } from '../../../../apps/cli/src/daemon/connectedServices/recoveryScheduler/recoveryIntentFileStore';
import { buildRuntimeAuthRecoveryKey } from '../../../../apps/cli/src/daemon/connectedServices/runtimeAuth/runtimeAuthRecoveryKey';
import type { RuntimeAuthRecoveryIntent } from '../../../../apps/cli/src/daemon/connectedServices/runtimeAuth/RuntimeAuthRecoveryScheduler';

import {
  CLAUDE_CODE_E2E_OAUTH_SCOPE,
  CLAUDE_SUBSCRIPTION_SERVICE_ID,
  asRecord as record,
  createConnectedServiceProfile,
  readRuntimeAuthRecoveryIntent,
  readQualifiedConnectedServiceCredential,
  recoveryIntentPath,
  resolveQualifiedConnectedAccountServiceForLegacyServiceId,
  spawnConnectedClaudeSession,
  startConnectedServiceRecoveryTokenServer,
  type ConnectedServiceRecoveryTokenServer,
  type StartedConnectedServicesClaudeDaemonFixture,
} from '../../src/testkit/connectedServicesRecovery';
import { readFakeClaudeLogEvents as providerEvents } from '../../src/testkit/fakeClaude';
import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence';
import {
  decryptStoredSessionPayload,
  encryptStoredSessionPayload,
  openSessionForRead,
} from '../../../../apps/cli/src/session/transport/encryption/sessionEncryptionContext';
import { readEncryptedAccountWritePolicy, upsertEncryptedAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { startFinJourneyFixture, type FinJourneyFixture } from '../../src/testkit/finJourney';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchMessagesSince, fetchSessionV2 } from '../../src/testkit/sessions';
import { createUserScopedSocketCollector, type SocketCollector } from '../../src/testkit/socketClient';
import { createEncryptedRpcClient } from '../../src/testkit/syntheticAgent/rpcClient';
import { fetchJson } from '../../src/testkit/http';
import { enqueuePendingQueueV2, listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { repoRootDir } from '../../src/testkit/paths';
import { withWorkspaceSourceRuntime } from '../../src/testkit/process/tsxImportHook';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { runLoggedCommand } from '../../src/testkit/process/spawnProcess';
import { sleep, waitFor } from '../../src/testkit/timing';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SessionConnectedServiceAuthSwitchOptionsResultSchema, SessionConnectedServiceAuthSwitchRpcParamsSchema } from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import { SESSION_USAGE_LIMIT_WAITS_PATH_V1, SessionUsageLimitWaitPageV1Schema } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { callMachineRpc } from '../../../../apps/cli/src/session/transport/rpc/machineRpc';

// Real source daemon, relay, durable scheduler, Pending admission and Agent SDK.
// Only the Claude executable and OAuth service are boundary fixtures.
const run = createRunDirs({ runLabel: 'core' });
const providerAcceptTimeoutMs = 60_000;

describe('core e2e: Claude due usage-limit continuation', () => {
  let fixture: (StartedConnectedServicesClaudeDaemonFixture & Readonly<{
    credentials: NonNullable<ReturnType<typeof decodeStoredCredentials>>;
    machineKey: Uint8Array;
    contentRoot: Uint8Array;
  }>) | null = null;
  let journey: FinJourneyFixture | null = null;
  let tokenServer: ConnectedServiceRecoveryTokenServer | null = null;
  /** The five-hour limit the provider reports for the account; null answers that it can't be read. */
  let fiveHourLimit: Readonly<{ utilization: number; resets_at: string | null }> | null = null;
  let rpcSocket: SocketCollector | null = null;

  afterEach(async () => {
    rpcSocket?.close();
    rpcSocket = null;
    try {
      await journey?.stop();
    } finally {
      await tokenServer?.stop();
      fixture = null;
      journey = null;
      tokenServer = null;
      fiveHourLimit = null;
    }
  }, 60_000);

  async function startLimitedSession(options: { resumePromptMode?: 'standard' | 'custom' | 'off'; resetDelayMs?: number } = {}): Promise<{ sessionId: string; initialPrompt: string; runnerPid: number }> {
    const testDir = run.testDir(`claude-usage-limit-${randomUUID()}`);
    tokenServer = await startConnectedServiceRecoveryTokenServer({
      respond: ({ path }) => path === '/api/oauth/profile' ? { status: 200, body: {
        account: { uuid: 'acct-claude-usage-limit', email_address: 'claude-usage-limit@example.test', has_claude_max: true },
        organization: { uuid: 'org-claude-usage-limit', organization_type: 'claude_max', rate_limit_tier: 'default_claude_max_20x' },
      } } : path === '/api/oauth/usage' && fiveHourLimit ? { status: 200, body: { five_hour: fiveHourLimit } }
        : path === '/api/oauth/usage' || path.startsWith('/v1/models') ? { status: 503, body: {} } : ({ status: 200, body: {
        access_token: 'claude-usage-limit-access', refresh_token: 'claude-usage-limit-refresh',
        expires_in: 3600, token_type: 'Bearer', scope: CLAUDE_CODE_E2E_OAUTH_SCOPE,
      } }),
    });
    journey = await startFinJourneyFixture({
      testDir,
      serverEnv: {
        // These cases read the Session many times a second while they wait.
        HAPPIER_API_RATE_LIMITS_ENABLED: '0',
        HAPPIER_FEATURE_SESSIONS_USAGE_LIMIT_RECOVERY__ENABLED: '1',
        HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_GROUPS__ENABLED: '1',
        HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_FALLBACK__ENABLED: '1',
      },
    });
    const account = await journey.createAccount('claude', { enrollPqRecovery: true });
    const credentials = decodeStoredCredentials(account.uiCredentials);
    if (credentials?.encryption?.type !== 'dataKey' || !credentials.encryption.contentRoot) {
      throw new Error('Expected the enrolled Account content root');
    }
    const serverBaseUrl = journey.server.baseUrl;
    const token = account.auth.token;
    await upsertEncryptedAccountSettingsV2({
      baseUrl: serverBaseUrl,
      token,
      material: credentials.encryption,
      writePolicy: await readEncryptedAccountWritePolicy({ baseUrl: serverBaseUrl, token }),
      settings: {
        claudeUnifiedTerminalEnabled: false,
        claudeUnifiedTerminalHost: 'auto',
        claudeRemoteAgentSdkEnabled: true,
        claudeRemoteSettingSourcesV2: ['user', 'project', 'local'],
        usageLimitRecoverySettingsV1: {
          resumePromptMode: options.resumePromptMode ?? 'standard',
          customResumePrompt: 'Continue the interrupted Claude work carefully.',
        },
      },
    });
    const fakeClaudeLogPath = resolve(testDir, 'fake-claude.jsonl');
    const fakeClaudeScenario = 'usage-limit-once';
    const enrolled = await journey.enrollDaemon(account, {
      recoverMachineContentRoot: true,
      env: {
        HAPPIER_FEATURE_SESSIONS_USAGE_LIMIT_RECOVERY__ENABLED: '1',
        // The account asks its provider for tokens, profile, limits and models; none of these calls may leave the test.
        NODE_OPTIONS: `${withWorkspaceSourceRuntime(process.env).NODE_OPTIONS} --import ${pathToFileURL(
          resolve(repoRootDir(), 'packages/tests/src/fixtures/fake-claude-oauth-profile.mjs')).href}`,
        HAPPIER_CONNECTED_SERVICES_CLAUDE_SUBSCRIPTION_USAGE_URL: new URL('/api/oauth/usage', tokenServer.tokenUrl).href,
        HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeClaudeLogPath,
        HAPPIER_E2E_FAKE_CLAUDE_LOG_FULL_STDIN: '1',
        HAPPIER_E2E_FAKE_CLAUDE_REQUIRE_NATIVE_OAUTH: '1',
        HAPPIER_E2E_FAKE_CLAUDE_SCENARIO: fakeClaudeScenario,
        HAPPIER_E2E_FAKE_CLAUDE_RESET_DELAY_MS: String(options.resetDelayMs ?? 10000),
        HAPPIER_E2E_FAKE_CLAUDE_CONTINUATION_ACCEPT_SIGNAL: `${fakeClaudeLogPath}.accept`,
        HAPPIER_E2E_FAKE_CLAUDE_CONTINUATION_ACCEPT_TIMEOUT_MS: String(providerAcceptTimeoutMs),
        HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: '1',
        HAPPIER_CONNECTED_SERVICES_REFRESH_TICK_MS: '300000',
        HAPPIER_CONNECTED_SERVICES_AUTH_GROUP_RESTART_SIGNAL_DELAY_MS: '0',
        HAPPIER_CONNECTED_SERVICES_CLAUDE_SUBSCRIPTION_OAUTH_TOKEN_URL: tokenServer.tokenUrl,
        HAPPIER_CONNECTED_SERVICES_CLAUDE_SUBSCRIPTION_OAUTH_CLIENT_ID: 'happier-e2e-claude-client',
      },
    });
    fixture = {
      server: journey.server,
      serverBaseUrl,
      auth: account.auth,
      accountSecret: account.auth.accountSigningSeed,
      credentials,
      machineKey: credentials.encryption.machineKey,
      contentRoot: credentials.encryption.contentRoot,
      daemon: enrolled.daemon,
      daemonHomeDir: enrolled.homeDir,
      workspaceDir: enrolled.workspaceDir,
      serverId: enrolled.cliServerId,
      daemonPort: enrolled.daemon.state.httpPort,
      controlToken: enrolled.daemon.state.controlToken,
      fakeClaudeLogPath,
      fakeClaudeScenario,
    };
    await createConnectedServiceProfile({
      fixture, serviceId: CLAUDE_SUBSCRIPTION_SERVICE_ID, profileId: 'work',
      providerEmail: 'claude-usage-limit@example.test', idToken: null,
      accessToken: 'claude-usage-limit-access', refreshToken: 'claude-usage-limit-refresh',
      scope: CLAUDE_CODE_E2E_OAUTH_SCOPE, tokenType: 'Bearer',
      providerAccountId: 'acct-claude-usage-limit', providerOrganizationId: 'org-claude-usage-limit', expiresAt: Date.now() + 3600_000,
    });
    const sessionId = await spawnConnectedClaudeSession({ fixture, sessionId: randomUUID(), profileId: 'work' });
    const initialPrompt = `CLAUDE_INTERRUPTED_WORK_${randomUUID()}`;
    const initialLocalId = randomUUID();
    const { crypto } = await readSessionContent(sessionId);
    const initialAdmission = await enqueuePendingQueueV2({
      baseUrl: fixture.serverBaseUrl, token: fixture.auth.token, sessionId,
      localId: initialLocalId, messageRole: 'user', requestedAction: { v: 1, kind: 'send_now' },
      ciphertext: encryptStoredSessionPayload({ ...crypto, payload: {
        role: 'user', content: { type: 'text', text: initialPrompt }, localId: initialLocalId,
        meta: { source: 'ui', sentFrom: 'e2e' },
      } }),
    });
    expect(initialAdmission.status).toBe(200);
    let seen: unknown = null;
    await waitFor(async () => {
      const { session, metadata } = await readSessionContent(sessionId);
      const intent = await readIntent(sessionId);
      const projection = SessionUsageLimitRecoveryV1Schema.safeParse(metadata?.sessionUsageLimitRecoveryV1);
      seen = {
        turn: session.latestTurnStatus, issue: session.lastRuntimeIssue, active: session.active,
        intent: intent?.status, projection: projection.success,
      };
      return session.latestTurnStatus === 'failed' && session.lastRuntimeIssue?.source === 'usage_limit'
        && intent?.status === 'waiting' && projection.success
        && projection.data.runtimeAuthRecoveryAttemptId === intent.attemptId;
    }, { timeoutMs: 180_000, context: 'SDK failure reaches durable wait and failed canonical turn' }).catch(async (error: unknown) => {
      throw new Error(`Last seen: ${JSON.stringify(seen)}; faults=${JSON.stringify(await readFaultLog()).slice(-4000)}`, { cause: error });
    });
    const listed = await daemonControlPostJson<{ children?: Array<{ happySessionId?: string; pid?: number }> }>({
      port: fixture.daemonPort, path: '/list', controlToken: fixture.controlToken, body: {},
    });
    const child = listed.data.children?.find((item) => item.happySessionId === sessionId);
    if (typeof child?.pid !== 'number') throw new Error(`Missing healthy Claude runner: ${JSON.stringify(listed.data)}; faults=${JSON.stringify(await readFaultLog())}`);
    return { sessionId, initialPrompt, runnerPid: child.pid };
  }

  async function readIntent(sessionId: string) {
    if (!fixture) throw new Error('Missing Claude fixture');
    return readRuntimeAuthRecoveryIntent({
      fixture, sessionId, serviceId: CLAUDE_SUBSCRIPTION_SERVICE_ID, profileId: 'work', groupId: null,
    });
  }

  async function readSessionContent(sessionId: string) {
    if (!fixture) throw new Error('Missing Claude fixture');
    const session = await fetchSessionV2(fixture.serverBaseUrl, fixture.auth.token, sessionId);
    const { ownerMetadata, crypto } = await openSessionForRead({
      rawSession: session, accountEncryptionMode: 'e2ee', credentials: fixture.credentials,
    });
    if (crypto?.mode !== 'e2ee') throw new Error('Expected an open encrypted Claude Session');
    return { session, metadata: ownerMetadata, crypto };
  }

  async function readDaemonRecoveryLog(): Promise<string[]> {
    const logsDir = resolve(fixture!.daemonHomeDir, 'logs');
    const names = (await readdir(logsDir)).filter((name) => name.endsWith('.log'));
    const lines = (await Promise.all(names.map((name) => readFile(resolve(logsDir, name), 'utf8')))).flatMap((text) => text.split('\n'));
    return lines.filter((line) => /runtime_auth_recovery_|continuation_|usage_limit_|"?reason"?:/u.test(line))
      .slice(-60).map((line) => line.slice(0, 400));
  }

  async function readFaultLog(): Promise<string[]> {
    const logsDir = resolve(fixture!.daemonHomeDir, 'logs');
    const names = (await readdir(logsDir)).filter((name) => name.endsWith('.log'));
    return (await Promise.all(names.map(async (name) => (await readFile(resolve(logsDir, name), 'utf8')).split('\n')
      .filter((line) => /error|fail|refus|reject|unavailable|timed? ?out|exited/iu.test(line)).slice(-25)
      .map((line) => `${name}: ${line.slice(0, 300)}`)))).flat();
  }

  async function recoveryDiagnostics(sessionId: string): Promise<string> {
    const { session, metadata } = await readSessionContent(sessionId);
    const issue = session.lastRuntimeIssue;
    const intent = await readIntent(sessionId);
    const projection = SessionUsageLimitRecoveryV1Schema.safeParse(metadata?.sessionUsageLimitRecoveryV1);
    return JSON.stringify({
      latestTurnStatus: session.latestTurnStatus,
      projectedAttempt: projection.success ? projection.data.runtimeAuthRecoveryAttemptId ?? null : null,
      projectedNextCheckAtMs: projection.success ? projection.data.nextCheckAtMs : null,
      durableAttempt: intent?.attemptId ?? null,
      issueSource: issue?.source,
      issueHasReset: typeof issue?.usageLimit?.resetAtMs === 'number',
      projectedStatus: projection.success ? projection.data.status : null,
      durableStatus: intent?.status ?? null,
      durableHasRetry: typeof intent?.nextRetryAtMs === 'number',
      daemonRecoveryLog: await readDaemonRecoveryLog(),
    });
  }

  async function connectRpc(): Promise<SocketCollector> {
    if (!fixture) throw new Error('Missing Claude fixture');
    rpcSocket = createUserScopedSocketCollector(fixture.serverBaseUrl, fixture.auth.token);
    rpcSocket.connect();
    await waitFor(() => rpcSocket!.isConnected(), { timeoutMs: 20_000, context: 'recovery control transport connected' });
    return rpcSocket;
  }

  async function callRpc(method: string, sessionId: string, request: Readonly<Record<string, unknown>> = {}): Promise<unknown> {
    if (!fixture || !rpcSocket) throw new Error('Missing recovery RPC transport');
    const { crypto } = await readSessionContent(sessionId);
    const response = await createEncryptedRpcClient(rpcSocket, {
      encryptRaw: async (payload) => encryptStoredSessionPayload({ ...crypto, payload }),
      decryptRaw: async (value) => decryptStoredSessionPayload({ ...crypto, value }),
    }, 'session').call(`${sessionId}:${method}`, { ...request, sessionId }, 60_000);
    return response.ok ? response.result : response;
  }

  async function waitPastReset(sessionId: string): Promise<void> {
    const intent = await readIntent(sessionId);
    const resetAtMs = record(intent?.classification)?.resetsAtMs;
    if (typeof resetAtMs !== 'number') throw new Error(`Missing reset: ${JSON.stringify(intent)}`);
    await sleep(Math.max(0, resetAtMs - Date.now()));
  }

  async function runUsageLimitAction(
    sessionId: string,
    actionId: typeof usageLimitActions[keyof typeof usageLimitActions],
    input: Readonly<Record<string, unknown>>,
    label: string,
  ): Promise<unknown> {
    const current = fixture!;
    const testDir = dirname(current.fakeClaudeLogPath);
    const env = { ...process.env, CI: '1', HAPPIER_HOME_DIR: current.daemonHomeDir,
      HAPPIER_SERVER_URL: current.serverBaseUrl, HAPPIER_WEBAPP_URL: current.serverBaseUrl,
      HAPPIER_ACTIVE_SERVER_ID: current.serverId };
    const launch = await resolveCliTestLaunchSpec({ testDir, env }, { snapshotDir: resolve(testDir, 'cli-source'), preferSourceEntrypoint: true });
    const stdoutPath = resolve(testDir, `${label}.stdout.log`);
    await runLoggedCommand({ command: launch.command,
      args: [...launch.args, 'session', 'actions', 'execute', sessionId, actionId,
        '--input-json', JSON.stringify({ ...input, sessionId }), '--json'],
      cwd: launch.cwd ?? testDir, env: { ...env, ...launch.env }, stdoutPath,
      stderrPath: resolve(testDir, `${label}.stderr.log`), timeoutMs: providerAcceptTimeoutMs,
    }).catch(async (cause: unknown) => {
      throw new Error(`${label} was refused: ${await readFile(stdoutPath, 'utf8')}; recovery=${await recoveryDiagnostics(sessionId)}`, { cause });
    });
    return JSON.parse(await readFile(stdoutPath, 'utf8')) as unknown;
  }

  async function deferTimerPastManualObservation(sessionId: string): Promise<void> {
    const current = fixture!;
    const store = createRecoveryIntentFileStore<RuntimeAuthRecoveryIntent>(recoveryIntentPath(current));
    const waiting = await readIntent(sessionId);
    const fingerprint = record(waiting?.classification)?.failingAccessTokenFingerprint;
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId,
      serviceId: ConnectedAccountServiceKeyIngressSchema.parse(CLAUDE_SUBSCRIPTION_SERVICE_ID),
      profileId: 'work',
      groupId: null,
      failingAccessTokenFingerprint: typeof fingerprint === 'string' ? fingerprint : null,
    });
    await store.transact!(recoveryKey, ({ intent, effectClaimToken }) => {
      if (!intent || intent.status !== 'waiting' || effectClaimToken) throw new Error('Expected an unclaimed waiting recovery');
      // Exercise a due provider reset before the local scheduled wake, using the real durable owner.
      return { intent: { ...intent, nextRetryAtMs: Date.now() + providerAcceptTimeoutMs }, effectClaimToken, result: undefined };
    });
  }

  /** The Agent's prompt puts its own context before the person's text; the Session's title request only quotes it. */
  async function promptsEndingWith(text: string) {
    return (await providerEvents(fixture!.fakeClaudeLogPath)).filter((event) =>
      event.type === 'sdk_stdin' && typeof event.userText === 'string' && event.userText.trimEnd().endsWith(text));
  }

  async function expectContinued(sessionId: string, expectedProofRevision?: string): Promise<void> {
    const current = fixture!;
    try {
      await waitFor(async () => {
        const intent = await readIntent(sessionId);
        if (intent?.status === 'cancelled' || intent?.status === 'exhausted') {
          throw new Error('Due Claude recovery terminalized');
        }
        return intent?.status === 'resumed_awaiting_proof';
      }, { timeoutMs: 150_000, shouldRetryOnError: () => false, context: 'Pending continuation waits for provider outcome proof' });
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}; recovery=${await recoveryDiagnostics(sessionId)}`, { cause: error });
    }
    if (expectedProofRevision) {
      expect(await readIntent(sessionId)).toMatchObject({
        pendingTargetProfileId: 'work', pendingTargetCredentialRevision: expectedProofRevision,
      });
    }
    expect((await providerEvents(current.fakeClaudeLogPath)).filter((event) => event.type === 'sdk_continuation_accepted')).toHaveLength(0);
    await writeFile(`${current.fakeClaudeLogPath}.accept`, 'accept\n', 'utf8');
    try {
      await waitFor(async () => (await providerEvents(current.fakeClaudeLogPath)).some((event) => event.type === 'sdk_continuation_accepted'), {
        timeoutMs: providerAcceptTimeoutMs, context: 'due continuation accepted by Claude SDK boundary',
      });
    } catch (error) {
      const provider = (await providerEvents(current.fakeClaudeLogPath)).map(({ type, invocationId, mode, ts, userTextPreview }) =>
        ({ type, invocationId, mode, ts, text: typeof userTextPreview === 'string' ? userTextPreview.slice(0, 80) : undefined }));
      throw new Error(`${error instanceof Error ? error.message : String(error)}; recovery=${await recoveryDiagnostics(sessionId)}; provider=${JSON.stringify(provider)}; faults=${JSON.stringify(await readFaultLog())}`, { cause: error });
    }
    await expect.poll(async () => (await readIntent(sessionId))?.status, {
      timeout: 20_000,
      message: 'Accepted Claude continuation settles the durable wait',
    }).toBe('recovered');
    const recovered = await readIntent(sessionId);
    expect(recovered?.attemptId).toBeTruthy();
    if (expectedProofRevision) expect(recovered?.pendingTargetCredentialRevision).toBe(expectedProofRevision);
    try {
      await waitFor(async () => {
        const { session, metadata } = await readSessionContent(sessionId);
        const projection = SessionUsageLimitRecoveryV1Schema.safeParse(metadata?.sessionUsageLimitRecoveryV1);
        return session.latestTurnStatus === 'completed'
          && projection.success
          && projection.data.runtimeAuthRecoveryAttemptId === recovered?.attemptId
          && projection.data.status === 'paused'
          && projection.data.nextCheckAtMs === null;
      }, { timeoutMs: 20_000, context: 'signed Home settles the same completed Claude continuation' });
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}; recovery=${await recoveryDiagnostics(sessionId)}`, { cause: error });
    }
    const events = await providerEvents(current.fakeClaudeLogPath);
    const failure = events.find((event) => event.type === 'sdk_usage_limit');
    // The fake answers every prompt after the limit, also one from another conversation such as the Session's title.
    const rows = await fetchMessagesSince({ baseUrl: current.serverBaseUrl, token: current.auth.token, sessionId, afterSeq: 0 });
    const prompts = JSON.stringify({ messageIds: rows.map((row) => row.localId), sent: events.filter((event) => event.type === 'sdk_stdin' || event.type === 'sdk_continuation_accepted')
      .map(({ type, invocationId, sessionId: conversation, messageUuid, userTextPreview, ts }) => (
        { type, invocationId, conversation, messageUuid, text: typeof userTextPreview === 'string' ? userTextPreview.slice(0, 160) : null, ts })) });
    console.info(`[claude journey] prompts=${prompts}`);
    expect(events.filter((event) => event.type === 'sdk_continuation_accepted' && event.sessionId === failure?.sessionId), prompts)
      .toHaveLength(1);
    expect(rows.filter((row) => row.localId?.startsWith('connected-service-continuation:')), prompts).toHaveLength(1);
  }

  async function expectNoSyntheticAdmission(sessionId: string): Promise<void> {
    const current = fixture!;
    const query = { baseUrl: current.serverBaseUrl, token: current.auth.token, sessionId };
    const [messages, pending] = await Promise.all([
      fetchMessagesSince({ ...query, afterSeq: 0 }),
      listPendingQueueV2({ ...query, includeDiscarded: true }),
    ]);
    expect(messages.some((row) => row.localId?.startsWith('connected-service-continuation:'))).toBe(false);
    expect(pending.data.pending?.some((row) => row.localId.startsWith('connected-service-continuation:'))).toBe(false);
  }

  async function rotateQuotaAccountCredential() {
    const current = fixture!;
    const snapshotA = await readQualifiedConnectedServiceCredential({ fixture: current,
      serviceId: CLAUDE_SUBSCRIPTION_SERVICE_ID, profileId: 'work' });
    expect(snapshotA.revisionSemantics).toBe('revisioned');
    if (snapshotA.revisionSemantics !== 'revisioned') throw new Error('Expected a fenced V4 fixture credential');
    const revisionB = await createConnectedServiceProfile({
      fixture: current, serviceId: CLAUDE_SUBSCRIPTION_SERVICE_ID, profileId: 'work',
      expectedQualifiedCredentialRevision: snapshotA.credentialRevision,
      providerEmail: 'claude-usage-limit@example.test', providerAccountId: 'acct-claude-usage-limit',
      providerOrganizationId: 'org-claude-usage-limit', idToken: null,
      accessToken: 'claude-usage-limit-rotated-access', refreshToken: 'claude-usage-limit-rotated-refresh',
      scope: CLAUDE_CODE_E2E_OAUTH_SCOPE, tokenType: 'Bearer', expiresAt: Date.now() + 3600_000,
    });
    const snapshotB = await readQualifiedConnectedServiceCredential({ fixture: current,
      serviceId: CLAUDE_SUBSCRIPTION_SERVICE_ID, profileId: 'work' });
    expect(snapshotB.credentialRevision).toBe(revisionB);
    expect(revisionB).not.toBe(snapshotA.credentialRevision);
    if (typeof revisionB !== 'string') throw new Error('Missing rotated V4 revision');
    return { revisionA: snapshotA.credentialRevision, revisionB };
  }

  it('settles the exact due Claude attempt after the accepted provider turn', async () => {
    const { sessionId } = await startLimitedSession({ resetDelayMs: 30_000 });
    const waiting = await readIntent(sessionId);
    expect(waiting?.attemptId).toBeTruthy();
    await expectContinued(sessionId);
    expect((await readIntent(sessionId))?.attemptId).toBe(waiting?.attemptId);
  }, 360_000);

  it('continues the incumbent failed turn on revision A after the same quota account rotates to B', async () => {
    const { sessionId, initialPrompt, runnerPid } = await startLimitedSession({ resetDelayMs: 30_000 });
    const current = fixture!;
    const { revisionA, revisionB } = await rotateQuotaAccountCredential();
    expect(record((await readIntent(sessionId))?.classification)?.expectedCredentialRevision).toBe(revisionA);
    await expectContinued(sessionId, revisionA);
    expect((await readQualifiedConnectedServiceCredential({ fixture: current,
      serviceId: CLAUDE_SUBSCRIPTION_SERVICE_ID, profileId: 'work' })).credentialRevision).toBe(revisionB);
    expect(await promptsEndingWith(initialPrompt)).toHaveLength(1);
    process.kill(runnerPid, 0);
  }, 360_000);

  it('activates a fresh runner on rotated revision B and settles proof from that provider thread', async () => {
    const { sessionId, runnerPid } = await startLimitedSession({ resetDelayMs: 30_000 });
    const { revisionA, revisionB } = await rotateQuotaAccountCredential();
    expect(record((await readIntent(sessionId))?.classification)?.expectedCredentialRevision).toBe(revisionA);
    // These PIDs belong exclusively to this fixture; disappearance is not a user Stop.
    const sdkPids = (await providerEvents(fixture!.fakeClaudeLogPath))
      .filter((event) => event.type === 'invocation' && event.mode === 'sdk')
      .map((event) => event.pid).filter((pid): pid is number => typeof pid === 'number');
    process.kill(runnerPid, 'SIGKILL');
    for (const pid of sdkPids) {
      try { process.kill(pid, 'SIGKILL'); } catch { /* SDK child may exit with its parent. */ }
    }
    await waitFor(async () => {
      const listed = await daemonControlPostJson<{ children?: Array<{ happySessionId?: string }> }>({
        port: fixture!.daemonPort, path: '/list', controlToken: fixture!.controlToken, body: {},
      });
      return !listed.data.children?.some((child) => child.happySessionId === sessionId);
    }, { timeoutMs: 20_000, context: 'fixture runner disappearance reaches the daemon lifecycle owner before reset' });
    await expectContinued(sessionId, revisionB);
    const listed = await daemonControlPostJson<{ children?: Array<{ happySessionId?: string; pid?: number }> }>({
      port: fixture!.daemonPort, path: '/list', controlToken: fixture!.controlToken, body: {},
    });
    const resumed = listed.data.children?.find((child) => child.happySessionId === sessionId);
    expect(resumed).toMatchObject({ pid: expect.any(Number) });
    expect(resumed?.pid).not.toBe(runnerPid);
  }, 360_000);

  it('goes on after the reset while a blocked message of the person waits in the queue', async () => {
    const { sessionId, runnerPid } = await startLimitedSession({ resetDelayMs: 45_000 });
    const current = fixture!;
    const query = { baseUrl: current.serverBaseUrl, token: current.auth.token, sessionId };
    const text = `BLOCKED_WORK_${randomUUID()}`;
    const localId = randomUUID();
    const { crypto } = await readSessionContent(sessionId);
    // This runner belongs to the fixture. Paused, it cannot take the message before it is blocked.
    process.kill(runnerPid, 'SIGSTOP');
    try {
      expect((await enqueuePendingQueueV2({ ...query, localId, messageRole: 'user', requestedAction: { v: 1, kind: 'enqueue' },
        ciphertext: encryptStoredSessionPayload({ ...crypto, payload: {
          role: 'user', content: { type: 'text', text }, localId, meta: { source: 'ui', sentFrom: 'e2e' },
        } }) })).status).toBe(200);
      const blocked = await fetchJson<{ error?: string }>(`${query.baseUrl}/v2/sessions/${sessionId}/pending/${localId}/delivery/block`, {
        method: 'POST', headers: { Authorization: `Bearer ${query.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'session_input_target_unavailable' }),
      });
      expect(blocked.status, blocked.data?.error).toBe(200);
    } finally {
      process.kill(runnerPid, 'SIGCONT');
    }
    await expectContinued(sessionId);
    expect(await promptsEndingWith(text)).toHaveLength(0);
    expect((await listPendingQueueV2(query)).data.pending).toEqual([expect.objectContaining({ localId, status: 'queued' })]);
  }, 360_000);

  it.each(['waiting', 'stopped'] as const)('switches a single Claude account with older queued input while %s', async state => {
    const { sessionId } = await startLimitedSession({ resetDelayMs: 3600_000 });
    const current = fixture!;
    await createConnectedServiceProfile({
      fixture: current, serviceId: CLAUDE_SUBSCRIPTION_SERVICE_ID, profileId: 'replacement',
      providerEmail: 'claude-replacement@example.test', idToken: null,
      accessToken: 'claude-replacement-access', refreshToken: 'claude-replacement-refresh',
      scope: CLAUDE_CODE_E2E_OAUTH_SCOPE, tokenType: 'Bearer',
      providerAccountId: 'acct-claude-replacement', providerOrganizationId: 'org-claude-replacement', expiresAt: Date.now() + 3600_000,
    });
    const query = { baseUrl: current.serverBaseUrl, token: current.auth.token, sessionId };
    const readWait = async () => {
      const response = await fetchJson(`${query.baseUrl}${SESSION_USAGE_LIMIT_WAITS_PATH_V1}?sessionId=${encodeURIComponent(sessionId)}`, {
        headers: { authorization: `Bearer ${query.token}` },
      });
      expect(response.status).toBe(200);
      return SessionUsageLimitWaitPageV1Schema.parse(response.data).waits[0];
    };
    expect(await readWait()).toMatchObject({ status: 'armed' });
    const { crypto, metadata } = await readSessionContent(sessionId);
    const machineId = metadata?.machineId;
    if (typeof machineId !== 'string') throw new Error('The Claude Session has no Machine');
    const text = `Answer the Claude message already waiting ${randomUUID()}`;
    const localId = randomUUID();
    expect((await enqueuePendingQueueV2({ ...query, localId, messageRole: 'user', requestedAction: { v: 1, kind: 'enqueue' },
      ciphertext: encryptStoredSessionPayload({ ...crypto, payload: {
        role: 'user', content: { type: 'text', text }, localId, meta: { source: 'ui', sentFrom: 'e2e' },
      } }) })).status).toBe(200);
    expect((await listPendingQueueV2(query)).data.pending).toEqual([expect.objectContaining({ localId, status: 'queued' })]);
    if (state === 'stopped') {
      const stopped = await daemonControlPostJson({ port: current.daemonPort, controlToken: current.controlToken,
        path: '/stop-session', body: { sessionId } });
      expect(stopped.status).toBe(200);
      await waitFor(async () => (await readWait())?.status === 'cleared',
        { timeoutMs: providerAcceptTimeoutMs, context: 'foreground Stop releases the wait' });
    }
    const choices = SessionConnectedServiceAuthSwitchOptionsResultSchema.parse(await callMachineRpc({
      credentials: current.credentials, serverUrl: query.baseUrl, machineId,
      method: RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_OPTIONS,
      request: { sessionId }, timeoutMs: 30_000, authorization: { kind: 'session.read', sessionId },
    }));
    const serviceId = buildQualifiedPluginContributionKey(resolveQualifiedConnectedAccountServiceForLegacyServiceId(CLAUDE_SUBSCRIPTION_SERVICE_ID));
    const choice = choices.ok && choices.options.find(({ routing }) => {
      const binding = routing.bindings.bindingsByServiceId[serviceId];
      return binding?.source === 'connected' && binding.selection === 'profile' && binding.profileId === 'replacement';
    });
    if (!choice) throw new Error(`The replacement Claude account was not offered: ${JSON.stringify(choices)}`);
    const { selectedServiceId: _selectedServiceId, ...routing } = choice.routing;
    await writeFile(`${current.fakeClaudeLogPath}.accept`, 'accept');
    const switched = await daemonControlPostJson({ port: current.daemonPort, controlToken: current.controlToken,
      path: '/connected-service-auth/session/switch', timeoutMs: 90_000,
      body: SessionConnectedServiceAuthSwitchRpcParamsSchema.parse({ sessionId, ...routing }),
    });
    expect(switched.status, JSON.stringify(switched.data)).toBe(200);
    expect(switched.data).toMatchObject({ ok: true, result: { ok: true } });
    const continuation = 'Continue where you left off';
    const delivered = async () => (await providerEvents(current.fakeClaudeLogPath)).flatMap(event => {
      if (event.type !== 'sdk_stdin' || typeof event.userText !== 'string') return [];
      const prompt = event.userText.trimEnd();
      return [continuation, text].filter(message => prompt.endsWith(message));
    });
    if (state === 'stopped') {
      await expectNoSyntheticAdmission(sessionId);
      const sendQueued = await fetchJson(`${query.baseUrl}/v2/sessions/${encodeURIComponent(sessionId)}/pending/${encodeURIComponent(localId)}/action`, {
        method: 'PATCH',
        headers: { authorization: `Bearer ${query.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ requestedAction: { v: 1, kind: 'send_now' }, resumeWhenAvailable: true }),
      });
      expect(sendQueued.status, JSON.stringify(sendQueued.data)).toBe(200);
    }
    await waitFor(async () => (await delivered()).length > 0,
      { timeoutMs: providerAcceptTimeoutMs, context: 'Claude receives the first message after switching' })
      .catch(async (cause: unknown) => {
        throw new Error(`No Claude input after the switch; switch=${JSON.stringify(switched.data)}; recovery=${await recoveryDiagnostics(sessionId)}; faults=${JSON.stringify(await readFaultLog()).slice(-4000)}`, { cause });
      });
    expect((await delivered())[0]).toBe(state === 'waiting' ? continuation : text);
    await waitFor(async () => (await delivered()).includes(text) && (await readSessionContent(sessionId)).session.latestTurnStatus === 'completed',
      { timeoutMs: providerAcceptTimeoutMs, context: 'Claude answers the queued user message' });
    expect(await delivered()).toEqual(state === 'waiting' ? [continuation, text] : [text]);
    expect((await listPendingQueueV2(query)).data.pending ?? []).toEqual([]);
    expect(await readWait()).toMatchObject({ status: 'cleared', dueAtMs: null });
  }, 420_000);

  it('goes on once through public CLI Check now when the account is free again before its reset', async () => {
    fiveHourLimit = { utilization: 100, resets_at: new Date(Date.now() + 3600_000).toISOString() };
    const { sessionId, runnerPid } = await startLimitedSession({ resumePromptMode: 'off', resetDelayMs: 3600_000 });
    await connectRpc();
    const live = record(await callRpc(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CHECK_NOW, sessionId));
    expect(live, JSON.stringify({ live, recovery: await recoveryDiagnostics(sessionId) })).toMatchObject({ ok: true, status: 'waiting' });
    expect((await readIntent(sessionId))?.resumePromptMode).toBe('off');
    expect((await readIntent(sessionId))?.status).toBe('waiting');
    await expectNoSyntheticAdmission(sessionId);
    const { session: activeSession, metadata: activeMetadata } = await readSessionContent(sessionId);
    expect(activeSession.active).toBe(true);
    expect(SessionUsageLimitRecoveryV1Schema.parse(activeMetadata?.sessionUsageLimitRecoveryV1).runtimeAuthRecoveryAttemptId)
      .toBe((await readIntent(sessionId))?.attemptId);
    fiveHourLimit = { utilization: 0, resets_at: null };
    // The public action routes an active daemon-owned Check now through MachineRPC admission.
    const checks = await Promise.all([
      runUsageLimitAction(sessionId, usageLimitActions.checkNow, { resumePromptMode: 'custom' }, 'manual-first'),
      runUsageLimitAction(sessionId, usageLimitActions.checkNow, { resumePromptMode: 'custom' }, 'manual-second'),
    ]);
    for (const check of checks) expect(check).toMatchObject({ ok: true, data: { result: { ok: true, status: 'waiting' } } });
    await expectContinued(sessionId);
    expect((await providerEvents(fixture!.fakeClaudeLogPath)).some((event) => event.type === 'sdk_stdin'
      && typeof event.userTextPreview === 'string'
      && event.userTextPreview.includes('Continue the interrupted Claude work carefully.'))).toBe(true);
    process.kill(runnerPid, 0);
  }, 360_000);

  it.each([
    { action: 'Resume', waitAgain: false },
    { action: 'Wait and resume', waitAgain: true },
  ])('delivers the continuation after foreground Stop and $action', async ({ waitAgain }) => {
    fiveHourLimit = { utilization: 100, resets_at: new Date(Date.now() + 3600_000).toISOString() };
    const { sessionId } = await startLimitedSession({ resetDelayMs: 3600_000 });
    const current = fixture!;
    const query = { baseUrl: current.serverBaseUrl, token: current.auth.token, sessionId };
    await connectRpc();
    expect((await callRpc('abort', sessionId)) ?? null).toBeNull();

    const { metadata } = await readSessionContent(sessionId);
    const { issueFingerprint, armedAtMs, runtimeAuthRecoveryAttemptId } =
      SessionUsageLimitRecoveryV1Schema.parse(metadata?.sessionUsageLimitRecoveryV1);
    if (waitAgain) {
      const cancelled = await runUsageLimitAction(sessionId, usageLimitActions.waitResumeCancel,
        { issueFingerprint, armedAtMs, runtimeAuthRecoveryAttemptId }, 'cancel-wait');
      expect(cancelled).toMatchObject({ ok: true, data: { result: { ok: true, status: 'cancelled' } } });
      expect((await readIntent(sessionId))?.status).toBe('cancelled');
    }
    await expectNoSyntheticAdmission(sessionId);

    fiveHourLimit = { utilization: 0, resets_at: null };
    const resume = await runUsageLimitAction(sessionId, waitAgain ? usageLimitActions.waitResumeEnable : usageLimitActions.checkNow,
      { issueFingerprint, resumePromptMode: 'standard' }, 'resume-after-stop');
    expect(resume).toMatchObject({ ok: true, data: { result: { ok: true, status: 'waiting' } } });

    // A discarded continuation is a terminal result even before Claude could receive the prompt.
    await waitFor(async () => {
      const queued = (await listPendingQueueV2({ ...query, includeDiscarded: true })).data.pending ?? [];
      expect(queued.filter(row => row.localId.startsWith('connected-service-continuation:') && row.status === 'discarded'),
        'a person’s Resume must reach Claude instead of being discarded').toEqual([]);
      return (await providerEvents(current.fakeClaudeLogPath)).some(event => event.type === 'sdk_stdin'
        && typeof event.userText === 'string' && event.userText.includes('Continue where you left off'));
    }, { timeoutMs: providerAcceptTimeoutMs, failFast: true, context: 'the explicitly resumed continuation is delivered' });
    await expectContinued(sessionId);
    expect((await readIntent(sessionId))?.attemptId).toBe(runtimeAuthRecoveryAttemptId);
  }, 360_000);

  it('admits fresh explicit instructions after reset without waking an obsolete continuation first', async () => {
    const { sessionId, runnerPid } = await startLimitedSession({ resetDelayMs: 30_000 });
    const current = fixture!;
    await deferTimerPastManualObservation(sessionId);
    await waitPastReset(sessionId);
    await connectRpc();
    const text = `NEWER_EXPLICIT_WORK_${randomUUID()}`;
    const localId = randomUUID();
    const sent = await callRpc(SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND, sessionId, {
      text, localId, meta: { source: 'ui' },
    });
    expect(sent).toMatchObject({ ok: true });
    await waitFor(async () => (await promptsEndingWith(text)).length > 0, {
      timeoutMs: providerAcceptTimeoutMs, context: 'fresh explicit instructions reach the provider once',
    });
    await writeFile(`${current.fakeClaudeLogPath}.accept`, 'accept');
    await waitFor(async () => (await fetchSessionV2(current.serverBaseUrl, current.auth.token, sessionId)).latestTurnStatus === 'completed', {
      timeoutMs: providerAcceptTimeoutMs, context: 'explicit instructions settle normally',
    });
    expect(await promptsEndingWith(text)).toHaveLength(1);
    await expectNoSyntheticAdmission(sessionId);
    process.kill(runnerPid, 0);
  }, 360_000);
});

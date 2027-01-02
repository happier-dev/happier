import { MACHINE_RESOURCES_ACTION_IDS } from '@happier-dev/protocol/actions/specs/machineResourcesActionIdsV1';
import { MachineResourcesPolicyGetResultV1Schema, MachineResourcesPolicyMutationResultV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { SessionGuardStateV1StoredSchema } from '@happier-dev/protocol/machines/guard/sessionGuardStateV1';
import { SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { replaceTestDaemonWithoutStoppingSessions } from '../../src/testkit/daemon/daemon';
import { WorkflowRunStartResultV1Schema, WorkflowRunGetResultV1Schema, WorkflowInvocationListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { connectUiPersonActionClient, readUiBundledClaudeDeclaration } from '@happier-tests/ui-action-client';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  EXECUTION_RUN_GET_ACTION_ID_V1,
  EXECUTION_RUN_START_ACTION_ID_V1,
  EXECUTION_RUN_STOP_ACTION_ID_V1,
  EXECUTION_RUN_WAIT_ACTION_ID_V1,
  SESSION_MESSAGE_SEND_ACTION_ID_V1,
  SESSION_STOP_ACTION_ID_V1,
  SESSION_TURN_CANCEL_ACTION_ID_V1,
  SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1 as usageLimitActions,
  type ActionId,
} from '@happier-dev/protocol/actions/actionIds';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ConnectedAccountServiceKeyIngressSchema, SessionUsageLimitRecoveryV1Schema } from '@happier-dev/protocol';

import {
  CLAUDE_CODE_E2E_OAUTH_SCOPE,
  CLAUDE_SUBSCRIPTION_SERVICE_ID,
  asRecord as record,
  createConnectedServiceProfile,
  createQualifiedConnectedAccountGroup,
  readRuntimeAuthRecoveryIntent,
  readQualifiedConnectedServiceCredential,
  resolveQualifiedConnectedAccountServiceForLegacyServiceId,
  spawnConnectedClaudeSession,
  startConnectedServiceRecoveryTokenServer,
  type ConnectedServiceRecoveryTokenServer,
  type StartedConnectedServicesClaudeDaemonFixture,
} from '../../src/testkit/connectedServicesRecovery';
import { fakeClaudeFixturePath, readFakeClaudeLogEvents as providerEvents } from '../../src/testkit/fakeClaude';
import { withEnvOverrides } from '../../src/testkit/env';
import { reloadConfiguration } from '../../../../apps/cli/src/configuration';
import { readRetainedExecutionRunRecord } from '../../../../apps/cli/src/daemon/executionRunRegistry.testkit';
import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence';
import {
  decryptStoredSessionPayload,
  encryptStoredSessionPayload,
  openSessionForRead,
} from '../../../../apps/cli/src/session/transport/encryption/sessionEncryptionContext';
import {
  GENERIC_CONTINUATION_RESUME_PROMPT,
  USAGE_LIMIT_CONTINUATION_RESUME_PROMPT,
} from '../../../../apps/cli/src/daemon/connectedServices/continuation/continuationResumePrompt';
import { readEncryptedAccountWritePolicy, upsertEncryptedAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { startFinJourneyFixture, type FinJourneyFixture } from '../../src/testkit/finJourney';
import { readDaemonDiagnostics } from '../../src/testkit/daemon/daemon';
import { describeNewerHomeRefusals } from '../../src/testkit/httpRequestRecordingProxy';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchMessagesSince, fetchSessionV2 } from '../../src/testkit/sessions';
import { createUserScopedSocketCollector, type SocketCollector } from '../../src/testkit/socketClient';
import { createEncryptedRpcClient } from '../../src/testkit/syntheticAgent/rpcClient';
import { fetchJson } from '../../src/testkit/http';
import { enqueuePendingQueueV2, listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { repoRootDir } from '../../src/testkit/paths';
import { initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';
import { withWorkspaceSourceRuntime } from '../../src/testkit/process/tsxImportHook';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { runLoggedCommand } from '../../src/testkit/process/spawnProcess';
import { sleep, waitFor } from '../../src/testkit/timing';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SessionConnectedServiceAuthSwitchOptionsResultSchema, SessionConnectedServiceAuthSwitchRpcParamsSchema } from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import { SESSION_USAGE_LIMIT_WAITS_PATH_V1, SessionUsageLimitWaitPageV1Schema } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { callMachineRpc } from '../../../../apps/cli/src/session/transport/rpc/machineRpc';
import { createRecoveryIntentFileStore } from '../../../../apps/cli/src/daemon/connectedServices/recoveryScheduler/recoveryIntentFileStore';
import { connectedServiceRecoveryScopeKey } from '../../../../apps/cli/src/daemon/connectedServices/runtimeRegistry/target';

// Real source daemon, relay, durable scheduler, Pending admission and Agent SDK.
// Only the Claude executable and OAuth service are boundary fixtures.
const run = createRunDirs({ runLabel: 'core' });
const providerAcceptTimeoutMs = 60_000;
const limitPromptPrefix = 'CLAUDE_INTERRUPTED_WORK_';
const poolId = 'claude-usage-limit-pool';

describe('core e2e: Claude due usage-limit continuation', () => {
  let fixture: (StartedConnectedServicesClaudeDaemonFixture & Readonly<{
    credentials: NonNullable<ReturnType<typeof decodeStoredCredentials>>;
    machineKey: Uint8Array;
    contentRoot: Uint8Array;
  }>) | null = null;
  let journey: FinJourneyFixture | null = null;
  /** One Home for the file: each case brings its own Account and computer. Only a case that changes how the Home answers, or cuts it off, starts its own. */
  let sharedHome: FinJourneyFixture | null = null;
  let tokenServer: ConnectedServiceRecoveryTokenServer | null = null;
  let newerHomeReplacement: Awaited<ReturnType<typeof replaceService>> | undefined;
  /** The five-hour limit the provider reports for the account; null answers that it can't be read. */
  let fiveHourLimit: Readonly<{ utilization: number; resets_at: string | null }> | null = null;
  let rpcSocket: SocketCollector | null = null;

  afterEach(async () => {
    rpcSocket?.close();
    rpcSocket = null;
    try {
      try { await newerHomeReplacement?.stop(); } finally {
        if (journey && journey === sharedHome) await journey.stopDaemons();
        else await journey?.stop();
      }
    } finally {
      newerHomeReplacement = undefined;
      await tokenServer?.stop();
      fixture = null;
      journey = null;
      tokenServer = null;
      fiveHourLimit = null;
    }
  }, 60_000);

  afterAll(async () => { await sharedHome?.stop(); }, 60_000);

  type LimitFixtureOptions = { oneAccountPool?: boolean; exhaustPool?: true; resumePromptMode?: 'standard' | 'custom' | 'off'; resetDelayMs?: number; workflow?: boolean; interruptibleHome?: boolean; newerHome?: boolean };
  async function prepareLimitedDaemon(options: LimitFixtureOptions) {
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
    let simulateNewerHome: boolean | 'socket-ack' = false;
    const creationCases = [
      ['organizationPlacement'],
      ['launchWitness'],
      ['organizationPlacement', 'launchWitness'],
    ] as const;
    let creationCase: typeof creationCases[number] | undefined;
    const observedCreations: Array<{ sessionId: unknown; added: string[]; created: unknown }> = [];
    const ownHome = options.newerHome === true || options.interruptibleHome === true;
    journey = (ownHome ? null : sharedHome) ?? await startFinJourneyFixture({
      interruptibleHome: options.interruptibleHome,
      testDir,
      ...(options.newerHome ? { requestObservation: {
        simulateNewerHome: () => simulateNewerHome,
        captureUpgradedMessages: true,
        rewriteResponseBody: {
          when: ({ method, path }) => creationCase !== undefined && method === 'POST' && path === '/v1/sessions',
          rewrite: (_request, body) => {
            const answer = record(JSON.parse(body));
            if (!answer?.session) return body;
            const added: string[] = [];
            for (const key of creationCase ?? []) {
              const section = record(answer[key]);
              if (section) {
                section.zzNewField = true;
                added.push(key);
              }
            }
            observedCreations.push({ sessionId: record(answer.session)?.id, added, created: answer.created });
            return JSON.stringify(answer);
          },
        },
      } } : {}),
      serverEnv: {
        // These cases read the Session many times a second while they wait.
        HAPPIER_API_RATE_LIMITS_ENABLED: '0',
        HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
        HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
        HAPPIER_FEATURE_SESSIONS_USAGE_LIMIT_RECOVERY__ENABLED: '1',
        HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_GROUPS__ENABLED: '1',
        HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_FALLBACK__ENABLED: '1',
      },
    });
    if (!ownHome) sharedHome = journey;
    const account = await journey.createAccount(`claude-${randomUUID().slice(0, 8)}`, { enrollPqRecovery: true });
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
        // The fake provides one refusal and one continuation signal for the whole account.
        codingPromptBehaviorV1: { v: 1, sessionTitleUpdates: 'disabled' },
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
    const daemonEnv = {
      HAPPIER_FEATURE_SESSIONS_USAGE_LIMIT_RECOVERY__ENABLED: '1',
      // The account asks its provider for tokens, profile, limits and models; none of these calls may leave the test.
      NODE_OPTIONS: `${withWorkspaceSourceRuntime(process.env).NODE_OPTIONS} --import ${pathToFileURL(
        resolve(repoRootDir(), 'packages/tests/src/fixtures/fake-claude-oauth-profile.mjs')).href}`,
      HAPPIER_CONNECTED_SERVICES_CLAUDE_SUBSCRIPTION_USAGE_URL: new URL('/api/oauth/usage', tokenServer.tokenUrl).href,
      HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeClaudeLogPath,
      HAPPIER_E2E_FAKE_CLAUDE_LOG_FULL_STDIN: '1',
      HAPPIER_E2E_FAKE_CLAUDE_REQUIRE_NATIVE_OAUTH: '1',
      HAPPIER_E2E_FAKE_CLAUDE_SCENARIO: fakeClaudeScenario,
      ...(options.newerHome || options.oneAccountPool ? { HAPPIER_E2E_FAKE_CLAUDE_LIMIT_PROMPT_PREFIX: limitPromptPrefix } : {}),
      HAPPIER_E2E_FAKE_CLAUDE_RESET_DELAY_MS: String(options.resetDelayMs ?? 10000),
      HAPPIER_E2E_FAKE_CLAUDE_CONTINUATION_ACCEPT_SIGNAL: `${fakeClaudeLogPath}.accept`,
      HAPPIER_E2E_FAKE_CLAUDE_CONTINUATION_ACCEPT_TIMEOUT_MS: String(providerAcceptTimeoutMs),
      HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: '1',
      HAPPIER_CONNECTED_SERVICES_REFRESH_TICK_MS: '300000',
      HAPPIER_CONNECTED_SERVICES_AUTH_GROUP_RESTART_SIGNAL_DELAY_MS: '0',
      HAPPIER_CONNECTED_SERVICES_CLAUDE_SUBSCRIPTION_OAUTH_TOKEN_URL: tokenServer.tokenUrl,
      HAPPIER_CONNECTED_SERVICES_CLAUDE_SUBSCRIPTION_OAUTH_CLIENT_ID: 'happier-e2e-claude-client',
      ...(options.workflow ? { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' } : {}),
    };
    const enrolled = await journey.enrollDaemon(account, { recoverMachineContentRoot: true, env: daemonEnv });
    // Keep checkpoints inside the Session workspace instead of capturing the entire test checkout.
    await initGitRepo({ repoDir: enrolled.workspaceDir });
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
    const groupId = options.oneAccountPool ? poolId : undefined;
    if (groupId) {
      await createQualifiedConnectedAccountGroup({
        serverBaseUrl, authToken: token, legacyServiceId: CLAUDE_SUBSCRIPTION_SERVICE_ID, groupId,
        activeConnectedAccountId: 'work', memberConnectedAccountIds: ['work'], preTurnProbeMode: 'never',
      });
    }
    const enrolledFixture = fixture;
    const spawnLimitedSession = (target = enrolledFixture) =>
      spawnConnectedClaudeSession({ fixture: target, sessionId: randomUUID(), profileId: 'work', groupId });
    if (options.newerHome) {
      // Only the two named sections are changed in these birth receipts.
      for (const sections of creationCases) {
        const before = observedCreations.length;
        creationCase = sections;
        const id = await spawnLimitedSession();
        creationCase = undefined;
        expect(observedCreations.slice(before), sections.join(' + ')).toEqual([
          { sessionId: id, added: [...sections], created: true },
        ]);
        const listed = await daemonControlPostJson<{ children?: Array<{ happySessionId?: string }> }>({
          port: enrolledFixture.daemonPort, path: '/list', controlToken: enrolledFixture.controlToken, body: {},
        });
        expect(listed.data.children?.filter(child => child.happySessionId === id), sections.join(' + ')).toHaveLength(1);
      }
      console.info('Newer Home creation: original Session ID and one start in each of 3 cases');
    }
    return { testDir, account, home: journey, enrolled, daemonEnv, fakeClaudeLogPath, spawnLimitedSession,
      enableNewerHome: (mode: true | 'socket-ack') => { simulateNewerHome = mode; } };
  }

  async function startLimitedSession(options: LimitFixtureOptions = {}): Promise<{ sessionId: string; initialPrompt: string; runnerPid: number; prepared: DetachedLimitFixture }> {
    const prepared = await prepareLimitedDaemon(options);
    if (!fixture) throw new Error('Missing enrolled daemon');
    if (options.newerHome) {
      prepared.enableNewerHome('socket-ack');
      newerHomeReplacement = await replaceService(prepared, 'graceful stop', { keepProviderProofPending: true });
      fixture = { ...fixture, daemon: newerHomeReplacement, daemonPort: newerHomeReplacement.state.httpPort,
        controlToken: newerHomeReplacement.state.controlToken };
      expect(newerHomeReplacement.state.pid).not.toBe(prepared.enrolled.daemon.state.pid);
      expect(prepared.home.requestProxy?.upgradedMessages().some(packet =>
        /^43\d+\[/.test(packet) && packet.includes('"zzNewField":true')
        && packet.includes('"v":1') && packet.includes('"result":"success"') && packet.includes('"revision":')),
      'Fixture delivered an augmented readiness acknowledgement to the replacement computer').toBe(true);
      console.info('Newer Home: restarted computer ready with additive socket acknowledgements');
    }
    const sessionId = await prepared.spawnLimitedSession(fixture);
    if (options.newerHome) {
      const execute = await prepared.account.executeFromEnrolledCli(prepared.enrolled);
      const machineId = prepared.enrolled.target.machineId;
      await exerciseNewerHomeSession(sessionId, (actionId, input) => execute(actionId, input, {
        externalActionTarget: { kind: 'machine', machineId,
          project: { machineId, directory: prepared.enrolled.workspaceDir } },
      }), () => {
        expect(prepared.home.requestProxy?.upgradedMessages().some(packet =>
          /^43\d+\[/.test(packet) && packet.includes('"zzNewField":true')),
        'Fixture delivered an augmented socket acknowledgement before the first reply').toBe(true);
        prepared.enableNewerHome(true);
      });
    }
    if (options.oneAccountPool) {
      const siblingSessionId = await prepared.spawnLimitedSession(fixture);
      await connectRpc();
      for (const id of [sessionId, siblingSessionId]) {
        const text = `Start a conversation on the same account ${randomUUID()}`;
        expect(await callRpc(SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND, id, {
          text, localId: randomUUID(), meta: { source: 'ui' },
        })).toMatchObject({ ok: true });
        await waitFor(async () => (await promptsEndingWith(text)).length === 1
          && (await readSessionContent(id)).session.latestTurnStatus === 'completed',
        { timeoutMs: providerAcceptTimeoutMs, context: 'Claude answers on the shared pool before the refusal' });
      }
    }
    if (options.oneAccountPool && options.exhaustPool) {
      fiveHourLimit = { utilization: 100, resets_at: new Date(Date.now() + (options.resetDelayMs ?? 70_000)).toISOString() };
    }
    const initialPrompt = `${limitPromptPrefix}${randomUUID()}`;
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
      const intent = await readIntent(sessionId, options.oneAccountPool ? poolId : null);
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
    return { sessionId, initialPrompt, runnerPid: child.pid, prepared };
  }

  async function exerciseNewerHomeSession(
    sessionId: string,
    execute: Awaited<ReturnType<Awaited<ReturnType<FinJourneyFixture['createAccount']>>['executeFromEnrolledCli']>>,
    afterFirstReply: () => void,
  ): Promise<void> {
    async function sendAndReadReply(message: string) {
      const before = (await fetchMessagesSince({
        baseUrl: fixture!.serverBaseUrl, token: fixture!.auth.token, sessionId, afterSeq: 0,
      })).at(-1)?.seq ?? 0;
      const localId = randomUUID();
      const send = await execute(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
        sessionId, message, localId, reply: 'none', requestedAction: { v: 1, kind: 'send_now' },
      });
      if (!send.ok) throw new Error(`Session send refused (${send.errorCode})`);
      let submitted = false;
      let reply = false;
      let turnStatus: Awaited<ReturnType<typeof readSessionContent>>['session']['latestTurnStatus'] = null;
      await waitFor(async () => {
        const rows = await fetchMessagesSince({ baseUrl: fixture!.serverBaseUrl, token: fixture!.auth.token, sessionId, afterSeq: before });
        const prompt = rows.find(row => row.localId === localId);
        submitted = prompt !== undefined;
        reply = prompt !== undefined && rows.some(row => row.seq > prompt.seq && row.messageRole === 'agent');
        turnStatus = (await readSessionContent(sessionId)).session.latestTurnStatus;
        return reply && turnStatus === 'completed';
      }, { timeoutMs: 120_000, context: `Session received a reply to "${message}"` }).catch(async (cause: unknown) => {
        const [prompts, issue] = await Promise.all([
          promptsEndingWith(message).catch(() => []),
          readSessionContent(sessionId).then(({ session }) => session.lastRuntimeIssue).catch(() => null),
        ]);
        const reason = issue && { code: issue.code, source: issue.source, phase: issue.failureCause?.phase };
        throw new Error(`Session reply wait failed (submitted=${submitted}, providerReceivedPrompt=${prompts.length > 0}, reply=${reply}, turnStatus=${turnStatus}, issue=${JSON.stringify(reason)})`, { cause });
      });
    }
    await sendAndReadReply('Answer in the newly created Session');
    console.info('Newer Home: first reply after restarting the computer');
    afterFirstReply();
    const stop = await execute(SESSION_STOP_ACTION_ID_V1, { sessionId });
    if (!stop.ok) throw new Error(`Session stop refused (${stop.errorCode})`);
    await waitFor(async () => !(await readSessionContent(sessionId)).session.active,
      { timeoutMs: 60_000, context: 'Session is inactive before waking by message' });
    console.info('Newer Home: idle');
    await sendAndReadReply('Wake the inactive Session and answer');
    console.info('Newer Home: wake and reply');

    const firstInputId = randomUUID();
    const started = await execute(EXECUTION_RUN_START_ACTION_ID_V1, {
      sessionId, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      modelSelection: null, connectedServices: null, permissionMode: 'read_only',
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
      localInputId: firstInputId, instructions: 'Reply from the background Run.',
    });
    if (!started.ok) throw new Error(`Run start refused (${started.errorCode})`);
    const runId = record(started.result)?.runId;
    if (typeof runId !== 'string') throw new Error('Run start answer is missing runId');
    console.info('Newer Home: Run start');
    const address = { sessionId, runId };
    async function readRunReply(localInputId: string) {
      const read = await execute(EXECUTION_RUN_GET_ACTION_ID_V1, { ...address, waitForInputId: localInputId });
      if (!read.ok) throw new Error(`Run input wait refused: ${JSON.stringify(read)}`);
      expect(read.result).toMatchObject({
        run: { runId, status: 'running', inputTurns: { last: { state: 'completed', inputIds: [localInputId] } } },
      });
    }
    await readRunReply(firstInputId);
    const localInputId = randomUUID();
    const sent = await execute(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
      sessionId, message: 'Answer the second Run input.', localId: localInputId, reply: 'none',
      recipient: { kind: 'execution_run', runId }, requestedAction: { v: 1, kind: 'send_now' },
    });
    if (!sent.ok) throw new Error(`Run send refused (${sent.errorCode})`);
    await readRunReply(localInputId);
    console.info('Newer Home: Run send and input wait');
    const stopped = await execute(EXECUTION_RUN_STOP_ACTION_ID_V1, address);
    if (!stopped.ok) throw new Error(`Run stop refused (${stopped.errorCode})`);
    const waited = await execute(EXECUTION_RUN_WAIT_ACTION_ID_V1, { ...address, condition: 'terminal', timeoutSeconds: 30 });
    if (!waited.ok) throw new Error(`Run terminal wait refused (${waited.errorCode})`);
    expect(waited.result).toMatchObject({ ok: true, status: 'cancelled' });
    console.info('Newer Home: Run stop and terminal wait');
  }

  async function readIntent(sessionId: string, groupId: string | null = null) {
    if (!fixture) throw new Error('Missing Claude fixture');
    return readRuntimeAuthRecoveryIntent({
      fixture, sessionId, serviceId: CLAUDE_SUBSCRIPTION_SERVICE_ID, profileId: 'work', groupId,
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

  async function recoveryDiagnostics(sessionId: string, groupId: string | null = null): Promise<string> {
    const { session, metadata } = await readSessionContent(sessionId);
    const issue = session.lastRuntimeIssue;
    const intent = await readIntent(sessionId, groupId);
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

  async function waitPastReset(sessionId: string, groupId: string | null = null): Promise<void> {
    const intent = await readIntent(sessionId, groupId);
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

  /** The Agent's prompt puts its own context before the person's text; the Session's title request only quotes it. */
  async function promptsEndingWith(...messages: string[]) {
    return (await providerEvents(fixture!.fakeClaudeLogPath)).flatMap(event => {
      if (event.type !== 'sdk_stdin' || typeof event.userText !== 'string') return [];
      const prompt = event.userText.trimEnd();
      return messages.filter(message => prompt.endsWith(message));
    });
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

  it('settles the exact due Claude attempt after the accepted provider turn on a newer Home', async () => {
    const collectRefusals = async () => {
      if (!fixture) return [];
      const logDir = resolve(fixture.daemonHomeDir, 'logs');
      const [logs, names] = await Promise.all([readDaemonDiagnostics(fixture.daemon), readdir(logDir).catch(() => [])]);
      const runnerLogs = await Promise.all(names.filter(name => name.endsWith('.log'))
        .map(name => readFile(resolve(logDir, name), 'utf8').catch(() => '')));
      return [...new Set([...Object.values(logs), ...runnerLogs]
        .flatMap(log => log === null ? [] : describeNewerHomeRefusals(log)))];
    };
    try {
      const { sessionId } = await startLimitedSession({ resetDelayMs: 30_000, newerHome: true });
      const waiting = await readIntent(sessionId);
      expect(waiting?.attemptId).toBeTruthy();
      console.info('Newer Home: usage-limit wait');
      await expectContinued(sessionId);
      expect((await readIntent(sessionId))?.attemptId).toBe(waiting?.attemptId);
      console.info('Newer Home: usage-limit resume');
      expect(await collectRefusals(), 'Background service refused newer Home answers').toEqual([]);
      expect(journey?.requestProxy?.upgradedMessages().some(packet => packet.includes('"zzNewField":true')),
        'Fixture delivered an augmented WebSocket update over the Home proxy').toBe(true);
    } catch (cause) {
      const refusals = await collectRefusals();
      if (refusals.length) throw new Error(`Background service refused newer Home answers:\n${refusals.join('\n')}`, { cause });
      throw cause;
    }
  }, 600_000);

  it.each(['at reset', 'after a service restart', 'when Check now finds room'] as const)(
    'continues a Claude limit wait %s after the idle Guard stops its runner', async (when) => {
      const resetDelayMs = when === 'when Check now finds room' ? 3600_000 : 150_000;
      const { sessionId, initialPrompt, prepared } = await startLimitedSession({ resetDelayMs });
      const waiting = await readHomeWait(sessionId);
      if (waiting?.status !== 'armed' || waiting.dueAtMs === null) throw new Error('Expected an armed limit wait');
      const before = (await readSessionContent(sessionId)).session.latestTurnId;
      const [getPolicy, setPolicy] = MACHINE_RESOURCES_ACTION_IDS;
      await withPersonSessionAction(async (ui) => {
        const execute = signedMachineAction(prepared, ui);
        const machineId = prepared.enrolled.target.machineId;
        const policy = MachineResourcesPolicyGetResultV1Schema.parse(await execute(getPolicy, { machineId }));
        if (policy.status !== 'ready') throw new Error('Idle Guard policy unavailable');
        const saved = await execute(setPolicy, {
          machineId, expectedRevision: policy.revision,
          patch: { guard: { idleSessions: { enabled: true, afterMs: 60_000, warnBeforeMs: 0 } } },
        });
        expect(MachineResourcesPolicyMutationResultV1Schema.parse(saved).status).toBe('applied');
      });
      await waitFor(async () => {
        const { session, metadata } = await readSessionContent(sessionId);
        return !session.active && SessionGuardStateV1StoredSchema.safeParse(metadata?.sessionGuardStateV1).data?.kind === 'stopped';
      }, { timeoutMs: Math.min(waiting.dueAtMs - Date.now(), 125_000), context: 'the idle Guard retires the limited runner before reset' });
      expect(await readHomeWait(sessionId)).toMatchObject({ status: 'armed', dueAtMs: waiting.dueAtMs });
      expect((await readSessionContent(sessionId)).session.latestTurnId).toBe(before);
      if (when === 'after a service restart') {
        const current = fixture!;
        newerHomeReplacement = await replaceService(prepared, 'graceful stop', { keepProviderProofPending: true });
        fixture = { ...current, daemon: newerHomeReplacement, daemonPort: newerHomeReplacement.state.httpPort,
          controlToken: newerHomeReplacement.state.controlToken };
        expect(Date.now()).toBeLessThan(waiting.dueAtMs);
        expect(await readHomeWait(sessionId)).toMatchObject({ status: 'armed', dueAtMs: waiting.dueAtMs });
      }
      let readyAtMs = waiting.dueAtMs;
      if (when === 'when Check now finds room') {
        expect(Date.now()).toBeLessThan(readyAtMs);
        fiveHourLimit = { utilization: 0, resets_at: null };
        readyAtMs = Date.now();
        const check = await runUsageLimitAction(sessionId, usageLimitActions.checkNow, {}, 'idle-quota-available');
        expect(check).toMatchObject({ ok: true, data: { result: { ok: true } } });
      }
      await expectContinued(sessionId);
      expectExactlyOneContinuation(await providerEvents(fixture!.fakeClaudeLogPath), initialPrompt, readyAtMs);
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

  async function readHomeWait(sessionId: string) {
    const current = fixture!;
    const response = await fetchJson(`${current.serverBaseUrl}${SESSION_USAGE_LIMIT_WAITS_PATH_V1}?sessionId=${encodeURIComponent(sessionId)}`, {
      headers: { authorization: `Bearer ${current.auth.token}` },
    });
    expect(response.status).toBe(200);
    return SessionUsageLimitWaitPageV1Schema.parse(response.data).waits[0];
  }

  // Queued messages can have context appended. A title request only quotes the text.
  async function deliveredMessages(...messages: string[]) {
    return (await providerEvents(fixture!.fakeClaudeLogPath)).flatMap(event =>
      event.type === 'sdk_stdin' && typeof event.userText === 'string'
        ? event.userText.split('\n').map(line => line.trim()).filter(line => messages.includes(line))
        : []);
  }

  async function withPersonSessionAction(
    run: (ui: Awaited<ReturnType<typeof connectUiPersonActionClient>>,
      target: Parameters<Awaited<ReturnType<typeof connectUiPersonActionClient>>['executeConfirmed']>[2]) => Promise<void>,
  ) {
    const current = fixture!;
    if (!journey) throw new Error('Session has no Home');
    const ui = await connectUiPersonActionClient({ serverUrl: journey.actionServerApiUrl, accountSecret: current.accountSecret });
    try {
      await run(ui, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: ui.serverId, serverIdentityId: journey.serverId, actionRequestId: randomUUID(),
      });
    } finally { await ui.close(); }
  }

  it.each([false, true])('drains queued input when App Stop ends a running Claude retry (pool=%s)', async (oneAccountPool) => {
    const groupId = oneAccountPool ? poolId : null;
    const { sessionId } = await startLimitedSession({ resetDelayMs: 30_000, oneAccountPool });
    const current = fixture!;
    const query = { baseUrl: current.serverBaseUrl, token: current.auth.token, sessionId };
    const refusal = (await readSessionContent(sessionId)).session.latestTurnId;
    expect(await readHomeWait(sessionId)).toMatchObject({ status: 'armed', dueAtMs: expect.any(Number) });
    const messages = ['first', 'second'].map(label => ({
      localId: randomUUID(), text: `Queued during a direct Claude limit ${label} ${randomUUID()}`,
    }));
    const texts = messages.map(({ text }) => text);
    const { crypto } = await readSessionContent(sessionId);
    for (const { localId, text } of messages) {
      expect((await enqueuePendingQueueV2({
        ...query, localId, messageRole: 'user', requestedAction: { v: 1, kind: 'enqueue' },
        ciphertext: encryptStoredSessionPayload({ ...crypto, payload: {
          role: 'user', content: { type: 'text', text }, localId, meta: { source: 'ui', sentFrom: 'e2e' },
        } }),
      })).status).toBe(200);
    }
    const ids = new Set<string>(messages.map(({ localId }) => localId));
    const queue = async () => ((await listPendingQueueV2(query)).data.pending ?? [])
      .filter(row => ids.has(row.localId))
      .map(({ localId, status }) => ({ localId, status }));
    expect(await queue()).toEqual(messages.map(({ localId }) => ({ localId, status: 'queued' })));

    fiveHourLimit = { utilization: 30, resets_at: null };
    await waitPastReset(sessionId, groupId);
    let retryTurnId: string | null = null;
    await waitFor(async () => {
      const session = (await readSessionContent(sessionId)).session;
      if (typeof session.latestTurnId !== 'string' || !session.latestTurnId || session.latestTurnId === refusal
        || session.latestTurnStatus !== 'in_progress') return false;
      if ((await readIntent(sessionId, groupId))?.status !== 'resumed_awaiting_proof'
        || (await deliveredMessages(USAGE_LIMIT_CONTINUATION_RESUME_PROMPT, GENERIC_CONTINUATION_RESUME_PROMPT)).length !== 1) return false;
      retryTurnId = session.latestTurnId;
      return true;
    }, { timeoutMs: providerAcceptTimeoutMs, context: 'Claude has received the retry and is holding its reply' });
    expect((await providerEvents(current.fakeClaudeLogPath)).filter(event => event.type === 'sdk_continuation_accepted')).toEqual([]);
    expect(await deliveredMessages(...texts)).toEqual([]);

    await withPersonSessionAction(async (ui, target) => {
      expect(await ui.executeConfirmed(SESSION_TURN_CANCEL_ACTION_ID_V1, { sessionId }, target)).toMatchObject({ ok: true });
    });
    await waitFor(async () => {
      const response = await fetchJson(`${query.baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/turns`, {
        headers: { authorization: `Bearer ${query.token}` },
      });
      expect(response.status).toBe(200);
      const turn = SessionTurnsProjectionV1Schema.parse(response.data).turns.find(row => row.turnId === retryTurnId);
      const wait = await readHomeWait(sessionId);
      return turn?.status === 'cancelled' && wait?.status === 'cleared' && wait.dueAtMs === null;
    }, { timeoutMs: 5_000, context: 'Home commits App Stop and clears the usage-limit wait' });
    expect((await readIntent(sessionId, groupId))?.status).toBe('cancelled');

    await writeFile(`${current.fakeClaudeLogPath}.accept`, 'accept');
    await waitFor(async () => (await deliveredMessages(...texts)).length >= messages.length
      && (await readSessionContent(sessionId)).session.latestTurnStatus === 'completed',
    { timeoutMs: providerAcceptTimeoutMs, context: 'Home releases both queued messages after Stop of a running retry' }).catch(async cause => {
      throw new Error(JSON.stringify({
        delivered: await deliveredMessages(...texts), pending: await queue(), wait: await readHomeWait(sessionId),
      }), { cause });
    });
    expect(await deliveredMessages(...texts)).toEqual(texts);
    expect(await queue()).toEqual([]);
    expect(await readHomeWait(sessionId)).toMatchObject({ status: 'cleared', dueAtMs: null });
  }, 360_000);

  it.each([
    { scenario: 'pool and service restart without Stop', oneAccountPool: true, stops: false, restart: true },
    { scenario: 'pool and terminal Stop', oneAccountPool: true, stops: true, restart: false },
    { scenario: 'pool and terminal Stop before service restart', oneAccountPool: true, stops: true, restart: true },
    { scenario: 'single account and terminal Stop', oneAccountPool: false, stops: true, restart: false },
  ])('drains ordered Claude input after $scenario', async ({ oneAccountPool, stops, restart }) => {
    const groupId = oneAccountPool ? poolId : null;
    const { sessionId, prepared } = await startLimitedSession({
      oneAccountPool, resetDelayMs: restart ? 120_000 : 70_000, ...(oneAccountPool ? { exhaustPool: true } : {}),
    });
    if (oneAccountPool) {
      await expect.poll(() => readIntent(sessionId, poolId), {
        timeout: 20_000,
      }).toMatchObject({ status: 'waiting', lastError: 'no_eligible_member' });
    }
    const current = fixture!;
    const query = { baseUrl: current.serverBaseUrl, token: current.auth.token, sessionId };
    const wait = await readHomeWait(sessionId);
    if (wait?.status !== 'armed' || typeof wait.dueAtMs !== 'number') {
      throw new Error(`Expected a scheduled Home wait, got ${JSON.stringify(wait)}`);
    }
    const dueAtMs = wait.dueAtMs;
    expect(dueAtMs).toBeGreaterThan(Date.now());
    const messages = ['first', 'second'].map(label => `Pool queue ${label} ${randomUUID()}`);
    const { crypto } = await readSessionContent(sessionId);
    const queue = async (text: string, localId: string) => {
      expect((await enqueuePendingQueueV2({ ...query, localId, messageRole: 'user',
        requestedAction: { v: 1, kind: 'enqueue' }, ciphertext: encryptStoredSessionPayload({ ...crypto, payload: {
          role: 'user', content: { type: 'text', text }, localId, meta: { source: 'ui', sentFrom: 'e2e' },
        } }),
      })).status).toBe(200);
    };
    const refusal = (await readSessionContent(sessionId)).session.latestTurnId;
    const firstId = randomUUID();
    let secondId: string | undefined;
    const queued = async () => ((await listPendingQueueV2(query)).data.pending ?? [])
      .filter(row => row.localId === firstId || row.localId === secondId)
      .map(({ localId, status }) => ({ localId, status }));
    await queue(messages[0]!, firstId);
    expect(await queued()).toEqual([{ localId: firstId, status: 'queued' }]);
    expect(await deliveredMessages(...messages)).toEqual([]);
    if (stops) {
      expect(await prepared.account.execute(SESSION_TURN_CANCEL_ACTION_ID_V1, { sessionId })).toMatchObject({ ok: true });
      await waitFor(async () => {
        const { session } = await readSessionContent(sessionId);
        const shownWait = await readHomeWait(sessionId);
        return session.latestTurnId === refusal && session.latestTurnStatus === 'cancelled'
          && shownWait?.status === 'cleared' && shownWait.dueAtMs === null;
      }, { timeoutMs: 5_000, context: 'Home cancels the exact refusal and clears the wait before any new Send' }).catch(async cause => {
        throw new Error(`Stop left recovery open: wait=${JSON.stringify(await readHomeWait(sessionId))}; recovery=${await recoveryDiagnostics(sessionId, groupId)}`, { cause });
      });
      expect((await readIntent(sessionId, groupId))?.status).toBe('cancelled');
      expect(Date.now()).toBeLessThan(dueAtMs);
    } else {
      secondId = randomUUID();
      await queue(messages[1]!, secondId);
    }
    if (restart) {
      newerHomeReplacement = await replaceService(prepared, 'graceful stop', { keepProviderProofPending: true });
      fixture = { ...current, daemon: newerHomeReplacement, daemonPort: newerHomeReplacement.state.httpPort,
        controlToken: newerHomeReplacement.state.controlToken };
      expect(await readHomeWait(sessionId), await recoveryDiagnostics(sessionId, groupId)).toMatchObject(stops
        ? { status: 'cleared', dueAtMs: null } : { status: 'armed', dueAtMs: expect.any(Number) });
    }
    fiveHourLimit = { utilization: 30, resets_at: null };
    await sleep(Math.max(0, dueAtMs - Date.now()));
    if (stops) {
      await writeFile(`${current.fakeClaudeLogPath}.accept`, 'accept');
      await expectNoSyntheticAdmission(sessionId);
      expect(await queued()).toEqual([{ localId: firstId, status: 'queued' }]);
      expect(await deliveredMessages(...messages)).toEqual([]);
      await withPersonSessionAction(async ui => {
        const send = await ui.submitSessionMessage(sessionId, messages[1]!);
        expect(send).toMatchObject({ type: 'success', localId: expect.any(String) });
        secondId = send.localId;
      });
    } else {
      await waitFor(async () => {
        const { session } = await readSessionContent(sessionId);
        return session.latestTurnId !== refusal && session.latestTurnStatus === 'in_progress'
          && (await deliveredMessages(USAGE_LIMIT_CONTINUATION_RESUME_PROMPT, GENERIC_CONTINUATION_RESUME_PROMPT)).length === 1;
      }, { timeoutMs: providerAcceptTimeoutMs, context: 'Claude receives the pool retry before replying' }).catch(async cause => {
        const events = await providerEvents(current.fakeClaudeLogPath);
        const prompts = events.filter(event => event.type === 'sdk_stdin')
          .map(({ userTextPreview }) => userTextPreview);
        throw new Error(`Pool retry: ${await recoveryDiagnostics(sessionId, groupId)}; prompts=${JSON.stringify(prompts)}`, { cause });
      });
      expect(await readHomeWait(sessionId)).toMatchObject({ status: 'armed', dueAtMs });
      expect(await deliveredMessages(...messages)).toEqual([]);
      await writeFile(`${current.fakeClaudeLogPath}.accept`, 'accept');
      await waitFor(async () => (await providerEvents(current.fakeClaudeLogPath)).some(event => event.type === 'sdk_continuation_accepted'),
        { timeoutMs: providerAcceptTimeoutMs, context: 'Claude accepts the pool retry' });
    }
    await waitFor(async () => (await deliveredMessages(...messages)).length >= messages.length
      && (await readSessionContent(sessionId)).session.latestTurnStatus === 'completed'
      && (await queued()).length === 0,
    { timeoutMs: providerAcceptTimeoutMs, context: 'Claude completes both waiting messages and Home removes them from Pending' }).catch(async (cause: unknown) => {
      throw new Error(`Pool queue held; Pending=${JSON.stringify(await queued())}; delivered=${JSON.stringify(await deliveredMessages(...messages))}; Home wait=${JSON.stringify(await readHomeWait(sessionId))}; recovery=${await recoveryDiagnostics(sessionId, groupId)}`, { cause });
    });
    expect(await deliveredMessages(...messages)).toEqual(messages);
    expect(await readHomeWait(sessionId)).toMatchObject({ status: 'cleared', dueAtMs: null });
  }, 600_000);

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
    expect(await readHomeWait(sessionId)).toMatchObject({ status: 'armed' });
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
      await waitFor(async () => (await readHomeWait(sessionId))?.status === 'cleared',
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
    const continuation = GENERIC_CONTINUATION_RESUME_PROMPT;
    const delivered = () => promptsEndingWith(continuation, text);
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
    // Home settles the delivered row shortly after the answer.
    await waitFor(async () => ((await listPendingQueueV2(query)).data.pending ?? []).length === 0,
      { timeoutMs: providerAcceptTimeoutMs, context: 'the answered queue is empty' });
    expect(await readHomeWait(sessionId)).toMatchObject({ status: 'cleared', dueAtMs: null });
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

  it('ends the failed turn and clears its usage limit on foreground Stop', async () => {
    const { sessionId } = await startLimitedSession({ resetDelayMs: 3600_000 });
    await connectRpc();
    expect((await callRpc('abort', sessionId)) ?? null).toBeNull();
    await expect.poll(async () => (await readSessionContent(sessionId)).session, {
      timeout: providerAcceptTimeoutMs,
    }).toMatchObject({ latestTurnStatus: 'cancelled', lastRuntimeIssue: null });
    await expectNoSyntheticAdmission(sessionId);
  }, 360_000);

  it('delivers the interrupted turn on Wait and resume after Cancel wait', async () => {
    fiveHourLimit = { utilization: 100, resets_at: new Date(Date.now() + 3600_000).toISOString() };
    const { sessionId } = await startLimitedSession({ resetDelayMs: 3600_000 });
    const current = fixture!;
    const query = { baseUrl: current.serverBaseUrl, token: current.auth.token, sessionId };
    const { metadata } = await readSessionContent(sessionId);
    const { issueFingerprint, armedAtMs, runtimeAuthRecoveryAttemptId } =
      SessionUsageLimitRecoveryV1Schema.parse(metadata?.sessionUsageLimitRecoveryV1);
    const cancelled = await runUsageLimitAction(sessionId, usageLimitActions.waitResumeCancel,
      { issueFingerprint, armedAtMs, runtimeAuthRecoveryAttemptId }, 'cancel-wait');
    expect(cancelled).toMatchObject({ ok: true, data: { result: { ok: true, status: 'cancelled' } } });
    expect((await readIntent(sessionId))?.status).toBe('cancelled');
    await expectNoSyntheticAdmission(sessionId);

    fiveHourLimit = { utilization: 0, resets_at: null };
    const resume = await runUsageLimitAction(sessionId, usageLimitActions.waitResumeEnable,
      { issueFingerprint, resumePromptMode: 'standard' }, 'resume-after-cancel');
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

  it('Cancel wait keeps the ordered queue quiet through the reset until Resume now', async () => {
    fiveHourLimit = { utilization: 100, resets_at: new Date(Date.now() + 3600_000).toISOString() };
    const { sessionId } = await startLimitedSession({ resetDelayMs: 45_000 });
    const current = fixture!;
    const query = { baseUrl: current.serverBaseUrl, token: current.auth.token, sessionId };
    const { metadata, crypto } = await readSessionContent(sessionId);
    const { issueFingerprint, armedAtMs, runtimeAuthRecoveryAttemptId, nextCheckAtMs } =
      SessionUsageLimitRecoveryV1Schema.parse(metadata?.sessionUsageLimitRecoveryV1);
    if (typeof nextCheckAtMs !== 'number') throw new Error('Expected a scheduled check');
    const messages = [randomUUID(), randomUUID()].map(localId => ({ localId, text: `QUEUED_WORK_${localId}` }));
    for (const { localId, text } of messages) {
      expect((await enqueuePendingQueueV2({ ...query, localId, messageRole: 'user', requestedAction: { v: 1, kind: 'enqueue' },
        ciphertext: encryptStoredSessionPayload({ ...crypto, payload: {
          role: 'user', content: { type: 'text', text }, localId, meta: { source: 'ui', sentFrom: 'e2e' },
        } }),
      })).status).toBe(200);
    }
    const queue = async () => (await listPendingQueueV2({ ...query, includeDiscarded: true })).data.pending
      ?.map(({ localId, status }) => ({ localId, status }));
    const expectedQueue = messages.map(({ localId }) => ({ localId, status: 'queued' }));
    const queuedPrompts = () => promptsEndingWith(...messages.map(({ text }) => text));
    expect(await queue()).toEqual(expectedQueue);
    expect(await queuedPrompts()).toEqual([]);
    expect(Date.now()).toBeLessThan(nextCheckAtMs);

    const cancelled = await runUsageLimitAction(sessionId, usageLimitActions.waitResumeCancel,
      { issueFingerprint, armedAtMs, runtimeAuthRecoveryAttemptId }, 'cancel-wait-with-queue');
    expect(cancelled).toMatchObject({ ok: true, data: { result: { ok: true, status: 'cancelled' } } });
    await waitFor(async () => {
      expect(await queuedPrompts(), 'Cancel wait must not submit queued input to Claude').toEqual([]);
      expect(await queue(), 'Cancel wait must preserve both pending rows in order').toEqual(expectedQueue);
      return Date.now() >= nextCheckAtMs;
    }, { timeoutMs: 60_000, failFast: true, context: 'the ordered queue stays held through the cancelled check' });
    await expectNoSyntheticAdmission(sessionId);
    expect((await readIntent(sessionId))?.status).toBe('cancelled');

    fiveHourLimit = { utilization: 0, resets_at: null };
    await writeFile(`${current.fakeClaudeLogPath}.accept`, 'accept');
    const resumed = await runUsageLimitAction(sessionId, usageLimitActions.waitResumeEnable,
      { issueFingerprint, resumePromptMode: 'standard' }, 'resume-now-after-cancel');
    expect(resumed).toMatchObject({ ok: true, data: { result: { ok: true, status: 'waiting' } } });
    await waitFor(async () => (await queuedPrompts()).length >= messages.length,
      { timeoutMs: providerAcceptTimeoutMs, context: 'Claude receives the queued messages after Resume now' })
      .catch(async (cause: unknown) => {
        throw new Error(`Queued delivery did not resume; recovery=${await recoveryDiagnostics(sessionId)}; queue=${JSON.stringify(await queue())}`, { cause });
      });
    expect(await queuedPrompts()).toEqual(messages.map(({ text }) => text));
  }, 360_000);

  it('delivers fresh instructions sent after reset once the interrupted turn continues', async () => {
    const { sessionId, runnerPid } = await startLimitedSession({ resetDelayMs: 30_000 });
    const current = fixture!;
    await waitPastReset(sessionId);
    await connectRpc();
    const text = `NEWER_EXPLICIT_WORK_${randomUUID()}`;
    const localId = randomUUID();
    const sent = await callRpc(SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND, sessionId, {
      text, localId, meta: { source: 'ui' },
    });
    expect(sent).toMatchObject({ ok: true });
    await writeFile(`${current.fakeClaudeLogPath}.accept`, 'accept');
    await waitFor(async () => (await promptsEndingWith(text)).length > 0
      && (await fetchSessionV2(current.serverBaseUrl, current.auth.token, sessionId)).latestTurnStatus === 'completed', {
      timeoutMs: providerAcceptTimeoutMs, context: 'Claude answers the instructions sent after reset',
    });
    const continuation = USAGE_LIMIT_CONTINUATION_RESUME_PROMPT;
    expect(await promptsEndingWith(continuation, text)).toEqual([continuation, text]);
    expect((await readIntent(sessionId))?.status).toBe('recovered');
    process.kill(runnerPid, 0);
  }, 360_000);
  type Replacement = 'graceful stop' | 'SIGKILL';
  type DetachedLimitFixture = Awaited<ReturnType<typeof prepareLimitedDaemon>>;
  async function replaceService({ testDir, home, enrolled, daemonEnv, fakeClaudeLogPath }: DetachedLimitFixture, stop: Replacement,
    options: Readonly<{ offline?: true; original?: typeof enrolled.daemon; keepProviderProofPending?: true }> = {}) {
    return await replaceTestDaemonWithoutStoppingSessions({
      testDir: resolve(testDir, options.original ? 'second-replacement' : 'replacement'), happyHomeDir: enrolled.homeDir,
      originalDaemon: options.original ?? enrolled.daemon, requireMachineControlReady: !options.offline,
      acceptStartupLocalControl: options.offline,
      ...(stop === 'graceful stop' ? { shutdown: 'graceful' } : {}),
      afterOriginalDaemonExit: () => {
        if (options.offline) home.homeConnection?.interrupt();
        if (!options.keepProviderProofPending) return writeFile(fakeClaudeLogPath + '.accept', '');
      },
      env: {
        ...process.env, CI: '1', HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath(), HAPPIER_CLAUDE_CONFIG_DIR: resolve(enrolled.homeDir, '.claude'),
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1', HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
        ...daemonEnv, HAPPIER_HOME_DIR: enrolled.homeDir, HAPPIER_SERVER_URL: home.server.baseUrl,
        HAPPIER_WEBAPP_URL: home.server.baseUrl,
      },
    });
  }

  function signedMachineAction({ enrolled, home }: DetachedLimitFixture, ui: Awaited<ReturnType<typeof connectUiPersonActionClient>>) {
    return async (actionId: ActionId, input: unknown, client = ui) => {
      const result = await client.executeConfirmed(actionId, input, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: client.serverId, serverIdentityId: home.serverId, actionRequestId: randomUUID(),
        externalActionTarget: { kind: 'machine', machineId: enrolled.target.machineId,
          project: { machineId: enrolled.target.machineId, directory: enrolled.workspaceDir } },
      });
      if (!result.ok) throw new Error(actionId + ' refused: ' + result.errorCode);
      return result.result;
    };
  }

  function expectExactlyOneContinuation(native: Awaited<ReturnType<typeof providerEvents>>, interruptedInput: string, resetAtMs: number) {
    const limits = native.filter(event => event.type === 'sdk_usage_limit');
    const continuations = native.filter(event => event.type === 'sdk_continuation_accepted');
    expect(limits).toHaveLength(1);
    expect(continuations).toHaveLength(1);
    const [limit] = limits;
    const [continuation] = continuations;
    expect(continuation?.invocationId).not.toBe(limit?.invocationId);
    expect(Number(continuation?.ts)).toBeGreaterThanOrEqual(resetAtMs);
    const sentTo = (event: (typeof native)[number] | undefined) =>
      native.filter(input => input.type === 'sdk_stdin' && input.hasUserText === true && input.invocationId === event?.invocationId);
    expect(sentTo(limit)).toEqual([expect.objectContaining({ userText: expect.stringContaining(interruptedInput) })]);
    // The provider may already own the interrupted message. Resuming that conversation sends the
    // configured prompt into its original vendor Session. A fresh conversation must replay the captured text.
    const expected = continuation?.sessionId === limit?.sessionId ? 'Continue where you left off' : interruptedInput;
    expect(sentTo(continuation)).toEqual([expect.objectContaining({ userText: expect.stringContaining(expected) })]);
  }

  it.each(['graceful stop', 'SIGKILL'] as const)('restores a detached Workflow child after %s before the provider reset', async (stop) => {
    const prepared = await prepareLimitedDaemon({ resetDelayMs: 120_000, workflow: true });
    const { account, home, enrolled, fakeClaudeLogPath } = prepared;
    const ui = await connectUiPersonActionClient({ serverUrl: home.actionServerApiUrl, accountSecret: account.auth.accountSigningSeed });
    const act = signedMachineAction(prepared, ui);
    let replacement: Awaited<ReturnType<typeof replaceService>> | undefined;
    try {
      const claude = await readUiBundledClaudeDeclaration();
      const interruptedInput = 'CLAUDE_INTERRUPTED_WORK_' + randomUUID();
      const started = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', {
        runId: randomUUID(), inputs: {}, executionTarget: { kind: 'detached_run' },
        source: { kind: 'inline', definition: { version: 1, inputs: [], defaults: {
          agentTarget: { kind: 'agent', identity: claude.identity },
          permissionMode: 'read-only', conversation: { kind: 'fresh' },
          connectedServices: { v: 2, bindingsByServiceId: {
            [ConnectedAccountServiceKeyIngressSchema.parse(CLAUDE_SUBSCRIPTION_SERVICE_ID)]:
              { source: 'connected', selection: 'profile', profileId: 'work' },
          } },
        }, blocks: [{ kind: 'step', id: 'limit',
          document: { text: interruptedInput, references: [], attachments: [] },
          input: [], result: { kind: 'text' } }] } },
      }));
      const runId = started.run.id;
      const readSteps = async (client = ui) => WorkflowInvocationListResultV1Schema.parse(await act(
        'workflow.run.invocations.list', { runId, includeContent: true }, client));
      let witness: { stepRunId: string; resetAtMs: number; nativeInvocationId: unknown } | undefined;
      let observed: unknown;
      await waitFor(async () => {
        const steps = await readSteps();
        const execution = steps.invocationDetails?.find(step => step.progress.execution?.kind === 'detached_run')?.progress.execution;
        const limit = (await providerEvents(fakeClaudeLogPath)).find(event => event.type === 'sdk_usage_limit');
        const progress = { states: steps.invocations.map(step => step.lifecycle), execution: execution?.kind, providerLimit: !!limit };
        observed = progress;
        if (execution?.kind !== 'detached_run' || !limit || typeof limit.resetAtMs !== 'number') return false;
        // The live Run can report a wait before the interrupted input is retained for restart.
        const retained = await withEnvOverrides({ HAPPIER_HOME_DIR: enrolled.homeDir, HAPPIER_VARIANT: 'dev' }, async () => {
          reloadConfiguration();
          return await readRetainedExecutionRunRecord(execution.runId);
        }).finally(reloadConfiguration);
        const checkpointReady = retained?.state.originWorkflowRunId === runId
          && Boolean(retained.state.interruptedInput && retained.state.usageLimitRecovery);
        observed = { ...progress, checkpointReady };
        if (!checkpointReady) return false;
        witness = { stepRunId: execution.runId, resetAtMs: limit.resetAtMs, nativeInvocationId: limit.invocationId };
        return true;
      }, { timeoutMs: 95_000, context: 'detached Workflow step Run offers durable usage-limit recovery' }).catch(cause => {
        throw new Error('Last step observation: ' + JSON.stringify(observed), { cause });
      });
      if (!witness) throw new Error('Missing exact step and provider limit witness');
      const oldPid = enrolled.daemon.state.pid;
      replacement = await replaceService(prepared, stop);
      expect(replacement.state.pid).not.toBe(oldPid);
      expect(Date.now()).toBeLessThan(witness.resetAtMs);
      console.info('Saved step limit and replacement service', { runId, ...witness, oldPid, newPid: replacement.state.pid });
      expect(await act('workflow.run.wait', { runId, conditions: ['terminal'], timeoutSeconds: 180 })).toMatchObject({
        observation: 'terminal', run: { state: 'succeeded' },
      });
      const reopened = await connectUiPersonActionClient({ serverUrl: home.actionServerApiUrl, accountSecret: account.auth.accountSigningSeed });
      try {
        expect(WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId }, reopened)).run.state).toBe('succeeded');
        const steps = await readSteps(reopened);
        expect(steps.invocationDetails?.filter(step => step.progress.execution?.kind === 'detached_run')).toHaveLength(1);
        expect(steps.invocationDetails?.find(step => step.progress.execution?.kind === 'detached_run')?.progress.execution)
          .toMatchObject({ runId: witness.stepRunId });
      } finally { await reopened.close(); }
      expectExactlyOneContinuation(await providerEvents(fakeClaudeLogPath), interruptedInput, witness.resetAtMs);
      console.info('Reopened Workflow and same step; one native continuation', { runId, stepRunId: witness.stepRunId });
    } finally {
      try { await ui.close(); } finally { await replacement?.stop(); }
    }
  }, 660_000);

  it.each(['graceful stop', 'SIGKILL', 'person Stop', 'Home disconnect'] as const)('handles a standalone detached Run after %s before the provider reset', async (stop) => {
    const disconnectHome = stop === 'Home disconnect';
    const prepared = await prepareLimitedDaemon({ resetDelayMs: 120_000, workflow: true, interruptibleHome: disconnectHome });
    const { account, home, enrolled, fakeClaudeLogPath } = prepared;
    const ui = await connectUiPersonActionClient({ serverUrl: home.actionServerApiUrl, accountSecret: account.auth.accountSigningSeed });
    const act = signedMachineAction(prepared, ui);
    let replacement: Awaited<ReturnType<typeof replaceService>> | undefined;
    try {
      const localInputId = randomUUID();
      const interruptedInput = 'CLAUDE_INTERRUPTED_WORK_' + randomUUID();
      const { runId } = ExecutionRunStartResponseSchema.parse(await act(EXECUTION_RUN_START_ACTION_ID_V1, {
        sessionId: null, cwd: enrolled.workspaceDir, intent: 'agent',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        instructions: interruptedInput, localInputId, permissionMode: 'read_only',
        resultContract: { kind: 'text' }, retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
        connectedServices: { v: 2, bindingsByServiceId: {
          [ConnectedAccountServiceKeyIngressSchema.parse(CLAUDE_SUBSCRIPTION_SERVICE_ID)]:
            { source: 'connected', selection: 'profile', profileId: 'work' },
        } },
      }));
      const address = { sessionId: null, runId };
      let witness: { resetAtMs: number; nativeInvocationId: unknown } | undefined;
      let observed: unknown;
      await waitFor(async () => {
        const run = ExecutionRunGetResponseSchema.parse(await act(EXECUTION_RUN_GET_ACTION_ID_V1, address)).run;
        const limit = (await providerEvents(fakeClaudeLogPath)).find(event => event.type === 'sdk_usage_limit');
        observed = { state: run.status, code: run.error?.code, providerLimit: !!limit, retainedWait: !!run.usageLimitRecovery };
        if (!run?.usageLimitRecovery || !limit || typeof limit.resetAtMs !== 'number') return false;
        witness = { resetAtMs: limit.resetAtMs, nativeInvocationId: limit.invocationId };
        return true;
      }, { timeoutMs: 95_000, context: 'ordinary detached Run enters usage-limit recovery' }).catch(cause => {
        throw new Error('Last Run observation: ' + JSON.stringify(observed), { cause });
      });
      if (!witness) throw new Error('Missing exact provider limit witness');
      if (stop === 'person Stop') {
        expect(await act(EXECUTION_RUN_STOP_ACTION_ID_V1, address)).toMatchObject({ ok: true });
        replacement = await replaceService(prepared, 'graceful stop');
        const reopened = await connectUiPersonActionClient({ serverUrl: home.actionServerApiUrl, accountSecret: account.auth.accountSigningSeed });
        try {
          const run = ExecutionRunGetResponseSchema.parse(await act(EXECUTION_RUN_GET_ACTION_ID_V1, address, reopened)).run;
          expect(run).toMatchObject({ status: 'cancelled' });
          expect(run.usageLimitRecovery).toBeUndefined();
          expect((await providerEvents(fakeClaudeLogPath)).filter(event => event.type === 'sdk_continuation_accepted')).toHaveLength(0);
        } finally { await reopened.close(); }
        return;
      }
      const oldPid = enrolled.daemon.state.pid;
      replacement = disconnectHome ? await replaceService(prepared, 'graceful stop', { offline: true }) : await replaceService(prepared, stop);
      expect(replacement.state.pid).not.toBe(oldPid);
      expect(Date.now()).toBeLessThan(witness.resetAtMs);
      console.info('Saved ordinary Run limit and replacement service', { runId, ...witness, oldPid, newPid: replacement.state.pid });
      if (disconnectHome) {
        const connection = home.homeConnection;
        if (!connection) throw new Error('Missing Home interruption boundary');
        expect(replacement.state.machineControlReady).toBe(false);
        connection.resume();
        await waitFor(async () => {
          try {
            const run = ExecutionRunGetResponseSchema.parse(await act(EXECUTION_RUN_GET_ACTION_ID_V1, address)).run;
            return Boolean(run.usageLimitRecovery);
          } catch { return false; }
        }, { timeoutMs: 95_000, context: 'offline replacement restores Run wait when Home connects' });
        expect(Date.now()).toBeLessThan(witness.resetAtMs);
        connection.interrupt();
        const store = createRecoveryIntentFileStore(resolve(enrolled.homeDir, 'servers', enrolled.cliServerId,
          'connected-services', 'temporary-throttle-recovery.json'));
        const key = connectedServiceRecoveryScopeKey({ kind: 'run', runId });
        await waitFor(() => record(store.readKeysAuthoritative([key]).get(key))?.status === 'awaiting_outcome',
          { timeoutMs: Math.max(0, witness.resetAtMs - Date.now()) + 45_000, context: 'quota released while Home was unreachable' });
        expect((await providerEvents(fakeClaudeLogPath)).filter(event => event.type === 'sdk_continuation_accepted')).toHaveLength(0);
        const previous = replacement;
        replacement = await replaceService(prepared, 'graceful stop', { offline: true, original: previous });
        expect(replacement.state.pid).not.toBe(previous.state.pid);
        expect(record(store.readKeysAuthoritative([key]).get(key))?.status).toBe('awaiting_outcome');
        connection.resume();
      }
      const resumedClient = disconnectHome
        ? await connectUiPersonActionClient({ serverUrl: home.actionServerApiUrl, accountSecret: account.auth.accountSigningSeed }) : ui;
      const completion = await (async () => {
        try {
          if (disconnectHome) {
            await waitFor(async () => {
              try { return ExecutionRunGetResponseSchema.safeParse(await act(EXECUTION_RUN_GET_ACTION_ID_V1, address, resumedClient)).success; }
              catch { return false; }
            }, { timeoutMs: 95_000, context: 'replacement daemon reachable over Home' });
          }
          return await act(EXECUTION_RUN_WAIT_ACTION_ID_V1, { ...address, condition: 'terminal', timeoutSeconds: 180 }, resumedClient);
        } finally { if (resumedClient !== ui) await resumedClient.close(); }
      })();
      const reopened = await connectUiPersonActionClient({ serverUrl: home.actionServerApiUrl, accountSecret: account.auth.accountSigningSeed });
      try {
        const run = ExecutionRunGetResponseSchema.parse(await act(EXECUTION_RUN_GET_ACTION_ID_V1, address, reopened)).run;
        const provider = await providerEvents(fakeClaudeLogPath);
        console.info('LIVEENC30D-STANDALONE', JSON.stringify({ state: run.status, code: run.error?.code,
          afterReset: Date.now() >= witness.resetAtMs, continuations: provider.filter(event => event.type === 'sdk_continuation_accepted').length }));
        expect(run.status).toBe('succeeded');
        expect(completion).toMatchObject({ ok: true, status: 'succeeded' });
      } finally { await reopened.close(); }
      expectExactlyOneContinuation(await providerEvents(fakeClaudeLogPath), interruptedInput, witness.resetAtMs);
      console.info('Reopened ordinary Run; one native continuation', { runId });
    } finally {
      try { await ui.close(); } finally { await replacement?.stop(); }
    }
  }, 660_000);
});

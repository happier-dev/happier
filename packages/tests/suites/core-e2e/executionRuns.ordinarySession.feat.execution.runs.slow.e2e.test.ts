import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { WorkspaceAddressV1Schema } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { ProjectDefinitionInspectOutputSchema } from '@happier-dev/protocol/actions/projectDefinitionActionFamily';
import { findMachineAgentInventoryItemForTargetV1, MachinesAgentsListOutputSchema } from '@happier-dev/protocol/capabilities/machineAgentInventory';

import { ProjectCommandActionOutputV1Schema } from '@happier-dev/protocol/actions/actionCompletion';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { isRecord } from '@happier-dev/protocol/common/records';
import { SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/mcp/servers/actionSchemasV1';
import { formatMcpToolWireNameV1, ResolvedMcpToolIdentityV1Schema } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

import { startPluginHostedMcpLoopbackServer } from '../../../../apps/cli/src/mcp/hosted/startPluginHostedMcpLoopbackServer';
import { connectUiActionClient, connectUiPersonActionClient, connectUiSignedInActionClient, installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import { createTestTerminalAuth } from '../../src/testkit/auth';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import {
  CLAUDE_CODE_E2E_OAUTH_SCOPE,
  CLAUDE_SUBSCRIPTION_SERVICE_ID,
  createConnectedServiceProfile,
  spawnConnectedClaudeSession,
  startConnectedServiceRecoveryTokenServer,
  startConnectedServicesClaudeDaemon,
  type ConnectedServiceRecoveryTokenServer,
  type StartedConnectedServicesClaudeDaemonFixture,
} from '../../src/testkit/connectedServicesRecovery';
import { createIsolatedFakeClaudeControlShim, fakeClaudeEchoResponseText, fakeClaudeFixturePath, readFakeClaudeLogEvents, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { decryptStoredSessionPayload, openSessionForRead } from '../../../../apps/cli/src/session/transport/encryption/sessionEncryptionContext';
import { writeOpenCodeResponsesBoundary } from '../../src/testkit/openCodeNativeBoundary';
import { currentSessionContentHeaders, fetchAllMessages, fetchSessionV2 } from '../../src/testkit/sessions';
import { fetchChanges, fetchCursor } from '../../src/testkit/changes';
import { reloadConfiguration } from '../../../../apps/cli/src/configuration';
import { readRetainedExecutionRunRecord } from '../../../../apps/cli/src/daemon/executionRunRegistry.testkit';
import { readDecryptedSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata';
import { waitForDaemonMachineIds } from '../../src/testkit/providers/scenarios/runtimeHelpers';
import { createRunDirs } from '../../src/testkit/runDir';
import { repoRootDir } from '../../src/testkit/paths';
import { waitForSessionActive } from '../../src/testkit/providers/scenarios/sessionRuntime';
import { waitFor } from '../../src/testkit/timing';
import { initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { applyTrustedLocalPluginFixture } from '../../src/testkit/externalSessionLiveLifecycleFixture';
import { bindSessionMcpAgent } from '../../src/testkit/sessionMcpAgent';
import { createUserScopedSocketCollector } from '../../src/testkit/socketClient';
import { fetchJson } from '../../src/testkit/http';
import { addFriend, setUsername } from '../../src/testkit/socialFriends';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { ExecutionRunGetResponseSchema, ExecutionRunListResponseSchema, ExecutionRunStartResponseSchema, ExecutionRunWaitResultSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { DaemonExecutionRunListResponseSchema } from '@happier-dev/protocol/daemon/executionRuns';
import { bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { dispatchOriginalAccountAction } from '../../../../apps/cli/src/api/externalActionExecutionAuthorization';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';

const run = createRunDirs({ runLabel: 'core' });
let fixture: StartedConnectedServicesClaudeDaemonFixture | undefined;
let vendor: ConnectedServiceRecoveryTokenServer | undefined;
let ui: Awaited<ReturnType<typeof connectUiActionClient>> | undefined;
let postgres: Awaited<ReturnType<typeof startDatabaseWorkbenchPostgres>> | undefined;

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Expected object: ${JSON.stringify(value)}`);
  return value as Record<string, unknown>;
}

afterEach(async () => {
  const errors: unknown[] = [];
  const started = { ui, fixture, vendor, postgres };
  // Only the case that started them stops them; the next one starts its own or none.
  ui = fixture = vendor = postgres = undefined;
  for (const cleanup of [() => started.ui?.close(),
    () => started.fixture?.daemon.stop(),
    () => started.fixture?.server.stop(), () => started.vendor?.stop(), () => started.postgres?.stop()]) {
    try { await cleanup(); } catch (error) { errors.push(error); }
  }
  if (errors.length) throw new AggregateError(errors,
    `Ordinary Session cleanup failed: ${errors.map(error => error instanceof Error ? error.message : String(error)).join('; ')}`);
}, 60_000);

// A source-driven ordinary Session: Home, daemon, runner and UI admission are
// real. Only Claude and its OAuth endpoint are vendor boundary substitutes.
it('starts selected-auth work once and delivers approved Project output to the ordinary Session', async () => {
  const testDir = run.testDir(`execution-runs-ordinary-session-${randomUUID()}`);
  postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  // Explicit source entrypoints consume the canonical authored workspace exports.
  const sourceNodeOptions = [process.env.NODE_OPTIONS, '--import',
    pathToFileURL(resolve(repoRootDir(), 'packages/cli-common/registerSourceRuntime.mjs')).href,
  ].filter(Boolean).join(' ');
  const vendorAccountId = randomUUID();
  const vendorOrganizationId = randomUUID();
  vendor = await startConnectedServiceRecoveryTokenServer({ respond: request => request.path === '/api/oauth/profile'
    ? { status: 200, body: { account: { uuid: vendorAccountId, email_address: 'ordinary-session@example.test', has_claude_max: true },
      organization: { uuid: vendorOrganizationId, organization_type: 'claude_max', rate_limit_tier: 'default_claude_max_20x' } } }
    : ({ status: 200, body: {
    access_token: 'ordinary-session-access', refresh_token: 'ordinary-session-refresh',
    expires_in: 3600, token_type: 'Bearer', scope: CLAUDE_CODE_E2E_OAUTH_SCOPE,
  } }) });
  fixture = await startConnectedServicesClaudeDaemon({
    testDir, testName: 'execution-runs-ordinary-session', tokenUrl: vendor.tokenUrl,
    dbProvider: 'postgres',
    fakeClaudePath: fakeClaudeFixturePath(), fakeClaudeLogPath: resolve(testDir, 'fake-claude.jsonl'),
    // This suite uses both source entrypoints; package builds belong to lane preparation.
    serverExtraEnv: { DATABASE_URL: postgres.homeDatabaseUrl, HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1', NODE_OPTIONS: sourceNodeOptions },
    terminalCredential: true,
    fakeClaudeScenario: 'delegate-json', accountSettings: { claudeUnifiedTerminalEnabled: false,
      actionsSettingsV1: { v: 1, actions: { 'projects.script.run': { enabled: true, disabledSurfaces: [],
        disabledPlacements: [], approvalRequiredSurfaces: ['agent'] } } } },
    extraEnv: { NODE_OPTIONS: `${sourceNodeOptions} --import ${pathToFileURL(resolve(repoRootDir(), 'packages/tests/src/fixtures/fake-claude-oauth-profile.mjs')).href}`, HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1', HAPPIER_E2E_FAKE_CLAUDE_LOG_FULL_STDIN: '1',
      HAPPIER_E2E_FAKE_CLAUDE_NATIVE_SIGNED_OUT: '1' },
  });
  await createConnectedServiceProfile({ fixture, serviceId: CLAUDE_SUBSCRIPTION_SERVICE_ID,
    profileId: 'selected', providerEmail: 'ordinary-session@example.test',
    providerAccountId: vendorAccountId,
    accessToken: 'ordinary-session-access', refreshToken: 'ordinary-session-refresh',
    scope: CLAUDE_CODE_E2E_OAUTH_SCOPE, tokenType: 'Bearer', idToken: null,
  });
  ui = await connectUiPersonActionClient({ serverUrl: fixture.serverBaseUrl, accountSecret: fixture.auth.accountSigningSeed });
  const { serverId, execute } = ui;
  await waitFor(() => ui!.isAccountReady(), { timeoutMs: 60_000, context: 'the App opens the Account' });
  const ownerContext = { surface: 'ui' as const, authority: 'present_user' as const,
    serverId, actionCaller: { kind: 'host' as const } };
  const [machineId] = await waitForDaemonMachineIds({ settingsPath: resolve(fixture.daemonHomeDir, 'settings.json'), timeoutMs: 30_000 });
  expect(machineId).toEqual(expect.any(String));
  // Control-port startup precedes the daemon's authenticated Home connection.
  await waitFor(() => ui!.isMachineActive(machineId), { timeoutMs: 60_000 });
  await initGitRepo({ repoDir: fixture.workspaceDir });
  await writeFile(resolve(fixture.workspaceDir, 'Makefile'), '.PHONY: keeper\nkeeper:\n\t@echo L12_KEEPER_SCRIPT\n\t@echo completed >> keeper-result.txt\n');

  const sessionId = await spawnConnectedClaudeSession({ fixture, sessionId: randomUUID(), profileId: 'selected' });
  await waitForSessionActive({ baseUrl: fixture.serverBaseUrl, token: fixture.auth.token, sessionId, timeoutMs: 60_000 });
  // The real send owner acquires a cold Session by ID; an unopened Session need
  // not have a full detail carrier in the UI store.
  const context = { ...ownerContext, defaultSessionId: sessionId };
  expect(await execute('session.message.send', { sessionId, message: 'Ordinary Session ready.' }, context)).toMatchObject({ ok: true });
  // The Session answers its own Agent's processes only, so the substituted vendor makes each call itself.
  const { fakeClaudeLogPath } = fixture;
  const nativeAction = async (actionId: string, input: Record<string, unknown>) => {
    const requestId = randomUUID();
    const sent = await ui!.execute('session.message.send', { sessionId,
      message: `SESSION_MCP_ACTION_JSON:${JSON.stringify({ requestId, actionId, input })}` }, context);
    expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
    let answer: Record<string, unknown> | undefined;
    await waitFor(async () => {
      answer = (await readFakeClaudeLogEvents(fakeClaudeLogPath))
        .find(event => event.type === 'session_mcp_action_result' && event.requestId === requestId);
      return answer !== undefined;
    }, { timeoutMs: 120_000, context: `the Agent's own ${actionId} call is answered` });
    const outcome = object(answer?.result);
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true });
    return object(outcome.result);
  };
  let status: Record<string, unknown> = {};
  await waitFor(async () => {
    status = await nativeAction('session.status.get', { sessionId: 'self', includeAcceptedWorkspace: true });
    return status.acceptedWorkspace !== undefined;
  }, { timeoutMs: 60_000 });
  const workspace = WorkspaceAddressV1Schema.parse(object(status.acceptedWorkspace).checkout);
  expect(workspace).toMatchObject({ machineId, rootPath: fixture.workspaceDir });
  const inspected = ProjectDefinitionInspectOutputSchema.parse(await nativeAction('projects.inspect', { workspace }));
  expect(inspected.definition.basis.kind).toBe('absent');
  const source = inspected.detection.entries.map(entry => entry.source)
    .find(entry => entry.kind === 'native' && entry.tool === 'make' && entry.target === 'keeper');
  expect(source).toBeDefined();
  if (!source) throw new Error('Native Make target was not detected');

  const listed = await execute('machines.agents.list', { serverId, machineId, agentId: 'claude', refresh: true }, context);
  if (!listed.ok) throw new Error(JSON.stringify(listed));
  const inventory = MachinesAgentsListOutputSchema.parse(listed.result);
  expect(findMachineAgentInventoryItemForTargetV1(inventory.items, { kind: 'backend', backendId: 'claude' }))
    .toMatchObject({ installed: true, signIn: { status: 'signedOut' } });
  const result = await execute('execution.run.start', {
    sessionId, intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
    instructions: 'Report ready.', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
    runClass: 'bounded', ioMode: 'request_response', modelId: 'claude-sonnet-4-5',
    connectedServices: `${CLAUDE_SUBSCRIPTION_SERVICE_ID}:profile:selected`,
  }, context);
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { runId: expect.any(String) } });
  if (!result.ok) throw new Error('Selected-auth Run did not start');
  const runId = object(result.result).runId;
  let finished: unknown;
  await waitFor(async () => {
    const state = await execute('execution.run.get', { sessionId, runId, includeStructured: true }, context);
    if (!state.ok) throw new Error(JSON.stringify(state));
    finished = state.result;
    return object(object(state.result).run).status !== 'running';
  }, { timeoutMs: 60_000, intervalMs: 250 });
  expect(finished).toMatchObject({ run: { status: 'succeeded' }, structuredMeta: {
    kind: 'delegate_output.v1', payload: {
      summary: expect.stringMatching(/^FAKE_DELEGATE_SUMMARY_\d+$/),
      deliverables: [{ title: 'Fake deliverable', details: 'Fake details' }],
    },
  } });
  // One press started one Run.
  const listedRuns = await execute('execution.run.list', { sessionId }, context);
  if (!listedRuns.ok) throw new Error(JSON.stringify(listedRuns));
  expect(ExecutionRunListResponseSchema.parse(listedRuns.result).runs.map(entry => entry.runId)).toEqual([runId]);

  const pending = await nativeAction('projects.script.run', { workspace, selection: { kind: 'native', source } });
  expect(pending).toMatchObject({ kind: 'approval_request_created', artifactId: expect.any(String) });
  const artifactId = pending.artifactId;
  // A terminal sign-in cannot become the person merely by choosing UI context.
  // Leave the same Ask open, then sign in through the real person's Account flow.
  await ui.close();
  // The App renewed the Account's sign-in key when it opened.
  const terminalAuth = await createTestTerminalAuth(fixture.serverBaseUrl, fixture.auth, 'ml-dsa-65');
  ui = await connectUiActionClient({ serverUrl: fixture.serverBaseUrl, credentials: {
    token: terminalAuth.token, secret: Buffer.from(fixture.accountSecret).toString('base64'),
  } });
  const refused = await ui.execute('approval.request.decide', { artifactId, decision: 'approve' }, context);
  expect(refused).toMatchObject({ ok: false, errorCode: 'present_user_required', effectAttempted: false });
  expect(await ui.execute('approval.request.get', { artifactId }, context))
    .toMatchObject({ ok: true, result: { request: { status: 'open' } } });
  await expect(readFile(resolve(fixture.workspaceDir, 'keeper-result.txt'), 'utf8'))
    .rejects.toMatchObject({ code: 'ENOENT' });
  await ui.close();
  ui = await connectUiPersonActionClient({ serverUrl: fixture.serverBaseUrl, accountSecret: fixture.auth.accountSigningSeed });
  const approved = await ui.execute('approval.request.decide', { artifactId, decision: 'approve' }, context);
  expect(approved, JSON.stringify(approved)).toMatchObject({ ok: true, result: { status: 'executed' } });
  // The answer names the accepted command. The Agent follows that command to its end and reads what it printed.
  const { operationId } = ProjectCommandActionOutputV1Schema.parse(object(object(approved.ok ? approved.result : null).execution).result).operation;
  await waitForFakeClaudeUserText(fixture.fakeClaudeLogPath, text => text.includes('"actionId":"projects.script.run"') && text.includes(operationId));
  expect(await nativeAction('action.operations.get', { serverId, machineId, operationId, waitForTerminal: true }))
    .toMatchObject({ kind: 'found', operation: { state: 'succeeded' } });
  expect(await nativeAction('projects.execution.output.read', { serverId, machineId, operationId, byteOffset: 0 }))
    .toMatchObject({ text: expect.stringContaining('L12_KEEPER_SCRIPT') });
  expect(await readFile(resolve(fixture.workspaceDir, 'keeper-result.txt'), 'utf8')).toBe('completed\n');
  const outcomeId = `approval-result:${artifactId}`;
  const delivered = (await fetchAllMessages(fixture.serverBaseUrl, fixture.auth.token, sessionId))
    .filter(row => row.localId === outcomeId);
  expect(delivered).toHaveLength(1);
  if (delivered[0].content.t !== 'encrypted') throw new Error('Expected the E2EE Session envelope');
  const { crypto } = await openSessionForRead({ accountEncryptionMode: 'e2ee',
    rawSession: await fetchSessionV2(fixture.serverBaseUrl, fixture.auth.token, sessionId),
    credentials: { token: fixture.auth.token, encryption: { type: 'legacy', secret: fixture.accountSecret } } });
  if (crypto?.mode !== 'e2ee') throw new Error('Expected an open encrypted Session');
  const message = object(decryptStoredSessionPayload({ ...crypto, value: delivered[0].content.c }));
  expect(message).toMatchObject({ role: 'user', meta: {
    happierProvenanceV1: { v: 1, kind: 'host', producer: 'happierMcp' },
    happierInputAuthorityV1: { v: 1, producer: 'happierMcp' },
  } });
  // Delivery settles the request into its authority; both never stand together.
  expect(message).not.toHaveProperty('meta.happierInputRequestV1');
  // The ordinary paired terminal can rejoin the completed Ask without claiming
  // the person's input attribution or re-executing the reviewed Script.
  const terminalOutcome = await runCliJson({ testDir, cliHomeDir: fixture.daemonHomeDir,
    serverUrl: fixture.serverBaseUrl, webappUrl: fixture.serverBaseUrl,
    env: { ...process.env, NODE_OPTIONS: sourceNodeOptions }, label: 'terminal-approval-outcome',
    launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
    args: ['actions', 'invoke', 'approval.request.decide', '--input-json',
      JSON.stringify({ artifactId, decision: 'approve' }), '--json'] });
  expect(terminalOutcome).toMatchObject({ ok: true, data: { status: 'executed' } });
  // Rejoining through the app must preserve the same immutable input too.
  expect(await ui.execute('approval.request.decide', { artifactId, decision: 'approve' }, context))
    .toMatchObject({ ok: true, result: { status: 'executed' } });
  expect(await readFile(resolve(fixture.workspaceDir, 'keeper-result.txt'), 'utf8')).toBe('completed\n');
  expect((await fetchAllMessages(fixture.serverBaseUrl, fixture.auth.token, sessionId))
    .filter(row => row.localId === outcomeId)).toHaveLength(1);
// Process owners bound their lifecycle waits; resource admission may remain queued.
});

it.each([
  { scenario: 'keeps an eligible managed MCP tool at Ask until the ordinary Session request is answered (PC-CORE-S1 U1, Core F1)', changesPolicy: false },
  { scenario: 'applies a managed MCP policy change to the next tool admission', changesPolicy: true },
])('$scenario', async ({ changesPolicy }) => {
  const testDir = run.testDir(changesPolicy ? 'ordinary-session-mcp-policy-change' : 'ordinary-session-mcp-ask');
  const serverName = 'release_journal';
  const pluginId = 'release-journal';
  const toolName = `ext.${pluginId}.read_journal`;
  const wireTool = formatMcpToolWireNameV1(serverName, toolName);
  let journalReads = 0;
  const hosted = await startPluginHostedMcpLoopbackServer({ pluginId, spec: {
    id: 'release-journal', name: serverName,
    transport: { kind: 'hosted', exposure: { kind: 'loopbackHttp', requested: true } },
    hosted: { tools: [{ name: toolName, inputSchema: { type: 'object' },
      handler: async () => {
        journalReads++;
        return { content: [{ type: 'text' as const, text: 'Release journal is ready.' }] };
      } }] },
  } });
  let project: Awaited<ReturnType<typeof startProjectDaemonFixture>> | undefined;
  let person: Awaited<ReturnType<typeof connectUiSignedInActionClient>> | undefined;
  try {
    project = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite' });
    const account = await project.createAccount('ordinary-session-mcp-requester');
    const native = await createIsolatedFakeClaudeControlShim({ testDir, captureEnvironmentKeys: [],
      logFullStdin: true, scenario: 'permission-prompt-mcp', mcpAskTool: wireTool });
    const machine = await project.enrollDaemon(account, { env: { HAPPIER_CLAUDE_PATH: native.executablePath } });
    const catalogResult = await account.withPersonActionClient(execute => execute('mcp.servers.list', {}), { surface: 'coreAction' });
    if (!catalogResult.ok) throw new Error(`MCP catalog refused (${catalogResult.errorCode})`);
    const catalog = MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1['mcp.servers.list'].parse(catalogResult.result);
    if (catalog.status !== 'ready') throw new Error(`MCP catalog is ${catalog.status}`);
    const resourceId = randomUUID();
    expect(await account.executeReviewed('mcp.servers.create', { expectedRevision: catalog.revision, entry: {
      id: resourceId, name: serverName, transport: 'http', env: {}, createdAt: Date.now(), updatedAt: Date.now(),
      remote: { url: hosted.endpoint.url, headers: { authorization: { t: 'literal', v: hosted.endpoint.headers.authorization } } },
      tools: { default: 'ask', overrides: {} },
    } })).toMatchObject({ ok: true, result: { status: 'updated' } });
    expect(await account.withPersonActionClient(execute => execute('mcp.servers.list', {}), { surface: 'coreAction' }))
      .toMatchObject({ ok: true, result: { status: 'ready' } });
    const execute = await project.resolveSessionControlExecute(account, machine);
    const launched = await execute('session.spawn_new', {
      executionTarget: machine.target,
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      directory: { kind: 'path', path: machine.workspaceDir }, terminal: { mode: 'plain' },
      allowedTools: [wireTool],
      capabilitySelection: { mcp: { v: 1, managedServersEnabled: true, forceIncludeServerIds: [resourceId], forceExcludeServerIds: [] } },
    });
    if (!launched.ok) throw new Error(`Managed MCP Session launch refused (${launched.errorCode})`);
    const creation = SessionSpawnNewActionResultV1Schema.parse(launched.result);
    if (creation.type !== 'success') throw new Error(`Managed MCP Session launch did not settle: ${creation.type}`);
    const { sessionId } = creation;
    const before = await fetchSessionV2(project.server.baseUrl, account.auth.token, sessionId);
    const viewer = person = await connectUiSignedInActionClient({
      ...project.personActionConnection, accountSecret: account.auth.accountSigningSeed,
    });
    expect(await viewer.submitSessionMessage(sessionId, 'Open the release journal.')).toMatchObject({ type: 'success' });
    await waitForFakeClaudeUserText(native.logPath, prompt => prompt.includes('Open the release journal.'));
    const readState = () => viewer.readSessionAgentState(sessionId);
    const relayHandoffs = async () => (await readFakeClaudeLogEvents(native.logPath)).filter(event => event.type === 'permission_mcp_answer');
    const relayProgress = async () => (await readFakeClaudeLogEvents(native.logPath)).flatMap(event =>
      event.type === 'managed_mcp_relay' && typeof event.phase === 'string'
        ? [{ phase: event.phase }]
        : []);
    let matchingRequestIds: string[] = [];
    let permissionObservation: unknown;
    await waitFor(async () => {
      const state = readState();
      const requests = isRecord(state?.requests) ? Object.entries(state.requests) : [];
      permissionObservation = { stateKeys: Object.keys(state ?? {}), requests: requests.map(([, request]) =>
        isRecord(request) ? { listedTool: request.tool === wireTool,
          approval: ResolvedMcpToolIdentityV1Schema.safeParse(request.mcpTool).data?.decision.approval } : null) };
      matchingRequestIds = requests.filter(([, request]) => isRecord(request) && request.tool === wireTool
        && ResolvedMcpToolIdentityV1Schema.safeParse(request.mcpTool).data?.decision.approval === 'ask').map(([id]) => id);
      return matchingRequestIds.length > 0;
    }, { context: 'the listed MCP tool stays pending at Ask', timeoutMs: 60_000, intervalMs: 1_000 }).catch(async cause => {
      const control = (await readFakeClaudeLogEvents(native.logPath)).filter(event =>
        event.type === 'sdk_stdout' && event.messageType === 'control_request').length;
      throw new Error(`Listed Ask was not published. Native control requests=${control}, state=${JSON.stringify(permissionObservation)}`, { cause });
    });
    expect(matchingRequestIds).toHaveLength(1);
    const [answeredRequestId] = matchingRequestIds;
    if (!answeredRequestId) throw new Error('The MCP tool did not publish a permission occurrence');
    // The provider can hand off to the managed relay while its actual tool effect awaits the person.
    expect(journalReads).toBe(0);
    expect(await viewer.executePresented('session.permission.respond', {
      sessionId, requestId: answeredRequestId, decision: 'allow',
    })).toMatchObject({ ok: true, result: { ok: true } });
    const readPersistedSession = () => readDecryptedSessionMetadataV2({
      baseUrl: project!.server.baseUrl,
      token: account.auth.token,
      sessionId,
      accountEncryptionMode: 'e2ee',
      credentials: account.credentials,
      includeAgentState: true,
    });
    const readCompletedRequest = async () => {
      const completedRequests = (await readPersistedSession()).agentState;
      const state = isRecord(completedRequests) ? completedRequests : null;
      const completed = state?.completedRequests;
      const request = isRecord(completed) ? completed[answeredRequestId] : undefined;
      return isRecord(request) ? request : undefined;
    };
    await waitFor(async () => (await readCompletedRequest())?.status === 'approved',
      { context: 'the persisted originating permission occurrence records the answer', intervalMs: 1_000 }).catch(async cause => {
      throw new Error(`The answer was not recorded: ${JSON.stringify(await readCompletedRequest())}`, { cause });
    });
    expect((await readCompletedRequest())?.decision).not.toBe('approved_for_session');
    await waitFor(async () => {
      const snapshot = await readPersistedSession();
      return snapshot.sessionBefore.latestTurnId !== before.latestTurnId
        && snapshot.sessionBefore.latestTurnStatus === 'completed';
    }, { context: 'the answered tool turn completes in the persisted ordinary Session', intervalMs: 1_000 }).catch(async cause => {
      throw new Error(`The answered Ask did not complete; relay=${JSON.stringify(await relayProgress())}, upstreamCalls=${journalReads}`, { cause });
    });
    expect(await relayHandoffs()).toEqual([expect.objectContaining({ behavior: 'allow' })]);
    expect(journalReads).toBe(1);
    if (changesPolicy) {
      // Off after the answered call: that one ran, and the next attempt meets the new policy.
      const changed = await viewer.executeConfirmed('mcp.servers.tools.set', { serverId: resourceId,
        tools: { [toolName]: 'off' } });
      if (!changed.ok) throw new Error(`MCP tool policy mutation refused (${changed.errorCode})`);
      const firstTurn = (await readPersistedSession()).sessionBefore.latestTurnId;
      const next = 'Open the release journal. Check the next entry.';
      expect(await viewer.submitSessionMessage(sessionId, next)).toMatchObject({ type: 'success' });
      await waitForFakeClaudeUserText(native.logPath, prompt => prompt.includes(next));
      await waitFor(async () => {
        const state = readState();
        expect(Object.values(isRecord(state?.requests) ? state.requests : {})).not.toContainEqual(
          expect.objectContaining({ tool: wireTool }));
        const { sessionBefore } = await readPersistedSession();
        return sessionBefore.latestTurnId !== firstTurn && sessionBefore.latestTurnStatus === 'completed';
      }, { context: 'the next tool attempt is refused by the updated policy and the turn completes', intervalMs: 1_000, failFast: true });
      expect(journalReads).toBe(1);
    }
  } finally {
    try { await person?.close(); }
    finally { try { await project?.stop(); } finally { await hosted.dispose(); } }
  }
});

describe('ordinary native turn control', () => {
  let project: Awaited<ReturnType<typeof startProjectDaemonFixture>>;
  let execute: Awaited<ReturnType<Awaited<ReturnType<typeof startProjectDaemonFixture>>['resolveSessionControlExecute']>>;
  let readSession: () => ReturnType<typeof fetchSessionV2>;
  let sessionId: string;
  let nativeLog: string;

  const send = async (message: string) => {
    const sent = await execute('session.message.send', { sessionId, message, reply: 'none' });
    if (!sent.ok) throw new Error(`Session send refused (${sent.errorCode})`);
    expect(SessionMessageSendResultV1Schema.parse(sent.result).status).toBe('accepted');
  };

  beforeAll(async () => {
    const testDir = run.testDir('ordinary-session-turn-cancel');
    project = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite' });
    const account = await project.createAccount('ordinary-session-controller');
    const native = await createIsolatedFakeClaudeControlShim({ testDir, captureEnvironmentKeys: [], logFullStdin: true });
    nativeLog = native.logPath;
    const machine = await project.enrollDaemon(account, { env: { HAPPIER_CLAUDE_PATH: native.executablePath } });
    execute = await project.resolveSessionControlExecute(account, machine);
    const launched = await execute('session.spawn_new', {
      executionTarget: machine.target,
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      directory: { kind: 'path', path: machine.workspaceDir }, terminal: { mode: 'plain' },
    });
    if (!launched.ok) throw new Error(`Ordinary Session launch refused (${launched.errorCode})`);
    const creation = SessionSpawnNewActionResultV1Schema.parse(launched.result);
    if (creation.type !== 'success') throw new Error(`Ordinary Session launch did not settle: ${creation.type}`);
    sessionId = creation.sessionId;
    readSession = () => fetchSessionV2(project.server.baseUrl, account.auth.token, sessionId);
    const control = 'Tell me when the Session is ready.';
    await send(control);
    await waitForFakeClaudeUserText(nativeLog, prompt => prompt.includes(control));
    await waitFor(async () => (await readSession()).latestTurnStatus === 'completed',
      { context: 'the ordinary Session control turn completes before the next input' });
  }, 0);

  afterAll(async () => project?.stop(), 0);

  it('persists the first completed turn delivered through the enrolled terminal', async () => {
    expect(await readSession()).toMatchObject({ id: sessionId, active: true, latestTurnStatus: 'completed' });
  });

  it('cancels the current native turn and delivers the next input in the same Session (Session and Run core U2, F1)', async () => {
    const controlTurn = await readSession();
    await send('lsl 1 1000 1000');
    let activeTurnId: string | undefined;
    await waitFor(async () => {
      const current = await readSession();
      if (current.latestTurnStatus !== 'in_progress' || current.latestTurnId === controlTurn.latestTurnId) return false;
      if (typeof current.latestTurnId !== 'string') return false;
      activeTurnId = current.latestTurnId;
      return true;
    }, { context: 'native streaming turn is active in the ordinary Session' }).catch(async error => {
      const current = await readSession().catch(() => undefined);
      throw new Error(`Admitted second input did not open a native turn (status=${current?.latestTurnStatus}, pending=${current?.pendingCount})`, { cause: error });
    });
    const stopped = await execute('session.turn.cancel', { sessionId });
    expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true });
    await waitFor(async () => {
      const current = await readSession();
      return current.latestTurnId === activeTurnId && current.latestTurnStatus === 'cancelled';
    }, { context: 'the selected turn records cancellation before the next send' });

    const followUp = 'Reply to the message after cancellation.';
    await send(followUp);
    await waitForFakeClaudeUserText(nativeLog, prompt => prompt.includes(followUp));
    await waitFor(async () => {
      const current = await readSession();
      return current.latestTurnId !== activeTurnId && current.latestTurnStatus === 'completed';
    }, { context: 'the next native turn completes on the same Session' });
    expect((await readSession()).active).toBe(true);
  });
});

it.each([
  { name: 'reads and waits for an attached Run that answered before its Session host exits', recoverFinished: false },
  { name: 'wakes the Session and delivers explicit recovery once to its finished Run', recoverFinished: true },
])('$name on SQLite', async ({ recoverFinished }) => {
  const testDir = run.testDir(recoverFinished ? 'attached-run-recovery-wakes-session' : 'attached-run-session-host-loss');
  const project = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    observeActionRequests: true, advertiseRequestObservationEndpoint: true,
    serverEnv: { HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1', HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1' },
  });
  try {
    const account = await project.createAccount('attached-run-host-loss-owner');
    await project.claimHomeOwner(account);
    const modelId = 'fixture/recovery';
    const initialPrompt = 'Reply ready in the retained Run.';
    const summary = 'Recovered Delegate fixture result.';
    const agentId = recoverFinished ? 'opencode' : 'claude';
    const agentTargetKey = 'agent:happier.agent.opencode/opencode';
    let nativeEnv: Record<string, string>;
    if (recoverFinished) {
      await writeOpenCodeResponsesBoundary(testDir, {
        keepConversations: true, stopOpenRequest: true,
        nativeReply: { modelId, text: JSON.stringify({ summary, deliverables: [{ id: 'fixture', title: 'Fixture result' }] }) },
      });
      nativeEnv = { HAPPIER_OPENCODE_BACKEND_MODE: 'server',
        HAPPIER_OPENCODE_PATH: resolve(testDir, process.platform === 'win32' ? 'opencode.cmd' : 'opencode') };
    } else {
      const native = await createIsolatedFakeClaudeControlShim({ testDir, captureEnvironmentKeys: [], logFullStdin: false });
      nativeEnv = { HAPPIER_CLAUDE_PATH: native.executablePath };
    }
    const machine = await project.enrollDaemon(account, { env: {
      ...nativeEnv, HAPPIER_DAEMON_SESSION_RESPAWN_ENABLED: '0',
    } });
    const execute = await project.resolveSessionControlExecute(account, machine);
    const launched = await execute('session.spawn_new', {
      executionTarget: machine.target,
      agentTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${agentId}`, localId: agentId } },
      directory: { kind: 'path', path: machine.workspaceDir }, terminal: { mode: 'plain' },
      ...(recoverFinished ? { modelSelection: { v: 2, updatedAt: Date.now(),
        ref: { source: 'native', agentTargetKey, modelId } } } : {}),
    });
    if (!launched.ok) throw new Error(`Session launch refused (${launched.errorCode})`);
    const creation = SessionSpawnNewActionResultV1Schema.parse(launched.result);
    if (creation.type !== 'success') throw new Error(`Session launch did not settle (${creation.type})`);
    const { sessionId } = creation;
    const localInputId = randomUUID();
    const started = await execute('execution.run.start', {
      sessionId, intent: recoverFinished ? 'delegate' : 'agent', backendTarget: { kind: 'builtInAgent', agentId },
      ...(recoverFinished ? { modelId, connectedServices: 'native' } : { modelSelection: null, connectedServices: null }),
      permissionMode: 'read_only', retentionPolicy: 'resumable',
      runClass: recoverFinished ? 'bounded' : 'long_lived', ioMode: 'request_response',
      localInputId, instructions: initialPrompt,
    });
    if (!started.ok) throw new Error(`Attached Run launch refused (${started.errorCode})`);
    const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
    const address = { sessionId, runId };
    if (recoverFinished) {
      const completed = await execute('execution.run.wait', { ...address, condition: 'terminal', timeoutSeconds: 110 });
      if (!completed.ok) throw new Error(`Attached Delegate wait refused (${completed.errorCode})`);
      expect(ExecutionRunWaitResultSchema.parse(completed.result)).toMatchObject({
        ok: true, status: 'succeeded', result: { run: { runId, runClass: 'bounded' } },
      });
      await waitFor(async () => {
        const state = await execute('execution.run.get', address);
        if (!state.ok) throw new Error(`Attached Delegate read refused (${state.errorCode})`);
        const { run } = ExecutionRunGetResponseSchema.parse(state.result);
        if (run.lifecycle?.state === 'recovering') return false;
        expect(run).toMatchObject({ status: 'succeeded', lifecycle: { state: 'recoverable_with_input' } });
        return true;
      }, { timeoutMs: 60_000, failFast: true, context: 'the finished Delegate has released its provider' });
    } else {
      const observed = await execute('execution.run.get', { ...address, waitForInputId: localInputId });
      if (!observed.ok) throw new Error(`Live attached Run read refused (${observed.errorCode})`);
      expect(ExecutionRunGetResponseSchema.parse(observed.result).run).toMatchObject({
        runId, status: 'running', inputTurns: { last: { state: 'completed', inputIds: [localInputId] } },
      });
    }
    const tracked = await daemonControlPostJson<{ children: Array<{ happySessionId: string; pid: number }> }>({
      port: machine.daemon.state.httpPort, controlToken: machine.daemon.state.controlToken, path: '/list', body: {},
    });
    expect(tracked.status).toBe(200);
    const pid = tracked.data.children.find(child => child.happySessionId === sessionId)?.pid;
    if (!pid || pid === machine.daemon.state.pid) throw new Error('Exact Session host PID unavailable');
    process.kill(pid, 'SIGKILL');

    const readSession = () => fetchSessionV2(project.server.baseUrl, account.auth.token, sessionId);
    await waitFor(async () => (await readSession()).active === false,
      { context: 'reopening the same Session after its host exits' });
    const reopened = await readSession();
    expect(reopened).toMatchObject({ id: sessionId, active: false });
    if (recoverFinished) {
      const { execute: cli } = await account.actionsFromAccountCli();
      const localId = randomUUID();
      const message = 'Reply in the recovered Run, ' + randomUUID();
      const input = {
        sessionId, localId, recipient: { kind: 'execution_run', runId }, message,
        reply: 'wait', timeoutSeconds: 110,
      };
      expect(await cli('session.message.send', input)).toMatchObject({
        ok: true, result: { status: 'rejected', failureCause: { errorCode: 'execution_run_input_required' } },
      });
      expect(await readSession()).toMatchObject({ active: false });

      const result = await cli('session.message.send', { ...input, requestedAction: { v: 2, kind: 'recover_execution_run' } });
      if (!result.ok) throw new Error(`Recovery reply refused (${result.errorCode})`);
      const audit = await readFile(resolve(testDir, 'native-opencode-stop.log'), 'utf8');
      const requests = audit.trim().split('\n').map(line => object(JSON.parse(line))).filter(event => event.event === 'prompt');
      const initial = requests.find(event => typeof event.text === 'string' && event.text.includes(initialPrompt));
      expect(initial?.sessionId).toEqual(expect.any(String));
      const deliveries = requests.filter(event => typeof event.text === 'string' && event.text.includes(message));
      expect(deliveries).toEqual([expect.objectContaining({ sessionId: initial?.sessionId })]);
      const reply = SessionMessageSendResultV1Schema.parse(result.result);
      if (reply.status !== 'replied' || reply.outcome.kind !== 'answer') {
        throw new Error(`No inline recovery answer: ${JSON.stringify(reply)}`);
      }
      expect(reply.localId).toBe(localId);
      expect(reply.outcome).toMatchObject({ messageRef: { messageId: expect.any(String) } });
      expect(await readSession()).toMatchObject({ active: true });
      const readBack = await cli('execution.run.get', address);
      if (!readBack.ok) throw new Error(`Recovered Run read refused (${readBack.errorCode})`);
      const { run } = ExecutionRunGetResponseSchema.parse(readBack.result);
      expect(run).toMatchObject({
        runId, status: 'succeeded', inputTurns: { last: { state: 'completed', inputIds: [localId] } },
      });
      const answer = run.inputTurns?.last?.result;
      if (answer?.kind !== 'text') throw new Error('Recovered Run answer text unavailable');
      expect(JSON.parse(answer.value)).toMatchObject({ runId, status: 'succeeded', summary });
      return;
    }
    const [get, wait] = await Promise.all([
      execute('execution.run.get', address),
      execute('execution.run.wait', { ...address, condition: 'terminal', timeoutSeconds: 30 }),
    ]);
    // The host settled the input before dying, so the retained answer stays readable.
    const result = { run: { runId, status: 'succeeded', inputTurns: { last: { state: 'completed', inputIds: [localInputId] } } } };
    expect.soft(get.ok ? ExecutionRunGetResponseSchema.parse(get.result) : { errorCode: get.errorCode }).toMatchObject(result);
    expect.soft(wait.ok ? ExecutionRunWaitResultSchema.parse(wait.result) : { errorCode: wait.errorCode })
      .toMatchObject({ ok: true, status: 'succeeded', result });
    if (!get.ok || !wait.ok) return;

    const defaultWait = await execute('execution.run.wait', address);
    if (!defaultWait.ok) throw new Error(`Default terminal Wait refused (${defaultWait.errorCode})`);
    expect(ExecutionRunWaitResultSchema.parse(defaultWait.result)).toMatchObject({ ok: true, status: 'succeeded', result });

    const guest = await project.createAccount('attached-run-host-loss-guest');
    const ownerId = readAccountIdFromToken(account.credentials.token);
    const guestId = readAccountIdFromToken(guest.credentials.token);
    if (!ownerId || !guestId || guestId === ownerId) throw new Error('Distinct owner and guest Accounts required');
    await setUsername(project.server.baseUrl, account.credentials.token, 'run_loss_owner');
    await setUsername(project.server.baseUrl, guest.credentials.token, 'run_loss_guest');
    await addFriend(project.server.baseUrl, account.credentials.token, guestId);
    await addFriend(project.server.baseUrl, guest.credentials.token, ownerId);
    await account.withPersonActionClient(async ownerAction => {
      expect(await ownerAction('machines.access.grant.set', {
        ...machine.target, principal: { kind: 'account', accountId: guestId }, level: 'view',
      })).toMatchObject({ ok: true, result: { kind: 'saved' } });
      expect(await ownerAction('machines.access.prepareKeys', machine.target)).toMatchObject({ ok: true });
      expect(await ownerAction('session.access.grant.set', {
        sessionId, subject: { kind: 'account', accountId: guestId }, accessLevel: 'view', canApprovePermissions: false,
      })).toMatchObject({ ok: true, result: { changed: true } });
    });
    expect(await fetchSessionV2(project.server.baseUrl, guest.auth.token, sessionId)).toMatchObject({ id: sessionId, active: false });

    for (const actionId of ['execution.run.get', 'execution.run.wait'] as const) {
      project.takeRequestObservations();
      const readAsGuest = (lookupId: string) => dispatchOriginalAccountAction({
        actionId, input: { sessionId, runId: lookupId }, requestId: randomUUID(),
        target: { kind: 'machine', machineId: machine.target.machineId }, credentials: guest.credentials,
        serverHttpBaseUrl: project.actionServerApiUrl, serverIdentityId: project.serverId,
      });
      const foreign = await readAsGuest(runId);
      const missing = await readAsGuest(`run_${randomUUID()}`);
      expect(foreign).toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
      expect(missing).toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
      expect(foreign.ok ? foreign : { code: foreign.errorCode, message: foreign.error })
        .toEqual(missing.ok ? missing : { code: missing.errorCode, message: missing.error });
      expect(project.takeRequestObservations()).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: bindExternalActionExecutionAuthorizationHttpPathV1(actionId) }),
      ]));
    }
  } finally {
    await project.stop();
  }
});

it('returns settled turns for RUNWAIT0102 before and after reopening the stopped lead Session', async () => {
  const minimumMemoryMb = Number(process.env.HAPPIER_E2E_MIN_FREE_MEMORY_MB ?? 0);
  if (minimumMemoryMb > 0) {
    const meminfo = await readFile('/proc/meminfo', 'utf8');
    const availableKb = Number(/^MemAvailable:\s+(\d+)/m.exec(meminfo)?.[1]);
    expect(availableKb / 1024, 'available memory before starting the fixture').toBeGreaterThanOrEqual(minimumMemoryMb);
  }
  const testDir = run.testDir('attached-run-waits-before-and-after-session-stop');
  const native = await createIsolatedFakeClaudeControlShim({
    testDir, scenario: 'echo-user-text', captureEnvironmentKeys: [], logFullStdin: true, keepLaunchConfigDir: true,
  });
  const project = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction' });
  try {
    const account = await project.createAccount('attached-run-wait-owner');
    await project.claimHomeOwner(account);
    const machine = await project.enrollDaemon(account, { env: {
      HAPPIER_CLAUDE_PATH: native.executablePath, HAPPIER_DAEMON_SESSION_RESPAWN_ENABLED: '0',
    } });
    const execute = await project.resolveSessionControlExecute(account, machine);
    const launched = await execute('session.spawn_new', {
      executionTarget: machine.target,
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      directory: { kind: 'path', path: machine.workspaceDir }, terminal: { mode: 'plain' },
    });
    if (!launched.ok) throw new Error(`Session launch refused (${launched.errorCode})`);
    const created = SessionSpawnNewActionResultV1Schema.parse(launched.result);
    if (created.type !== 'success') throw new Error(`Session launch did not settle (${created.type})`);
    const { sessionId } = created;
    const readSession = () => fetchSessionV2(project.server.baseUrl, account.auth.token, sessionId);
    expect(await execute('session.message.send', { sessionId, message: 'Get the lead Session ready.', reply: 'none' }))
      .toMatchObject({ ok: true });
    await waitFor(async () => (await readSession()).latestTurnStatus === 'completed',
      { context: 'the lead completes its first native turn' });

    const exerciseWait = async (phase: string) => {
      const initialPrompt = `Reply to the first Run message ${phase}.`;
      const localInputId = randomUUID();
      const started = await execute('execution.run.start', {
        sessionId, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived',
        ioMode: 'request_response', localInputId, instructions: initialPrompt,
        waitForCompletion: true, waitTimeoutSeconds: 30,
      });
      if (!started.ok) throw new Error(`Attached Run launch refused (${started.errorCode})`);
      const { runId, wait } = ExecutionRunStartResponseSchema.parse(started.result);
      const expectAnswer = async (result: unknown, inputId: string, prompt: string) => {
        const input = await waitForFakeClaudeUserText(native.logPath, text => text.includes(prompt));
        expect(result).toMatchObject({
          ok: true, status: 'running', disposition: 'snapshot', result: { run: {
            runId, status: 'running', turnInFlight: false, inputTurns: { last: {
              state: 'completed', inputIds: [inputId], result: { kind: 'text', value: fakeClaudeEchoResponseText(input) },
            } },
          } },
        });
      };
      await expectAnswer(wait, localInputId, initialPrompt);
      const nextId = randomUUID();
      const nextPrompt = `Reply to the second Run message ${phase}.`;
      expect(await execute('session.message.send', {
        sessionId, recipient: { kind: 'execution_run', runId }, localId: nextId, message: nextPrompt, reply: 'none',
      })).toMatchObject({ ok: true, result: { status: expect.stringMatching(/^(queued|accepted)$/) } });
      for (const timeoutSeconds of [30, 1]) {
        const observed = await execute('execution.run.wait', { sessionId, runId, timeoutSeconds });
        if (!observed.ok) throw new Error(`Attached Run wait refused (${observed.errorCode})`);
        await expectAnswer(ExecutionRunWaitResultSchema.parse(observed.result), nextId, nextPrompt);
      }
      console.info('RUNWAIT0102 three waits verified', { at: new Date().toISOString(), phase, runId });
    };

    const stopAndObserve = async (surface: string, stop: () => Promise<unknown>) => {
      const { sessionLogPath } = await account.readSessionMetadata(sessionId);
      console.info('RUNWAIT0102 Stop asked', { at: new Date().toISOString(), surface });
      try {
        await stop();
        console.info('RUNWAIT0102 Stop answered', { at: new Date().toISOString(), surface });
        await waitFor(async () => !(await readSession()).active,
          { context: 'the stopped lead Session is inactive on Home' });
      } finally {
        if (typeof sessionLogPath === 'string') {
          const lastLine = (await readFile(sessionLogPath, 'utf8').catch(() => '')).trimEnd().split('\n').at(-1);
          // File logs already redact secret fields. Report only the timestamp, tag and message, before structured data.
          const event = lastLine?.split(/\s+\{/, 1)[0];
          console.info('RUNWAIT0102 last Session host event', { surface, event: event || 'no log line' });
        }
      }
    };

    await exerciseWait('before reopening');
    await stopAndObserve('CLI', async () => {
      const stopped = await runCliJson({
        testDir, cliHomeDir: machine.homeDir, serverUrl: project.actionServerApiUrl, webappUrl: project.server.baseUrl,
        env: machine.cliEnv, label: 'stop-idle-lead', args: ['session', 'stop', sessionId, '--json'],
        launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
      });
      console.info('RUNWAIT0102 CLI outcome', { ok: stopped.ok, kind: stopped.kind,
        ...(isRecord(stopped.data) ? { stopped: stopped.data.stopped, stopOutcome: stopped.data.stopOutcome } : {}) });
      expect(stopped).toMatchObject({ ok: true, data: { sessionId, stopped: true } });
    });
    const opened = await account.executeAsPerson('session.open', { sessionId, intent: 'resume' });
    if (!opened.ok) throw new Error(`The person could not reopen the lead Session (${opened.errorCode})`);
    await waitFor(async () => (await readSession()).active, { context: 'the same lead Session is active again' });

    await exerciseWait('after reopening');
    await stopAndObserve('App Action', async () => {
      await account.withPersonActionClient(async appExecute => {
        const stopped = await appExecute('session.stop', { sessionId });
        const outcome = stopped.ok && isRecord(stopped.result) ? stopped.result : undefined;
        console.info('RUNWAIT0102 App Action outcome', { ok: stopped.ok, stopped: outcome?.stopped,
          stopOutcome: outcome?.stopOutcome });
        expect(stopped).toMatchObject({ ok: true, result: { sessionId, stopped: true } });
      }, { surface: 'appShell' });
    });
  } finally {
    await project.stop();
  }
}, 480_000);

it('removes finished attached Runs when their Session is deleted on Home', async () => {
  const testDir = run.testDir('attached-run-session-deletion');
  const project = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction' });
  try {
    const account = await project.createAccount('attached-run-deletion-owner');
    await project.claimHomeOwner(account);
    const native = await createIsolatedFakeClaudeControlShim({ testDir, captureEnvironmentKeys: [], logFullStdin: false });
    const machine = await project.enrollDaemon(account, { env: {
      HAPPIER_CLAUDE_PATH: native.executablePath, HAPPIER_DAEMON_SESSION_RESPAWN_ENABLED: '0',
    } });
    const execute = await project.resolveSessionControlExecute(account, machine);
    const launched = await execute('session.spawn_new', {
      executionTarget: machine.target,
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      directory: { kind: 'path', path: machine.workspaceDir }, terminal: { mode: 'plain' },
    });
    if (!launched.ok) throw new Error(`Session launch refused (${launched.errorCode})`);
    const creation = SessionSpawnNewActionResultV1Schema.parse(launched.result);
    if (creation.type !== 'success') throw new Error(`Session launch did not settle (${creation.type})`);
    const { sessionId } = creation;
    const started = await execute('execution.run.start', {
      sessionId, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      modelSelection: null, connectedServices: null, permissionMode: 'read_only',
      retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
      localInputId: randomUUID(), instructions: 'Reply ready in the finished Run.',
    });
    if (!started.ok) throw new Error(`Attached Run launch refused (${started.errorCode})`);
    const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
    const terminal = await execute('execution.run.wait', { sessionId, runId, condition: 'terminal', timeoutSeconds: 30 });
    expect(terminal).toMatchObject({ ok: true, result: { status: 'succeeded' } });

    const readRuns = async () => {
      const listed = await execute('machines.runs.list', machine.target);
      if (!listed.ok) throw new Error(`Machine Run inventory refused (${listed.errorCode})`);
      return DaemonExecutionRunListResponseSchema.parse(listed.result).runs;
    };
    expect(await readRuns()).toEqual(expect.arrayContaining([expect.objectContaining({ runId, happySessionId: sessionId })]));
    const { executeReviewed } = await account.actionsFromEnrolledCli(machine);
    expect(await executeReviewed('session.delete', { sessionId })).toMatchObject({ ok: true, result: { success: true } });
    expect(await execute('session.status.get', { sessionId })).toMatchObject({ ok: false, errorCode: 'session_not_found' });
    await waitFor(async () => !(await readRuns()).some(row => row.runId === runId),
      { timeoutMs: 15_000, context: 'Home deletion removes the finished Run from Machine history' });
  } finally {
    await project.stop();
  }
});

it.each(['owner', 'guest'] as const)('removes a guest’s finished Run when the %s deletes their Session', async sessionOwnedBy => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  const testDir = run.testDir(`shared-computer-run-deletion-${sessionOwnedBy}`);
  const project = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal', personActionSurface: 'coreAction',
    serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
    },
  });
  try {
    const owner = await project.createAccount('shared-computer-owner', { encryptionMode: 'plain' });
    const guest = await project.createAccount('shared-computer-guest', { encryptionMode: 'plain' });
    const ownerId = readAccountIdFromToken(owner.credentials.token);
    const guestId = readAccountIdFromToken(guest.credentials.token);
    if (!ownerId || !guestId || guestId === ownerId) throw new Error('Distinct Accounts required');
    const baseUrl = project.server.baseUrl;
    await setUsername(baseUrl, owner.auth.token, 'run_delete_owner');
    await setUsername(baseUrl, guest.auth.token, 'run_delete_guest');
    await addFriend(baseUrl, owner.auth.token, guestId);
    await addFriend(baseUrl, guest.auth.token, ownerId);
    const native = await createIsolatedFakeClaudeControlShim({ testDir, captureEnvironmentKeys: [], logFullStdin: false });
    const machine = await project.enrollDaemon(owner, { env: {
      HAPPIER_CLAUDE_PATH: native.executablePath, HAPPIER_DAEMON_SESSION_RESPAWN_ENABLED: '0',
    } });
    expect(await owner.executeAsPerson('machines.access.grant.set', {
      ...machine.target, level: 'view', accessClass: 'full', principal: { kind: 'account', accountId: guestId },
    })).toMatchObject({ ok: true, result: { kind: 'saved' } });
    const sessionOwner = sessionOwnedBy === 'owner' ? owner : guest;
    const { sessionId } = await project.assertKnownGoodSessionControl(sessionOwner, machine);
    if (sessionOwnedBy === 'owner') {
      expect(await owner.executeAsPerson('session.access.grant.set', {
        sessionId, subject: { kind: 'account', accountId: guestId }, accessLevel: 'edit', canApprovePermissions: false,
      })).toMatchObject({ ok: true, result: { changed: true } });
    }
    const guestSessionRunOptions = sessionOwnedBy === 'guest'
      ? { modelSelection: null, connectedServices: null, localInputId: randomUUID() } : {};
    const runContext = sessionOwnedBy === 'guest' ? { executionRunTargetMachineId: machine.target.machineId } : {};
    const runId = await guest.withPersonActionClient(async (execute, _compose, openSession) => {
      const session = await openSession(sessionId);
      try {
        const started = await execute('execution.run.start', {
          sessionId, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
          instructions: 'Reply ready in the guest’s Run.', ...guestSessionRunOptions,
        }, runContext);
        if (!started.ok) throw new Error(`Guest Run launch refused: ${JSON.stringify(started)}`);
        const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
        const terminal = await execute('execution.run.wait', { sessionId, runId, condition: 'terminal', timeoutSeconds: 30 }, runContext);
        expect(terminal).toMatchObject({ ok: true, result: { status: 'succeeded' } });
        return runId;
      } finally { session.close(); }
    });
    const readRun = async () => {
      const home = process.env.HAPPIER_HOME_DIR;
      const variant = process.env.HAPPIER_VARIANT;
      try {
        process.env.HAPPIER_HOME_DIR = machine.homeDir;
        process.env.HAPPIER_VARIANT = 'dev';
        reloadConfiguration();
        return await readRetainedExecutionRunRecord(runId);
      } finally {
        if (home === undefined) delete process.env.HAPPIER_HOME_DIR;
        else process.env.HAPPIER_HOME_DIR = home;
        if (variant === undefined) delete process.env.HAPPIER_VARIANT;
        else process.env.HAPPIER_VARIANT = variant;
        reloadConfiguration();
      }
    };
    const retained = await readRun();
    expect(retained?.state).toMatchObject({ runId, sessionId, status: 'succeeded' });
    if (sessionOwnedBy === 'owner') {
      expect(retained?.state.personStarterAccountId).toBe(guestId);
    } else {
      expect(retained?.requesterWorkAttributionV1?.accountId ?? retained?.state.admittedAccountId
        ?? retained?.state.personStarterAccountId).toBe(guestId);
    }

    const { cursor } = await fetchCursor(baseUrl, owner.auth.token);
    if (sessionOwnedBy === 'owner') {
      const { executeReviewed } = await owner.actionsFromEnrolledCli(machine);
      expect(await executeReviewed('session.delete', { sessionId })).toMatchObject({ ok: true, result: { success: true } });
    } else {
      await guest.withPersonActionClient(async execute => {
        expect(await execute('session.stop', { sessionId })).toMatchObject({ ok: true });
        await waitFor(async () => !(await fetchSessionV2(baseUrl, guest.auth.token, sessionId)).active,
          { context: 'the guest’s Session has stopped' });
        expect(await execute('session.delete', { sessionId })).toMatchObject({ ok: true, result: { success: true } });
      });
    }
    expect(await sessionOwner.executeAsPerson('session.status.get', { sessionId }))
      .toMatchObject({ ok: false, errorCode: 'session_not_found' });

    const installedAccountFeed = await fetchChanges(baseUrl, owner.auth.token, { after: cursor });
    expect(installedAccountFeed.changes, 'deletion is delivered on the installed Account’s feed')
      .toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'session', entityId: sessionId,
        hint: expect.objectContaining({ lifecycle: 'deleted' }) })]));
    await waitFor(async () => await readRun() === null,
      { timeoutMs: 15_000, context: 'the Machine clears the guest’s retained Run after deletion' });
  } finally { await project.stop(); }
});

it('starts and follows up an attached Run from the App using only a Session share', async () => {
  const testDir = run.testDir('colleague-run-session-share');
  const project = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal',
    serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
    },
  });
  try {
    const owner = await project.createAccount('colleague-run-owner', { encryptionMode: 'plain' });
    const colleague = await project.createAccount('colleague-run-editor', { encryptionMode: 'plain' });
    const ownerId = readAccountIdFromToken(owner.credentials.token);
    const colleagueId = readAccountIdFromToken(colleague.credentials.token);
    if (!ownerId || !colleagueId || ownerId === colleagueId) throw new Error('Distinct Accounts required');
    const baseUrl = project.server.baseUrl;
    await setUsername(baseUrl, owner.auth.token, 'colleague_run_owner');
    await setUsername(baseUrl, colleague.auth.token, 'colleague_run_editor');
    await addFriend(baseUrl, owner.auth.token, colleagueId);
    await addFriend(baseUrl, colleague.auth.token, ownerId);
    const vendor = await createIsolatedFakeClaudeControlShim({
      testDir, scenario: 'echo-user-text', captureEnvironmentKeys: [], logFullStdin: true,
    });
    const machine = await project.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: vendor.executablePath } });
    const { sessionId } = await project.assertKnownGoodSessionControl(owner, machine);
    const subject = { kind: 'account', accountId: colleagueId };
    expect(await owner.withPersonActionClient(execute => execute('session.access.grant.set', {
      sessionId, subject, accessLevel: 'edit', canApprovePermissions: false,
    }), { surface: 'coreAction' })).toMatchObject({ ok: true });
    const machines = await fetchJson<unknown>(`${baseUrl}/v1/machines`, {
      headers: { authorization: `Bearer ${colleague.auth.token}` },
    });
    expect(machines).toMatchObject({ status: 200, data: [] });
    expect(await fetchSessionV2(baseUrl, colleague.auth.token, sessionId)).toMatchObject({ id: sessionId, active: true });

    await colleague.withPersonActionClient(async (execute, compose, openSession) => {
      const session = await openSession(sessionId);
      try {
        const started = await execute('execution.run.start', {
          sessionId, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived',
          ioMode: 'request_response', instructions: 'Reply when this attached Run is ready.',
        });
        if (!started.ok) throw new Error(`Colleague App Start refused: ${JSON.stringify(started)}`);
        const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
        const followUp = `The colleague follows up in the attached Run ${randomUUID()}`;
        await compose(sessionId, followUp, undefined, { kind: 'execution_run', runId });
        await waitForFakeClaudeUserText(vendor.logPath, prompt => prompt.includes(followUp));
      } finally { session.close(); }
    }, { surface: 'coreAction' });
  } finally { await project.stop(); }
});

it.each(['plain', 'e2ee'] as const)('starts a Session editor’s Run through both CLI commands (%s)', async mode => {
  const testDir = run.testDir(`shared-session-cli-run-${mode}`);
  const project = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal', personActionSurface: 'coreAction',
    serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: mode,
    },
  });
  try {
    const encryption = mode === 'plain' ? { encryptionMode: 'plain' as const } : {};
    const owner = await project.createAccount('shared-run-owner', encryption);
    const editor = await project.createAccount('shared-run-editor', encryption);
    const ownerId = readAccountIdFromToken(owner.credentials.token);
    const editorId = readAccountIdFromToken(editor.credentials.token);
    if (!ownerId || !editorId || ownerId === editorId) throw new Error('Distinct Accounts required');
    const baseUrl = project.server.baseUrl;
    await setUsername(baseUrl, owner.auth.token, 'shared_run_owner');
    await setUsername(baseUrl, editor.auth.token, 'shared_run_editor');
    await addFriend(baseUrl, owner.auth.token, editorId);
    await addFriend(baseUrl, editor.auth.token, ownerId);
    const vendor = await createIsolatedFakeClaudeControlShim({
      testDir, scenario: 'echo-user-text', captureEnvironmentKeys: [], logFullStdin: true,
    });
    const ownerMachine = await project.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: vendor.executablePath } });
    const editorMachine = await project.enrollDaemon(editor, { env: { HAPPIER_CLAUDE_PATH: vendor.executablePath } });
    const { sessionId } = await project.assertKnownGoodSessionControl(owner, ownerMachine);
    const subject = { kind: 'account', accountId: editorId };
    const grant = (accessLevel: 'edit' | 'view') => owner.executeAsPerson('session.access.grant.set', {
      sessionId, subject, accessLevel, canApprovePermissions: false,
    });
    expect(await grant('edit')).toMatchObject({ ok: true, result: { changed: true } });
    const machines = await fetchJson<ReadonlyArray<{ id: string }>>(`${baseUrl}/v1/machines`, {
      headers: { ...currentSessionContentHeaders, authorization: `Bearer ${editor.auth.token}` },
    });
    expect(machines).toMatchObject({ status: 200, data: [expect.objectContaining({ id: editorMachine.target.machineId })] });
    expect(await fetchSessionV2(baseUrl, editor.auth.token, sessionId)).toMatchObject({ id: sessionId, active: true });

    const cli = (label: string, args: string[]) => runCliJson({
      testDir, cliHomeDir: editorMachine.homeDir, serverUrl: project.actionServerApiUrl, webappUrl: baseUrl,
      env: editorMachine.cliEnv, label, acceptedExitCodes: [1],
      launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
      args: [...args, '--json'],
    });
    const firstInstructions = `Answer the first shared Session Run ${randomUUID()}`;
    const first = await cli('editor-friendly-start', [
      'session', 'run', 'start', sessionId, '--intent', 'agent', '--agent', 'claude',
      '--permission-mode', 'read-only', '--retention', 'resumable', '--run-class', 'long_lived',
      '--io-mode', 'request_response', '--instructions', firstInstructions,
    ]);
    if (!first.ok) throw new Error(`Editor Session command refused: ${JSON.stringify(first.error)}`);
    const firstRunId = ExecutionRunStartResponseSchema.parse(first.data).runId;
    await waitForFakeClaudeUserText(vendor.logPath, prompt => prompt.includes(firstInstructions));
    expect(await cli('editor-stop-first', [
      'session', 'run', 'stop', sessionId, firstRunId,
    ])).toMatchObject({ ok: true, data: { runId: firstRunId, stopped: true } });

    const invoke = (label: string, instructions: string, permissionMode = 'read_only') => cli(label, [
      'actions', 'invoke', 'execution.run.start', '--input-json', JSON.stringify({
        sessionId, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        permissionMode, retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', instructions,
      }),
    ]);
    const secondInstructions = `Answer the next shared Session Run ${randomUUID()}`;
    const second = await invoke('editor-action-start', secondInstructions);
    if (!second.ok) throw new Error(`Editor Action refused: ${JSON.stringify(second.error)}`);
    const secondRunId = ExecutionRunStartResponseSchema.parse(second.data).runId;
    expect(secondRunId).not.toBe(firstRunId);
    await waitForFakeClaudeUserText(vendor.logPath, prompt => prompt.includes(secondInstructions));
    expect(await invoke('editor-cannot-change-permission-mode', 'Do not start a Run with altered permissions.', 'default'))
      .toMatchObject({ ok: false });
    expect(await grant('view')).toMatchObject({ ok: true, result: { changed: true } });
    expect(await invoke('viewer-cannot-start', 'Do not start a Run as a viewer.')).toMatchObject({ ok: false });
  } finally { await project.stop(); }
});

it('claims approved ordinary plugin input and stores its reply under the same Account', async () => {
  const testDir = run.testDir('ordinary-plugin-input-transcript');
  const project = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal',
    serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
    } });
  let socket: ReturnType<typeof createUserScopedSocketCollector> | undefined;
  try {
    const account = await project.createAccount('ordinary-plugin-owner', { encryptionMode: 'plain' });
    const other = await project.createAccount('ordinary-plugin-other-requester', { encryptionMode: 'plain' });
    const accountId = readAccountIdFromToken(account.credentials.token);
    const otherId = readAccountIdFromToken(other.credentials.token);
    expect(accountId).toBeTruthy();
    expect(otherId).toBeTruthy();
    expect(accountId).not.toBe(otherId);
    const vendor = await createIsolatedFakeClaudeControlShim({ testDir, invocationId: randomUUID(),
      scenario: 'echo-user-text', captureEnvironmentKeys: [], logFullStdin: true });
    const machine = await project.enrollDaemon(account, { env: { HAPPIER_CLAUDE_PATH: vendor.executablePath } });
    const { sessionId } = await project.assertKnownGoodSessionControl(account, machine);
    await bindSessionMcpAgent({ sessionId, logPath: vendor.logPath,
      executeAsPerson: await project.resolveSessionControlExecute(account, machine) });
    const readSession = () => fetchSessionV2(project.server.baseUrl, account.auth.token, sessionId);
    await waitFor(async () => (await readSession()).latestTurnStatus === 'completed',
      { context: 'the ordinary plugin Session is ready' });

    const pluginId = 'acme.ordinary-session-input';
    const localId = 'deliver';
    const pluginRoot = resolve(testDir, 'session-input-plugin.ts');
    await writeFile(pluginRoot, `
      import { definePlugin } from '@happier-dev/plugin-sdk';
      import { deliverSessionInputV1 } from '@happier-dev/plugin-sdk/sessions';

      const authored = definePlugin({
        id: ${JSON.stringify(pluginId)}, version: '1.0.0',
        actions: { ${localId}: {
          title: 'Deliver an ordinary Session message',
          scopes: ['global'], surfaces: ['agent', 'mcp', 'cli'], dangerLevel: 'writesLocal',
          confirmation: { title: 'Deliver this Session message?' },
          confirmationWhen: { presentUserUi: true, cli: true },
          inputSchema: { type: 'object', additionalProperties: false,
            required: ['serverId', 'sessionId', 'idempotencyKey'],
            properties: { serverId: { type: 'string' }, sessionId: { type: 'string' }, idempotencyKey: { type: 'string' } } },
          async run(input, context) {
            let receipt = null;
            let failure = null;
            const status = await deliverSessionInputV1({
              execute: (action, value, options) => context.services.actions.execute(action, value, options),
              sessionId: input.sessionId, serverId: input.serverId, idempotencyKey: input.idempotencyKey,
              signal: context.signal,
              buildInput: () => ({ kind: 'input', text: 'Reply to plugin input ' + input.idempotencyKey, attachments: [] }),
              onResult: result => { receipt = result; },
              onFailure: detail => { failure = detail; },
            });
            return { status, receipt, failure };
          },
        } },
      });
      export const { manifest, activate } = authored;
    `);
    await applyTrustedLocalPluginFixture({ pluginRoot, pluginId, interactionId: 'session-input-plugin',
      daemonPort: machine.daemon.state.httpPort, controlToken: machine.daemon.state.controlToken });

    const serverId = project.serverId;
    const makeInvocation = (idempotencyKey: string) => ({ action: { pluginId, localId },
      input: { serverId, sessionId, idempotencyKey } });
    const readRows = async () => {
      const transcript = await fetchJson<unknown>(`${project.server.baseUrl}/v1/sessions/${sessionId}/messages?afterSeq=0`, {
        headers: { authorization: `Bearer ${account.auth.token}` },
      });
      expect(transcript.status).toBe(200);
      const page = SessionMessagesPageV1Schema.parse(transcript.data);
      expect(page.hasMore).toBe(false);
      return page.messages;
    };
    const pluginText = (key: string) => `Reply to plugin input ${key}`;
    const inputRows = (rows: Awaited<ReturnType<typeof readRows>>, text: string) => rows.filter(row => {
      const record = row.content.t === 'plain' ? row.content.v : undefined;
      return isRecord(record) && record.role === 'user' && isRecord(record.content)
        && record.content.type === 'text' && record.content.text === text;
    });

    const refusedKey = randomUUID();
    const baseline = await readSession();
    const denied = await dispatchOriginalAccountAction({ actionId: 'action.invoke', input: makeInvocation(refusedKey),
      requestId: randomUUID(), target: { kind: 'machine', machineId: machine.target.machineId },
      credentials: other.credentials, serverHttpBaseUrl: project.actionServerApiUrl, serverIdentityId: serverId });
    expect.soft(denied, 'ungranted requester placement refusal').toMatchObject({ ok: false, errorCode: 'access_denied',
      effectAttempted: false, failureCause: { phase: 'dispatch.machine_selection' } });
    expect.soft(inputRows(await readRows(), pluginText(refusedKey))).toHaveLength(0);
    expect.soft((await readSession()).pendingVersion).toBe(baseline.pendingVersion);

    socket = createUserScopedSocketCollector(project.server.baseUrl, account.auth.token);
    const updates = socket;
    updates.connect();
    await waitFor(() => updates.isConnected(), { context: 'owner observes Session Pending updates' });
    const pendingChanges = () => updates.getEvents().flatMap(event => {
      const body = event.kind === 'update' ? event.payload.body : undefined;
      if (!body) return [];
      return isRecord(body) && body.t === 'pending-changed' && (body.sid ?? body.sessionId) === sessionId ? [body] : [];
    });
    const idempotencyKey = randomUUID();
    const message = pluginText(idempotencyKey);
    const before = await readSession();
    const { executeWithApproval } = await account.actionsFromEnrolledCli(machine);
    const approvals = new Set<string>();
    const delivered = await executeWithApproval('action.invoke', makeInvocation(idempotencyKey), async (artifactId, signal) => {
      expect(inputRows(await readRows(), message)).toHaveLength(0);
      expect((await readSession()).pendingVersion).toBe(before.pendingVersion);
      approvals.add(artifactId);
      const decision = await account.withPersonActionClient(person => person('approval.request.decide', {
        artifactId, decision: 'approve',
      }, { signal }), { surface: 'coreAction' });
      expect(decision.ok, 'signed person decides the owner’s Ask').toBe(true);
      return decision;
    }, { defaultSessionId: sessionId, externalActionTarget: { kind: 'machine', machineId: machine.target.machineId,
      project: { machineId: machine.target.machineId, directory: machine.workspaceDir } } });
    expect(approvals.size, 'one signed person decision').toBe(1);
    const outcome = delivered.ok && isRecord(delivered.result) ? delivered.result : undefined;
    const receipt = SessionMessageSendResultV1Schema.safeParse(outcome?.receipt);
    expect(outcome, delivered.ok ? 'plugin SDK receipt' : delivered.errorCode).toMatchObject({ status: 'accepted', failure: null });
    if (!receipt.success || receipt.data.status !== 'accepted') throw new Error('Approved plugin input has no accepted receipt');

    await waitFor(() => pendingChanges().some(change => change.pendingCount === 1),
      { context: 'Home publishes one Pending input for the exact Session' });
    const deliveredPrompt = await waitForFakeClaudeUserText(vendor.logPath, prompt => prompt.includes(message));
    const expectedReply = fakeClaudeEchoResponseText(deliveredPrompt);
    await waitFor(async () => {
      const session = await readSession();
      return session.latestTurnId !== before.latestTurnId && session.latestTurnStatus === 'completed' && session.pendingCount === 0;
    }, { context: 'the ordinary Session claims the input and completes its next turn' });
    expect(await readSession()).toMatchObject({ id: sessionId, active: true });
    const changes = pendingChanges();
    expect(changes).toContainEqual(expect.objectContaining({ pendingCount: 1, changedByAccountId: accountId }));
    expect(changes.some(change => typeof change.pendingCount === 'number' && change.pendingCount > 1)).toBe(false);
    const rows = await readRows();
    const inputs = inputRows(rows, message);
    expect(inputs).toEqual([expect.objectContaining({ localId: receipt.data.localId })]);
    expect(inputRows(rows, pluginText(refusedKey))).toHaveLength(0);
    const readReplies = (transcript: typeof rows) => transcript.filter(row => inputs.some(input => row.seq > input.seq)
      && row.content.t === 'plain' && isRecord(row.content.v) && row.content.v.role === 'agent'
      && JSON.stringify(row.content.v.content).includes(expectedReply));
    await waitFor(async () => readReplies(await readRows()).length > 0, { context: 'the native provider reply to the claimed input is stored in Home' }).catch(async cause => {
      const laterRows = (await readRows()).filter(row => inputs.some(input => row.seq > input.seq));
      const outcomes = laterRows.map(row => ({ role: row.messageRole, mode: row.content.t,
        matchedEcho: row.content.t === 'plain' && JSON.stringify(row.content.v).includes(expectedReply) }));
      throw new Error(`Stored reply missing after claim: ${JSON.stringify(outcomes)}`, { cause });
    });
    expect(readReplies(await readRows()), 'one stored reply to the claimed plugin input').toHaveLength(1);
    console.info('ordinary plugin input: one Ask, one Pending, one claimed transcript input, one stored reply, ungranted requester refused');
  } finally {
    socket?.disconnect();
    await project.stop();
  }
});

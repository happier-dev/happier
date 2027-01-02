import { buildSessionSpawnInitialInputLocalIdV1 } from '@happier-dev/protocol/sessions/messages/spawnedFirstTurn';
import { expect, it, vi } from 'vitest';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { createBundledPluginPublicationFsFixture } = await import('@/plugins/projection/registry/builtIn/locators.testkit');
  return createBundledPluginPublicationFsFixture(actual);
});

import { CallToolResultSchema } from '@modelcontextprotocol/core';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { deriveSessionInputActionRequestAttributionV1, readAccountChangeRefusalV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { AgentSessionOpenRequest, AgentSessionRuntime, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { buildAcpAgentMessageEnvelope } from '@/api/session/acpMessageEnvelope';
import { createNativeAgentSessionOperations, type NativeAgentNewTurnAdmissionWitness } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { retainVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { readPendingExecutionRunWorkerUpdates, readRetainedExecutionRunRecord, retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { applyRunnerMcpSessionContext } from '@/mcp/runtime/applyRunnerMcpSessionContext';
import { SESSION_MCP_BEARER_ENV } from '@/mcp/runtime/sessionMcpLocalContext';
import { createHappierMcpServer } from '@/mcp/createHappierMcpServer';
import { connectSessionMcpClient, readSessionMcpContextFromEnvironment } from '@/mcp/runtime/sessionMcpLocalClient';
import { createRoleSourceReader } from '@/session/roles/roleSources';
import { createSessionRoleContext } from '@/session/roles/sessionRoleContext';
import { createSessionReadBatchResponseFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTurnInputFixture } from '@/testkit/backends/latestTurnInputs';
import { resolveReopenedTurnRequester } from '@/testkit/backends/resolveReopenedTurnRequester';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createActionExecutor, readReviewStartActionResultV1 } from '@happier-dev/protocol/actions';
import type { SessionSpawnNewResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { readRunSessionStartContext } from '@/daemon/agentRuntime/readRunSessionStartContext';
import { applyAcpSessionModeIntentSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { EXECUTION_RUN_START_ACTION_ID_V1, EXECUTION_RUN_WAIT_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { ReviewCommentV1Schema } from '@happier-dev/protocol/reviews/comments/v1';
import { sealReviewCommentSensitiveEnvelopeV1, splitReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/content';
import { deriveReviewCommentStructuralMutationV1, ReviewCommentCommitMutationRequestV1Schema,
  ReviewCommentPrepareMutationRequestV1Schema } from '@happier-dev/protocol/reviews/comments/mutation';
import { REVIEW_COMMENT_PRINCIPAL_HEADER_V1, ReviewCommentPrincipalHeaderV1Schema } from '@happier-dev/protocol/reviews/comments/actions';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { accountSettingsParse, SessionMetadataTuplePatchV1Schema, type ActionExecutorDeps } from '@happier-dev/protocol';
import { applySessionCrewRowEditV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { SessionSetupBodyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSetupBodyV1';
import { registerActionHttpBodyBoundary, registerPlainArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { createCliAgentStartContext } from '@/session/actions/cliActionDeps/agentStart';
import { resolveCliActionCallerSession } from '@/session/actions/resolveCliActionCallerSession';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { ExecutionRunStartResponseSchema } from '@happier-dev/protocol';
import { readRunScopedExecutionPermissionRequestIdentity } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { withSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { buildSessionUserActionDispositionRpcParamsV1 } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import { createExecutionRunRpcActionDeps } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { createInMemoryReviewRecordPortV1 } from '../../../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { prepareSessionRunnerRestartAdmission } from '@/agent/runtime/session/input/sessionProviderInputAdmissionRpc';
import { createTurnRequester } from '@/agent/runtime/session/turn/turnRequester';
import { createNativeSessionBoundary } from './testkit/nativeSessionContext';
import type { SessionTurnMutationV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { withAdmittedSessionRun } from './testkit/admittedSessionRun.composed';
import { commitReceivedStart, expectTeamAsk, startWithTeamAsk } from '@/session/creation/teamAsk.testkit';
import { resolveSessionApprovalProfileReferenceV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { buildApprovalProfileArtifactHeaderV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { registerOwnPresets } from './testkit/presetHome';
import { resolveRetainedExecutionRunStartOptions } from './resolveExecutionRunResumeBackendOptions';
import { EXECUTION_RUN_LIST_ACTION_ID_V1, SUBAGENTS_DELEGATE_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ConnectedServiceAuthGroupPolicyV2Schema } from '@happier-dev/protocol/connect/connectedServiceSchemas';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, McpServerCatalogV1Schema } from '@happier-dev/protocol/mcp/servers/serverRowsV1';

const accountChanges = [
  ['settings.set', { anchor: 'session.composer.inactiveResume', value: false }],
  ['secrets.delete', { secretId: 'owner-secret', expectedUpdatedAt: 1 }],
  ['secrets.export', { target: { contribution: { pluginId: 'acme.vault', localId: 'vault' }, account: 'account', vaultId: 'vault' },
    secrets: [{ secretId: 'owner-secret', expectedUpdatedAt: 1 }] }],
  ['connectedServices.accounts.rename', { account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' }, label: 'Changed' }],
] as const;

const callWithNotices = async (tools: Client, actionId: string, input: unknown) => {
  const reply = CallToolResultSchema.parse(await tools.callTool({ name: 'action_execute', arguments: { actionId, input } }));
  const [text, ...notices] = reply.content.flatMap(row => row.type === 'text' ? [row.text] : []);
  if (text === undefined) throw new Error('Missing tool response');
  return { isError: reply.isError === true, text, notices };
};
const call = async (tools: Client, actionId: string, input: unknown) => {
  const { isError, text } = await callWithNotices(tools, actionId, input);
  return { isError, text };
};

type HomeRoutes = NonNullable<Parameters<typeof withAdmittedSessionRun>[0]['registerHomeRoutes']>;
/** Home's own answers about the one computer and Session. */
const homeRoutes = (keepsWhatTheSessionWrites: boolean, agentState?: import('@/api/types').AgentState): HomeRoutes => home => {
  const machine = { active: true, activeAt: Date.now(), revokedAt: null, replacedByMachineId: null, ...MachinePublishedRowV1Schema.parse({ id: 'admitted-machine', installationId: 'admitted-installation', metadata: null, metadataVersion: 0,
    daemonState: null, daemonStateVersion: 0, storageMode: 'plain', kind: 'persistent',
    keyBasis: { dataEncryptionKey: null, metadataVersion: 0, daemonStateVersion: 0 },
    access: { custodian: { accountId: 'alice', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } }) };
  home.get('/v1/machines/admitted-machine', async () => ({ machine }));
  home.post('/v1/machines/read-batch', async () => ({ results: [{ machineId: machine.id, status: 'found', machine }] }));
  let row = { ...createSessionRecordFixture({ id: 'admitted-session', encryptionMode: 'plain',
    active: true, share: null, metadata: JSON.stringify(createTestMetadata({ machineId: 'admitted-machine' })),
    ...(agentState ? { agentState: JSON.stringify(agentState) } : {}) }) };
  home.get('/v2/sessions/admitted-session', async () => ({ session: row }));
  if (!keepsWhatTheSessionWrites) return;
  // The Session keeps the questions its Runs ask.
  home.patch('/v2/sessions/admitted-session', async request => {
    const patch = SessionMetadataTuplePatchV1Schema.parse(request.body);
    if (patch.mode === 'shared_editor') throw new Error('Expected the owner to write');
    const target = patch.mode === 'owner_migration' ? patch.target : patch;
    row = { ...row, metadataLayoutVersion: 1, metadata: target.sharedMetadata.ciphertext, metadataVersion: row.metadataVersion + 1,
      ownerMetadata: target.ownerMetadata, agentState: target.agentState.ciphertext, agentStateVersion: row.agentStateVersion + 1 };
    return { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: row.metadataVersion }, agentState: { version: row.agentStateVersion } };
  });
};
const registerHomeRoutes = homeRoutes(false);

/** A person's own Role that may delegate but not change the workspace. */
const readRoleSources = createRoleSourceReader({ readPluginRoles: () => [{ pluginId: 'test.roles', localId: 'careful', role: { name: 'Careful',
  instructions: roleInstructionsFromTextV1('Do not change the workspace.'), runsAs: { kind: 'background_run', intent: 'delegate' },
  workspaceWrites: 'deny', secondOpinion: 'off', enabled: true } }, { pluginId: 'test.roles', localId: 'careful-session', role: { name: 'Careful Session',
  instructions: roleInstructionsFromTextV1('Do not change the workspace.'), runsAs: { kind: 'session' },
  workspaceWrites: 'deny', secondOpinion: 'off', enabled: true } }] });

type Fixture = Parameters<Parameters<typeof withAdmittedSessionRun>[0]['run']>[0];
const executeWitnessedAction = (
  actionId: string, input: unknown, witness: Pick<NativeAgentNewTurnAdmissionWitness, 'agentStartCaller' | 'actionRequestAttributionV1'>,
) => createActionExecutor({}).execute(actionId, input, { surface: 'mcp', defaultSessionId: 'admitted-session',
  runtimeAccountId: 'alice', serverId: 'home', ...(witness.agentStartCaller ? { actionCaller: witness.agentStartCaller } : {}),
  ...(witness.actionRequestAttributionV1 ? { actionRequestAttributionV1: witness.actionRequestAttributionV1 } : {}) });

const accountTools: NonNullable<Parameters<typeof withAdmittedSessionRun>[0]['tools']> = {
  executeAccountAction: operation => executeWitnessedAction(operation.actionId, operation.input, operation.witness),
};

function typedReceipt(accountId: string) {
  return { v: 1, issuer: 'authenticatedAccount', actorAccountId: accountId,
    sessionRelationship: accountId === 'alice' ? 'owner' : 'sharedEditor' } as const;
}

/** The test Home supplies only an authenticated text row. The Session resolves who its turn is for. */
async function admitTypedTurn(requester: ReturnType<typeof createTurnRequester>, persona: Readonly<{ serverId: string; sessionId: string }>,
  accountId: string, localId: string) {
  const inputAdmissionReceipt = typedReceipt(accountId);
  const text = 'Start a Run for this.';
  const actionRequestAttributionV1 = deriveSessionInputActionRequestAttributionV1({
    requestRef: localId, persona, messageRole: 'user', origin: null, inputAdmissionReceipt,
  });
  const nobodyTyped = !requester.observe({ role: 'user', localId, content: { type: 'text', text },
    inputAdmissionReceipt, actionRequestAttributionV1 });
  return await requester.resolve({ text, localId, nobodyTyped, actionRequestAttributionV1 });
}

/** The tools of the Session's own Agent, in a turn the named Account asked for. */
const openSessionAgent = async ({ session, directory, credentials, agentIdentity }: Fixture, accountId: string | null, turnId = 'turn-1',
  permissionMode: 'default' | 'yolo' = 'yolo', turnRequester = createTurnRequester(session),
  homeId = session.getServerBinding().serverId) => {
  const persona = { serverId: homeId, sessionId: session.sessionId };
  // The Session's own turn: the Home's receipt names who sent the message, and the native host admits it.
  const turn = createNativeAgentSessionOperations({
    async send() { return { status: 'admitted' }; }, watch: () => ({ dispose() {} }), dispose() {},
  }, session.sessionId, undefined, undefined, undefined, undefined, undefined, {
    context: {} as AgentSessionRuntimeContext, cwd: directory, connectedAccounts: [],
    capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
    cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
  });
  const attribution = accountId === null ? undefined : await admitTypedTurn(turnRequester, persona, accountId, `message-${turnId}`);
  await turn.sendTurnPrompt('Start a Run for this.', { localId: `message-${turnId}`, turnId, userMessageSeq: 1, userMessageSeqs: [1],
    agentStartCaller: { kind: 'session', sessionId: session.sessionId, starterDepth: 0, turnDepth: 0 },
    causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
    actionRequestAttributionV1: attribution });
  // The Session runs on its Agent's default, so a child that takes the Session's model instead of its Run's shows.
  const readAppliedChildSelection = async () => ({ status: 'applied' as const, backendTarget: { kind: 'agent' as const, identity: agentIdentity },
    modelId: null, connectedServices: null });
  const roles = createSessionRoleContext({ readMetadata: () => session.getMetadataSnapshot(), readRoleSources, readAppliedChildSelection,
    readOrganization: async () => ({ manager: null, origin: null }), readAccountRoleOverrides: () => ({ status: 'ready', overrides: {} }) });
  const tools = createHappierMcpServer(applyRunnerMcpSessionContext(session, {
    getSessionRoleContext: () => roles, readRoleSources,
    getBackendTarget: () => ({ kind: 'agent', identity: agentIdentity }),
    getPermissionMode: () => permissionMode,
    getActiveTurnAdmissionWitness: () => turn.readActiveTurnAdmissionWitness?.() ?? null,
    getActiveTurnPermissionWitness: () => turn.readActiveTurnAdmissionWitness?.() ?? null,
  }), { authorityScope: 'account', credentials, sessionCredentials: credentials });
  const client = new Client({ name: 'session-agent', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await tools.mcp.connect(serverTransport);
  await client.connect(clientTransport);
  return { client, readWitness: () => turn.readActiveTurnAdmissionWitness?.(), async close() { await client.close(); await tools.mcp.close(); await turn.resetOrDisposeRuntime(); } };
};

/** Every Run's Agent does this with the tools it was given, then finishes. */
const serveRunAgents = (
  fixture: Fixture,
  work: (tools: Client, opened: AgentSessionOpenRequest, context: AgentSessionRuntimeContext, turn: Readonly<{ wokenByHelper: boolean; workAuthority: AgentSessionSendRequest['causalPermissionAuthority'] }>) => Promise<void>,
  answer: object = { summary: 'Done.', deliverables: [] },
) => {
  const failures: unknown[] = [];
  fixture.nativeOpen.mockImplementation(async (opened, context) => {
    let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    let sequence = 0;
    const emit = (event: Record<string, unknown>) => listener?.({ ...event, sessionId: opened.sessionId, sequence: ++sequence,
      emittedAtMs: Date.now() } as AgentSessionRuntimeEvent);
    return {
      watch(next) { listener = next; emit({ kind: 'provider-session-id', providerSessionId: `native-${opened.sessionId}` });
        return { dispose() { listener = undefined; } }; },
      async send(request) {
        const { turnId } = request.delivery;
        emit({ kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery });
        emit({ kind: 'turn-start', turnId, startedBy: 'host' });
        void (async () => {
          const bridge = opened.mcpServers?.happier;
          if (!bridge || !('command' in bridge)) throw new Error(`Missing Run tools: ${JSON.stringify(opened.mcpServers)}`);
          const tools = await connectSessionMcpClient({ ...await readSessionMcpContextFromEnvironment(bridge.env ?? {}),
            bearerToken: bridge.env?.[SESSION_MCP_BEARER_ENV] });
          try {
            await work(tools.client, opened, context, {
              wokenByHelper: request.input.text?.includes('<worker_update>') === true,
              workAuthority: request.causalPermissionAuthority,
            });
          }
          finally { await tools.close(); }
        })().catch(error => { failures.push(error); }).finally(() => {
          emit({ kind: 'message-delta', turnId, channel: 'assistant', text: JSON.stringify(answer) });
          emit({ kind: 'turn-complete', turnId });
        });
        return { status: 'admitted' };
      },
      async cancel(request) { emit({ kind: 'turn-cancelled', turnId: request.turnId, cause: request.reason });
        return { status: 'requested', turnId: request.turnId }; },
      async dispose() {},
    } satisfies AgentSessionRuntime;
  });
  return failures;
};

it.each([
  { starter: 'alice', nextWriter: null, status: 'succeeded' },
  { starter: 'alice', nextWriter: null, status: 'failed' },
  { starter: 'alice', nextWriter: 'guest', status: 'succeeded' },
  { starter: 'guest', nextWriter: 'alice', status: 'succeeded' },
  { starter: null, nextWriter: null, status: 'succeeded' },
  { starter: null, nextWriter: null, status: 'failed' },
  { starter: null, nextWriter: 'guest', status: 'succeeded' },
])('wakes on behalf of the Session Agent’s requester ($starter, later $nextWriter, $status)', async ({ starter, nextWriter, status }) => {
  const typedRows: ReturnType<typeof createTurnInputFixture>[] = [];
  if (starter) typedRows.push(createTurnInputFixture({ localId: 'message-start-helper', inputAdmissionReceipt: typedReceipt(starter) }));
  await withAdmittedSessionRun({ resume: true, parentPermissionMode: 'read-only',
    parentMetadata: { machineId: 'admitted-machine' }, registerHomeRoutes(home) {
      registerHomeRoutes(home);
      home.get('/v1/sessions/admitted-session/messages', async () => ({
        messages: [...typedRows].reverse(), hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
      }));
    }, async run(fixture) {
    const { session, agentIdentity } = fixture;
    const turnRequester = createTurnRequester(session);
    const child = createNativeSessionBoundary();
    fixture.nativeOpen.mockImplementationOnce(child.open);
    const parent = await openSessionAgent(fixture, starter, 'start-helper', 'default', turnRequester);
    try {
      const result = await call(parent.client, 'execution.run.start', {
        intent: 'delegate', backendTarget: { kind: 'agent', identity: agentIdentity }, instructions: 'Inspect the workspace.',
        permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
        modelSelection: null, connectedServices: null, notifyParentOnCompletion: true,
      });
      expect(result, result.text).toMatchObject({ isError: false });
      const { runId } = ExecutionRunStartResponseSchema.parse(JSON.parse(result.text));
      await child.waitForInputs(1);
      const persona = { sessionId: session.sessionId, serverId: session.getServerBinding().serverId };
      const writerAfterStart = nextWriter ?? (starter === null ? 'alice' : null);
      if (writerAfterStart) {
        typedRows.push(createTurnInputFixture({ seq: typedRows.length + 1, localId: 'next-writer', inputAdmissionReceipt: typedReceipt(writerAfterStart) }));
        await admitTypedTurn(turnRequester, persona, writerAfterStart, 'next-writer');
      }
      if (status === 'failed') child.end({ cause: 'processExited', retryable: false, diagnostic: {
        code: 'usage_limit', message: 'Test quota exhausted.', severity: 'error',
      } });
      else child.complete();
      const signal = new AbortController().signal;
      await vi.waitFor(async () => {
        expect((await session.prepareExecutionRunWorkerUpdates({ signal })).map(item => item.update.workerId)).toContain(runId);
      }, { timeout: 60_000 });
      const notice = await session.takeExecutionRunWorkerUpdate(signal);
      expect(notice?.update).toMatchObject({ workerId: runId, ownerState: status });
      if (!notice) throw new Error('Expected the retained Run result');
      const wake = { text: '', localId: notice.localId, actionRequestAttributionV1: notice.actionRequestAttributionV1,
        hostContextOnly: { ...notice, commitHostEvent: async () => undefined } };
      const attribution = await turnRequester.resolve(wake);
      if (starter) expect(attribution?.requester?.accountId).toBe(starter);
      const refused = starter === 'guest' || starter === null && nextWriter !== null;
      expect(readAccountChangeRefusalV1({ actionRequestAttributionV1: attribution, runtimeAccountId: 'alice' })?.errorCode)
        .toBe(refused ? 'permission_denied' : undefined);
      if (starter === null && !nextWriter) {
        const reopened = await resolveReopenedTurnRequester({
          wake, serverUrl: fixture.serverHttpBaseUrl, persona, ownAccountId: 'alice', token: fixture.credentials.token,
        });
        expect(reopened?.requester?.accountId).toBe('alice');
        expect(readAccountChangeRefusalV1({ actionRequestAttributionV1: reopened, runtimeAccountId: 'alice' })).toBeNull();
      }
    } finally { await parent.close(); }
  } });
}, 60_000);

it('keeps the finding open when an attached reviewer tries to accept', async () => {
  const { updateMachineRegistration } = await import('@/daemon/machineIdentity/machineRegistrationStore');
  await updateMachineRegistration(() => ({ machineId: 'admitted-machine' }));
  const comment = ReviewCommentV1Schema.parse({
    v: 1, id: 'finding', accountId: 'alice', sessionId: 'admitted-session', workspace: { machineId: 'admitted-machine', path: '/repository' },
    findingIdentity: 'a'.repeat(64), body: 'A finding requiring a decision', bodyVersion: 1, edits: [],
    anchor: { kind: 'file', filePath: 'review.ts' }, snapshot: { kind: 'none', capturedAt: 1 },
    author: { kind: 'user', userId: 'alice' }, state: 'open', flags: {}, dispositions: {},
    threadId: 'finding', transitions: [], createdAt: 1, updatedAt: 1, serverRevision: 1,
  });
  const { structural, sensitive } = splitReviewCommentV1(comment);
  let finding = { v: 1 as const, structural,
    sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({ structural, sensitive, mode: 'plain' }) };
  let prepared: typeof structural | undefined;
  const transition = { workspace: comment.workspace!, commentId: 'finding', expectedServerRevision: 1, expectedState: 'open',
    toState: 'open', reviewTriageStatus: 'accept', clientMutationId: 'session-verdict' } as const;

  await withAdmittedSessionRun({ resume: true, parentPermissionMode: 'yolo', tools: accountTools,
    parentMetadata: { machineId: 'admitted-machine' },
    registerHomeRoutes(home, owner) {
      registerActionHttpBodyBoundary(home);
      registerHomeRoutes(home, owner);
      home.get('/v1/reviews/comments', async () => ({ items: [finding], cursor: null }));
      home.post('/v1/reviews/comments/mutations/prepare', async request => {
        const principal = ReviewCommentPrincipalHeaderV1Schema.parse(JSON.parse(Buffer.from(
          String(request.headers[REVIEW_COMMENT_PRINCIPAL_HEADER_V1]), 'base64url').toString('utf8')));
        expect(principal).toMatchObject({ actor: { kind: 'agent', sessionId: 'admitted-session' }, proof: { method: 'POST' } });
        const body = ReviewCommentPrepareMutationRequestV1Schema.parse(request.body);
        const { records, failed } = deriveReviewCommentStructuralMutationV1({ mutation: body.mutation, accountId: 'alice',
          actor: principal.actor, current: [finding.structural], runtime: { now: () => 2, createId: prefix => `${prefix}-1` } });
        prepared = records[0]?.structural;
        return { v: 1, request: body, receipt: 'session-verdict', failed, replayed: false,
          records: records.map(item => ({ ...item, previous: { structural: finding.structural,
            source: { v: 1, layout: 'canonical_v1', envelope: finding.sensitiveEnvelope } } })) };
      });
      home.post('/v1/reviews/comments/mutations/commit', async request => {
        const commit = ReviewCommentCommitMutationRequestV1Schema.parse(request.body);
        const updated = commit.records[0];
        if (!prepared || updated?.commentId !== prepared.id) throw new Error('Review transition was not prepared');
        finding = { v: 1, structural: prepared, sensitiveEnvelope: updated.sensitiveEnvelope };
        return { v: 1, comments: [finding], failed: [], replayed: false };
      });
    },
    async run(fixture) {
      const sessionAgent = await openSessionAgent(fixture, 'alice');
      try {
        const reviewerAnswered: string[] = [];
        const failures = serveRunAgents(fixture, async tools => {
          const denied = await call(tools, 'reviews.comments.transition', transition);
          expect(denied).toMatchObject({ isError: true, text: expect.stringContaining('permission_exceeds_ceiling') });
          reviewerAnswered.push(denied.text);
          const triage = await call(tools, 'execution.run.action', { sessionId: 'admitted-session', runId: 'stale-review-run',
            actionId: 'review.triage', input: { findings: [{ id: 'existing', commentId: 'finding', status: 'accept' }] } });
          expect(triage).toMatchObject({ isError: true, text: expect.stringContaining('permission_exceeds_ceiling') });
        }, { summary: 'Reviewed.', overviewMarkdown: 'Reviewed.', findings: [], questions: [], assumptions: [] });
        const launch = await call(sessionAgent.client, 'execution.run.start', {
          intent: 'review', backendTarget: { kind: 'agent', identity: fixture.agentIdentity }, instructions: 'Review the code.',
          permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
          modelSelection: null, connectedServices: null,
        });
        expect(launch, launch.text).toMatchObject({ isError: false });
        const { runId } = ExecutionRunStartResponseSchema.parse(JSON.parse(launch.text));
        await vi.waitFor(async () => expect(await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId },
          { callerAuthority: 'present_user' })).toMatchObject({ run: { status: 'succeeded' } }), { timeout: 30_000 });
        expect(failures).toEqual([]);
        expect(reviewerAnswered).toHaveLength(1);
        expect(finding.structural).toMatchObject({ state: 'open', serverRevision: 1 });
        expect(finding.structural.reviewTriageStatus).toBeUndefined();

      } finally {
        await sessionAgent.close();
      }
    },
  });
}, 60_000);

it('runs a read-only planning helper, returns its plan, and refuses writes or another launch', { timeout: 60_000 }, async () => {
  const parentMetadata = applyAcpSessionModeIntentSessionMetadata(
    createTestMetadata({ machineId: 'admitted-machine', flavor: 'claude' }), { v: 1, modeId: 'plan', updatedAt: 1 },
  );
  await withAdmittedSessionRun({ resume: true, tools: accountTools, parentMetadata, registerHomeRoutes,
    async run(fixture) {
      const parent = await openSessionAgent(fixture, 'alice');
      const start = {
        backendTargetKeys: [buildBackendTargetKeyV2({ kind: 'agent', identity: fixture.agentIdentity })],
        instructions: 'Inspect the workspace and propose a plan.',
        permissionMode: 'read_only',
      };
      const childAnswers: Awaited<ReturnType<typeof call>>[] = [];
      const failures = serveRunAgents(fixture, async (tools, opened, context) => {
        expect(opened.configuration?.workspaceWrites).toBe('deny');
        childAnswers.push(await call(tools, 'subagents.plan.start', start));
        await expect(context.services.interactions.requestApproval({
          kind: 'approval', title: 'Start a native helper',
          subject: { kind: 'tool', name: 'Agent', toolCallId: 'native-helper', input: { prompt: 'Start another helper' } },
        })).resolves.toMatchObject({ status: 'unavailable' });
      }, { summary: 'Inspect before editing', sections: [] });
      try {
        const refused = await call(parent.client, 'subagents.plan.start', { ...start, permissionMode: 'workspace_write' });
        expect(refused).toMatchObject({ isError: true, text: expect.stringContaining('permission_exceeds_ceiling') });
        const started = await call(parent.client, 'subagents.plan.start', start);
        expect(started, started.text).toMatchObject({ isError: false });
        const output = JSON.parse(started.text);
        expect(output).toMatchObject({ results: [{ ok: true, result: { runId: expect.any(String) } }] });
        const { runId } = ExecutionRunStartResponseSchema.parse(output.results[0].result);
        await vi.waitFor(async () => {
          expect(await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId, includeStructured: true },
            { verifiedPeerAuthority: 'present_user' })).toMatchObject({
              run: { status: 'succeeded' },
              structuredMeta: { kind: 'plan_output.v1', payload: { summary: 'Inspect before editing' } },
            });
        }, { timeout: 15_000 });
        expect(failures).toEqual([]);
        expect(childAnswers).toMatchObject([{ isError: true, text: expect.stringContaining('permission_exceeds_ceiling') }]);
      } finally {
        await parent.close();
      }
    },
  });
});

it('starts a planning helper only after the person starts the open plan offer', { timeout: 60_000 }, async () => {
  const parentAgentState: import('@/api/types').AgentState = { waitingSessionPlanOfferV1: {
    offer: { offerId: 'waiting', mode: 'wait', plan: { summary: 'Plan', sections: [] }, held: false, status: 'waiting' },
    responseTarget: { sourceTurnId: 'offer-turn' },
    createdAt: 1,
  } };
  await withAdmittedSessionRun({ resume: true, tools: accountTools, parentMetadata: { flavor: 'pi' },
    parentAgentState, registerHomeRoutes: homeRoutes(true, parentAgentState),
    async run(fixture) {
      const parent = await openSessionAgent(fixture, 'alice');
      const start = {
        backendTargetKeys: [buildBackendTargetKeyV2({ kind: 'agent', identity: fixture.agentIdentity })],
        instructions: 'Inspect the workspace and propose a plan.',
        permissionMode: 'read_only',
      };
      const failures = serveRunAgents(fixture, async () => {}, { summary: 'Inspect before editing', sections: [] });
      try {
        const blocked = await call(parent.client, 'subagents.plan.start', start);
        expect(blocked).toMatchObject({ isError: true, text: expect.stringContaining('permission_exceeds_ceiling') });
        expect(blocked.text).toContain('The plan is waiting. The person starts it on the card.');
        const response = await fixture.rpc.handleRequest({
          method: `${fixture.session.sessionId}:${SESSION_RPC_METHODS.SESSION_PLAN_OFFER_RESPOND_V1}`,
          params: { offerId: 'waiting', decision: 'start' },
          actingAccountId: 'alice', callerAuthority: 'present_user',
          authorization: { kind: 'session.write', sessionId: fixture.session.sessionId },
        }, undefined, 'authenticated_home_socket');
        expect(response, JSON.stringify(response)).toMatchObject({ ok: true });
        const accepted = await call(parent.client, 'subagents.plan.start', start);
        expect(accepted, accepted.text).toMatchObject({ isError: false });
        const output = JSON.parse(accepted.text);
        expect(output).toMatchObject({ results: [{ ok: true, result: { runId: expect.any(String) } }] });
        const { runId } = ExecutionRunStartResponseSchema.parse(output.results[0].result);
        await vi.waitFor(async () => {
          expect(await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId },
            { verifiedPeerAuthority: 'present_user' })).toMatchObject({ run: { status: 'succeeded' } });
        }, { timeout: 15_000 });
        expect(failures).toEqual([]);
      } finally {
        await parent.close();
      }
    },
  });
});

it('limits the Agent of a colleague’s Run just like the Agent answering their message', async () => {
  await withAdmittedSessionRun({ resume: true, agentNativeHome: true, tools: accountTools,
    parentPermissionMode: 'yolo', parentModel: { modelId: null },
    parentMetadata: { machineId: 'admitted-machine' }, registerHomeRoutes,
    async run(fixture) {
      const { session, directory, rpc } = fixture;
      const sessionId = session.sessionId;
      const start = { sessionId, intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
        instructions: 'Do the work.', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' };
      const accountRequests = [
        accountChanges[0],
        ['scm.commit.create', { cwd: directory, message: 'Save changes', scope: { kind: 'all-pending' } }],
      ] as const;
      const childStart = { ...start, permissionMode: 'read_only',
        secretReferenceOverlay: { v: 1, bindings: { TOKEN: { ref: 'owner-saved-secret' } } } };
      const ordinary = await openSessionAgent(fixture, 'colleague');
      let expected;
      try {
        const witness = ordinary.readWitness();
        if (!witness) throw new Error('Expected an admitted Session message');
        expected = await Promise.all(accountRequests.map(([id, input]) => executeWitnessedAction(id, input, witness)));
      } finally {
        await ordinary.close();
      }
      const refusalReasons = ['Ask the Session owner', 'carries a person’s name'];
      expect(expected).toMatchObject(refusalReasons.map(reason => ({
        ok: false, errorCode: 'permission_denied', error: expect.stringContaining(reason),
      })));

      const answers: Awaited<ReturnType<typeof call>>[] = [];
      const children: Awaited<ReturnType<typeof call>>[] = [];
      const failures = serveRunAgents(fixture, async tools => {
        for (const [id, input] of accountRequests) {
          answers.push(await call(tools, id, input));
        }
        children.push(await call(tools, 'execution.run.start', childStart));
      });
      const started = await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_START, start, {
        verifiedPeerAuthority: 'present_user',
        localActionContext: { surface: 'rpc', authority: 'present_user',
          admittedSessionRunStarter: { sessionId, accountId: 'colleague', useSessionSelection: true } },
      });
      expect(started, JSON.stringify(started)).toMatchObject({ runId: expect.any(String) });
      const { runId } = ExecutionRunStartResponseSchema.parse(started);
      const control = { verifiedPeerAuthority: 'present_user' } as const;
      try {
        await vi.waitFor(async () => {
          const state = await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId }, control);
          expect([failures, children.length], JSON.stringify(state)).toEqual([[], 1]);
        }, { timeout: 25_000 });
        expect(answers).toMatchObject(refusalReasons.map(reason => ({
          isError: true, text: expect.stringContaining(reason),
        })));
        expect(children).toMatchObject([{ isError: true, text: expect.stringContaining('Ask the Session owner') }]);
      } finally {
        await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId }, control);
      }
    },
  });
}, 90_000);

it('gives both ways of starting a Crew subagent the tools its Preset or custom row chose', async () => {
  const presetId = 'crew-tools';
  const capabilitySelection = { mcp: { v: 1 as const, managedServersEnabled: true,
    forceIncludeServerIds: ['crew_on'], forceExcludeServerIds: ['crew_off'] } };
  const crew = applySessionCrewRowEditV1(applySessionCrewRowEditV1({}, 'admitted-session', { kind: 'upsert', row: {
    rowId: 'preset', as: 'subagent', label: 'Preset', job: 'Check the tools.',
    setup: { kind: 'preset', presetId, presetName: 'Crew tools' },
  } }), 'admitted-session', { kind: 'upsert', row: {
    rowId: 'custom', as: 'subagent', label: 'Custom', job: 'Check the tools.',
    setup: { kind: 'custom', setup: SessionSetupBodyV1Schema.parse({ capabilitySelection }) },
  } });
  const catalog = McpServerCatalogV1Schema.parse({ v: 1,
    servers: ['crew_on', 'crew_off'].map(id => ({
      id, name: id, transport: 'http', remote: { url: `https://${id.replace('_', '-')}.example.test/mcp`, headers: {} },
      env: {}, createdAt: 1, updatedAt: 1,
    })),
    bindings: [{ id: 'default-tool', serverId: 'crew_off', enabled: true, target: { t: 'allMachines' }, createdAt: 1, updatedAt: 1 }],
  });
  await withAdmittedSessionRun({ resume: true, tools: accountTools,
    parentMetadata: { ...crew, machineId: 'admitted-machine' },
    registerHomeRoutes(home, owner) {
      registerHomeRoutes(home, owner);
      registerOwnPresets(presetId, 'CREW_TEST_VALUE', capabilitySelection)(home);
      home.addHook('preValidation', async (request, reply) => {
        if (request.url === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) {
          return reply.send({ status: 'present', revision: 1, content: { t: 'plain', v: catalog } });
        }
      });
    },
    registerArtifactHome(home, { accountId }) { registerPlainArtifactRoutes(home, accountId); },
    async run(fixture) {
      const parent = await openSessionAgent(fixture, 'alice');
      const backendTarget = { kind: 'agent', identity: fixture.agentIdentity } as const;
      const runInput = { intent: 'delegate', backendTarget, permissionMode: 'yolo',
        retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', instructions: 'Check the tools.' };
      const delegateInput = { backendTargetKeys: [buildBackendTargetKeyV2(backendTarget)],
        instructions: runInput.instructions, permissionMode: runInput.permissionMode };
      const opened: string[][] = [];
      const failures = serveRunAgents(fixture, async (_tools, request) => {
        opened.push(Object.keys(request.mcpServers ?? {}).filter(name => name === 'crew_on' || name === 'crew_off'));
      });
      const cases = [
        ['execution.run.start', runInput, ['crew_off']],
        ...['preset', 'custom'].flatMap(crewRowId => [
          ['execution.run.start', { ...runInput, crewRowId }, ['crew_on']],
          ['subagents.delegate.start', { ...delegateInput, crewRowId }, ['crew_on']],
        ] as const),
      ] as const;
      try {
        for (const [index, [actionId, input, expected]] of cases.entries()) {
          const started = await call(parent.client, actionId, input);
          expect(started, `${actionId} ${JSON.stringify(input)}: ${started.text}`).toMatchObject({ isError: false });
          await vi.waitFor(() => expect([failures, opened.length]).toEqual([[], index + 1]), { timeout: 10_000 });
          expect.soft(opened[index], `${actionId} ${JSON.stringify(input)}`).toEqual(expected);
        }
      } finally { await parent.close(); }
    },
  });
}, 120_000);

/** A Run's Agent still works while its helpers finish, so each answer waits for the Run's own next turn. */
const waitForReturnedAnswers = async (started: readonly Awaited<ReturnType<typeof call>>[]) => {
  const runIds = started.map(reply => ExecutionRunStartResponseSchema.parse(JSON.parse(reply.text)).runId);
  await vi.waitFor(async () => {
    for (const runId of runIds) expect((await readRetainedExecutionRunRecord(runId))?.state.status).toBe('succeeded');
    expect((await readPendingExecutionRunWorkerUpdates()).filter(row => runIds.includes(row.update.workerId))).toEqual([]);
  }, { timeout: 60_000, interval: 200 });
};

it.each([
  { sender: 'a guest', accountId: 'guest', refused: true },
  { sender: 'the owner', accountId: 'alice', refused: false },
])('a Run keeps the person who asked for it: $sender', async ({ accountId, refused }) => {
  await withAdmittedSessionRun({ resume: true, accountSettings: { workDepthLimit: 2 }, tools: accountTools,
    parentMetadata: { machineId: 'admitted-machine' }, registerHomeRoutes, async run(fixture) {
    const parent = await openSessionAgent(fixture, accountId);
    // The first Run starts two helpers; theirs would pass the depth limit. The first answer wakes it, and it starts one more.
    type Turn = { turn: 'starter' | 'helper' | 'woken'; model: string | null | undefined; replies: Awaited<ReturnType<typeof call>>[]; children: Awaited<ReturnType<typeof call>>[] };
    const runs: Turn[] = [];
    const turnsOf = (turn: Turn['turn']) => runs.filter(run => run.turn === turn);
    const start = { intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity }, instructions: 'Tidy the Account.',
      permissionMode: 'yolo', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' };
    const failures = serveRunAgents(fixture, async (tools, opened, _context, { wokenByHelper }) => {
      const run: Turn = { turn: wokenByHelper ? 'woken' : runs.length === 0 ? 'starter' : 'helper',
        model: opened.configuration?.model.value, replies: [], children: [] };
      const wokenBefore = turnsOf('woken').length > 0;
      runs.push(run);
      for (const [actionId, input] of accountChanges) run.replies.push(await call(tools, actionId, input));
      for (const choice of run.turn === 'starter' ? [{}, { modelId: 'chosen-model' }] : run.turn === 'woken' && wokenBefore ? [] : [{}]) {
        run.children.push(await call(tools, 'execution.run.start', { ...start, ...choice }));
      }
      if (run.turn !== 'helper') await waitForReturnedAnswers(run.children.filter(child => !child.isError));
    });
    try {
      const started = await call(parent.client, 'execution.run.start', { ...start, modelId: 'run-model' });
      expect(started, JSON.stringify([started.text, fixture.readHomeBoundary(), fixture.daemonObservations])).toMatchObject({ isError: false });
      const childrenOf = (turn: Turn['turn']) => turnsOf(turn).map(run => run.children.map(child => child.isError ? child.text : 'started'));
      const pastDepth = [expect.stringContaining('work_depth_exceeded')];
      await vi.waitFor(() => { expect([failures, childrenOf('starter'), childrenOf('helper'), childrenOf('woken').flat()])
        .toEqual([[], [['started', 'started']], [pastDepth, pastDepth, pastDepth], ['started']]); }, { timeout: 120_000 });
      await vi.waitFor(() => expect(runs.map(run => run.replies.length)).toEqual(runs.map(() => accountChanges.length)), { timeout: 20_000 });
      expect(turnsOf('helper').map(run => run.model).sort()).toEqual(['chosen-model', 'run-model', 'run-model']);
      expect(new Set([...turnsOf('starter'), ...turnsOf('woken')].map(run => run.model))).toEqual(new Set(['run-model']));
      const refusal = expect.objectContaining({ isError: true, text: expect.stringContaining('Ask the Session owner to send this request') });
      for (const run of runs) {
        expect.soft(run.replies, run.turn).toEqual(accountChanges.map(() => refused ? refusal : expect.not.objectContaining({
          text: expect.stringContaining('Ask the Session owner to send this request') })));
      }
      // Reopening a Run after a restart reads its stored start.
      for (const [reply, depth] of [[started, 1], ...[...turnsOf('starter'), ...turnsOf('woken')]
        .flatMap(run => run.children.map(child => [child, 2] as const))] as const) {
        const { runId } = JSON.parse(reply.text) as { runId: string };
        expect.soft((await readRetainedExecutionRunRecord(runId))?.state).toMatchObject({ depth, launch: {
          actionRequestAttributionV1: { requester: { accountId } }, workPermissionAuthority: { admittedPermissionCeiling: 'yolo' } } });
      }
    } finally { await parent.close(); }
  } });
}, 200_000);

/** The daemon's side of starting a Session: it asks the caller's own host over the private RPC. Only that socket and the launch are replaced. */
const startSessionInDaemon = (readFixture: () => Fixture, spawned: Parameters<ActionExecutorDeps['sessionSpawnNew']>[0][],
  result: SessionSpawnNewResultV1 | (() => SessionSpawnNewResultV1) = { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' }):
  NonNullable<Parameters<typeof withAdmittedSessionRun>[0]['tools']> => ({ async executeAccountAction(operation) {
  const { credentials, rpc, session, agentIdentity } = readFixture();
  const { witness } = operation;
  const reply = typeof result === 'function' ? result() : result;
  const agentsBackendsList: NonNullable<ActionExecutorDeps['agentsBackendsList']> = async () => ({ items: [{ enabled: true,
    targetKey: buildBackendTargetKeyV2({ kind: 'agent', identity: agentIdentity }), label: 'Agent' }] }) as never;
  const resolveAgentStartContext = createCliAgentStartContext({ token: credentials.token, credentials, sessionId: 'daemon',
    actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }) }, {
    prepareAccountRoleOverrides: async () => {}, readReadyAccountRoleOverrides: async () => ({ status: 'ready', overrides: {} }), readRoleSources,
    resolveActionCallerSession: async context => await resolveCliActionCallerSession({ context, credentials, boundSessionId: 'daemon',
      resolveTransportForSession: id => resolveSessionTransportContext({ reason: 'requester-binding', credentials, idOrPrefix: id }),
      callSessionRpcForTransport: async (_transport, method, input) => await rpc.invokeLocal(method, input) }),
  }, () => ({ agentsBackendsList }) as ActionExecutorDeps);
  const actionsSettings = createActionSettingsProvider({ accountSettings: accountSettingsParse({}), credentials });
  return await createActionExecutor({ resolveAgentStartContext, agentsBackendsList,
    readApprovalProfile: id => actionsSettings.readApprovalProfile!(id), sessionSpawnNew: async input => {
    spawned.push(input);
    return reply.type === 'pending' && reply.sessionId && input.initialInput && input.sessionCreationTag
      ? { ...reply, initialInputLocalId: buildSessionSpawnInitialInputLocalIdV1({ sessionCreationTag: input.sessionCreationTag }) }
      : reply;
  } } as unknown as ActionExecutorDeps).execute(operation.actionId, operation.input, { surface: 'mcp', authority: 'account_automation',
    defaultSessionId: session.sessionId, runtimeAccountId: 'alice', serverId: 'home', bypassApprovals: true,
    approvalProfileId: resolveSessionApprovalProfileReferenceV1(session.getMetadataSnapshot() ?? {}, witness.causalPermissionAuthority),
    approvalProfileTeamOrGroupDerived: session.getMetadataSnapshot()?.approvalProfileTeamOrGroupDerived === true,
    ...(reply.type === 'success' || reply.type === 'pending' && reply.sessionId
      ? await readRunSessionStartContext(operation, session.sessionId, credentials) : undefined),
    ...(operation.executionRun ? { runtimeRunId: operation.executionRun.runId, runtimeRunOccurrenceId: operation.executionRun.occurrenceId } : {}),
    ...(witness.agentStartCaller ? { actionCaller: witness.agentStartCaller } : {}),
    ...(witness.actionRequestAttributionV1 ? { actionRequestAttributionV1: witness.actionRequestAttributionV1 } : {}),
    callerPermissionMode: witness.callerPermissionMode ?? null, causalPermissionAuthority: witness.causalPermissionAuthority ?? null,
    sessionInputSource: { sourceSessionId: session.sessionId, sourceTurnId: witness.turnId, via: 'action' } });
} });

/** Runs `roads` from the Agent of one Run and returns what each started. */
const startFromRun = async (caller: Readonly<Record<string, unknown>>,
  readRoads: (fixture: Fixture, start: Readonly<Record<string, unknown>>) => readonly (readonly [string, unknown])[],
  lead?: Pick<Parameters<typeof withAdmittedSessionRun>[0], 'parentMetadata' | 'accountSettings'>) => {
  const opened: AgentSessionOpenRequest['configuration'][] = [];
  const woken: AgentSessionOpenRequest['configuration'][] = [];
  const spawned: Parameters<ActionExecutorDeps['sessionSpawnNew']>[0][] = [];
  let fixture!: Fixture;
  const setup = { kind: 'custom' as const, setup: SessionSetupBodyV1Schema.parse({}) };
  const crew = applySessionCrewRowEditV1(applySessionCrewRowEditV1({}, 'admitted-session', { kind: 'upsert', row: { rowId: 'helper', label: 'Helper', as: 'subagent',
    job: 'Help out.', setup } }), 'admitted-session', { kind: 'upsert', row: { rowId: 'careful', label: 'Careful', as: 'subagent',
    job: 'Look, do not touch.', roleId: 'plugin:test.roles/careful-session', setup } });
  await withAdmittedSessionRun({ resume: true, tools: startSessionInDaemon(() => fixture, spawned),
    ...(lead?.accountSettings ? { accountSettings: lead.accountSettings } : {}),
    parentMetadata: { ...crew, ...lead?.parentMetadata, machineId: 'admitted-machine' }, registerHomeRoutes,
    registerArtifactHome: (home, { accountId }) => {
      const team = { kind: 'approval-profile.v1' as const, profile: { name: 'Team', actions: {} } };
      registerPlainArtifactRoutes(home, accountId).seed('team-policy',
        encodePlainArtifactStoredContent(buildApprovalProfileArtifactHeaderV1(team)), encodePlainArtifactStoredContent({ body: JSON.stringify(team) }));
    }, async run(current) {
    fixture = current;
    // The Session's launch hands its tools the reader of its own Roles.
    Object.assign(fixture.session, { readRoleSources });
    const parent = await openSessionAgent(fixture, 'alice');
    const start = { intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity }, instructions: 'Change the workspace.',
      permissionMode: 'yolo', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' };
    const roads = readRoads(fixture, start);
    const replies: Awaited<ReturnType<typeof call>>[] = [];
    const failures = serveRunAgents(fixture, async (tools, request, _context, { wokenByHelper }) => {
      // A helper's answer opens another turn of the Run that started it.
      if (wokenByHelper) { woken.push(request.configuration); return; }
      opened.push(request.configuration);
      if (opened.length === 1) for (const [actionId, input] of roads) replies.push(await call(tools, actionId, input));
    });
    try {
      const started = await call(parent.client, 'execution.run.start', { ...start, ...caller });
      expect(started, started.text).toMatchObject({ isError: false });
      await vi.waitFor(() => { expect([failures, replies.map(reply => reply.isError ? reply.text : 'started'), opened.length + spawned.length])
        .toEqual([[], roads.map(() => 'started'), 1 + roads.length]); }, { timeout: 150_000 });
    } finally { await parent.close(); }
  } });
  expect(woken).toEqual(woken.map(() => opened[0]));
  return { own: opened[0], runs: opened.slice(1), sessions: spawned };
};

it.each([
  { limit: 'no write access', caller: { roleId: 'plugin:test.roles/careful' }, child: {},
    run: { workspaceWrites: 'deny' }, session: { configuration: expect.objectContaining({ workspaceWrites: 'deny' }) } },
  { limit: 'the no write access of a Session Role on its subagent row', caller: { crewRowId: 'careful' }, child: {},
    run: { workspaceWrites: 'deny' }, session: { configuration: expect.objectContaining({ workspaceWrites: 'deny' }) } },
  { limit: 'a short tool list', caller: { allowedTools: ['Read', 'mcp__happier__*'], unlistedTools: 'deny' }, child: { allowedTools: ['Read', 'Bash'] },
    run: { allowedTools: ['Read'], unlistedTools: 'deny' }, session: { allowedTools: ['Read'], unlistedTools: 'deny' } },
])('a Run with $limit cannot start anything that may do more', async ({ caller, child, run, session }) => {
  const { own, runs, sessions } = await startFromRun(caller, ({ agentIdentity }, start) => [
    ['execution.run.start', { ...start, ...child }],
    ['execution.run.ensure_or_start', { start: { ...start, ...child } }],
    ['execution.run.start', { ...start, ...child, crewRowId: 'helper' }],
    // Delegating names no tools, so the child gets the caller's own list.
    ['subagents.delegate.start', { backendTargetKeys: [buildBackendTargetKeyV2({ kind: 'agent', identity: agentIdentity })],
      instructions: 'Change the workspace.', permissionMode: 'yolo' }],
    ['session.spawn_new', { creationKey: 'limited-session', directory: { kind: 'managed' }, ...child }],
  ]);
  expect(own).toMatchObject('allowedTools' in run ? { ...run, allowedTools: caller.allowedTools } : run);
  expect(runs).toEqual([run, run, run, 'allowedTools' in run ? { ...run, allowedTools: caller.allowedTools } : run].map(row => expect.objectContaining(row)));
  expect(sessions).toEqual([expect.objectContaining(session)]);
}, 180_000);

it('a Role, a Crew row and a new Session started by a Run\'s Agent take that Run\'s Agent and model', async () => {
  const { runs, sessions } = await startFromRun({ modelId: 'run-model' }, (_fixture, { backendTarget, ...start }) => [
    ['execution.run.start', { ...start, backendTarget, roleId: 'scout' }],
    // A row that names no Agent runs like its starter; naming one takes that Agent's own default.
    ['execution.run.start', { ...start, crewRowId: 'helper' }],
    ['session.spawn_new', { creationKey: 'inherited-session', directory: { kind: 'managed' } }],
  ]);
  expect(runs.map(run => run?.model.value)).toEqual(['run-model', 'run-model']);
  // The Session these Runs belong to is on another Agent.
  expect(sessions).toEqual([expect.objectContaining({ manager: { sessionId: 'admitted-session' },
    agentTarget: expect.objectContaining({ identity: expect.objectContaining({ pluginId: 'test.c42.attribution' }) }),
    modelSelection: expect.objectContaining({ ref: expect.objectContaining({ modelId: 'run-model' }) }) })]);
}, 180_000);

it('a Session started by a Run\'s Agent keeps Ask me on top of the Team profile of the Session it belongs to', async () => {
  const { sessions: [birth] } = await startFromRun({}, () => [
    ['session.spawn_new', { creationKey: 'asking-session', directory: { kind: 'managed' } }],
  ], { parentMetadata: await startWithTeamAsk(), accountSettings: { actionsSettingsV1: { v: 1, actions: {},
    approvalWaivedSurfaces: { [EXECUTION_RUN_START_ACTION_ID_V1]: ['agent'], [SESSION_SPAWN_NEW_ACTION_ID_V1]: ['agent'] } } } });
  expectTeamAsk(await commitReceivedStart(birth!, birth!.context!));
}, 180_000);

it('a Run\'s later turns act for the person each one came from, on every road that starts them', async () => {
  await withAdmittedSessionRun({ resume: true, tools: accountTools,
    parentMetadata: { machineId: 'admitted-machine' }, registerHomeRoutes, async run(fixture) {
    const { session } = fixture;
    const turnRequester = createTurnRequester(session);
    let messages = 0;
    /** One turn of the Session: Home's receipt names its sender, and that turn's Agent makes the call. */
    const askIn = async (accountId: 'guest' | 'alice', actionId: string, input: unknown) => {
      const agent = await openSessionAgent(fixture, accountId, `turn-${++messages}`, 'yolo', turnRequester);
      try { return await call(agent.client, actionId, input); }
      finally { await agent.close(); }
    };

    // The Agent of every Run turn tries one thing only the owner's own work may do, then answers.
    let ownersOnly: readonly [string, object] = accountChanges[0];
    const turns: string[] = [];
    const failures: unknown[] = [];
    let answer: object = { summary: 'Done.', deliverables: [] };
    fixture.nativeOpen.mockImplementation(async opened => {
      let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
      let sequence = 0;
      const emit = (event: Record<string, unknown>) => listener?.({ ...event, sessionId: opened.sessionId, sequence: ++sequence,
        emittedAtMs: Date.now() } as AgentSessionRuntimeEvent);
      return {
        watch(next) { listener = next; emit({ kind: 'provider-session-id', providerSessionId: 'native-run' });
          return { dispose() { listener = undefined; } }; },
        async send(request) {
          const { turnId } = request.delivery;
          emit({ kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery });
          emit({ kind: 'turn-start', turnId, startedBy: 'host' });
          void (async () => {
            const bridge = opened.mcpServers?.happier;
            if (!bridge || !('command' in bridge)) throw new Error('Missing Run tools');
            const tools = await connectSessionMcpClient({ ...await readSessionMcpContextFromEnvironment(bridge.env ?? {}),
              bearerToken: bridge.env?.[SESSION_MCP_BEARER_ENV] });
            try {
              const { text } = await call(tools.client, ...ownersOnly);
              turns.push(text.includes('Ask the Session owner to send this request') ? 'guest' : 'owner');
            }
            finally { await tools.close(); }
          })().catch(error => { failures.push(error); }).finally(() => {
            emit({ kind: 'message-delta', turnId, channel: 'assistant', text: JSON.stringify(answer) });
            emit({ kind: 'turn-complete', turnId });
          });
          return { status: 'admitted' };
        },
        async cancel(request) { emit({ kind: 'turn-cancelled', turnId: request.turnId, cause: request.reason });
          return { status: 'requested', turnId: request.turnId }; },
        async dispose() {},
      } satisfies AgentSessionRuntime;
    });
    const settled = async (runId: string, expected: readonly string[]) => {
      await vi.waitFor(() => expect(turns).toHaveLength(expected.length), { timeout: 60_000 });
      expect([failures, turns]).toEqual([[], expected]);
      await vi.waitFor(async () => { expect(await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId },
        { signal: new AbortController().signal, callerAuthority: 'present_user' })).toMatchObject({
        run: { status: 'succeeded', lifecycle: { state: 'recoverable_with_input' } } }); }, { timeout: 60_000, interval: 500 });
    };
    const accepted = (reply: Awaited<ReturnType<typeof call>>) => {
      expect(reply, JSON.stringify([reply.text, fixture.readHomeBoundary()])).toMatchObject({ isError: false });
      return JSON.parse(reply.text) as { runId: string; result?: { runId: string } };
    };
    const start = { intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity }, instructions: 'Tidy the Account.',
      permissionMode: 'yolo', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', modelSelection: null, connectedServices: null };

    // A guest's turn ensures a Run; then the owner and the guest take turns in that one Run.
    const { runId, ...ensured } = accepted(await askIn('guest', 'execution.run.ensure_or_start', { start }));
    expect(ensured).toMatchObject({ created: true });
    await settled(runId, ['guest']);
    const resume = { runId, message: 'Go on.', resume: true };
    accepted(await askIn('alice', 'execution.run.send', { ...resume, localInputId: 'second' }));
    await settled(runId, ['guest', 'owner']);
    accepted(await askIn('guest', 'execution.run.send', { ...resume, localInputId: 'third' }));
    await settled(runId, ['guest', 'owner', 'guest']);

    // The Session process also receives raw input from the Home on its authenticated socket.
    const sendFromHome = async (id: string, actingAccountId: string | undefined, isOwner = false,
      callerAuthority: 'present_user' | 'account_automation' = 'present_user', targetRunId = runId) => {
      const sent = await fixture.rpc.handleRequest({
        method: `${session.sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_SEND}`,
        params: { ...resume, runId: targetRunId, sessionId: session.sessionId, localInputId: id },
        callerAuthority,
        authorization: { kind: 'session.write', sessionId: session.sessionId, ...(isOwner ? { authority: 'sessionOwner' } : {}) },
        ...(actingAccountId ? { actingAccountId } : {}),
      }, undefined, 'authenticated_home_socket');
      expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
    };
    accepted(await askIn('alice', 'execution.run.send', { ...resume, localInputId: 'fourth' }));
    await settled(runId, ['guest', 'owner', 'guest', 'owner']);
    await sendFromHome('fifth', 'guest');
    await settled(runId, ['guest', 'owner', 'guest', 'owner', 'guest']);
    await sendFromHome('sixth', 'alice', true);
    await settled(runId, ['guest', 'owner', 'guest', 'owner', 'guest', 'owner']);
    await sendFromHome('seventh', undefined);
    await settled(runId, ['guest', 'owner', 'guest', 'owner', 'guest', 'owner', 'guest']);

    const ownStart = [...turns, 'owner'];
    const ownRun = accepted(await askIn('alice', 'execution.run.start', start));
    await settled(ownRun.runId, ownStart);
    for (const [road, actingAccountId] of [['workflow', 'alice'], ['token', undefined]] as const) {
      // The Run's last sender cannot supply the identity of this new turn.
      for (const target of [ownRun.runId, runId]) {
        if (target === runId) {
          const expected = [...turns, 'guest'];
          accepted(await askIn('guest', 'execution.run.send', { ...resume, localInputId: `${road}-guest` }));
          await settled(target, expected);
        }
        const previousTurns = turns.length;
        await sendFromHome(`${road}-${target}`, actingAccountId, true, 'account_automation', target);
        await vi.waitFor(() => expect(turns).toHaveLength(previousTurns + 1), { timeout: 60_000 });
        expect.soft(turns.at(-1), `${road} on ${target === runId ? 'the guest’s last Run' : 'the owner’s Run'}`).toBe('owner');
        await settled(target, [...turns]);
      }
    }

    // The owner's review: a guest's follow-up is the guest's work.
    turns.length = 0;
    // A review is read-only, so its Agent asks for the Session above this one instead.
    ownersOnly = ['session.status.get', { sessionId: { selector: 'manager' } }];
    answer = { summary: 'Reviewed.', overviewMarkdown: 'Reviewed.', findings: [], questions: [], assumptions: [] };
    const review = accepted(await askIn('alice', 'execution.run.start', { ...start, intent: 'review', permissionMode: 'read_only' }));
    await settled(review.runId, ['owner']);
    answer = { answerMarkdown: 'Because.' };
    const followUp = accepted(await askIn('guest', 'execution.run.action', { runId: review.runId, actionId: 'review.follow_up',
      input: { findingIds: [], messageMarkdown: 'Why?' } }));
    expect(followUp.result?.runId).toEqual(expect.any(String));
    await vi.waitFor(() => { expect([failures, turns]).toEqual([[], ['owner', 'guest']]); }, { timeout: 60_000 });
  } });
}, 240_000);

it('pauses the attached Run’s quiet reports while its Happier question is open', async () => {
  const interval = 60_000;
  const defaults = { settings: { coordinationHelperQuietReport: { afterMinutes: 1 } } };
  await withAdmittedSessionRun({ resume: true, tools: accountTools, parentPermissionMode: 'yolo',
    parentMetadata: { machineId: 'admitted-machine' },
    parentProject: { projectKey: 'quiet-question-project', defaults, readByLead: { projectDefaults: defaults } },
    registerHomeRoutes: homeRoutes(true), async run(fixture) {
    const { session, rpc } = fixture;
    // The test Home supports the existing wait-mode Session protocol.
    const features = vi.spyOn(session, 'getServerFeaturesSnapshot').mockReturnValue({ status: 'ready',
      features: FeaturesResponseSchema.parse({ features: {}, capabilities: {
        accountStoredContentCompatibility: { v: 1, minimumProtocolVersion: 2, currentProtocolVersion: 4,
          declarationTransport: 'http-header-and-socket-auth-v1' },
      } }),
    });
    const child = createNativeSessionBoundary();
    fixture.nativeOpen.mockImplementationOnce(child.open);
    const signal = new AbortController().signal;
    const takeQuietReport = () => session.takeExecutionRunWorkerUpdate(signal);
    const lead = await openSessionAgent(fixture, null, 'start-quiet-helper', 'yolo', createTurnRequester(session));
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      const started = await call(lead.client, 'execution.run.start', {
        intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity }, instructions: 'Inspect the workspace.',
        permissionMode: 'default', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
        modelSelection: null, connectedServices: null,
      });
      expect(started, started.text).toMatchObject({ isError: false });
      const { runId } = ExecutionRunStartResponseSchema.parse(JSON.parse(started.text));
      await vi.waitFor(() => expect(child.inputs).toHaveLength(1));
      expect((await readRetainedExecutionRunRecord(runId))?.state.launch?.tellLeadWhenQuietAfterMs).toBe(interval);
      const mcp = child.opens[0]?.mcpServers?.happier;
      if (!mcp || !('command' in mcp)) throw new Error('Expected the MCP bridge given to the Run');
      const tools = await connectSessionMcpClient({ ...await readSessionMcpContextFromEnvironment(mcp.env ?? {}),
        bearerToken: mcp.env?.[SESSION_MCP_BEARER_ENV] });
      try {
        await vi.advanceTimersByTimeAsync(interval);
        await vi.waitFor(async () => {
          const report = await takeQuietReport();
          expect(report?.update).toMatchObject({ workerId: runId, wake: 'quiet' });
          report!.acknowledgeAccepted();
        });
        child.emit({ kind: 'message-delta', text: 'I need one decision.' });
        const reply = await call(tools.client, 'session.needs_you.raise', {
          mode: 'wait', type: 'decision', questions: [{ id: 'format', prompt: 'Which format?', type: 'singleChoice', choices: [{ id: 'text', label: 'Plain text' }] }],
        });
        expect(reply, reply.text).toMatchObject({ isError: false });
        const entry = Object.entries(session.getAgentStateSnapshot()?.requests ?? {})
          .find(([, request]) => request.questionV1?.mode === 'wait');
        expect(entry?.[1]).toMatchObject({ kind: 'user_action' });
        const requestId = entry![0];
        await vi.advanceTimersByTimeAsync(interval * 2);
        // Stop settles the retained writes made by the quiet deadline.
        await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId }, { verifiedPeerAuthority: 'present_user' });
        expect.soft((await session.prepareExecutionRunWorkerUpdates({ signal })).map(item => item.update))
          .not.toContainEqual(expect.objectContaining({ workerId: runId, wake: 'quiet' }));
        await vi.waitFor(() => expect(session.getAgentStateSnapshot()?.completedRequests?.[requestId])
          .toMatchObject({ status: 'canceled' }));
      } finally {
        await tools.close();
      }
    } finally {
      vi.useRealTimers();
      features.mockRestore();
      await lead.close();
    }
  } });
}, 30_000);

it.each(['question', 'permission'] as const)('publishes the lead Turn while a helper waits on a %s', async wait => {
  const mutations: SessionTurnMutationV1[] = [];
  await withAdmittedSessionRun({
    parentRuntime: true, nativeParentTurn: true, resume: true, tools: accountTools,
    parentPermissionMode: 'yolo', parentActive: true,
    observeLeadTurnMutation: mutation => { mutations.push(mutation); },
    async run(fixture) {
      const { session, rpc } = fixture;
      const control = { verifiedPeerAuthority: 'present_user' } as const;
      const failures = serveRunAgents(fixture, async (_tools, _opened, context) => {
        if (wait === 'question') {
          await context.services.interactions.askQuestions({ kind: 'questions', title: 'Choose scope',
            questions: [{ id: 'scope', type: 'text', prompt: 'What should I inspect?', required: true }] });
        } else {
          await context.services.interactions.requestApproval({ kind: 'approval', title: 'Run a command',
            subject: { kind: 'tool', name: 'Bash', toolCallId: 'helper-command', input: { command: 'touch notes.md' } } });
        }
      });
      const leadTurn = () => {
        const input = fixture.readLeadInputs().at(-1);
        if (!input) throw new Error('Missing lead input');
        return input.delivery.turnId;
      };
      const complete = async () => {
        const turnId = leadTurn();
        fixture.completeLeadTurn();
        await vi.waitFor(() => expect(mutations).toContainEqual(expect.objectContaining({ action: 'complete', turnId })));
        return mutations.find(mutation => mutation.action === 'complete' && mutation.turnId === turnId)!;
      };
      await fixture.submitLeadPrompt('Start the helper.');
      const { runId } = await fixture.startAttachedFromLead('default');
      await vi.waitFor(async () => expect(await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId }, control))
        .toMatchObject({ run: { attention: { kind: wait === 'question' ? 'user_action_required' : 'permission_required' } } }));
      expect(session.readHelpersOut()).toBe('other_requests');
      expect(await complete()).toMatchObject({ helpersOut: 'this_request' });
      await fixture.submitLeadPrompt('Answer this unrelated message.');
      expect(await complete()).toMatchObject({ helpersOut: 'other_requests' });

      await fixture.submitLeadPrompt('Stop this unrelated Turn.');
      const stopped = leadTurn();
      await rpc.invokeLocal('abort', {}, control);
      await vi.waitFor(() => expect(mutations).toContainEqual(expect.objectContaining({ action: 'cancel', turnId: stopped })));
      expect(mutations.find(mutation => mutation.action === 'cancel' && mutation.turnId === stopped)).not.toHaveProperty('helpersOut');

      await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId }, control);
      await vi.waitFor(async () => expect(await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId }, control))
        .toMatchObject({ run: { status: 'cancelled' } }));
      expect(failures).toEqual([]);
    },
  });
}, 60_000);

it.each(['starts and waits for a Run', 'sends input to a working Run'] as const)(
  'the lead %s after restart acknowledgement and before finishing its answer', async scenario => {
    await withAdmittedSessionRun({
      parentRuntime: true, nativeParentTurn: true, resume: true, steer: true, tools: accountTools,
      parentPermissionMode: 'yolo', parentActive: true,
      async run(fixture) {
        const { rpc, session } = fixture;
        const helper = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementationOnce(helper.open);
        const pending = new AbortController();
        const acknowledged = Promise.withResolvers<void>();
        const waitForHelper = () => vi.waitFor(() => expect(helper.inputs).toHaveLength(1), { timeout: 5_000 });
        await fixture.submitLeadPrompt('Wait for the helper before finishing.');
        const working = scenario === 'sends input to a working Run'
          ? await fixture.start({ runClass: 'long_lived', retentionPolicy: 'resumable', ioMode: 'streaming' }) : undefined;
        if (working) await waitForHelper();

        const prepared = prepareSessionRunnerRestartAdmission({
          expectedPid: process.pid, signal: pending.signal,
          acknowledgeForegroundWait: acknowledged.resolve, accountChoice: true,
          onHold: attempt => { fixture.trackedSessions[0]!.plannedRestartAdmission = attempt; },
          callRpc: (request, signal) => rpc.invokeLocal(SESSION_RPC_METHODS.SESSION_PROVIDER_INPUT_ADMISSION, request, { signal }),
        });
        let runOperation: Promise<unknown> | undefined;
        try {
          await Promise.race([acknowledged.promise, prepared.then(() => {
            throw new Error('Restart became ready before the lead finished');
          })]);
          if (working) {
            const localId = 'input-during-foreground-restart';
            const url = `${fixture.serverHttpBaseUrl}/v2/sessions/${session.sessionId}/execution-runs/${working.runId}/pending`;
            const receipt = await fetch(url, {
              method: 'POST',
              headers: { authorization: `Bearer ${fixture.credentials.token}`, 'content-type': 'application/json' },
              body: JSON.stringify({ v: 1, localId, targetMachineId: fixture.requesterWorkAttributionV1.machineId,
                requestedAction: { v: 1, kind: 'steer_now' },
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Inspect the second file.' },
                  meta: withSessionInputRequestV1({}, { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {} }) } } }),
            });
            expect(receipt.status, await receipt.text()).toBe(200);
            await vi.waitFor(() => {
              expect(helper.inputs).toHaveLength(2);
              expect(helper.inputs[1].input.text).toContain('Inspect the second file.');
              expect(helper.inputs[1].delivery).toMatchObject({ kind: 'steer', turnId: helper.inputs[0].delivery.turnId });
            }, { timeout: 5_000 });
            helper.complete();
          } else {
            const started = fixture.startAttachedFromLead('default');
            runOperation = started;
            void started.catch(() => undefined);
            await waitForHelper();
            const { runId } = await started;
            const waited = rpc.invokeLocal(SESSION_RPC_METHODS.SESSION_AGENT_TOOL_CALL_V1, {
              toolName: 'action_execute', toolCallId: 'wait-for-helper-during-foreground-restart',
              args: { actionId: EXECUTION_RUN_WAIT_ACTION_ID_V1, input: { sessionId: session.sessionId, runId, timeoutSeconds: 10 } },
            });
            runOperation = waited;
            helper.complete();
            expect(await waited).toMatchObject({ ok: true, result: { ok: true, result: { run: { runId, status: 'succeeded' } } } });
          }
          fixture.completeLeadTurn();
          const release = await prepared;
          expect(release?.signal.aborted).toBe(false);
          await release?.();
        } finally {
          pending.abort();
          await Promise.allSettled([prepared, runOperation]);
        }
      },
    });
  }, 60_000,
);

it('ends the answer Turn after its failed helper wakes the lead', async () => {
  const mutations: SessionTurnMutationV1[] = [];
  await withAdmittedSessionRun({
    parentRuntime: true, nativeParentTurn: true, resume: true, tools: accountTools,
    parentPermissionMode: 'yolo', parentActive: true,
    observeLeadTurnMutation: mutation => { mutations.push(mutation); },
    async run(fixture) {
      const helper = createNativeSessionBoundary();
      fixture.nativeOpen.mockImplementationOnce(helper.open);

      await fixture.submitLeadPrompt('Start the helper.');
      await fixture.startAttachedFromLead('default');
      await helper.waitForInputs(1);
      const initialTurn = fixture.readLeadInputs()[0]?.delivery.turnId;
      expect(initialTurn).toBeDefined();
      fixture.completeLeadTurn();
      await vi.waitFor(() => expect(mutations).toContainEqual(
        expect.objectContaining({ action: 'complete', turnId: initialTurn, helpersOut: 'this_request' }),
      ));

      helper.end({ cause: 'processExited', retryable: false, diagnostic: {
        code: 'usage_limit', message: 'Test quota exhausted.', severity: 'error',
      } });
      await vi.waitFor(() => expect(fixture.readLeadInputs()).toHaveLength(2), { timeout: 10_000 });
      const answer = fixture.readLeadInputs()[1];
      expect(answer.delivery.turnId).not.toBe(initialTurn);
      fixture.completeLeadTurn();
      await vi.waitFor(() => {
        const terminal = mutations.find(mutation => mutation.action === 'complete' && mutation.turnId === answer.delivery.turnId);
        expect(terminal).toBeDefined();
        expect(terminal).not.toHaveProperty('helpersOut');
      });
    },
  });
}, 60_000);

it.each(['yielded', 'open', 'follow-up', 'queued-follow-up', 'dismiss', 'stop', 'refused', 'later'] as const)(
  'settles a Happier wait question in the asking helper (%s)',
  async scenario => {
    const enqueued: { runId: string; localId: string }[] = [];
    const transcript: unknown[] = [];
    const queuedBeforeYield = scenario === 'queued-follow-up';
    const followsUp = scenario === 'follow-up' || queuedBeforeYield;
    const putAway = scenario === 'later';
    let decideDelivery: ((accepted: boolean) => void) | undefined;
    const beforeDelivery = scenario === 'refused' ? new Promise<boolean>(resolve => { decideDelivery = resolve; }) : undefined;
    await withAdmittedSessionRun({ parentRuntime: true, nativeParentTurn: true, resume: true, tools: accountTools,
      parentPermissionMode: 'yolo', parentActive: true,
      observeTranscriptObservation: row => transcript.push(row),
      ...(putAway ? { parentMetadata: { bot: { kind: 'bot' } } } : {}),
      admitRunInput(runId, localId) {
        if (!localId.startsWith('question-reply-v1:')) return true;
        enqueued.push({ runId, localId });
        return enqueued.length === 1 ? beforeDelivery ?? true : true;
      },
      async run(fixture) {
        const { session, rpc } = fixture;
        const features = vi.spyOn(session, 'getServerFeaturesSnapshot').mockReturnValue({ status: 'ready',
          features: FeaturesResponseSchema.parse({ features: {}, capabilities: {
            serverIdentity: { serverIdentityId: 'srv_admitted_home' },
            accountStoredContentCompatibility: { v: 1, minimumProtocolVersion: 2, currentProtocolVersion: 4,
              declarationTransport: 'http-header-and-socket-auth-v1' },
          } }),
        });
        const asker = createNativeSessionBoundary();
        const sibling = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementationOnce(asker.open).mockImplementationOnce(sibling.open);
        const control = { verifiedPeerAuthority: 'present_user' } as const;
        try {
          await fixture.submitLeadPrompt('Start two helpers.');
          const { runId, sidechainId } = await fixture.startAttachedFromLead(
            'default', queuedBeforeYield ? 'streaming' : 'request_response',
          );
          await vi.waitFor(() => expect(asker.inputs).toHaveLength(1));
          await fixture.startAttachedFromLead();
          await vi.waitFor(() => expect(sibling.inputs).toHaveLength(1));
          const mcp = asker.opens[0]?.mcpServers?.happier;
          if (!mcp || !('command' in mcp)) throw new Error('Expected the MCP bridge given to the Run');
          const tools = await connectSessionMcpClient({ ...await readSessionMcpContextFromEnvironment(mcp.env ?? {}),
            bearerToken: mcp.env?.[SESSION_MCP_BEARER_ENV] });
          try {
            const raised = await call(tools.client, 'session.needs_you.raise', {
              mode: 'wait', type: 'decision', questions: [{ id: 'format', prompt: 'Which format?', type: 'singleChoice', choices: [{ id: 'scenic', label: 'Scenic' }] }],
            });
            expect(raised, raised.text).toMatchObject({ isError: false });
            const { requestId } = JSON.parse(raised.text);
            expect(readRunScopedExecutionPermissionRequestIdentity(requestId)?.runId).toBe(runId);
            const request = session.getAgentStateSnapshot()?.requests?.[requestId];
            if (!request) throw new Error('Missing published question');
            expect(request).toMatchObject({ kind: 'user_action' });
            const readRun = () => rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId }, control);
            const { readPendingExecutionRunWorkerUpdates } = await import('@/daemon/executionRunRegistry');
            const readReports = async () => (await readPendingExecutionRunWorkerUpdates())
              .map(report => report.update).filter(report => report.workerId === runId);
            const waitForPerson = () => vi.waitFor(async () => {
              expect(await readRun()).toMatchObject({
                run: { status: 'running', turnInFlight: false, attention: { kind: 'user_action_required', requestIds: [requestId] } },
              });
              expect(await readReports()).toEqual([]);
            }, { timeout: 5000 });
            const initialSummary = 'The first turn inspected the source.';
            const finalSummary = 'The final turn inspected the scenic result.';
            const complete = (summary: string) => asker.complete(JSON.stringify({ summary, deliverables: [] }));
            const answer = (approved: boolean) => rpc.invokeLocal(RPC_METHODS.SESSION_USER_ACTION_ANSWER, {
              id: requestId, turnId: request.turnId, requestCreatedAt: request.createdAt, approved,
              ...(approved ? { answers: { format: ['scenic'] } } : {}),
            }, control);
            if (scenario !== 'open' && !queuedBeforeYield) {
              complete(initialSummary);
              await waitForPerson();
            }
            if (scenario === 'stop') {
              await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId }, control);
              await vi.waitFor(async () => {
                expect(await readRun()).toMatchObject({ run: { status: 'cancelled' } });
                expect(session.getAgentStateSnapshot()?.completedRequests?.[requestId]).toMatchObject({ status: 'canceled' });
              });
              expect(asker.inputs).toHaveLength(1);
              expect(enqueued).toHaveLength(0);
              return;
            }
            if (followsUp) {
              const pendingUrl = `${fixture.serverHttpBaseUrl}/v2/sessions/${session.sessionId}/execution-runs/${runId}/pending`;
              const headers = { authorization: `Bearer ${fixture.credentials.token}`, 'content-type': 'application/json' };
              const response = await fetch(pendingUrl, {
                method: 'POST', headers,
                body: JSON.stringify({ v: 1, localId: 'while-question-waits', targetMachineId: fixture.requesterWorkAttributionV1.machineId,
                  requestedAction: { v: 1, kind: 'enqueue' }, content: { t: 'plain', v: { role: 'user',
                    content: { type: 'text', text: 'Inspect the existing index first.' },
                    meta: withSessionInputRequestV1({}, { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {} }) } } }),
              });
              expect(response.status).toBe(200);
              expect(await response.json()).toMatchObject({ didWrite: true });
              if (queuedBeforeYield) {
                expect(await (await fetch(pendingUrl, { headers })).json()).toMatchObject({
                  pending: [expect.objectContaining({ localId: 'while-question-waits', deliveryStatus: { status: 'queued' } })],
                });
                expect(await readRun()).toMatchObject({ run: { turnInFlight: true } });
                expect(asker.inputs).toHaveLength(1);
                const visibleAnswer = 'The source files are mapped.';
                asker.emit({ kind: 'message-delta', text: `${visibleAnswer}\n` });
                complete(initialSummary);
                await vi.waitFor(() => {
                  expect(session.getAgentStateSnapshot()?.requests?.[requestId]).toEqual(request);
                  expect(transcript).toContainEqual(expect.objectContaining({
                    content: expect.objectContaining({ t: 'plain', v: expect.objectContaining({
                      content: expect.objectContaining({ data: expect.objectContaining({
                        type: 'message', sidechainId, message: expect.stringContaining(visibleAnswer),
                      }) }),
                      meta: expect.objectContaining({
                        happierStreamSegmentV1: expect.objectContaining({ segmentState: 'complete' }),
                      }),
                    }) }),
                  }));
                }, { timeout: 5000 });
              }
              await vi.waitFor(() => expect(asker.inputs).toHaveLength(2), { timeout: 5000 });
              expect(asker.inputs[1].input.text).toContain('Inspect the existing index first.');
              expect(session.getAgentStateSnapshot()?.requests?.[requestId]).toEqual(request);
              complete('The follow-up turn inspected the index.');
              await waitForPerson();
            }
            if (putAway) {
              const later = buildSessionUserActionDispositionRpcParamsV1({
                id: requestId, turnId: request.turnId, requestCreatedAt: request.createdAt ?? undefined, disposition: 'later',
              });
              const defer = () => rpc.handleRequest({
                method: `${session.sessionId}:${RPC_METHODS.SESSION_USER_ACTION_ANSWER}`,
                params: later, callerAuthority: 'present_user',
                authorization: { kind: 'session.permission.respond', sessionId: session.sessionId,
                  actor: { kind: 'accountUser', accountId: 'alice', relationship: 'owner' } },
              }, undefined, 'authenticated_home_socket');
              const deferred = await defer();
              expect(deferred).toBeUndefined();
              expect(session.getAgentStateSnapshot()?.requests?.[requestId]).toEqual({ ...request, deferred: true });
              expect(session.getAgentStateSnapshot()?.completedRequests?.[requestId]).toBeUndefined();
              expect(enqueued.map(entry => entry.runId)).toEqual([runId]);
              expect(await defer()).toBeUndefined();
              await vi.waitFor(() => expect(asker.inputs).toHaveLength(2), { timeout: 5000 });
              expect(asker.inputs[1].input.text).toContain('"disposition":"later"');
              expect(sibling.inputs).toHaveLength(1);
              expect(fixture.readLeadInputs()).toHaveLength(1);
              complete('The helper set the question aside.');
              await waitForPerson();
              expect(session.getAgentStateSnapshot()?.requests?.[requestId]).toEqual({ ...request, deferred: true });
            }
            if (scenario === 'dismiss') {
              expect(await answer(false)).toBeUndefined();
            } else {
              if (scenario === 'refused') {
                const pending = answer(true);
                await vi.waitFor(() => expect(enqueued).toHaveLength(1));
                await waitForPerson();
                decideDelivery!(false);
                expect(await pending).toMatchObject({ ok: false, errorCode: 'permission_request_not_found', requestId });
                expect(session.getAgentStateSnapshot()?.requests?.[requestId]).toEqual(request);
                expect(session.getAgentStateSnapshot()?.completedRequests?.[requestId]).toBeUndefined();
                expect(asker.inputs).toHaveLength(1);
                await waitForPerson();
              }
              // Inbox and transcript both call this Session RPC with the question occurrence.
              expect(await answer(true)).toBeUndefined();
              if (scenario === 'open') {
                expect(asker.inputs).toHaveLength(1);
                complete(initialSummary);
              }
              const nextInputCount = followsUp || putAway ? 3 : 2;
              await vi.waitFor(() => expect(asker.inputs).toHaveLength(nextInputCount), { timeout: 5000 });
              expect(asker.inputs.at(-1)?.input.text.toLowerCase()).toContain('scenic');
              expect(await readReports()).toEqual([]);
              complete(finalSummary);
            }
            const answered = scenario !== 'dismiss';
            await vi.waitFor(async () => {
              expect(await readRun()).toMatchObject({ run: { status: 'succeeded' } });
              expect(await readReports()).toEqual([expect.objectContaining({ workerId: runId, wake: 'finished' })]);
            }, { timeout: 5000 });
            expect(asker.inputs).toHaveLength(followsUp || putAway ? 3 : answered ? 2 : 1);
            expect(sibling.inputs).toHaveLength(1);
            expect(fixture.readLeadInputs()).toHaveLength(1);
            fixture.completeLeadTurn();
            await vi.waitFor(async () => {
              expect(fixture.readLeadInputs()).toHaveLength(2);
              expect(await readReports()).toEqual([]);
            }, { timeout: 10_000 });
            expect(JSON.stringify(fixture.readLeadInputs()[1])).toContain(answered ? finalSummary : initialSummary);
            expect(enqueued.map(entry => entry.runId)).toEqual(scenario === 'refused' || putAway ? [runId, runId] : answered ? [runId] : []);
            if (scenario === 'refused') expect(enqueued[1].localId).toBe(enqueued[0].localId);
            if (putAway) expect(enqueued[1].localId).not.toBe(enqueued[0].localId);
          } finally {
            decideDelivery?.(false);
            await tools.close();
          }
        } finally {
          features.mockRestore();
        }
      },
    });
  }, 60_000);

it('a Run that goes on asks before a command, as its first turn did, and never may more than who goes on with it', async () => {
  await withAdmittedSessionRun({ resume: true, tools: accountTools, parentPermissionMode: 'yolo', parentMetadata: { machineId: 'admitted-machine' },
    registerHomeRoutes: homeRoutes(true), async run(fixture) {
    const outcomes: string[] = [];
    const pendingQuestion = () => Object.entries(fixture.session.getAgentStateSnapshot()?.requests ?? {})[0];
    // Every turn's Agent wants to run one command. A question is answered with "Allow once" by the person whose turn it is.
    const failures = serveRunAgents(fixture, async (_tools, _opened, context) => {
      const answer = context.services.interactions.requestApproval({ kind: 'approval', title: 'Run a command',
        subject: { kind: 'tool', name: 'Bash', toolCallId: `command-${outcomes.length}`, input: { command: 'touch notes.md' } } });
      const question = await Promise.race([answer.then(() => undefined), vi.waitUntil(pendingQuestion, { timeout: 20_000 })]);
      if (question) await expect(fixture.rpc.handleRequest({ method: 'admitted-session:session.permission.respond',
        params: { id: question[0], turnId: question[1].turnId, approved: true, decision: 'approved' }, callerAuthority: 'present_user',
        authorization: { kind: 'session.permission.respond', sessionId: 'admitted-session', actor: { kind: 'accountUser', accountId: person,
          relationship: person === 'alice' ? 'owner' : 'sharedApprover' } } }).then(reply => reply?.errorCode)).resolves.toBeUndefined();
      const result = await answer;
      outcomes.push([...question ? ['asked'] : [], result.status, ...'reasonCode' in result && result.reasonCode ? [result.reasonCode] : []].join(', '));
    });
    let turns = 0;
    let person: 'guest' | 'alice' = 'alice';
    const askIn = async (accountId: 'guest' | 'alice', permissionMode: 'default' | 'yolo', actionId: string, input: object) => {
      person = accountId;
      const agent = await openSessionAgent(fixture, accountId, `command-turn-${++turns}`, permissionMode);
      try {
        const reply = await call(agent.client, actionId, input);
        expect(reply, reply.text).toMatchObject({ isError: false });
        const { runId } = { ...input, ...JSON.parse(reply.text) } as { runId: string };
        await vi.waitFor(() => { expect([failures, outcomes]).toEqual([[], expect.objectContaining({ length: turns })]); }, { timeout: 60_000 });
        await vi.waitFor(async () => { expect(await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId },
          { signal: new AbortController().signal, callerAuthority: 'present_user' })).toMatchObject({
          run: { lifecycle: { state: 'recoverable_with_input' } } }); }, { timeout: 60_000, interval: 500 });
        return { runId, outcome: outcomes.at(-1) };
      } finally { await agent.close(); }
    };
    const start = (permissionMode: string) => ({ intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
      instructions: 'Keep notes.', permissionMode, retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', modelSelection: null, connectedServices: null });
    const goOn = (accountId: 'guest' | 'alice', permissionMode: 'default' | 'yolo', runId: string) => askIn(accountId, permissionMode,
      'execution.run.send', { runId, message: 'Go on.', resume: true, localInputId: `input-${turns}` });

    const asking = await askIn('alice', 'yolo', 'execution.run.start', start('default'));
    expect(asking.outcome).toBe('asked, approved');
    expect.soft((await goOn('alice', 'yolo', asking.runId)).outcome, 'the owner goes on').toBe('asked, approved');
    expect.soft((await goOn('guest', 'yolo', asking.runId)).outcome, 'a guest goes on').toBe('asked, approved');

    // A Run that needn't ask still asks for somebody whose own Session mode does, also in the turns it later starts itself.
    const free = await askIn('alice', 'yolo', 'execution.run.start', start('yolo'));
    expect(free.outcome).toBe('approved');
    expect.soft((await goOn('guest', 'default', free.runId)).outcome, 'a guest who has to be asked').toBe('asked, approved');
    expect.soft((await readRetainedExecutionRunRecord(free.runId))?.state.launch?.workPermissionAuthority, 'its own later turns')
      .toMatchObject({ admittedPermissionCeiling: 'default' });

    const reading = await askIn('alice', 'yolo', 'execution.run.start', start('read_only'));
    expect(reading.outcome).toMatch(/^declined/);
    expect.soft((await goOn('alice', 'yolo', reading.runId)).outcome, 'a read-only Run stays one').toBe(reading.outcome);
    const resumed = await fixture.rpc.handleRequest({
      method: `${fixture.session.sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_SEND}`,
      params: { sessionId: fixture.session.sessionId, runId: reading.runId, message: 'Go on.',
        resume: true, localInputId: 'owner-socket-follow-up' },
      callerAuthority: 'present_user',
      authorization: { kind: 'session.write', sessionId: fixture.session.sessionId, authority: 'sessionOwner' },
      actingAccountId: 'alice',
    }, undefined, 'authenticated_home_socket');
    expect(resumed).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(outcomes).toHaveLength(turns + 1), { timeout: 60_000 });
    expect(outcomes.at(-1)).toBe(reading.outcome);
    expect(failures).toEqual([]);
  } });
}, 400_000);

it.each([
  { sender: 'a guest', accountId: 'guest', refused: true },
  { sender: 'the owner', accountId: 'alice', refused: false },
])('a Run that forks its Session keeps the limits of who asked for it: $sender', async ({ accountId, refused }) => {
  const forks: unknown[] = [];
  const sent: string[] = [];
  await withAdmittedSessionRun({ resume: true, parentMetadata: { machineId: 'admitted-machine' }, registerHomeRoutes,
    tools: { async executeAccountAction(operation) {
      const { witness } = operation;
      return await createActionExecutor({
        // Only the calls to Home are replaced. This Session leads no other, and Home lists only the ones it leads.
        sessionRead: async ({ sessionIds, underSessionId }) => createSessionReadBatchResponseFixture({ sessions: [],
          request: { sessionIds: [...sessionIds], underSessionId, includeSnapshot: true, includeTurns: false, includeMessages: false } }),
        sessionFork: async (input, context) => {
          forks.push([input.sessionId, context?.actionRequestAttributionV1?.requester]);
          return { ok: true, childSessionId: 'the-fork' };
        },
        sessionSendMessage: async ({ sessionId }) => { sent.push(sessionId); return { ok: true }; },
      } as unknown as ActionExecutorDeps).execute(operation.actionId, operation.input, { surface: 'mcp', authority: 'account_automation',
        defaultSessionId: 'admitted-session', runtimeAccountId: 'alice', serverId: 'home', bypassApprovals: true,
        ...(operation.executionRun ? { runtimeRunId: operation.executionRun.runId, runtimeRunOccurrenceId: operation.executionRun.occurrenceId } : {}),
        ...(witness.agentStartCaller ? { actionCaller: witness.agentStartCaller } : {}),
        callerPermissionMode: witness.callerPermissionMode ?? null, causalPermissionAuthority: witness.causalPermissionAuthority ?? null,
        sessionInputSource: { sourceSessionId: 'admitted-session', sourceTurnId: witness.turnId, via: 'action' },
        ...(witness.actionRequestAttributionV1 ? { actionRequestAttributionV1: witness.actionRequestAttributionV1 } : {}) });
    } }, async run(fixture) {
    const parent = await openSessionAgent(fixture, accountId);
    const replies: string[] = [];
    const failures = serveRunAgents(fixture, async tools => {
      for (const [actionId, input] of [
        ['session.fork', { sessionId: fixture.session.sessionId, forkPoint: { type: 'latest' } }],
        ['session.message.send', { sessionId: 'the-fork', message: 'Go on there.' }],
        ['session.fork', { sessionId: 'another-session', forkPoint: { type: 'latest' } }],
      ] as const) {
        const reply = await call(tools, actionId, input);
        replies.push(reply.text);
      }
    });
    try {
      const started = await call(parent.client, 'execution.run.start', { intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
        instructions: 'Fork this.', permissionMode: 'yolo', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' });
      expect(started, started.text).toMatchObject({ isError: false });
      await vi.waitFor(() => { expect([failures, replies.length]).toEqual([[], 3]); }, { timeout: 60_000 });
      const refusal = expect.stringContaining('Ask the Session owner to send this request');
      expect(replies).toEqual([expect.stringContaining('the-fork'), ...(refused ? [refusal, refusal] : [expect.not.stringContaining('Ask the Session owner'), expect.stringContaining('the-fork')])]);
      expect(sent).toEqual(refused ? [] : ['the-fork']);
      expect(forks).toEqual([['admitted-session', expect.objectContaining({ accountId })],
        ...(refused ? [] : [['another-session', expect.objectContaining({ accountId })]])]);
    } finally { await parent.close(); }
  } });
}, 120_000);

/** A guest starts a Run in the App: Home admits them on the owner's computer. */
const startAsGuestInApp = async ({ rpc, session, requesterWorkAttributionV1: owner }: Fixture, start: Readonly<Record<string, unknown>>) => {
  const signed = retainVerifiedExternalActionRequester({ isCurrent: async () => true, authorization: ExternalActionExecutionAuthorizationV1Schema.parse({
    v: 1, token: 'guest-start', binding: { accountId: 'guest', custodianAccountId: owner.accountId, admittedMachineRole: 'manage',
      authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain', serverIdentityId: 'srv_admitted_home',
      machineId: owner.machineId, installationId: owner.installationId, actionId: 'execution.run.start', requestId: 'guest-start',
      requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'session', sessionId: session.sessionId } } }) });
  const raw = await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_START, { sessionId: session.sessionId, modelSelection: null, connectedServices: null, ...start }, {
    verifiedPeerAuthority: 'present_user', localActionContext: { surface: 'rpc', authority: 'present_user' }, rpcContext: { callerInputAuthorization: signed, machineAdmission: { actorAccountId: 'guest', custodianAccountId: owner.accountId,
      machineId: owner.machineId, installationId: owner.installationId, role: 'manage', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true } });
  expect(raw, JSON.stringify(raw)).toMatchObject({ runId: expect.any(String) });
  return (raw as { runId: string }).runId;
};

const ownerAccounts = { v: 2 as const, bindingsByServiceId: {
  'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'profile' as const, profileId: 'owner-work' } } };

it.each([
  { intent: 'delegate', parentModelId: 'session-model' },
  { intent: 'delegate', parentModelId: null },
  { intent: 'review', parentModelId: 'session-model' },
] as const)('opens a $intent on Automatic with the Session account when the applied model is $parentModelId', async ({ intent, parentModelId }) => {
  const accountRequests: unknown[] = [];
  const otherAccount = { v: 2 as const, bindingsByServiceId: {
    'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'profile' as const, profileId: 'chosen-work' } } };
  await withAdmittedSessionRun({
    resume: true, agentNativeHome: true, directOwner: intent === 'review',
    runtimePluginIds: intent === 'review' ? ['happier.scm.backend.git'] : [],
    parentMetadata: { machineId: 'admitted-machine' },
    parentModel: { modelId: parentModelId }, parentConnectedServices: ownerAccounts,
    connectedAccounts: request => {
      accountRequests.push(request.connectedServices);
      return { ACME_ACCOUNT: 'fixture' };
    },
    async run(fixture) {
      const { session, agentIdentity, rpc, bridge, requesterWorkAttributionV1: owner } = fixture;
      const backendTarget = { kind: 'agent' as const, identity: agentIdentity };
      const modelSelection = { agentTargetKey: buildBackendTargetKeyV2(backendTarget), providerConnectionId: null, modelId: 'default' };
      const engineId = `${agentIdentity.pluginId}/${agentIdentity.localId}`;
      const peer = { verifiedPeerAuthority: 'present_user' as const,
        localActionContext: { surface: 'rpc' as const, authority: 'present_user' as const } };
      if (bridge) runScmExecutable(fixture.directory, 'git', ['init']);
      for (const connectedServices of [undefined, otherAccount]) {
        let runId: string;
        if (intent === 'review' && bridge) {
          const deps = createExecutionRunRpcActionDeps({ manager: bridge,
            context: { sessionId: session.sessionId, cwd: fixture.directory, runtimeAccountId: owner.accountId,
              serverId: owner.serverId, serverUrl: fixture.serverHttpBaseUrl, machineId: owner.machineId,
              readPromptCredentials: async () => fixture.credentials },
            policy: resolveExecutionRunPolicy({}), isExecutionRunsEnabled: () => true,
          });
          const records = createInMemoryReviewRecordPortV1();
          const execute = createActionExecutor({
            reviewRecords: () => records, reviewEnginesList: async () => ({ items: [{ value: engineId, label: 'Fixture Agent' }] }),
            executionRunStart: deps.executionRunStart, executionRunCheckProtocolV2: deps.executionRunCheckProtocolV2,
          });
          const input = ReviewStartInputSchema.parse({ sessionId: session.sessionId, scope: 'repository', instructions: 'Review the code.',
            reviewers: [{ kind: 'engine', engineId, modelSelection, ...(connectedServices ? { connectedServices } : {}) }] });
          const result = await execute.execute(REVIEW_START_ACTION_ID_V1, input, { surface: 'ui', authority: 'present_user',
            defaultSessionId: session.sessionId, serverId: owner.serverId, runtimeAccountId: owner.accountId });
          const receipt = readReviewStartActionResultV1(result, input);
          if (receipt.kind !== 'native' || !receipt.runs[0]) throw new Error(`Missing attached Review admission: ${JSON.stringify(result)}`);
          runId = receipt.runs[0].runId;
        } else {
          ({ runId } = await fixture.start({ modelSelection, connectedServices, retentionPolicy: 'resumable' }));
        }
        try {
          const launchIndex = connectedServices ? 1 : 0;
          await vi.waitFor(() => {
            expect(fixture.nativeOpen.mock.calls[launchIndex]?.[0]).toBeDefined();
          }, { timeout: 10_000 });
          expect(accountRequests[launchIndex]).toEqual(connectedServices ?? ownerAccounts);
          expect(fixture.nativeOpen.mock.calls[launchIndex]?.[0].configuration?.model.value).toBeNull();
        } finally {
          if (bridge) {
            await bridge.stop(runId);
            await bridge.waitForTerminal(runId);
          } else {
            await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId }, peer);
            await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_WAIT, { runId }, peer);
          }
        }
      }
    },
  });
}, 60_000);

it.each([
  { starter: 'a guest', title: "a guest, without the Session's account" },
  { starter: 'a guest', title: "a guest, on the Session's model when nobody pays for it", parentModel: { modelId: 'free-model' }, modelId: 'free-model' },
  { starter: 'a guest', title: 'a guest, without the model that account pays for', parentModel: { modelId: 'paid-model', modelSelection: {
    source: 'connected_account' as const, purpose: { consumer: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, purpose: 'upstream' },
    endpointTemplateId: 'responses', agentTargetKey: 'agent:test.c42.attribution/agent', modelId: 'paid-model' } } },
  { starter: 'a guest', title: "a guest, without a model of the owner's Provider connection", parentModel: { modelId: 'paid-model', modelSelection: {
    providerConnectionId: 'pc_of_the_owner', agentTargetKey: 'agent:test.c42.attribution/agent', modelId: 'paid-model' } } },
  { starter: 'a guest', title: "a guest, without a Team's model", parentModel: { modelId: 'paid-model', teamCredentialModel: {
    kind: 'team_credential_provider_model' as const, teamId: 'team', resourceId: 'team-model', expectedResourceRevision: 1, deliveryMode: 'brokered' as const,
    agentTargetKey: 'agent:test.c42.attribution/agent', modelId: 'paid-model' } } },
  { starter: 'the owner', title: "the owner, with the Session's account" },
])("starts a Run in the owner's Session for $title, when they name none in the App", async ({ starter, parentModel, modelId }) => {
  const accounts: unknown[] = [];
  const opened: AgentSessionOpenRequest[] = [];
  await withAdmittedSessionRun({ resume: true, agentNativeHome: true, tools: accountTools, parentMetadata: { machineId: 'admitted-machine' },
    parentConnectedServices: ownerAccounts, parentModel, connectedAccounts: request => { accounts.push(request.connectedServices); return { ACME_ACCOUNT: 'owner-work' }; },
    registerHomeRoutes, async run(fixture) {
    const { agentIdentity, rpc, session } = fixture;
    const failures = serveRunAgents(fixture, async (_tools, request) => { opened.push(request); });
    // The App leaves out the model and the account the person didn't touch.
    const start = { intent: 'delegate', backendTarget: { kind: 'agent', identity: agentIdentity }, instructions: 'Tidy up.',
      permissionMode: 'yolo', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', modelSelection: undefined, connectedServices: undefined };
    let runId: string;
    if (starter === 'a guest') runId = await startAsGuestInApp(fixture, start);
    else {
      const raw = await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_START, { sessionId: session.sessionId, ...start },
        { verifiedPeerAuthority: 'present_user', localActionContext: { surface: 'rpc', authority: 'present_user' } });
      expect(raw, JSON.stringify(raw)).toMatchObject({ runId: expect.any(String) });
      ({ runId } = raw as { runId: string });
    }
    await vi.waitFor(async () => { expect([failures, await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId },
      { signal: new AbortController().signal, callerAuthority: 'present_user' } as never)]).toMatchObject([[], { run: { status: 'succeeded' } }]); },
    { timeout: 60_000, interval: 500 });
    const state = (await readRetainedExecutionRunRecord(runId))?.state;
    expect(state?.launch?.connectedServicesSelection).toEqual(starter === 'a guest' ? null : ownerAccounts);
    expect(state?.launch?.modelId).toBe(modelId);
    expect(state?.launch?.teamCredentialModel).toBeUndefined();
    expect(accounts).toEqual(starter === 'a guest' ? [] : [ownerAccounts]);
    expect(opened).toHaveLength(1);
  } });
}, 120_000);

it.each([
  { title: 'a guest continues the owner\'s Run', starter: 'alice', taker: 'guest' },
  { title: 'the owner continues a guest\'s Run', starter: 'guest', taker: 'alice' },
  { title: 'a guest continues their own Run', starter: 'guest', taker: 'guest' },
])('a child runs on the right accounts when $title', async ({ starter, taker }) => {
  vi.stubEnv('OPENAI_API_KEY', 'owner-key');
  const opened: AgentSessionOpenRequest[] = [];
  const accounts: { runId: string; connectedServices: unknown }[] = [];
  await withAdmittedSessionRun({ resume: true, agentNativeHome: true, tools: accountTools, parentMetadata: { machineId: 'admitted-machine' },
    connectedAccounts: request => { accounts.push({ runId: request.runId, connectedServices: request.connectedServices }); return { ACME_ACCOUNT: 'owner-work' }; },
    registerHomeRoutes, async run(fixture) {
    const { agentIdentity, rpc } = fixture;
    const start = { intent: 'delegate', backendTarget: { kind: 'agent', identity: agentIdentity }, instructions: 'Tidy up.',
      permissionMode: 'yolo', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response' };
    const children: Awaited<ReturnType<typeof call>>[] = [];
    const followed: Awaited<ReturnType<typeof call>>[] = [];
    const finishContinuedTurn = Promise.withResolvers<void>();
    let runId: string;
    const continuedWork: { retained: Awaited<ReturnType<typeof readRetainedExecutionRunRecord>> } = { retained: null };
    let turns = 0;
    const failures = serveRunAgents(fixture, async (tools, request) => {
      opened.push(request);
      if (++turns !== 2) return;
      continuedWork.retained = await readRetainedExecutionRunRecord(runId);
      const child = await call(tools, 'execution.run.start', start);
      children.push(child);
      // The Agent that started it can still follow it.
      if (!child.isError) followed.push(await call(tools, 'execution.run.get', { runId: (JSON.parse(child.text) as { runId: string }).runId }));
      await finishContinuedTurn.promise;
    });
    if (starter === 'alice') {
      const agent = await openSessionAgent(fixture, starter);
      const reply = await call(agent.client, 'execution.run.start', { ...start, modelId: 'run-model', connectedServices: ownerAccounts });
      expect(reply, reply.text).toMatchObject({ isError: false });
      ({ runId } = JSON.parse(reply.text) as { runId: string });
      await agent.close();
    } else {
      runId = await startAsGuestInApp(fixture, start);
    }
    await vi.waitFor(async () => { expect([failures, await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId },
      { signal: new AbortController().signal, callerAuthority: 'present_user' } as never)]).toMatchObject([[], {
      run: { status: 'succeeded', lifecycle: { state: 'recoverable_with_input' } } }]); }, { timeout: 60_000, interval: 500 });
    const agent = await openSessionAgent(fixture, taker, 'turn-2');
    try {
      const sent = await call(agent.client, 'execution.run.send', { runId, message: 'Go on.', resume: true, localInputId: 'second' });
      expect(sent, sent.text).toMatchObject({ isError: false });
      await vi.waitFor(() => { expect([failures, children.map(child => child.isError ? child.text : 'started'), turns]).toEqual([[], ['started'], 3]); }, { timeout: 60_000 });
      const childId = (JSON.parse(children[0]!.text) as { runId: string }).runId;
      // A guest who may continue the owner's Run already works on that Run's account; a child adds none.
      const usedAccounts = starter === 'alice' ? [runId, childId] : [];
      expect([...new Set(accounts.map(request => request.runId))]).toEqual(usedAccounts);
      expect(new Set(accounts.map(request => JSON.stringify(request.connectedServices))).size).toBe(usedAccounts.length ? 1 : 0);
      const environments = opened.map(request => request.launchEnvironment?.values ?? {});
      const ownerSignIn = { OPENAI_API_KEY: 'owner-key', ...(starter === 'alice' ? { ACME_ACCOUNT: 'owner-work' } : {}) };
      const guestHome = { ATTRIBUTION_AGENT_HOME: expect.stringContaining('requester-homes') };
      // A Run the guest started in the App stays in their own Agent home, also when the owner continues it.
      for (const environment of environments.slice(0, 2)) {
        expect(environment).toMatchObject(starter === 'guest' ? guestHome : ownerSignIn);
        if (starter === 'guest') expect(environment).not.toHaveProperty('OPENAI_API_KEY');
      }
      // A child gets what its Run has. Only the owner's own request takes their sign-in back, and never a guest's.
      const childOwner = starter === 'guest' && taker === 'guest' ? 'guest' : 'alice';
      expect(environments[2]).toMatchObject(childOwner === 'guest' ? guestHome : ownerSignIn);
      expect(environments[2]).not.toHaveProperty(childOwner === 'guest' ? 'OPENAI_API_KEY' : 'ATTRIBUTION_AGENT_HOME');
      expect(followed).toMatchObject([{ isError: false }]);
      const [run, child] = await Promise.all([runId, childId].map(async id => (await readRetainedExecutionRunRecord(id))?.state));
      const asked = { actionRequestAttributionV1: { requester: { accountId: taker } } };
      expect(continuedWork.retained?.state).toMatchObject({ admittedAccountId: starter, launch: asked });
      expect(run).toMatchObject({ admittedAccountId: starter, launch: asked });
      expect(child).toMatchObject({ admittedAccountId: childOwner, launch: asked });
    } finally {
      finishContinuedTurn.resolve();
      await agent.close();
    }
  } });
}, 240_000);

it('a guest\'s own Run stays the guest\'s when it goes on after its process ended', async () => {
  vi.stubEnv('OPENAI_API_KEY', 'owner-key');
  const opened: AgentSessionOpenRequest[] = [];
  const accounts: unknown[] = [];
  const answers: string[] = [];
  await withAdmittedSessionRun({ resume: true, agentNativeHome: true, tools: accountTools, parentMetadata: { machineId: 'admitted-machine' },
    connectedAccounts: request => { accounts.push(request.connectedServices); return { ACME_ACCOUNT: 'owner-work' }; },
    registerHomeRoutes, async run(fixture) {
    const { agentIdentity, rpc } = fixture;
    // Each turn's Agent tries one change that only the owner's own work may make.
    const failures = serveRunAgents(fixture, async (tools, request) => {
      opened.push(request);
      answers.push((await call(tools, ...accountChanges[0])).text);
    });
    const settled = async (runId: string, turns: number) => {
      await vi.waitFor(async () => { expect([failures, answers.length, await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId },
        { signal: new AbortController().signal, callerAuthority: 'present_user' } as never)]).toMatchObject([[], turns, {
        run: { status: 'succeeded', lifecycle: { state: 'recoverable_with_input' } } }]); }, { timeout: 60_000, interval: 500 });
    };
    const firstRunId = await startAsGuestInApp(fixture, { intent: 'delegate', backendTarget: { kind: 'agent', identity: agentIdentity },
      instructions: 'Tidy up.', permissionMode: 'yolo', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response' });
    await settled(firstRunId, 1);
    // What the first process saved, under an id this process has never held: it has only the record to go by.
    const saved = (await readRetainedExecutionRunRecord(firstRunId))?.state;
    if (!saved) throw new Error('The Run was not saved');
    const runId = 'run-of-an-ended-process';
    await retainExecutionRunState({ ...saved, runId, callId: `${runId}-call`, sidechainId: `${runId}-side` });

    const agent = await openSessionAgent(fixture, 'guest', 'turn-2');
    try {
      const sent = await call(agent.client, 'execution.run.send', { runId, message: 'Go on.', resume: true, localInputId: 'second' });
      expect(sent, sent.text).toMatchObject({ isError: false });
    } finally { await agent.close(); }
    await settled(runId, 2);

    for (const answer of answers) expect(answer).toContain('Ask the Session owner to send this request');
    expect(accounts).toEqual([]);
    // Only these two values: a failure must not print the whole environment.
    expect(opened.map(({ launchEnvironment }) => ({ home: launchEnvironment?.values.ATTRIBUTION_AGENT_HOME,
      hasOwnersKey: 'OPENAI_API_KEY' in (launchEnvironment?.values ?? {}) }))).toEqual(Array(2).fill({
      home: expect.stringContaining('requester-homes'), hasOwnersKey: false }));
  } });
}, 240_000);

it.each([
  { sender: 'the owner', options: {} },
  { sender: 'another guest', options: { runPendingSender: 'shared editor' } },
] as const)('a message from $sender that waited through a restart opens a guest\'s kept Run as the guest\'s', async ({ options }) => {
  vi.stubEnv('OPENAI_API_KEY', 'owner-key');
  const opened: AgentSessionOpenRequest[] = [];
  const accounts: unknown[] = [];
  await withAdmittedSessionRun({ parentRuntime: true, resume: true, agentNativeHome: true, tools: accountTools,
    connectedAccounts: request => { accounts.push(request.connectedServices); return { ACME_ACCOUNT: 'owner-work' }; },
    ...options, async run(fixture) {
    const { agentIdentity, rpc, session, credentials, serverHttpBaseUrl, requesterWorkAttributionV1: { machineId } } = fixture;
    let turns = 0;
    const failures = serveRunAgents(fixture, async (_tools, request) => { opened.push(request); turns += 1; });
    const firstRunId = await startAsGuestInApp(fixture, { intent: 'delegate', backendTarget: { kind: 'agent', identity: agentIdentity },
      instructions: 'Tidy up.', permissionMode: 'yolo', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response' });
    await vi.waitFor(async () => { expect([failures, await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId: firstRunId },
      { signal: new AbortController().signal, callerAuthority: 'present_user' } as never)]).toMatchObject([[], {
      run: { status: 'succeeded', lifecycle: { state: 'recoverable_with_input' } } }]); }, { timeout: 60_000, interval: 500 });
    // The record of a Run that takes messages, whose process ended while it waited for the next one.
    const saved = (await readRetainedExecutionRunRecord(firstRunId))?.state;
    if (!saved) throw new Error('The Run was not saved');
    const runId = 'kept-run-of-an-ended-process';
    await retainExecutionRunState({ ...saved, runId, callId: `${runId}-call`, sidechainId: `${runId}-side`, runClass: 'long_lived' });

    // Nobody asks for the Run by name: only the waiting message opens it.
    const response = await fetch(`${serverHttpBaseUrl}/v2/sessions/${session.sessionId}/execution-runs/${runId}/pending`, { method: 'POST',
      headers: { authorization: `Bearer ${credentials.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ v: 1, localId: 'waiting', targetMachineId: machineId, requestedAction: { v: 1, kind: 'enqueue' },
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Go on.' },
          meta: withSessionInputRequestV1({}, { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {} }) } } }) });
    expect(response.status, await response.text()).toBe(200);
    await vi.waitFor(() => { expect([failures, turns]).toEqual([[], 2]); }, { timeout: 60_000 });

    expect(opened[1]).toMatchObject({ kind: 'resume' });
    expect(accounts).toEqual([]);
    // Only these two values: a failure must not print the whole environment.
    expect(opened.map(({ launchEnvironment }) => ({ home: launchEnvironment?.values.ATTRIBUTION_AGENT_HOME,
      hasOwnersKey: 'OPENAI_API_KEY' in (launchEnvironment?.values ?? {}) }))).toEqual(Array(2).fill({
      home: expect.stringContaining('requester-homes'), hasOwnersKey: false }));
    await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId }, { verifiedPeerAuthority: 'present_user' });
  } });
}, 240_000);

it.each([
  { taker: 'guest', person: 'the guest' },
  { taker: 'alice', person: 'the owner' },
])('a guest\'s own Run can\'t start a Run outside the Session, and a new Session names who asked, when $person asks', async ({ taker }) => {
  const spawned: Parameters<ActionExecutorDeps['sessionSpawnNew']>[0][] = [];
  let fixture!: Fixture;
  await withAdmittedSessionRun({ resume: true, agentNativeHome: true, prepareAccountRoleOverrides: true, tools: startSessionInDaemon(() => fixture, spawned),
    parentMetadata: { machineId: 'admitted-machine' }, registerHomeRoutes,
    registerArtifactHome: (home, { accountId }) => { registerPlainArtifactRoutes(home, accountId); }, async run(current) {
    fixture = current;
    const start = { intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity }, instructions: 'Tidy up.',
      permissionMode: 'yolo', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response' };
    const detached: Awaited<ReturnType<typeof call>>[] = [];
    let session: Awaited<ReturnType<typeof call>> | undefined;
    let turns = 0;
    const failures = serveRunAgents(fixture, async tools => {
      if (++turns !== 2) return;
      detached.push(await call(tools, 'execution.run.start', { ...start, sessionId: null }),
        await call(tools, 'execution.run.ensure_or_start', { sessionId: null, start }));
      session = await call(tools, 'session.spawn_new', { creationKey: 'from-a-guests-run', directory: { kind: 'managed' } });
    });
    const runId = await startAsGuestInApp(fixture, start);
    await vi.waitFor(async () => { expect([failures, await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId },
      { signal: new AbortController().signal, callerAuthority: 'present_user' } as never)]).toMatchObject([[], {
      run: { status: 'succeeded', lifecycle: { state: 'recoverable_with_input' } } }]); }, { timeout: 60_000, interval: 500 });
    const agent = await openSessionAgent(fixture, taker, 'turn-2');
    try {
      const sent = await call(agent.client, 'execution.run.send', { runId, message: 'Go on.', resume: true, localInputId: 'second' });
      expect(sent, sent.text).toMatchObject({ isError: false });
      await vi.waitFor(() => { expect([failures, session]).toEqual([[], expect.anything()]); }, { timeout: 60_000 });
      // A Session's tools reach only that Session's Runs, whoever asks.
      expect(detached).toEqual([0, 1].map(() => ({ isError: true, text: expect.stringContaining('execution_run_scope_mismatch') })));
      expect(session, session?.text).toMatchObject({ isError: false });
      expect(spawned).toMatchObject([{ manager: { sessionId: fixture.session.sessionId }, context: {
        actionRequestAttributionV1: { requester: { accountId: taker } } } }]);
    } finally { await agent.close(); }
  } });
}, 240_000);

it.each([
  { starter: 'owner', settlement: 'success', host: 'their own computer', returns: true },
  { starter: 'guest', settlement: 'success', host: 'the owner\'s computer', returns: false },
  { starter: 'owner', settlement: 'pending', host: 'their own computer', returns: true },
  // The Session belongs to its starter, and the computer to somebody else.
  { starter: 'owner', settlement: 'success', host: 'a lent computer', signIn: 'plain', returns: true },
  { starter: 'owner', settlement: 'pending', host: 'a lent computer', signIn: 'plain', returns: true },
  // That computer can't read an encrypted Account's Sessions: the Session keeps its manager.
  { starter: 'owner', settlement: 'success', host: 'a lent computer of an encrypted Account', signIn: 'e2ee account', returns: false },
  { starter: 'guest', settlement: 'success', host: 'a lent computer', signIn: 'plain', returns: false },
] as const)('retains the child ($returns) for the $starter on $host when the Session start answers $settlement', async ({ starter, settlement, returns, ...host }) => {
  const childId = 'returned-by-session-start';
  const spawned: Parameters<ActionExecutorDeps['sessionSpawnNew']>[0][] = [];
  let fixture!: Fixture;
  await withAdmittedSessionRun({ resume: true, agentNativeHome: true, prepareAccountRoleOverrides: true,
    ...('signIn' in host ? { borrowedSessionSignIn: host.signIn } : {}),
    tools: startSessionInDaemon(() => fixture, spawned, settlement === 'pending'
      ? { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted', sessionId: childId }
      : { type: 'success', disposition: 'created', sessionId: childId,
      executionTarget: { serverId: 'home', machineId: 'admitted-machine' },
      organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' },
    }),
    parentMetadata: { machineId: 'admitted-machine' }, registerHomeRoutes,
    registerArtifactHome: (home, { accountId }) => { registerPlainArtifactRoutes(home, accountId); },
    async run(current) {
      fixture = current;
      let reply: Awaited<ReturnType<typeof callWithNotices>> | undefined;
      const failures = serveRunAgents(fixture, async tools => {
        reply = await callWithNotices(tools, 'session.spawn_new', {
          creationKey: 'capture-the-child', directory: { kind: 'managed' },
          ...(settlement === 'pending' ? { initialInput: { text: 'Start with this input.' } } : {}),
        });
      });
      const { rpc, session, agentIdentity } = fixture;
      const start = { intent: 'delegate', backendTarget: { kind: 'agent', identity: agentIdentity }, instructions: 'Start a new Session.',
        permissionMode: 'yolo', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response' };
      const runId = starter === 'guest' ? await startAsGuestInApp(fixture, start)
        : ExecutionRunStartResponseSchema.parse(await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_START,
          { sessionId: session.sessionId, ...start },
          { verifiedPeerAuthority: 'present_user', localActionContext: { surface: 'rpc', authority: 'present_user' } })).runId;
      await vi.waitFor(async () => {
        expect([failures, await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId })]).toMatchObject([
          [], { run: { status: 'succeeded' } },
        ]);
      }, { timeout: 60_000 });
      expect(reply, reply?.text).toMatchObject({ isError: false, text: expect.stringContaining(childId) });
      expect(spawned).toHaveLength(1);
      expect(spawned[0]?.manager).toEqual(returns ? undefined : { sessionId: session.sessionId });
      // A Run that won't be woken by the result is told so, and who gets it.
      const told = reply?.notices.filter(notice => notice.includes('startedSessionResult')).map(notice => JSON.parse(notice));
      expect(told).toEqual(returns ? [] : [{ startedSessionResult: {
        returnsToRun: false, goesToSessionId: session.sessionId, message: expect.stringContaining('lead Session'),
      } }]);
      const retained = await readRetainedExecutionRunRecord(runId);
      expect(retained).toBeTruthy();
      if (returns) {
        const firstInput = settlement === 'pending' ? buildSessionSpawnInitialInputLocalIdV1({
          sessionCreationTag: spawned[0]!.sessionCreationTag!,
        }) : undefined;
        expect(retained?.startedSessions?.map(child => ({
          sessionId: child.sessionId, requestLocalId: child.requestLocalId, initialInputLocalId: child.initialInputLocalId,
        }))).toEqual([{ sessionId: childId, requestLocalId: expect.any(String), initialInputLocalId: firstInput }]);
      } else {
        expect(retained).not.toHaveProperty('startedSessions');
      }
    },
  });
}, 120_000);

it.each([
  { sender: 'owner', asked: 'yolo', expected: 'yolo' },
  // A token may only go on with a Run inside its own limits. Its turn starts the Sessions.
  { sender: 'limited token', asked: 'default', expected: 'default' },
  { sender: 'owner after lowering the Run', asked: 'yolo', expected: 'default' },
  { sender: 'guest on a lent computer', asked: 'yolo', expected: 'yolo' },
] as const)('continues a Session starter across two returns for $sender', async ({ sender, asked, expected }) => {
  const childIds = ['first-started-session', 'second-started-session'];
  const limited = sender === 'limited token';
  const lent = sender === 'guest on a lent computer';
  const spawned: Parameters<ActionExecutorDeps['sessionSpawnNew']>[0][] = [];
  let fixture!: Fixture;
  const completed = new Set<string>();
  await withAdmittedSessionRun({
    parentRuntime: true, resume: true, prepareAccountRoleOverrides: true, parentPermissionMode: 'yolo',
    ...(limited ? { runPendingLimits: { models: null, permissionModes: ['default'] } } : {}),
    ...(lent ? { borrowedSessionSignIn: 'plain' } : {}),
    tools: startSessionInDaemon(() => fixture, spawned, () => ({
      type: 'success', disposition: 'created', sessionId: childIds[spawned.length]!,
      executionTarget: { serverId: 'home', machineId: 'admitted-machine' },
      organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' },
    })),
    registerHomeRoutes(home) {
      for (const [index, childId] of childIds.entries()) {
        const failed = lent && index === 1;
        home.get('/v2/sessions/' + childId, async () => ({ session: createSessionRecordFixture({
          id: childId, encryptionMode: 'plain', metadata: JSON.stringify(createTestMetadata({ machineId: 'admitted-machine' })),
        }) }));
        home.get('/v1/sessions/' + childId + '/turns', async () => ({
          v: 1, sessionId: childId, updatedAt: 2, turns: completed.has(childId) ? [{
            turnId: 'child-turn', startedAt: 1, status: failed ? 'failed' : 'completed', terminalAt: 2, updatedAt: 2,
            transcriptAnchors: failed ? {} : { finalAssistantMessageSeq: 2 },
          }] : [],
        }));
        home.get('/v1/sessions/' + childId + '/messages', async () => ({
          messages: [{ id: 'child-answer', seq: 2, localId: null, createdAt: 2, updatedAt: 2, messageRole: 'agent',
            content: { t: 'plain', v: buildAcpAgentMessageEnvelope({ provider: 'claude', body: { type: 'message', message: 'Session answer.' } }) },
          }], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
        }));
      }
    },
    registerArtifactHome(home, { accountId }) { registerPlainArtifactRoutes(home, accountId); },
    async run(current) {
      fixture = current;
      const { session } = fixture;
      const observed: { wokenByHelper: boolean; ceiling: string | undefined }[] = [];
      const startingTurn = limited ? 2 : 1;
      const started = Promise.withResolvers<string>();
      const failures = serveRunAgents(fixture, async (tools, _opened, _context, { wokenByHelper, workAuthority }) => {
        observed.push({ wokenByHelper, ceiling: workAuthority?.admittedPermissionCeiling });
        if (limited && observed.length === 1) {
          const response = await fetch(`${fixture.serverHttpBaseUrl}/v2/sessions/${session.sessionId}/execution-runs/${await started.promise}/pending`, {
            method: 'POST', headers: { authorization: `Bearer ${fixture.credentials.token}`, 'content-type': 'application/json' },
            body: JSON.stringify({ v: 1, localId: 'token-input', targetMachineId: fixture.requesterWorkAttributionV1.machineId,
              content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Start two read-only Sessions.' },
                meta: withSessionInputRequestV1({}, { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {} }) } } }),
          });
          expect(response.status, await response.text()).toBe(200);
        }
        if (observed.length !== startingTurn) return;
        for (const childId of childIds) {
          const reply = await call(tools, 'session.spawn_new', {
            creationKey: childId, directory: { kind: 'managed' }, permissionMode: 'read-only',
          });
          expect(reply, reply.text).toMatchObject({ isError: false, text: expect.stringContaining(childId) });
        }
      });
      const starter = await fixture.start({ permissionMode: asked, retentionPolicy: 'resumable' });
      started.resolve(starter.runId);
      const waitForTurn = (count: number) => vi.waitFor(async () => {
        expect(failures).toEqual([]);
        expect(observed).toHaveLength(count);
        expect(await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId: starter.runId },
          { verifiedPeerAuthority: 'present_user' })).toMatchObject({ run: { status: 'succeeded' } });
      }, { timeout: 15_000 });
      await waitForTurn(startingTurn);
      expect(observed.at(-1)?.ceiling).toBe(asked);
      expect(spawned.map(item => item.permissionMode)).toEqual(['read-only', 'read-only']);
      const retained = await readRetainedExecutionRunRecord(starter.runId);
      expect(retained?.startedSessions).toMatchObject(childIds.map(sessionId => ({
        sessionId, causalPermissionAuthority: { admittedPermissionCeiling: asked },
      })));
      const keepsSenderLimit = () => vi.waitFor(async () => {
        expect((await readRetainedExecutionRunRecord(starter.runId))?.state.launch?.workLimitedBySender).toBe(true);
      }, { timeout: 10_000 });
      if (limited) await keepsSenderLimit();
      const lowerRun = sender === 'owner after lowering the Run' ? async () => {
        const kept = await readRetainedExecutionRunRecord(starter.runId);
        if (!kept) throw new Error('Missing retained Run');
        await retainExecutionRunState({ ...kept.state, permissionMode: 'default' });
      } : undefined;

      await fixture.restartDaemon();
      for (const [index, childId] of childIds.entries()) {
        completed.add(childId);
        await fixture.replaceSessionHost(lowerRun);
        await waitForTurn(startingTurn + index + 1);
        expect(observed.at(-1)).toEqual({ wokenByHelper: true, ceiling: expected });
        if (limited) await keepsSenderLimit();
      }
      if (!lent) return;
      expect((await readRetainedExecutionRunRecord(starter.runId))?.startedSessions?.map(child => child.sourceTurn?.status))
        .toEqual(['completed', 'failed']);
      // Both results are in: opening the Session once more brings neither of them again.
      await fixture.replaceSessionHost();
      await expect(vi.waitFor(() => { expect(observed.length).toBeGreaterThan(startingTurn + childIds.length); }, { timeout: 5_000 })).rejects.toThrow();
      expect(failures).toEqual([]);
    },
  });
}, 120_000);


const helperService = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
const helperSignInCases = [
  { title: 'saved account and Agent default on a follow-up round', choice: 'account', leadService: helperService, followUp: true },
  { title: 'saved account, lead connected to the same service', choice: 'account', leadService: helperService },
  { title: 'saved pool, lead connected to another service', choice: 'group', leadService: { pluginId: 'test.other', localId: 'login' } },
  { title: 'one connected account without a saved default', choice: 'native', leadService: helperService },
  { title: 'explicit computer sign-in', choice: 'explicit_native', leadService: helperService },
  { title: 'guest without a lent default', choice: 'guest', leadService: helperService },
] as const;

it.each(helperSignInCases)('starts a helper on the new Session sign-in: $title', async (testCase) => {
  const { choice, leadService } = testCase;
  const followUp = 'followUp' in testCase;
  const accountId = 'helper-work';
  const groupId = 'helper-pool';
  const target = choice === 'account' ? { kind: 'account', account: { service: helperService, accountId } }
    : choice === 'group' ? { kind: 'group', service: helperService, groupId } : null;
  const leadServiceKey = `${leadService.pluginId}/${leadService.localId}`;
  const serviceKey = `${helperService.pluginId}/${helperService.localId}`;
  const materialized: unknown[] = [];
  const opened: AgentSessionOpenRequest[] = [];
  const helper = { pluginId: 'test.c42.attribution', localId: 'helper' };
  const expectedBinding = choice === 'account' ? { source: 'connected', selection: 'profile', profileId: accountId }
    : choice === 'group' ? { source: 'connected', selection: 'group', groupId } : undefined;
  await withAdmittedSessionRun({ additionalAgent: true, resume: true, tools: accountTools,
    ...(followUp ? { parentModel: { modelId: 'session-model' } } : {}),
    connectedProfile: {
      connectedAccountsV4: [{ ref: { service: helperService, accountId }, status: 'connected', authenticationModeId: 'oauth',
        revisionSemantics: 'legacy_unfenced', credentialRevision: null, configurationReady: true, configurationRevision: null,
        scopes: [], providerIdentity: { email: 'work@example.test' } }],
      connectedAccountGroupsV4: [{ v: 1, ref: { service: helperService, groupId }, incarnation: 'pool-1',
        displayName: 'Work pool', policy: ConnectedServiceAuthGroupPolicyV2Schema.parse({ autoSwitch: false }), activeConnectedAccountId: accountId,
        generation: 1, runtimeStateRevision: 0, state: {}, createdAt: 1, updatedAt: 1,
        members: [{ v: 1, connectedAccountId: accountId, priority: 100, enabled: true, state: {}, createdAt: 1, updatedAt: 1 }] }],
    },
    parentMetadata: { machineId: 'admitted-machine' },
    parentConnectedServices: { v: 2, bindingsByServiceId: {
      [leadServiceKey]: { source: 'connected', selection: 'profile', profileId: 'lead-work' },
    } },
    connectedAccounts: request => { materialized.push(request.connectedServices); return { HELPER_CREDENTIAL: 'fixture' }; },
    registerHomeRoutes(home, owner) {
      registerHomeRoutes(home, owner);
      home.get(`${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`, async () => ({ status: 'present', revision: 3,
        content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: target ? [
          { purpose: { consumer: helper, purpose: 'upstream' }, target },
        ] : [] } } } }));
    },
    async run(fixture) {
      const failures = serveRunAgents(fixture, async (_tools, request) => { opened.push(request); });
      const lead = await openSessionAgent(fixture, choice === 'guest' ? 'guest' : 'alice', 'turn-1', 'yolo', undefined, 'srv_admitted_home');
      try {
        const backendTarget = { kind: 'agent', identity: helper } as const;
        const runInput = { intent: choice === 'account' ? 'agent' : 'delegate', backendTarget, instructions: 'Check the work.', permissionMode: 'yolo',
          retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
          ...(choice === 'explicit_native' ? { connectedServices: null, modelId: 'default' } : {}) };
        const reply = choice === 'group'
          ? await call(lead.client, SUBAGENTS_DELEGATE_START_ACTION_ID_V1,
            { backendTargetKeys: [buildBackendTargetKeyV2(backendTarget)], instructions: 'Check the work.', permissionMode: 'yolo' })
          : await call(lead.client, EXECUTION_RUN_START_ACTION_ID_V1, runInput);
        if (choice === 'guest') {
          // Carrying a guest's default belongs to requester qualification; there is no loan in this fixture.
          expect(reply.isError, reply.text).toBe(true);
          expect(JSON.parse(reply.text)).toMatchObject({
            errorCode: 'execution_run_child_choice_required',
            error: expect.stringContaining('Choose a model and an account for this Run.'),
          });
          expect(materialized).toEqual([]);
          expect(opened).toEqual([]);
          return;
        }
        expect(reply, JSON.stringify([reply.text, fixture.readHomeBoundary(), fixture.daemonObservations])).toMatchObject({ isError: false });
        const answer = JSON.parse(reply.text);
        const receipt = choice === 'group' ? answer.results[0].result : answer;
        const { runId } = receipt;
        const expectedLabel = expectedBinding ? expect.stringMatching(choice === 'group' ? /pool/ : /account/)
          : 'This computer’s own sign-in';
        expect(receipt.signIn).toEqual([expect.objectContaining({ label: expectedLabel,
          ...(choice === 'group' ? { name: 'Work pool' } : {}) })]);
        expect(JSON.stringify(receipt.signIn)).not.toContain('work@example.test');
        await vi.waitFor(async () => { expect([failures, await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId },
          { verifiedPeerAuthority: 'present_user' })]).toMatchObject([[], {
          run: { status: 'succeeded' },
        }]); }, { timeout: 60_000, interval: 500 });
        expect(opened).toHaveLength(1);
        const binding = expectedBinding ? { [serviceKey]: expectedBinding } : {};
        expect(materialized).toEqual(expectedBinding ? [{ v: 2, bindingsByServiceId: binding }] : []);
        const raw = await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId },
          { verifiedPeerAuthority: 'present_user' });
        expect(raw).toMatchObject({ run: { signIn: [{ label: expectedLabel }], resolvedSelection: {
          connectedServices: choice === 'explicit_native' ? null : { v: 2, bindingsByServiceId: binding },
        } } });
        const retained = await readRetainedExecutionRunRecord(runId);
        expect(retained?.state.signIn).toEqual(receipt.signIn);
        if (followUp) {
          if (!retained) throw new Error('Missing retained helper launch for follow-up round');
          expect(opened[0]?.configuration?.model.value).toBeNull();
          const { modelId, modelSelection, connectedServices } = resolveRetainedExecutionRunStartOptions(retained.state);
          const next = await call(lead.client, EXECUTION_RUN_START_ACTION_ID_V1, {
            ...runInput, instructions: 'Check the work again.', modelId, modelSelection, connectedServices,
          });
          expect(next.isError, next.text).toBe(false);
          const nextReceipt = JSON.parse(next.text);
          expect(nextReceipt.signIn).toEqual(receipt.signIn);
          await vi.waitFor(async () => { expect([failures, await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET,
            { runId: nextReceipt.runId }, { verifiedPeerAuthority: 'present_user' })]).toMatchObject([[], {
            run: { status: 'succeeded', signIn: [{ label: expectedLabel }] },
          }]); }, { timeout: 60_000, interval: 500 });
          expect((await readRetainedExecutionRunRecord(nextReceipt.runId))?.state.signIn).toEqual(receipt.signIn);
          expect(opened.map(request => request.configuration?.model.value)).toEqual([null, null]);
          expect(materialized).toEqual(Array.from({ length: 2 }, () => ({ v: 2, bindingsByServiceId: binding })));
        }
        if (choice === 'account' && !followUp) {
          const list = await call(lead.client, EXECUTION_RUN_LIST_ACTION_ID_V1, {});
          expect(list.isError, list.text).toBe(false);
          expect(JSON.parse(list.text)).toMatchObject({ runs: [expect.objectContaining({ runId, signIn: [{ label: expectedLabel }] })] });
        }
      } finally { await lead.close(); }
    },
  });
}, 120_000);

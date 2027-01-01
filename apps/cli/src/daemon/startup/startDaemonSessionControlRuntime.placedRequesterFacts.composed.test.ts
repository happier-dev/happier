import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { ApiSessionClient } from '@/api/session/sessionClient';
import { createSessionSocketTransport } from '@/api/session/connection/createSessionSocketTransport';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests }
  from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { bindApiSessionSocketMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { createPlainSessionFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';

import { prepareSessionMcpNativeLaunch } from '@/mcp/runtime/sessionMcpNativeLaunchMaterial';
import { readMcpExecutionSource } from '@/mcp/runtime/mcpExecutionSource';
import { deriveAgentIsolationMemberIdentity } from '@/daemon/agentIsolation/provisioning';
import { WITHHELD_SESSION_CREDENTIALS } from '@/agent/runtime/lifecycle/withheldSessionAccount';

import { writeStoredCredentialsForServerId } from '@/persistence';

import { AgentRuntimeDaemonServiceRequestV1Schema, type AgentRuntimeDaemonServiceRequestV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';

import { artifactReadResponse } from '@/testkit/http/artifactHome';

import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';

import { createSessionBirthProjectLookup } from '@/workspaces/resolveSessionProjectKey';

import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';

import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol';

import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';

import { WORKSPACE_EXECUTION_CONFIG_ROUTE_V1 } from '@happier-dev/protocol/workspaces/workspaceExecutionConfigRowV1';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null, io: vi.fn() }));
vi.mock('socket.io-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('socket.io-client')>();
  return { ...actual, io: (...args: Parameters<typeof actual.io>) =>
    boundary.io.getMockImplementation() ? boundary.io(...args) : actual.io(...args) };
});
vi.mock('@/api/connection/createLoopbackReadinessProbe', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/connection/createLoopbackReadinessProbe')>(),
  createLoopbackReadinessProbe: () => async () => ({ status: 'ready' as const }),
}));
// Only Home HTTP and the control listener are substituted. Signed requester
// custody recovery, the daemon dispatcher and capability preparation stay real.
vi.mock('@/daemon/controlServer', () => ({ startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
  boundary.control = input;
  return { port: 43129, stop: async () => {} };
} }));
afterEach(() => { vi.restoreAllMocks(); boundary.control = null; boundary.io.mockReset(); });

it('gives a placed runner its requester’s selected MCP, repair limit and Pending check-in, holds while Home Settings lag, and refuses another person’s Session', async () => {
  const homeServerIdentityId = 'srv_placed_requester';
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    homeServerIdentityId,
    resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: homeServerIdentityId }),
    accountSettings: { coordinationAutonomousCheckIn: { afterTurns: 9 }, automaticFixRounds: { maxRounds: 8 } },
  });
  const credentials = h.requester.bootstrap.credentials;
  expect(h.requester.bootstrap.attribution.accountId).toBe('requester');
  expect(credentials.token).not.toBe('custodian-token');
  expect(h.tracked.hostedSession).toBeUndefined();
  const localId = 'placed-causal-input';
  const content = { role: 'user', content: { type: 'text', text: 'Reply to the sender' }, meta: {
    happierProvenanceV1: { v: 1, kind: 'host', producer: 'sessionAction' },
    happierInputRequestV1: { v: 1, producer: 'sessionAction', caller: { kind: 'host' },
      sourceSession: { sourceSessionId: 'sender', sourceTurnId: 'turn', via: 'action' },
      replyIntent: { mode: 'wait' }, permission: {} },
  } };
  const readHome = vi.mocked(axios.get).getMockImplementation()!;
  let foreignOwner = false;
  const catalogReaders: unknown[] = [];
  vi.mocked(axios.get).mockImplementation(async (url, config) => {
    const path = new URL(String(url)).pathname;
    if (path === `/v2/sessions/${h.sessionId}`) return { status: 200, data: { session: createSessionRecordFixture({
      id: h.sessionId, encryptionMode: 'plain', metadata: JSON.stringify({ machineId: 'machine' }),
      dataEncryptionKey: null, share: foreignOwner ? { accessLevel: 'view', canApprovePermissions: false } : null,
    }) } };
    if (path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) {
      catalogReaders.push(config?.headers?.Authorization);
      return { status: 200, data: { status: 'present', revision: 1,
        content: { t: 'plain', v: { v: 1, servers: [], bindings: [] } } } };
    }
    if (path.endsWith('/delivery-mutes')) return { status: 200, data: { scopes: [] } };
    if (path.includes('/messages/by-local-id/')) return { status: 200, data: { message: {
      id: 'placed-causal-message', seq: 9, localId, messageRole: 'user', createdAt: 1000, updatedAt: 1000,
      content: { t: 'plain', v: content }, inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' },
    } } };
    return await readHome(url, config);
  });
  const readDaemonSettings = async (minimumVersion: number | null) => {
    const response = await h.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'session_settings', minimumVersion } });
    if (!response.ok) throw new PluginError(response.error);
    if (response.result.kind !== 'admitted_facts' || response.result.facts.kind !== 'session_settings') {
      throw new Error('Expected the daemon Session settings result');
    }
    return response.result.facts.settings;
  };
  // Observe the response at the actual daemon boundary before asserting the consumer.
  const settingsReads: ReturnType<typeof readDaemonSettings>[] = [];
  const readSettings = (minimumVersion: number | null) => {
    const read = readDaemonSettings(minimumVersion);
    settingsReads.push(read);
    void read.catch(() => undefined);
    return read;
  };
  const readMcp = () => h.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'selected_mcp' } });
  expect(await h.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'session_home' } }))
    .toMatchObject({ ok: true, result: { facts: { homeServerIdentityId } } });
  expect(await readMcp()).toMatchObject({ ok: true, result: { kind: 'admitted_facts', facts: {
    kind: 'selected_mcp', mcpServers: {}, mcpServerIdentities: {}, mcpToolApprovalSettings: {},
  } } });
  expect(catalogReaders).toEqual([`Bearer ${credentials.token}`]);
  const initialProtectedSessionSettings = await readSettings(null);
  const sessionSocket = createApiSessionSocketStub({ connected: true });
  const userSocket = createApiSessionSocketStub({ connected: true });
  bindApiSessionSocketMock(boundary.io, sessionSocket);
  const serverUrl = h.requester.bootstrap.serverHttpBaseUrl;
  const features = FeaturesResponseSchema.parse({
    features: { sessions: { enabled: true, autonomousExchange: { enabled: true } } },
    capabilities: { session: { pendingInput: { protocolVersion: 1 } } },
  });
  const homeFetch = vi.mocked(globalThis.fetch);
  const fetchHome = homeFetch.getMockImplementation()!;
  homeFetch.mockImplementation(async (request, init) => {
    const url = new URL(request instanceof Request ? request.url : String(request));
    if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') return Response.json(features);
    return await fetchHome(request, init);
  });
  resetActiveAccountSettingsSnapshotForTests();
  onTestFinished(() => resetActiveAccountSettingsSnapshotForTests());
  const client = new ApiSessionClient(credentials.token, createPlainSessionFixture({ id: h.sessionId,
    pendingCount: 1, pendingVersion: 3, latestTurnStatus: 'in_progress' }), {
    localMachineId: 'machine', authenticatedAccountId: 'requester',
    metadataAuthority: { kind: 'owner', credentials, readCurrentCredentials: async () => credentials },
    initialProtectedSessionSettings, readProtectedSessionSettings: readSettings,
    getServerFeaturesSnapshot: () => ({ status: 'ready', features }),
    transport: { serverId: h.requester.bootstrap.attribution.serverId, serverUrl,
      createAccountUpdatesSocket: () => userSocket,
      createSessionSocketTransport: binding => createSessionSocketTransport({ ...binding, token: credentials.token,
        serverUrl, accessKeyBinding: 'preestablished' }) },
  });
  onTestFinished(() => client.close());
  const settleEvent = 'session-pending-admission-settlement-v1';
  sessionSocket.emitWithAck.mockImplementation(async (event: string) => {
    if (event === settleEvent) return { v: 1, result: { status: 'alreadyAccepted', localId } };
    throw new Error('Unexpected protected runner socket event');
  });
  expect(getActiveAccountSettingsSnapshot()).toBeNull();
  expect(initialProtectedSessionSettings).toMatchObject({
    coordinationAutonomousCheckIn: { afterTurns: 9 }, automaticFixRounds: { maxRounds: 8 },
  });
  await expect(client.readCurrentAutomaticFixRounds()).resolves.toMatchObject({
    source: 'member', status: 'available', value: { maxRounds: 8 },
  });
  const reconcile = () => client.reconcileSessionInputForProviderDispatch({ localId, signal: h.signal });
  await vi.waitFor(async () => await expect(reconcile()).resolves.toBe('admitted'));
  expect(sessionSocket.emitWithAck).toHaveBeenCalledWith(settleEvent, expect.objectContaining({
    decision: expect.objectContaining({ kind: 'admit', validation: expect.objectContaining({ autonomousCheckIn: { afterTurns: 9 } }) }),
  }));

  // Home announces a newer Settings version than it serves yet: the daemon's
  // read must refuse with its typed cause, never an untyped stale failure.
  const settingsVersion = initialProtectedSessionSettings.settingsVersion + 1;
  sessionSocket.emitWithAck.mockClear();
  const readsBefore = settingsReads.length;
  userSocket.trigger('update', { id: 'foreign-settings', seq: 1, createdAt: 1,
    body: { t: 'account-settings-changed', settingsVersion } });
  await vi.waitFor(() => expect(settingsReads.length).toBeGreaterThan(readsBefore));
  await expect(settingsReads[readsBefore]).rejects.toMatchObject({ code: 'requester_admitted_facts_unavailable' });
  await vi.waitFor(async () => await expect(reconcile()).rejects.toMatchObject({
    code: 'requester_admitted_facts_unavailable', retryable: true,
  }));
  expect(sessionSocket.emitWithAck).not.toHaveBeenCalledWith(settleEvent, expect.anything());
  // Selected MCP reads the Session row on each read and refuses another person's Session.
  foreignOwner = true;
  expect(await readMcp()).toMatchObject({ ok: false, error: { code: 'requester_admitted_facts_unavailable' } });
  expect(catalogReaders).toHaveLength(1);
}, 60_000);

const HOME = 'srv_placed_requester';
const UNAVAILABLE = { ok: false, error: { code: 'requester_admitted_facts_unavailable' } };
type Operation = AgentRuntimeDaemonServiceRequestV1['operation'];
type Owner = 'requester' | 'custodian';

/** One plain Workflow Run whose running Step is waiting for its origin Session. */
function workflowRunFor(accountId: string, originSessionId: string) {
  const runId = `${accountId}-run`;
  const at = '2026-12-14T00:00:00.000Z';
  const localInputId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId, invocationRecordId: 'step' });
  const definition = { version: 1 as const, inputs: [], defaults: {}, blocks: [{ kind: 'step' as const, id: 'work',
    document: { text: 'Work', references: [], attachments: [] }, input: [], result: { kind: 'text' as const } }] };
  const index = { id: 'step', runId, sequence: '1', parentRecordId: 'root', memberOrdinal: '0', attempt: '0',
    lifecycle: 'admitting' as const, contentRevision: '0', createdAt: at, updatedAt: at };
  return { runId, localInputId, text: `${accountId} workflow input`,
    run: { id: runId, sourceArtifactId: null, ownerAccountId: accountId, visibleTeamId: null, failureUnseen: false,
      invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      origin: { kind: 'direct', originSessionId }, machineId: 'machine', state: 'running', revision: 5,
      workflowCustodyState: 'pending', originDeliveryAckRevision: null, attentionRequired: false, createdAt: at, updatedAt: at,
      availability: { pause: false, resumeBoundary: false, restoreWorkspace: false, cancel: false, inspectExecution: true, disabledReasons: [] } },
    acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: {
        startedBy: 'user', authoredDefinition: definition, definition, materializedLeaves: [], frozenChildren: {}, metadata: null,
        source: { kind: 'inline' }, inputs: {}, machineId: 'machine', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct', originSessionId }, authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
        resultDelivery: { kind: 'originating_session', originSessionId }, workDepth: 1 } })),
    row: { index, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: index.id, sequence: index.sequence,
        parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'work', scope: [] },
        attempt: '0', logicalInvocationRecordId: index.id,
        input: { document: { text: 'Work', references: [], attachments: [] }, input: [], renderedText: `${accountId} workflow input` },
        resultContract: { kind: 'text' }, execution: { kind: 'session', sessionId: originSessionId, localInputId } } })) } };
}

let guestHomeSequence = 0;

/**
 * A guest's placed Session on another person's Machine. Home holds different
 * content for each Account and answers strictly by bearer, so a reader that
 * falls back to the installed Account returns visibly wrong content.
 */
async function createGuestSessionOnAnotherPersonsMachine() {
  const custodian = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'custodian' })).toString('base64url')}.signature`, encryption: null };
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    credentials: custodian, homeServerIdentityId: HOME, serverUrl: `https://guest-home-${++guestHomeSequence}.test`,
    machineAccess: { custodianAccountId: 'custodian', role: 'use' },
    resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: HOME }),
    readAdditionalHttpResponse: async (url, request) => new URL(url).pathname === '/v1/account/profile'
      && request?.headers?.Authorization === `Bearer ${custodian.token}` ? { status: 200, data: { id: 'custodian' } } : undefined,
  });
  const { bootstrap } = h.requester;
  expect(bootstrap.attribution.accountId).toBe('requester');
  expect(bootstrap.allowNativeAccountCredentials).toBe(false);
  // The Machine's stored sign-in for this Home is its own person's, never the guest's.
  await writeStoredCredentialsForServerId(bootstrap.attribution.serverId, custodian);
  const home = { sessionOwnedByRequester: true, workflowOwner: null as Owner | null, movedTo: null as string | null };
  const reads: { path: string; owner: Owner }[] = [];
  const ownerOf = (path: string, headers: unknown): Owner => {
    const authorization = new Headers(headers as HeadersInit).get('authorization');
    const owner = authorization === `Bearer ${bootstrap.credentials.token}` ? 'requester'
      : authorization === `Bearer ${custodian.token}` ? 'custodian' : null;
    if (!owner) throw new Error(`Unknown Home bearer for ${path}`);
    reads.push({ path, owner });
    return owner;
  };
  const readHome = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (url, config) => {
    const path = new URL(String(url)).pathname;
    if (path === `/v2/sessions/${h.sessionId}`) {
      ownerOf(path, config?.headers);
      return { status: 200, data: { session: createSessionRecordFixture({ id: h.sessionId, encryptionMode: 'plain',
        // Right after a move Home still names the Project left behind; the start dropped that checkout's stamp.
        ...(home.movedTo ? { projectKey: 'left-project', metadata: JSON.stringify({ machineId: 'machine', path: home.movedTo }) }
          : { projectKey: 'project', metadata: JSON.stringify({ machineId: 'machine', path: h.cwd, workspaceId: 'workspace' }) }),
        share: home.sessionOwnedByRequester ? null : { accessLevel: 'view', canApprovePermissions: false } }) } };
    }
    if (path === '/v2/account/settings') {
      const requester = ownerOf(path, config?.headers) === 'requester';
      return { status: 200, data: { version: requester ? 2 : 9, content: { t: 'plain', v: {
        sessionPendingQueueDeliveryTiming: requester ? 'after_runtime_idle' : 'after_foreground_ready',
        notificationsSettingsV1: { readyIncludeMessageText: !requester },
        executionRunsNotifyParentOnCompletionDefault: !requester,
      } } } };
    }
    return await readHome(url, config);
  });
  const writeHome = vi.mocked(axios.post).getMockImplementation()!;
  vi.mocked(axios.post).mockImplementation(async (url, body, config) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/project-rows/list' || path === '/v1/account/project-rows/read') {
      ownerOf(path, config?.headers);
      const key = { kind: 'project-organization' as const, serverId: HOME, projectKey: 'project' };
      return projectAccountRowsReadHttpResponse([
        createPlainProjectAccountRefRow({ id: 'workspace', serverId: HOME, machineId: 'machine', rootPath: h.cwd,
          projectKey: 'project', createdAtMs: 1 }),
        { key, revision: 1, content: { t: 'plain', v: { key, value: { promptStack: [{ id: 'context', enabled: true, required: true,
          placement: 'system_append', ref: { kind: 'doc', artifactId: 'project-context' } }] } } } },
      ], path, body);
    }
    if (path === '/v1/artifacts/read') {
      const owner = ownerOf(path, config?.headers);
      return artifactReadResponse(body, id => id !== 'project-context' ? null : { id, ownerAccountId: owner, access: 'owner',
        encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_doc.v2', title: 'Project context' }),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, markdown: `${owner} project context`, createdAtMs: 1, updatedAtMs: 1 }) }) });
    }
    if (path === `${WORKSPACE_EXECUTION_CONFIG_ROUTE_V1}/read`) {
      const owner = ownerOf(path, config?.headers);
      expect(body).toEqual({ address: { serverId: HOME, refId: 'workspace' } });
      return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: { enabled: true, unavailable: 'ask',
        allowAdHoc: owner === 'requester', scriptOverrides: {}, services: {}, destination: { kind: 'machine', machineId: `${owner}-worker` } } } } };
    }
    if (path === WORKFLOW_RUN_STORAGE_HTTP_PATH) {
      const owner = ownerOf(path, config?.headers);
      const w = workflowRunFor(home.workflowOwner ?? owner, h.sessionId);
      const operation = String(Reflect.get(Object(body), 'operation'));
      const snapshot = { run: w.run, acceptedEnvelope: w.acceptedEnvelope };
      const replies: Record<string, unknown> = {
        'delivery.pull': { runs: [{ ...snapshot, hasOriginInputCandidates: true }] },
        get: snapshot,
        'run-key.census': { runId: w.runId, ownerAccountId: w.run.ownerAccountId, access: 'owner', encryptionMode: 'plain', visibleTeamId: null,
          ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
          dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] },
        'invocations.list': { invocations: [w.row.index], progressEnvelopesByInvocationId: { step: w.row.contentEnvelope } },
        'invocations.get': { invocation: w.row },
        'invocations.current': { invocation: w.row },
      };
      if (!(operation in replies)) throw new Error(`Unexpected Workflow storage operation: ${operation}`);
      return { status: 200, data: replies[operation] };
    }
    return await writeHome(url, body, config);
  });
  // The placement comes from the lookup a Session launch uses, not a typed-in value.
  const launch = createSessionBirthProjectLookup({ credentials: bootstrap.credentials, operationContext: bootstrap.savedSecretOperationContext,
    serverId: bootstrap.attribution.serverId, machineId: 'machine', signal: h.signal });
  await launch.readAssociation(h.cwd);
  // Repository detection is the Git boundary; this folder is not a repository.
  const placement = await launch.readPlacement(h.cwd, async () => ({ kind: 'not_a_repository' }));
  if (!placement?.projectKey) throw new Error('Launch did not admit the Project placement');
  h.tracked.launchPlacement = placement;
  reads.length = 0;

  /** Same runner and custody, asked for a Session that belongs to someone else. */
  const dispatchForAnotherSession = async (operation: Operation) => {
    const sessionId = 'another-persons-session';
    return await boundary.control!.agentRuntimeDaemonServices!.dispatch(
      AgentRuntimeDaemonServiceRequestV1Schema.parse({ v: 1, context: { token: 'a'.repeat(43), sessionId }, operation }),
      { sessionId, runner: h.runner, retainedAgent: h.retainedAgent, trackedSession: h.tracked,
        invocationContext: h.tracked.runnerAgentInvocationContext!, isCurrent: async () => true, signal: h.signal });
  };
  const expectRequesterReadsOnly = (path: string) => {
    expect(reads.map(read => read.path)).toContain(path);
    expect(reads.filter(read => read.owner !== 'requester')).toEqual([]);
  };
  const expectRefusedWithoutHomeRead = async (operation: Operation) => {
    reads.length = 0;
    expect(await dispatchForAnotherSession(operation)).toMatchObject(UNAVAILABLE);
    expect(reads).toEqual([]);
  };
  return { h, home, reads, expectRequesterReadsOnly, expectRefusedWithoutHomeRead };
}

it('starts native MCP placement for a Restricted member with no selected servers and refuses custodian placement', async () => {
  const { h, reads } = await createGuestSessionOnAnotherPersonsMachine();
  const bootstrap = h.requester.bootstrap;
  // This is the tracked state after a signed Restricted birth without an Account sign-in.
  const attribution = { ...bootstrap.attribution, serverId: HOME };
  h.tracked.requesterSessionRuntimeContext = undefined;
  h.tracked.scopedSessionRequester = { attribution, homeServerIdentityId: HOME };
  const readHome = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (url, config) => {
    const path = new URL(String(url)).pathname;
    if (path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) {
      reads.push({ path, owner: 'custodian' });
      throw new Error('A Restricted runner has no Account MCP catalog');
    }
    return await readHome(url, config);
  });

  expect(await h.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'selected_mcp' } })).toMatchObject({
    ok: true, result: { facts: { kind: 'selected_mcp', mcpServers: {}, mcpServerIdentities: {} } },
  });
  const demand = { kind: 'admitted_facts.read', demand: { kind: 'session_native_mcp_requester' } } as const;
  const readScopedRequester = async (signal?: AbortSignal) => {
    const response = await h.dispatch(demand, undefined, signal);
    return response.ok && response.result.kind === 'admitted_facts'
      && response.result.facts.kind === 'session_native_mcp_requester' ? response.result.facts : null;
  };
  const place = (accountId: string) => {
    const member = { ...deriveAgentIsolationMemberIdentity({ requester: { ...attribution, accountId },
      homeServerIdentityId: HOME }), agentUid: 2404, agentGid: 2404 };
    return prepareSessionMcpNativeLaunch({
      launch: { agentIsolationMemberIdentity: member, agentIsolationRuntimeHome: member.home + '/runtime' },
      isolationEnabled: true, readExecutionHome: () => HOME, signal: h.signal,
      readScopedRequester,
      readExecutionSource: () => readMcpExecutionSource({
        credentials: WITHHELD_SESSION_CREDENTIALS, catalogCredentials: null,
        sessionId: h.sessionId, machineId: attribution.machineId, serverHttpBaseUrl: bootstrap.serverHttpBaseUrl,
        accountSession: { serverId: bootstrap.attribution.serverId, homeServerIdentityId: HOME, isCurrent: () => true },
        signal: h.signal,
      }),
    });
  };
  await expect(place('requester')).resolves.toMatchObject({
    material: { identity: { agentUid: 2404 }, target: { memberIdentity: { requester: attribution } } },
    source: { kind: 'requester', identity: { requester: attribution } },
  });
  expect(await readScopedRequester()).toEqual({
    kind: 'session_native_mcp_requester', requester: attribution, homeServerIdentityId: HOME,
  });
  await expect(place('custodian')).rejects.toMatchObject({ code: 'agent_isolation_unavailable' });
  expect(await h.dispatch(demand, '0c51ed10-af53-4f91-a77e-462b16e22755')).toMatchObject(UNAVAILABLE);
  expect(reads).toEqual([]);
});

it('reads the guest’s own Project prompt and refuses it once the Session belongs to another person', async () => {
  const { h, home, reads, expectRequesterReadsOnly, expectRefusedWithoutHomeRead } = await createGuestSessionOnAnotherPersonsMachine();
  const operation = { kind: 'admitted_facts.read', demand: { kind: 'session_project_prompt' } } as const;
  const response = await h.dispatch(operation);
  expect(response).toMatchObject({ ok: true, result: { facts: { kind: 'session_project_prompt', designPrompt: null,
    blocks: [expect.stringContaining('requester project context')] } } });
  expectRequesterReadsOnly('/v1/artifacts/read');

  await expectRefusedWithoutHomeRead(operation);
  home.sessionOwnedByRequester = false;
  expect(await h.dispatch(operation)).toMatchObject(UNAVAILABLE);
  expect(reads.map(read => read.path)).toEqual([`/v2/sessions/${h.sessionId}`]);
  home.sessionOwnedByRequester = true;
  await h.requester.bootstrap.dispose();
  expect(await h.dispatch(operation)).toMatchObject(UNAVAILABLE);
});

it('reads the guest’s own Project prompt for the folder their Session was just moved to', async () => {
  const { h, home, expectRequesterReadsOnly } = await createGuestSessionOnAnotherPersonsMachine();
  home.movedTo = h.cwd;
  expect(await h.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'session_project_prompt' } })).toMatchObject({
    ok: true, result: { facts: { kind: 'session_project_prompt', blocks: [expect.stringContaining('requester project context')] } } });
  expectRequesterReadsOnly('/v1/artifacts/read');
});

it('starts a guest’s Session moved into a folder without a Project with no Project prompt', async () => {
  const { h, home, expectRequesterReadsOnly } = await createGuestSessionOnAnotherPersonsMachine();
  home.movedTo = '/folder-without-project';
  expect(await h.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'session_project_prompt' } })).toMatchObject({
    ok: true, result: { facts: { kind: 'session_project_prompt', blocks: [], designPrompt: null } } });
  expectRequesterReadsOnly('/v1/account/project-rows/list');
});

it('refreshes the guest’s own Settings to the demanded version and refuses them after custody ends', async () => {
  const { h, expectRequesterReadsOnly, expectRefusedWithoutHomeRead } = await createGuestSessionOnAnotherPersonsMachine();
  const live = { kind: 'admitted_facts.read', demand: { kind: 'session_settings', minimumVersion: 2 } } as const;
  const run = { kind: 'admitted_facts.read', demand: { kind: 'execution_run_settings' } } as const;
  expect(await h.dispatch(live)).toMatchObject({ ok: true, result: { facts: { kind: 'session_settings', settings: {
    settingsVersion: 2, sessionPendingQueueDeliveryTiming: 'after_runtime_idle', readyIncludeMessageText: false } } } });
  expect(await h.dispatch(run)).toMatchObject({ ok: true, result: { facts: { kind: 'execution_run_settings', settings: {
    executionRunsNotifyParentOnCompletionDefault: false } } } });
  expectRequesterReadsOnly('/v2/account/settings');

  await expectRefusedWithoutHomeRead(live);
  await expectRefusedWithoutHomeRead(run);
  await h.requester.bootstrap.dispose();
  expect(await h.dispatch(live)).toMatchObject(UNAVAILABLE);
  expect(await h.dispatch(run)).toMatchObject(UNAVAILABLE);
});

it('reads the guest’s own worker preference for the placement admitted at launch', async () => {
  const { h, reads, expectRequesterReadsOnly, expectRefusedWithoutHomeRead } = await createGuestSessionOnAnotherPersonsMachine();
  const operation = { kind: 'admitted_facts.read', demand: { kind: 'workspace_worker_preferences' } } as const;
  expect(await h.dispatch(operation)).toMatchObject({ ok: true, result: { facts: {
    kind: 'workspace_worker_preferences', enabled: true, allowAdHoc: true, destinationLabel: 'requester-worker' } } });
  expectRequesterReadsOnly(`${WORKSPACE_EXECUTION_CONFIG_ROUTE_V1}/read`);

  await expectRefusedWithoutHomeRead(operation);
  const admitted = h.tracked.launchPlacement;
  h.tracked.launchPlacement = undefined;
  expect(await h.dispatch(operation)).toMatchObject(UNAVAILABLE);
  expect(reads).toEqual([]);
  h.tracked.launchPlacement = admitted;
  await h.requester.bootstrap.dispose();
  expect(await h.dispatch(operation)).toMatchObject(UNAVAILABLE);
});

it('delivers only the guest’s own Workflow input to the origin Session', async () => {
  const { h, home, reads, expectRequesterReadsOnly, expectRefusedWithoutHomeRead } = await createGuestSessionOnAnotherPersonsMachine();
  const own = workflowRunFor('requester', h.sessionId);
  const page = { kind: 'workflow_origin.delivery', demand: { kind: 'page' } } as const;
  const current = { kind: 'workflow_origin.delivery', demand: { kind: 'step_current', localInputId: own.localInputId,
    offer: { runId: own.runId, invocationRecordId: 'step' } } } as const;
  expect(await h.dispatch(page)).toMatchObject({ ok: true, result: { kind: 'workflow_origin.delivery', delivery: {
    kind: 'page', incomplete: false, workers: [], steps: [{ localInputId: own.localInputId, text: own.text }] } } });
  expect(await h.dispatch(current)).toMatchObject({ ok: true, result: { delivery: { kind: 'step_current', current: true } } });
  expectRequesterReadsOnly(WORKFLOW_RUN_STORAGE_HTTP_PATH);

  await expectRefusedWithoutHomeRead(page);
  await expectRefusedWithoutHomeRead(current);
  // A Run owned by the Machine's person never opens here, even if Home returns it to the guest.
  home.workflowOwner = 'custodian';
  expect(await h.dispatch(page)).toMatchObject({ ok: true, result: { delivery: { kind: 'page', incomplete: true, steps: [], workers: [] } } });
  home.workflowOwner = null;
  reads.length = 0;
  await h.requester.bootstrap.dispose();
  expect(await h.dispatch(page)).toMatchObject({ ok: false, error: { code: 'workflow_origin_delivery_unavailable' } });
  expect(reads).toEqual([]);
});

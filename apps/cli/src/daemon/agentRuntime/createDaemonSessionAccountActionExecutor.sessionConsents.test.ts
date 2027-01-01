import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountSettingsSchema } from '@happier-dev/protocol';
import type { ActionDefinitionV1 } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { sessionUiActionClientRpcMethod, UiActionDispatchRequestV1Schema } from '@happier-dev/protocol/actions/clientDispatchV1';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import {
  normalizeActionsSettingsV1,
  type ActionsSettingsV1,
} from '@happier-dev/protocol/actions/actionSettings';
import {
  ArtifactJsonCreateHttpInputV1Schema,
  artifactIdScopeMatchesAccountV1,
} from '@happier-dev/protocol/artifacts/artifactMutationHttpV1';
import {
  buildSessionApprovalConsentsHeaderV1,
  SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1,
} from '@happier-dev/protocol/actions/sessionApprovalConsentsV1';
import {
  ARTIFACT_PLAIN_DATA_KEY_MARKER,
  encodePlainArtifactStoredContent,
} from '@happier-dev/protocol/storage/artifactStoredContent';

import { createHappierActionIngressExecutor } from '@/agent/permissions/happierActionPermission';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { createNativeAgentSessionServices } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionInteractions';
import { createNativeAgentSessionHostServiceOwners } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionHostServiceOwners';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { AgentRuntimeDaemonServiceRequestV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { createClientActionReverseDispatcher } from '@/session/actions/clientActionReverseDispatch';
import {
  APPROVAL_PROFILE_ARTIFACT_KIND_V1,
  buildApprovalProfileArtifactHeaderV1,
} from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { createSessionAccountActionExecutor } from '@/mcp/runtime/createSessionAccountActionExecutor';
import { createSessionDaemonAuthorityFixture } from '@/mcp/runtime/sessionDaemonAuthority.testkit';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { createMutableApiSessionClientFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { registerHappierMcpBuiltInTools, type ToolRegistrar } from '@/mcp/server/registerHappierMcpBuiltInTools';
import type { AgentRuntimeContext, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { createClaudeNativePermissionEngine } from '../../../../../packages/plugins/claude/src/agent/permissions/nativePermissionEngine';
import { createEventsFixture, createPluginContextFixture, createSdkExecFixture, createTerminalHostFixture } from '../../../../../packages/plugins/claude/src/agent/runtime/engine.testkit';
import { createClaudeNativeSessionRuntimeFromOperations } from '../../../../../packages/plugins/claude/src/agent/runtime/nativeRuntime';
import { createClaudeAgentSdkTurnOperations } from '../../../../../packages/plugins/claude/src/agent/runtime/remote/sdk/session';

import { createDaemonSessionAccountActionExecutor } from './createDaemonSessionAccountActionExecutor';

type Operation = Extract<
  AgentRuntimeDaemonServiceRequestV1['operation'],
  { kind: 'action.execute' }
>;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const serverHttpBaseUrl = 'https://session-consents-forwarded.test';
const sessionId = 'forwarded-session';
const otherHome = 'https://session-consents-other-home.test';
const boundProfileId = 'profile-at-the-admitted-home';
const pendingSend = 'session.pending.sendNow';
const teamGuestId = 'team-guest';

function credentialsFor(accountId: string, salt: string) {
  return {
    token: `fixture.${Buffer.from(JSON.stringify({ sub: accountId, salt })).toString('base64url')}.signature`,
    encryption: null,
  };
}

function accountFromBearer(authorization: unknown) {
  return typeof authorization === 'string'
    ? readAccountIdFromToken(authorization.replace(/^Bearer /, ''))
    : null;
}
const heldInput = {
  sessionId: 'distinct-team-session',
  localId: 'held-input',
  deliveryIntent: 'deliver_and_resume',
};
const pendingToolName = 'session_pending_send_now';

async function dispatchClaudePendingTool(
  mode: 'default' | 'read-only',
  settings: ActionsSettingsV1,
  bridge: ReturnType<typeof createActionToolExecutorBridge>,
) {
  const tools = new Map<string, Parameters<ToolRegistrar['registerTool']>[2]>();
  const mounted = registerHappierMcpBuiltInTools({
    registerTool: (name, _meta, handler) => { tools.set(name, handler); },
  }, {
    sessionId, surface: 'agent', actionsSettings: settings,
    deps: { ...bridge, resolveActionOptions: args => bridge.resolveActionOptions(args, sessionId),
      changeTitle: async () => { throw new Error('Unexpected title change'); } },
  });
  const launch = { command: 'fixture-happier-mcp' };
  const readContext = () => ({ catalog: null, mcpServerIdentities: {}, hasManagedHappierMcp: true as const });
  const session = createMutableApiSessionClientFixture({ sessionId });
  const permissionHandler = new ProviderEnforcedPermissionHandler(session, {
    logPrefix: '[Claude Pending Send]', getMcpToolContext: readContext, getWorkspaceWrites: () => 'allow',
  });
  permissionHandler.setPermissionMode(mode);
  const lifetime = new AbortController();
  const services = createNativeAgentSessionServices({
    sessionId, permissionHandler, pluginId: 'happier.agent.claude', contributionId: 'claude',
    runtimeId: 'team-claude', occurrenceId: 'team-claude-occurrence', isCurrent: () => true, signal: lifetime.signal,
    readActiveTurnAdmissionWitness: () => ({
      turnId: 'turn-1', inputId: 'input-1', userMessageSeq: 5, userMessageSeqs: [5], callerPermissionMode: mode,
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: mode },
    }),
  });
  const exec = createSdkExecFixture();
  const hostOwners = createNativeAgentSessionHostServiceOwners({
    runtimeRegistry: null,
    identity: { pluginId: 'happier.agent.claude', agentId: 'claude', occurrenceId: 'team-claude-occurrence' },
    backend: {
      id: 'claude', agentId: 'claude', provenance: 'first_party', source: { kind: 'bundled' },
      definition: { kindVersion: 1, id: 'claude', agentId: 'claude' },
      runtimeKind: 'custom', pluginId: 'happier.agent.claude',
    },
    agent: {
      id: 'claude', provenance: 'first_party', source: { kind: 'bundled' },
      definition: { kindVersion: 1, id: 'claude', ownedBackendIds: ['claude'] },
      pluginId: 'happier.agent.claude',
    },
    hostSession: { session, machineId: 'consent-machine', permissionHandler },
    sessionId, directory: '/tmp', happyHomeDir: '/tmp', signal: lifetime.signal,
  });
  const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service,
    { exec: exec.service, toolExecution: hostOwners.toolExecution });
  const operations = createClaudeAgentSdkTurnOperations({
    ctx, directory: '/tmp', launchEnv: {}, happierSessionId: sessionId, permissionMode: mode,
    mcpServers: { happier: launch }, publishTranscriptMessages: true,
    permissionEngine: createClaudeNativePermissionEngine({ services } as AgentRuntimeContext),
  });
  const context = { session: { services: {
    activeInput: { bind: () => ({ dispose() {} }) }, models: { bind: () => ({ dispose() {} }) },
  } } } as unknown as AgentSessionRuntimeContext;
  const runtime = createClaudeNativeSessionRuntimeFromOperations(operations, { kind: 'create', sessionId, cwd: '/tmp' }, context);
  const events: AgentSessionRuntimeEvent[] = [];
  const subscription = runtime.watch(event => events.push(event));
  const toolCallId = 'seq-6-pending-tool';
  const toolName = `mcp__happier__${pendingToolName}`;
  try {
    expect(mounted.toolNames).toContain(pendingToolName);
    await runtime.send({ inputIds: ['input-1'], delivery: { kind: 'newTurn', turnId: 'turn-1' },
      input: { text: 'Call the Pending Send tool once' } });
    await exec.emit({ type: 'assistant', uuid: 'seq-6', message: { role: 'assistant', stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id: toolCallId, name: toolName, input: heldInput }],
    } });
    await exec.emit({ type: 'control_request', request_id: 'permission-6', request: {
      subtype: 'can_use_tool', tool_name: toolName, tool_use_id: toolCallId, input: heldInput,
    } });
    const readControl = () => exec.written.find((record): record is { response: { response?: { behavior: string } } } =>
      typeof record === 'object' && record !== null && Reflect.get(record, 'type') === 'control_response'
      && Reflect.get(record, 'response')?.request_id === 'permission-6');
    await vi.waitFor(() => expect(readControl()).toBeDefined());
    // Vendor process boundary. Model the observed missing structured result when
    // the native process does not dispatch the MCP call.
    if (readControl()?.response.response?.behavior === 'allow') {
      const call = tools.get(pendingToolName);
      if (!call) throw new Error('Expected mounted Pending Send tool');
      const result = await call(heldInput);
      await exec.emit({ type: 'user', uuid: 'seq-6-result', message: { role: 'user',
        content: [{ type: 'tool_result', tool_use_id: toolCallId, is_error: result.isError, content: result.content }],
      } });
    }
    await vi.waitFor(() => expect(events, JSON.stringify(readControl())).toContainEqual(expect.objectContaining({
      kind: 'tool-result', turnId: 'turn-1', toolCallId,
    })));
    const result = events.find(event => event.kind === 'tool-result' && event.toolCallId === toolCallId);
    if (result?.kind !== 'tool-result') throw new Error('Missing correlated Pending Send result');
    return result;
  } finally {
    lifetime.abort();
    subscription.dispose();
    await runtime.dispose();
    await hostOwners.dispose();
    await permissionHandler.abortPendingRequestsAndFlush('test cleanup');
    await session.close();
  }
}
const accountAskFirst = normalizeActionsSettingsV1({
  v: 1,
  actions: { 'machines.list': { approvalRequiredSurfaces: ['agent'] } },
});
const contribution = { pluginId: 'com.acme.consents', localId: 'inspect' } as const;
const descriptor: ActionDefinitionV1 = {
  kindVersion: 1, id: 'com.acme.consents/actions/inspect', title: 'Inspect', description: 'Inspect the resource',
  safety: 'safe', sideEffectClass: 'read', executionPlacement: 'account', placements: [], slash: null, bindings: null, examples: null,
  surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: true, api: false, plugin: true },
  inputHints: { fields: [] },
  inputSchema: { type: 'object' },
};

/** In-memory HTTP Home for Session consent and Account-private approval artifacts. */
function serveSession(
  record: Readonly<{
    boundSessionId: string;
    mode: 'allowed' | 'ask_first';
    actionId?: typeof pendingSend;
    profiles?: ReadonlyMap<string, 'allowed' | 'off'>;
  }>,
) {
  const stored = () => ({
    id: 'consents-1',
    ownerAccountId: record.actionId ? teamGuestId : 'owner',
    access: 'owner',
    encryptionMode: 'plain',
    publicAudience: 'none',
    kind: 'other',
    kindHint: SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1,
    header: encodePlainArtifactStoredContent(
      buildSessionApprovalConsentsHeaderV1(record.boundSessionId),
    ),
    body: encodePlainArtifactStoredContent({
      body: JSON.stringify({
        v: 1,
        kind: SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1,
        sessionId: record.boundSessionId,
        rows: [
          { actionId: record.actionId ?? 'machines.list', audience: 'agent', mode: record.mode },
        ],
      }),
    }),
    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
    headerVersion: 1,
    bodyVersion: 1,
    seq: 1,
    createdAt: 1,
    updatedAt: 1,
  });
  const consent = stored();
  const { kind: _consentKind, kindHint: _consentKindHint, ...storedArtifact } = consent;
  const approvalArtifacts = new Map<string, typeof storedArtifact>();
  vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }));
  vi.spyOn(axios, 'get').mockImplementation(async (input, config) => {
    const url = new URL(String(input));
    const accountId = accountFromBearer(config?.headers?.Authorization);
    if (url.pathname === `/v2/sessions/${sessionId}`)
      return {
        status: 200,
        data: {
          session: createSessionRecordFixture({
            id: sessionId,
            share: null,
            ...(record.profiles ? {
              encryptionMode: 'plain',
              metadata: JSON.stringify({ machineId: 'consent-machine', path: '/work', approvalProfileId: boundProfileId }),
            } : {}),
            ...(record.actionId ? { primaryTeamId: 'team' } : {}),
          }),
        },
      };
    if (url.pathname === '/v1/account/encryption/currentness')
      return {
        status: 200,
        data: {
          mode: 'plain',
          version: 1,
          settingsVersion: 1,
          signingKeyFingerprint: null,
          contentKeyFingerprint: null,
          updatedAt: 1,
        },
      };
    if (url.pathname === '/v1/account/encryption')
      return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    if (url.pathname === '/v1/artifacts') {
      // The server's approvalSessionIds index returns only the queried Session's record.
      const queried = JSON.parse(
        url.searchParams.get('approvalSessionIds') ?? '[]',
      ) as string[];
      const visible = [
        ...(queried.includes(record.boundSessionId) ? [consent] : []),
        ...approvalArtifacts.values(),
      ].filter(row => row.ownerAccountId === accountId);
      return {
        status: 200,
        data: artifactListResponse(String(input), visible.map(({ body: _body, ...header }) => header)),
      };
    }
    const artifactId = url.pathname.match(/^\/v1\/artifacts\/([^/]+)$/)?.[1];
    if (artifactId === boundProfileId && record.profiles) {
      const mode = record.profiles.get(`${url.origin}/${accountId}`);
      if (!mode) return { status: 404, data: { error: 'artifact_not_found' } };
      const shared = accountId === teamGuestId;
      const content: Parameters<typeof buildApprovalProfileArtifactHeaderV1>[0] = {
        kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1,
        profile: { name: 'Owner profile', actions: {
          [descriptor.id]: mode === 'off' ? { disabledSurfaces: ['agent'] } : {},
        } },
      };
      const { ownerAccountId, ...storedProfile } = storedArtifact;
      return { status: 200, data: {
        ...storedProfile,
        id: artifactId,
        access: shared ? 'view' : 'owner',
        ...(shared ? { owner: { kind: 'team', teamId: 'team' }, sharedTeamIds: ['team'] } : { ownerAccountId }),
        header: encodePlainArtifactStoredContent(buildApprovalProfileArtifactHeaderV1(content)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(content) }),
      } };
    }
    if (artifactId) {
      const row = approvalArtifacts.get(artifactId);
      return row?.ownerAccountId === accountFromBearer(config?.headers?.Authorization)
        ? { status: 200, data: row }
        : { status: 404, data: { error: 'artifact_not_found' } };
    }
    throw new Error(`Unexpected forwarded consent GET ${url.pathname}`);
  });
  vi.spyOn(axios, 'post').mockImplementation(async (input, body, config) => {
    const path = new URL(String(input)).pathname;
    const ownerAccountId = accountFromBearer(config?.headers?.Authorization);
    if (path === '/v1/artifacts/read') {
      return artifactReadResponse(body, artifactId => {
        const row = artifactId === consent.id ? consent : approvalArtifacts.get(artifactId);
        return row?.ownerAccountId === ownerAccountId ? row : null;
      });
    }
    if (path === '/v1/artifacts' && ownerAccountId) {
      const request = ArtifactJsonCreateHttpInputV1Schema.parse(body);
      if (!artifactIdScopeMatchesAccountV1({ artifactId: request.id, accountId: ownerAccountId, idScope: request.idScope })) {
        return { status: 400, data: { error: 'invalid_artifact_scope' } };
      }
      const row = {
        ...storedArtifact,
        id: request.id,
        ownerAccountId,
        header: request.header,
        body: request.body,
        dataEncryptionKey: request.dataEncryptionKey,
      };
      approvalArtifacts.set(row.id, row);
      return { status: 200, data: row };
    }
    throw new Error(`Unexpected forwarded consent POST ${path}`);
  });
}

/**
 * The daemon's Account-Action executor, as the Session runner reaches it for an account-placed
 * Action: its credentialed executor is not Session-bound (`cli-global`), the same as the
 * production factory, and the Session comes only from the daemon's verified caller witness.
 */
async function forwardSessionAction(
  settings: ActionsSettingsV1,
  tokenSalt: string,
  action: 'machines.list' | 'action.invoke' | typeof pendingSend = 'machines.list',
  permissionMode: 'default' | 'read-only' = 'default',
  nativeDispatch = false,
  receivingClient: 'mounted' | 'absent' = 'mounted',
  boundProfile?: Readonly<{
    home: string; accountId: string; viaMcp?: boolean; updateBeforeNextCall?: () => void;
  }>,
) {
  const home = boundProfile?.home ?? serverHttpBaseUrl;
  const credentials = credentialsFor(boundProfile?.accountId ?? (action === pendingSend ? teamGuestId : 'owner'), tokenSalt);
  const approvals: unknown[] = [];
  let listed = 0;
  const deliveries: unknown[] = [];
  const execute = createDaemonSessionAccountActionExecutor({
    serverId: 'consent-home',
    serverHttpBaseUrl: home,
    token: credentials.token,
    credentials,
    ...(boundProfile ? { readAccountEncryptionMode: async () => 'plain' as const } : {}),
    machineId: 'consent-machine',
    createExecutor: () => {
      const operationContext = action === 'action.invoke' ? createInvocationSavedSecretOperationContextV1({
        credentials, serverHttpBaseUrl: home, isCurrent: async () => true,
        snapshot: { source: 'network', settings: AccountSettingsSchema.parse({}), settingsVersion: 1, loadedAtMs: 1,
          settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) },
      }) : undefined;
      const cliDeps = createCliActionDeps({
        token: credentials.token,
        credentials,
        sessionId: 'cli-global',
        mode: 'plain',
        ctx: null,
        serverId: 'session-consents-home',
        serverHttpBaseUrl: home,
        ...(boundProfile ? { serverIdentityId: 'consent-home' } : {}),
        ...(operationContext ? { savedSecretOperationContext: operationContext } : {}),
      });
      const executor = createActionExecutor({
        readActionsSettings: () => settings,
        readSessionApprovalConsents: cliDeps.readSessionApprovalConsents,
        ...(boundProfile ? {
          readApprovalProfile: cliDeps.readApprovalProfile,
          prepareApprovalExecutionOriginContext: cliDeps.prepareApprovalExecutionOriginContext,
        } : {}),
        approvalsCreate: action === pendingSend
          ? approvalStore(credentials).approvalsCreate
          : async ({ request }) => {
            approvals.push(request);
            return { artifactId: 'consent-approval' };
          },
        clientActionExecute: createClientActionReverseDispatcher(() => ({
          hasConnectedClientRpcHandler: method => receivingClient === 'mounted'
            && method === sessionUiActionClientRpcMethod(),
          async callConnectedClientRpc(method, request, options) {
            if (receivingClient === 'absent' || method !== sessionUiActionClientRpcMethod() || options.answeringClient?.sessionId !== heldInput.sessionId
              || options.principalAccountId !== teamGuestId) {
              return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
            }
            options.onIssued();
            deliveries.push(UiActionDispatchRequestV1Schema.parse(request).input);
            return { ok: true, result: { v: 1, execution: { ok: true, result: { type: 'retry_scheduled' } } } };
          },
        })),
        machinesList: async () => {
          listed++;
          return { items: [] };
        },
        listContributedActionDefinitions: () => [descriptor],
        readContributedActionSchemas: async () => ({ inputSchema: descriptor.inputSchema }),
        invokeContributedAction: async () => {
          listed++;
          return { ok: true, result: { inspected: true } };
        },
      });
      return {
        execute: (id, input, context) => executor.execute(id, input, context),
        prepare: (id, input, context, options) => executor.prepare(id, input, context, options),
      };
    },
  });
  const operation: Operation = {
    kind: 'action.execute',
    requestId: `request-${tokenSalt}`,
    actionId: action,
    input: action === 'action.invoke' ? { action: contribution, input: {} } : {},
    toolCallId: `tool-${tokenSalt}`,
    witness: {
      turnId: 'turn-1',
      inputId: 'input-1',
      userMessageSeq: 1,
      userMessageSeqs: [1],
      workDepth: 1,
      agentStartCaller: {
        kind: 'session',
        sessionId,
        starterDepth: 1,
        turnDepth: 1,
      },
    },
  };
  const authority = { sessionId, isCurrent: async () => true };
  let nativeResult: Awaited<ReturnType<typeof dispatchClaudePendingTool>> | undefined;
  const invoke = () => runWithServerHttpBaseUrl(home, async () => {
    if (boundProfile?.viaMcp) {
      const daemon = await createSessionDaemonAuthorityFixture({ sessionId,
        execute: (request, signal) => execute(request, { ...authority, signal }) });
      try {
        const sessionExecutor = createSessionAccountActionExecutor({
          base: { execute: async () => { throw new Error('Expected daemon contribution placement'); } },
          client: {
            sessionId,
            getServerBinding: () => ({ serverId: 'consent-home', serverUrl: home }),
            rpcHandlerManager: { invokeLocal: async () => null, registerHandler() {} },
            updateMetadata() {},
            getActiveTurnAdmissionWitness: () => ({
              turnId: 'turn-1', inputId: 'input-1', userMessageSeq: 1, userMessageSeqs: [1],
              agentStartCaller: { kind: 'session', sessionId, starterDepth: 1, turnDepth: 1 },
            }),
          },
        });
        return await sessionExecutor.execute(action, operation.input, {
          surface: 'agent', actionRequestId: operation.requestId,
        });
      } finally { await daemon.close(); }
    }
    if (action !== pendingSend) return execute(operation, authority);
    const ingress = createHappierActionIngressExecutor({
      callerSession: { sessionId, serverId: 'consent-home' },
      readPermission: () => ({ mode: permissionMode, witness: null }),
      executor: { execute: (actionId, input) => execute({ ...operation, actionId, input }, authority) },
    });
    const bridge = createActionToolExecutorBridge({
      executor: ingress,
      surface: 'agent',
      actionsSettings: settings,
    });
    if (nativeDispatch) {
      nativeResult = await dispatchClaudePendingTool(permissionMode, settings, bridge);
      return null;
    }
    return bridge.executeActionByToolName(pendingToolName, heldInput, sessionId);
  });
  const outcome = await invoke();
  const firstListed = listed;
  boundProfile?.updateBeforeNextCall?.();
  const next = boundProfile?.updateBeforeNextCall
    ? { outcome: await invoke(), listed: listed - firstListed } : undefined;
  return { outcome, approvals, listed: firstListed, deliveries, nativeResult, next };
}

describe('Session approval rows on Actions the Session forwards to the daemon', () => {
  it('reads consent once for a contributed Action and reads again on the next invocation', async () => {
    serveSession({ boundSessionId: sessionId, mode: 'allowed' });
    const reads = () => vi.mocked(axios.get).mock.calls.filter(([input]) => {
      const url = new URL(String(input));
      return url.pathname === '/v1/artifacts' && url.searchParams.has('approvalSessionIds');
    }).length;
    for (const total of [1, 2]) {
      const { outcome, listed } = await forwardSessionAction(normalizeActionsSettingsV1({ v: 1 }), 'contributed', 'action.invoke');
      expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true, result: { inspected: true } });
      expect(listed).toBe(1);
      expect(reads()).toBe(total);
    }
  });

  it('opens the bound profile and Session consent once across MCP placement and daemon execution', async () => {
    serveSession({ boundSessionId: sessionId, mode: 'allowed',
      profiles: new Map([[`${serverHttpBaseUrl}/owner`, 'allowed']]) });
    const result = await forwardSessionAction(normalizeActionsSettingsV1({ v: 1 }), 'profile-read', 'action.invoke',
      'default', false, 'mounted', { home: serverHttpBaseUrl, accountId: 'owner', viaMcp: true });
    expect(result.outcome).toMatchObject({ ok: true, result: { inspected: true } });
    expect(result.listed).toBe(1);
    const urls = vi.mocked(axios.get).mock.calls.map(([url]) => new URL(String(url)));
    expect(urls.filter(url => url.pathname === `/v1/artifacts/${boundProfileId}`)).toHaveLength(1);
    expect(urls.filter(url => url.pathname === '/v1/artifacts' && url.searchParams.has('approvalSessionIds'))).toHaveLength(1);
  });

  it.each([
    { boundary: 'own Account', home: serverHttpBaseUrl, accountId: 'owner', revoke: false },
    { boundary: 'Team member', home: serverHttpBaseUrl, accountId: teamGuestId, revoke: true },
    { boundary: 'other Home', home: otherHome, accountId: 'owner', revoke: false },
  ])('uses the owner change on the next call for $boundary without a list or wait', async ({ home, accountId, revoke }) => {
    const visible = `${home}/${accountId}`;
    const profiles = new Map<string, 'allowed' | 'off'>([[visible, revoke ? 'off' : 'allowed']]);
    if (home === otherHome) profiles.set(`${serverHttpBaseUrl}/${accountId}`, 'off');
    serveSession({ boundSessionId: sessionId, mode: 'allowed', profiles });
    const allowed = { outcome: { ok: true, result: { inspected: true } }, listed: 1 };
    const off = { outcome: { ok: false, errorCode: 'action_disabled' }, listed: 0 };
    const first = await forwardSessionAction(normalizeActionsSettingsV1({ v: 1 }), 'profile-recheck', 'action.invoke',
      'default', false, 'mounted', { home, accountId, updateBeforeNextCall: () => {
        if (revoke) profiles.delete(visible);
        else profiles.set(visible, 'off');
      } });
    // The Team profile restricted a normally allowed effect. Withdrawal drops that profile's policy.
    expect(first).toMatchObject(revoke ? off : allowed);
    expect(first.next).toMatchObject(revoke ? allowed : off);
  });

  it('does not share a profile across simultaneous callers with the same Session, request and profile IDs', async () => {
    serveSession({ boundSessionId: sessionId, mode: 'allowed', profiles: new Map([
      [`${serverHttpBaseUrl}/owner`, 'allowed'], [`${serverHttpBaseUrl}/${teamGuestId}`, 'off'],
    ]) });
    const invoke = (accountId: string) => forwardSessionAction(normalizeActionsSettingsV1({ v: 1 }), 'colliding-request', 'action.invoke',
      'default', false, 'mounted', { home: serverHttpBaseUrl, accountId });
    const [owner, member] = await Promise.all([invoke('owner'), invoke(teamGuestId)]);
    expect(owner.outcome).toMatchObject({ ok: true, result: { inspected: true } });
    expect(member.outcome, JSON.stringify(member.outcome)).toMatchObject({ ok: false, errorCode: 'action_disabled' });
    expect([owner.listed, member.listed]).toEqual([1, 0]);
  });

  it('asks when the calling Session has "Ask first", even though the Account allows it', async () => {
    serveSession({ boundSessionId: sessionId, mode: 'ask_first' });
    const { outcome, approvals, listed } = await forwardSessionAction(
      normalizeActionsSettingsV1({ v: 1 }),
      'ask',
    );
    expect(outcome).toMatchObject({
      ok: true,
      result: { kind: 'approval_request_created' },
    });
    expect(approvals).toHaveLength(1);
    expect(listed).toBe(0);
  });

  it('runs without asking when the calling Session has "Allowed" over the Account "Ask first"', async () => {
    serveSession({ boundSessionId: sessionId, mode: 'allowed' });
    const { outcome, approvals, listed } = await forwardSessionAction(
      accountAskFirst,
      'allowed',
    );
    expect(outcome).toMatchObject({ ok: true });
    expect(approvals).toHaveLength(0);
    expect(listed).toBe(1);
  });

  it("never applies another Session's row", async () => {
    serveSession({ boundSessionId: 'another-session', mode: 'allowed' });
    const { outcome, approvals, listed } = await forwardSessionAction(
      accountAskFirst,
      'other',
    );
    expect(outcome).toMatchObject({
      ok: true,
      result: { kind: 'approval_request_created' },
    });
    expect(approvals).toHaveLength(1);
    expect(listed).toBe(0);
  });
});

function approvalStore(credentials: ReturnType<typeof credentialsFor>) {
  return createCliApprovalsArtifactStore({
    credentials,
    serverHttpBaseUrl,
    getAccountEncryptionMode: async () => 'plain',
  });
}

function listPendingApprovals(accountId: string) {
  return runWithServerHttpBaseUrl(serverHttpBaseUrl, () =>
    approvalStore(credentialsFor(accountId, 'approver')).approvalsList({ actionId: pendingSend, status: 'open' }),
  );
}

describe('Team guest forwarding held Pending delivery to the shared approval owner', () => {
  const pendingToolSettings = normalizeActionsSettingsV1({
    v: 1,
    actions: { [pendingSend]: { toolExposureModes: { agent: 'direct' } } },
  });

  it.each(['read-only', 'default'] as const)('returns a correlated Pending call result to a %s Team guest through Claude dispatch', async mode => {
    serveSession({ boundSessionId: sessionId, actionId: pendingSend, mode: 'ask_first' });
    const { nativeResult, deliveries } = await forwardSessionAction(
      pendingToolSettings, `native-pending-${mode}`, pendingSend, mode, true,
    );
    const { items } = await listPendingApprovals(teamGuestId);
    if (mode === 'read-only') {
      expect(nativeResult).toMatchObject({ isError: true });
      expect(JSON.stringify(nativeResult?.output)).toContain('permission_exceeds_ceiling');
      expect(items).toEqual([]);
    } else {
      expect(items).toMatchObject([{ actionId: pendingSend, status: 'open' }]);
      expect(JSON.stringify(nativeResult?.output)).toContain('approval_request_created');
      expect(JSON.stringify(nativeResult?.output)).toContain(items[0]!.artifactId);
    }
    expect(deliveries).toEqual([]);
  });

  it('holds a Pending delivery for the proposing Team guest when the source Session asks first', async () => {
    serveSession({ boundSessionId: sessionId, actionId: pendingSend, mode: 'ask_first' });
    const { outcome, deliveries } = await forwardSessionAction(pendingToolSettings, 'pending-ask', pendingSend);
    const { items } = await listPendingApprovals(teamGuestId);
    expect(items).toMatchObject([{ actionId: pendingSend, status: 'open' }]);
    expect(outcome, JSON.stringify(outcome)).toMatchObject({
      ok: true,
      result: { kind: 'approval_request_created', artifactId: items[0]?.artifactId },
    });
    const request = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () =>
      approvalStore(credentialsFor(teamGuestId, 'approver')).approvalsGet({ artifactId: items[0]!.artifactId }),
    );
    expect(request).toMatchObject({
      status: 'open',
      actionId: pendingSend,
      actionArgs: heldInput,
      approval: { flow: 'deferred' },
      executionOriginV1: {
        accountId: teamGuestId,
        caller: { kind: 'session', sessionId },
        sessionInputSource: { sourceSessionId: sessionId, sourceTurnId: 'turn-1', sourceInputId: 'input-1' },
      },
    });
    expect((await listPendingApprovals('unrelated-account')).items).toEqual([]);
    expect(deliveries).toEqual([]);
  });

  it.each(['mounted', 'absent'] as const)('reports Allow delivery for a stopped target (target client: %s)', async receivingClient => {
    serveSession({ boundSessionId: sessionId, actionId: pendingSend, mode: 'allowed' });
    const { nativeResult, deliveries } = await forwardSessionAction(
      pendingToolSettings, `pending-allow-${receivingClient}`, pendingSend, 'default', true, receivingClient,
    );
    expect((await listPendingApprovals(teamGuestId)).items).toEqual([]);
    if (receivingClient === 'mounted') {
      expect(nativeResult?.isError, JSON.stringify(nativeResult?.output)).not.toBe(true);
      expect(JSON.stringify(nativeResult?.output)).toContain('retry_scheduled');
      expect(deliveries).toEqual([heldInput]);
    } else {
      expect(nativeResult).toMatchObject({ isError: true });
      expect(JSON.stringify(nativeResult?.output)).toContain('client_not_connected');
      expect(deliveries).toEqual([]);
    }
  });

  it('preserves the read-only ceiling used by the signed Team guest replay', async () => {
    serveSession({ boundSessionId: sessionId, actionId: pendingSend, mode: 'ask_first' });
    const { outcome, deliveries } = await forwardSessionAction(
      pendingToolSettings, 'pending-read-only', pendingSend, 'read-only',
    );
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
    expect((await listPendingApprovals(teamGuestId)).items).toEqual([]);
    expect(deliveries).toEqual([]);
  });
});

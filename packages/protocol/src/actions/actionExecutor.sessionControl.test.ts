import { describe, expect, it, vi } from 'vitest';
import { executeSessionSectionActionV1, type SessionSectionActionPortV1 } from './sessionFolders.js';
import { projectUnexpectedActionFailureV1 } from './actionExecutionResult.js';

import { createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from './actionExecutor.js';
import { buildSessionAwarenessListResultV1, markSessionListQueryResultV1 } from '../sessions/awareness/action.js';
import { SessionSummarySchema } from '../sessions/control/listResult.js';
import { SessionListQueryV1Schema } from '../sessions/listing/query.js';
import { createSessionMembershipReadFixture } from '../sessions/read/sessionReadBatchV1.testkit.js';
import { encodeV2SessionListCursorV1 } from '../sessions/listing/cursor.js';
import { bindHomeDomainActionHttpRequestV1, readHomeDomainActionErrorV1 } from './homeDomainActionFamily.js';
import { ActionIdSchema, SESSION_CONFIG_OPTION_SET_ACTION_ID_V1 } from './actionIds.js';
import { getActionSpec } from './actionSpecs.js';
import { isHeadlessSessionResumeInputV1 } from './executor/sessionListAccess.js';
import { normalizeActionsSettingsV1 } from './actionSettings.js';
import { isApprovalRequiredByActionsSettings } from './actionApprovalPolicy.js';
import { AgentStartSessionCallerV1Schema, type AgentStartContextV1 } from '../account/settings/admitAgentStartV1.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';
import { RpcError, RPC_ERROR_CODES } from '../rpc/errors.js';
import { SessionGoalControlFailureV1Schema } from '../sessions/work/state/sessionWorkStateRpc.js';
import { ActionExecuteFailureSchema } from './actionExecutionResult.js';
import { listActionSpecsForCatalogSurface } from './actionCatalog.js';
import { resolveSocketRpcSessionAuthorization } from '../rpc/socket.js';
import { SessionModelSetResultV1Schema } from '../sessions/control/modelTransitionV1.js';
import { createEmptyWorkflowActionHost } from './executor/emptyWorkflowActionHost.testkit.js';
import { bindPresentUserActionConfirmationV1 } from './executor/approvalReview.js';
import { buildUiActionDispatchRequestV1, UiActionDispatchRequestV1Schema } from './clientDispatchV1.js';
import { ApprovalRequestSchema, type ApprovalRequest } from '../approvals/approvalRequestV1.js';
import { decideApprovalRequestTransition } from '../approvals/approvalRequestTransition.js';

function modelSetSuccess(request: Parameters<NonNullable<ActionExecutorDeps['sessionModelSet']>>[0]) {
  const modelId = request.teamCredentialModel?.modelId ?? request.modelId;
  return SessionModelSetResultV1Schema.parse({ ok: true, status: 'applied', sessionId: request.sessionId, modelId,
    activeSelection: { agentTargetKey: request.teamCredentialModel?.agentTargetKey ?? 'agent:happier.agent.codex/codex',
      providerConnectionId: request.providerConnectionId ?? null, modelId } });
}

function messageAgentStartContext(caller: AgentStartContextV1['caller']): AgentStartContextV1 {
  return { caller, baseline: { machineId: 'message-machine', directory: '/repo' },
    ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'read-only' };
}

function createExecutor(overrides: Partial<ActionExecutorDeps> = {}) {
  return createActionExecutor({
    executionRunStart: async () => ({}),
    executionRunList: async () => ({}),
    executionRunGet: async () => ({}),
    detachedExecutionRunSend: async () => ({}),
    executionRunStop: async () => ({}),
    executionRunAction: async () => ({}),
    executionRunWait: async () => ({}),
    sessionOpen: async () => ({}),
    sessionFork: async () => ({}),
    sessionRollback: async () => ({}),
    sessionSpawnNew: async () => ({}),
    pathsListRecent: async () => ({ items: [] }),
    machinesList: async () => ({ items: [] }),
    serversList: async () => ({ items: [] }),
    reviewEnginesList: async () => ({ items: [] }),
    agentsBackendsList: async () => ({ items: [] }),
    agentsModelsList: async () => ({ items: [] }),
    sessionSendMessage: async () => ({}),
    sessionPermissionRespond: async () => ({}),
    sessionUserActionAnswer: async () => ({}),
    sessionModeSet: async () => ({}),
    sessionModesList: async () => ({ items: [] }),
    sessionTargetPrimarySet: async () => ({}),
    sessionTargetTrackedSet: async () => ({}),
    sessionList: async () => ({ sessions: [] }),
    sessionActivityGet: async () => ({}),
    daemonMemorySearch: async () => ({ v: 1, ok: true as const, hits: [] }),
    daemonMemoryGetWindow: async () => ({ v: 1, snippets: [], citations: [] }),
    daemonMemoryEnsureUpToDate: async () => ({}),
    resetGlobalVoiceAgent: async () => {},
    // Approval-specific cases supply their host settings through overrides.
    ...overrides,
  });
}

function archiveReportPage(ids: readonly string[]) {
  return markSessionListQueryResultV1({ sessions: ids.map(id => SessionSummarySchema.parse({
    id, manager: { sessionId: 's1' }, active: false, activeAt: 1, createdAt: 1, updatedAt: 1, encryption: null,
  })), nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false });
}

const canonicalSessionSpawnInput = {
  creationKey: 'session-control-spawn',
  executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
  directory: { kind: 'path', path: '/repo' },
  agentTarget: {
    kind: 'agent',
    identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
  },
} as const;

describe('createActionExecutor (session control)', () => {
  it.each(['ui', 'agent'] as const)('delivers the %s native permission answer without a fabricated decision', async surface => {
    const received: unknown[] = [];
    const executor = createExecutor({
      sessionPermissionRespond: async request => {
        received.push(request);
        return { ok: true };
      },
    });
    const nativeChoice = { requirementId: 'native-requirement', choiceId: 'custom-permit' };
    const context: ActionExecutorContext = surface === 'agent'
      ? {
        surface, authority: 'account_automation', defaultSessionId: 's1',
        actionCaller: { kind: 'session', sessionId: 's1', starterDepth: 0, turnDepth: 0 },
        actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'session.permission.respond': ['agent'] } }),
      }
      : { surface, authority: 'present_user', actionCaller: { kind: 'host' } };
    const result = await executor.execute('session.permission.respond', { sessionId: 's1', requestId: 'permission', nativeChoice }, context);
    expect(result).toEqual({ ok: true, result: { ok: true } });
    expect(received).toEqual([expect.objectContaining({ sessionId: 's1', requestId: 'permission', nativeChoice })]);
    expect(received[0]).not.toHaveProperty('decision');
  });
  it('discovers a safe Account face Action on every public surface without overloading the Bot marker', () => {
    const spec = getActionSpec(ActionIdSchema.parse('session.bot.face.set'));
    const face = { style: 'dither', body: 'hopper', palette: 'lagoon', seed: 'preview-seed' };
    for (const surface of ['ui', 'cli', 'agent', 'mcp', 'voice'] as const) {
      expect(listActionSpecsForCatalogSurface(surface).some(candidate => candidate.id === spec.id)).toBe(true);
    }
    expect(spec).toMatchObject({ safety: 'safe', executionPlacement: 'account', approval: { result: 'none' } });
    expect(spec.inputSchema.parse({ sessionId: 's1', face })).toEqual({ sessionId: 's1', face });
    expect(spec.inputSchema.parse({ sessionId: 's1', face: null })).toEqual({ sessionId: 's1', face: null });
    expect(spec.inputSchema.safeParse({ sessionId: 's1', face: { style: 'digits' } }).success).toBe(false);
    expect(spec.inputSchema.safeParse({ sessionId: 's1', face: { style: 'solid', finish: 'gloss' } }).success).toBe(false);
    expect(spec.inputSchema.safeParse({ sessionId: 's1', face, bot: { kind: 'bot' } }).success).toBe(false);
    expect(getActionSpec('session.bot.set').inputSchema.safeParse({ sessionId: 's1', bot: null, face }).success).toBe(false);
  });
  it('keeps an opaque native model id through the public setter boundary', async () => {
    const models: string[] = [];
    const executor = createExecutor({ sessionModelSet: async request => {
      if (request.modelId === undefined) throw new Error('Expected native model selection');
      models.push(request.modelId);
      return { ok: true, status: 'applied', sessionId: request.sessionId, modelId: request.modelId,
        activeSelection: { agentTargetKey: 'agent:happier.agent.fx/fx', providerConnectionId: null, modelId: request.modelId } };
    } });
    const result = await executor.execute('session.model.set', { sessionId: 's1', modelId: ' native/model ' },
      { surface: 'ui', defaultSessionId: 's1' });
    expect(models).toEqual([' native/model ']);
    expect(result).toMatchObject({ ok: true, result: { modelId: ' native/model ' } });
  });
  it.each([' selected ', '', ' ', null])('carries opaque config identity and choice %j to the Session owner', async valueId => {
    const inputs: unknown[] = [];
    const executor = createExecutor({ sessionConfigOptionSet: async ({ machineId, serverId, ...request }) => {
      inputs.push(request);
      expect(machineId).toBe('machine');
      expect(serverId).toBe('home');
      return { ...request, metadataVersion: 2, privateMaterialization: 'internal' };
    } });
    const input = { sessionId: 's1', configId: ' custom ', valueId };
    expect(await executor.execute(SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, input, {
      surface: 'agent', defaultSessionId: 's1', expectedSessionMachineId: 'machine', serverId: 'home',
    })).toMatchObject({ ok: true, result: { ...input, metadataVersion: 2 } });
    expect(inputs).toEqual([input]);
    expect(getActionSpec(SESSION_CONFIG_OPTION_SET_ACTION_ID_V1).inputSchema.safeParse({ ...input, configId: ' ' }).success).toBe(false);
  });
  it('reads one exact input result through the public Action with host-stamped plugin identity', async () => {
    const read = vi.fn(async () => ({ ok: true as const, sessionId: 's1', localId: 'input-1',
      acceptedTurnId: 'turn-1', turnStartWitnessId: 'turn-1', turnStatus: 'waiting' as const,
      result: { kind: 'pending' as const } }));
    const executor = createExecutor({ sessionInputResultGet: read });
    const context: ActionExecutorContext = { surface: 'plugin', actionCaller: { kind: 'plugin', pluginId: 'acme.watch', contributionLocalId: 'watch' } };
    const result = await executor.execute('session.input.result.get', { sessionId: 's1', localId: 'input-1' }, context);
    expect(result).toEqual({ ok: true, result: expect.objectContaining({ turnStatus: 'waiting', result: { kind: 'pending' } }) });
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', localId: 'input-1', callerPluginId: 'acme.watch' }));
    expect(getActionSpec('session.input.result.get').inputSchema.safeParse({ sessionId: 's1', localId: 'input-1', callerPluginId: 'foreign' }).success).toBe(false);
  });

  it('archives exact deduplicated section membership through ordinary member admission and reports partial outcomes', async () => {
    const membershipReads: unknown[] = [];
    const port: SessionSectionActionPortV1 = {
      assertCurrent: () => {}, allocateFolderId: () => 'unused',
      readSnapshot: async request => {
        membershipReads.push(request);
        return { folders: [{ folderId: 'launch', folderKey: 'launch', parentFolderId: null, parentFolderKey: null,
          sortKey: 'a0', display: { t: 'plain', v: { name: 'Launch', icon: null } },
          displayState: { status: 'available', value: { name: 'Launch', icon: null } }, archivedAt: null, createdAt: 1, updatedAt: 1 }],
        folderAssignments: [{ sessionId: 'unloaded', folderId: 'launch' }, { sessionId: 'failed', folderId: 'launch' },
          { sessionId: 'not-admitted', folderId: 'launch' },
          { sessionId: 'unknown', folderId: 'launch' }, { sessionId: 'transport-unknown', folderId: 'launch' },
          { sessionId: 'unloaded', folderId: 'launch' }, { sessionId: 'foreign', folderId: 'other' }] };
      },
      upsertFolder: async () => { throw new Error('unexpected_definition_write'); },
      deleteFolder: async () => { throw new Error('unexpected_delete'); },
      setAssignments: async () => { throw new Error('unexpected_assignment'); },
    };
    const archived: string[] = [];
    const executor = createExecutor({
      homeDomainAction: ({ actionId, input, archiveSession }) => {
        if (actionId !== 'session.folders.archive') throw new Error('unexpected_action');
        return executeSessionSectionActionV1(actionId, input, { ...port, archiveSession });
      },
      sessionArchiveSet: async ({ sessionId }) => {
        archived.push(sessionId);
        if (sessionId === 'failed') return { ok: false, errorCode: 'session_access_denied', error: 'session_access_denied' };
        if (sessionId === 'not-admitted') return projectUnexpectedActionFailureV1(false);
        if (sessionId === 'unknown') return projectUnexpectedActionFailureV1(null);
        if (sessionId === 'transport-unknown') return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
        return { sessionId, archivedAt: 1 };
      },
    });
    const context = { surface: 'cli', serverId: 'home', authority: 'present_user', actionRequestId: 'section-archive' } as const;
    expect(await executor.execute('session.folders.archive', { folderId: 'launch' }, context)).toEqual({ ok: true, result: {
      archivedSessionIds: ['unloaded'], failures: [{ sessionId: 'failed', code: 'session_access_denied' },
        { sessionId: 'not-admitted', code: 'action_not_admitted' }], unknownSessionIds: ['unknown', 'transport-unknown'],
    } });
    expect(archived).toEqual(['unloaded', 'failed', 'not-admitted', 'unknown', 'transport-unknown']);
    expect(membershipReads).toEqual([
      { includeFolders: true, includeTags: false, includeLabels: false },
      { includeFolders: false, includeTags: false, includeLabels: false, folderIds: ['launch'] },
    ]);
    archived.length = 0;
    // Membership is not authority: an Agent without a proved led subtree may
    // still archive only its admitted current Session through ordinary scope.
    expect(await executor.execute('session.folders.archive', { folderId: 'launch' }, {
      surface: 'agent', serverId: 'home', defaultSessionId: 'unloaded',
    })).toEqual({ ok: true, result: { archivedSessionIds: ['unloaded'], failures: [
      { sessionId: 'failed', code: 'unsupported_action' }, { sessionId: 'not-admitted', code: 'unsupported_action' },
      { sessionId: 'unknown', code: 'unsupported_action' }, { sessionId: 'transport-unknown', code: 'unsupported_action' },
    ], unknownSessionIds: [] } });
    expect(archived).toEqual(['unloaded']);
    archived.length = 0;
    let approvalAction: string | undefined;
    const withApproval = createExecutor({ homeDomainAction: ({ actionId, input, archiveSession }) => {
      if (actionId !== 'session.folders.archive') throw new Error('unexpected_action');
      return executeSessionSectionActionV1(actionId, input, { ...port, archiveSession });
    }, sessionArchiveSet: async ({ sessionId }) => { archived.push(sessionId); return { sessionId, archivedAt: 1 }; },
    readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: { 'session.archive': { approvalRequiredSurfaces: [context.surface] } } }),
    approvalsCreate: async ({ request }) => { approvalAction = request.actionId; return { artifactId: 'archive-approval' }; },
    });
    expect(await withApproval.execute('session.folders.archive', { folderId: 'launch' }, { ...context,
      bypassApprovals: true, presentUserConfirmation: { actionId: 'session.folders.archive' },
    })).toMatchObject({ ok: true, result: {
      archivedSessionIds: [], failures: [{ sessionId: 'unloaded', code: 'approval_pending' }, { sessionId: 'failed', code: 'approval_pending' },
        { sessionId: 'not-admitted', code: 'approval_pending' }, { sessionId: 'unknown', code: 'approval_pending' },
        { sessionId: 'transport-unknown', code: 'approval_pending' }], unknownSessionIds: [],
    } });
    expect(approvalAction).toBe('session.archive');
    expect(archived).toEqual([]);
  });
  it('discovers control switching and applies Off, Ask and Allowed without changing the mode neighbour', async () => {
    const id = ActionIdSchema.parse('session.control.switch');
    for (const surface of ['ui', 'agent', 'mcp', 'cli'] as const) {
      expect(listActionSpecsForCatalogSurface({ surface }).map(spec => spec.id)).toContain(id);
    }
    const requests: unknown[] = [];
    const executor = createExecutor({
      sessionControlSwitch: async request => { requests.push(request); return { switched: true }; },
    });
    const input = { sessionId: 's1', to: 'remote' };
    for (const surface of ['ui', 'agent', 'mcp'] as const) {
      const off = normalizeActionsSettingsV1({ v: 1, actions: { [id]: { disabledSurfaces: [surface] } } });
      expect(await executor.execute(id, input, { surface, defaultSessionId: 's1', actionsSettings: off }))
        .toMatchObject({ ok: false, errorCode: 'action_disabled' });
      const ask = normalizeActionsSettingsV1({ v: 1, actions: { [id]: { approvalRequiredSurfaces: [surface] } } });
      expect(isApprovalRequiredByActionsSettings(id, ask, { surface })).toBe(true);
      expect(await executor.prepare(id, input, { surface, defaultSessionId: 's1', actionsSettings: ask }))
        .toMatchObject({ kind: 'settled', result: { ok: false, errorCode: 'approvals_not_supported' } });
      expect(requests).toEqual([]);
    }
    const allowed = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [id]: ['agent'] } });
    expect(await executor.execute(id, input, { surface: 'agent', defaultSessionId: 's1', actionsSettings: allowed }))
      .toEqual({ ok: true, result: { switched: true } });
    expect(requests).toHaveLength(1);
    expect(await executor.execute('session.mode.set', { sessionId: 's1', modeId: 'default' }, { surface: 'agent', defaultSessionId: 's1' }))
      .toMatchObject({ ok: true });
    expect(await createExecutor().execute(id, input, { surface: 'agent', defaultSessionId: 's1' }))
      .toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    expect(getActionSpec(id).inputSchema.safeParse({ ...input, authority: 'present_user' }).success).toBe(false);
    expect(resolveSocketRpcSessionAuthorization('s1:switch')).toMatchObject({
      authority: 'submitAgentInput', actionId: id, routeToSessionOwnerDaemon: true,
    });
  });
  it('dispatches canonical question authoring and withdrawal to the current Session owner', async () => {
    const actionId = ActionIdSchema.parse('session.needs_you.raise');
    expect(getActionSpec(actionId).toolExposure).toMatchObject({ agent: 'direct', mcp: 'direct' });
    const requests: unknown[] = [];
    const executor = createExecutor({ sessionNeedsYouRaise: async request => {
      requests.push(request);
      return { ok: true, requestId: 'question-one', ...('mode' in request.input ? { mode: request.input.mode } : { withdrawn: true }) };
    } });
    const context = { surface: 'agent', authority: 'account_automation', defaultSessionId: 'worker',
      actionCaller: { kind: 'session', sessionId: 'worker', starterDepth: 0, turnDepth: 1 },
      actionRequestId: 'raise-one', sessionInputSource: { sourceSessionId: 'worker', sourceTurnId: 'turn-one' } } as const;
    const create = { type: 'decision', questions: [{ id: 'branch', prompt: 'Which branch?', type: 'text' }],
      mode: 'continue', assumption: 'Using dev', lasting: false };
    expect(await executor.execute(actionId, create, context)).toEqual({ ok: true, result: { ok: true, requestId: 'question-one', mode: 'continue' } });
    expect(await executor.execute(actionId, { requestId: 'question-one', withdraw: 'No longer needed' }, context))
      .toEqual({ ok: true, result: { ok: true, requestId: 'question-one', withdrawn: true } });
    expect(requests).toEqual([
      expect.objectContaining({ sessionId: 'worker', input: create, context: expect.objectContaining({ actionCaller: context.actionCaller }) }),
      expect.objectContaining({ sessionId: 'worker', input: { requestId: 'question-one', withdraw: 'No longer needed' } }),
    ]);
  });
  it('publishes runtime refresh and dispatches its guarded Session owner outcome', async () => {
    for (const surface of ['ui', 'cli', 'agent', 'mcp'] as const) {
      expect(listActionSpecsForCatalogSurface({ surface }).map(spec => spec.id)).toContain('session.runtime.refresh');
    }
    const id = ActionIdSchema.parse('session.runtime.refresh');
    expect(getActionSpec(id)).toMatchObject({ executionPlacement: 'session', safety: 'safe' });
    const sessionRuntimeRefresh = vi.fn(async () => ({ ok: true, status: 'already_current', sessionId: 's1' }));
    const executor = createExecutor({ sessionRuntimeRefresh });
    const input = { sessionId: 's1', machineId: 'm1', serverId: 'home' };
    expect(await executor.execute(id, input, { surface: 'cli', serverId: 'home' }))
      .toEqual({ ok: true, result: { ok: true, status: 'already_current', sessionId: 's1' } });
    expect(sessionRuntimeRefresh).toHaveBeenCalledWith(expect.objectContaining(input));
    sessionRuntimeRefresh.mockResolvedValueOnce({ ok: false, status: 'busy', sessionId: 's1' });
    expect(await executor.execute(id, input, { surface: 'cli', serverId: 'home' }))
      .toEqual({ ok: true, result: { ok: false, status: 'busy', sessionId: 's1' } });
    expect(await executor.execute(id, { ...input, mode: 'force_current_cli' }, { surface: 'cli' }))
      .toMatchObject({ ok: true, result: { status: 'already_current' } });
  });
  it.each(['agent', 'mcp'] as const)('requires a person to approve or refuse %s tool visibility requests', async surface => {
    const approvals = new Map<string, ApprovalRequest>();
    let visibility: unknown = 'shown';
    const executor = createExecutor({
      sessionStateFieldSet: async ({ sessionId, fieldId, value }) => {
        expect({ sessionId, fieldId }).toEqual({ sessionId: 's1', fieldId: 'view.transcriptToolCalls' });
        visibility = value;
        return { ok: true };
      },
      readActionsSettings: context => context.actionsSettings ?? normalizeActionsSettingsV1({ v: 1 }),
      approvalsCreate: async ({ request }) => {
        const artifactId = `tool-view-approval-${approvals.size + 1}`;
        approvals.set(artifactId, ApprovalRequestSchema.parse(structuredClone(request)));
        return { artifactId };
      },
      approvalsGet: async ({ artifactId }) => structuredClone(approvals.get(artifactId) ?? null),
      approvalsUpdate: async ({ artifactId, request, expectedStatus }) => {
        const stored = approvals.get(artifactId);
        if (!stored) throw new Error('Missing stored approval');
        const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
        if (!transition.ok) return transition;
        approvals.set(artifactId, ApprovalRequestSchema.parse(structuredClone(request)));
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: async ({ origin }) => origin.sessionId === 's1'
        && origin.serverId === 'home' && origin.machineId === 'machine' && origin.accountId === 'alice',
    });
    const actionId = 'session.view.toolCalls.set';
    const actionCaller = surface === 'agent'
      ? AgentStartSessionCallerV1Schema.parse({ kind: 'session', sessionId: 's1', starterDepth: 0, turnDepth: 0 })
      : { kind: 'host' as const };
    const placement = { serverId: 'home', runtimeAccountId: 'alice', defaultSessionMachineId: 'machine' } as const;
    const context = { ...placement, surface, authority: 'account_automation', defaultSessionId: 's1', actionCaller } as const;
    const person = { ...placement, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;

    const first = await executor.execute(actionId, { sessionId: 's1', toolCalls: 'hidden' }, context);
    expect(first, JSON.stringify(first)).toMatchObject({
      ok: true, result: { kind: 'approval_request_created', artifactId: 'tool-view-approval-1' },
    });
    expect(approvals.get('tool-view-approval-1')).toMatchObject({ deciderRequirement: 'person', status: 'open' });
    expect(visibility).toBe('shown');

    const approve = { artifactId: 'tool-view-approval-1', decision: 'approve' };
    expect(await executor.execute('approval.request.decide', approve, context)).toMatchObject({ ok: false });
    expect(visibility).toBe('shown');
    const approved = await executor.execute('approval.request.decide', approve, person);
    expect(approved, JSON.stringify(approved)).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(visibility).toBe('hidden');

    const actionsSettings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: [surface] } });
    const second = await executor.execute(actionId, { sessionId: 's1', toolCalls: 'grouped' }, { ...context, actionsSettings });
    expect(second, JSON.stringify(second)).toMatchObject({
      ok: true, result: { kind: 'approval_request_created', artifactId: 'tool-view-approval-2' },
    });
    expect(approvals.get('tool-view-approval-2')).toMatchObject({ deciderRequirement: 'person', status: 'open' });
    expect(visibility).toBe('hidden');

    const refused = await executor.execute('approval.request.decide',
      { artifactId: 'tool-view-approval-2', decision: 'reject' }, person);
    expect(refused, JSON.stringify(refused)).toMatchObject({ ok: true, result: { status: 'rejected' } });
    expect(visibility).toBe('hidden');
  });
  it('reaches the settings host for waived Agent and MCP Account tool visibility set, reset and invoke', async () => {
    const settingsDeclarationAction = vi.fn(async () => ({ ok: true as const, result: {} }));
    const executor = createExecutor({ settingsDeclarationAction });
    for (const surface of ['agent', 'mcp'] as const) {
      for (const actionId of ['settings.set', 'settings.reset', 'settings.invoke'] as const) {
        const input = { anchor: 'transcript.showToolCalls', ...(actionId === 'settings.set' ? { value: 'hidden' } : {}) };
        const context = { surface, authority: 'account_automation', actionCaller: { kind: 'host' },
          actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: [surface] } }) } as const;
        expect(await executor.execute(actionId, input, context))
          .not.toMatchObject({ ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` });
      }
    }
    expect(settingsDeclarationAction).toHaveBeenCalled();
  });
  it.each([
    { kind: 'typed domain refusal', failure: new RpcError('native refused', 'permission_request_not_found'),
      expected: { ok: false, errorCode: 'permission_request_not_found', error: 'native refused', failureCause: {
        phase: 'dispatch', errorClass: 'RpcError', errorCode: 'permission_request_not_found', httpStatus: null } } },
    { kind: 'untyped domain carrier', failure: { rpcErrorCode: 'permission_request_not_found', message: 'native refused', details: { private: 'do-not-publish' } },
      expected: { ok: false, errorCode: 'permission_request_not_found', error: 'native refused', failureCause: {
        phase: 'dispatch', errorClass: 'UnknownThrownValue', errorCode: null, httpStatus: null } } },
    { kind: 'transport carrier', failure: { rpcErrorCode: RPC_ERROR_CODES.FORBIDDEN, message: 'native refused' },
      expected: { ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN, error: 'native refused', failureCause: {
        phase: 'dispatch', errorClass: 'UnknownThrownValue', errorCode: RPC_ERROR_CODES.FORBIDDEN, httpStatus: null } } },
  ])('preserves admitted Session RPC refusal identity for $kind', async ({ failure, expected }) => {
    // Only the declared host's Session delivery boundary is replaced; Action
    // input, caller authority, approval and thrown-result admission stay real.
    const executor = createActionExecutor({ sessionPermissionRespond: async () => { throw failure; } });
    const result = await executor.execute('session.permission.respond', {
      sessionId: 's1', requestId: 'permission-1', decision: 'deny',
    }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'session.permission.respond': ['ui'] } }),
    });
    expect(result).toEqual(expected);
  });
  it.each([
    { error: 'Session not found or not owned by user', code: 'session_absent' },
    { error: 'Session delete condition was lost', code: 'session_delete_conflict' },
  ])('decodes the answering Home deletion refusal $code without losing recovery details', ({ error, code }) => {
    expect(readHomeDomainActionErrorV1({ error })).toEqual({ code, details: { error } });
    expect(readHomeDomainActionErrorV1({ error, injectedAuthority: true })).toBeNull();
  });
  it('keeps resume intent distinct from ordinary Session navigation', async () => {
    const effects: unknown[] = [];
    // Session-open reaches the client/daemon boundary; parsing and admission remain real.
    const executor = createExecutor({ sessionOpen: async input => { effects.push(input); return { ok: true, status: 'opened' }; } });
    const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: 'home', actionCaller: { kind: 'host' as const } };
    expect(await executor.execute('session.open', { sessionId: 's1', serverId: 'home', intent: 'resume' }, context))
      .toMatchObject({ ok: true });
    expect(effects[0]).toMatchObject({ sessionId: 's1', serverId: 'home', intent: 'resume' });
    expect(await executor.execute('session.open', { sessionId: 's1', serverId: 'home' }, context)).toMatchObject({ ok: true });
    expect(effects[1]).not.toHaveProperty('intent');
  });
  it('sets reset-bound work through Pending custody and preserves uncertain cancellation', async () => {
    const input = { sessionId: 'session', localId: 'pending', reset: {
      source: { bindingKind: 'account', ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'default' } },
      recordId: 'paug_v1_abcdefghijklmnop', meterId: 'session', witness: { id: 'accepted', observedAtMs: 10 },
    } };
    for (const id of ['session.pending.resetStart.set', 'session.pending.resetStart.cancel'] as const) {
      expect(getActionSpec(id).safety).toBe('danger');
      expect(getActionSpec(id).approval.result).toBe('required');
    }
    const executor = createExecutor({
      readActionsSettings: context => context.actionsSettings ?? ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'session.pending.resetStart.set': [context.surface], 'session.pending.resetStart.cancel': [context.surface] } }),

      sessionPendingResetStartSet: async () => ({ didUpdate: true, requestedAction: { v: 1, kind: 'reset_start', reset: input.reset } }),
      sessionPendingResetStartCancel: async () => ({ outcome: 'delivery_unknown' }),
    });
    expect(await executor.execute('session.pending.resetStart.set', input, { surface: 'cli' }))
      .toMatchObject({ ok: true, result: { didUpdate: true, requestedAction: { kind: 'reset_start' } } });
    expect(await executor.execute('session.pending.resetStart.cancel', { sessionId: 'session', localId: 'pending' }, { surface: 'cli' }))
      .toEqual({ ok: true, result: { outcome: 'delivery_unknown' } });
    expect(await createExecutor({ readActionsSettings: context => context.actionsSettings ?? ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'session.pending.resetStart.set': [context.surface], 'session.pending.resetStart.cancel': [context.surface] } }), }).execute('session.pending.resetStart.set', input, { surface: 'cli' }))
      .toMatchObject({ ok: false, errorCode: 'unsupported_action' });
  });
  it('admits initial reset input through the same danger Action without changing existing binding semantics', async () => {
    const input = { sessionId: 'session', localId: 'pending', reset: {
      source: { bindingKind: 'account', ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'default' } },
      recordId: 'paug_v1_abcdefghijklmnop', meterId: 'session', witness: { id: 'accepted', observedAtMs: 10 },
    }, initialInput: { content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'hold this input' } } } } };
    let admitted: unknown;
    const executor = createExecutor({
      readActionsSettings: context => context.actionsSettings ?? ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'session.pending.resetStart.set': [context.surface] } }),
       sessionPendingResetStartSet: async args => {
      admitted = args;
      return { didUpdate: true, requestedAction: { v: 1, kind: 'reset_start', reset: input.reset } };
    } });
    expect(await executor.execute('session.pending.resetStart.set', input, { surface: 'cli' })).toMatchObject({ ok: true });
    expect(admitted).toMatchObject({ initialInput: input.initialInput });
    expect(await executor.execute('session.pending.resetStart.set', { ...input, targetExecutionRunId: 'run' }, { surface: 'cli' }))
      .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
  });
  it('withdraws through the existing pending boundary without claiming delivered or unknown input was removed', async () => {
    expect(getActionSpec('session.pending.withdraw').serverTransport).toEqual({
      method: 'POST', path: '/v2/sessions/:sessionId/pending/:localId/withdraw',
    });
    let outcome = 'removed';
    const executor = createExecutor({
      readActionsSettings: context => context.actionsSettings ?? ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'session.pending.withdraw': [context.surface] } }),
       sessionPendingWithdraw: async () => ({ outcome }) });
    for (const next of ['removed', 'already_delivered', 'delivery_unknown']) {
      outcome = next;
      expect(await executor.execute('session.pending.withdraw', { sessionId: 'session', localId: 'pending', serverId: 'home' }, { surface: 'cli' }))
        .toEqual({ ok: true, result: { outcome: next } });
    }
    outcome = 'deleted';
    expect(await executor.execute('session.pending.withdraw', { sessionId: 'session', localId: 'pending' }, { surface: 'cli' })).toMatchObject({ ok: false, errorCode: 'invalid_action_output' });
  });
  it("keeps a queued approval answer as the person gave it: no caller edits or withdraws it", async () => {
    const answer = 'approval-result:artifact-1';
    const rows = new Map([[answer, '{"decision":"approve"}'], ['pending', 'draft']]);
    let approvalWrites = 0;
    const executor = createExecutor({
      readActionsSettings: context => context.actionsSettings ?? ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'session.pending.withdraw': [context.surface], 'session.pending.edit': [context.surface] } }),
      sessionPendingWithdraw: async ({ localId }) => { rows.delete(localId); return { outcome: 'removed' }; },
      sessionPendingEdit: async ({ input }) => {
        rows.set(input.localId, input.text);
        return { status: 'accepted', localId: input.localId, structuredInput: {}, settlement: 'complete' };
      },
      approvalsUpdate: async () => { approvalWrites += 1; },
    });
    for (const surface of ['agent', 'mcp', 'cli', 'ui'] as const) {
      expect(await executor.execute('session.pending.withdraw', { sessionId: 'session', localId: answer }, { surface }))
        .toMatchObject({ ok: false, errorCode: 'permission_denied', error: expect.stringContaining("person's answer") });
    }
    // Edit runs in the app's executor, where every caller's routed edit arrives.
    expect(await executor.execute('session.pending.edit',
      { sessionId: 'session', localId: answer, text: '{"decision":"reject"}', structuredInput: {} }, { surface: 'ui' }))
      .toMatchObject({ ok: false, errorCode: 'permission_denied', error: expect.stringContaining("can't be changed") });
    expect(rows.get(answer)).toBe('{"decision":"approve"}');
    expect(approvalWrites).toBe(0);
    // Any other queued input still withdraws.
    expect(await executor.execute('session.pending.withdraw', { sessionId: 'session', localId: 'pending' }, { surface: 'cli' }))
      .toEqual({ ok: true, result: { outcome: 'removed' } });
    expect(rows.has('pending')).toBe(false);
  });
  it("reserves the approval answer key for the Home's own publication: no other sender queues under it", async () => {
    const sent: string[] = [];
    const executor = createExecutor({
      sessionSendMessage: async ({ localId }) => { sent.push(String(localId)); return { status: 'accepted', localId: String(localId) }; },
    });
    const actionsSettings = ActionsSettingsV1Schema.parse({ v: 1,
      approvalWaivedSurfaces: { 'session.message.send': ['agent', 'mcp', 'cli', 'ui'] } });
    const caller = AgentStartSessionCallerV1Schema.parse({ kind: 'session', sessionId: 's1', starterDepth: 0, turnDepth: 0 });
    // An Agent's MCP tool call carries host-stamped automation authority and its active turn, never a host caller.
    const agentTool: ActionExecutorContext = { surface: 'agent', authority: 'account_automation', defaultSessionId: 's1',
      actionsSettings, agentStartContext: messageAgentStartContext(caller), callerPermissionMode: 'yolo',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' },
      sessionInputSource: { sourceSessionId: 's1', sourceTurnId: 'turn-1', via: 'action' } };
    const person: ActionExecutorContext = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      defaultSessionId: 's1', actionsSettings };
    const senders: ReadonlyArray<readonly [string, ActionExecutorContext]> = [
      ['agent MCP tool', agentTool],
      ['agent Session caller', { ...agentTool, actionCaller: caller }],
      ['MCP', { surface: 'mcp', authority: 'account_automation', defaultSessionId: 's1', actionsSettings }],
      ['CLI', { surface: 'cli', defaultSessionId: 's1', actionsSettings }],
      ['person', person],
    ];
    for (const [name, context] of senders) {
      // Each sender reaches the send and still sends under its own key.
      expect(await executor.execute('session.message.send', { sessionId: 's1', message: 'note', localId: `own-${name}` }, context),
        name).toMatchObject({ ok: true });
      expect(await executor.execute('session.message.send', { sessionId: 's1', message: '{"decision":"approve"}',
        localId: 'approval-result:x' }, context), name)
        .toMatchObject({ ok: false, errorCode: 'permission_denied', error: 'approval_result_local_id_reserved' });
    }
    // The subagent command takes a caller localId too.
    expect(await executor.execute('session.message.send' as any, { sessionId: 's1', kind: 'sessionSubagentCommand',
      command: { kind: 'agent_team_delete', teamId: 'reviewers' }, localId: 'approval-result:x' }, person))
      .toMatchObject({ ok: false, errorCode: 'permission_denied', error: 'approval_result_local_id_reserved' });
    expect(sent.filter(localId => localId.startsWith('approval-result:'))).toEqual([]);
    // The Home's own approval-result sender still queues the answer under its key.
    expect(await executor.execute('session.message.send', { sessionId: 's1', message: '{"decision":"approve"}',
      localId: 'approval-result:x', requestedAction: { v: 1, kind: 'enqueue' }, reply: 'none' },
    { surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' }, defaultSessionId: 's1', actionsSettings }))
      .toEqual({ ok: true, result: { status: 'accepted', localId: 'approval-result:x' } });
    expect(sent[sent.length - 1]).toBe('approval-result:x');
  });
  it('publishes same-input Pending intent/rearm on every caller surface without admitting reset holds through that Action', () => {
    const id = ActionIdSchema.parse('session.pending.action.set');
    const spec = getActionSpec(id);
    for (const surface of ['ui', 'agent', 'mcp', 'cli', 'rpc', 'voice'] as const) {
      expect(listActionSpecsForCatalogSurface({ surface }).map(row => row.id)).toContain(id);
      expect(isApprovalRequiredByActionsSettings(id, normalizeActionsSettingsV1({ v: 1 }), { surface })).toBe(true);
    }
    expect(spec).toMatchObject({ executionPlacement: 'account', bindings: { mcpToolName: 'session_pending_action_set' },
      cli: { commands: [{ path: ['session', 'pending', 'action', 'set'] }] } });
    const input = { sessionId: 'session', localId: 'pending', requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true };
    expect(spec.inputSchema.safeParse(input).success).toBe(true);
    expect(spec.inputSchema.safeParse({ ...input, targetExecutionRunId: 'run' }).success).toBe(false);
    const held = getActionSpec('session.pending.resetStart.set').inputSchema.parse({ sessionId: 'session', localId: 'pending', reset: {
      source: { bindingKind: 'account', ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'default' } },
      recordId: 'paug_v1_abcdefghijklmnop', meterId: 'session', witness: { id: 'accepted', observedAtMs: 10 },
    } });
    expect(spec.inputSchema.safeParse({ ...input, requestedAction: { v: 1, kind: 'reset_start', reset: held.reset } }).success).toBe(false);
    expect(spec.outputSchema?.safeParse({ didUpdate: true, requestedAction: input.requestedAction, nativeStart: true }).success).toBe(false);
  });
  it('admits uncertain Pending recovery through configurable danger Actions and strict results', async () => {
    const effects: string[] = [];
    const executor = createExecutor({
      readActionsSettings: context => context.actionsSettings ?? ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'session.pending.markHandled': [context.surface], 'session.pending.dismiss': [context.surface], 'session.pending.sendAsNew': [context.surface] } }),

      sessionPendingMarkHandled: async () => { effects.push('handled'); return { ok: true }; },
      sessionPendingDismiss: async () => { effects.push('dismiss'); return { ok: true }; },
      sessionPendingSendAsNew: async () => { effects.push('new'); return { newLocalId: 'replacement' }; },
    });
    for (const [name, suffix, output] of [
      ['session.pending.markHandled', 'handled', { ok: true }],
      ['session.pending.dismiss', 'dismiss', { ok: true }],
      ['session.pending.sendAsNew', 'send-as-new', { newLocalId: 'replacement' }],
    ] as const) {
      expect(ActionIdSchema.safeParse(name).success).toBe(true);
      const id = ActionIdSchema.parse(name);
      expect(getActionSpec(id)).toMatchObject({ safety: 'danger', executionPlacement: 'account',
        serverTransport: { method: 'POST', path: `/v2/sessions/:sessionId/pending/:localId/delivery/${suffix}` } });
      for (const surface of ['ui', 'voice', 'agent', 'mcp', 'cli', 'rpc', 'api', 'plugin'] as const) {
        expect(isApprovalRequiredByActionsSettings(id, normalizeActionsSettingsV1({ v: 1 }), { surface })).toBe(true);
        expect(isApprovalRequiredByActionsSettings(id, normalizeActionsSettingsV1({ v: 1,
          approvalWaivedSurfaces: { [id]: [surface] } }), { surface })).toBe(false);
      }
      expect(await executor.execute(id, { sessionId: 'session', localId: 'pending', serverId: 'home' }, { surface: 'cli' }))
        .toEqual({ ok: true, result: output });
      expect(getActionSpec(id).outputSchema?.safeParse({ ...output, injectedAuthority: true }).success).toBe(false);
    }
    expect(effects).toEqual(['handled', 'dismiss', 'new']);
    const markHandled = ActionIdSchema.parse('session.pending.markHandled');
    expect(await executor.execute(markHandled, { sessionId: 'session', localId: 'pending', targetExecutionRunId: 'run' }, { surface: 'cli' }))
      .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(effects).toHaveLength(3);
    const targeted = createExecutor({
      readActionsSettings: context => context.actionsSettings ?? ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'session.pending.markHandled': [context.surface], 'session.pending.dismiss': [context.surface], 'session.pending.sendAsNew': [context.surface] } }),
       sessionPendingSendAsNew: async input => {
      expect(input).toMatchObject({ sessionId: 'session', localId: 'pending', targetExecutionRunId: 'run' });
      return { newLocalId: 'replacement' };
    } });
    expect(await targeted.execute(ActionIdSchema.parse('session.pending.sendAsNew'),
      { sessionId: 'session', localId: 'pending', targetExecutionRunId: 'run' }, { surface: 'cli' }))
      .toMatchObject({ ok: true, result: { newLocalId: 'replacement' } });
    const invalid = createExecutor({
      readActionsSettings: context => context.actionsSettings ?? ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'session.pending.markHandled': [context.surface], 'session.pending.dismiss': [context.surface], 'session.pending.sendAsNew': [context.surface] } }),
       sessionPendingMarkHandled: async () => ({ ok: true, injectedAuthority: true }) });
    expect(await invalid.execute(markHandled, { sessionId: 'session', localId: 'pending' }, { surface: 'cli' }))
      .toMatchObject({ ok: false, errorCode: 'invalid_action_output' });
  });
  it('lets plugins discover Session tool visibility and keeps Session callers behind person approval', async () => {
    const sessionStateFieldSet = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ sessionStateFieldSet });
    const spec = getActionSpec('session.view.toolCalls.set');
    expect(spec.surfaces).toMatchObject({
      ui: true, voice: true, cli: true, agent: true, mcp: true, api: true, plugin: true,
    });
    const actionCaller = AgentStartSessionCallerV1Schema.parse({ kind: 'session', sessionId: 's1', starterDepth: 0, turnDepth: 0 });
    for (const surface of ['ui', 'voice', 'cli'] as const) {
      const context = { surface, authority: 'present_user' as const, actionCaller };
      for (const toolCalls of ['hidden', null]) {
        const input = { sessionId: 's1', toolCalls };
        const prepared = await executor.prepare('session.view.toolCalls.set', input, context);
        expect(prepared, JSON.stringify({ surface, prepared }))
          .toMatchObject({ kind: 'settled', result: { ok: false, errorCode: 'approvals_not_supported' } });
        expect(await executor.execute('session.view.toolCalls.set', input, context))
          .toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
      }
    }
    expect(sessionStateFieldSet).not.toHaveBeenCalled();
    expect(await executor.execute('session.bot.set', { sessionId: 's1', bot: { kind: 'bot', role: 'admin' } }, { surface: 'cli' }))
      .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
  });
  it('applies human tool-call preferences and reset through the registered field writer', async () => {
    const writes: Array<Readonly<{ fieldId: string; value: unknown; sessionId: string }>> = [];
    const executor = createExecutor({ sessionStateFieldSet: async request => {
      writes.push(request);
      return { ok: true };
    } });
    for (const surface of ['ui', 'voice', 'cli'] as const) {
      for (const toolCalls of ['shown', 'grouped', 'hidden', null] as const) {
        expect(await executor.execute('session.view.toolCalls.set', { sessionId: 's1', toolCalls },
          { surface, authority: 'present_user', actionCaller: { kind: 'host' } })).toEqual({ ok: true, result: { ok: true } });
        expect(writes.at(-1)).toMatchObject({ sessionId: 's1', fieldId: 'view.transcriptToolCalls', value: toolCalls });
      }
    }
  });
  it('admits progress for the current Session, validates counts and clears status by exact Session id', async () => {
    const progress = { done: 2, total: 3, label: 'Checks' };
    const set = ActionIdSchema.parse('session.status.set_progress');
    const clear = ActionIdSchema.parse('session.status.clear');
    const writes: unknown[] = [];
    const executor = createExecutor({ sessionStateFieldSet: async request => {
      writes.push(request);
      return { ok: true, sessionId: request.sessionId, version: 1,
        progress: request.value === 'clear' ? null : request.value };
    } });
    const host = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
    expect(await executor.execute(set, { progress }, { ...host, defaultSessionId: 's1' })).toMatchObject({ ok: true });
    expect(await executor.execute(set, { sessionId: 's1', progress: { done: 4, total: 3 } }, host))
      .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(await executor.execute(clear, { sessionId: 's1' }, host)).toMatchObject({ ok: true });
    expect(writes).toEqual([
      expect.objectContaining({ sessionId: 's1', fieldId: 'display.statusProgress', value: progress }),
      expect.objectContaining({ sessionId: 's1', fieldId: 'display.statusProgress', value: 'clear' }),
    ]);
  });
  it('discovers detached prompt responses on autonomous surfaces', async () => {
    const responseAction = 'execution.run.permission.respond';
    const executor = createExecutor();
    for (const surface of ['agent', 'mcp'] as const) {
      expect(await executor.execute('action.spec.search', { query: responseAction }, { surface }))
        .toMatchObject({ ok: true, result: { actionSpecs: expect.arrayContaining([
          expect.objectContaining({ id: responseAction, requiredAuthority: 'present_user' }),
        ]) } });
    }
  });
  it('lets an approved (bypass) Agent answer reach the detached prompt transport', async () => {
    const responseAction = 'execution.run.permission.respond';
    for (const surface of ['agent', 'mcp'] as const) {
      const transport = vi.fn(async () => ({ ok: true }));
      const executor = createExecutor({ executionRunPermissionRespond: transport });
      expect(await executor.execute(ActionIdSchema.parse(responseAction), {
        runId: 'run-1', requestId: 'request-1', approved: true,
      }, { surface, authority: 'account_automation', bypassApprovals: true })).not.toMatchObject({
        ok: false, errorCode: 'present_user_required',
      });
      expect(transport).toHaveBeenCalledOnce();
    }
  });

  it.each([{ approved: false }, { answers: { branch: ['dev'] } }])
  ('admits an exact detached prompt response for the present user: %j', async (decision) => {
    const transport = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ executionRunPermissionRespond: transport });
    const controller = new AbortController();
    const onTransportIssued = vi.fn();
    const context = { surface: 'ui' as const, authority: 'present_user' as const,
      serverId: 'home-1', executionRunTargetMachineId: 'machine-1',
      signal: controller.signal, onTransportIssued };
    const request = { runId: 'run-1', requestId: 'request-1', ...decision };
    expect(await executor.execute(ActionIdSchema.parse('execution.run.permission.respond'), request, context))
      .toEqual({ ok: true, result: { ok: true } });
    expect(transport).toHaveBeenCalledWith(request, expect.objectContaining(context));
    expect(await executor.execute(ActionIdSchema.parse('execution.run.permission.respond'), {
      ...request, approved: true, answers: { branch: ['dev'] },
    }, context)).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it.each([true, false])('admits Files Explain=%s through semantic Session navigation on UI and agent surfaces', async (explain) => {
    const destination = { kind: 'scmReview', comparison: { kind: 'workingTree' }, view: 'files', explain } as const;
    const sessionOpen = vi.fn(async () => ({ ok: true, status: 'opened' }));
    const executor = createExecutor({ sessionOpen, workspaceAction: async () => ({ ok: true }) });
    for (const surface of ['ui', 'agent', 'mcp'] as const) {
      // Agent navigation stays within the Session corpus admitted by its host.
      const result = await executor.execute('session.open', { sessionId: 's1', destination }, {
        surface, serverId: 'home', defaultSessionId: 's1', sessionListAccess: 'current_session',
      });
      expect(result, JSON.stringify({ surface, result })).toMatchObject({ ok: true });
      expect(sessionOpen).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: 's1', destination }), expect.objectContaining({
        surface, serverId: 'home', defaultSessionId: 's1', sessionListAccess: 'current_session',
      }));
    }
  });
  it('dispatches current UI reads and opaque invocations to the answering client for Agent/MCP', async () => {
    // This dependency is the mounted UI realm boundary, not a mocked domain owner.
    const executor = createExecutor({ uiCurrentContextAction: async ({ actionId, input, context }) => {
      expect(context.surface).toMatch(/^(agent|mcp)$/u);
      return { ok: true, result: actionId === 'ui.current_context.read'
        ? { navigation: { area: 'workspace', screen: 'pluginAppPage', title: 'PRs & Issues' }, commands: [{ id: 'opaque:1', title: 'Switch to Board' }] }
        : { value: { invoked: (input as Readonly<{ commandId: string }>).commandId === 'opaque:1' } } };
    } });
    for (const surface of ['agent', 'mcp'] as const) {
      expect(await executor.execute('ui.current_context.read', {}, { surface })).toMatchObject({ ok: true, result: { commands: [{ id: 'opaque:1' }] } });
      expect(await executor.execute('ui.current_context.command.invoke', { commandId: 'opaque:1' }, { surface })).toEqual({ ok: true, result: { value: { invoked: true } } });
    }
    expect(await createExecutor().execute('ui.current_context.read', {}, { surface: 'agent' })).toMatchObject({ ok: false, errorCode: 'unsupported_action' });
  });
  it('navigates Next through the mounted client without resuming a Session and preserves unavailability', async () => {
    const sessionOpen = vi.fn(async () => ({}));
    // The mounted client is a realm boundary; Action admission and output validation stay real.
    const nextPendingSession = async () => ({ status: 'opened' as const });
    const executor = createExecutor({ sessionOpen, nextPendingSession });
    for (const surface of ['ui', 'agent', 'mcp'] as const) {
      await expect(executor.execute(ActionIdSchema.parse('session.pending.next'), {}, { surface }))
        .resolves.toEqual({ ok: true, result: { status: 'opened' } });
    }
    expect(sessionOpen).not.toHaveBeenCalled();
    await expect(createExecutor().execute(ActionIdSchema.parse('session.pending.next'), {}, { surface: 'agent' }))
      .resolves.toEqual({ ok: true, result: { status: 'unavailable', reason: 'no_navigation_host' } });
    for (const status of ['none', 'unavailable'] as const) {
      await expect(createExecutor({ nextPendingSession: async () => status === 'none' ? { status: 'none' } : { status: 'unavailable' } })
        .execute(ActionIdSchema.parse('session.pending.next'), {}, { surface: 'mcp' }))
        .resolves.toEqual({ ok: true, result: { status } });
    }
  });
  it('executes section and tag resource parity through the incumbent organization owner', async () => {
    const folder = { folderId: 'folder-1', folderKey: 'folder-1', parentFolderId: null,
      parentFolderKey: null, sortKey: null, display: { t: 'plain' as const, v: { name: 'Leads' } },
      archivedAt: null, createdAt: 1, updatedAt: 1 };
    const tag = { tagId: 'tag-1', tagKey: 'tag-1', sortKey: null,
      display: { t: 'plain' as const, v: { label: 'Warm' } }, archivedAt: null, createdAt: 1, updatedAt: 1 };
    const snapshot = { schemaVersion: 1 as const, version: 1, pins: [], folders: [folder],
      folderAssignments: [], tags: [tag], tagAssignments: [], orderEntries: [], labels: [] };
    // This port is the Home's HTTP boundary; registry admission and result parsing remain real.
    const executor = createExecutor({
      readActionsSettings: context => context.actionsSettings ?? ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'session.folders.list': [context.surface], 'session.tags.list': [context.surface], 'session.folders.delete': [context.surface], 'session.tags.delete': [context.surface], 'session.folders.create': [context.surface], 'session.folders.update': [context.surface], 'session.tags.create': [context.surface], 'session.tags.rename': [context.surface] } }),
       homeDomainAction: async ({ actionId }) => {
      const id = String(actionId);
      if (id === 'session.folders.list') return { folders: [section] };
      if (id === 'session.tags.list') return { snapshot };
      if (id === 'session.folders.delete') return { folderId: 'folder-1', removed: true, affectedAssignmentCount: 0 };
      if (id === 'session.tags.delete') return { tagId: 'tag-1', removedAssignmentCount: 0 };
      return id.startsWith('session.folders.') ? { folder: section } : { tag };
    } });
    const section = { folderId: 'folder-1', parentId: null, project: null, sortKey: null,
      displayState: { status: 'available' as const, value: { name: 'Leads', icon: null } } };
    const tagInput = { tagId: 'tag-1', tagKey: 'tag-1', sortKey: null,
      display: { t: 'plain' as const, v: { label: 'Warm' } } };
    for (const [id, input, result] of [
      ['session.folders.list', {}, { folders: [section] }],
      ['session.folders.create', { name: 'Leads' }, { folder: section }],
      ['session.folders.update', { folderId: 'folder-1', name: 'Leads' }, { folder: section }],
      ['session.folders.delete', { folderId: 'folder-1' }, { folderId: 'folder-1', removed: true, affectedAssignmentCount: 0 }],
      ['session.tags.list', {}, { snapshot }],
      ['session.tags.create', tagInput, { tag }],
      ['session.tags.rename', tagInput, { tag }],
      ['session.tags.delete', { tagId: 'tag-1' }, { tagId: 'tag-1', removedAssignmentCount: 0 }],
    ] as const) {
      await expect(executor.execute(ActionIdSchema.parse(id), input, { surface: 'agent', serverId: 'home-1' }))
        .resolves.toEqual({ ok: true, result });
    }
  });

  it('fails discoverable workspace Actions with typed unsupported when this host has no mounted workspace', async () => {
    for (const surface of ['agent', 'mcp', 'cli'] as const) {
      await expect(createExecutor().execute('workspace.tabs.list', {}, { surface })).resolves.toMatchObject({
        ok: false, errorCode: 'unsupported_action',
      });
    }
  });
  it('admits tab reorder on the advertised client surfaces and rejects it without a mounted workspace', async () => {
    // The mounted workspace port is the host boundary; canonical Action parsing remains real.
    const workspaceAction: NonNullable<ActionExecutorDeps['workspaceAction']> = async (request) => {
      expect(request).toMatchObject({ actionId: 'workspace.tabs.reorder', input: { tabId: 'tab-1', index: 1 } });
      return { ok: true };
    };
    for (const surface of ['ui', 'voice', 'agent', 'mcp', 'cli'] as const) {
      await expect(createExecutor({ workspaceAction }).execute('workspace.tabs.reorder', { tabId: 'tab-1', index: 1 }, { surface }))
        .resolves.toEqual({ ok: true, result: { ok: true } });
    }
    await expect(createExecutor().execute('workspace.tabs.reorder', { tabId: 'tab-1', index: 1 }, { surface: 'agent' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    await expect(createExecutor().execute('workspace.tabs.reorder', { tabId: 'tab-1', index: 1 }, { surface: 'cli' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'unsupported_action' });
  });
  it('preserves the explicitly selected workspace tab when opening a qualified session', async () => {
    const sessionOpen = vi.fn(async () => ({ ok: true, status: 'opened' }));
    const executor = createExecutor({ sessionOpen, workspaceAction: async () => ({ ok: true }) });
    await expect(executor.execute('session.open', { sessionId: 's1', serverId: 'home-1', tabId: 'tab-2' }, {
      surface: 'ui', serverId: 'home-1', defaultSessionId: 's1',
    })).resolves.toMatchObject({ ok: true });
    expect(sessionOpen).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', serverId: 'home-1', tabId: 'tab-2' }), expect.objectContaining({
      surface: 'ui', serverId: 'home-1', defaultSessionId: 's1',
    }));
  });
  it('opens an exact SCM comparison through semantic Session navigation and refuses headless success', async () => {
    const destination = { kind: 'scmReview', comparison: { kind: 'pullRequest', locator: {
      providerId: 'hosting-source', repository: 'owner/repo', number: 17,
      } }, view: 'walkthrough', comparisonId: 'a'.repeat(64) } as const;
    const sessionOpen = vi.fn(async () => ({ ok: true, status: 'opened' }));
    const executor = createExecutor({ sessionOpen, workspaceAction: async () => ({ ok: true }) });
    await expect(executor.execute('session.open', { sessionId: 's1', serverId: 'home-1', destination }, {
      surface: 'ui', serverId: 'home-1',
    })).resolves.toMatchObject({ ok: true });
    expect(sessionOpen).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', serverId: 'home-1', destination }), expect.objectContaining({
      surface: 'ui', serverId: 'home-1',
    }));
    sessionOpen.mockClear();
    await expect(createExecutor({ sessionOpen }).execute('session.open', { sessionId: 's1', serverId: 'home-1', destination }, { surface: 'ui' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    expect(sessionOpen).not.toHaveBeenCalled();
    await expect(executor.execute('session.open', { sessionId: 's1', serverId: 'home-1', destination: {
      ...destination, comparison: { kind: 'session', sessionId: 'another-session' },
    } }, { surface: 'ui', serverId: 'home-1' })).resolves.toMatchObject({ ok: false, error: 'comparison_session_mismatch' });
    expect(sessionOpen).not.toHaveBeenCalled();
    for (const place of [{ kind: 'run', runId: 'run-1' }, { kind: 'message', seq: 7 }] as const) {
      await expect(executor.execute('session.open', { sessionId: 's1', serverId: 'home-1', destination: place }, { surface: 'voice', serverId: 'home-1' }))
        .resolves.toMatchObject({ ok: true });
      expect(sessionOpen).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: 's1', destination: place }), expect.anything());
    }
  });
  it('discovers and invokes the mounted command palette through its current host owner', async () => {
    const commands = [{ id: 'account', title: 'Account' }];
    const uiCommandPaletteAction = async (request: Readonly<{ actionId: string; input: unknown }>) => (
      request.actionId === 'ui.command_palette.list'
        ? { ok: true, result: { commands } }
        : { ok: true, result: { invoked: true } }
    );
    const executor = createExecutor({ uiCommandPaletteAction });
    await expect(executor.execute('ui.command_palette.list', {}, { surface: 'agent' }))
      .resolves.toEqual({ ok: true, result: { commands } });
    await expect(executor.execute('ui.command_palette.invoke', { commandId: 'account' }, { surface: 'mcp' }))
      .resolves.toEqual({ ok: true, result: { invoked: true } });
    await expect(createExecutor().execute('ui.command_palette.invoke', { commandId: 'account' }, { surface: 'agent' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    await expect(createExecutor().execute('ui.command_palette.invoke', { commandId: 'account' }, { surface: 'cli' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'unsupported_action' });
  });
  it('controls Find through the mounted client adapter and distinguishes headless absence from zero results', async () => {
    const uiFindAction = vi.fn(async () => ({ ok: true as const, result: { status: 'results', current: null, total: 0, coverage: 'loaded' } }));
    const result = await createExecutor({ uiFindAction }).execute('ui.find', { op: 'set', query: 'needle', target: 'chat:1' }, { surface: 'mcp' });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'results', total: 0, coverage: 'loaded' } });
    expect(uiFindAction).toHaveBeenCalledWith(expect.objectContaining({ input: { op: 'set', query: 'needle', target: 'chat:1' } }));
    await expect(createExecutor().execute('ui.find', { op: 'read' }, { surface: 'agent' }))
      .resolves.toEqual({ ok: true, result: { status: 'unavailable', reason: 'noClient' } });
    await expect(createExecutor().execute('ui.find', { op: 'read' }, { surface: 'cli' }))
      .resolves.toEqual({ ok: true, result: { status: 'unavailable', reason: 'noClient' } });
  });

  it('opens prompts through the mounted client adapter and returns typed absence on headless hosts', async () => {
    const composerRef = { kind: 'newSession', instanceId: 'new-1' } as const;
    const uiPromptPickerOpen = vi.fn(async () => ({ ok: true as const, result: { status: 'opened' as const, composerRef } }));
    await expect(createExecutor({ uiPromptPickerOpen }).execute('ui.prompts.picker.open', { composerRef }, { surface: 'agent' }))
      .resolves.toEqual({ ok: true, result: { status: 'opened', composerRef } });
    expect(uiPromptPickerOpen).toHaveBeenCalledWith(expect.objectContaining({ input: { composerRef } }));
    await expect(createExecutor().execute('ui.prompts.picker.open', {}, { surface: 'agent' }))
      .resolves.toEqual({ ok: true, result: { status: 'unavailable', reason: 'noClient' } });
    await expect(createExecutor({ uiPromptPickerOpen }).execute('ui.prompts.picker.open', {}, { surface: 'cli' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'action_disabled' });
  });

  it('carries explicit fresh-folder consent through the existing session.open owner', async () => {
    const sessionOpen = vi.fn(async () => ({ ok: true, status: 'opened' }));
    const executor = createExecutor({ sessionOpen });
    await expect(executor.execute('session.open', {
      sessionId: 's1', approvedNewDirectoryCreation: true,
    }, { surface: 'ui', authority: 'present_user', serverId: 'home-1', defaultSessionId: 's1' })).resolves.toMatchObject({ ok: true });
    expect(sessionOpen).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 's1', serverId: 'home-1', approvedNewDirectoryCreation: true,
    }), expect.objectContaining({ surface: 'ui', authority: 'present_user', serverId: 'home-1', defaultSessionId: 's1' }));
  });

  it('executes delete and organization assignment through the existing Home HTTP owner', async () => {
    const homeDomainAction = vi.fn(async ({ actionId }: Parameters<NonNullable<ActionExecutorDeps['homeDomainAction']>>[0]) =>
      actionId === 'session.folder.set' ? { results: [{ sessionId: 's1', ok: true, folderId: null, previousFolderId: null }] }
        : actionId === 'session.tags.set' ? { results: [{ sessionId: 's1', ok: true, result: { sessionId: 's1', tagIds: ['tag-1'] } }] }
          : { success: true });
    const executor = createExecutor({ homeDomainAction });
    for (const [actionId, input] of [
      ['session.delete', { sessionId: 's1' }],
      ['session.folder.set', { sessionIds: ['s1'], folderId: null }],
      ['session.tags.set', { sessionIds: ['s1'], tagIds: ['tag-1'] }],
    ] as const) {
      await expect(executor.execute(actionId, input, {
        surface: 'agent', serverId: 'home-1', defaultSessionId: 's1', actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'session.delete': ['agent'] } }),
      })).resolves.toMatchObject({ ok: true });
      expect(homeDomainAction).toHaveBeenLastCalledWith(expect.objectContaining({ actionId, input }));
    }
  });

  it('preserves an extant active Session when its reviewed Stop fails', async () => {
    const homeDomainAction = vi.fn(async () => ({ ok: false, errorCode: 'session_active', error: 'session_active' }));
    const stop = vi.fn(async () => ({ ok: false as const, errorCode: 'agent_unavailable', error: 'agent_unavailable' }));
    const executor = createExecutor({ homeDomainAction, sessionStop: stop });
    const input = { sessionId: 's1' };
    const context = bindPresentUserActionConfirmationV1('session.delete', input, {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      actionsSettings: normalizeActionsSettingsV1({ v: 1 }),
      serverId: 'home-1', runtimeAccountId: 'alice', actionRequestId: 'delete-active', defaultSessionId: 's1',
    });
    await expect(executor.execute('session.delete', input, context))
      .resolves.toMatchObject({ ok: false, errorCode: 'agent_unavailable' });
    expect(stop).toHaveBeenCalledOnce();
    expect(homeDomainAction).toHaveBeenCalledTimes(1);
  });

  it('binds parity Actions to the existing delete and organization routes', () => {
    for (const [actionId, input, request] of [
      ['session.delete', { sessionId: 's/1' }, { method: 'DELETE', path: '/v1/sessions/s%2F1', body: {} }],
      ['session.tags.set', { sessionIds: ['s/1', 's2'], addTagIds: ['t'], removeTagIds: [] }, {
        method: 'POST', path: '/v2/session-organization/batch',
        body: { sessionIds: ['s/1', 's2'], op: { kind: 'tags', request: { addTagIds: ['t'], removeTagIds: [] } } },
      }],
    ] as const) {
      expect(bindHomeDomainActionHttpRequestV1(actionId, input)).toEqual(request);
    }
  });

  it.each([
    { input: { addTagIds: ['tag-1'] }, request: { addTagIds: ['tag-1'], removeTagIds: [] } },
    { input: { removeTagIds: ['tag-1'] }, request: { addTagIds: [], removeTagIds: ['tag-1'] } },
  ])('binds a one-sided tag change to the existing Home request', ({ input, request }) => {
    const parsed = getActionSpec('session.tags.set').inputSchema.parse({ sessionIds: ['s1'], ...input });

    expect(bindHomeDomainActionHttpRequestV1('session.tags.set', parsed)).toEqual({
      method: 'POST', path: '/v2/session-organization/batch',
      body: { sessionIds: ['s1'], op: { kind: 'tags', request } },
    });
  });

  it.each(['ui', 'agent'] as const)('deletes detached history through its exact Machine owner on %s without Home or Stop', async surface => {
    const homeDomainAction = vi.fn(async () => { throw new Error('Detached history has no Home Session row'); });
    const stop = vi.fn(async () => { throw new Error('Deletion must not stop an active Run'); });
    const detachedSessionDelete = vi.fn<NonNullable<ActionExecutorDeps['detachedSessionDelete']>>(async () => ({ success: true }));
    const executor = createExecutor({ homeDomainAction, detachedSessionDelete });
    const input = { machineId: 'machine-1', runId: 'run-1' };
    const context = { surface, authority: 'present_user' as const, serverId: 'home-1',
      actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'session.delete': [surface] } }),
      presentUserConfirmation: { actionId: 'session.delete' as const },
      hostReviewedChild: { invoke: stop } };
    await expect(executor.execute('session.delete', input, context)).resolves.toEqual({ ok: true, result: { success: true } });
    expect(detachedSessionDelete).toHaveBeenCalledWith(expect.objectContaining({ input, context: expect.objectContaining({ surface }) }));
    expect(homeDomainAction).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    detachedSessionDelete.mockResolvedValueOnce({ ok: false, errorCode: 'session_active', error: 'session_active' });
    await expect(executor.execute('session.delete', input, context)).resolves.toMatchObject({ ok: false, errorCode: 'session_active' });
    expect(stop).not.toHaveBeenCalled();
  });

  it('declares detached history deletion as a Machine-scoped write under the existing Action', async () => {
    const { resolveMachineRpcRoutePolicy } = await import('../machines/peer/mediation/rpc/routePolicyV1.js');
    expect(getActionSpec('session.delete').bindings?.rpcMethod).toBe('session.delete');
    expect(getActionSpec('session.delete').surfaces.rpc).toBe(true);
    expect(resolveSocketRpcSessionAuthorization('machine-1:session.delete')).toMatchObject({ method: 'session.delete', machineScope: true });
    expect(resolveMachineRpcRoutePolicy('session.delete')).toMatchObject({
      rpcClassification: 'action_spec_bound', actionSpecId: 'session.delete', sharedMachineAccess: 'use', routeClass: 'server_required',
    });
  });

  it('marks a plugin tool answer delivery on the canonical message metadata', async () => {
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'input-1' }));
    const executor = createExecutor({ sessionSendMessage });
    const forgeEvidence = { v: 1, items: [{
      source: { kind: 'pullRequest', label: 'PR #42' },
      author: { kind: 'bot', label: 'Review bot' }, text: 'Please review the failed check.',
    }] } as const;
    const result = await executor.execute('session.message.send' as any, {
      sessionId: 's1', message: 'encoded answer', idempotencyKey: 'reply-1',
      toolAnswerDelivery: { toolCallId: 'question-1' },
      forgeEvidence,
    }, {
      surface: 'plugin',
      actionCaller: {
        kind: 'plugin', pluginId: 'acme.plugin', contributionLocalId: 'question-reply',
        occurrenceId: 'plugin-occurrence-1', sourceCustody: { kind: 'development', registeredRootId: 'plugin-root' },
      },
      defaultSessionId: 's1',
    });

    expect(result.ok).toBe(true);
    expect(sessionSendMessage).toHaveBeenCalledWith(expect.objectContaining({
      messageMeta: { forgeEvidence, happier: { kind: 'tool-answer-delivery.v1', payload: { toolCallId: 'question-1' } } },
    }));
  });

  it('delivers authored forge evidence beside structured input without parsing the prompt', async () => {
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'input-1' }));
    const executor = createExecutor({ sessionSendMessage });
    const forgeEvidence = { v: 1, items: [{
      source: { kind: 'hostedCi', label: 'Linux checks', url: 'https://ci.example/run/42' },
      author: { kind: 'process' }, text: 'A test failed.',
    }] } as const;
    const structuredInput = { v: 1 } as const;
    const result = await executor.execute('session.message.send', {
      sessionId: 's1', message: 'Unrelated rendered prompt', structuredInput, forgeEvidence,
    }, { surface: 'cli', defaultSessionId: 's1' });

    expect(result).toEqual({ ok: true, result: { status: 'accepted', localId: 'input-1' } });
    expect(sessionSendMessage).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Unrelated rendered prompt',
      messageMeta: { forgeEvidence, happierStructuredInputV1: structuredInput },
    }));
  });

  it('rejects a public attempt to mark a message as an internal tool answer delivery', async () => {
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'input-1' }));
    const executor = createExecutor({ sessionSendMessage });
    const result = await executor.execute('session.message.send' as any, {
      sessionId: 's1', message: 'hidden text',
      toolAnswerDelivery: { toolCallId: 'question-1' },
    }, { surface: 'cli', defaultSessionId: 's1' });

    expect(result.ok).toBe(false);
    expect(sessionSendMessage).not.toHaveBeenCalled();
  });

  it('carries the admitted causal permission ceiling without turning it into a message override', async () => {
    const sessionSpawnNew = vi.fn(async () => ({ type: 'success' as const }));
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted', localId: 'input-1' }));
    const sessionPermissionModeSet = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({
      sessionSpawnNew,
      sessionSendMessage,
      sessionPermissionModeSet,
    });
    const agentContext = {
      surface: 'agent' as const,
      authority: 'present_user' as const,
      defaultSessionId: 'caller',
      callerPermissionMode: 'yolo',
      agentStartContext: {
        caller: AgentStartSessionCallerV1Schema.parse({ kind: 'session', sessionId: 'caller', starterDepth: 0, turnDepth: 0 }),
        baseline: {
          machineId: canonicalSessionSpawnInput.executionTarget.machineId,
          directory: canonicalSessionSpawnInput.directory.path,
          configuration: { agentTarget: canonicalSessionSpawnInput.agentTarget, permissionMode: 'read-only' },
        },
        ledSubtreeSessionIds: [], roles: {}, workDepthLimit: 4, callerPermissionCeiling: 'read-only',
      } satisfies AgentStartContextV1,
      causalPermissionAuthority: {
        kind: 'admittedSessionInputV1' as const,
        admittedPermissionCeiling: 'read-only' as const,
      },
      sessionInputSource: {
        sourceSessionId: 'caller',
        sourceTurnId: 'turn-1',
        via: 'action' as const,
      },
    };

    await expect(executor.execute(
      'session.message.send' as any,
      { sessionId: 'target', message: 'Continue' },
      agentContext,
    )).resolves.toEqual({ ok: true, result: { status: 'accepted', localId: 'input-1' } });
    expect(sessionSendMessage).toHaveBeenCalledWith(expect.objectContaining({
      callerSurface: 'agent',
      sessionInputSource: {
        sourceSessionId: 'caller',
        sourceTurnId: 'turn-1',
        via: 'action',
        causalPermissionAuthority: {
          kind: 'admittedSessionInputV1',
          admittedPermissionCeiling: 'read-only',
        },
      },
    }));
    expect(sessionSendMessage.mock.calls[0]?.[0]).not.toHaveProperty('permissionModeOverride');

    await expect(executor.execute(
      'session.permission_mode.set' as any,
      { sessionId: 'caller', permissionMode: 'yolo' },
      agentContext,
    )).resolves.toMatchObject({
      ok: false,
      errorCode: 'permission_escalation_denied',
    });
    expect(sessionPermissionModeSet).not.toHaveBeenCalled();

    await expect(executor.execute(
      'session.spawn_new' as any,
      { ...canonicalSessionSpawnInput, permissionMode: 'yolo' },
      agentContext,
    )).resolves.toMatchObject({
      ok: false,
      errorCode: 'permission_exceeds_ceiling',
    });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it('fails Agent cross-Session send closed without a host-stamped active-turn source witness', async () => {
    const sessionSendMessage = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ sessionSendMessage });

    await expect(executor.execute(
      'session.message.send' as any,
      { sessionId: 'target', message: 'Continue' },
      {
        surface: 'agent',
        defaultSessionId: 'caller',
        agentStartContext: messageAgentStartContext({ kind: 'session', sessionId: 'caller', starterDepth: 0, turnDepth: 0 }),
        callerPermissionMode: 'yolo',
        causalPermissionAuthority: {
          kind: 'admittedSessionInputV1',
          admittedPermissionCeiling: 'read-only',
        },
      },
    )).resolves.toEqual({
      ok: false,
      errorCode: 'causal_permission_authority_invalid',
      error: 'Happier can’t tell whose request this turn answers, so it didn’t run this. Ask the person to send a message, then try again.',
    });
    expect(sessionSendMessage).not.toHaveBeenCalled();
  });

  it('keeps an external MCP caller with current-Session access bound to that Session', async () => {
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'input-1' }));
    const executor = createExecutor({ sessionSendMessage });

    await expect(executor.execute(
      'session.message.send' as any,
      { sessionId: 'target', message: 'Continue' },
      {
        surface: 'mcp',
        defaultSessionId: 'caller',
        sessionListAccess: 'current_session',
      },
    )).resolves.toEqual({
      ok: false,
      errorCode: 'unsupported_action',
      error: 'unsupported_action:session.message.send',
      details: { cause: 'current_session_only' },
    });
    expect(sessionSendMessage).not.toHaveBeenCalled();
  });

  it('fails every agent Session mutation closed when causal permission authority is malformed', async () => {
    const sessionSpawnNew = vi.fn(async () => ({ type: 'success' as const }));
    const sessionSendMessage = vi.fn(async () => ({ ok: true }));
    const sessionPermissionModeSet = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({
      sessionSpawnNew,
      sessionSendMessage,
      sessionPermissionModeSet,
    });
    const agentContext = {
      surface: 'agent' as const,
      authority: 'present_user' as const,
      defaultSessionId: 'caller',
      agentStartContext: messageAgentStartContext({ kind: 'session', sessionId: 'caller', starterDepth: 0, turnDepth: 0 }),
      callerPermissionMode: 'yolo',
      causalPermissionAuthority: {
        kind: 'admittedSessionInputV1' as const,
        admittedPermissionCeiling: 'not-a-permission-mode',
      },
    };

    for (const [actionId, input] of [
      ['session.message.send', { sessionId: 'target', message: 'Continue' }],
      ['session.permission_mode.set', { sessionId: 'caller', permissionMode: 'read-only' }],
      ['session.spawn_new', { ...canonicalSessionSpawnInput, permissionMode: 'read-only' }],
    ] as const) {
      await expect(executor.execute(actionId as any, input, agentContext)).resolves.toEqual({
        ok: false,
        errorCode: 'causal_permission_authority_invalid',
        error: 'Happier can’t tell whose request this turn answers, so it didn’t run this. Ask the person to send a message, then try again.',
      });
    }
    expect(sessionSendMessage).not.toHaveBeenCalled();
    expect(sessionPermissionModeSet).not.toHaveBeenCalled();
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it('does not apply agent causal authority to a present-user Session mutation', async () => {
    const sessionPermissionModeSet = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ sessionPermissionModeSet });

    await expect(executor.execute(
      'session.permission_mode.set' as any,
      { sessionId: 'target', permissionMode: 'yolo' },
      {
        surface: 'ui',
        authority: 'present_user',
        causalPermissionAuthority: {
          kind: 'admittedSessionInputV1',
          admittedPermissionCeiling: 'not-a-permission-mode',
        },
      },
    )).resolves.toEqual({ ok: true, result: { ok: true } });
    expect(sessionPermissionModeSet).toHaveBeenCalledWith({
      sessionId: 'target',
      permissionMode: 'yolo',
      context: expect.objectContaining({
        surface: 'ui',
        authority: 'present_user',
        causalPermissionAuthority: {
          kind: 'admittedSessionInputV1',
          admittedPermissionCeiling: 'not-a-permission-mode',
        },
      }),
    });
  });

  it('executes session.message.send via deps.sessionSendMessage (including optional overrides)', async () => {
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'input-1' }));
    const executor = createExecutor({ sessionSendMessage });
    const cancellation = new AbortController();

    const res = await executor.execute(
      'session.message.send' as any,
      {
        sessionId: 's1',
        message: 'Hello',
        permissionModeOverride: 'read_only',
        modelOverride: 'gpt-4o',
        providerConnectionId: 'pc_work',
        requestedAction: { v: 1, kind: 'send_now' },
        localId: 'caller-retained-1',
        reply: 'wait',
        timeoutSeconds: 42,
      },
      { surface: 'cli', defaultSessionId: null, actionRequestId: 'outer-request-identity', signal: cancellation.signal },
    );

    expect(res).toEqual({ ok: true, result: { status: 'accepted', localId: 'input-1' } });
    expect(sessionSendMessage).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 's1',
      message: 'Hello',
      permissionModeOverride: 'read_only',
      modelOverride: 'gpt-4o',
      providerConnectionId: 'pc_work',
      requestedAction: { v: 1, kind: 'send_now' },
      localId: 'caller-retained-1',
      reply: 'wait',
      timeoutSeconds: 42,
      signal: cancellation.signal,
    }));

    expect(await executor.execute('session.message.send', { sessionId: 's1', message: 'Hello', wait: true },
      { surface: 'cli', defaultSessionId: null })).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(sessionSendMessage).toHaveBeenCalledTimes(1);
  });

  it('records a new Session-Allow send once when the owner reuses the accepted input', async () => {
    const actionId = 'session.message.send';
    const sessionId = 's1';
    const rows: unknown[] = [];
    const acceptedLocalIds = new Set<string>();
    const executor = createExecutor({
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: {
        [actionId]: { approvalRequiredSurfaces: ['agent'] },
      } }),
      readSessionApprovalConsents: async () => ({ sessionId, rows: [
        { actionId, audience: 'agent', mode: 'allowed' },
      ] }),
      sessionSendMessage: async ({ localId }) => {
        if (!localId) throw new Error('Missing input identity');
        const status = acceptedLocalIds.has(localId) ? 'alreadyAccepted' : 'accepted';
        acceptedLocalIds.add(localId);
        return { status, localId };
      },
    });
    const input = { sessionId, message: 'Continue' };
    const caller = AgentStartSessionCallerV1Schema.parse({ kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 });
    const context: ActionExecutorContext = {
      surface: 'agent', authority: 'account_automation', runtimeAccountId: 'account', serverId: 'home',
      defaultSessionId: sessionId, actionCaller: caller, actionRequestId: 'message-one',
      agentStartContext: messageAgentStartContext(caller), callerPermissionMode: 'yolo',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' },
      sessionInputSource: { sourceSessionId: sessionId, sourceTurnId: 'turn-1', via: 'action' },
      sessionAllowedActionHistory: { sessionId, commit: async (_id, event) => { rows.push(event); } },
    };

    const first = await executor.execute(actionId, input, context);
    expect(first, JSON.stringify(first)).toMatchObject({ ok: true, allowedInSession: true, result: { status: 'accepted' } });
    await expect(executor.execute(actionId, input, context))
      .resolves.toMatchObject({ ok: true, allowedInSession: true, result: { status: 'alreadyAccepted' } });
    expect(rows).toEqual([expect.objectContaining({ actionId, outcome: 'done' })]);
  });

  it('reuses the Action request identity for generic Session send admission retries', async () => {
    for (const surface of ['ui', 'agent'] as const) {
      expect(listActionSpecsForCatalogSurface({ surface }).map(spec => spec.id)).toContain('session.message.send');
    }
    const acceptedLocalIds = new Set<string>();
    let acceptedTurns = 0;
    const sessionSendMessage = vi.fn(async (input: { localId?: string }) => {
      const localId = input.localId ?? `minted-${acceptedTurns + 1}`;
      if (acceptedLocalIds.has(localId)) return { status: 'alreadyAccepted' as const, localId };
      acceptedLocalIds.add(localId);
      acceptedTurns += 1;
      return { status: 'accepted' as const, localId };
    });
    const executor = createExecutor({ sessionSendMessage });
    const input = { sessionId: 's1', message: 'Retry-safe input' };

    await expect(executor.execute('session.message.send', input, {
      surface: 'ui', actionRequestId: 'send-request-1',
    })).resolves.toEqual({ ok: true, result: { status: 'accepted', localId: 'action-request:send-request-1' } });
    await expect(executor.execute('session.message.send', input, {
      surface: 'ui', actionRequestId: 'send-request-1',
    })).resolves.toEqual({ ok: true, result: { status: 'alreadyAccepted', localId: 'action-request:send-request-1' } });
    // The server's terminal-transcript branch rejoins by this same localId;
    // retry timing must not change the identity forwarded by this owner.
    await expect(executor.execute('session.message.send', input, {
      surface: 'ui', actionRequestId: 'send-request-1',
    })).resolves.toEqual({ ok: true, result: { status: 'alreadyAccepted', localId: 'action-request:send-request-1' } });
    await expect(executor.execute('session.message.send', input, {
      surface: 'ui', actionRequestId: 'send-request-2',
    })).resolves.toEqual({ ok: true, result: { status: 'accepted', localId: 'action-request:send-request-2' } });

    expect(acceptedTurns).toBe(2);
    expect(sessionSendMessage.mock.calls.map(([request]) => request.localId)).toEqual([
      'action-request:send-request-1',
      'action-request:send-request-1',
      'action-request:send-request-1',
      'action-request:send-request-2',
    ]);
  });

  it('defaults generic session.message.send to settings-aware steering intent', async () => {
    const sessionSendMessage = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ sessionSendMessage });

    await executor.execute(
      'session.message.send' as any,
      { sessionId: 's1', message: 'Continue' },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(sessionSendMessage).toHaveBeenCalledWith(expect.objectContaining({
      requestedAction: { v: 1, kind: 'steer_if_active' },
    }));
  });

  it('admits an existing Session handoff as idle-queued input at the Pending transport', async () => {
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'handoff-input' }));
    const executor = createExecutor({ sessionSendMessage });

    const result = await executor.execute('session.input.handoff', {
      v: 1,
      sessionChoice: { kind: 'existing', session: 's1' },
      delivery: 'send',
      input: { text: 'Review the selected finding' },
      idempotencyKey: 'brief-1',
    }, { surface: 'cli', authority: 'present_user', serverId: 'server-1', actionCaller: { kind: 'host' } });

    expect(result).toMatchObject({ ok: true, result: { kind: 'sendResult',
      result: { status: 'accepted', localId: 'handoff-input' } } });
    expect(sessionSendMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      sessionId: 's1', requestedAction: { v: 1, kind: 'enqueue' },
    }));
  });

  it('queues a plugin handoff on the exact Session without letting a direct plugin send choose delivery', async () => {
    const target = { serverId: 'server-1', sessionId: 'receiving-session' };
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'handoff-input' }));
    const executor = createExecutor({
      sessionSendMessage,
      resolveSessionReference: async () => ({ kind: 'unique', address: target }),
    });
    const context: ActionExecutorContext = {
      surface: 'plugin', serverId: target.serverId, defaultSessionId: 'ambient-session',
      expectedAccountId: 'requester', runtimeAccountId: 'requester',
      actionCaller: {
        kind: 'plugin', pluginId: 'acme.design', contributionLocalId: 'implement',
        occurrenceId: 'handoff-occurrence', sourceCustody: { kind: 'development', registeredRootId: 'plugin-root' },
      },
    };

    const message = 'Implement the reviewed selection';
    await expect(executor.execute('session.input.handoff', {
      v: 1,
      sessionChoice: { kind: 'existing', session: { selector: 'sessions', addresses: [target] } },
      delivery: 'send', input: { text: message }, idempotencyKey: 'implement-1',
    }, context)).resolves.toMatchObject({ ok: true, result: { kind: 'sendResult', session: target,
      result: { status: 'accepted', localId: 'handoff-input' } } });

    await expect(executor.execute('session.message.send', {
      sessionId: target.sessionId, message, idempotencyKey: 'direct-1', requestedAction: { v: 1, kind: 'enqueue' },
    }, context)).resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(sessionSendMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ...target, message, idempotencyKey: 'implement-1', requestedAction: { v: 1, kind: 'enqueue' },
      context: expect.objectContaining({ expectedAccountId: 'requester', runtimeAccountId: 'requester' }),
    }));
  });

  it.each([
    {
      launch: { kind: 'agent_team_create', teamId: 'reviewers', description: 'Review the current change.' },
      displayText: 'Create team reviewers',
      message: 'Create team reviewers\n\nReview the current change.',
    },
    {
      launch: { kind: 'agent_team_member_create', teamId: 'reviewers', memberLabel: 'Ada',
        instructions: 'Check the migration.', runInBackground: true },
      displayText: 'Launch teammate Ada · reviewers',
      message: 'Launch teammate Ada · reviewers\n\nRun in background: yes\n\nCheck the migration.',
    },
  ] as const)('sends the authored $launch.kind request with a short Session label', async ({ launch, displayText, message }) => {
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted', localId: 'plugin-input-v1:launch' }));
    const executor = createExecutor({ sessionSendMessage });
    const actionCaller = {
      kind: 'plugin' as const,
      pluginId: 'acme.agent',
      contributionLocalId: 'launch-teammate',
    };

    const result = await executor.execute(
      'session.message.send' as any,
      {
        sessionId: 's1',
        kind: 'sessionSubagentLaunch',
        launch,
        idempotencyKey: 'launch-reviewers',
      },
      { surface: 'plugin', actionCaller },
    );

    expect(result).toEqual({
      ok: true,
      result: { status: 'accepted', localId: 'plugin-input-v1:launch' },
    });

    expect(sessionSendMessage).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 's1',
      message,
      displayText,
      messageMeta: { happier: { kind: 'subagent_launch.v1', payload: launch } },
      requestedAction: { v: 1, kind: 'send_now' },
      actionCaller,
    }));
  });

  it.each([
    { command: { kind: 'agent_team_delete', teamId: 'reviewers' }, text: 'Delete team reviewers' },
    {
      command: { kind: 'agent_team_member_delete', teamId: 'reviewers', memberId: 'worker-1', memberLabel: 'Ada' },
      text: 'Shutdown teammate Ada · reviewers',
    },
  ] as const)('delivers subagent-command $command.kind through the same host and plugin Session input owner', async ({ command, text }) => {
    for (const context of [
      { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } },
      { surface: 'plugin' as const, actionCaller: { kind: 'plugin' as const, pluginId: 'acme.agent', contributionLocalId: 'shutdown' } },
    ]) {
      // The Session transport is the genuine boundary; encoding and admission remain real.
      const deliveries: unknown[] = [];
      const executor = createExecutor({ sessionSendMessage: async input => {
        deliveries.push(input);
        return { status: 'accepted', localId: 'command-input' };
      } });
      expect(await executor.execute('session.message.send', {
        sessionId: 's1', kind: 'sessionSubagentCommand', command, idempotencyKey: 'shutdown-reviewers',
      }, context)).toEqual({ ok: true, result: { status: 'accepted', localId: 'command-input' } });
      expect(deliveries).toEqual([expect.objectContaining({
        sessionId: 's1', message: text, displayText: text,
        messageMeta: { happier: { kind: 'subagent_command.v1', payload: command } },
        requestedAction: { v: 1, kind: 'send_now' },
        idempotencyKey: 'shutdown-reviewers', actionCaller: context.actionCaller,
      })]);
    }
  });

  it('forwards host-stamped plugin caller and bounded source intent without accepting caller identity fields', async () => {
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted', localId: 'plugin-input-v1:test' }));
    const executor = createExecutor({ sessionSendMessage });
    const actionCaller = {
      kind: 'plugin' as const,
      pluginId: 'acme.channels',
      contributionLocalId: 'inbound',
    };

    const res = await executor.execute(
      'session.message.send' as any,
      {
        sessionId: 's1',
        message: 'Hello',
        idempotencyKey: 'message-42',
        source: {
          sourceRef: 'channel-7',
          sourceRevisionOrEpoch: 'message-42',
          remoteApprovalMaxScope: 'request',
          requestedPermissionCeiling: 'read-only',
          externalActor: { kind: 'human', displayNameSnapshot: 'Ada' },
          contentProvenance: 'forwarded',
        },
      },
      { surface: 'plugin', actionCaller },
    );

    expect(res).toEqual({
      ok: true,
      result: { status: 'accepted', localId: 'plugin-input-v1:test' },
    });
    expect(sessionSendMessage).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 's1',
      actionCaller,
      callerSurface: 'plugin',
      idempotencyKey: 'message-42',
      source: {
        sourceRef: 'channel-7',
        sourceRevisionOrEpoch: 'message-42',
        remoteApprovalMaxScope: 'request',
        requestedPermissionCeiling: 'read-only',
        externalActor: { kind: 'human', displayNameSnapshot: 'Ada' },
        contentProvenance: 'forwarded',
      },
    }));
  });

  it('routes Session permission intent from a host-stamped plugin caller and the present-user CLI', async () => {
    const sessionPermissionModeSet = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ sessionPermissionModeSet });

    await expect(executor.execute(
      'session.permission_mode.set',
      { sessionId: 'target', permissionMode: 'read-only' },
      {
        surface: 'plugin',
        actionCaller: { kind: 'plugin', pluginId: 'acme.channels', contributionLocalId: 'inbound' },
      },
    )).resolves.toEqual({ ok: true, result: { ok: true } });
    expect(sessionPermissionModeSet).toHaveBeenCalledWith({
      sessionId: 'target', permissionMode: 'read-only', context: expect.objectContaining({
        surface: 'plugin', actionCaller: { kind: 'plugin', pluginId: 'acme.channels', contributionLocalId: 'inbound' },
      }),
    });

    await expect(executor.execute(
      'session.permission_mode.set',
      { sessionId: 'target', permissionMode: 'read-only' },
      { surface: 'cli', authority: 'present_user' },
    )).resolves.toEqual({ ok: true, result: { ok: true } });
    expect(sessionPermissionModeSet).toHaveBeenLastCalledWith({
      sessionId: 'target', permissionMode: 'read-only', context: expect.objectContaining({ surface: 'cli', authority: 'present_user' }),
    });
  });

  it('refuses mediated source authority from a non-plugin caller instead of dropping it', async () => {
    const sessionSendMessage = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ sessionSendMessage });
    const source = {
      sourceRef: 'channel-7',
      sourceRevisionOrEpoch: 'message-42',
      remoteApprovalMaxScope: 'session',
      requestedPermissionCeiling: 'yolo',
    } as const;

    await expect(executor.execute(
      'session.message.send' as any,
      { sessionId: 'target', message: 'Continue', source },
      {
        surface: 'agent',
        defaultSessionId: 'caller',
        agentStartContext: messageAgentStartContext({ kind: 'session', sessionId: 'caller', starterDepth: 0, turnDepth: 0 }),
        callerPermissionMode: 'yolo',
        causalPermissionAuthority: {
          kind: 'admittedSessionInputV1',
          admittedPermissionCeiling: 'read-only',
        },
        sessionInputSource: {
          sourceSessionId: 'caller',
          sourceTurnId: 'turn-1',
          via: 'action',
        },
      },
    )).resolves.toMatchObject({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });

    await expect(executor.execute(
      'session.message.send' as any,
      { sessionId: 'target', message: 'Continue', source },
      { surface: 'cli' },
    )).resolves.toMatchObject({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });

    expect(sessionSendMessage).not.toHaveBeenCalled();
  });

  it('forwards declared attachment drafts only for a plugin caller', async () => {
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted', localId: 'plugin-input-v1:test' }));
    const executor = createExecutor({ sessionSendMessage });
    const actionCaller = {
      kind: 'plugin' as const,
      pluginId: 'happier.triage',
      contributionLocalId: 'entries',
    };
    const attachments = [{
      attachmentLocalId: 'entry',
      value: {
        key: 'github:pull:42',
        value: { sourceId: 'github', entryId: '42' },
        presentation: { label: 'PR #42' },
      },
    }];

    await executor.execute(
      'session.message.send' as any,
      { sessionId: 's1', message: 'Fix it', idempotencyKey: 'message-42', attachments },
      { surface: 'plugin', actionCaller },
    );
    expect(sessionSendMessage).toHaveBeenCalledWith(expect.objectContaining({
      actionCaller,
      attachments,
    }));

    // Only a plugin caller has a declared attachment the host can qualify. A
    // generic caller supplying the field is refused rather than silently
    // dropped, so a mis-routed send never sends its text with no context.
    sessionSendMessage.mockClear();
    await expect(executor.execute(
      'session.message.send' as any,
      { sessionId: 's1', message: 'Fix it', attachments },
      { surface: 'cli', defaultSessionId: null },
    )).resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' });
    expect(sessionSendMessage).not.toHaveBeenCalled();
  });

  it('never lets a plugin caller retain its own durable input identity', async () => {
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted', localId: 'plugin-input-v1:test' }));
    const executor = createExecutor({ sessionSendMessage });
    const actionCaller = {
      kind: 'plugin' as const,
      pluginId: 'acme.channels',
      contributionLocalId: 'inbound',
    };

    // The strict plugin surface binding refuses the field outright.
    await expect(executor.execute(
      'session.message.send' as any,
      { sessionId: 's1', message: 'Hello', idempotencyKey: 'message-42', localId: 'forged-1' },
      { surface: 'plugin', actionCaller },
    )).resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' });
    expect(sessionSendMessage).not.toHaveBeenCalled();

    // A plugin caller reaching the generic input schema through another surface
    // still gets a host-derived identity: its localId is dropped, not forwarded.
    await executor.execute(
      'session.message.send' as any,
      { sessionId: 's1', message: 'Hello', idempotencyKey: 'message-42', localId: 'forged-1' },
      { surface: 'agent', actionCaller, agentStartContext: messageAgentStartContext({ kind: 'originless', runId: 'plugin-input', runDepth: 0 }) },
    );
    expect(sessionSendMessage).toHaveBeenCalledTimes(1);
    expect(sessionSendMessage.mock.calls[0]?.[0]).not.toHaveProperty('localId');
  });

  it('refuses a Provider connection selection that carries no model instead of discarding it', async () => {
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted', localId: 'local-1' }));
    const executor = createExecutor({ sessionSendMessage });

    // `null` is the explicit Agent-native source. A connection is only ever
    // applied together with the model it sources, so without a model id the
    // send path has nothing to apply it to and would drop it silently.
    await expect(executor.execute(
      'session.message.send' as any,
      { sessionId: 's1', message: 'Hello', providerConnectionId: null },
      { surface: 'cli', defaultSessionId: null },
    )).resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' });
    expect(sessionSendMessage).not.toHaveBeenCalled();

    // The same native source with a model id — concrete or the reset sentinel
    // — is still accepted and still reaches the send path.
    await executor.execute(
      'session.message.send' as any,
      { sessionId: 's1', message: 'Hello', providerConnectionId: null, modelOverride: 'sonnet' },
      { surface: 'cli', defaultSessionId: null },
    );
    await executor.execute(
      'session.message.send' as any,
      { sessionId: 's1', message: 'Hello', providerConnectionId: null, modelOverride: null },
      { surface: 'cli', defaultSessionId: null },
    );
    expect(sessionSendMessage).toHaveBeenCalledTimes(2);
    expect(sessionSendMessage.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
      providerConnectionId: null,
      modelOverride: 'sonnet',
    }));
    expect(sessionSendMessage.mock.calls[1]?.[0]).toEqual(expect.objectContaining({
      providerConnectionId: null,
      modelOverride: null,
    }));
  });

  it('rejects plugin Session permission overrides before admission can persist them', async () => {
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted', localId: 'unexpected' }));
    const executor = createExecutor({ sessionSendMessage });

    await expect(executor.execute(
      'session.message.send',
      {
        sessionId: 's1',
        message: 'Forward this',
        idempotencyKey: 'message-42',
        permissionModeOverride: 'yolo',
      },
      {
        surface: 'plugin',
        actionCaller: {
          kind: 'plugin',
          pluginId: 'acme.channels',
          contributionLocalId: 'inbound',
        },
      },
    )).resolves.toMatchObject({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });
    expect(sessionSendMessage).not.toHaveBeenCalled();
  });

  it.each([false, true])('projects a thrown plugin Session admission dispatch into a strict outcome-unknown result (cancelled: %s)', async cancelled => {
    const controller = new AbortController();
    const sessionSendMessage = vi.fn(async () => {
      if (cancelled) {
        controller.abort(new Error('Session admission response channel closed after dispatch'));
        controller.signal.throwIfAborted();
      }
      throw new Error('Session admission response channel closed after dispatch');
    });
    const executor = createExecutor({ sessionSendMessage });

    await expect(executor.execute(
      'session.message.send',
      {
        sessionId: 's1',
        message: 'Hello',
        idempotencyKey: 'message-42',
      },
      {
        surface: 'plugin',
        signal: controller.signal,
        actionCaller: {
          kind: 'plugin',
          pluginId: 'acme.channels',
          contributionLocalId: 'inbound',
        },
      },
    )).resolves.toEqual({
      ok: true,
      result: {
        status: 'outcomeUnknown',
        localId: 'plugin-input-v1:39j_qcTWrVcq__rGFFM0w0Qlbv2PLRf6Iq32ot1bYcY',
        code: 'session_input_action_execution_failed',
      },
    });
    expect(sessionSendMessage).toHaveBeenCalledOnce();
  });

  it('fails a deferred plugin Session message without a complete durable origin before dispatch', async () => {
    const approvalsCreate = vi.fn(async () => {
      throw new Error('Approval store unavailable');
    });
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted', localId: 'unexpected' }));
    const executor = createExecutor({
      approvalsCreate,
      sessionSendMessage,
      readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: { 'session.message.send': { approvalRequiredSurfaces: [context.surface] } } }),
    });

    const result = await executor.execute(
      'session.message.send',
      {
        sessionId: 's1',
        message: 'Hello',
        idempotencyKey: 'message-42',
      },
      {
        surface: 'plugin',
        serverId: 'server-1',
        actionRequestId: 'action-request-1',
        actionCaller: {
          kind: 'plugin',
          pluginId: 'acme.channels',
          contributionLocalId: 'inbound',
        },
      },
    );

    expect(result).toMatchObject({ ok: false, errorCode: 'approval_origin_unavailable' });
    expect(result).not.toHaveProperty('result');
    expect(approvalsCreate).not.toHaveBeenCalled();
    expect(sessionSendMessage).not.toHaveBeenCalled();
  });

  it('rejects plugin message sends without attributable contribution idempotency', async () => {
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted', localId: 'unexpected' }));
    const executor = createExecutor({ sessionSendMessage });

    await expect(executor.execute(
      'session.message.send' as any,
      { sessionId: 's1', message: 'Hello' },
      {
        surface: 'plugin',
        actionCaller: { kind: 'plugin', pluginId: 'acme.channels' },
      },
    )).resolves.toMatchObject({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });
    expect(sessionSendMessage).not.toHaveBeenCalled();
  });

  it('keeps an agent message override implicit while forwarding its causal permission authority', async () => {
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'input-1' }));
    const executor = createExecutor({ sessionSendMessage });

    const res = await executor.execute(
      'session.message.send' as any,
      {
        sessionId: 'higher-privilege-session',
        message: 'Continue',
      },
      {
        surface: 'agent',
        defaultSessionId: 'caller',
        agentStartContext: messageAgentStartContext({ kind: 'session', sessionId: 'caller', starterDepth: 0, turnDepth: 0 }),
        callerPermissionMode: 'read-only',
        causalPermissionAuthority: {
          kind: 'admittedSessionInputV1',
          admittedPermissionCeiling: 'read-only',
        },
        sessionInputSource: {
          sourceSessionId: 'caller',
          sourceTurnId: 'turn-1',
          via: 'action',
        },
      },
    );

    expect(res).toEqual({ ok: true, result: { status: 'accepted', localId: 'input-1' } });
    expect(sessionSendMessage).toHaveBeenCalledWith(expect.objectContaining({
      callerSurface: 'agent',
      sessionInputSource: expect.objectContaining({
        causalPermissionAuthority: expect.objectContaining({
          admittedPermissionCeiling: 'read-only',
        }),
      }),
    }));
    expect(sessionSendMessage.mock.calls[0]?.[0]).not.toHaveProperty('permissionModeOverride');
  });

  it('rejects provider identity without a concrete model override', async () => {
    const sessionSendMessage = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ sessionSendMessage });

    const res = await executor.execute(
      'session.message.send' as any,
      {
        sessionId: 's1',
        message: 'Hello',
        providerConnectionId: 'pc_work',
      },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(res).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(sessionSendMessage).not.toHaveBeenCalled();
  });

  it('preserves message from session.message.send failure envelopes', async () => {
    const sessionSendMessage = vi.fn(async () => ({
      ok: false,
      errorCode: 'session_inactive',
      error: 'session_inactive',
      message: 'Session is inactive. Resume it before sending a message.',
    }));
    const executor = createExecutor({ sessionSendMessage });

    const res = await executor.execute(
      'session.message.send' as any,
      { sessionId: 's1', message: 'Hello' },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(res).toEqual({
      ok: false,
      errorCode: 'session_inactive',
      error: 'Session is inactive. Resume it before sending a message.',
    });
  });

  it('compacts the contextual Session through the live control without rewriting admission outcomes or instructions', async () => {
    const id = ActionIdSchema.parse('session.compact');
    const effects: unknown[] = [];
    let status: 'admitted' | 'already_pending' | 'unsupported' = 'admitted';
    const executor = createExecutor({
      sessionCompact: async input => { effects.push(input); return { status }; },
      resolveServerIdForSessionId: () => 'home-a',
    });
    for (status of ['admitted', 'already_pending', 'unsupported'] as const) {
      expect(await executor.execute(id, { instructions: 'Keep the API decision' },
        { surface: 'agent', defaultSessionId: 's1' })).toEqual({ ok: true, result: { status } });
    }
    expect(effects).toEqual(Array.from({ length: 3 }, () => ({ sessionId: 's1', serverId: 'home-a',
      instructions: 'Keep the API decision', context: expect.objectContaining({ surface: 'agent' }) })));
    expect(await executor.execute(id, {}, { surface: 'cli' }))
      .toMatchObject({ ok: false, errorCode: 'session_not_selected' });
    expect(getActionSpec(id).inputSchema.safeParse({ sessionId: 's1', authority: 'present_user' }).success).toBe(false);
  });

  it('asks for other or unproven compact targets while preserving own-session and saved policy defaults', async () => {
    const id = ActionIdSchema.parse('session.compact');
    const effects: string[] = [];
    const executor = createExecutor({
      sessionCompact: async ({ sessionId }) => { effects.push(sessionId); return { status: 'admitted' }; },
    });
    const own = { surface: 'agent', defaultSessionId: ' focused-other ',
      actionCaller: { kind: 'session', sessionId: ' own ', starterDepth: 0, turnDepth: 0 } } as const;
    for (const input of [{}, { sessionId: 'own' }]) {
      expect(await executor.execute(id, input, own)).toEqual({ ok: true, result: { status: 'admitted' } });
    }
    for (const context of [own, { surface: 'agent' as const }, { surface: 'mcp' as const, defaultSessionId: 'other' }]) {
      expect(await executor.execute(id, { sessionId: 'other' }, context))
        .toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
    }
    const requireOwn = normalizeActionsSettingsV1({ v: 1, actions: { [id]: { approvalRequiredSurfaces: ['agent'] } } });
    expect(await executor.execute(id, {}, { ...own, actionsSettings: requireOwn }))
      .toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
    const deny = normalizeActionsSettingsV1({ v: 1, actions: { [id]: { disabledSurfaces: ['agent', 'mcp'] } } });
    for (const surface of ['agent', 'mcp'] as const) {
      expect(await executor.execute(id, { sessionId: 'own' }, { ...own, surface, actionsSettings: deny }))
        .toMatchObject({ ok: false, errorCode: 'action_disabled' });
    }
    expect(await executor.execute(id, { sessionId: 'other' }, { surface: 'mcp', defaultSessionId: 'own', sessionListAccess: 'current_session' }))
      .toMatchObject({ ok: false, errorCode: 'unsupported_action', details: { cause: 'current_session_only' } });
    const allowOthers = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [id]: ['agent', 'mcp'] } });
    for (const surface of ['agent', 'mcp'] as const) {
      expect(await executor.execute(id, { sessionId: 'other' }, { ...own, surface,
        actionCaller: undefined, actionsSettings: allowOthers })).toMatchObject({ ok: true, result: { status: 'admitted' } });
    }
    for (const surface of ['ui', 'cli', 'voice'] as const) {
      expect(await executor.execute(id, { sessionId: 'other' }, { surface }))
        .toMatchObject({ ok: true, result: { status: 'admitted' } });
    }
    expect(effects).toEqual(['own', 'own', 'other', 'other', 'other', 'other', 'other']);
    expect(resolveSocketRpcSessionAuthorization('s1:session-compact')).toMatchObject({
      authority: 'submitAgentInput', actionId: id, routeToSessionOwnerDaemon: true,
    });
  });

  it('cancels only the current turn through the scoped abort boundary on every requesting surface', async () => {
    const id = ActionIdSchema.parse('session.turn.cancel');
    const spec = getActionSpec(id);
    expect(spec.surfaces).toMatchObject({ ui: true, agent: true, mcp: true, cli: true, rpc: true });
    expect(spec.requiredAuthority).toBe('account_automation');
    const effects: unknown[] = [];
    const executor = createExecutor({
      sessionTurnCancel: async input => { effects.push(input); return { requested: true }; },
      sessionStop: async () => { throw new Error('Turn cancellation must not stop the session process'); },
      resolveServerIdForSessionId: () => 'home-a',
    });
    for (const surface of ['ui', 'agent', 'mcp', 'cli'] as const) {
      expect(await executor.execute(id, { sessionId: 's1' }, { surface, defaultSessionId: 's1' }))
        .toMatchObject({ ok: true, result: { requested: true } });
    }
    expect(effects).toEqual(['ui', 'agent', 'mcp', 'cli'].map(surface => ({
      sessionId: 's1', serverId: 'home-a', context: expect.objectContaining({ surface }),
    })));
    expect(spec.inputSchema.safeParse({ sessionId: 's1', permissionDecision: 'approved' }).success).toBe(false);
    expect(await createExecutor({ }).execute(id, { sessionId: 's1' }, { surface: 'cli' }))
      .toMatchObject({ ok: false, errorCode: 'unsupported_action' });
  });

  it('lets an Account-backed Agent cancel a non-led turn and preserves the restricted host scope', async () => {
    const caller = AgentStartSessionCallerV1Schema.parse({ kind: 'session', sessionId: 'parent', starterDepth: 0, turnDepth: 0 });
    const context: ActionExecutorContext = {
      surface: 'agent', defaultSessionId: 'parent', serverId: 'home-a',
      authority: 'account_automation', actionCaller: caller,
      agentStartContext: { caller, baseline: { machineId: 'machine', directory: '/repo' }, roles: {},
        ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'default' },
    };
    const cancelled: string[] = [];
    const executor = createExecutor({
      sessionRead: async ({ sessionIds, underSessionId }) =>
        createSessionMembershipReadFixture(sessionIds, underSessionId === 'parent' ? ['child'] : []),
      sessionTurnCancel: async ({ sessionId }) => { cancelled.push(sessionId); return { requested: true }; },
    });

    await expect(executor.execute('session.turn.cancel', { sessionId: 'parent' }, context))
      .resolves.toMatchObject({ ok: true, result: { requested: true } });
    await expect.soft(executor.execute('session.turn.cancel', { sessionId: 'child' }, context))
      .resolves.toMatchObject({ ok: true, result: { requested: true } });
    await expect.soft(executor.execute('session.turn.cancel', { sessionId: 'unrelated' }, context))
      .resolves.toMatchObject({ ok: true, result: { requested: true } });
    await expect(executor.execute('session.turn.cancel', { sessionId: 'child' }, { ...context, sessionListAccess: 'current_session' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'unsupported_action', details: { cause: 'current_session_only' } });
    expect(cancelled).toEqual(['parent', 'child', 'unrelated']);
  });

  it.each([
    [{ sessionId: 'child', intent: 'resume' }, true],
    [{ sessionId: 'child', intent: 'resume', presentation: 'main' }, false],
    [{ sessionId: 'child', intent: 'resume', tabId: 'tab-1' }, false],
    [{ sessionId: 'child', intent: 'resume', destination: { kind: 'files' } }, false],
    [{ sessionId: 'child' }, false],
  ] as const)('places, admits and routes a Resume by one headless definition (%o)', (input, headless) => {
    expect(getActionSpec('session.open').executionPlacementForInput?.(input, undefined, 'ui')).toBe(headless ? 'session' : 'client');
    expect(isHeadlessSessionResumeInputV1('session.open', input)).toBe(headless);
  });

  it('gives a headless Resume of any own Session the admitted caller facts', async () => {
    const caller = AgentStartSessionCallerV1Schema.parse({ kind: 'session', sessionId: 'parent', starterDepth: 0, turnDepth: 0 });
    const context: ActionExecutorContext = {
      surface: 'agent', defaultSessionId: 'parent', serverId: 'home-a',
      authority: 'account_automation', actionCaller: caller,
    };
    const sessionOpen = vi.fn(async () => ({ ok: true, status: 'opened' }));
    const executor = createExecutor({
      sessionOpen,
      resolveAgentStartContext: async () => ({ caller, baseline: { machineId: 'machine', directory: '/repo' }, roles: {},
        ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'default' }),
      // 'child' is managed by 'parent'; nobody manages 'peer'.
      sessionRead: async ({ sessionIds, underSessionId }) => createSessionMembershipReadFixture(sessionIds,
        underSessionId === undefined ? ['child', 'peer'] : ['child']),
    });

    for (const sessionId of ['child', 'peer']) {
      await expect(executor.execute('session.open', { sessionId, intent: 'resume' }, context)).resolves.toMatchObject({ ok: true });
      // The native Resume owner recognises the calling Agent from these admitted facts, never from input.
      expect(sessionOpen).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId, intent: 'resume' }),
        expect.objectContaining({ agentStartContext: expect.objectContaining({ caller: expect.objectContaining({ sessionId: 'parent' }) }) }));
    }
    // A host that declares only its led Sessions keeps that limit.
    const restricted = { ...context, sessionListAccess: 'led_subtree' as const };
    await expect(executor.execute('session.open', { sessionId: 'child', intent: 'resume' }, restricted)).resolves.toMatchObject({ ok: true });
    await expect(executor.execute('session.open', { sessionId: 'peer', intent: 'resume' }, restricted))
      .resolves.toMatchObject({ ok: false, details: { cause: 'target_outside_led_subtree' } });
    expect(sessionOpen).toHaveBeenCalledTimes(3);
  });

  it.each([undefined, 'explicit_stop', 'lifecycle_control'] as const)('classifies session.stop intent at its public front door (%s)', async stopIntent => {
    const sessionStop = vi.fn(async () => ({ ok: true, stopped: true }));
    const executor = createExecutor({
      sessionStop,
      resolveServerIdForSessionId: (sessionId) => sessionId === 's1' ? 'server-a' : null,
    });

    const res = await executor.execute(
      'session.stop',
      { sessionId: 's1', ...(stopIntent ? { stopIntent } : {}) },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(res).toEqual({ ok: true, result: { ok: true, stopped: true } });
    expect(sessionStop).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', serverId: 'server-a', stopIntent: stopIntent ?? 'explicit_stop' }));
    expect(await executor.execute('session.stop', { sessionId: 's1', serverId: 'server-b',
      ...(stopIntent ? { stopIntent } : {}) }, { surface: 'cli' })).toEqual({ ok: true, result: { ok: true, stopped: true } });
    expect(sessionStop).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: 's1', serverId: 'server-b',
      stopIntent: stopIntent ?? 'explicit_stop' }));
    expect(await executor.execute('session.stop', { sessionId: 's1', serverId: 'server-b' },
      { surface: 'cli', serverId: 'server-a' })).toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
    expect(sessionStop).toHaveBeenCalledTimes(2);
    expect(getActionSpec('session.stop').inputSchema.safeParse({ sessionId: 's1', stopIntent: 'resource' }).success).toBe(false);
    expect(getActionSpec('session.stop').inputSchema.safeParse({ sessionId: 's1', entryPoint: 'resource' }).success).toBe(false);
  });

  it('uses the direct Session stop decision for a person-started Workflow', async () => {
    const effects: string[] = [];
    const executor = createExecutor({
      readActionsSettings: () => normalizeActionsSettingsV1({ v: 1, actions: {
        'session.stop': { disabledSurfaces: ['agent'] },
      } }),
      sessionStop: async ({ sessionId, context }) => {
        if (sessionId === 'shared-view') return { ok: false, errorCode: 'forbidden', error: 'forbidden' };
        if (sessionId !== 'owned-other' || context?.runtimeAccountId !== 'starter-account') {
          return { ok: false, errorCode: 'session_not_found', error: 'session_not_found' };
        }
        effects.push(sessionId);
        return { ok: true, stopped: true };
      },
      sessionActivityGet: async ({ sessionId }) => ({ sessionId, view: 'recap', status: 'empty', recap: null }),
      sessionSendMessage: async () => ({ status: 'accepted', localId: 'workflow-input' }),
    });
    const direct = { surface: 'cli', serverId: 'home', defaultSessionId: 'origin', runtimeAccountId: 'starter-account' } as const;
    const workflow = { ...direct, surface: 'agent', authority: 'account_automation',
      agentStartContext: messageAgentStartContext({ kind: 'originless', runId: 'run', runDepth: 0, runOriginSessionId: 'origin' }),
      actionCaller: { kind: 'workflowRun', runId: 'run', authorization: {
        principal: { kind: 'host' }, admittedPermissionCeiling: 'default',
      }, authenticatedStarterV1: { requestRef: 'start-request', requester: { serverId: 'home', accountId: 'starter-account' } },
      authenticatedStarterPolicySurface: 'cli' },
      workflowSessionInput: { purpose: 'invocation', runId: 'run', invocationRecordId: 'leaf' } } as const;

    const allowed = await executor.execute('session.stop', { sessionId: 'owned-other' }, direct);
    expect(allowed).toMatchObject({ ok: true, result: { stopped: true } });
    const refused = await executor.execute('session.stop', { sessionId: 'foreign-private' }, direct);
    expect(refused).toMatchObject({ ok: false, errorCode: 'session_not_found' });

    await expect.soft(executor.execute('session.stop', { sessionId: 'owned-other' }, workflow)).resolves.toEqual(allowed);
    await expect.soft(executor.execute('session.stop', { sessionId: 'foreign-private' }, workflow)).resolves.toEqual(refused);
    await expect(executor.execute('session.stop', { sessionId: 'shared-view' }, workflow))
      .resolves.toMatchObject({ ok: false, errorCode: 'forbidden' });
    await expect(executor.execute('session.activity.get', { sessionId: 'shared-view', view: 'recap' }, workflow))
      .resolves.toMatchObject({ ok: true, result: { sessionId: 'shared-view' } });
    await expect(executor.execute('session.message.send', { sessionId: 'owned-other', message: 'Proceed.' }, workflow))
      .resolves.toMatchObject({ ok: true, result: { status: 'accepted' } });
    await expect(executor.execute('session.stop', { sessionId: 'owned-other' }, { ...workflow, runtimeAccountId: 'guest' }))
      .resolves.toEqual(refused);
    const agent = { kind: 'session', sessionId: 'origin', starterDepth: 0, turnDepth: 0 } as const;
    const directAgent = await executor.execute('session.stop', { sessionId: 'owned-other' }, {
      ...workflow, actionCaller: agent,
    });
    expect(directAgent).toMatchObject({ ok: false, errorCode: 'action_disabled' });
    await expect(executor.execute('session.stop', { sessionId: 'owned-other' }, { ...workflow,
      actionCaller: { kind: 'workflowRun', runId: 'agent-run', authorization: {
        principal: { kind: 'session', sessionId: 'origin' }, admittedPermissionCeiling: 'default',
      } },
    })).resolves.toEqual(directAgent);
    expect(effects).toEqual(['owned-other', 'owned-other']);
  });

  it('keeps the Workflow’s Agent-starter scope when it has a different origin', async () => {
    const { buildSessionStopHoldV1 } = await import('../sessions/metadata/sessionExplicitStopV1.js');
    const caller = AgentStartSessionCallerV1Schema.parse({ kind: 'session', sessionId: 'parent', starterDepth: 0, turnDepth: 0 });
    const direct: ActionExecutorContext = { surface: 'agent', defaultSessionId: 'parent', actionCaller: caller,
      authority: 'account_automation', serverId: 'home' };
    const executor = createExecutor({
      resolveAgentStartContext: async () => ({ caller, baseline: { machineId: 'machine', directory: '/repo' },
        roles: {}, ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'default' }),
      sessionRead: async ({ sessionIds, underSessionId }) =>
        createSessionMembershipReadFixture(sessionIds, underSessionId === 'parent' ? ['child'] : []),
      sessionTurnCancel: async () => ({ requested: true }),
      sessionStop: async ({ sessionId, stopIntent, context }) => {
        const hold = buildSessionStopHoldV1({ rawSession: { id: sessionId }, actionContext: context,
          stopIntent, requestId: 'stop', requestedAtMs: 1 });
        if (hold.kind === 'refused') return { ok: false, errorCode: 'unsupported_action', error: hold.reason };
        return { ok: true, stopped: true, hold };
      },
    });
    const workflow: ActionExecutorContext = { ...direct, defaultSessionId: 'other-origin',
      actionCaller: { kind: 'workflowRun', runId: 'run', authorization: {
        principal: { kind: 'session', sessionId: 'parent' }, admittedPermissionCeiling: 'default',
      } } };
    for (const sessionId of ['parent', 'child', 'other-origin']) {
      await expect(executor.execute('session.turn.cancel', { sessionId }, direct))
        .resolves.toMatchObject({ ok: true, result: { requested: true } });
      await expect(executor.execute('session.turn.cancel', { sessionId }, workflow)).resolves.toMatchObject(sessionId === 'other-origin'
        ? { ok: false, details: { cause: 'target_outside_led_subtree' } }
        : { ok: true, result: { requested: true } });
    }
    const own = await executor.execute('session.stop', { sessionId: 'parent' }, direct);
    expect(own).toMatchObject({ ok: false, error: 'self_stop_forbidden' });
    await expect.soft(executor.execute('session.stop', { sessionId: 'parent' }, workflow)).resolves.toEqual(own);
    const managed = await executor.execute('session.stop', { sessionId: 'child' }, direct);
    expect(managed).toMatchObject({ ok: true, result: { stopped: true, hold: { kind: 'hold', stop: { managerSessionId: 'parent' } } } });
    await expect.soft(executor.execute('session.stop', { sessionId: 'child' }, workflow)).resolves.toEqual(managed);
    // The person's own Session that this Agent didn't start: its Stop needs no led subtree, a Workflow it starts keeps it.
    await expect.soft(executor.execute('session.stop', { sessionId: 'other-origin' }, direct)).resolves.toEqual(managed);
    await expect.soft(executor.execute('session.stop', { sessionId: 'other-origin' }, workflow))
      .resolves.toMatchObject({ ok: false, details: { cause: 'target_outside_led_subtree' } });
  });

  it('preserves structured session.stop outcomes as top-level action success', async () => {
    const dependencyResult = {
      ok: true as const,
      sessionId: 's1',
      stopped: false as const,
      stopOutcome: {
        status: 'stopped_cleanup_incomplete' as const,
        reason: 'terminal_attachment_descriptor_retirement_failed' as const,
      },
    };
    const sessionStop = vi.fn(async () => dependencyResult);
    const executor = createExecutor({ sessionStop });

    const result = await executor.execute(
      'session.stop' as any,
      { sessionId: 's1' },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(result).toEqual({ ok: true, result: dependencyResult });
  });

  it('executes session.terminalComposer.clear via deps.sessionTerminalComposerClear', async () => {
    const sessionTerminalComposerClear = vi.fn(async () => ({
      ok: true,
      status: 'cleared',
      sessionId: 's1',
    }));
    const executor = createExecutor({
      readActionsSettings: context => context.actionsSettings ?? ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'session.terminalComposer.clear': [context.surface] } }),

      sessionTerminalComposerClear,
      resolveServerIdForSessionId: (sessionId) => sessionId === 's1' ? 'server-a' : null,
    } as Partial<ActionExecutorDeps>);

    const res = await executor.execute(
      'session.terminalComposer.clear' as any,
      { sessionId: 's1', expectedStateAtMs: 42 },
      { surface: 'ui', defaultSessionId: null, serverId: 'server-b' },
    );

    expect(res).toEqual({
      ok: true,
      result: {
        ok: true,
        status: 'cleared',
        sessionId: 's1',
      },
    });
    expect(sessionTerminalComposerClear).toHaveBeenCalledWith({
      sessionId: 's1',
      expectedStateAtMs: 42,
      serverId: 'server-b',
    });
  });

  it('executes session.pendingInput.interruptAndRun against the exact context Home', async () => {
    const sessionPendingInputInterruptAndRun = vi.fn(async () => ({
      ok: true as const,
      status: 'interrupted' as const,
      sessionId: 's1',
      localId: 'pending-b',
    }));
    const executor = createExecutor({
      readActionsSettings: context => context.actionsSettings ?? ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'session.pendingInput.interruptAndRun': [context.surface] } }),

      sessionPendingInputInterruptAndRun,
      resolveServerIdForSessionId: (sessionId) => sessionId === 's1' ? 'server-a' : null,
    } as Partial<ActionExecutorDeps>);

    const res = await executor.execute(
      'session.pendingInput.interruptAndRun' as any,
      { sessionId: 's1', localId: 'pending-b', expectedStateAtMs: 42 },
      { surface: 'ui', defaultSessionId: null, serverId: 'server-b' },
    );

    expect(res).toEqual({
      ok: true,
      result: { ok: true, status: 'interrupted', sessionId: 's1', localId: 'pending-b' },
    });
    expect(sessionPendingInputInterruptAndRun).toHaveBeenCalledWith({
      sessionId: 's1',
      localId: 'pending-b',
      expectedStateAtMs: 42,
      serverId: 'server-b',
    });
  });

  it('fails closed when session.terminalComposer.clear is unsupported by the executor deps', async () => {
    const executor = createExecutor({ readActionsSettings: context => context.actionsSettings ?? ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'session.terminalComposer.clear': [context.surface] } }), });

    await expect(executor.execute(
      'session.terminalComposer.clear' as any,
      { sessionId: 's1' },
      { surface: 'cli', defaultSessionId: null },
    )).resolves.toEqual({
      ok: false,
      errorCode: 'unsupported_action',
      error: 'unsupported_action:session.terminalComposer.clear',
    });
  });

  it('executes session.permission_mode.set via deps.sessionPermissionModeSet', async () => {
    const sessionPermissionModeSet = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({
      sessionPermissionModeSet,
      resolveServerIdForSessionId: (sessionId) => sessionId === 's1' ? 'server-a' : null,
    });

    const res = await executor.execute(
      'session.permission_mode.set' as any,
      { sessionId: 's1', permissionMode: 'read_only', applyTiming: 'immediate' },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(res).toEqual({ ok: true, result: { ok: true } });
    expect(sessionPermissionModeSet).toHaveBeenCalledWith({
      sessionId: 's1',
      permissionMode: 'read-only',
      applyTiming: 'immediate',
      serverId: 'server-a',
      context: expect.objectContaining({ surface: 'cli', defaultSessionId: null }),
    });
  });

  it.each(['ui', 'cli', 'mcp', 'api', 'agent'] as const)('stages next-prompt permission through the client owner without sending on %s', async (surface) => {
    const sessionPermissionModeSet = vi.fn(async () => ({ ok: true }));
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'next-input' }));
    const executor = createExecutor({ sessionPermissionModeSet, sessionSendMessage,
      clientActionExecute: async () => ({ ok: true, result: { staged: true } }),
    });
    const context = { surface, authority: 'present_user' as const, ...(surface === 'agent' ? {
      defaultSessionId: 's1', callerPermissionMode: 'read-only',
      agentStartContext: messageAgentStartContext({ kind: 'session', sessionId: 's1', starterDepth: 0, turnDepth: 0 }),
      causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'read-only' },
      sessionInputSource: { sourceSessionId: 's1', sourceTurnId: 'turn-1', via: 'action' as const },
    } : {}) };
    const staged = await executor.execute('session.permission_mode.set', {
      sessionId: 's1', permissionMode: 'read_only', applyTiming: 'next_prompt',
    }, context);
    expect(staged, JSON.stringify(staged)).toMatchObject({ ok: true, result: { staged: true } });
    expect(sessionPermissionModeSet).not.toHaveBeenCalled();
    expect(sessionSendMessage).not.toHaveBeenCalled();
    expect(await executor.execute('session.message.send', {
      sessionId: 's1', message: 'Use this mode for my next prompt', permissionModeOverride: 'read_only',
    }, context)).toMatchObject({ ok: true, result: { status: 'accepted' } });
    expect(sessionSendMessage).toHaveBeenCalledWith(expect.objectContaining({
      permissionModeOverride: surface === 'agent' ? 'read-only' : 'read_only',
    }));
  });

  it.each([
    { requestedMode: 'read_only', allowed: true },
    { requestedMode: 'default', allowed: false },
    { requestedMode: 'yolo', allowed: false },
  ])('preserves the admitted Agent ceiling across next-prompt client transport ($requestedMode)', async ({ requestedMode, allowed }) => {
    const sessionPermissionModeSet = vi.fn(async () => ({ ok: true }));
    const receiver = createExecutor({ sessionPermissionModeSet });
    const sender = createExecutor({
      clientActionExecute: async request => {
        // Substitute only the RPC transport; both admission and receiving execution stay real.
        const wire = UiActionDispatchRequestV1Schema.parse(JSON.parse(JSON.stringify(buildUiActionDispatchRequestV1(request))));
        return receiver.executeAdmittedClientAction(wire.actionId, wire.input, wire.context);
      },
    });
    const result = await sender.execute('session.permission_mode.set', {
      sessionId: 's1', permissionMode: requestedMode, applyTiming: 'next_prompt',
    }, {
      surface: 'agent', authority: 'account_automation',
      actionCaller: { kind: 'session', sessionId: 's1', starterDepth: 0, turnDepth: 0 },
      defaultSessionId: 's1', callerPermissionMode: 'read-only',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' },
      sessionInputSource: { sourceSessionId: 's1', sourceTurnId: 'turn-1', via: 'action' },
    });
    if (allowed) {
      expect(result).toEqual({ ok: true, result: { ok: true } });
      expect(sessionPermissionModeSet).toHaveBeenCalledWith(expect.objectContaining({
        permissionMode: 'read-only', applyTiming: 'next_prompt',
      }));
    } else {
      expect(result).toMatchObject({ ok: false, errorCode: 'permission_escalation_denied' });
      expect(sessionPermissionModeSet).not.toHaveBeenCalled();
    }
  });

  it('executes session.model.set via deps.sessionModelSet', async () => {
    const sessionModelSet = vi.fn<NonNullable<ActionExecutorDeps['sessionModelSet']>>(async request => modelSetSuccess(request));
    const executor = createExecutor({
      sessionModelSet,
      resolveServerIdForSessionId: (sessionId) => sessionId === 's1' ? 'server-a' : null,
    });

    const res = await executor.execute(
      'session.model.set',
      { sessionId: 's1', modelId: 'default' },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(res).toEqual({ ok: true, result: modelSetSuccess({ sessionId: 's1', modelId: 'default' }) });
    expect(sessionModelSet).toHaveBeenCalledWith({
      sessionId: 's1', modelId: 'default', serverId: 'server-a',
      context: expect.objectContaining({ surface: 'cli', defaultSessionId: null }),
    });
  });

  it('preserves provider connection identity through session.model.set', async () => {
    const sessionModelSet = vi.fn<NonNullable<ActionExecutorDeps['sessionModelSet']>>(async request => modelSetSuccess(request));
    const executor = createExecutor({ sessionModelSet });

    const res = await executor.execute(
      'session.model.set',
      { sessionId: 's1', modelId: 'model-a', providerConnectionId: 'pc_work' },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(res).toEqual({ ok: true, result: modelSetSuccess({ sessionId: 's1', modelId: 'model-a', providerConnectionId: 'pc_work' }) });
    expect(sessionModelSet).toHaveBeenCalledWith({
      sessionId: 's1',
      modelId: 'model-a',
      providerConnectionId: 'pc_work',
      context: expect.objectContaining({ surface: 'cli', defaultSessionId: null }),
    });
  });

  it.each([' model-a ', 'model-a\u0085b', 'model-a\ud800b'])(
    'refuses a malformed Provider model id through session.model.set before a Session write: %j',
    async modelId => {
      const sessionModelSet = vi.fn<NonNullable<ActionExecutorDeps['sessionModelSet']>>(async request => modelSetSuccess(request));
      const result = await createExecutor({ sessionModelSet }).execute(
        'session.model.set', { sessionId: 's1', providerConnectionId: 'pc_work', modelId },
        { surface: 'cli', defaultSessionId: null },
      );
      expect(result).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
      expect(sessionModelSet).not.toHaveBeenCalled();
    },
  );

  it('preserves the exact Team resource catalog selection through session.model.set', async () => {
    const sessionModelSet = vi.fn<NonNullable<ActionExecutorDeps['sessionModelSet']>>(async request => modelSetSuccess(request));
    const executor = createExecutor({
      sessionModelSet,
      resolveServerIdForSessionId: () => 'server-team',
    });
    const teamCredentialModel = {
      kind: 'team_credential_provider_model' as const,
      teamId: 'team-1',
      resourceId: 'resource-1',
      expectedResourceRevision: 7,
      agentTargetKey: 'backend:codex',
      modelId: 'team-model',
      deliveryMode: 'brokered' as const,
    };

    const res = await executor.execute(
      'session.model.set',
      { sessionId: 's1', teamCredentialModel, teamVisibilityGrantConsent: { teamId: 'team-1' } },
      { surface: 'ui', defaultSessionId: 's1' },
    );

    expect(res).toEqual({ ok: true, result: modelSetSuccess({ sessionId: 's1', teamCredentialModel }) });
    expect(sessionModelSet).toHaveBeenCalledWith({
      sessionId: 's1',
      teamCredentialModel,
      teamVisibilityGrantConsent: { teamId: 'team-1' },
      serverId: 'server-team',
      context: expect.objectContaining({ surface: 'ui', defaultSessionId: 's1' }),
    });
  });

  it('rejects mixed Team-resource and Provider-connection model identities', async () => {
    const sessionModelSet = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ sessionModelSet });

    const res = await executor.execute(
      'session.model.set' as any,
      {
        sessionId: 's1',
        modelId: 'native-model',
        providerConnectionId: 'pc-work',
        teamCredentialModel: {
          kind: 'team_credential_provider_model',
          teamId: 'team-1',
          resourceId: 'resource-1',
          expectedResourceRevision: 7,
          agentTargetKey: 'backend:codex',
          modelId: 'team-model',
          deliveryMode: 'brokered',
        },
      },
      { surface: 'ui', defaultSessionId: 's1' },
    );

    expect(res).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(sessionModelSet).not.toHaveBeenCalled();
  });

  it('preserves a literal provider model id named default', async () => {
    const sessionModelSet = vi.fn<NonNullable<ActionExecutorDeps['sessionModelSet']>>(async request => modelSetSuccess(request));
    const executor = createExecutor({ sessionModelSet });

    const res = await executor.execute(
      'session.model.set',
      { sessionId: 's1', modelId: 'default', providerConnectionId: 'pc_work' },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(res).toEqual({ ok: true, result: modelSetSuccess({ sessionId: 's1', modelId: 'default', providerConnectionId: 'pc_work' }) });
    expect(sessionModelSet).toHaveBeenCalledWith({
      sessionId: 's1',
      modelId: 'default',
      providerConnectionId: 'pc_work',
      context: expect.objectContaining({ surface: 'cli', defaultSessionId: null }),
    });
  });

  it('executes session.archive via deps.sessionArchiveSet', async () => {
    const sessionArchiveSet = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({
      sessionArchiveSet,
      resolveServerIdForSessionId: (sessionId) => sessionId === 's1' ? 'server-a' : null,
    });

    const res = await executor.execute(
      'session.archive' as any,
      { sessionId: 's1' },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(res).toEqual({ ok: true, result: { success: true, sessionId: 's1' } });
    expect(sessionArchiveSet).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', archived: true, serverId: 'server-a' }));
  });

  it('archives the current direct reports through child Action admission and returns partial outcomes', async ({ onTestFinished }) => {
    const effects: string[] = [];
    const parseArchiveInput = vi.spyOn(getActionSpec('session.archive').inputSchema, 'safeParse');
    onTestFinished(() => { parseArchiveInput.mockRestore(); });
    const executor = createExecutor({
      observeActionExecution: () => undefined,
      sessionArchiveSet: async ({ sessionId }) => {
        effects.push(sessionId);
        return sessionId === 'denied'
          ? { ok: false, errorCode: 'permission_denied', error: 'permission_denied' }
          : { ok: true, sessionId, archivedAt: 7 };
      },
      sessionList: async ({ query, serverId }) => {
        expect(SessionListQueryV1Schema.parse(query)).toMatchObject({ underSessionId: 's1', storage: 'active', includeInactive: true });
        expect(serverId).toBe('home-a');
        return markSessionListQueryResultV1({
          nextCursor: query?.cursor ? null : encodeV2SessionListCursorV1('history'), hasNext: !query?.cursor,
          attentionNextCursor: null, attentionHasNext: false,
          sessions: (query?.cursor ? [ ['first', 's1'], ['last', 's1'], ['grandchild', 'first'], ['foreign', 's1'] ]
            : [ ['first', 's1'], ['denied', 's1'], ['history', 's1'] ]).map(([id, manager]) => SessionSummarySchema.parse({
              id, manager: { sessionId: manager }, title: id, active: false, activeAt: 1,
              createdAt: 1, updatedAt: 1, encryption: null,
              ...(id === 'history' ? { archivedAt: 4 } : {}),
              ...(id === 'foreign' ? { serverId: 'home-b' } : {}),
            })),
        });
      },
    });
    const result = await executor.execute('session.archive', { sessionId: 's1', alsoArchiveReports: true },
      { surface: 'cli', serverId: 'home-a' });
    expect(effects).toEqual(['s1', 'first', 'denied', 'last']);
    const parsedSessionIds = parseArchiveInput.mock.calls.map(([input]) => (input as { sessionId?: string })?.sessionId);
    for (const reportId of ['first', 'denied', 'last']) {
      expect(parsedSessionIds.filter(sessionId => sessionId === reportId)).toHaveLength(1);
    }
    expect(result).toEqual({ ok: true, result: { success: true, sessionId: 's1', archivedAt: 7, reports: [
      { sessionId: 'first', title: 'first', status: 'archived' },
      { sessionId: 'denied', title: 'denied', status: 'failed', errorCode: 'permission_denied', error: 'permission_denied' },
      { sessionId: 'last', title: 'last', status: 'archived' },
    ] } });
    if (result.ok) expect(getActionSpec('session.archive').outputSchema.parse(result.result)).toEqual(result.result);
  });

  it('returns the pending physical Stop from the Archive owner', async () => {
    const stopOutcome = { status: 'physical_stop_unconfirmed', reason: 'target_daemon_unavailable' };
    const executor = createExecutor({
      sessionArchiveSet: async () => ({ ok: true, archivedAt: 1234, stopOutcome }),
    });
    const result = await executor.execute('session.archive', { sessionId: 's1' }, { surface: 'cli' });
    expect(result).toEqual({ ok: true, result: { success: true, sessionId: 's1', archivedAt: 1234, stopOutcome } });
  });

  it('does not discover reports by default or cascade after the parent is refused', async () => {
    let reads = 0;
    const effects: string[] = [];
    const executor = createExecutor({
      sessionList: async () => { reads++; throw new Error('discovery must not run'); },
      sessionArchiveSet: async ({ sessionId }) => {
        effects.push(sessionId);
        if (sessionId === 'deferred') return { kind: 'approval_request_created', actionId: 'session.archive', artifactId: 'parent-approval' };
        return sessionId === 'refused' ? { ok: false, errorCode: 'permission_denied', error: 'permission_denied' } : { ok: true };
      },
    });
    expect(await executor.execute('session.archive', { sessionId: 's1' }, { surface: 'cli' }))
      .toEqual({ ok: true, result: { success: true, sessionId: 's1' } });
    expect(await executor.execute('session.archive', { sessionId: 's1', alsoArchiveReports: false }, { surface: 'cli' }))
      .toEqual({ ok: true, result: { success: true, sessionId: 's1' } });
    expect(await executor.execute('session.archive', { sessionId: 's1', alsoArchiveReports: 'true' }, { surface: 'cli' }))
      .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(await executor.execute('session.archive', { sessionId: 'refused', alsoArchiveReports: true }, { surface: 'cli' }))
      .toMatchObject({ ok: false, errorCode: 'permission_denied' });
    expect(await executor.execute('session.archive', { sessionId: 'deferred', alsoArchiveReports: true }, { surface: 'cli' }))
      .toEqual({ ok: true, result: { kind: 'approval_request_created', actionId: 'session.archive', artifactId: 'parent-approval' } });
    expect(reads).toBe(0);
    expect(effects).toEqual(['s1', 's1', 'refused', 'deferred']);
  });

  it('requires separate approvals for all reports and continues after one awaits approval', async () => {
    const effects: string[] = [];
    const approvals: string[] = [];
    const executor = createExecutor({
      sessionList: async () => archiveReportPage(['pending', 'last']),
      sessionArchiveSet: async ({ sessionId }) => { effects.push(sessionId); return { ok: true }; },
      readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1,
        actions: { 'session.archive': { approvalRequiredSurfaces: [context.surface] } } }),
      approvalsCreate: async ({ request }) => { approvals.push(request.actionId); return { artifactId: 'approval-' + approvals.length }; },
    });
    const result = await executor.execute('session.archive', { sessionId: 's1', alsoArchiveReports: true },
      { surface: 'cli', serverId: 'home-a', authority: 'present_user', bypassApprovals: true, actionRequestId: 'archive-lead' });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { reports: [
      { sessionId: 'pending', status: 'approval_pending', artifactId: 'approval-1' },
      { sessionId: 'last', status: 'approval_pending', artifactId: 'approval-2' },
    ] } });
    expect(effects).toEqual(['s1']);
    expect(approvals).toEqual(['session.archive', 'session.archive']);
    if (result.ok) expect(getActionSpec('session.archive').outputSchema.parse(result.result)).toEqual(result.result);
  });

  it.each(['unavailable', 'withheld'] as const)('preserves the archived lead and earlier report outcomes when discovery is %s', async failure => {
    const executor = createExecutor({ sessionArchiveSet: async () => ({ ok: true }),
      sessionList: async ({ query }) => {
        if (query?.cursor) return failure === 'unavailable'
          ? { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' }
          : { ...archiveReportPage([]), metadataUpgradeRequiredCount: 1 };
        return { ...archiveReportPage(['first']), hasNext: true, nextCursor: encodeV2SessionListCursorV1('first') };
      },
    });
    const result = await executor.execute('session.archive', { sessionId: 's1', alsoArchiveReports: true }, { surface: 'cli' });
    expect(result).toMatchObject({ ok: true, result: { success: true, sessionId: 's1',
      reports: [{ sessionId: 'first', status: 'archived' }],
      reportsError: failure === 'unavailable' ? { errorCode: 'target_unavailable', error: 'target_unavailable' }
        : { errorCode: 'session_metadata_upgrade_required', error: 'session_metadata_upgrade_required' },
    } });
    if (result.ok) expect(getActionSpec('session.archive').outputSchema.parse(result.result)).toEqual(result.result);
  });

  it('stops active reports of an exact lead target and preserves partial archive outcomes', async () => {
    const effects: string[] = [];
    const page = archiveReportPage(['running', 'uncertain', 'last']);
    const executor = createExecutor({
      resolveSessionReference: async ({ sessionId }) => sessionId === 's1'
        ? { kind: 'unique', address: { sessionId, serverId: 'home-a' } } : { kind: 'none' },
      sessionList: async () => ({ ...page, sessions: page.sessions.map(row => ({ ...row, active: row.id !== 'last' })) }),
      sessionArchiveSet: async ({ sessionId }) => { effects.push(`archive:${sessionId}`); return { ok: true }; },
      sessionStop: async ({ sessionId }) => { effects.push(`stop:${sessionId}`); return { sessionId, stopped: sessionId === 'running' }; },
    });
    const result = await executor.execute('session.archive', { sessionId: { selector: 'self', of: 's1' }, alsoArchiveReports: true },
      { surface: 'cli', serverId: 'home-a' });
    expect(result).toMatchObject({ ok: true, result: { reports: [
      { sessionId: 'running', status: 'archived' },
      { sessionId: 'uncertain', status: 'failed', errorCode: 'session_stop_unconfirmed' },
      { sessionId: 'last', status: 'archived' },
    ] } });
    expect(effects).toEqual(['archive:s1', 'stop:running', 'archive:running', 'stop:uncertain', 'archive:last']);
    if (result.ok) expect(getActionSpec('session.archive').outputSchema.parse(result.result)).toEqual(result.result);
  });

  it('does not turn direct-report discovery into current-Session-only mutation authority', async () => {
    const effects: string[] = [];
    const executor = createExecutor({ sessionList: async () => archiveReportPage(['child']),
      sessionArchiveSet: async ({ sessionId }) => { effects.push(sessionId); return { ok: true }; },
    });
    const result = await executor.execute('session.archive', { sessionId: 's1', alsoArchiveReports: true }, {
      surface: 'mcp', serverId: 'home-a', defaultSessionId: 's1', sessionListAccess: 'current_session',
      actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: { 'session.archive': { disabledSurfaces: [] } } }),
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { reports: [
      { sessionId: 'child', status: 'failed', errorCode: 'unsupported_action' },
    ] } });
    expect(effects).toEqual(['s1']);
  });

  it('keeps thrown report failures partial and stops discovery after caller cancellation', async () => {
    const controller = new AbortController();
    const effects: string[] = [];
    const executor = createExecutor({ sessionList: async () => archiveReportPage(['throws', 'last', 'unattempted']),
      sessionArchiveSet: async ({ sessionId }) => {
        effects.push(sessionId);
        if (sessionId === 'throws') throw new Error('HTTP transport failed');
        if (sessionId === 'last') controller.abort();
        return { ok: true };
      },
    });
    const result = await executor.execute('session.archive', { sessionId: 's1', alsoArchiveReports: true },
      { surface: 'cli', signal: controller.signal });
    expect(effects).toEqual(['s1', 'throws', 'last']);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { success: true,
      reports: [{ sessionId: 'throws', status: 'failed' }, { sessionId: 'last', status: 'archived' }],
      reportsError: { errorCode: 'cancelled' },
    } });
    if (result.ok) expect(getActionSpec('session.archive').outputSchema.parse(result.result)).toEqual(result.result);
  });

  it('executes session.unarchive via deps.sessionArchiveSet', async () => {
    const sessionArchiveSet = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({
      sessionArchiveSet,
      resolveServerIdForSessionId: (sessionId) => sessionId === 's1' ? 'server-a' : null,
    });

    const res = await executor.execute(
      'session.unarchive' as any,
      { sessionId: 's1' },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(res).toEqual({ ok: true, result: { ok: true } });
    expect(sessionArchiveSet).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', archived: false, serverId: 'server-a' }));
  });

  it.each(['cli', 'voice'] as const)('reads coordinator host status through the existing owner on %s', async (surface) => {
    const status = { ok: true as const, session: { id: 's1', createdAt: 1, updatedAt: 1,
      active: true, activeAt: 1, encryptionMode: 'plain' as const, encryption: null } };
    const sessionStatusGet = vi.fn(async () => status);
    const executor = createExecutor({
      sessionStatusGet,
      resolveServerIdForSessionId: (sessionId) => sessionId === 's1' ? 'server-a' : null,
    });

    const res = await executor.execute(
      'session.status.get',
      { sessionId: 's1', live: true, readiness: true },
      { surface, defaultSessionId: null },
    );

    expect(res).toEqual({ ok: true, result: status });
    expect(sessionStatusGet).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', live: true, readiness: true,
      serverId: 'server-a', context: expect.objectContaining({ surface }) }));
  });

  it('routes deprecated session.history.get to deps.sessionEventsGet', async () => {
    const sessionEventsGet = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({
      sessionEventsGet,
      resolveServerIdForSessionId: (sessionId) => sessionId === 's1' ? 'server-a' : null,
    });

    const res = await executor.execute(
      'session.history.get' as any,
      { sessionId: 's1', limit: 25, format: 'compact', includeMeta: false, includeStructuredPayload: false },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(res).toEqual({ ok: true, result: { ok: true } });
    expect(sessionEventsGet).toHaveBeenCalledWith({
      sessionId: 's1',
      limit: 25,
      format: 'compact',
      includeStructuredPayload: false,
      serverId: 'server-a',
    }, expect.objectContaining({
      actionId: 'session.history.get',
      input: { sessionId: 's1', limit: 25, format: 'compact', includeMeta: false, includeStructuredPayload: false },
      context: expect.objectContaining({ surface: 'cli', defaultSessionId: null }),
    }));
  });

  it('executes session.transcript.get via deps.sessionTranscriptGet', async () => {
    const transcriptResult = {
      ok: true,
      sessionId: 's1',
      items: [],
      nextCursor: null,
      hasMore: false,
      diagnostics: {
        rawRowsScanned: 0,
        pagesFetched: 0,
        scanLimitReached: false,
        payloadTruncations: 0,
      },
    } as const;
    const sessionTranscriptGet = vi.fn(async () => transcriptResult);
    const executor = createExecutor({
      sessionTranscriptGet,
      resolveServerIdForSessionId: (sessionId) => sessionId === 's1' ? 'server-a' : null,
    } as any);

    const res = await executor.execute(
      'session.transcript.get' as any,
      { sessionId: 's1', limit: 25, roles: ['user', 'assistant'], includeTools: true },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(res).toEqual({ ok: true, result: transcriptResult });
    expect(sessionTranscriptGet).toHaveBeenCalledWith({
      sessionId: 's1',
      limit: 25,
      roles: ['user', 'assistant'],
      includeTools: true,
      serverId: 'server-a',
      context: expect.objectContaining({ surface: 'cli', defaultSessionId: null }),
    });
  });

  it('forwards cancellation to session.transcript.get before the dependency begins its read', async () => {
    const sessionTranscriptGet = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ sessionTranscriptGet } as any);
    const cancellation = new AbortController();

    await executor.execute(
      'session.transcript.get' as any,
      { sessionId: 's1' },
      { surface: 'cli', defaultSessionId: null, signal: cancellation.signal },
    );

    expect(sessionTranscriptGet).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 's1',
      signal: cancellation.signal,
    }));
  });

  it('host-stamps the plugin caller for the external shareable transcript projection', async () => {
    const sessionTranscriptGet = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ sessionTranscriptGet } as any);

    await executor.execute(
      'session.transcript.get' as any,
      { sessionId: 's1', projection: 'externalShareableV1', cursor: '7' },
      {
        surface: 'plugin',
        defaultSessionId: null,
        actionCaller: { kind: 'plugin', pluginId: 'com.example.channel' },
      },
    );

    expect(sessionTranscriptGet).toHaveBeenCalledWith({
      sessionId: 's1',
      projection: 'externalShareableV1',
      cursor: '7',
      callerPluginId: 'com.example.channel',
      context: expect.objectContaining({
        surface: 'plugin',
        defaultSessionId: null,
        actionCaller: { kind: 'plugin', pluginId: 'com.example.channel' },
      }),
    });
  });

  it('keeps Plugin transcript reads on the external-shareable input contract', async () => {
    const sessionTranscriptGet = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ sessionTranscriptGet } as any);
    const pluginContext = {
      surface: 'plugin' as const,
      actionCaller: { kind: 'plugin' as const, pluginId: 'acme.channels', contributionLocalId: 'inbound' },
    };

    await expect(executor.execute(
      'session.transcript.get',
      { sessionId: 's1', includeRaw: true },
      pluginContext,
    )).resolves.toMatchObject({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });

    expect(sessionTranscriptGet).not.toHaveBeenCalled();
  });

  it('routes public Session reads and permission intent for host-stamped plugin callers', async () => {
    const sessionTranscriptGet = vi.fn(async () => ({ ok: true }));
    const sessionEventsGet = vi.fn(async () => ({ ok: true }));
    const sessionPermissionModeSet = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({
      sessionTranscriptGet,
      sessionEventsGet,
      sessionPermissionModeSet,
    });
    const pluginContext = {
      surface: 'plugin' as const,
      actionCaller: { kind: 'plugin' as const, pluginId: 'acme.channels', contributionLocalId: 'inbound' },
    };

    for (const [actionId, input] of [
      ['session.history.get', { sessionId: 's1', format: 'raw' }],
      ['session.events.get', { sessionId: 's1', includeRaw: true }],
      ['session.messages.recent.get', { sessionId: 's1', limit: 1 }],
    ] as const) {
      await expect(executor.execute(actionId, input, pluginContext)).resolves.toEqual({
        ok: true,
        result: { ok: true },
      });
    }

    expect(sessionTranscriptGet).toHaveBeenCalledTimes(1);
    expect(sessionEventsGet).toHaveBeenCalledTimes(2);
    await expect(executor.execute(
      'session.permission_mode.set',
      { sessionId: 's1', permissionMode: 'yolo' },
      pluginContext,
    )).resolves.toEqual({ ok: true, result: { ok: true } });
    expect(sessionPermissionModeSet).toHaveBeenCalledWith({
      sessionId: 's1', permissionMode: 'yolo', context: expect.objectContaining(pluginContext),
    });
  });

  it('executes session.events.get via deps.sessionEventsGet', async () => {
    const sessionEventsGet = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({
      sessionEventsGet,
      resolveServerIdForSessionId: (sessionId) => sessionId === 's1' ? 'server-a' : null,
    } as any);

    const res = await executor.execute(
      'session.events.get' as any,
      { sessionId: 's1', limit: 10, format: 'raw', roles: ['event'], includeRaw: true },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(res).toEqual({ ok: true, result: { ok: true } });
    expect(sessionEventsGet).toHaveBeenCalledWith({
      sessionId: 's1',
      limit: 10,
      format: 'raw',
      roles: ['event'],
      includeRaw: true,
      serverId: 'server-a',
    }, expect.objectContaining({
      actionId: 'session.events.get',
      input: { sessionId: 's1', limit: 10, format: 'raw', roles: ['event'], includeRaw: true },
      context: expect.objectContaining({ surface: 'cli', defaultSessionId: null }),
    }));
  });

  it('routes deprecated session.messages.recent.get to deps.sessionTranscriptGet', async () => {
    const sessionTranscriptGet = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ sessionTranscriptGet });

    const res = await executor.execute(
      'session.messages.recent.get' as any,
      { sessionId: 's1', limit: 3, cursor: 'cursor-1', includeUser: true, includeAssistant: false, maxCharsPerMessage: 80 },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(res).toEqual({ ok: true, result: { ok: true } });
    expect(sessionTranscriptGet).toHaveBeenCalledWith({
      sessionId: 's1',
      limit: 3,
      cursor: 'cursor-1',
      roles: ['user'],
      maxCharsPerMessage: 80,
      context: expect.objectContaining({ surface: 'cli', defaultSessionId: null }),
    });
  });

  it('binds the resolved Home for session.messages.recent.get like the canonical transcript action', async () => {
    const sessionTranscriptGet = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({
      sessionTranscriptGet,
      resolveServerIdForSessionId: (sessionId) => sessionId === 's1' ? 'server-a' : null,
    });

    const res = await executor.execute(
      'session.messages.recent.get' as any,
      { sessionId: 's1', limit: 3 },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(res).toEqual({ ok: true, result: { ok: true } });
    expect(sessionTranscriptGet).toHaveBeenCalledWith({
      sessionId: 's1',
      limit: 3,
      roles: ['user', 'assistant'],
      serverId: 'server-a',
      context: expect.objectContaining({ surface: 'cli', defaultSessionId: null }),
    });
  });

  it('reports cancellation when a dispatched wait is aborted', async () => {
    const controller = new AbortController();
    const executor = createExecutor({
      sessionWaitIdle: async ({ signal }) => {
        controller.abort();
        expect(signal?.aborted).toBe(true);
        return { ok: false, code: 'cancelled' };
      },
    });

    await expect(executor.execute('session.wait.idle', { sessionId: 's1' }, {
      surface: 'cli', signal: controller.signal,
    })).resolves.toMatchObject({ ok: false, errorCode: 'cancelled' });
  });

  it('reports the blocked Pending input as the wait failure', async () => {
    const executor = createExecutor({
      sessionWaitIdle: async () => ({ ok: false, code: 'delivery_blocked' }),
    });

    await expect(executor.execute('session.wait.idle', { sessionId: 's1' }, {
      surface: 'cli',
    })).resolves.toMatchObject({ ok: false, errorCode: 'delivery_blocked', error: 'delivery_blocked' });
  });

  it('executes session.wait.idle via deps.sessionWaitIdle', async () => {
    const sessionWaitIdle = vi.fn(async () => ({
      ok: true as const,
      sessionId: 's1',
      idle: true as const,
      observedAt: 42,
    }));
    const executor = createExecutor({
      sessionWaitIdle,
      resolveServerIdForSessionId: (sessionId) => sessionId === 's1' ? 'server-a' : null,
    });

    const res = await executor.execute(
      'session.wait.idle' as any,
      { sessionId: 's1', timeoutSeconds: 42 },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(res).toEqual({
      ok: true,
      result: { ok: true, sessionId: 's1', idle: true, observedAt: 42 },
    });
    expect(sessionWaitIdle).toHaveBeenCalledWith({
      sessionId: 's1', timeoutSeconds: 42, serverId: 'server-a',
      context: expect.objectContaining({ surface: 'cli', defaultSessionId: null }),
    });
  });

  it('executes session work-state and goal actions through protocol deps', async () => {
    const sessionWorkStateGet = vi.fn(async () => ({ workState: null }));
    const sessionGoalGet = vi.fn(async () => ({ workState: null }));
    const sessionGoalSet = vi.fn(async () => ({ ok: true }));
    const sessionGoalClear = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({
      sessionWorkStateGet,
      sessionGoalGet,
      sessionGoalSet,
      sessionGoalClear,
      workflowAction: createEmptyWorkflowActionHost(),
      resolveServerIdForSessionId: (sessionId) => sessionId === 's1' ? 'server-a' : null,
    });

    await executor.execute('session.work_state.get' as any, { sessionId: 's1' }, { surface: 'cli' });
    await executor.execute('session.goal.get' as any, { sessionId: 's1' }, { surface: 'cli' });
    await executor.execute(
      'session.goal.set' as any,
      { sessionId: 's1', objective: 'Ship goals', status: 'active', tokenBudget: null },
      { surface: 'cli' },
    );
    expect(await executor.execute('session.goal.clear', { sessionId: 's1' }, { surface: 'cli' }))
      .toMatchObject({ ok: true });

    expect(sessionWorkStateGet).toHaveBeenCalledWith({ sessionId: 's1', serverId: 'server-a' });
    expect(sessionGoalGet).toHaveBeenCalledWith({ sessionId: 's1', serverId: 'server-a' });
    expect(sessionGoalSet).toHaveBeenCalledWith({
      sessionId: 's1',
      objective: 'Ship goals',
      status: 'active',
      tokenBudget: null,
      serverId: 'server-a',
    });
    expect(sessionGoalClear).toHaveBeenCalledWith({ sessionId: 's1', serverId: 'server-a' });
  });

  it('preserves budget-clearing session goal mutations through protocol deps', async () => {
    const sessionGoalSet = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ sessionGoalSet });

    const res = await executor.execute(
      'session.goal.set' as any,
      { sessionId: 's1', tokenBudget: null },
      { surface: 'cli' },
    );

    expect(res).toEqual({ ok: true, result: { ok: true } });
    expect(sessionGoalSet).toHaveBeenCalledWith({
      sessionId: 's1',
      tokenBudget: null,
    });
  });

  it('preserves closed Goal failure evidence from an external runtime through the public Action envelope', async () => {
    const goalControlFailure = SessionGoalControlFailureV1Schema.parse({ phase: 'missing_matching_publication' });
    const executor = createExecutor({ sessionGoalSet: async () => ({
      ok: false, errorCode: 'session_goal_control_work_state_unavailable',
      error: 'session_goal_control_work_state_unavailable', goalControlFailure,
      vendorError: 'private native details',
    }) });
    const result = await executor.execute('session.goal.set', { sessionId: 's1', objective: 'External native goal' }, { surface: 'cli' });
    expect(ActionExecuteFailureSchema.parse(result)).toEqual({
      ok: false, errorCode: 'session_goal_control_work_state_unavailable',
      error: 'session_goal_control_work_state_unavailable', goalControlFailure,
    });
  });

  it.each([
    { phase: 'unknown_vendor_phase' },
    { phase: 'missing_matching_publication', nativeError: 'private native details' },
  ])('omits malformed or content-bearing Goal diagnostics without hiding the refusal: %j', async goalControlFailure => {
    const executor = createExecutor({ sessionGoalSet: async () => ({
      ok: false, errorCode: 'session_goal_control_work_state_unavailable',
      error: 'session_goal_control_work_state_unavailable', goalControlFailure,
    }) });
    expect(await executor.execute('session.goal.set', { sessionId: 's1', objective: 'External native goal' }, { surface: 'cli' }))
      .toEqual({ ok: false, errorCode: 'session_goal_control_work_state_unavailable', error: 'session_goal_control_work_state_unavailable' });
  });

  it('executes vendor plugin and skill catalog list actions through protocol deps', async () => {
    const sessionVendorPluginCatalogList = vi.fn(async () => ({ vendorPlugins: [] }));
    const sessionSkillCatalogList = vi.fn(async () => ({ skills: [] }));
    const executor = createExecutor({
      sessionVendorPluginCatalogList,
      sessionSkillCatalogList,
      resolveServerIdForSessionId: (sessionId) => sessionId === 's1' ? 'server-a' : null,
    });

    await executor.execute('session.vendor_plugin_catalog.list' as any, { sessionId: 's1', cwd: '/repo' }, { surface: 'cli' });
    await executor.execute('session.skill_catalog.list' as any, { sessionId: 's1', cwd: '/repo' }, { surface: 'cli' });

    expect(sessionVendorPluginCatalogList).toHaveBeenCalledWith({ sessionId: 's1', cwd: '/repo', serverId: 'server-a' });
    expect(sessionSkillCatalogList).toHaveBeenCalledWith({ sessionId: 's1', cwd: '/repo', serverId: 'server-a' });
  });

  it('executes usage-limit recovery actions through protocol deps', async () => {
    const sessionUsageLimitWaitResumeEnable = vi.fn(async () => ({ ok: true }));
    const sessionUsageLimitWaitResumeCancel = vi.fn(async () => ({ ok: true }));
    const sessionUsageLimitCheckNow = vi.fn(async () => ({ ok: true }));
    const sessionUsageLimitSwitchAccountNow = vi.fn(async () => ({ ok: true, status: 'waiting' }));
    const executor = createExecutor({
      readActionsSettings: context => context.actionsSettings ?? ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'session.usageLimit.waitResume.enable': [context.surface], 'session.usageLimit.waitResume.cancel': [context.surface], 'session.usageLimit.checkNow': [context.surface] } }),

      sessionUsageLimitWaitResumeEnable,
      sessionUsageLimitWaitResumeCancel,
      sessionUsageLimitCheckNow,
      sessionUsageLimitSwitchAccountNow,
      resolveServerIdForSessionId: (sessionId) => sessionId === 's1' ? 'server-a' : null,
    });

    await executor.execute(
      'session.usageLimit.waitResume.enable' as any,
      { sessionId: 's1', issueFingerprint: 'usage-limit:s1:reset', resumePromptMode: 'off' },
      { surface: 'cli' },
    );
    await executor.execute(
      'session.usageLimit.waitResume.cancel' as any,
      {
        sessionId: 's1',
        issueFingerprint: 'usage-limit:s1:reset',
        armedAtMs: 123,
        runtimeAuthRecoveryAttemptId: 'runtime-auth-attempt:exact-1',
      },
      { surface: 'cli' },
    );
    await executor.execute('session.usageLimit.checkNow' as any, { sessionId: 's1', provider: ' codex ' }, { surface: 'cli' });
    const switchResult = await executor.execute(
      'session.usageLimit.checkNow' as any,
      { sessionId: 's1', provider: ' codex ', operation: 'switch_account_now', resumePromptMode: 'custom' },
      { surface: 'cli' },
    );

    expect(sessionUsageLimitWaitResumeEnable).toHaveBeenCalledWith({
      sessionId: 's1',
      issueFingerprint: 'usage-limit:s1:reset',
      resumePromptMode: 'off',
      serverId: 'server-a',
    });
    expect(sessionUsageLimitWaitResumeCancel).toHaveBeenCalledWith({
      sessionId: 's1',
      issueFingerprint: 'usage-limit:s1:reset',
      armedAtMs: 123,
      runtimeAuthRecoveryAttemptId: 'runtime-auth-attempt:exact-1',
      serverId: 'server-a',
    });
    expect(sessionUsageLimitCheckNow).toHaveBeenCalledWith({
      sessionId: 's1',
      agentId: 'codex',
      serverId: 'server-a',
    });
    expect(switchResult).toEqual({ ok: true, result: { ok: true, status: 'waiting' } });
    expect(sessionUsageLimitSwitchAccountNow).toHaveBeenCalledWith({
      sessionId: 's1',
      agentId: 'codex',
      resumePromptMode: 'custom',
      serverId: 'server-a',
    });
    expect(sessionUsageLimitCheckNow).toHaveBeenCalledTimes(1);
  });

  it('does not route mutating reset-credit spend through the safe check-now action', async () => {
    const sessionUsageLimitConsumeResetCredit = vi.fn(async () => ({ ok: true, status: 'waiting' }));
    const executor = createExecutor({ sessionUsageLimitConsumeResetCredit });

    const result = await executor.execute(
      'session.usageLimit.checkNow' as any,
      { sessionId: 's1', provider: 'codex', operation: 'consume_reset_credit' },
      { surface: 'cli' },
    );

    expect(result).toMatchObject({
      ok: false,
      error: 'invalid_parameters',
      errorCode: 'invalid_parameters',
    });
    expect(sessionUsageLimitConsumeResetCredit).not.toHaveBeenCalled();
  });

  it('maps a public birth section into the retained creation placement and projects the acknowledged result', async () => {
    const requests: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
    const executor = createExecutor({ sessionSpawnNew: async request => {
      requests.push(request);
      return { type: 'success', disposition: 'created', sessionId: 'new-session',
        executionTarget: canonicalSessionSpawnInput.executionTarget,
        organizationPlacement: { folderId: 'section-1', tagIds: ['tag-1'] },
        initialInput: { status: 'notRequested' } };
    } });
    const result = await executor.execute('session.spawn_new', {
      ...canonicalSessionSpawnInput,
      organizationPlacement: { sectionId: 'section-1', tagIds: ['tag-1'] },
    }, { surface: 'cli', authority: 'present_user' });
    expect(result).toMatchObject({ ok: true, result: {
      organizationPlacement: { sectionId: 'section-1', tagIds: ['tag-1'] },
    } });
    expect(requests).toHaveLength(1);
    expect(requests[0].organizationPlacement).toEqual({ folderId: 'section-1', tagIds: ['tag-1'] });
    expect(requests[0].admittedInput?.organizationPlacement).toEqual({ folderId: 'section-1', tagIds: ['tag-1'] });
    const spec = getActionSpec('session.spawn_new');
    expect(spec.inputSchema.safeParse({ ...canonicalSessionSpawnInput,
      organizationPlacement: { folderId: 'section-1', tagIds: [] } }).success).toBe(false);
    const rpc = spec.surfaceBindings?.rpc;
    if (!rpc?.decodeInput || !rpc.encodeOutput || !result.ok) throw new Error('Missing admitted spawn/RPC contract');
    const rpcInput = rpc.inputSchema.parse({ ...canonicalSessionSpawnInput,
      organizationPlacement: { folderId: 'section-1', tagIds: ['tag-1'] } });
    expect(spec.inputSchema.parse(rpc.decodeInput(rpcInput))).toMatchObject({
      organizationPlacement: { sectionId: 'section-1', tagIds: ['tag-1'] },
    });
    expect(rpc.outputSchema.parse(rpc.encodeOutput(result.result))).toMatchObject({
      organizationPlacement: { folderId: 'section-1', tagIds: ['tag-1'] },
    });
  });

  it('rejects retired Session spawn fields before the canonical dependency', async () => {
    const sessionSpawnNew = vi.fn(async () => ({ type: 'success' as const }));
    const executor = createExecutor({ sessionSpawnNew });

    const result = await executor.execute(
      'session.spawn_new' as any,
      {
        ...canonicalSessionSpawnInput,
        backendTargetKey: 'backend:codex',
      },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it('preserves a thrown session.spawn_new attempt nonce so CLI callers can resume without resubmitting', async () => {
    const error = Object.assign(new Error('session_spawn_resolve_unsupported'), {
      code: 'session_spawn_resolve_unsupported',
      details: { spawnResponse: { status: 'pending' }, spawnNonce: 'stable-attempt-1' },
    });
    const executor = createExecutor({ sessionSpawnNew: vi.fn(async () => { throw error; }) });

    const res = await executor.execute(
      'session.spawn_new' as any,
      canonicalSessionSpawnInput,
      { surface: 'cli', authority: 'present_user', defaultSessionId: null, actionRequestId: 'attempt-1' },
    );

    expect(res).toMatchObject({
      ok: false,
      error: 'session_spawn_resolve_unsupported',
      failureCause: { errorClass: 'Error', errorCode: null, phase: 'dispatch' },
      details: { spawnNonce: 'stable-attempt-1', accepted: true },
    });
  });

  it('does not expose arbitrary thrown action details while preserving spawn retry details', async () => {
    const error = Object.assign(new Error('action failed'), {
      details: { token: 'do-not-leak' },
    });
    const executor = createExecutor({ sessionSpawnNew: vi.fn(async () => { throw error; }) });
    const res = await executor.execute(
      'session.spawn_new' as any,
      canonicalSessionSpawnInput,
      { surface: 'cli', authority: 'present_user', defaultSessionId: null },
    );

    // Without the host-stamped authority this reached invalid_parameters, which
    // also carries no details and made the assertion vacuous. Keep the canonical
    // witness so the redaction is proven on the real thrown-error path.
    expect(res).toMatchObject({ ok: false, errorCode: 'action_failed', error: 'action failed',
      failureCause: { errorClass: 'Error', errorCode: null, phase: 'dispatch' } });
    expect(res).not.toHaveProperty('details');
    expect(JSON.stringify(res)).not.toContain('do-not-leak');
  });

  it('rejects a legacy built-in backend key before Session spawn', async () => {
    const sessionSpawnNew = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ sessionSpawnNew });

    const res = await executor.execute(
      'session.spawn_new' as any,
      {
        path: '/repo',
        backendTargetKey: 'backend:claude',
        title: 'Canonical backend spawn',
      },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(res).toMatchObject({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it('rejects contradictory structured and Agent spawn targets before calling the spawn dependency', async () => {
    const sessionSpawnNew = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ sessionSpawnNew });

    const res = await executor.execute(
      'session.spawn_new' as any,
      {
        agentId: 'claude',
        backendTarget: {
          kind: 'backend',
          backendId: 'codex',
          sourceKind: 'built_in',
        },
        path: '/repo',
      },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(res).toMatchObject({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it('rejects a legacy configured ACP carrier before Session spawn', async () => {
    const sessionSpawnNew = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ sessionSpawnNew });

    const res = await executor.execute(
      'session.spawn_new' as any,
      {
        agentId: 'customAcp',
        backendTarget: {
          kind: 'backend',
          backendId: 'customAcpRuntimeCarrier',
          configuredBackendId: 'kiro',
          sourceKind: 'configured',
        },
        runtimeDescriptorV1: {
          v: 1,
          agentId: 'kiro',
          agent: {},
        },
        path: '/repo',
      },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(res).toMatchObject({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it('rejects a non-canonical runtime descriptor Agent id before session spawn', async () => {
    const sessionSpawnNew = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ sessionSpawnNew });

    const res = await executor.execute(
      'session.spawn_new' as any,
      {
        backendTargetKey: 'backend:plugin-review-bot',
        runtimeDescriptorV1: {
          v: 1,
          agentId: ' claude ',
          agent: {},
        },
        path: '/repo',
      },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(res).toMatchObject({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it('rejects a legacy ACP runtime descriptor carrier before configured session spawn', async () => {
    const sessionSpawnNew = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ sessionSpawnNew });

    const res = await executor.execute(
      'session.spawn_new' as any,
      {
        backendTarget: {
          kind: 'backend',
          backendId: 'customAcpRuntimeCarrier',
          configuredBackendId: 'kiro',
          sourceKind: 'configured',
        },
        runtimeDescriptorV1: {
          v: 1,
          agentId: 'customAcp',
          agent: {},
        },
        path: '/repo',
      },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(res).toMatchObject({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it('rejects a V1 plugin key and runtime descriptor carrier before Session spawn', async () => {
    const sessionSpawnNew = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ sessionSpawnNew });
    const runtimeDescriptorV1 = {
      v: 1 as const,
      agentId: 'claude',
      agent: {},
    };

    const res = await executor.execute(
      'session.spawn_new' as any,
      {
        backendTargetKey: 'agent:plugin-review-bot',
        runtimeDescriptorV1,
        path: '/repo',
      },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(res).toMatchObject({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it('rejects a V1 plugin key without an explicit runtime carrier before session spawn', async () => {
    const sessionSpawnNew = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ sessionSpawnNew });

    const res = await executor.execute(
      'session.spawn_new' as any,
      {
        backendTargetKey: 'agent:plugin-review-bot',
        path: '/repo',
      },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(res).toMatchObject({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it('rejects combined V1 configured and structured targets before Session spawn', async () => {
    const sessionSpawnNew = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ sessionSpawnNew });
    const backendTarget = {
      kind: 'backend' as const,
      backendId: 'customAcpRuntimeCarrier',
      configuredBackendId: 'kiro',
      sourceKind: 'configured' as const,
    };

    const res = await executor.execute(
      'session.spawn_new' as any,
      {
        backendTargetKey: 'acpBackend:kiro',
        backendTarget,
        path: '/repo',
      },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(res).toMatchObject({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it('rejects a legacy built-in backend key outside the direct-session allowlist', async () => {
    const sessionSpawnNew = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ sessionSpawnNew });

    const res = await executor.execute(
      'session.spawn_new' as any,
      {
        path: '/repo',
        backendTargetKey: 'backend:gemini',
        title: 'Gemini backend spawn',
      },
      { surface: 'cli', defaultSessionId: null },
    );

    expect(res).toMatchObject({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });
    expect(sessionSpawnNew).not.toHaveBeenCalled();
  });

  it('executes session.list via deps.sessionList with the validated query, view, and host scope', async () => {
    const awarenessResult = buildSessionAwarenessListResultV1({
      sessions: [],
      nextCursor: null,
      hasNext: false,
      attentionNextCursor: null,
      attentionHasNext: false,
    });
    const sessionList = vi.fn(async () => awarenessResult);
    const executor = createExecutor({ sessionList });

    const query = {
      v: 1 as const,
      storage: 'active' as const,
      includeInactive: false,
      scope: 'assigned_to_me' as const,
      attention: 'needs_my_attention' as const,
      audiences: { include: [{ kind: 'group' as const, teamId: 'team-1', groupId: 'group-1' }], exclude: [] },
      tagIds: { include: ['tag-1'], exclude: [] },
      cursor: 'cursor_v1_session-1',
      limit: 10,
      includeAttention: true,
    };
    const signal = new AbortController().signal;

    const res = await executor.execute(
      'session.list' as any,
      {
        query,
        view: 'awareness',
      },
      { surface: 'cli', defaultSessionId: null, serverId: 'home-1', signal },
    );

    // The marker is mandatory: an unmarked summary answer here would be a false success.
    expect(res).toEqual({ ok: true, result: awarenessResult });
    expect(sessionList).toHaveBeenCalledWith({
      query,
      view: 'awareness',
      serverId: 'home-1',
      signal,
      context: expect.objectContaining({ surface: 'cli', defaultSessionId: null, serverId: 'home-1', signal }),
    });
  });

  it('preserves cursor zero when reading execution-run streams', async () => {
    const executionRunStreamRead = vi.fn(async () => ({
      ok: true,
      events: [],
      streamId: 'stream-1',
      nextCursor: 0,
      done: false,
    }));
    const executor = createExecutor({
      executionRunStreamRead,
      resolveServerIdForSessionId: (sessionId) => sessionId === 's1' ? 'server-a' : null,
    });

    const res = await executor.execute(
      'execution.run.stream.read' as any,
      {
        sessionId: 's1',
        runId: 'run-1',
        streamId: 'stream-1',
        cursor: 0,
        maxEvents: 128,
      },
      { surface: 'rpc', defaultSessionId: null },
    );

    expect(res).toEqual({
      ok: true,
      result: {
        ok: true,
        events: [],
        streamId: 'stream-1',
        nextCursor: 0,
        done: false,
      },
    });
    expect(executionRunStreamRead).toHaveBeenCalledWith(
      's1',
      {
        runId: 'run-1',
        streamId: 'stream-1',
        cursor: 0,
        maxEvents: 128,
      },
      {
        serverId: 'server-a',
        surface: 'rpc',
        runtimeAccountContext: {
          defaultSessionId: null,
          surface: 'rpc',
          hostReviewedChild: undefined,
          sessionApprovalConsents: null,
          executeHostReviewedChildAction: expect.any(Function),
        },
      },
    );
  });

  it('returns unsupported_action when session.permission.respond is not implemented by deps', async () => {
    const executor = createExecutor({
      readActionsSettings: context => context.actionsSettings ?? ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'session.permission.respond': [context.surface] } }),
       sessionPermissionRespond: undefined as any });

    const res = await executor.execute(
      'session.permission.respond' as any,
      { sessionId: 's1', decision: 'allow' },
      { surface: 'cli', authority: 'present_user', defaultSessionId: null },
    );

    expect(res).toEqual({ ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.permission.respond' });
  });

  it('carries present-user permission turn custody to the session RPC dependency', async () => {
    const sessionPermissionRespond = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ sessionPermissionRespond });

    await expect(executor.execute(
      'session.permission.respond' as any,
      { sessionId: 's1', requestId: 'request-1', turnId: 'turn-1', decision: 'allow' },
      { surface: 'ui', authority: 'present_user', defaultSessionId: null },
    )).resolves.toEqual({ ok: true, result: { ok: true } });

    expect(sessionPermissionRespond).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 's1',
      requestId: 'request-1',
      turnId: 'turn-1',
      decision: 'allow',
    }));
  });

  it('routes a host-stamped mediator plugin to the canonical remote permission owner', async () => {
    // PERM-03: the mediated arm is the plugin's only way to answer, so the
    // Action authority minimum must be Account automation. A present-user
    // requirement here makes the whole remote-permission vertical unreachable.
    const settlement = {
      status: 'applied' as const,
      settlementId: 'settlement-1',
      requestId: 'request-1',
      decision: 'allow' as const,
      effect: { kind: 'allowOnce' as const },
    };
    const sessionPermissionRemoteAction = vi.fn(async () => settlement);
    const executor = createExecutor({
      sessionPermissionRemoteAction,
      resolveServerIdForSessionId: (sessionId) => sessionId === 's1' ? 'server-a' : null,
    } as Partial<ActionExecutorDeps>);
    const input = {
      sessionId: 's1',
      turnId: 'turn-1',
      requestId: 'request-1',
      sourceRef: 'binding-1',
      sourceRevisionOrEpoch: 'rev-1',
      idempotencyKey: 'retry-1',
      actor: { namespace: 'discord', principalId: 'user-1' },
      decision: 'allow' as const,
      scope: 'request' as const,
    };
    const caller = {
      kind: 'plugin' as const,
      pluginId: 'happier.channels',
      contributionLocalId: 'discord',
    };

    const res = await executor.execute(
      'session.permission.remote.respond' as any,
      input,
      { surface: 'plugin', actionCaller: caller },
    );

    expect(res).toEqual({ ok: true, result: settlement });
    expect(sessionPermissionRemoteAction).toHaveBeenCalledWith(expect.objectContaining({
      actionId: 'session.permission.remote.respond',
      caller,
      serverId: 'server-a',
      input: expect.objectContaining({
        sessionId: 's1',
        turnId: 'turn-1',
        requestId: 'request-1',
        decision: 'allow',
        scope: 'request',
      }),
    }));
    // The mediator identity still comes only from host-stamped provenance:
    // an anonymous plugin caller never reaches the owner.
    expect(await executor.execute(
      'session.permission.remote.respond' as any,
      input,
      {
        surface: 'plugin',
        actionCaller: { kind: 'plugin', pluginId: 'happier.channels' },
      },
    )).toEqual({
      ok: false,
      errorCode: 'plugin_action_caller_required',
      error: 'plugin_action_caller_required',
    });
    expect(sessionPermissionRemoteAction).toHaveBeenCalledTimes(1);
  });

  it('routes a host-stamped mediator plugin to the canonical remote user-action answer owner', async () => {
    const sessionPermissionRemoteAction = vi.fn(async () => ({
      status: 'applied' as const,
      requestId: 'question-1',
    }));
    const executor = createExecutor({
      sessionPermissionRemoteAction,
      resolveServerIdForSessionId: (sessionId) => sessionId === 's1' ? 'server-a' : null,
    } as Partial<ActionExecutorDeps>);
    const input = {
      sessionId: 's1',
      turnId: 'turn-1',
      requestId: 'question-1',
      sourceRef: 'binding-1',
      sourceRevisionOrEpoch: 'rev-1',
      answers: [{ questionIndex: 0, values: ['release'] }],
    };
    const caller = {
      kind: 'plugin' as const,
      pluginId: 'happier.channels',
      contributionLocalId: 'discord',
    };

    await expect(executor.execute(
      'session.user_action.remote.answer' as any,
      input,
      { surface: 'plugin', actionCaller: caller },
    )).resolves.toEqual({ ok: true, result: { status: 'applied', requestId: 'question-1' } });
    expect(sessionPermissionRemoteAction).toHaveBeenCalledWith(expect.objectContaining({
      actionId: 'session.user_action.remote.answer',
      caller,
      serverId: 'server-a',
      input,
    }));
  });

  it('lets a host-stamped mediator plugin revoke its own remote grant', async () => {
    // PERM-10: owner UI and the stamped mediator share this Action; the
    // caller-scoping decision belongs to the owner below the authority gate.
    const sessionPermissionRemoteAction = vi.fn(async () => ({
      status: 'revoked' as const,
      grantId: 'grant-1',
    }));
    const executor = createExecutor({
      sessionPermissionRemoteAction,
      resolveServerIdForSessionId: () => null,
    } as Partial<ActionExecutorDeps>);
    const caller = {
      kind: 'plugin' as const,
      pluginId: 'happier.channels',
      contributionLocalId: 'discord',
    };

    await expect(executor.execute(
      'session.permission.remote.grants.revoke' as any,
      { sessionId: 's1', turnId: 'turn-1', requestId: 'request-1', grantId: 'grant-1' },
      { surface: 'plugin', actionCaller: caller },
    )).resolves.toEqual({
      ok: true,
      result: { status: 'revoked', grantId: 'grant-1' },
    });
    expect(sessionPermissionRemoteAction).toHaveBeenCalledWith(expect.objectContaining({
      actionId: 'session.permission.remote.grants.revoke',
      caller,
    }));
  });

  it('requires an attributable plugin contribution for remote permission pending reads', async () => {
    const sessionPermissionRemoteAction = vi.fn(async () => ({ requests: [], truncated: false }));
    const executor = createExecutor({ sessionPermissionRemoteAction } as Partial<ActionExecutorDeps>);

    await expect(executor.execute('session.permission.remote.pending.list' as any, {
      sessionId: 's1',
      sourceRef: 'binding-1',
      sourceRevisionOrEpoch: 'rev-1',
    }, {
      surface: 'plugin',
      actionCaller: { kind: 'plugin', pluginId: 'happier.channels' },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'plugin_action_caller_required',
      error: 'plugin_action_caller_required',
    });
    expect(sessionPermissionRemoteAction).not.toHaveBeenCalled();
  });

  it.each(['ask', 'allow', 'deny'] as const)(
    'applies %s policy to plugin automation responding to Session permissions',
    async mode => {
      // Approved seven-rule model: a plugin gets an ordinary Ask default,
      // which the person can waive or replace with Deny; never a human floor.
      const actionId = 'session.permission.respond';
      const responses: string[] = [];
      const approvals: string[] = [];
      const executor = createExecutor({
        sessionPermissionRespond: async ({ sessionId }) => { responses.push(sessionId); return { ok: true }; },
        approvalsCreate: async ({ request }) => { approvals.push(request.actionId); return { artifactId: 'permission-approval' }; },
      });
      const actionsSettings = normalizeActionsSettingsV1(mode === 'allow'
        ? { v: 1, approvalWaivedSurfaces: { [actionId]: ['plugin'] } }
        : mode === 'deny'
          ? { v: 1, actions: { [actionId]: { disabledSurfaces: ['plugin'] } } }
          : { v: 1 });
      const result = await executor.execute(actionId, { sessionId: 's1', decision: 'allow' }, {
        surface: 'plugin', authority: 'account_automation', serverId: 'home', actionsSettings,
        actionRequestId: 'plugin-permission-response',
        actionCaller: { kind: 'plugin', pluginId: 'acme.test', contributionLocalId: 'automation',
          sourceCustody: { kind: 'managed', immutableGenerationId: 'automation-generation', installSource: 'npm' } },
      });
      if (mode === 'ask') {
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: {
          kind: 'approval_request_created', artifactId: 'permission-approval', actionId,
        } });
        expect(approvals).toEqual([actionId]);
        expect(responses).toEqual([]);
      } else if (mode === 'allow') {
        expect(result).toEqual({ ok: true, result: { ok: true } });
        expect(approvals).toEqual([]);
        expect(responses).toEqual(['s1']);
      } else {
        expect(result).toMatchObject({ ok: false, errorCode: 'action_disabled' });
        expect(approvals).toEqual([]);
        expect(responses).toEqual([]);
      }
    },
  );

  it('rejects API automation from responding to session permissions even with approval waived', async () => {
      const sessionPermissionRespond = vi.fn(async () => ({ ok: true }));
      const executor = createExecutor({ sessionPermissionRespond });

      const res = await executor.execute(
        'session.permission.respond',
        { sessionId: 's1', decision: 'allow' },
        {
          surface: 'api',
          authority: 'account_automation',
          defaultSessionId: null,
          actionCaller: { kind: 'host' },
          actionsSettings: normalizeActionsSettingsV1({ v: 1,
            approvalWaivedSurfaces: { 'session.permission.respond': ['api'] } }),
        },
      );

      expect(res).toEqual({
        ok: false,
        errorCode: 'present_user_required',
        error: 'present_user_required',
      });
      expect(sessionPermissionRespond).not.toHaveBeenCalled();
  });

  it('rejects API automation from answering a present-user action request', async () => {
    const sessionUserActionAnswer = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ sessionUserActionAnswer });

    const res = await executor.execute(
      'session.user_action.answer',
      { sessionId: 's1', requestId: 'request-1', decision: 'approve' },
      {
        surface: 'api',
        authority: 'account_automation',
        defaultSessionId: null,
        actionCaller: { kind: 'host' },
      },
    );

    expect(res).toEqual({
      ok: false,
      errorCode: 'present_user_required',
      error: 'present_user_required',
    });
    expect(sessionUserActionAnswer).not.toHaveBeenCalled();
  });

  it('drops cross-kind permission extras and keeps the released question compatibility field', async () => {
    const permission = vi.fn<NonNullable<ActionExecutorDeps['sessionPermissionRespond']>>(async () => ({ ok: true }));
    const question = vi.fn<NonNullable<ActionExecutorDeps['sessionUserActionAnswer']>>(async () => ({ ok: true }));
    const executor = createExecutor({ sessionPermissionRespond: permission, sessionUserActionAnswer: question });
    const person = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
    expect(await executor.execute('session.permission.respond', {
      sessionId: 's1', requestId: 'p1', decision: 'allow', answers: { 'Continue?': ['Yes'] }, answerDetails: {},
    }, person)).toMatchObject({ ok: true });
    expect(permission.mock.calls[0]?.[0]).not.toHaveProperty('answers');
    expect(permission.mock.calls[0]?.[0]).not.toHaveProperty('answerDetails');

    const answer = { sessionId: 's1', requestId: 'q1', turnId: 'turn-1', answers: [{ question: 'Continue?', values: ['Yes'] }] };
    expect(await executor.execute('session.user_action.answer', { ...answer, allowedTools: ['Read'] }, person))
      .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(await executor.execute('session.user_action.answer', { ...answer, updatedPermissions: [] }, person))
      .toMatchObject({ ok: true });
    expect(question.mock.calls[0]?.[0]).toMatchObject({ turnId: 'turn-1', updatedPermissions: [] });
  });

  it('lets only a present person give a question away or take it back', async () => {
    const question = vi.fn<NonNullable<ActionExecutorDeps['sessionUserActionAnswer']>>(async () => ({ ok: true }));
    const executor = createExecutor({ sessionUserActionAnswer: question });
    const occurrence = { sessionId: 'worker', requestId: 'q1', requestCreatedAt: 200 };
    const give = { ...occurrence, disposition: 'hand_over',
      handover: { to: { kind: 'session', sessionId: 'bot' }, message: { localId: 'm1' } } };
    const takeBack = { ...occurrence, disposition: 'take_back', handoverLocalId: 'm1' };
    for (const change of [give, takeBack]) {
      expect(await executor.execute('session.user_action.answer', change, {
        surface: 'agent', authority: 'account_automation', sessionListAccess: 'current_session', defaultSessionId: 'manager',
        actionCaller: { kind: 'session', sessionId: 'manager', starterDepth: 0, turnDepth: 1 }, actionRequestId: 'give-1',
        sessionInputSource: { sourceSessionId: 'manager', sourceTurnId: 'turn-1' },
      })).toMatchObject({ ok: false, errorCode: 'present_user_required' });
    }
    expect(question).not.toHaveBeenCalled();
    for (const change of [give, takeBack]) {
      expect(await executor.execute('session.user_action.answer', change,
        { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } })).toMatchObject({ ok: true });
      expect(question.mock.lastCall?.[0]).toMatchObject(change);
    }
  });

  it('passes exact plugin question occurrences, Session answers and pass-up to the question owner', async () => {
    const requests: Parameters<NonNullable<ActionExecutorDeps['sessionUserActionAnswer']>>[0][] = [];
    // The Session RPC adapter is the boundary; manager policy is deliberately
    // absent here because the receiving question owner alone decides it.
    const executor = createExecutor({
      sessionUserActionAnswer: async request => { requests.push(request); return { ok: false, errorCode: 'present_user_required' }; },
      readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: { 'session.user_action.answer': { approvalRequiredSurfaces: [context.surface] } } }),
    });
    const caller = { kind: 'session', sessionId: 'manager', starterDepth: 0, turnDepth: 1 } as const;
    for (const response of [{ answers: [{ question: 'Continue?', values: ['Yes'] }] }, { disposition: 'pass_up' }]) {
      const result = await executor.execute('session.user_action.answer', { sessionId: 'worker', requestId: 'q1', ...response }, {
        surface: 'agent', authority: 'account_automation', actionCaller: caller, sessionListAccess: 'current_session',
        defaultSessionId: 'manager', actionRequestId: 'answer-1',
        sessionInputSource: { sourceSessionId: 'manager', sourceTurnId: 'turn-1' },
      });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'present_user_required' });
    }
    const pluginCaller = { kind: 'plugin', pluginId: 'example', initiatingCaller: caller } as const;
    const origin = { v: 1 as const, caller, sourceTurnId: 'turn-1', requestId: 'answer-plugin', callerPermissionMode: null };
    const pluginContext = {
      surface: 'plugin', authority: 'account_automation', actionCaller: pluginCaller, sessionListAccess: 'current_session',
      defaultSessionId: 'manager', readSessionActionRpcOrigin: () => origin,
    } as const;
    const workerQuestion = { sessionId: 'worker', requestId: 'q1' };
    const answer = { ...workerQuestion, answers: [{ question: 'Continue?', values: ['Yes'] }] };
    const passUp = { ...workerQuestion, disposition: 'pass_up' };
    for (const response of [{ ...answer, requestCreatedAt: 200 }, answer, passUp]) {
      const result = await executor.execute('session.user_action.answer', response, pluginContext);
      expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'present_user_required' });
    }
    expect(await executor.execute('session.user_action.answer', { ...passUp, requestCreatedAt: 200 }, pluginContext))
      .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(await executor.execute('session.user_action.answer', { sessionId: 'worker', requestId: 'q1', disposition: 'pass_up' }, {
      surface: 'agent', authority: 'account_automation', actionCaller: caller, sessionListAccess: 'current_session',
      defaultSessionId: 'worker', actionRequestId: 'answer-internal', bypassApprovals: true,
      sessionInputSource: { sourceSessionId: 'manager', sourceTurnId: 'turn-1', via: 'action' },
    })).toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(requests).toHaveLength(6);
    expect(requests[0]?.context?.actionCaller).toEqual(caller);
    expect(requests[1]).toMatchObject({ sessionId: 'worker', requestId: 'q1', disposition: 'pass_up' });
    expect(requests[2]).toMatchObject({ ...answer, requestCreatedAt: 200, context: { actionCaller: pluginCaller } });
    expect(requests[3]).toMatchObject(answer);
    expect(requests[3]).not.toHaveProperty('requestCreatedAt');
    expect(requests[4]).toMatchObject(passUp);
  });

  it('carries the triggering occurrence to the question owner even if the workflow answers by reused id', async () => {
    const activeOccurrence = 200;
    const executor = createExecutor({
      sessionUserActionAnswer: async request => request.requestCreatedAt === undefined || request.requestCreatedAt === activeOccurrence
        ? { ok: true }
        : { ok: false, errorCode: 'permission_request_not_found' },
    });
    const reply = { sessionId: 's1', requestId: 'q1', turnId: 'turn-1', answers: [{ question: 'Continue?', values: ['Yes'] }] };
    const run = (occurredAt: number, input: Omit<typeof reply, 'turnId'> & { turnId?: string; requestCreatedAt?: number } = reply) => executor.execute('session.user_action.answer', input, {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      workflowAutomationCause: {
        kind: 'trigger', triggerKind: 'sessionLifecycle', triggerId: 'trigger-1', triggerRevision: 1,
        occurrenceKey: 'occurrence-1', occurredAt,
        evidence: { event: 'userActionRequired', sourceSessionId: 's1', sourceTurnId: 'turn-1',
          requestId: 'q1', requestKind: 'user_action', attentionKind: 'decision', policy: { kind: 'everyMatch' } },
      },
    });
    expect(await run(activeOccurrence)).toMatchObject({ ok: true, result: { ok: true } });
    expect(await run(100)).toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
    expect(await run(100, { ...reply, requestCreatedAt: activeOccurrence }))
      .toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
    // "Answer the question" may leave out the turn; the answer still belongs to the question that started the Run.
    const { turnId: _turnId, ...withoutTurn } = reply;
    expect(await run(activeOccurrence, withoutTurn)).toMatchObject({ ok: true, result: { ok: true } });
    expect(await run(100, withoutTurn)).toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
  });

  it('does not delegate answers from descriptive, missing or bypassed Session proof', async () => {
    const sessionUserActionAnswer = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({
      readActionsSettings: context => context.actionsSettings ?? ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'session.user_action.answer': [context.surface] } }),
       sessionUserActionAnswer });
    const caller = { kind: 'session', sessionId: 'manager', starterDepth: 0, turnDepth: 1 } as const;
    const context: ActionExecutorContext = { surface: 'agent', authority: 'account_automation', actionCaller: caller,
      defaultSessionId: 'manager', actionRequestId: 'answer-1',
      sessionInputSource: { sourceSessionId: 'manager', sourceTurnId: 'turn-1', via: 'action' } };
    for (const invalid of [
      { ...context, sessionInputSource: undefined },
      { ...context, sessionInputSource: { sourceSessionId: 'stranger', sourceTurnId: 'turn-1', via: 'action' as const } },
      { ...context, actionRequestId: undefined },
      { ...context, actionCaller: { kind: 'plugin' as const, pluginId: 'example', initiatingCaller: caller } },
      { ...context, actionCaller: { kind: 'plugin' as const, pluginId: 'example', initiatingCaller: caller },
        readSessionActionRpcOrigin: () => null },
      { ...context, sessionInputSource: undefined, bypassApprovals: true },
    ]) {
      expect(await executor.execute('session.user_action.answer', { requestId: 'q1', disposition: 'pass_up' }, invalid))
        .toMatchObject({ ok: false, errorCode: 'present_user_required' });
    }
    expect(await executor.execute('session.user_action.answer', { requestId: 'q1', disposition: 'pass_up' },
      { ...context, signal: AbortSignal.abort() })).toMatchObject({ ok: false, errorCode: 'cancelled' });
    expect(sessionUserActionAnswer).not.toHaveBeenCalled();
  });

  it('requests human consent for a plugin action answer through the default approval policy', async () => {
    const sessionUserActionAnswer = vi.fn(async () => ({ ok: true }));
    const approvalsCreate = vi.fn<NonNullable<ActionExecutorDeps['approvalsCreate']>>(async () => ({ artifactId: 'human-answer-approval' }));
    const readApprovalSettings: NonNullable<ActionExecutorDeps['readActionsSettings']> = context =>
      context.actionsSettings ?? normalizeActionsSettingsV1({ v: 1 });
    const executor = createExecutor({ sessionUserActionAnswer, approvalsCreate, readActionsSettings: readApprovalSettings });
    const input = { requestId: 'request-1', decision: 'approve' };
    expect(await createExecutor({ sessionUserActionAnswer, readActionsSettings: readApprovalSettings }).execute('session.user_action.answer', input, {
      surface: 'plugin', authority: 'account_automation', defaultSessionId: 's1',
      actionCaller: { kind: 'plugin', pluginId: 'acme.test' },
    })).toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
    expect(await executor.execute('session.user_action.answer', input, {
      surface: 'plugin', authority: 'account_automation', defaultSessionId: 's1',
      actionCaller: { kind: 'plugin', pluginId: 'acme.test' },
      actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'session.user_action.answer': ['plugin'] } }),
    })).not.toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(approvalsCreate).not.toHaveBeenCalled();
    sessionUserActionAnswer.mockClear();
    const result = await executor.execute('session.user_action.answer', input, {
      surface: 'plugin', authority: 'account_automation', serverId: 'home-1', defaultSessionId: 's1',
      actionRequestId: 'plugin-answer-request-1',
      actionCaller: { kind: 'plugin', pluginId: 'acme.test', contributionLocalId: 'answers',
        sourceCustody: { kind: 'managed', immutableGenerationId: 'answers-generation-1', installSource: 'npm' } },
    });
    expect(result).toEqual({ ok: true, result: {
      kind: 'approval_request_created', artifactId: 'human-answer-approval', actionId: 'session.user_action.answer',
    } });
    expect(approvalsCreate).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({
      actionId: 'session.user_action.answer', actionArgs: { ...input, sessionId: 's1' },
      approval: expect.objectContaining({ flow: 'deferred' }),
      executionOriginV1: expect.objectContaining({ authority: 'account_automation', sessionId: 's1' }),
    }) }));
    expect(sessionUserActionAnswer).not.toHaveBeenCalled();
  });

  it('returns unsupported_action when session.user_action.answer is not implemented by deps', async () => {
    const executor = createExecutor({
      readActionsSettings: context => context.actionsSettings ?? ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'session.user_action.answer': [context.surface] } }),
       sessionUserActionAnswer: undefined as any });

    const res = await executor.execute(
      'session.user_action.answer' as any,
      { sessionId: 's1', decision: 'approve' },
      { surface: 'cli', authority: 'present_user', defaultSessionId: null },
    );

    expect(res).toEqual({ ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.user_action.answer' });
  });

  it('preserves a daemon switch refusal outside the receipt contract', async () => {
    const errorCode = 'connected_service_auth_switch_handler_unavailable';
    const executor = createExecutor({
      sessionStatusGet: async () => ({ session: { machineId: 'machine' } }),
      sessionConnectedServicesAuthSet: async () => ({ ok: false, errorCode, error: errorCode }),
    });
    expect(await executor.execute('session.connected_services_auth.set', {
      sessionId: 's1', machineId: 'machine',
      routing: { agentId: 'external-agent', bindings: { v: 2, bindingsByServiceId: {} } },
    }, {
      surface: 'cli', defaultSessionId: 's1',
      actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'session.connected_services_auth.set': ['cli'] } }),
    })).toMatchObject({ ok: false, errorCode });
  });

  it('discovers current-Session controls for Agent and MCP and honors Off, Ask and Allowed independently', async () => {
    const { resolveSocketRpcSessionAuthorization } = await import('../rpc/socket.js');
    for (const id of ['session.permission.remote.grants.list', 'session.permission.remote.grants.revoke'] as const) {
      expect(resolveSocketRpcSessionAuthorization(id)).toMatchObject({ actionId: id, routeToSessionOwnerDaemon: true });
    }
    const requests = [
      { id: 'session.permission.remote.grants.list', input: { sessionId: 's1' } },
      { id: 'session.permission.remote.grants.revoke', input: { sessionId: 's1', turnId: 'turn', requestId: 'request', grantId: 'grant' } },
      { id: SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, input: { sessionId: 's1', configId: 'effort', valueId: 'high' } },
      { id: 'session.connected_services_auth.set', input: { sessionId: 's1', machineId: 'machine',
        routing: { agentId: 'external-agent', bindings: { v: 2, bindingsByServiceId: {} } } } },
    ] as const;
    let effects = 0;
    const executor = createExecutor({
      sessionPermissionRemoteAction: async args => {
        effects++;
        return args.actionId === 'session.permission.remote.grants.list' ? { grants: [], nextCursor: null }
          : { status: 'revoked', grantId: 'grant' };
      },
      sessionStatusGet: async () => ({ session: { machineId: 'machine' } }),
      sessionConfigOptionSet: async ({ sessionId, configId, valueId }) => {
        effects++;
        return { sessionId, configId, valueId, metadataVersion: 2 };
      },
      sessionConnectedServicesAuthSet: async () => { effects++; return { ok: true, action: 'metadata_updated' }; },
    });
    for (const surface of ['agent', 'mcp'] as const) {
      const discovered = listActionSpecsForCatalogSurface({ surface }).map(spec => spec.id);
      const context = { surface, defaultSessionId: 's1' };
      for (const { id, input } of requests) {
        expect(discovered, id).toContain(id);
        const before = effects;
        const off = normalizeActionsSettingsV1({ v: 1, actions: { [id]: { disabledSurfaces: [surface] } } });
        expect(await executor.execute(id, input, { ...context, actionsSettings: off }))
          .toMatchObject({ ok: false, errorCode: 'action_disabled' });
        const ask = normalizeActionsSettingsV1({ v: 1, actions: { [id]: { approvalRequiredSurfaces: [surface] } } });
        expect(isApprovalRequiredByActionsSettings(id, ask, { surface }, undefined, undefined, input)).toBe(true);
        const prepared = await executor.prepare(id, input, { ...context, actionsSettings: ask });
        expect(prepared.kind).toBe('settled');
        expect(effects).toBe(before);
        const allowed = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [id]: [surface] } });
        const result = await executor.execute(id, input, { ...context, actionsSettings: allowed });
        expect(result, `${id}:${JSON.stringify(result)}`).toMatchObject({ ok: true });
        expect(effects).toBe(before + 1);
        expect(await executor.execute('session.mode.set', { sessionId: 's1', modeId: 'default' }, { ...context, actionsSettings: off }))
          .toMatchObject({ ok: true });
      }
    }
  });
});

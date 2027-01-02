import { describe, expect, it, vi } from 'vitest';
import { homedir } from 'node:os';
import {
  API_TOKEN_FULL_GRANT_V1,
  EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
  openWorkflowAcceptedSnapshotStoredEnvelopeV1,
  openWorkflowCheckpointStoredEnvelopeV1,
  openWorkflowProgressStoredEnvelopeV1,
  parseWorkflowStoredContentEnvelopeV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowRunAcceptedEnvelopesV1,
  sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowFinalResultStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
  validateWorkflowDefinition,
  measureExternalActionResultResponseEnvelopeUtf8BytesV1,
  materializeWorkflowAcceptedSnapshotV1,
  type WorkflowRunRecipientCensusResponseV1,
} from '@happier-dev/protocol';

import { createWorkflowRunActionOwner as createRunOwner } from './workflowRunActions';
import { doesWorkflowImmediateEligibleStepTargetSession } from '@/daemon/workflows/coordinator';
import type { WorkflowProgressEnvelopeV1, WorkflowRunInvocationIndexV1, WorkflowWorkspaceProgressV1 } from '@happier-dev/protocol/workflows';
import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { createWorkflowRunStorageTestkit } from '@/daemon/workflows/workflowRunStorage.testkit';
import { prepareApprovalRequest } from '@happier-dev/protocol/actions/executor/approvalPreparation';
import { resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createActionAutomationPortV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { describeApprovalActionFields } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { MACHINES_COMMAND_RUN_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { DelegateStartInputSchema } from '@happier-dev/protocol/actions/specs/executionRuns';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { formatWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { WorkflowPluginSourceV1Schema } from '@happier-dev/protocol/workflows/workflowPluginSourceContractV1';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { resolveApprovalRequesterConfirmationV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { WorkflowRunSummaryV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { withSessionWorkCapacity } from '@/mcp/runtime/sessionWorkCapacity';
import type { HappyMcpSessionClient } from '@/mcp/startHappyServer';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { readSessionWorkCapacityV1, writeSessionWorkCapacityLimitV1ToMetadata } from '@happier-dev/protocol/sessions/work/workCapacityV1';

const definition = {
  version: 1 as const,
  defaults: { agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
  blocks: ['work'],
};

// Account/session reads and machine catalogs are external host boundaries. The
// real materializer and ORC admission logic remain underneath these opened facts.
function plainRunKeyCensus(runId: string, version = 1): WorkflowRunRecipientCensusResponseV1 {
  // Same plain owner census as workflowRunStorage.testkit: no client keys.
  return { runId, ownerAccountId: 'account-1',
    ownerAccountCurrentness: { mode: 'plain', version, contentKeyFingerprint: null },
    encryptionMode: 'plain', access: 'owner', visibleTeamId: null,
    dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [],
  };
}

const resolveCallingSessionStart: NonNullable<Parameters<typeof createActionExecutor>[0]['resolveAgentStartContext']> = async () => ({
      caller: { kind: 'session', sessionId: 'calling-session', starterDepth: 0, turnDepth: 0 },
      baseline: { machineId: 'machine-1', directory: '/repo', configuration: {
        agentTarget: definition.defaults.agentTarget, permissionMode: 'default',
      } },
      workDepthLimit: 8, callerPermissionCeiling: 'safe-yolo', roles: {}, ledSubtreeSessionIds: [],
    });

function createWorkflowRunActionOwner(deps: Parameters<typeof createRunOwner>[0]) {
  return createRunOwner({
    resolveRunReportPolicy: async () => ({ preset: 'important' }),
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    resolveAgentStartContext: resolveCallingSessionStart,
    ...deps,
    // Complete the genuine storage boundary response shape while preserving
    // each test's stored bytes, rows, explicit census and transport behavior.
    storage: { execute: async (operation, options) => {
      const response = await deps.storage.execute(operation, options);
      if (!response || typeof response !== 'object' || Array.isArray(response)) return response;
      if ((operation.operation === 'get' || operation.operation === 'wait')
        && 'run' in response && response.run && typeof response.run === 'object'
        && 'id' in response.run && typeof response.run.id === 'string') {
        return { ...response, ...('keyCensus' in response ? {} : { keyCensus: plainRunKeyCensus(response.run.id) }) };
      }
      if (operation.operation === 'list' && 'runs' in response && Array.isArray(response.runs)) {
        const keyCensusByRunId = Object.fromEntries(response.runs.flatMap((run: unknown) =>
          run && typeof run === 'object' && 'id' in run && typeof run.id === 'string' ? [[run.id, plainRunKeyCensus(run.id)]] : []));
        return { ...response, ...('keyCensusByRunId' in response ? {} : { keyCensusByRunId }) };
      }
      return response;
    } },
  });
}

const STORED_ROOT_ID = '66666666-6666-4666-8666-666666666666';

/**
 * A recorded leaf is current only below its Run's stored root frame, which
 * every real Run admits first. The root is a genuine stored row beside each
 * test's leaves; the storage boundary stays the caller's.
 */
function withStoredRoot(runId: string, execute: Parameters<typeof createRunOwner>[0]['storage']['execute']): typeof execute {
  const index = { id: STORED_ROOT_ID, runId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0',
    contentRevision: '0', lifecycle: 'completed' as const, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
  const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
    mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId: STORED_ROOT_ID,
      sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
    progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root', invocationPath: { blockId: '$root', scope: [] },
      attempt: '0', logicalInvocationRecordId: STORED_ROOT_ID },
  }));
  return async (operation, options) => {
    if (operation.operation === 'invocations.get' && operation.invocationId === STORED_ROOT_ID) {
      return { invocation: { index, contentEnvelope, parentRevision: 0 } };
    }
    const response = await execute(operation, options);
    if (operation.operation !== 'invocations.list' || !response || typeof response !== 'object'
      || !('invocations' in response) || !Array.isArray(response.invocations)) return response;
    if (Array.isArray(operation.invocationIds) && !operation.invocationIds.includes(STORED_ROOT_ID)) return response;
    const pageEnvelopes = 'progressEnvelopesByInvocationId' in response ? response.progressEnvelopesByInvocationId : undefined;
    return { ...response, invocations: [index, ...response.invocations],
      ...(operation.progressEnvelopes === true ? { progressEnvelopesByInvocationId: {
        ...(typeof pageEnvelopes === 'object' && pageEnvelopes !== null ? pageEnvelopes : {}),
        [index.id]: contentEnvelope,
      } } : {}) };
  };
}

/** One stored page as the Home answers it: only the selected rows, their envelopes beside them when asked for. */
function storedInvocationPage(operation: Readonly<Record<string, unknown>>,
  rows: readonly Readonly<{ index: Readonly<{ id: string }>; contentEnvelope: unknown }>[],
  page: Readonly<{ parentRevision: number; nextCursor?: string }>) {
  const { invocationIds } = operation;
  const selected = Array.isArray(invocationIds) ? rows.filter(row => invocationIds.includes(row.index.id)) : rows;
  return { ...page, invocations: selected.map(row => row.index),
    ...(operation.progressEnvelopes === true ? {
      progressEnvelopesByInvocationId: Object.fromEntries(selected.map(row => [row.index.id, row.contentEnvelope])),
    } : {}) };
}

describe('workflow Run Actions', () => {
  it.each([
    { startedBy: 'user', person: true },
    { startedBy: 'agent', person: false },
    { startedBy: undefined, person: false },
    // The App sent the plugin's Action that the person pressed on a page; its code starts the Run.
    { startedBy: 'user', person: true, page: 'pressed' },
    { startedBy: undefined, person: false, page: 'pressed' },
    // An Action that the pressed Action calls is not what the person pressed.
    { startedBy: 'user', person: false, page: 'called by the pressed Action' },
    // For one Session the receiving host records the press itself as the request behind the Run.
    { startedBy: 'user', person: true, page: 'pressed', cause: 'this press' },
    { startedBy: undefined, person: false, page: 'pressed', cause: 'this press' },
    { startedBy: 'user', person: false, page: 'called by the pressed Action', cause: 'this press' },
    { startedBy: 'user', person: false, page: 'pressed', cause: 'another request' },
    { startedBy: 'user', person: false, page: 'pressed', cause: 'another person' },
    { startedBy: 'user', person: false, page: 'pressed', cause: 'another Home' },
    { startedBy: 'user', person: false, page: 'pressed', cause: 'a message' },
    { startedBy: 'user', person: false, page: 'pressed', cause: 'nobody named' },
    { startedBy: 'user', person: false, cause: 'this press' },
  ] as const)('lets a plugin Run begun by $startedBy ($page, recorded: $cause) on another Account’s Machine ask its requester for a save: $person', async row => {
    const { startedBy, person } = row;
    const page = 'page' in row ? row.page : undefined;
    const cause = 'cause' in row ? row.cause : undefined;
    const pageCaller = { kind: 'plugin' as const, pluginId: 'acme.panel', contributionLocalId: 'page', ...(startedBy ? { startedBy } : {}) };
    const runId = '77777777-7777-4777-8777-777777777790';
    const target = { kind: 'machine' as const, machineId: 'machine-1', project: { machineId: 'machine-1', directory: '/repo' } };
    let acceptedEnvelope: unknown;
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1',
      storage: { execute: async operation => {
        if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
        acceptedEnvelope = operation.acceptedEnvelope;
        return { kind: 'created', run: WorkflowRunSummaryV1Schema.parse({ id: runId, sourceArtifactId: null,
          attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
          ownerAccountId: 'account-1', visibleTeamId: null, origin: { kind: 'direct' }, state: 'queued', revision: 0,
          machineId: 'machine-1', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
          availability: { pause: true, resumeBoundary: false, restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }) };
      } },
      definitions: { get: async () => { throw new Error('inline_definition_only'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { ...target.project, checkoutRootPath: '/repo' } } }),
      isAcceptedAuthorizationCurrent: async () => true,
    });
    // Home verified this request for account-1; another Account owns the Machine.
    await owner.execute({ actionId: 'workflow.run.start', input: { runId, source: { kind: 'inline', definition: { version: 1, defaults: {},
      blocks: [{ kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] } }] } } }, context: {
      surface: 'plugin', authority: 'account_automation', callerPermissionMode: 'default', serverId: 'home', serverIdentityId: 'home',
      runtimeAccountId: 'account-1', actionRequestId: 'plugin-start', externalActionTarget: target,
      ...(cause ? { actionRequestAttributionV1: {
        requestRef: cause === 'another request' ? 'earlier-request' : 'plugin-start',
        requester: cause === 'nobody named' ? null : { serverId: cause === 'another Home' ? 'other-home' : 'home',
          accountId: cause === 'another person' ? 'account-2' : 'account-1' },
        persona: { serverId: 'home', sessionId: 'session-1' },
        origin: cause === 'a message' ? { kind: 'session' as const, session: { serverId: 'home', sessionId: 'session-1' }, messageId: 'message-1' } : null,
      } } : {}),
      actionCaller: { kind: 'plugin', pluginId: 'acme.panel', contributionLocalId: 'start',
        sourceCustody: { kind: 'development', registeredRootId: 'panel' },
        ...(page === undefined ? startedBy ? { startedBy } : {} : { initiatingCaller: page === 'pressed' ? pageCaller
          : { kind: 'plugin', pluginId: 'acme.panel', contributionLocalId: 'outer', initiatingCaller: pageCaller } }) },
      externalActionExecutionAuthorization: { v: 1, token: 'home-receipt', binding: {
        actionId: page === undefined ? 'workflow.run.start' : 'action.invoke', requestId: 'plugin-start', accountId: 'account-1', custodianAccountId: 'machine-owner',
        authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: 'home', machineId: 'machine-1', installationId: 'installed',
        accountEncryptionMode: 'plain', admittedMachineRole: 'use', requestEnvelopeDigest: 'a'.repeat(43), target,
      }, requesterAccountProjection: { accountId: 'account-1', accountEncryptionMode: 'plain', isCurrent: async () => true } as never },
    } });
    const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope) });
    if (accepted.kind !== 'available') throw new Error('accepted_snapshot_unavailable');
    const { authorization, origin } = accepted.content;
    expect(authorization.principal).toMatchObject({ kind: 'plugin', pluginId: 'acme.panel' });
    expect(origin?.authenticatedStarterV1?.requester).toEqual(person ? { serverId: 'home', accountId: 'account-1' } : undefined);
    const step = buildWorkflowActionContext({ runId, authorization, origin });
    if (!step.actionCaller) throw new Error('Expected the Workflow step caller');
    expect('startApprovedByOwner' in step.actionCaller).toBe(person);
    // A recorded request names whom a question goes to, whether or not they pressed.
    if (!cause) expect(resolveApprovalRequesterConfirmationV1({ actionId: 'artifact.create', required: false, input: {},
      context: { ...step, serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account-1' } }).ok).toBe(person);
  });

  it.each([
    { source: 'saved', ask: true },
    { source: 'inline', ask: true },
    { source: 'saved', ask: false },
    { source: 'inline', ask: false },
  ] as const)('uses the lead’s admitted share for a $source Workflow (Ask: $ask)', async ({ source, ask }) => {
    const runId = '72111111-1111-4111-8111-111111111117';
    const actionId = WORKFLOW_RUN_START_ACTION_ID_V1;
    const sessionId = 'calling-session';
    const project = { machineId: 'machine-1', directory: '/repo' };
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const authored = { version: 1, defaults: definition.defaults, blocks: [
      { kind: 'step', id: 'check', document: { text: 'Check the work', references: [], attachments: [] },
        input: [], result: { kind: 'text' } },
    ] };
    const checked = validateWorkflowDefinition(authored);
    if (!checked.valid || !checked.normalizedDefinition) throw new Error(JSON.stringify(checked.issues));
    const saved = checked.normalizedDefinition;
    const input = WorkflowRunStartRequestV1Schema.parse({ runId, source: source === 'saved'
      ? { kind: 'saved', definitionId: 'routine', revision }
      : { kind: 'inline', definition: authored } });
    const actionsSettings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
      [actionId]: { approvalRequiredSurfaces: ask ? ['agent'] : [] },
    } });
    const context: ActionExecutorContext = {
      surface: 'agent', authority: 'account_automation', actionRequestId: 'lead-start',
      actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
      runtimeAccountId: 'account-1', serverId: 'home', serverIdentityId: 'home',
      defaultSessionId: sessionId, defaultSessionMachineId: project.machineId, callerPermissionMode: 'default',
      externalActionTarget: { kind: 'machine', machineId: project.machineId, project },
      actionsSettings,
    };
    let metadata = writeSessionWorkCapacityLimitV1ToMetadata(createTestMetadata(), 2);
    const host: HappyMcpSessionClient = {
      sessionId, getServerBinding: () => ({ serverId: 'home', serverUrl: 'https://home.test' }),
      rpcHandlerManager: new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' }),
      getMetadataSnapshot: () => metadata,
      updateMetadata: async update => { metadata = update(metadata); },
      readWorkingManagedSessionCount: async () => 0,
      readActiveExecutionRunCount: () => 0,
    };
    const storage = createWorkflowRunStorageTestkit({ runId, machineId: project.machineId, origin: { kind: 'direct' } });
    const owner = createWorkflowRunActionOwner({
      storage, resolveAccountId: async () => 'account-1',
      definitions: { get: async () => ({ definitionId: 'routine', definition: saved, revision, metadata: { title: 'Routine' } }) },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { ...project, checkoutRootPath: '/repo' } } }),
    });
    let approval: ApprovalRequest | null = null;
    const actions = createActionExecutor({
      resolveAgentStartContext: resolveCallingSessionStart,
      actionAutomations: createActionAutomationPortV1({ accountId: 'account-1',
        seed: async () => ({ v: 1, rows: [] }), settle: async () => {} }),
      prepareHostReviewedChildren: async request => request.actionId === actionId
        ? owner.prepareStartApproval({ actionId, input: WorkflowRunStartRequestV1Schema.parse(request.input), context: request.context }, {}) : null,
      approvalsCreate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { artifactId: 'routine-approval' }; },
      approvalsGet: async () => approval,
      sessionSendMessage: async sent => ({ status: 'accepted', localId: sent.localId! }),
      approvalsUpdate: async ({ request, expectedStatus }) => {
        if (!approval) throw new Error('missing_approval');
        const next = ApprovalRequestV2Schema.parse(request);
        const decision = decideApprovalRequestTransition(approval, next, { expectedStatus });
        if (!decision.ok) return decision;
        approval = next;
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: async () => true,
    });
    const start = (loseAnswer = false) => withSessionWorkCapacity(host, undefined, undefined, async capacity => {
      const result = await actions.execute(actionId, input, { ...context, agentStartWorkCapacityV1: capacity });
      if (loseAnswer) throw new Error('lost_start_answer');
      return result;
    }, async () => new Set(), runId);
    if (!ask) await expect(start(true)).rejects.toThrow('lost_start_answer');
    const beforeRetry = storage.acceptedEnvelope();
    const result = await start();
    expect(readSessionWorkCapacityV1(metadata)?.workflowShares).toEqual({ [runId]: 2 });
    if (ask) {
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { artifactId: 'routine-approval' } });
      expect(storage.acceptedEnvelope()).toBeNull();
      const person: ActionExecutorContext = { ...context, surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } };
      const decide = { artifactId: 'routine-approval', decision: 'approve' as const };
      const approved = await actions.execute('approval.request.decide', decide, person);
      expect(approved, JSON.stringify(approved)).toMatchObject({
        ok: true, result: { status: 'executed', execution: { ok: true, result: { admission: 'created' } } },
      });
      const accepted = storage.acceptedEnvelope();
      expect(await actions.execute('approval.request.decide', decide, person)).toMatchObject({
        ok: true, result: { status: 'executed', execution: { ok: true, result: { admission: 'created' } } },
      });
      expect(storage.acceptedEnvelope()).toEqual(accepted);
    } else {
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { admission: 'existing' } });
      expect(storage.acceptedEnvelope()).toEqual(beforeRetry);
    }
    const envelope = storage.acceptedEnvelope();
    if (!envelope) throw new Error('accepted_snapshot_not_stored');
    expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(envelope) })).toMatchObject({
      kind: 'available', content: { workCapacityShareV1: 2 },
    });
  });

  it.each(['same-invocation', 'unchanged-replay', 'changed-replay'] as const)(
    'discloses effective child Team sources in parent review before storing exact child consent: %s', async mode => {
    const runId = '72111111-1111-4111-8111-111111111111';
    const child = { actionId: 'subagents.delegate.start' as const, input: DelegateStartInputSchema.parse({
      backendTargetKeys: ['agent:happier.agent.test/test'], instructions: 'Review the code',
      teamCredentialModel: { kind: 'team_credential_provider_model', teamId: 'team', resourceId: 'credential',
        expectedResourceRevision: 3, agentTargetKey: 'agent:happier.agent.test/test', modelId: 'model', deliveryMode: 'brokered' },
    }) };
    const workflowDefinition = {
      version: 1, defaults: {}, inputs: [], blocks: [{ kind: 'action', id: 'spawn', actionId: child.actionId,
        input: Object.fromEntries(Object.entries(child.input).map(([key, value]) => [key, { kind: 'literal', value }])) }],
    };
    const workflow = formatWorkflowDefinitionRefV1({ kind: 'plugin', contribution: { pluginId: 'happier.fixture', localId: 'review' } });
    const input = WorkflowRunStartRequestV1Schema.parse({ runId, source: mode === 'same-invocation'
      ? { kind: 'inline', definition: workflowDefinition } : { kind: 'catalog', workflow } });
    let changed = false;
    const sources = [{ teamId: 'team', resourceId: 'credential', teamName: 'Engineering', accountName: 'Coding account' }];
    const context = { surface: 'cli' as const, authority: 'present_user' as const, serverId: 'home', serverIdentityId: 'home-identity',
      actionCaller: { kind: 'host' as const }, runtimeAccountId: 'account-1',
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
        'workflow.run.start': { approvalRequiredSurfaces: ['cli'] },
      } }),
      actionRequestId: 'parent-request', callerPermissionMode: 'default' as const,
      externalActionTarget: { kind: 'machine' as const, machineId: 'machine-1',
        project: { machineId: 'machine-1', directory: '/repo' } },
      teamCredentialPresentation: { serverId: 'home', sources },
    };
    const storage = createWorkflowRunStorageTestkit({ runId, machineId: 'machine-1', origin: { kind: 'direct' } });
    let materializations = 0;
    const owner = createWorkflowRunActionOwner({ storage, resolveAccountId: async () => 'account-1',
      definitions: { get: async () => { throw new Error('fixture_has_no_saved_artifact_source'); } },
      readPluginWorkflows: () => [WorkflowPluginSourceV1Schema.parse({ workflow, pluginId: 'happier.fixture',
        version: changed ? '2' : '1', title: 'Review',
        definition: changed ? { ...workflowDefinition, blocks: [{ ...workflowDefinition.blocks[0], input: {
          ...workflowDefinition.blocks[0]!.input, teamCredentialModel: { kind: 'literal', value: {
            ...child.input.teamCredentialModel!, resourceId: 'changed-credential' } },
        } }] } : workflowDefinition })],
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
        machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => { materializations++; return { effects: {
        resolveTargetAvailability: async () => true,
        readActionContract: async () => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(child.actionId))),
      } }; },
    });
    const preparation: { value?: Awaited<ReturnType<typeof owner.prepareStartApproval>> } = {};
    let capturedPreview: unknown;
    let storedApproval: ApprovalRequest | null = null;
    const actions = createActionExecutor({
      prepareHostReviewedChildren: async request => {
        if (request.actionId !== 'workflow.run.start') return null;
        preparation.value = await owner.prepareStartApproval({ actionId: request.actionId,
          input: WorkflowRunStartRequestV1Schema.parse(request.input), context: request.context }, {});
        return preparation.value;
      },
      approvalsCreate: async ({ request }) => { capturedPreview = request.preview;
        storedApproval = ApprovalRequestV2Schema.parse(request); return { artifactId: 'parent-approval' }; },
      approvalsGet: async () => storedApproval,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        if (!storedApproval) throw new Error('missing_approval');
        const next = ApprovalRequestV2Schema.parse(request);
        const transition = decideApprovalRequestTransition(storedApproval, next, { expectedStatus });
        if (!transition.ok) return transition;
        storedApproval = next;
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: async () => true,
    });
    const initial = await actions.execute('workflow.run.start', input, context);
    if (!initial.ok) throw new Error(JSON.stringify(initial));
    expect(initial).toMatchObject({ ok: true });
    expect(capturedPreview).toMatchObject({ teamCredentialSources: sources });
    const prepared = preparation.value;
    if (!prepared || 'ok' in prepared) throw new Error('workflow_not_prepared');
    expect(storage.acceptedEnvelope()).toBeNull();
    const review = await prepareApprovalRequest({ deps: {}, actionId: 'workflow.run.start', input, actionArgs: input,
      context, hostReviewedContent: prepared.approvalPreview });
    expect(review).toMatchObject({ preview: { teamCredentialSources: sources } });
    const approved = { ...context, bypassApprovals: true,
      approvedActionReplay: { artifactId: 'parent-approval', hostReviewedChildren: { children: prepared.children } }, presentUserApproval: {
      artifactId: 'parent-approval', actionId: 'workflow.run.start' as const, requestId: 'parent-request',
      inputDigest: computeActionInputApprovalDigestV1('workflow.run.start', input), decidingAccountId: 'account-1',
    } };
    changed = mode === 'changed-replay';
    const result = mode === 'same-invocation'
      ? await prepared.executeAdmittedAction!({ actionId: 'workflow.run.start', input, context: approved,
        execute: async () => { throw new Error('prepared_run_must_not_materialize_twice'); } })
      : await actions.execute('approval.request.decide', { artifactId: 'parent-approval', decision: 'approve' }, context);
    if (mode === 'changed-replay') {
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'failed', execution: { ok: false, errorCode: 'approval_stale' } } });
      expect(storage.acceptedEnvelope()).toBeNull();
      expect(materializations).toBe(2);
      return;
    }
    expect(result, JSON.stringify(result)).toMatchObject(mode === 'same-invocation' ? { ok: true, result: { admission: 'created' } }
      : { ok: true, result: { status: 'executed', execution: { ok: true, result: { admission: 'created' } } } });
    expect(materializations).toBe(mode === 'same-invocation' ? 1 : 2);
    const envelope = storage.acceptedEnvelope();
    if (!envelope) throw new Error('accepted_snapshot_not_stored');
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(envelope) });
    if (opened.kind !== 'available') throw new Error('accepted_snapshot_not_readable');
    expect(opened.content.approvedOperation?.steps).toEqual([child]);
    expect(resolveActionApprovalRouting({ actionId: child.actionId, spec: getActionSpec(child.actionId), input: child.input,
      context: { surface: 'agent', authority: 'account_automation' },
      approvedOperation: opened.content.approvedOperation }).required).toBe(false);
  });

  it.each(['agent', 'api', 'parent', 'agent_no_ask', 'api_no_ask', 'person_no_ask'] as const)('shows the full supplied command in a %s Workflow start approval', async requester => {
    const runId = '72111111-1111-4111-8111-111111111113';
    const command = `printf '%s\n' '${'exact-argument '.repeat(60)}end-of-command'`;
    const actionId = WORKFLOW_RUN_START_ACTION_ID_V1;
    const commandActionId = MACHINES_COMMAND_RUN_ACTION_ID_V1;
    const person = requester === 'person_no_ask';
    const hostExecutionTarget = { machineId: 'machine-1', installationId: 'installed' };
    const input = WorkflowRunStartRequestV1Schema.parse({ runId,
      source: { kind: 'inline', definition: { version: 1, defaults: {},
        inputs: [{ name: 'commandText', valueType: 'string', required: true }],
        blocks: [{ kind: 'action', id: 'check', actionId: commandActionId,
          input: { command: { kind: 'input', name: 'commandText' } },
        }],
      } },
      inputs: { commandText: command },
    });
    const target = { kind: 'machine' as const, machineId: 'machine-1', project: { machineId: 'machine-1', directory: '/repo' } };
    const storage = createWorkflowRunStorageTestkit({ runId, machineId: 'machine-1', origin: { kind: 'direct' } });
    const owner = createWorkflowRunActionOwner({
      storage, resolveAccountId: async () => 'account-1',
      definitions: { get: async () => { throw new Error('inline_definition_only'); } },
      serverIdentityId: 'home', hostExecutionTarget,
      nativeAccount: { accountId: 'account-1', serverId: 'home', isCurrent: async () => true },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { ...target.project, checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: {
        resolveTargetAvailability: async () => true,
        readActionContract: async () => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(commandActionId))),
      } }),
    });
    const noAsk = requester.endsWith('_no_ask');
    const agent = requester === 'agent' || requester === 'agent_no_ask';
    const api = requester === 'api' || requester === 'api_no_ask';
    const surface = agent ? 'agent' : api ? 'api' : 'cli';
    const credential = { accountId: 'account-1', principalId: 'account-1',
      credentialId: '00000000-0000-4000-8000-000000000001', grant: API_TOKEN_FULL_GRANT_V1 };
    const context: ActionExecutorContext = {
      surface, authority: surface === 'cli' ? 'present_user' : 'account_automation',
      actionRequestId: 'workflow-shell-review', runtimeAccountId: 'account-1', serverId: 'home', serverIdentityId: 'home',
      externalActionTarget: target, callerPermissionMode: 'default',
      ...(person ? { authenticatedLocalRootCustody: { ...hostExecutionTarget, serverIdentityId: 'home', accountId: 'account-1' } } : {}),
      actionCaller: agent
        ? { kind: 'session', sessionId: 'calling-session', starterDepth: 0, turnDepth: 0 } : { kind: 'host' },
      ...(agent ? { defaultSessionId: 'calling-session', defaultSessionMachineId: 'machine-1' } : {}),
      ...(api ? { externalActionCredential: credential, externalActionExecutionAuthorization: {
        v: 1, token: 'signed-invocation', binding: { ...credential, actionId, requestId: 'workflow-shell-review',
          custodianAccountId: 'account-1', installationId: 'installed', serverIdentityId: 'home', machineId: 'machine-1',
          requestEnvelopeDigest: 'a'.repeat(43), target },
      }, signExternalActionApprovalInput: () => 'a'.repeat(4_412) } : {}),
      ...(noAsk && !person ? { bypassApprovals: true } : {}),
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
        [requester === 'parent' ? commandActionId : actionId]: { approvalRequiredSurfaces: noAsk ? [] : [surface] },
      } }),
    };
    const captured: ApprovalRequest[] = [];
    const actions = createActionExecutor({
      resolveAgentStartContext: resolveCallingSessionStart,
      actionAutomations: createActionAutomationPortV1({ accountId: 'account-1',
        seed: async () => ({ v: 1, rows: [] }), settle: async () => {} }),
      prepareHostReviewedChildren: async request => request.actionId === actionId
        ? owner.prepareStartApproval({ actionId, input: WorkflowRunStartRequestV1Schema.parse(request.input), context: request.context }, {}) : null,
      approvalsCreate: async ({ request }) => { captured.push(ApprovalRequestV2Schema.parse(request)); return { artifactId: 'shell-approval' }; },
    });
    const response = await actions.execute(actionId, input, context);
    if (person) {
      expect(response, JSON.stringify(response)).toMatchObject({ ok: true, result: { admission: 'created' } });
      expect(storage.acceptedEnvelope()).not.toBeNull();
      return;
    }
    expect(response, JSON.stringify(response)).toMatchObject({ ok: true, result: { artifactId: 'shell-approval' } });
    expect(storage.acceptedEnvelope()).toBeNull();
    const [review] = captured;
    if (!review) throw new Error('workflow_start_approval_not_stored');
    expect(review).toMatchObject({ actionId, actionArgs: { inputs: { commandText: command } } });
    const commandOperands = describeApprovalActionFields({ actionId, actionArgs: review.actionArgs, preview: review.preview }).rows.find(row => row.path === 'inputs');
    expect(commandOperands).toMatchObject({ kind: 'value' });
    if (commandOperands?.kind !== 'value') throw new Error('workflow_start_inputs_not_rendered');
    expect(JSON.parse(commandOperands.value)).toEqual({ commandText: command });
    if (requester === 'parent') expect(review.preview).toMatchObject({ hostReviewedChildren: { children: [
      { action: commandActionId, role: 'check', input: { command } },
    ] } });
  });

  it.each([
    { sourceKind: 'saved', role: 'use', command: 'echo from the starter', poolCheckout: false, starts: false },
    { sourceKind: 'saved', role: 'use', command: 'echo from the starter', poolCheckout: true, starts: false },
    { sourceKind: 'saved', role: 'manage', command: 'echo from the starter', poolCheckout: true, starts: true },
    { sourceKind: 'saved', role: 'use', command: null, poolCheckout: true, starts: true },
    { sourceKind: 'catalog', role: 'use', command: 'echo from the starter', poolCheckout: true, starts: false },
    { sourceKind: 'catalog', role: 'manage', command: 'echo from the starter', poolCheckout: true, starts: true },
  ] as const)('uses the starter’s $role right before making the shared $sourceKind Workflow workspace ($command, Pool checkout $poolCheckout)', async ({ sourceKind, role, command, poolCheckout, starts }) => {
    const runId = '72111111-1111-4111-8111-111111111114';
    const actionId = WORKFLOW_RUN_START_ACTION_ID_V1;
    const commandActionId = MACHINES_COMMAND_RUN_ACTION_ID_V1;
    const machine = { machineId: 'machine-1', installationId: 'installed' };
    const target = { kind: 'machine' as const, machineId: machine.machineId,
      project: { machineId: machine.machineId, directory: '/repo' } };
    const checked = validateWorkflowDefinition({ version: 1, defaults: {},
      inputs: command ? [{ name: 'commandText', valueType: 'string', required: true }] : [],
      blocks: command ? [{ kind: 'action', id: 'check', actionId: commandActionId,
        input: { command: { kind: 'input', name: 'commandText' } },
      }] : [{ kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] } }],
    });
    expect(checked, JSON.stringify(checked.issues)).toMatchObject({ valid: true });
    const definition = checked.normalizedDefinition!;
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const workflow = formatWorkflowDefinitionRefV1({ kind: 'plugin', contribution: { pluginId: 'happier.fixture', localId: 'shared' } });
    const storage = createWorkflowRunStorageTestkit({ runId, accountId: 'workflow-starter',
      machineId: machine.machineId, origin: { kind: 'direct' } });
    let openedCheckout = false;
    let madeWorkspace = false;
    const owner = createWorkflowRunActionOwner({
      storage, resolveAccountId: async () => 'workflow-starter',
      definitions: { get: async () => ({ definitionId: 'shared-definition', definition, revision,
        metadata: { title: 'Shared Workflow' } }) },
      readPluginWorkflows: () => [WorkflowPluginSourceV1Schema.parse({ workflow, pluginId: 'happier.fixture',
        version: '1', title: 'Shared Workflow', definition })],
      serverIdentityId: 'home', hostExecutionTarget: machine,
      nativeAccount: { accountId: 'machine-owner', serverId: 'home', isCurrent: async () => true },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      admitProjectWorkspace: async ({ prepareWorkflowStartRepository }) => {
        const checkoutRootPath = await prepareWorkflowStartRepository?.() ?? '/repo';
        return { ok: true, prepareWorkspace: async () => {
          madeWorkspace = true;
          return { ok: true, workspaceTarget: { project: { ...target.project, checkoutRootPath } } };
        } };
      },
      resolveMaterializationContext: async () => ({ effects: {
        resolveTargetAvailability: async () => true,
        readActionContract: async () => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(commandActionId))),
      } }),
    });
    const input = WorkflowRunStartRequestV1Schema.parse({ runId,
      source: sourceKind === 'catalog' ? { kind: 'catalog', workflow } : { kind: 'saved', definitionId: 'shared-definition', revision },
      inputs: command ? { commandText: command } : {},
    });
    const context: ActionExecutorContext = {
      surface: 'ui', authority: 'present_user', callerPermissionMode: 'default', actionCaller: { kind: 'host' },
      serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'workflow-starter', actionRequestId: 'shared-workflow-start',
      externalActionTarget: target,
      ...(poolCheckout ? { prepareWorkflowStartRepository: async () => {
        openedCheckout = true;
        return '/repo';
      } } : {}),
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {} }),
      machineAdmission: { ...machine, actorAccountId: 'workflow-starter', custodianAccountId: 'machine-owner',
        role, encryptionMode: 'plain' },
      // The daemon has opened the Start for this signed requester and retained its Machine admission.
      externalActionExecutionAuthorization: { v: 1, token: 'home-receipt', binding: {
        ...machine, actionId, requestId: 'shared-workflow-start', serverIdentityId: 'home',
        accountId: 'workflow-starter', custodianAccountId: 'machine-owner', authentication: { kind: 'account', tokenEpoch: 0 },
        admittedMachineRole: role, accountEncryptionMode: 'plain', requestEnvelopeDigest: 'a'.repeat(43), target,
      }, requesterAccountProjection: { accountId: 'workflow-starter', accountEncryptionMode: 'plain', isCurrent: async () => true } as never },
    };
    const actions = createActionExecutor({
      actionAutomations: createActionAutomationPortV1({ accountId: 'workflow-starter',
        seed: async () => ({ v: 1, rows: [] }), settle: async () => {} }),
      prepareHostReviewedChildren: async request => request.actionId === actionId
        ? owner.prepareStartApproval({ actionId, input: WorkflowRunStartRequestV1Schema.parse(request.input),
          context: request.context }, {}) : null,
    });
    const result = await actions.execute(actionId, input, context);
    expect(openedCheckout).toBe(starts && poolCheckout);
    expect(result, JSON.stringify(result)).toMatchObject(starts
      ? { ok: true, result: { admission: 'created' } }
      : { ok: false, errorCode: 'access_denied', effectAttempted: false });
    expect(madeWorkspace).toBe(starts);
    const envelope = storage.acceptedEnvelope();
    if (!starts) {
      expect(envelope).toBeNull();
      return;
    }
    const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, accountId: 'workflow-starter', runId, purpose: 'accepted_snapshot' },
      envelope: parseWorkflowStoredContentEnvelopeV1(envelope),
    });
    expect(accepted, JSON.stringify(accepted)).toMatchObject({ kind: 'available', content: {
      origin: { authenticatedStarterV1: { requester: { accountId: 'workflow-starter' } } },
      inputs: command ? { commandText: command } : {},
    } });
  });

  it.each(['inline', 'saved', 'saved_advanced', 'saved_missing', 'saved_unreadable', 'workspace_unavailable', 'foreign', 'unknown', 'invalid', 'secret', 'connection', 'reused_child_connection', 'reused_child_unchanged', 'shorten_ordinary_loop', 'drop_first_connection_item', 'add_unreviewed_connection_item', 'protected_unchanged', 'shell', 'shell_edit', 'repository_shell_edit', 'agent'] as const)(
    'limits Workflow proposal approval to revised declared input once (%s)', async (scenario) => {
      const runId = '72111111-1111-4111-8111-111111111112';
      const saved = scenario.startsWith('saved');
      const protectedSecret = (resourceRevision: number) => ({ ref: 'happier:shared-secret:v1:approval-fixture', resourceRevision });
      const text = { text: 'Pause', references: [], attachments: [] };
      const siblingCommand = 'echo unchanged';
      const repository = scenario === 'repository_shell_edit';
      const editedShell = scenario === 'shell_edit' || repository;
      const shell = scenario === 'shell' || editedShell;
      const path = '.happier/workflows/check.yaml';
      const workflow = `repo:${path}`;
      const usesSecret = scenario === 'secret' || scenario === 'protected_unchanged';
      const usesConnection = scenario === 'connection' || scenario === 'protected_unchanged';
      const reusedChild = scenario === 'reused_child_connection' || scenario === 'reused_child_unchanged';
      const bindsItemConnection = scenario === 'drop_first_connection_item' || scenario === 'add_unreviewed_connection_item';
      const hasItems = scenario === 'shorten_ordinary_loop' || bindsItemConnection;
      const loopItems = bindsItemConnection ? ['first-connection', 'second-connection'] : ['keep this item', 'skip this item'];
      const editedLoopItems = scenario === 'add_unreviewed_connection_item'
        ? [...loopItems, 'new-connection']
        : scenario === 'drop_first_connection_item' ? loopItems.slice(1) : loopItems.slice(0, 1);
      const childRef = '72111111-1111-4111-8111-111111111120';
      const child = validateWorkflowDefinition({ version: 1, defaults: {},
        inputs: [{ name: 'selection', valueType: 'string', required: true }],
        blocks: [{ kind: 'action', id: 'models', actionId: 'providers.models.list',
          input: { connectionId: { kind: 'input', name: 'selection' } },
        }],
      }).normalizedDefinition!;
      const actionId = shell ? 'machines.command.run' : usesConnection || hasItems ? 'providers.models.list' : undefined;
      const authored = { version: 1, defaults: {}, inputs: [
          { name: 'repeats', valueType: 'number', required: true },
          ...(usesSecret ? [{ name: 'checkToken', valueType: 'json', required: true, inputType: { hostType: 'savedSecretReference' } }] : []),
          ...(hasItems ? [{ name: 'items', valueType: 'json', required: true }] : []),
          ...((actionId && !hasItems) || reusedChild ? [{ name: 'selection', valueType: 'string', required: true }] : []),
        ], blocks: hasItems ? [{
          kind: 'loop', id: 'list-per-item',
          repetition: { kind: 'items', items: { kind: 'input', name: 'items' }, execution: 'sequential', failurePolicy: 'fail_stop' },
          body: [{ kind: 'action', id: 'list-models', actionId: 'providers.models.list',
            input: { connectionId: bindsItemConnection ? { kind: 'item', field: 'value' } : { kind: 'literal', value: 'original-connection' } },
          }],
        }] : reusedChild ? [
          { kind: 'workflow', id: 'first-use', workflowRef: childRef, input: { selection: { kind: 'literal', value: 'first-connection' } } },
          { kind: 'workflow', id: 'second-use', workflowRef: childRef, input: { selection: { kind: 'literal', value: 'second-connection' } } },
          { kind: 'workflow', id: 'third-use', workflowRef: childRef, input: { selection: { kind: 'input', name: 'selection' } } },
        ] : actionId ? [{
          kind: 'action', id: 'check', actionId,
          input: { [shell ? 'command' : 'connectionId']: { kind: 'input', name: 'selection' } },
        }, ...(editedShell ? [{ kind: 'action', id: 'sibling', actionId,
          input: { command: { kind: 'literal', value: siblingCommand } },
        }] : [])] : [{ kind: 'wait', id: 'pause', document: text }] };
      const source = saved ? { kind: 'saved', definitionId: 'approved-saved', revision: { headerVersion: 1, bodyVersion: 1 } }
        : repository ? { kind: 'repo', workflow } : { kind: 'inline', definition: authored };
      const input = WorkflowRunStartRequestV1Schema.parse({ runId, source, inputs: saved ? { message: 'before' } : { repeats: 2,
        ...(usesSecret ? { checkToken: protectedSecret(1) } : {}),
        ...(reusedChild ? { selection: 'second-connection' } : {}),
        ...(hasItems ? { items: loopItems } : {}),
        ...(actionId && !hasItems ? { selection: shell ? 'echo reviewed' : 'original-connection' } : {}),
      } });
      const savedDefinition = validateWorkflowDefinition({ version: 1, defaults: {},
        inputs: [{ name: 'message', valueType: 'string', required: true }],
        blocks: [{ kind: 'wait', id: 'ready', document: text }],
      }).normalizedDefinition!;
      let revision = 1;
      let unavailable: string | undefined;
      let repositoryReads = 0;
      const target = { kind: 'machine' as const, machineId: 'machine-1', project: { machineId: 'machine-1', directory: '/repo' } };
      const storage = createWorkflowRunStorageTestkit({ runId, machineId: 'machine-1', origin: { kind: 'direct' } });
      const owner = createWorkflowRunActionOwner({
        storage, resolveAccountId: async () => 'account-1',
        definitions: { get: async () => {
          if (unavailable) throw Object.assign(new Error(unavailable), { code: unavailable });
          return { definitionId: 'approved-saved', definition: savedDefinition,
            revision: { headerVersion: revision, bodyVersion: revision }, metadata: { title: 'Saved routine' } };
        } },
        resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        admitProjectWorkspace: async () => {
          if (unavailable === 'target_unavailable') return { ok: false, code: 'workspace_unavailable' };
          return { ok: true, prepareWorkspace: async () => ({
            ok: true, workspaceTarget: { project: { ...target.project, checkoutRootPath: '/repo' } },
          }), ...(repository ? { openRepository: async () => ({ get: async () => {
            repositoryReads++;
            return { workflow, path, digest: 'c'.repeat(64), consent: 'review_required' as const, yaml: 'reviewed',
              document: { kind: 'happier.workflow' as const, version: 1 as const,
                definition: validateWorkflowDefinition(authored).normalizedDefinition! } };
          } }) } : {}) };
        },
        ...(actionId || reusedChild ? { resolveMaterializationContext: async () => ({ effects: {
          ...(reusedChild ? { readWorkflowDefinition: async () => ({ definition: child, sourceKey: childRef }) } : {}),
          resolveTargetAvailability: async () => true,
          readActionContract: async () => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(actionId ?? 'providers.models.list'))),
        } }) } : {}),
      });
      let approval: ApprovalRequest | null = null;
      const actions = createActionExecutor({
        prepareHostReviewedChildren: async request => request.actionId === 'workflow.run.start'
          ? owner.prepareStartApproval({ actionId: request.actionId, input: WorkflowRunStartRequestV1Schema.parse(request.input),
            context: request.context }, {}) : null,
        approvalsCreate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { artifactId: 'workflow-approval' }; },
        approvalsGet: async () => approval,
        approvalsUpdate: async ({ request, expectedStatus }) => {
          if (!approval) throw new Error('missing_approval');
          const next = ApprovalRequestV2Schema.parse(request);
          const decision = decideApprovalRequestTransition(approval, next, { expectedStatus });
          if (!decision.ok) return decision;
          approval = next;
          return { ok: true };
        },
        isApprovalExecutionOriginCurrent: async () => true,
      });
      const person = { surface: 'cli' as const, authority: 'present_user' as const, serverId: 'home', serverIdentityId: 'home-identity',
        actionCaller: { kind: 'host' as const }, runtimeAccountId: 'account-1', actionRequestId: 'workflow-proposal',
        callerPermissionMode: 'default' as const, externalActionTarget: target,
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
          'workflow.run.start': { approvalRequiredSurfaces: ['cli'] },
        } }),
      };
      const pending = await actions.execute('workflow.run.start', input, person);
      expect(pending, JSON.stringify(pending)).toMatchObject({ ok: true, result: { artifactId: 'workflow-approval' } });
      expect(storage.acceptedEnvelope()).toBeNull();
      if (repository) unavailable = 'target_unavailable';
      const approve = { artifactId: 'workflow-approval', decision: 'approve' as const };
      const revisedInputs = saved ? { message: 'after' }
        : { repeats: 4, ...(reusedChild ? { selection: 'second-connection' } : {}), ...(editedShell ? { selection: 'echo accepted' } : {}),
          ...(hasItems ? { items: editedLoopItems } : {}),
          ...(scenario === 'protected_unchanged' ? { checkToken: protectedSecret(1), selection: 'original-connection' } : {}),
        };
      const chosen = { ...input, inputs: revisedInputs };
      const refuse = async (narrowedInput: unknown, errorCode = 'invalid_parameters') => {
        const response = await actions.execute('approval.request.decide', { ...approve, narrowedInput }, person);
        const refusal = response.ok && response.result && typeof response.result === 'object' && 'execution' in response.result
          ? response.result.execution : response;
        expect(refusal, JSON.stringify(response)).toMatchObject({ ok: false, errorCode,
          ...(scenario === 'foreign' ? {} : { effectAttempted: false }) });
        expect(storage.acceptedEnvelope()).toBeNull();
      };
      if (scenario === 'foreign') {
        // Changing an existing or adding a new field needs a new request.
        const changedFields = {
          runId: '72111111-1111-4111-8111-111111111119',
          source: { kind: 'saved', definitionId: 'other', revision: { headerVersion: 1, bodyVersion: 1 } },
          metadata: { title: 'Replacement' },
          executionTarget: { kind: 'detached_run' },
          roleOverrides: [{ roleId: 'runner', engine: { agentTargetKey: 'agent:codex', modelId: 'replacement',
            providerConnectionId: 'replacement-connection' } }],
          origin: { kind: 'discussion', discussion: { serverId: 'other', discussionId: 'another-discussion' },
            addressingMessageId: 'another-message' },
          onComplete: { kind: 'originating_session' },
          managedCreation: { homeId: 'another-home', managedId: 'another-computer' },
          managedProjectFiles: { kind: 'copy_once' },
          brokerRental: { managedId: 'another-broker', operationId: '72111111-1111-4111-8111-111111111118' },
          subject: { entryRef: { source: { pluginId: 'happier.triage', localId: 'internal' },
            kindId: 'task', collisionScope: 'personal', entryId: 'another-task' }, sourceInstanceId: '72111111-1111-4111-8111-111111111117' },
          testSelection: { kind: 'exact', tests: [{ blockId: 'pause' }] },
        };
        for (const [field, value] of Object.entries(changedFields)) {
          await refuse(WorkflowRunStartRequestV1Schema.parse({ ...chosen, [field]: value }));
        }
        for (const [field, value] of Object.entries({
          project: { machineId: 'another-machine', directory: '/elsewhere' }, sessionId: 'another-session',
          machineId: 'another-machine', agentTarget: { kind: 'builtInAgent', agentId: 'codex' },
          modelSelection: { modelId: 'replacement' }, connectedServices: {}, permissionMode: 'yolo',
          idempotencyKey: 'replacement-key', unrecognized: true,
        })) await refuse({ ...chosen, [field]: value });
        return;
      }
      if (scenario === 'agent') {
        const agent = { ...person, surface: 'agent' as const, authority: 'account_automation' as const,
          actionCaller: { kind: 'session' as const, sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 } };
        const response = await actions.execute('approval.request.decide', { ...approve, narrowedInput: chosen }, agent);
        expect(response, JSON.stringify(response)).toMatchObject({ ok: false });
        expect(storage.acceptedEnvelope()).toBeNull();
        return;
      }
      if (scenario === 'saved_advanced') {
        revision++;
        return refuse(chosen, 'currentness_conflict');
      }
      if (scenario === 'saved_missing' || scenario === 'saved_unreadable' || scenario === 'workspace_unavailable') {
        unavailable = scenario === 'saved_missing' ? 'source_unavailable'
          : scenario === 'saved_unreadable' ? 'content_unavailable' : 'target_unavailable';
        return refuse(chosen, unavailable);
      }
      if (scenario === 'unknown') return refuse({ ...chosen, inputs: { repeats: 4, extra: true } });
      if (scenario === 'invalid') return refuse({ ...chosen, inputs: { repeats: 'four' } });
      if (scenario === 'secret') return refuse({ ...chosen, inputs: { ...revisedInputs, checkToken: protectedSecret(2) } });
      if (scenario === 'connection') return refuse({ ...chosen, inputs: { ...revisedInputs, selection: 'replacement-connection' } });
      if (scenario === 'add_unreviewed_connection_item') return refuse(chosen);
      if (scenario === 'reused_child_connection') return refuse({ ...chosen, inputs: { ...revisedInputs, selection: 'first-connection' } });
      if (scenario === 'shell') return refuse({ ...chosen, inputs: { ...revisedInputs, selection: 'echo invalid\0command' } });
      const approved = await actions.execute('approval.request.decide', { ...approve, narrowedInput: chosen }, person);
      expect(approved, JSON.stringify(approved))
        .toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true, result: { admission: 'created' } } } });
      const envelope = storage.acceptedEnvelope();
      if (!envelope) throw new Error('accepted_snapshot_not_stored');
      const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(envelope),
      });
      expect(opened).toMatchObject({ kind: 'available', content: { inputs: revisedInputs } });
      if (repository) {
        expect(repositoryReads).toBe(1);
        expect(opened).toMatchObject({ kind: 'available', content: { source: { kind: 'repo', workflow, digest: 'c'.repeat(64) } } });
      }
      if (editedShell && opened.kind === 'available') {
        const actionId = MACHINES_COMMAND_RUN_ACTION_ID_V1;
        if (repository) {
          expect(opened.content.approvedOperation).toBeUndefined();
        } else {
          expect(opened.content.approvedOperation?.steps).toEqual([{ actionId, input: { command: siblingCommand } }]);
        }
        const chosenCommand = opened.content.materializedLeaves.find(leaf => leaf.blockId === 'check')?.actionInput;
        expect(chosenCommand).toEqual({ command: 'echo accepted' });
        expect(resolveActionApprovalRouting({ actionId, spec: getActionSpec(actionId), input: chosenCommand,
          context: { surface: 'agent', authority: 'account_automation' },
          settings: ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } }),
          approvedOperation: opened.content.approvedOperation }).required).toBe(true);
      }
      // Resend the lost answer by reopening the settled decision.
      expect(await actions.execute('approval.request.decide', approve, person)).toMatchObject({
        ok: true, result: { status: 'executed', execution: { ok: true, result: { admission: 'created' } } },
      });
      expect(storage.acceptedEnvelope()).toEqual(envelope);
    });

  it.each([true, false])('stores exact child consent only with witnessed parent approval: %s', async approved => {
    const runId = '71111111-1111-4111-8111-111111111111';
    const child = { actionId: 'machines.setup.apply' as const,
      input: { homeId: 'home', machineId: 'target', targets: [{
        homeId: 'home', machineId: 'target', desiredRevision: 0, recipePlans: [], sources: [
        { kind: 'accountPresetOpaque', presetId: 'preset', presetRevision: 1, contentEncryptionMode: 'plain' as const },
        { kind: 'direct', setup: { scripts: [{ body: 'echo retained', affects: 'none' }] } },
      ] }] } };
    const input = WorkflowRunStartRequestV1Schema.parse({ runId, executionTarget: { kind: 'session' },
      source: { kind: 'inline', definition: { version: 1, defaults: {}, inputs: [], blocks: [
        { kind: 'action', id: 'setup', actionId: child.actionId,
          input: Object.fromEntries(Object.entries(child.input).map(([key, value]) => [key, { kind: 'literal', value }])) },
      ] } } });
    const storage = createWorkflowRunStorageTestkit({ runId, machineId: 'machine-1', origin: { kind: 'direct' } });
    const owner = createWorkflowRunActionOwner({ storage, resolveAccountId: async () => 'account-1',
      definitions: { get: async () => { throw new Error('inline_workflow_has_no_saved_definition'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
        machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
        readActionContract: async () => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(child.actionId))) } }),
    });
    await expect(owner.execute({ actionId: 'workflow.run.start', input, context: {
      surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId: 'parent-request', callerPermissionMode: 'default',
      externalActionTarget: { kind: 'machine', machineId: 'machine-1', project: { machineId: 'machine-1', directory: '/repo' } },
      // The incumbent approval decision is an external boundary in this owner
      // test. The cross-package composed case exercises its real Artifact path.
      ...(approved ? { approvedActionReplay: { artifactId: 'parent-approval' }, presentUserApproval: {
        artifactId: 'parent-approval', actionId: 'workflow.run.start', requestId: 'parent-request',
        inputDigest: computeActionInputApprovalDigestV1('workflow.run.start', input), decidingAccountId: 'account-1',
      } } : {}),
    } })).resolves.toMatchObject({ admission: 'created' });
    const stored = storage.acceptedEnvelope();
    if (!stored) throw new Error('accepted_snapshot_not_stored');
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(stored) });
    if (opened.kind !== 'available') throw new Error('accepted_snapshot_not_readable');
    if (approved) expect(opened.content.approvedOperation).toEqual({ parent: { actionId: 'workflow.run.start', input },
      approvedBy: { accountId: 'account-1' }, steps: [child] });
    else expect(opened.content.approvedOperation).toBeUndefined();
  });

  it.each(['present_user', 'agent', 'nested'] as const)('admits a %s built-in through the real Run owner and freezes its catalog source', async (caller) => {
    const runId = '91111111-1111-4111-8111-111111111111';
    let acceptedEnvelope = '';
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1',
      storage: { execute: async (operation) => {
        if (operation.operation === 'get') throw Object.assign(new Error('not found'), { response: { status: 404 } });
        if (operation.operation === 'admit') {
          if (typeof operation.acceptedEnvelope !== 'string') throw new Error('Expected accepted snapshot envelope');
          acceptedEnvelope = operation.acceptedEnvelope;
          return { kind: 'created', run: { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
            attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
            id: runId, origin: operation.origin, state: 'queued', revision: 0,
            machineId: 'machine-1', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
            availability: { pause: true, resumeBoundary: false, restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
            createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
          } };
        }
        throw new Error(`unexpected:${operation.operation}`);
      } },
      definitions: { get: async () => { throw new Error('builtin_must_not_read_artifact'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({
        roleSelection: { defaultEngine: { agentTargetKey: 'agent:happier.agent.test/test' }, availableAgentTargetKeys: ['agent:happier.agent.test/test'] },
        // The exact machine's Action schemas and readiness are external boundaries.
        effects: { resolveTargetAvailability: async () => true,
          readActionContract: async () => ({ inputSchema: { type: 'object' }, outputSchema: {} }) },
      }),
    });
    await expect(owner.execute({ actionId: 'workflow.run.start', input: {
      runId,
      source: caller === 'nested' ? { kind: 'inline', definition: { version: 1, blocks: [{ kind: 'workflow', id: 'nested',
        workflowRef: 'builtin:open-a-pull-request', input: {
          base: { kind: 'literal', value: 'main' }, title: { kind: 'literal', value: 'Change' },
        } }] } } : { kind: 'catalog', workflow: 'builtin:open-a-pull-request' },
      inputs: caller === 'nested' ? {} : { base: 'main', title: 'Change' },
    }, context: {
      surface: caller === 'agent' ? 'agent' : 'ui', authority: caller === 'agent' ? undefined : 'present_user',
      defaultSessionId: 'calling-session', callerPermissionMode: 'default',
      externalActionTarget: { kind: 'machine', machineId: 'machine-1', project: { machineId: 'machine-1', directory: '/repo' } },
    } })).resolves.toMatchObject({ admission: 'created', run: { id: runId, state: 'queued' } });
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope),
    });
    expect(opened).toMatchObject({ kind: 'available', content: caller === 'nested'
      ? { source: { kind: 'inline' }, frozenChildren: { 'builtin:open-a-pull-request': { blocks: expect.arrayContaining([expect.objectContaining({ kind: 'action', id: 'open-pr', actionId: 'scm.pullRequest.openOrReuse' })]) } } }
      : { source: { kind: 'catalog', ref: 'builtin:open-a-pull-request', version: 1 },
        workDepth: caller === 'agent' ? 1 : 0 } });
  });

  const checkpointEnvelope = (runId: string, rootRecordId: string, nextSequence: string) =>
    serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'checkpoint', accountId: 'account-1', runId },
      checkpoint: {
        kind: 'happier.workflow-checkpoint.v1', rootRecordId, nextSequence,
        frontier: { nextBlockOrdinal: Number(nextSequence), paused: false },
      },
    }));

  it('projects the exact final-output producer retained by the encrypted result owner', async () => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const normalizedDefinition = validateWorkflowDefinition({
      ...definition,
      blocks: [{
        kind: 'step', id: 'work',
        document: { text: 'work', references: [], attachments: [] },
        input: [], result: { kind: 'text' },
      }],
      finalOutput: {
        kind: 'result', producer: { blockId: 'work', scope: { kind: 'current' } }, path: [],
      },
    }).normalizedDefinition!;
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: {
        startedBy: 'user', authoredDefinition: normalizedDefinition, workDepth: 0, materializedLeaves: [], frozenChildren: {}, metadata: null,
        definition: normalizedDefinition,
        source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' },
        authorization: { admittedPermissionCeiling: 'safe-yolo', principal: { kind: 'host' } },
      },
    }));
    const resultEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'final_result', accountId: 'account-1', runId },
      finalResult: {
        kind: 'happier.workflow-final-result.v1',
        result: { kind: 'text', value: 'done' },
        producerInvocation: { recordId: 'inv-final' },
      },
    }));
    const run = { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
      attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      id: runId, origin: { kind: 'direct' as const }, state: 'succeeded' as const, revision: 2,
      machineId: 'machine-1', workflowCustodyState: 'settled' as const, originDeliveryAckRevision: null,
      availability: { pause: false, resumeBoundary: false,
          restoreWorkspace: false, cancel: false, inspectExecution: true, disabledReasons: [] },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:01.000Z',
    };
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1',
      storage: { execute: async () => ({ run, acceptedEnvelope, checkpointEnvelope: null, resultEnvelope }) },
      definitions: { get: vi.fn() },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
    });

    await expect(owner.execute({
      actionId: 'workflow.run.get', input: { runId }, context: {},
    })).resolves.toMatchObject({ result: 'done', finalOutputInvocationId: 'inv-final' });
  });

  it('recomputes exact Run usage from every private invocation page after owner restart', async () => {
    const runId = '12111111-1111-4111-8111-111111111111';
    const normalizedDefinition = validateWorkflowDefinition(definition).normalizedDefinition!;
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: {
        startedBy: 'user', authoredDefinition: normalizedDefinition, workDepth: 0, materializedLeaves: [], frozenChildren: {}, metadata: null,
        definition: normalizedDefinition,
        source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' },
        authorization: { admittedPermissionCeiling: 'safe-yolo', principal: { kind: 'host' } },
      },
    }));
    const run = { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
      attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      id: runId, origin: { kind: 'direct' as const }, state: 'interrupted' as const, revision: 5,
      machineId: 'machine-1', workflowCustodyState: 'settled' as const, originDeliveryAckRevision: null,
      availability: { pause: false, resumeBoundary: false,
          restoreWorkspace: false, cancel: false, inspectExecution: true, disabledReasons: [] },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:01.000Z',
    };
    const invocation = (
      id: string,
      sequence: string,
      lifecycle: 'completed' | 'failed' | 'cancelled' | 'skipped',
      usage: { inputTokens?: number; outputTokens?: number; costUsd?: number } | undefined,
      admitted = true,
    ) => {
      const index = {
        id, runId, sequence, parentRecordId: null, memberOrdinal: sequence, attempt: '0', contentRevision: '0', lifecycle,
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:01.000Z',
      } as const;
      const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain',
        binding: {
          v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
          recordId: id, sequence, parentRecordId: null, memberOrdinal: sequence, attempt: '0',
        },
        progress: {
          kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'work', scope: [] },
          blockKind: 'step', attempt: '0', logicalInvocationRecordId: id,
          ...(admitted ? { execution: { kind: 'session' as const, sessionId: `session-${sequence}`, localInputId: `input-${sequence}` } } : {}),
          ...(usage ? { usage } : {}),
        },
      }));
      return { index, contentEnvelope };
    };
    const completed = invocation('22111111-1111-4111-8111-111111111111', '1', 'completed', { inputTokens: 10, outputTokens: 5, costUsd: 0.1 });
    const failed = invocation('32111111-1111-4111-8111-111111111111', '2', 'failed', { inputTokens: 3, outputTokens: 2, costUsd: 0.03 });
    const cancelled = invocation('42111111-1111-4111-8111-111111111111', '3', 'cancelled', { inputTokens: 1, outputTokens: 1, costUsd: 0.01 });
    const skipped = invocation('52111111-1111-4111-8111-111111111111', '4', 'skipped', undefined, false);
    // Storage returns each page's private progress envelopes only in the
    // same-page sidecar requested by the internal flag; per-row detail reads
    // would make usage cost one round trip per invocation.
    const page = (rows: readonly (typeof completed)[], nextCursor?: string) => ({
      invocations: rows.map((row) => row.index),
      progressEnvelopesByInvocationId: Object.fromEntries(rows.map((row) => [row.index.id, row.contentEnvelope])),
      ...(nextCursor ? { nextCursor } : {}),
      parentRevision: 5,
    });
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'get') return { run, acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null };
      if (operation.operation === 'invocations.list' && operation.progressEnvelopes === true && operation.cursor === undefined) {
        return page([completed], 'page-2');
      }
      if (operation.operation === 'invocations.list' && operation.progressEnvelopes === true && operation.cursor === 'page-2') {
        return page([failed, cancelled, skipped]);
      }
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const deps = {
      resolveAccountId: async () => 'account-1', storage: { execute }, definitions: { get: vi.fn() },
      resolveEncryption: async () => ({ kind: 'available' as const, witness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true as const, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
    };

    await expect(createWorkflowRunActionOwner(deps).execute({
      actionId: 'workflow.run.get', input: { runId }, context: {},
    })).resolves.toMatchObject({ usage: { inputTokens: 14, outputTokens: 8, costUsd: 0.14 } });
    await expect(createWorkflowRunActionOwner(deps).execute({
      actionId: 'workflow.run.get', input: { runId }, context: {},
    })).resolves.toMatchObject({ usage: { inputTokens: 14, outputTokens: 8, costUsd: 0.14 } });
    // O(pages): two storage pages per read, never one detail read per row.
    expect(execute.mock.calls.filter(([operation]) => operation.operation === 'invocations.list')).toHaveLength(4);
    expect(execute.mock.calls.filter(([operation]) => operation.operation === 'invocations.get')).toHaveLength(0);

    // The Home adds up a plain Run itself: its sum is used and no invocation page is read.
    execute.mockClear();
    const usageSummary = { inputTokens: 21, outputTokens: 9, costUsd: 0.21 };
    await expect(createWorkflowRunActionOwner({ ...deps, storage: { execute: async (operation: Readonly<Record<string, unknown>>) => {
      const stored = await execute(operation);
      return operation.operation === 'get' && operation.includeUsage === true ? { ...stored, run: { ...run, usageSummary } } : stored;
    } } }).execute({ actionId: 'workflow.run.get', input: { runId }, context: {} })).resolves.toMatchObject({ usage: usageSummary });
    expect(execute.mock.calls.map(([operation]) => operation.operation)).toEqual(['get']);

    // A caller that discards usage never pays for the scan.
    execute.mockClear();
    await expect(createWorkflowRunActionOwner(deps).execute({
      actionId: 'workflow.run.get', input: { runId, includeUsage: false }, context: {},
    })).resolves.not.toHaveProperty('usage');
    expect(execute.mock.calls.map(([operation]) => operation.operation)).toEqual(['get']);
  });

  it('fails Run usage closed when a same-page private progress envelope is missing, malformed or bound to another row', async () => {
    const runId = '14111111-1111-4111-8111-111111111111';
    const normalizedDefinition = validateWorkflowDefinition(definition).normalizedDefinition!;
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: {
        startedBy: 'user', authoredDefinition: normalizedDefinition, workDepth: 0, materializedLeaves: [], frozenChildren: {}, metadata: null,
        definition: normalizedDefinition, source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { admittedPermissionCeiling: 'safe-yolo', principal: { kind: 'host' } },
      },
    }));
    const run = { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
      attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      id: runId, origin: { kind: 'direct' as const }, state: 'succeeded' as const, revision: 2,
      machineId: 'machine-1', workflowCustodyState: 'settled' as const, originDeliveryAckRevision: null,
      availability: { pause: false, resumeBoundary: false,
          restoreWorkspace: false, cancel: false, inspectExecution: true, disabledReasons: [] },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:01.000Z',
    };
    const [first, second] = ['24111111-1111-4111-8111-111111111111', '34111111-1111-4111-8111-111111111111'].map((id, position) => {
      const sequence = String(position + 1);
      return {
        index: { id, runId, sequence, parentRecordId: null, memberOrdinal: sequence, attempt: '0', contentRevision: '0', lifecycle: 'completed' as const,
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:01.000Z' },
        contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
            recordId: id, sequence, parentRecordId: null, memberOrdinal: sequence, attempt: '0' },
          progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'work', scope: [] }, blockKind: 'step',
            attempt: '0', logicalInvocationRecordId: id, execution: { kind: 'session', sessionId: `session-${sequence}`, localInputId: `input-${sequence}` },
            usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.01 } },
        })),
      };
    });
    for (const sidecar of [
      { [first!.index.id]: first!.contentEnvelope },
      { [first!.index.id]: first!.contentEnvelope, [second!.index.id]: 'not-an-envelope' },
      // A genuine envelope replayed onto a neighbouring row fails the exact binding.
      { [first!.index.id]: first!.contentEnvelope, [second!.index.id]: first!.contentEnvelope },
    ]) {
      const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
        if (operation.operation === 'get') return { run, acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null };
        if (operation.operation === 'invocations.list' && operation.progressEnvelopes === true) {
          return { invocations: [first!.index, second!.index], progressEnvelopesByInvocationId: sidecar, parentRevision: 2 };
        }
        throw new Error(`unexpected:${String(operation.operation)}`);
      });
      const owner = createWorkflowRunActionOwner({
        resolveAccountId: async () => 'account-1', storage: { execute }, definitions: { get: vi.fn() },
        resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
      });

      await expect(owner.execute({ actionId: 'workflow.run.get', input: { runId }, context: {} }))
        .rejects.toMatchObject({ code: 'content_unavailable' });
      expect(execute.mock.calls.some(([operation]) => operation.operation === 'invocations.get')).toBe(false);
    }
  });

  it('keeps private progress envelopes out of the public invocation list request and response', async () => {
    const runId = '15111111-1111-4111-8111-111111111111';
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'invocations.list') return { invocations: [], parentRevision: 0 };
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1', storage: { execute }, definitions: { get: vi.fn() },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
    });

    await expect(owner.execute({ actionId: 'workflow.run.invocations.list', input: { runId }, context: {} }))
      .resolves.toEqual({ invocations: [], parentRevision: 0 });
    expect(execute.mock.calls[0]?.[0]).not.toHaveProperty('progressEnvelopes');
  });

  it('does not turn an unreported invocation usage dimension into zero', async () => {
    const runId = '13111111-1111-4111-8111-111111111111';
    const normalizedDefinition = validateWorkflowDefinition(definition).normalizedDefinition!;
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: {
        startedBy: 'user', authoredDefinition: normalizedDefinition, workDepth: 0, materializedLeaves: [], frozenChildren: {}, metadata: null,
        definition: normalizedDefinition, source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { admittedPermissionCeiling: 'safe-yolo', principal: { kind: 'host' } },
      },
    }));
    const run = { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
      attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      id: runId, origin: { kind: 'direct' as const }, state: 'succeeded' as const, revision: 2,
      machineId: 'machine-1', workflowCustodyState: 'settled' as const, originDeliveryAckRevision: null,
      availability: { pause: false, resumeBoundary: false,
          restoreWorkspace: false, cancel: false, inspectExecution: true, disabledReasons: [] },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:01.000Z',
    };
    const entries = [
      { id: '23111111-1111-4111-8111-111111111111', sequence: '1', usage: { inputTokens: 4, outputTokens: 2, costUsd: 0.01 } },
      { id: '33111111-1111-4111-8111-111111111111', sequence: '2', usage: { inputTokens: 6 } },
    ].map(({ id, sequence, usage }) => {
      const index = { id, runId, sequence, parentRecordId: null, memberOrdinal: sequence, attempt: '0', contentRevision: '0', lifecycle: 'completed' as const,
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:01.000Z' };
      const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
          recordId: id, sequence, parentRecordId: null, memberOrdinal: sequence, attempt: '0' },
        progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'work', scope: [] }, blockKind: 'step',
          attempt: '0', logicalInvocationRecordId: id, execution: { kind: 'session', sessionId: `session-${sequence}`, localInputId: `input-${sequence}` }, usage },
      }));
      return { index, contentEnvelope };
    });
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'get') return { run, acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null };
      if (operation.operation === 'invocations.list' && operation.progressEnvelopes === true) return {
        invocations: entries.map(({ index }) => index),
        progressEnvelopesByInvocationId: Object.fromEntries(entries.map(({ index, contentEnvelope }) => [index.id, contentEnvelope])),
        parentRevision: 2,
      };
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1', storage: { execute }, definitions: { get: vi.fn() },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
    });

    const result = await owner.execute({ actionId: 'workflow.run.get', input: { runId }, context: {} });
    expect(result).toMatchObject({ usage: { inputTokens: 10 } });
    expect((result as { usage?: unknown }).usage).not.toHaveProperty('outputTokens');
    expect((result as { usage?: unknown }).usage).not.toHaveProperty('costUsd');
  });

  it.each(['revision_changed', 'source_deleted', 'run_absent', 'different_request'] as const)(
    'rechecks the immutable saved admission once after mutable source resolution: %s', async (scenario) => {
      const runId = '11111111-1111-4111-8111-111111111111';
      const normalizedDefinition = validateWorkflowDefinition(definition).normalizedDefinition!;
      const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
        acceptedSnapshot: {
          startedBy: 'user', authoredDefinition: normalizedDefinition, workDepth: 0, materializedLeaves: [], frozenChildren: {}, metadata: null,
          definition: normalizedDefinition, source: { kind: 'saved', definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: null },
          inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'session' },
          workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
          origin: { kind: 'direct', originSessionId: 'origin-1' },
          authorization: { admittedPermissionCeiling: 'safe-yolo', principal: { kind: 'host' } },
        },
      }));
      let reads = 0;
      const storage = { execute: vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
        if (operation.operation !== 'get') throw new Error('must_not_repeat_effect');
        reads += 1;
        if (reads === 1 || scenario === 'run_absent') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        return {
          run: { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null, id: runId, origin: { kind: 'direct' }, state: 'queued', revision: 0,
            attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
            machineId: 'machine-1', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
            availability: { pause: true, resumeBoundary: false,
               restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
            createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
          acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null,
        };
      }) };
      const prepareWorkspace = vi.fn();
      const owner = createWorkflowRunActionOwner({
        resolveAccountId: async () => 'account-1', storage,
        definitions: { get: async () => {
          if (scenario === 'source_deleted') throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
          return { definitionId: 'def-1', revision: { headerVersion: 2, bodyVersion: 2 }, definition: normalizedDefinition, metadata: { title: 'Changed' } };
        } },
        resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        prepareWorkspace,
      });
      const result = owner.execute({ actionId: 'workflow.run.start', input: {
        runId, source: { kind: 'saved', definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 } },
      }, context: {
        defaultSessionId: scenario === 'different_request' ? 'origin-2' : 'origin-1',
        externalActionTarget: { kind: 'machine', machineId: 'machine-1', project: { machineId: 'machine-1', directory: '/repo' } },
      } });
      if (scenario === 'run_absent' || scenario === 'different_request') {
        await expect(result).rejects.toMatchObject({ code: 'currentness_conflict' });
      } else {
        await expect(result).resolves.toMatchObject({ admission: 'existing', run: { id: runId } });
      }
      expect(reads).toBe(2);
      expect(prepareWorkspace).not.toHaveBeenCalled();
    },
  );

  it('rejoins an existing caller-id admission before resolving a mutable saved definition', async () => {
    const canonicalProjectDirectory = `${homedir()}/repo`;
    const normalizedDefinition = validateWorkflowDefinition(definition).normalizedDefinition!;
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: '11111111-1111-4111-8111-111111111111' },
      acceptedSnapshot: {
        startedBy: 'user', authoredDefinition: normalizedDefinition, workDepth: 0, materializedLeaves: [], frozenChildren: {},
        definition: normalizedDefinition, metadata: { title: 'Frozen saved title' }, source: { kind: 'saved', definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: null },
        inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'session' }, workspaceTarget: { project: { machineId: 'machine-1', directory: canonicalProjectDirectory, checkoutRootPath: canonicalProjectDirectory } },
        origin: { kind: 'direct', originSessionId: 'deleted-session' },
        authorization: { admittedPermissionCeiling: 'safe-yolo', principal: { kind: 'host' } },
      },
    }));
    const getDefinition = vi.fn(async () => { throw new Error('must_not_resolve_mutable_source'); });
    const execute = vi.fn(async (
      operation: Readonly<Record<string, unknown>>,
      _options?: Readonly<{ signal?: AbortSignal; publisherMachineId?: string }>,
    ) => {
      if (operation.operation === 'invocations.list') {
        return { invocations: [], nextCursor: undefined, parentRevision: 0 };
      }
      if (operation.operation !== 'get') throw new Error('must_not_readmit');
      return {
        run: { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null, id: '11111111-1111-4111-8111-111111111111', origin: { kind: 'direct' }, state: 'queued', revision: 0,
          attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
          machineId: 'machine-1', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
          availability: { pause: true, resumeBoundary: false,
             restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
        acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null,
      };
    });
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1', storage: { execute }, definitions: { get: getDefinition },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
    });

    const result = await owner.execute({ actionId: 'workflow.run.start', input: {
      runId: '11111111-1111-4111-8111-111111111111', source: { kind: 'saved', definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 } },
    }, context: {
      externalActionTarget: { kind: 'machine', machineId: 'machine-1', project: { machineId: 'machine-1', directory: '~/repo' } },
      // Rejoin is an authorized read of the already accepted effect. The
      // originating turn and Session may no longer exist, so current transient
      // caller authority must not be substituted for their frozen provenance.
      callerPermissionMode: 'default',
    } });

    expect(result).toMatchObject({ admission: 'existing', run: { id: '11111111-1111-4111-8111-111111111111' } });
    expect(getDefinition).not.toHaveBeenCalled();

    await expect(owner.execute({ actionId: 'workflow.run.start', input: {
      runId: '11111111-1111-4111-8111-111111111111',
      source: { kind: 'saved', definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 } },
      executionTarget: { kind: 'detached_run' },
    }, context: {
      externalActionTarget: { kind: 'machine', machineId: 'machine-1', project: { machineId: 'machine-1', directory: '~/repo' } },
      callerPermissionMode: 'default',
    } })).rejects.toMatchObject({ code: 'currentness_conflict' });

    const publicRun = await owner.execute({
      actionId: 'workflow.run.get',
      input: { runId: '11111111-1111-4111-8111-111111111111' },
      context: {},
    });
    expect(publicRun).toMatchObject({
      acceptedContext: {
        source: { kind: 'saved', definitionId: 'def-1' },
        metadata: { title: 'Frozen saved title' },
        inputs: {},
        machineId: 'machine-1',
        executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-1', directory: canonicalProjectDirectory } },
        origin: { kind: 'direct', originSessionId: 'deleted-session' },
      },
    });
    expect(JSON.stringify(publicRun)).not.toContain('admittedPermissionCeiling');
    expect(JSON.stringify(publicRun)).not.toContain('authorization');
  });

  it('projects frozen private metadata beside structural list rows and preserves unreadable rows', async () => {
    const normalizedDefinition = validateWorkflowDefinition(definition).normalizedDefinition!;
    const run = (id: string) => ({ sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
      attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      id, origin: { kind: 'direct' as const }, state: 'running' as const, revision: 1,
      machineId: 'machine-1', workflowCustodyState: 'pending' as const, originDeliveryAckRevision: null,
      availability: { pause: true, resumeBoundary: false,
          restoreWorkspace: false, cancel: true, inspectExecution: true, disabledReasons: [] },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    });
    const availableId = '11111111-1111-4111-8111-111111111111';
    const unavailableId = '22222222-2222-4222-8222-222222222222';
    const untitledId = '44444444-4444-4444-8444-444444444444';
    const sealDisplay = (runId: string, metadata?: { title: string; description?: string }) =>
      sealWorkflowRunAcceptedEnvelopesV1({
        mode: 'plain', accountId: 'account-1', runId,
        acceptedSnapshot: {
          startedBy: 'user', authoredDefinition: normalizedDefinition, workDepth: 0, materializedLeaves: [], frozenChildren: {},
          definition: normalizedDefinition, metadata: metadata ?? null,
          source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'session' },
          workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
          origin: { kind: 'direct' }, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
        },
      }).displayEnvelope;
    const displayEnvelope = sealDisplay(availableId, { title: 'Frozen inline title', description: 'Frozen summary' });
    const untitledEnvelope = sealDisplay(untitledId);
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'list') return {
        runs: [run(availableId), run(unavailableId), run(untitledId)],
        displayEnvelopesByRunId: {
          [availableId]: displayEnvelope,
          [unavailableId]: 'not-an-envelope',
          [untitledId]: untitledEnvelope,
        },
        nextCursor: 'next-page',
      };
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1', storage: { execute }, definitions: { get: vi.fn() },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
    });

    const page = await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} });
    expect(page).toMatchObject({
      runs: [{ id: availableId }, { id: unavailableId }, { id: untitledId }],
      metadataByRunId: {
        [availableId]: { kind: 'available', value: { title: 'Frozen inline title', description: 'Frozen summary' } },
        [unavailableId]: { kind: 'unavailable' },
        [untitledId]: { kind: 'available', value: { title: 'work' } },
      },
      nextCursor: 'next-page',
    });
    // A readable snapshot without authored metadata gets its frozen step title.
    expect(page).not.toHaveProperty('displayEnvelopesByRunId');
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('routes an exact-Run list selection to storage without detail or history reads', async () => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'list') return { runs: [], acceptedEnvelopesByRunId: {} };
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1', storage: { execute }, definitions: { get: vi.fn() },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
    });

    await owner.execute({ actionId: 'workflow.run.list', input: { runId }, context: {} });

    // The exact selection travels inside the existing list request to the
    // lean storage page. Background refresh must never fall back to the
    // history-proportional detail read (`get`) or invocation scans here.
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]?.[0]).toMatchObject({ operation: 'list', request: { runId } });
    expect(execute.mock.calls.some(([operation]) => operation.operation === 'get')).toBe(false);
    expect(execute.mock.calls.some(([operation]) => typeof operation.operation === 'string'
      && operation.operation.startsWith('invocations.'))).toBe(false);
  });

  it('shortens after private projection at the exact Action response-byte boundary', async () => {
    const normalizedDefinition = validateWorkflowDefinition(definition).normalizedDefinition!;
    const ids = Array.from({ length: 110 }, (_, index) => `33333333-3333-4333-8333-${index.toString().padStart(12, '0')}`);
    const run = (id: string) => ({ sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null, id, origin: { kind: 'direct' as const }, state: 'running' as const, revision: 1,
      attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      machineId: 'machine-1', workflowCustodyState: 'pending' as const, originDeliveryAckRevision: null,
      availability: { pause: true, resumeBoundary: false,
         restoreWorkspace: false, cancel: true, inspectExecution: true, disabledReasons: [] },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
    const description = 'x'.repeat(240_000);
    const envelopes = new Map(ids.map((runId) => [runId, sealWorkflowRunAcceptedEnvelopesV1({
        mode: 'plain', accountId: 'account-1', runId,
        acceptedSnapshot: {
          startedBy: 'user', authoredDefinition: normalizedDefinition, workDepth: 0, materializedLeaves: [], frozenChildren: {},
          definition: normalizedDefinition, metadata: { title: 'Boundary', description },
          source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'session' },
          workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
          origin: { kind: 'direct' }, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } } },
      }).displayEnvelope]));
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'list') {
        const request = operation.request as { limit?: number };
        // The storage owner already byte-bounds the private same-page sidecar.
        const selected = request.limit === undefined ? ids.slice(0, 90) : ids.slice(0, request.limit);
        return {
          runs: selected.map(run),
          displayEnvelopesByRunId: Object.fromEntries(selected.map((runId) => [runId, envelopes.get(runId)])),
          ...(selected.length < ids.length ? { nextCursor: 'replay-cursor' } : {}),
        };
      }
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => 'account-1', storage: { execute }, definitions: { get: vi.fn() },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
    });
    const result = await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} });
    expect(result).toMatchObject({ nextCursor: 'replay-cursor' });
    expect((result as { runs: unknown[] }).runs.length).toBeGreaterThan(0);
    expect((result as { runs: unknown[] }).runs.length).toBeLessThan(ids.length);
    expect(measureExternalActionResultResponseEnvelopeUtf8BytesV1(result))
      .toBeLessThanOrEqual(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES);
    expect(execute.mock.calls.filter(([operation]) => operation.operation === 'list')).toHaveLength(1);
    expect(execute.mock.calls.some(([operation]) => operation.operation === 'get')).toBe(false);
  });

  it('rejoins a concurrent semantically identical admission after the storage create loses the race', async () => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const semanticDefinition = {
      ...definition,
      inputs: [{ name: 'options', valueType: 'json' as const, required: false, default: { alpha: 1, beta: { first: true, second: false } } }],
    };
    const normalizedDefinition = validateWorkflowDefinition(semanticDefinition).normalizedDefinition!;
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: {
        startedBy: 'user', authoredDefinition: normalizedDefinition, workDepth: 0, materializedLeaves: [], frozenChildren: {}, metadata: null,
        definition: normalizedDefinition,
        source: { kind: 'inline' },
        inputs: { options: { alpha: 1, beta: { first: true, second: false } } },
        machineId: 'machine-1',
        executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' },
        authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      },
    }));
    const run = { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
      attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      id: runId, origin: { kind: 'direct' }, state: 'queued', revision: 0,
      machineId: 'machine-1', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
      availability: { pause: true, resumeBoundary: false,
         restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const execute = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('not found'), { response: { status: 404 } }))
      .mockRejectedValueOnce(Object.assign(new Error('race'), {
        response: { status: 409, data: { error: 'currentness_conflict' } },
      }))
      .mockResolvedValueOnce({ run, acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null });
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1',
      storage: { execute },
      definitions: { get: vi.fn() },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
    });

    await expect(owner.execute({
      actionId: 'workflow.run.start',
      input: {
        runId,
        source: { kind: 'inline', definition: {
          ...semanticDefinition,
          inputs: [{ name: 'options', valueType: 'json', required: false, default: { beta: { second: false, first: true }, alpha: 1 } }],
        } },
        inputs: { options: { beta: { second: false, first: true }, alpha: 1 } },
      },
      context: {
        externalActionTarget: { kind: 'machine', machineId: 'machine-1', project: { machineId: 'machine-1', directory: '/repo' } },
        callerPermissionMode: 'default',
      },
    })).resolves.toEqual({ run, admission: 'existing' });
    expect(execute.mock.calls.map(([operation]) => operation.operation)).toEqual(['get', 'admit', 'get']);
  });

  it('preserves explicit JSON null through admission and same-id rejoin', async () => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const semanticDefinition = {
      ...definition,
      inputs: [
        { name: 'requiredValue', valueType: 'json' as const, required: true },
        { name: 'defaultedValue', valueType: 'json' as const, required: false, default: { fallback: true } },
      ],
    };
    let acceptedEnvelope = '';
    const run = { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
      attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      id: runId, origin: { kind: 'direct' }, state: 'queued', revision: 0,
      machineId: 'machine-1', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
      availability: { pause: true, resumeBoundary: false,
         restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    };
    let admitted = false;
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'get' && !admitted) throw Object.assign(new Error('not found'), { response: { status: 404 } });
      if (operation.operation === 'admit') {
        acceptedEnvelope = String(operation.acceptedEnvelope);
        admitted = true;
        return { kind: 'created', run };
      }
      if (operation.operation === 'get') return { run, acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null };
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1', storage: { execute }, definitions: { get: vi.fn() },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
    });
    const request = {
      actionId: 'workflow.run.start' as const,
      input: {
        runId,
        source: { kind: 'inline' as const, definition: semanticDefinition },
        inputs: { requiredValue: null, defaultedValue: null },
      },
      context: { externalActionTarget: { kind: 'machine' as const, machineId: 'machine-1', project: { machineId: 'machine-1', directory: '/repo' } }, callerPermissionMode: 'default' },
    };

    await expect(owner.execute(request)).resolves.toMatchObject({ admission: 'created' });
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope)!,
    });
    expect(opened).toMatchObject({
      kind: 'available',
      content: { inputs: { requiredValue: null, defaultedValue: null } },
    });
    await expect(owner.execute(request)).resolves.toEqual({ run, admission: 'existing' });
  });

  it('rejects prompt-only non-Session inline admission before any storage or decryption', async () => {
    const execute = vi.fn();
    const resolveEncryption = vi.fn();
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: vi.fn(),
      storage: { execute },
      definitions: { get: vi.fn() },
      resolveEncryption,
      prepareWorkspace: vi.fn(),
    });

    await expect(owner.execute({
      actionId: 'workflow.run.start',
      input: {
        runId: '22222222-2222-4222-8222-222222222222',
        source: { kind: 'inline', definition: { blocks: ['work'] } },
      },
      context: {
        surface: 'cli',
        externalActionTarget: {
          kind: 'machine',
          machineId: 'machine-1',
          project: { machineId: 'machine-1', directory: '/repo' },
        },
      },
    })).rejects.toMatchObject({ code: 'invalid_input' });
    expect(execute).not.toHaveBeenCalled();
    expect(resolveEncryption).not.toHaveBeenCalled();
  });

  it('refuses agent start of inline and saved steps whose model override is forbidden', async () => {
    const selected = validateWorkflowDefinition({
      ...definition,
      blocks: [{ kind: 'parallel', id: 'fanout', failurePolicy: 'fail_stop', branches: [{
        id: 'branch', blocks: [{
          kind: 'step', id: 'work', document: { text: 'work', references: [], attachments: [] },
          input: [], result: { kind: 'text' },
          execution: { modelSelection: {
            v: 1,
            ref: { agentTargetKey: 'agent:happier.agent.test/test', providerConnectionId: null, modelId: 'model-1' },
            updatedAt: 1,
          } },
        }],
      }] }],
    }).normalizedDefinition!;
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'get') throw Object.assign(new Error('not found'), { response: { status: 404 } });
      if (operation.operation === 'admit') return { kind: 'created', run: { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
        attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
        id: '22222222-2222-4222-8222-222222222222', origin: { kind: 'direct' }, state: 'queued', revision: 0,
        machineId: 'machine-1', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
        availability: { pause: true, resumeBoundary: false,
           restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      } };
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const prepareWorkspace = vi.fn(async () => ({ ok: true as const, workspaceTarget: {
      project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' },
    } }));
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1', storage: { execute },
      definitions: { get: async () => ({ definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 }, definition: selected, metadata: { title: 'Saved' } }) },
      resolveEncryption: async () => ({ kind: 'available' as const, witness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace,
    });
    const context = {
      surface: 'agent' as const, callerPermissionMode: 'default',
      sessionAgentSpawnPolicyV1: { v: 1 as const, allowModelOverride: false },
      externalActionTarget: { kind: 'machine' as const, machineId: 'machine-1', project: { machineId: 'machine-1', directory: '/repo' } },
    };
    for (const source of [
      { kind: 'inline' as const, definition: { ...selected, inputs: [...selected.inputs], blocks: [...selected.blocks] } },
      { kind: 'saved' as const, definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 } },
    ]) {
      await expect(owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({
        runId: '22222222-2222-4222-8222-222222222222', source,
      }), context })).rejects.toMatchObject({ code: 'definition_exceeds_authority', details: {
        cause: { code: 'policy_denied_field' } } });
    }
    expect(execute.mock.calls.every(([operation]) => operation.operation === 'get')).toBe(true);
  });

  // A Review of several reviewers starts its own Workflow, whose steps are single-reviewer starts like this one.
  it.each(['review.start', 'subagents.plan.start'] as const)('refuses a known forbidden %s target before storing a Run', async (actionId) => {
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'get') throw Object.assign(new Error('not found'), { response: { status: 404 } });
      return { kind: 'created', run: { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
        attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
        id: '22222222-2222-4222-8222-222222222222', origin: { kind: 'direct' }, state: 'queued', revision: 0,
        machineId: 'machine-1', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
        availability: { pause: true, resumeBoundary: false, restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      } };
    });
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1', storage: { execute }, definitions: { get: vi.fn() },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
        // The Machine's Action schema is an external catalog boundary; binding and admission stay real.
        readActionContract: async () => ({ inputSchema: { type: 'object' }, outputSchema: {} }) } }),
      resolveAgentStartContext: async () => ({
        caller: { kind: 'session', sessionId: 'calling-session', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine-1', directory: '/repo', configuration: {
          agentTarget: definition.defaults.agentTarget, permissionMode: 'default',
        } },
        workDepthLimit: 8, callerPermissionCeiling: 'safe-yolo', roles: {}, ledSubtreeSessionIds: [],
        allowLists: { v: 1, allowedRoleIds: null, allowedAgentTargetKeys: ['agent:happier.agent.test/test'] },
      }),
    });
    await expect(owner.execute({ actionId: 'workflow.run.start', input: {
      runId: '22222222-2222-4222-8222-222222222222', source: { kind: 'inline', definition: {
        version: 1, defaults: definition.defaults, blocks: [
          { kind: 'step', id: 'choose', document: { text: 'Choose the next engine', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
          { kind: 'action', id: 'fanout', actionId, input: {
            instructions: { kind: 'literal', value: 'Examine the change' },
            [actionId === 'review.start' ? 'reviewers' : 'backendTargetKeys']: { kind: 'list', items: [
              { kind: 'literal', value: actionId === 'review.start'
                ? { kind: 'engine', engineId: 'agent:forbidden.agent/agent' } : 'agent:forbidden.agent/agent' },
              ...(actionId === 'review.start' ? []
                : [{ kind: 'result' as const, producer: { blockId: 'choose', scope: { kind: 'current' as const } }, path: [] }]),
            ] },
          } },
        ],
      } },
    }, context: { surface: 'agent', callerPermissionMode: 'default',
      externalActionTarget: { kind: 'machine', machineId: 'machine-1', project: { machineId: 'machine-1', directory: '/repo' } },
    } })).rejects.toMatchObject({ code: 'definition_exceeds_authority', details: { blockId: 'fanout',
      cause: { code: 'policy_denied_field', field: 'agentTarget' } } });
    expect(execute.mock.calls.some(([operation]) => operation.operation === 'admit')).toBe(false);
  });

  it.each(['yolo', 'read-only'] as const)('admits mixed deferred and concrete leaves through canonical permission checks: %s', async permissionMode => {
    const runId = '22222222-2222-4222-8222-222222222222';
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'get') throw Object.assign(new Error('not found'), { response: { status: 404 } });
      if (operation.operation !== 'admit') throw new Error(`unexpected:${String(operation.operation)}`);
      return { kind: 'created', run: { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
        attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
        id: runId, origin: operation.origin, state: 'queued', revision: 0,
        machineId: 'machine-1', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
        availability: { pause: true, resumeBoundary: false, restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      } };
    });
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1', storage: { execute }, definitions: { get: vi.fn() },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
        // Machine catalog IO is external; materialization and admission remain real.
        readActionContract: async () => ({ inputSchema: { type: 'object' }, outputSchema: {} }) } }),
    });
    const starting = owner.execute({ actionId: 'workflow.run.start', input: {
      runId, source: { kind: 'inline', definition: {
        version: 1, defaults: definition.defaults, inputs: [{ name: 'engines', valueType: 'json', required: false }],
        blocks: [
          { kind: 'loop', id: 'planners', onlyWhen: { kind: 'exists', value: { kind: 'input', name: 'engines', path: [] } },
            repetition: { kind: 'items', items: { kind: 'input', name: 'engines', path: [] },
              execution: 'parallel', failurePolicy: 'collect_outcomes' }, body: [
              { kind: 'action', id: 'plan', actionId: 'subagents.plan.start', input: {
                instructions: { kind: 'literal', value: 'Plan' },
                backendTargetKeys: { kind: 'list', items: [{ kind: 'item', field: 'value', path: [] }] },
                permissionMode: { kind: 'literal', value: 'read_only' },
              } },
            ] },
          { kind: 'step', id: 'synthesis', execution: { executionTarget: { kind: 'detached_run' }, permissionMode },
            document: { text: 'Synthesize', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
        ],
      } },
    }, context: { surface: 'agent', callerPermissionMode: 'default',
      externalActionTarget: { kind: 'machine', machineId: 'machine-1', project: { machineId: 'machine-1', directory: '/repo' } },
    } });
    if (permissionMode === 'yolo') {
      await expect(starting).rejects.toMatchObject({ code: 'definition_exceeds_authority', details: {
        blockId: 'synthesis', cause: { code: 'permission_exceeds_ceiling' } } });
      expect(execute.mock.calls.some(([operation]) => operation.operation === 'admit')).toBe(false);
    } else {
      await expect(starting).resolves.toMatchObject({ admission: 'created', run: { id: runId } });
      expect(execute.mock.calls.some(([operation]) => operation.operation === 'admit')).toBe(true);
    }
  });

  it('semantically validates saved definitions before preparing a run', async () => {
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'get') throw Object.assign(new Error('not found'), { response: { status: 404 } });
      if (operation.operation === 'admit') return { kind: 'created', run: { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
        attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
        id: '22222222-2222-4222-8222-222222222222', origin: { kind: 'direct' }, state: 'queued', revision: 0,
        machineId: 'machine-1', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
        availability: { pause: true, resumeBoundary: false,
           restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      } };
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const prepareWorkspace = vi.fn(async () => ({ ok: true as const, workspaceTarget: {
      project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' },
    } }));
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1', storage: { execute },
      definitions: { get: async () => ({ definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 },
        definition: { version: 1, inputs: [], defaults: definition.defaults, blocks: [{
          kind: 'step', id: 'work', document: { text: 'work', references: [], attachments: [] },
          input: [{ kind: 'result', producer: { blockId: 'missing', scope: { kind: 'current' } }, path: [] }],
          result: { kind: 'text' },
        }] } as never, metadata: { title: 'Saved' } }) },
      resolveEncryption: async () => ({ kind: 'available' as const, witness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null } }), prepareWorkspace,
    });
    await expect(owner.execute({ actionId: 'workflow.run.start', input: {
      runId: '22222222-2222-4222-8222-222222222222',
      source: { kind: 'saved', definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 } },
    }, context: { callerPermissionMode: 'default', externalActionTarget: { kind: 'machine', machineId: 'machine-1', project: { machineId: 'machine-1', directory: '/repo' } } } }))
      .rejects.toMatchObject({ code: 'invalid_input' });
    expect(prepareWorkspace).not.toHaveBeenCalled();
  });

  it('does not admit an agent workflow above the Account start permission ceiling', async () => {
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'get') throw Object.assign(new Error('not found'), { response: { status: 404 } });
      if (operation.operation === 'admit') return { kind: 'created', run: { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
        attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
        id: '22222222-2222-4222-8222-222222222222', origin: { kind: 'direct' }, state: 'queued', revision: 0,
        machineId: 'machine-1', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
        availability: { pause: true, resumeBoundary: false,
           restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      } };
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1', storage: { execute }, definitions: { get: vi.fn() },
      resolveEncryption: async () => ({ kind: 'available' as const, witness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true as const, workspaceTarget: { project: {
        machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo',
      } } }),
    });
    await expect(owner.execute({ actionId: 'workflow.run.start', input: {
      runId: '22222222-2222-4222-8222-222222222222', source: { kind: 'inline', definition },
    }, context: {
      surface: 'agent', callerPermissionMode: 'yolo',
      sessionAgentSpawnPolicyV1: { v: 1, permissionCeiling: 'read-only' },
      externalActionTarget: { kind: 'machine', machineId: 'machine-1', project: { machineId: 'machine-1', directory: '/repo' } },
    } })).rejects.toMatchObject({ code: 'definition_exceeds_authority', details: {
      code: 'definition_exceeds_authority', cause: { code: 'policy_denied_field', field: 'permissionMode' },
    } });
    expect(execute.mock.calls.every(([operation]) => operation.operation === 'get')).toBe(true);
  });

  it('freezes trusted workspace and causal authorization into a direct admission', async () => {
    const attribution = { requestRef: 'accepted-input', requester: { serverId: 'home', accountId: 'bob' },
      persona: { serverId: 'home', sessionId: 'release-bot' }, origin: null };
    const admittedRunId = '11111111-1111-4111-8111-111111111111';
    const accountCurrentness = { mode: 'plain' as const, version: 7, contentKeyFingerprint: null };
    const run = { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
      attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      id: admittedRunId, origin: { kind: 'direct', originSessionId: 'session-1' }, state: 'queued', revision: 0,
      machineId: 'machine-1', workflowCustodyState: 'pending', originDeliveryAckRevision: 0,
      availability: { pause: true, resumeBoundary: false,
        restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const execute = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('not found'), { response: { status: 404 } }))
      .mockResolvedValueOnce({ kind: 'created', run });
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1', storage: { execute }, definitions: { get: vi.fn() },
      resolveEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
    });

    await owner.execute({ actionId: 'workflow.run.start', input: {
      runId: admittedRunId, source: { kind: 'inline', definition: {
        ...definition,
        defaults: { ...definition.defaults, permissionMode: 'read-only' as const },
      } },
      metadata: { title: 'Agent-created frozen title' },
      executionTarget: { kind: 'detached_run' },
      onComplete: { kind: 'originating_session' },
    }, context: {
      externalActionTarget: { kind: 'machine', machineId: 'machine-1', project: { machineId: 'machine-1', directory: '/repo' } },
      defaultSessionId: 'session-1', callerPermissionMode: 'yolo',
      actionRequestAttributionV1: attribution,
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' },
    } });

    expect(execute).toHaveBeenLastCalledWith(expect.objectContaining({
      operation: 'admit', runId: admittedRunId, machineId: 'machine-1',
      origin: { kind: 'direct', originSessionId: 'session-1' },
      accountCurrentness,
      acceptedEnvelope: expect.any(String),
    }), expect.anything());
    const admitted = execute.mock.calls.at(-1)?.[0];
    const envelope = parseWorkflowStoredContentEnvelopeV1(admitted?.acceptedEnvelope);
    expect(envelope).not.toBeNull();
    expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: admittedRunId },
      envelope: envelope!,
    })).toMatchObject({
      kind: 'available',
      content: {
        metadata: { title: 'Agent-created frozen title' },
        origin: { kind: 'direct', originSessionId: 'session-1', actionRequestAttributionV1: attribution },
        executionTarget: { kind: 'detached_run' },
        resultDelivery: {
          kind: 'originating_session',
          originSessionId: 'session-1',
        },
      },
    });
    // The exact read and its first usage page leave together.
    execute.mockImplementation(async (operation: Readonly<Record<string, unknown>>) => operation.operation === 'get'
      ? { run, acceptedEnvelope: admitted.acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null,
        keyCensus: plainRunKeyCensus(admittedRunId, 7) }
      : { invocations: [], progressEnvelopesByInvocationId: {} });
    const observed = await owner.execute({ actionId: 'workflow.run.get', input: { runId: admittedRunId }, context: {} });
    expect(observed).toMatchObject({ acceptedContext: { origin: { kind: 'direct', originSessionId: 'session-1' } } });
    expect(observed).not.toHaveProperty('acceptedContext.origin.actionRequestAttributionV1');
  });

  it('records boundary Resume through the shared key-free control owner', async () => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation !== 'resume') throw new Error('boundary_resume_must_not_read_private_content');
      return { run: { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
        attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
        id: runId, origin: { kind: 'direct' }, state: 'queued', revision: 5,
        machineId: 'machine-1', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
        availability: { pause: true, resumeBoundary: false,
           restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }, intent: 'resumed' };
    });
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1', storage: { execute }, definitions: { get: vi.fn() },
      resolveEncryption: async () => { throw new Error('run_key_unavailable'); },
      isAcceptedAuthorizationCurrent: async () => { throw new Error('private_authority_is_checked_by_claiming_worker'); },
    });
    await expect(owner.execute({
      actionId: 'workflow.run.resume', input: { mode: 'boundary', runId, expectedRevision: 4 },
      context: { surface: 'ui', authority: 'present_user' },
    })).resolves.toMatchObject({ intent: 'resumed', run: { state: 'queued', revision: 5 } });
    expect(execute.mock.calls.map(([operation]) => operation)).toEqual([{ operation: 'resume', runId, expectedRevision: 4 }]);
  });

  it.each(['lost', 'conflict'] as const)('rejoins the exact retry replacement after committed %s response', async (response) => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const logicalId = '22222222-2222-4222-8222-222222222220';
    const priorId = '22222222-2222-4222-8222-222222222222';
    const normalizedDefinition = validateWorkflowDefinition({
      ...definition,
      blocks: [{
        kind: 'step', id: 'work',
        document: { text: 'work', references: [], attachments: [] },
        input: [], result: { kind: 'text' },
      }],
    }).normalizedDefinition!;
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: {
        startedBy: 'user', authoredDefinition: normalizedDefinition, workDepth: 0, materializedLeaves: [], frozenChildren: {}, metadata: null,
        definition: normalizedDefinition, source: { kind: 'inline' },
        inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      },
    }));
    const priorProgressEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId: priorId, sequence: '5', parentRecordId: STORED_ROOT_ID, memberOrdinal: '0', attempt: '1' },
      progress: {
        kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'work', scope: [] }, blockKind: 'step',
        attempt: '1', logicalInvocationRecordId: logicalId, previousAttemptRecordId: logicalId,
        execution: { kind: 'session_ready', sessionId: 'retained-work-session' },
        input: {
          document: { text: 'work', references: [], attachments: [] },
          input: ['recorded context'],
        },
        uncertainPriorEffects: { activity: 'stopped' },
        workspace: { descriptor: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
      },
    }));
    const possiblyActiveProgressEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId: priorId, sequence: '5', parentRecordId: STORED_ROOT_ID, memberOrdinal: '0', attempt: '1' },
      progress: {
        kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'work', scope: [] }, blockKind: 'step',
        attempt: '1', logicalInvocationRecordId: logicalId, previousAttemptRecordId: logicalId,
        execution: { kind: 'session_ready', sessionId: 'retained-work-session' },
        workspace: { descriptor: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
      },
    }));
    const runRow = { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null, id: runId, origin: { kind: 'direct' }, state: 'interrupted', revision: 1,
      attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      machineId: 'machine-1', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
      availability: { pause: false, resumeBoundary: false,    restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
    const priorIndex = { id: priorId, runId, sequence: '5', parentRecordId: STORED_ROOT_ID, memberOrdinal: '0', attempt: '1', contentRevision: '0', lifecycle: 'needs_attention', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
    const checkpoint = checkpointEnvelope(runId, priorId, '6');
    let committedRetry: Readonly<Record<string, unknown>> | null = null;
    let provenStopped = false;
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'get') return committedRetry
        ? { run: { ...runRow, revision: 2, state: 'queued' }, acceptedEnvelope, checkpointEnvelope: committedRetry.checkpointEnvelope, resultEnvelope: null,
          keyCensus: plainRunKeyCensus(runId, accountCurrentness.version) }
        : { run: runRow, acceptedEnvelope, checkpointEnvelope: checkpoint, resultEnvelope: null,
          keyCensus: plainRunKeyCensus(runId, accountCurrentness.version) };
      if (operation.operation === 'invocations.list') return {
        parentRevision: committedRetry ? 2 : 1,
        progressEnvelopesByInvocationId: {
          [priorId]: provenStopped ? priorProgressEnvelope : possiblyActiveProgressEnvelope,
          ...(committedRetry ? { [String(committedRetry.newInvocationId)]: committedRetry.contentEnvelope } : {}),
        },
        invocations: [
          { ...priorIndex, ...(committedRetry ? { contentRevision: (BigInt(priorIndex.contentRevision) + 1n).toString() } : {}),
            lifecycle: committedRetry ? 'superseded' : provenStopped ? 'needs_attention' : 'outcome_uncertain' },
          ...(committedRetry ? [{ ...priorIndex, id: committedRetry.newInvocationId, sequence: '6', attempt: '2', lifecycle: 'pending' }] : []),
        ],
      };
      if (operation.operation === 'invocations.get') {
        if (operation.invocationId === priorId) return { invocation: { index: { ...priorIndex,
          ...(committedRetry ? { contentRevision: (BigInt(priorIndex.contentRevision) + 1n).toString() } : {}),
          lifecycle: committedRetry ? 'superseded' : provenStopped ? 'needs_attention' : 'outcome_uncertain' }, contentEnvelope: provenStopped ? priorProgressEnvelope : possiblyActiveProgressEnvelope, parentRevision: committedRetry ? 2 : 1 } };
        if (committedRetry && operation.invocationId === committedRetry.newInvocationId) return { invocation: { index: { ...priorIndex, id: committedRetry.newInvocationId, sequence: '6', attempt: '2', lifecycle: 'pending' }, contentEnvelope: committedRetry.contentEnvelope, parentRevision: 2 } };
        throw Object.assign(new Error('not found'), { response: { status: 404 } });
      }
      if (operation.operation === 'invocations.recover') {
        const recovery = (operation.recoveries as readonly Readonly<Record<string, unknown>>[])[0]!;
        committedRetry = { ...operation, ...recovery };
        if (response === 'conflict') throw Object.assign(new Error('concurrent_commit'), { response: { data: { error: 'conflict' } } });
        throw new Error('response lost after commit');
      }
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const accountCurrentness = { mode: 'plain' as const, version: 8, contentKeyFingerprint: null };
    const resolveEncryption = vi.fn(async () => ({ kind: 'available' as const, witness: accountCurrentness }));
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1', storage: { execute: withStoredRoot(runId, execute) }, definitions: { get: vi.fn() },
      resolveEncryption,
      observeRecovery: async () => ({ activity: provenStopped ? 'not_active' : 'unknown', canReattach: false, canContinueConversation: provenStopped }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
    });

    await expect(owner.execute({
      actionId: 'workflow.run.invocations.retry',
      input: { runId, expectedRevision: 1, invocation: { recordId: priorId }, causalInvocationIds: [priorId], conversation: 'same_conversation', input: { kind: 'original' }, acknowledgeUncertainPriorEffects: true },
      context: { callerPermissionMode: 'default', actionRequestId: 'retry-request-1' },
    })).rejects.toMatchObject({ code: 'ineligible_state' });
    provenStopped = true;
    await expect(owner.execute({
      actionId: 'workflow.run.invocations.retry',
      input: { runId, expectedRevision: 1, invocation: { recordId: priorId }, causalInvocationIds: [priorId], conversation: 'same_conversation', input: { kind: 'original' } },
      context: { callerPermissionMode: 'default', actionRequestId: 'retry-request-1' },
    })).rejects.toMatchObject({ code: 'workflow_outcome_unresolved' });
    expect(execute.mock.calls.some(([operation]) => operation.operation === 'invocations.recover')).toBe(false);

    const result = await owner.execute({
      actionId: 'workflow.run.invocations.retry',
      input: { runId, expectedRevision: 1, invocation: { recordId: priorId }, causalInvocationIds: [priorId], conversation: 'same_conversation', input: { kind: 'original' }, acknowledgeUncertainPriorEffects: true },
      context: { callerPermissionMode: 'default', actionRequestId: 'retry-request-1' },
    });
    expect(result).toMatchObject({ disposition: 'accepted' });
    await expect(owner.execute({
      actionId: 'workflow.run.invocations.retry',
      input: { runId, expectedRevision: 1, invocation: { recordId: priorId }, causalInvocationIds: [priorId], conversation: 'same_conversation', input: { kind: 'original' }, acknowledgeUncertainPriorEffects: true },
      context: { callerPermissionMode: 'default', actionRequestId: 'retry-request-1' },
    })).resolves.toMatchObject({ disposition: 'accepted' });
    expect(execute.mock.calls.filter(([operation]) => operation.operation === 'invocations.recover')).toHaveLength(1);
    const retryCall = execute.mock.calls.find(([op]) => op.operation === 'invocations.recover')?.[0] as Record<string, unknown>;
    expect(retryCall).toMatchObject({ runId, expectedRevision: 1, accountCurrentness,
      recoveries: [expect.objectContaining({ invocationId: priorId })] });
    expect(execute.mock.calls.some(([operation]) => operation.operation === 'invocations.list')).toBe(true);
    const retryRecovery = (retryCall.recoveries as readonly Record<string, unknown>[])[0]!;
    expect(typeof retryRecovery.newInvocationId).toBe('string');
    expect(retryCall).not.toHaveProperty('newSequence');
    const retryEnvelope = parseWorkflowStoredContentEnvelopeV1(retryRecovery.contentEnvelope);
    expect(retryEnvelope).not.toBeNull();
    const opened = openWorkflowProgressStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId: String(retryRecovery.newInvocationId), sequence: '6', parentRecordId: STORED_ROOT_ID, memberOrdinal: '0', attempt: '2' },
      envelope: retryEnvelope!,
    });
    expect(opened).toMatchObject({
      kind: 'available',
      content: {
        attempt: '2',
        logicalInvocationRecordId: logicalId,
        previousAttemptRecordId: priorId,
        input: {
          document: { text: 'work', references: [], attachments: [] },
          input: ['recorded context'],
        },
        workspace: { descriptor: { machineId: 'machine-1', directory: '/repo' } },
        recovery: {
          conversation: 'same_conversation',
          input: {
            kind: 'replacement',
            value: {
              document: { text: 'work', references: [], attachments: [] },
              input: ['recorded context'],
            },
          },
        },
      },
    });
    const retryCheckpoint = parseWorkflowStoredContentEnvelopeV1(retryCall.checkpointEnvelope);
    expect(retryCheckpoint).not.toBeNull();
    expect(openWorkflowCheckpointStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'checkpoint', accountId: 'account-1', runId },
      envelope: retryCheckpoint!,
    })).toMatchObject({ kind: 'available', content: { nextSequence: '7' } });
  });

  it.each(['lost', 'conflict'] as const)('rejoins the exact recovery batch after committed %s response', async (response) => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const priorId = '33333333-3333-4333-8333-333333333333';
    const normalizedDefinition = validateWorkflowDefinition(definition).normalizedDefinition!;
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: {
        startedBy: 'user', authoredDefinition: normalizedDefinition, workDepth: 0, materializedLeaves: [], frozenChildren: {}, metadata: null,
        definition: normalizedDefinition, source: { kind: 'inline' },
        inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      },
    }));
    const priorProgressEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId: priorId, sequence: '4', parentRecordId: STORED_ROOT_ID, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'work', scope: [] }, blockKind: 'step', attempt: '0', logicalInvocationRecordId: priorId },
    }));
    const runRow = { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null, id: runId, origin: { kind: 'direct' }, state: 'interrupted', revision: 2,
      attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      machineId: 'machine-1', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
      availability: { pause: false, resumeBoundary: false,    restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
    const priorIndex = { id: priorId, runId, sequence: '4', parentRecordId: STORED_ROOT_ID, memberOrdinal: '0', attempt: '0', contentRevision: '0', lifecycle: 'failed', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
    const checkpoint = checkpointEnvelope(runId, priorId, '5');
    let committedRecovery: Readonly<Record<string, unknown>> | null = null;
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'get') return committedRecovery
        ? { run: { ...runRow, revision: 3, state: 'queued' }, acceptedEnvelope, checkpointEnvelope: committedRecovery.checkpointEnvelope, resultEnvelope: null,
          keyCensus: plainRunKeyCensus(runId, accountCurrentness.version) }
        : { run: runRow, acceptedEnvelope, checkpointEnvelope: checkpoint, resultEnvelope: null,
          keyCensus: plainRunKeyCensus(runId, accountCurrentness.version) };
      if (operation.operation === 'invocations.list') return storedInvocationPage(operation, [
        { index: { ...priorIndex, ...(committedRecovery
          ? { lifecycle: 'superseded', contentRevision: (BigInt(priorIndex.contentRevision) + 1n).toString() } : {}) },
          contentEnvelope: priorProgressEnvelope },
        ...(committedRecovery ? (committedRecovery.recoveries as ReadonlyArray<Readonly<{ newInvocationId: string; contentEnvelope: string }>>)
          .map(item => ({ index: { ...priorIndex, id: item.newInvocationId, sequence: '5', attempt: '1', lifecycle: 'pending' },
            contentEnvelope: item.contentEnvelope })) : []),
      ], { parentRevision: committedRecovery ? 3 : 2 });
      if (operation.operation === 'invocations.get') {
        if (operation.invocationId === priorId) return { invocation: { index: { ...priorIndex,
          ...(committedRecovery ? { lifecycle: 'superseded', contentRevision: (BigInt(priorIndex.contentRevision) + 1n).toString() } : {}),
        }, contentEnvelope: priorProgressEnvelope, parentRevision: committedRecovery ? 3 : 2 } };
        const replacement = committedRecovery
          ? (committedRecovery.recoveries as Array<Readonly<Record<string, unknown>>>).find((item) => item.newInvocationId === operation.invocationId)
          : undefined;
        if (replacement) return { invocation: { index: { ...priorIndex, id: replacement.newInvocationId, sequence: '5', attempt: '1', lifecycle: 'pending' }, contentEnvelope: replacement.contentEnvelope, parentRevision: 3 } };
        throw Object.assign(new Error('not found'), { response: { status: 404 } });
      }
      if (operation.operation === 'invocations.recover') {
        committedRecovery = operation;
        if (response === 'conflict') throw Object.assign(new Error('concurrent_commit'), { response: { data: { error: 'conflict' } } });
        throw new Error('response lost after commit');
      }
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const accountCurrentness = { mode: 'plain' as const, version: 9, contentKeyFingerprint: null };
    const resolveEncryption = vi.fn(async () => ({ kind: 'available' as const, witness: accountCurrentness }));
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1', storage: { execute: withStoredRoot(runId, execute) }, definitions: { get: vi.fn() },
      resolveEncryption,
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
      // Native observation is the process boundary; missing correspondence
      // alone cannot establish that the prior attempt is inactive.
      observeRecovery: async () => ({ activity: 'not_active', canReattach: false, canContinueConversation: false }),
    });

    const result = await owner.execute({
      actionId: 'workflow.run.resume',
      input: { mode: 'recover', runId, expectedRevision: 2, invocations: [{ kind: 'continue', invocation: { recordId: priorId }, conversation: 'fresh_agent', input: { document: { text: 'Retry', references: [], attachments: [] }, input: [] } }] },
      context: { callerPermissionMode: 'default', actionRequestId: 'recover-request-1' },
    });
    expect(result).toMatchObject({ intent: expect.any(String) });
    await expect(owner.execute({
      actionId: 'workflow.run.resume',
      input: { mode: 'recover', runId, expectedRevision: 2, invocations: [{ kind: 'continue', invocation: { recordId: priorId }, conversation: 'fresh_agent', input: { document: { text: 'Retry', references: [], attachments: [] }, input: [] } }] },
      context: { callerPermissionMode: 'default', actionRequestId: 'recover-request-1' },
    })).resolves.toMatchObject({ intent: 'resumed' });
    expect(execute.mock.calls.filter(([operation]) => operation.operation === 'invocations.recover')).toHaveLength(1);
    const recoverCall = execute.mock.calls.find(([op]) => op.operation === 'invocations.recover')?.[0] as Record<string, unknown>;
    expect(recoverCall).toMatchObject({ runId, expectedRevision: 2, accountCurrentness });
    expect(resolveEncryption).toHaveBeenCalledTimes(3);
    const recoveries = recoverCall.recoveries as Array<Record<string, unknown>>;
    expect(recoveries).toHaveLength(1);
    expect(recoveries[0]).not.toHaveProperty('newSequence');
    expect(execute.mock.calls.some(([operation]) => operation.operation === 'invocations.list')).toBe(true);
  });

  it('lets a narrower authorized reader reattach without creating or superseding an attempt', async () => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const priorId = '33333333-3333-4333-8333-333333333333';
    const normalizedDefinition = validateWorkflowDefinition(definition).normalizedDefinition!;
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: {
        startedBy: 'user', authoredDefinition: normalizedDefinition, workDepth: 0, materializedLeaves: [], frozenChildren: {}, metadata: null,
        definition: normalizedDefinition, source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      },
    }));
    const priorProgressEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId: priorId, sequence: '4', parentRecordId: STORED_ROOT_ID, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'work', scope: [] }, blockKind: 'step', attempt: '0', logicalInvocationRecordId: priorId,
        execution: { kind: 'session', sessionId: 'session-1', localInputId: 'input-1' } },
    }));
    const runRow = { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null, id: runId, origin: { kind: 'direct' }, state: 'interrupted', revision: 2,
      attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      machineId: 'machine-1', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
      availability: { pause: false, resumeBoundary: false,    restoreWorkspace: false, cancel: true, inspectExecution: true, disabledReasons: [] },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
    const priorIndex = { id: priorId, runId, sequence: '4', parentRecordId: STORED_ROOT_ID, memberOrdinal: '0', attempt: '0', contentRevision: '0', lifecycle: 'running', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'get') return { run: runRow, acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null };
      if (operation.operation === 'invocations.get') return { invocation: { index: priorIndex, contentEnvelope: priorProgressEnvelope, parentRevision: 2 } };
      if (operation.operation === 'invocations.list') return { invocations: [priorIndex], parentRevision: 2,
        progressEnvelopesByInvocationId: { [priorId]: priorProgressEnvelope } };
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1', storage: { execute: withStoredRoot(runId, execute) }, definitions: { get: vi.fn() },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      observeRecovery: async () => ({ activity: 'unknown', canReattach: true, canContinueConversation: false }),
      reattachInvocation: async () => {},
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
    });

    await expect(owner.execute({
      actionId: 'workflow.run.resume',
      input: { mode: 'recover', runId, expectedRevision: 2, invocations: [{ kind: 'reattach', invocation: { recordId: priorId } }] },
      context: { callerPermissionMode: 'read-only' },
    })).resolves.toMatchObject({ intent: 'recovery_required', run: runRow });
    expect(execute.mock.calls.some(([operation]) => operation.operation === 'invocations.recover')).toBe(false);
  });

  it.each(['available', 'throws', 'unknown', 'stopped'] as const)('checks workspace on the accepted Machine before recovery: %s', async (scenario) => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const priorId = '33333333-3333-4333-8333-333333333333';
    const normalizedDefinition = validateWorkflowDefinition(definition).normalizedDefinition!;
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: {
        startedBy: 'user', authoredDefinition: normalizedDefinition, workDepth: 0, materializedLeaves: [], frozenChildren: {}, metadata: null,
        definition: normalizedDefinition, source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1',
        executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      },
    }));
    const workspace = {
      creationIntent: {
        kind: 'git_worktree' as const, sourceDirectory: '/repo', baseRef: 'a'.repeat(40),
        displayName: 'workflow-run-work', branchMode: 'new' as const,
      },
      descriptor: {
        machineId: 'machine-1', directory: '/repo/.worktrees/workflow-run-work',
        checkoutRootPath: '/repo/.worktrees/workflow-run-work',
        checkout: { kind: 'git_worktree' as const, branchName: 'workflow-run-work' },
      },
    };
    const priorProgressEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId: priorId, sequence: '4', parentRecordId: STORED_ROOT_ID, memberOrdinal: '0', attempt: '0' },
      progress: {
        kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'work', scope: [] },
        blockKind: 'step', attempt: '0', logicalInvocationRecordId: priorId,
        input: {
          document: { text: 'work', references: [], attachments: [] },
          input: ['recorded context'],
        },
        workspace, reason: { code: 'workspace_unavailable' },
        ...(scenario === 'unknown' || scenario === 'stopped' ? { execution: { kind: 'session' as const, sessionId: 'session-1', localInputId: 'input-1' } } : {}),
      },
    }));
    const runRow = { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
      attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      id: runId, origin: { kind: 'direct' }, state: 'interrupted', revision: 2,
      machineId: 'machine-1', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
      availability: {
        pause: false, resumeBoundary: false,
         restoreWorkspace: true, cancel: true, inspectExecution: true, disabledReasons: [],
      },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const priorIndex = {
      id: priorId, runId, sequence: '4', parentRecordId: STORED_ROOT_ID, memberOrdinal: '0', attempt: '0', contentRevision: '0', lifecycle: 'failed',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const effects: string[] = [];
    const execute = vi.fn(async (
      operation: Readonly<Record<string, unknown>>,
      _options?: Readonly<{ signal?: AbortSignal; publisherMachineId?: string }>,
    ) => {
      if (operation.operation === 'get') return {
        run: runRow, acceptedEnvelope, checkpointEnvelope: checkpointEnvelope(runId, priorId, '5'), resultEnvelope: null,
      };
      if (operation.operation === 'invocations.get') return {
        invocation: { index: priorIndex, contentEnvelope: priorProgressEnvelope, parentRevision: 2 },
      };
      if (operation.operation === 'invocations.list') return { invocations: [priorIndex], parentRevision: 2,
        progressEnvelopesByInvocationId: { [priorId]: priorProgressEnvelope } };
      if (operation.operation === 'invocations.recover') {
        effects.push('publish');
        return { run: { ...runRow, state: 'running', revision: 3 } };
      }
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const workspaceInspectionFailure = Object.assign(new Error('workspace_inspection_failed'), { code: 'EIO' });
    const restoreWorkspace = vi.fn(async () => {
      if (scenario === 'throws') throw workspaceInspectionFailure;
      effects.push('restore');
      return { ok: true as const };
    });
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1', storage: { execute: withStoredRoot(runId, execute) }, definitions: { get: vi.fn() },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
      restoreWorkspace,
      observeRecovery: async () => ({ activity: scenario === 'unknown' ? 'unknown' : 'not_active', canReattach: false, canContinueConversation: false }),
    });
    const input = {
      mode: 'recover' as const, runId, expectedRevision: 2,
      invocations: [{
        kind: 'restore_workspace' as const, invocation: { recordId: priorId },
        conversation: 'fresh_agent' as const, input: { kind: 'original' as const },
        ...(scenario === 'unknown' || scenario === 'stopped' ? { acknowledgeUncertainPriorEffects: true as const } : {}),
      }],
    };

    const recoveryRequest = {
      actionId: 'workflow.run.resume', input,
      context: {
        callerPermissionMode: 'default', actionRequestId: 'restore-request-1',
        externalActionTarget: { kind: 'machine', machineId: 'machine-1' },
      },
    } as const;
    if (scenario === 'throws' || scenario === 'unknown') {
      if (scenario === 'throws') await expect(owner.execute(recoveryRequest)).rejects.toBe(workspaceInspectionFailure);
      else await expect(owner.execute(recoveryRequest)).rejects.toMatchObject({ code: 'ineligible_state' });
      expect(effects).toEqual([]);
      return;
    }
    await expect(owner.execute(recoveryRequest)).resolves.toMatchObject({ intent: 'resumed', run: { revision: 3 } });
    expect(effects).toEqual(['restore', 'publish']);
    expect(restoreWorkspace).toHaveBeenCalledWith(workspace);
    expect(execute.mock.calls[0]?.[1]).toMatchObject({ publisherMachineId: 'machine-1' });
    const recoverCall = execute.mock.calls.find(([operation]) => operation.operation === 'invocations.recover')?.[0] as Record<string, unknown>;
    const recovery = (recoverCall.recoveries as Array<Record<string, unknown>>)[0]!;
    const openedRecovery = openWorkflowProgressStoredEnvelopeV1({
      mode: 'plain',
      binding: {
        v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
        recordId: String(recovery.newInvocationId), sequence: '5', parentRecordId: STORED_ROOT_ID,
        memberOrdinal: '0', attempt: '1',
      },
      envelope: parseWorkflowStoredContentEnvelopeV1(String(recovery.contentEnvelope))!,
    });
    expect(openedRecovery).toMatchObject({
      kind: 'available',
      content: {
        input: {
          document: { text: 'work', references: [], attachments: [] },
          input: ['recorded context'],
        },
        recovery: {
          conversation: 'fresh_agent',
          input: {
            kind: 'replacement',
            value: {
              document: { text: 'work', references: [], attachments: [] },
              input: ['recorded context'],
            },
          },
        },
      },
    });

    restoreWorkspace.mockClear();
    await expect(owner.execute({
      actionId: 'workflow.run.resume', input,
      context: {
        callerPermissionMode: 'default', actionRequestId: 'wrong-machine-request',
        externalActionTarget: { kind: 'machine', machineId: 'machine-2' },
      },
    })).rejects.toMatchObject({ code: 'target_unavailable' });
    expect(restoreWorkspace).not.toHaveBeenCalled();
  });

  it.each([
    { target: 'leaf', missingDefault: false },
    { target: 'frame', missingDefault: false },
    { target: 'frame', missingDefault: true },
  ] as const)('restores the qualified child default and its required frame project: $target/$missingDefault', async ({ target, missingDefault }) => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const ids = ['22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333',
      '44444444-4444-4444-8444-444444444444', '55555555-5555-4555-8555-555555555555'];
    const childRef = 'builtin:workspace-child';
    const child = validateWorkflowDefinition({ version: 1, defaults: { ...definition.defaults,
      workspace: { kind: 'new_worktree', source: { kind: 'workflow' } } }, blocks: [{ kind: 'step', id: 'work',
        document: { text: 'work', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] }).normalizedDefinition!;
    const root = validateWorkflowDefinition({ version: 1, defaults: definition.defaults, blocks: ['first', 'second'].map(id => ({
      kind: 'workflow', id, workflowRef: childRef, input: {},
    })) }).normalizedDefinition!;
    const workspace = (name: string): WorkflowWorkspaceProgressV1 => ({
      creationIntent: { kind: 'git_worktree', sourceDirectory: '/repo', baseRef: 'a'.repeat(40), displayName: name, branchMode: 'new' },
      descriptor: { machineId: 'machine-1', directory: `/repo/${name}`, checkoutRootPath: `/repo/${name}`,
        checkout: { kind: 'git_worktree', branchName: name } },
    });
    const selectedProject = workspace('second-project');
    const childDefault = workspace('second-default');
    const rows = [
      { blockKind: 'root', blockId: '$root', parent: null, ordinal: '0', fields: { workspace: workspace('root-default') } },
      { blockKind: 'workflow', blockId: 'first', parent: ids[0]!, ordinal: '0', fields: { workspace: workspace('first-default') } },
      { blockKind: 'workflow', blockId: 'second', parent: ids[0]!, ordinal: '1', fields: {
        workspace: childDefault, container: { kind: 'body', nextBlockOrdinal: '0', frameInputs: {}, frameProjectWorkspace: selectedProject },
      } },
      { blockKind: 'step', blockId: 'work', parent: ids[2]!, ordinal: '0', fields: {} },
    ] satisfies readonly { blockKind: WorkflowProgressEnvelopeV1['blockKind']; blockId: string; parent: string | null;
      ordinal: string; fields: Partial<WorkflowProgressEnvelopeV1> }[];
    const priorId = ids[target === 'frame' ? 2 : 3]!;
    const indices: WorkflowRunInvocationIndexV1[] = rows.map((row, position) => ({
      id: ids[position]!, runId, sequence: String(position), parentRecordId: row.parent, memberOrdinal: row.ordinal,
      attempt: '0', contentRevision: '0', lifecycle: ids[position] === priorId ? 'failed' : 'completed',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    }));
    const envelopes = rows.map((row, position) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId: ids[position]!,
        sequence: String(position), parentRecordId: row.parent, memberOrdinal: row.ordinal, attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: row.blockKind, invocationPath: { blockId: row.blockId,
        scope: position === 3 ? [{ kind: 'workflow', blockId: 'second' }] : [] },
        attempt: '0', logicalInvocationRecordId: ids[position]!, ...row.fields,
        ...(ids[position] === priorId ? { reason: { code: 'workspace_unavailable' },
          input: { document: { text: 'work', references: [], attachments: [] }, input: [] } } : {}) },
    })));
    const materialized = await materializeWorkflowAcceptedSnapshotV1({
      definition: root, admission: { kind: 'user' },
      // The saved child definition and Machine readiness are external boundaries.
      effects: { readWorkflowDefinition: async () => ({ definition: child, sourceKey: childRef }),
        resolveTargetAvailability: async () => true },
      context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
    });
    if (!materialized.ok) throw new Error(materialized.error.code);
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: {
        ...materialized.snapshot, startedBy: 'user',
        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } },
    }));
    const run = { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null, id: runId, origin: { kind: 'direct' }, state: 'interrupted', revision: 2, machineId: 'machine-1',
      attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      workflowCustodyState: 'pending', originDeliveryAckRevision: null,
      availability: { pause: false, resumeBoundary: false,
         restoreWorkspace: true, cancel: true, inspectExecution: true, disabledReasons: [] },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
    const restored: WorkflowWorkspaceProgressV1[] = [];
    let published = false;
    const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => 'account-1', definitions: { get: vi.fn() },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      observeRecovery: async () => ({ activity: 'not_active', canReattach: false, canContinueConversation: false }),
      restoreWorkspace: async pair => {
        restored.push(pair);
        return missingDefault && pair.descriptor?.directory === childDefault.descriptor?.directory
          ? { ok: false, code: 'workflow_workspace_restore_unavailable' } : { ok: true };
      },
      storage: { execute: async operation => {
        if (operation.operation === 'get') return { run, acceptedEnvelope, checkpointEnvelope: checkpointEnvelope(runId, ids[0]!, '4'), resultEnvelope: null };
        if (operation.operation === 'invocations.list') return { invocations: indices, parentRevision: 2,
          progressEnvelopesByInvocationId: Object.fromEntries(ids.map((id, position) => [id, envelopes[position]])) };
        if (operation.operation === 'invocations.get') {
          const position = ids.indexOf(String(operation.invocationId));
          if (position < 0) throw new Error('missing invocation');
          return { invocation: { index: indices[position], contentEnvelope: envelopes[position], parentRevision: 2 } };
        }
        if (operation.operation === 'invocations.recover') { published = true; return { run: { ...run, state: 'running', revision: 3 } }; }
        throw new Error(`unexpected:${String(operation.operation)}`);
      } },
    });
    await expect(owner.execute({ actionId: 'workflow.run.invocations.get', input: { runId, invocationId: priorId }, context: {} }))
      .resolves.toMatchObject({ invocation: { recoveryAvailability: { restoreWorkspace: { kind: 'available' } } } });
    const recovery = owner.execute({ actionId: 'workflow.run.resume', input: { mode: 'recover', runId, expectedRevision: 2,
      invocations: [{ kind: 'restore_workspace', invocation: { recordId: priorId }, conversation: 'fresh_agent', input: { kind: 'original' } }] },
      context: { callerPermissionMode: 'default', externalActionTarget: { kind: 'machine', machineId: 'machine-1' } } });
    if (missingDefault) await expect(recovery).rejects.toMatchObject({ code: 'workflow_workspace_restore_unavailable' });
    else await expect(recovery).resolves.toMatchObject({ intent: 'resumed', run: { revision: 3 } });
    expect(restored).toEqual(target === 'frame' ? [selectedProject, childDefault] : [childDefault]);
    expect(published).toBe(!missingDefault);
  });

  it('checks every active-invocation page before allowing an agent to wait', async () => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const invocationId = '55555555-5555-4555-8555-555555555555';
    const materialized = await materializeWorkflowAcceptedSnapshotV1({ definition,
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true },
      context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
    });
    if (!materialized.ok) throw new Error(materialized.error.code);
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: materialized.snapshot,
    }));
    const index = {
      id: invocationId, runId, sequence: '8', parentRecordId: null, memberOrdinal: '0', attempt: '0', contentRevision: '0',
      lifecycle: 'running', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain',
      binding: {
        v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
        recordId: invocationId, sequence: '8', parentRecordId: null, memberOrdinal: '0', attempt: '0',
      },
      progress: {
        kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'work', scope: [] },
        blockKind: 'step', attempt: '0', logicalInvocationRecordId: invocationId,
        execution: { kind: 'session', sessionId: 'calling-session', localInputId: 'input-1' },
      },
    }));
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'get') return {
        run: { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null, id: runId, origin: { kind: 'direct' }, state: 'running', revision: 3,
          attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
          machineId: 'machine-1', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
          availability: { pause: true, resumeBoundary: false,
              restoreWorkspace: false, cancel: true, inspectExecution: true, disabledReasons: [] },
          createdAt: index.createdAt, updatedAt: index.updatedAt },
        acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null,
      };
      if (operation.operation === 'invocations.list' && operation.cursor === undefined) {
        return storedInvocationPage(operation, [], { nextCursor: 'page-2', parentRevision: 3 });
      }
      if (operation.operation === 'invocations.list' && operation.cursor === 'page-2') {
        return storedInvocationPage(operation, [{ index, contentEnvelope }], { parentRevision: 3 });
      }
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1', storage: { execute }, definitions: { get: vi.fn() },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
    });

    await expect(owner.execute({
      actionId: 'workflow.run.wait', input: { runId, timeoutSeconds: 1 },
      context: { surface: 'agent', defaultSessionId: 'calling-session' },
    })).rejects.toMatchObject({ code: 'workflow_wait_self_dependency' });
    expect(execute.mock.calls.filter(([operation]) => operation.operation === 'invocations.list'))
      .toHaveLength(2);
    expect(execute.mock.calls.some(([operation]) => operation.operation === 'wait')).toBe(false);
  });

  it('rechecks exact self-dependency after the structural wait observes a revision change', async () => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const invocationId = '55555555-5555-4555-8555-555555555555';
    const normalizedDefinition = validateWorkflowDefinition(definition).normalizedDefinition!;
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: {
        startedBy: 'user', authoredDefinition: normalizedDefinition, workDepth: 0, materializedLeaves: [], frozenChildren: {}, metadata: null,
        definition: normalizedDefinition, source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1',
        executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      },
    }));
    const index = { id: invocationId, runId, sequence: '1', parentRecordId: STORED_ROOT_ID, memberOrdinal: '0', attempt: '0', contentRevision: '0', lifecycle: 'cancel_requested', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' } as const;
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId: invocationId, sequence: '1', parentRecordId: STORED_ROOT_ID, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'work', scope: [] }, blockKind: 'step', attempt: '0', logicalInvocationRecordId: invocationId, execution: { kind: 'session', sessionId: 'calling-session', localInputId: 'input-1' } },
    }));
    let listed = 0;
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'invocations.list') {
        return storedInvocationPage(operation, listed++ === 0 ? [] : [{ index, contentEnvelope }], { parentRevision: listed });
      }
      if (operation.operation === 'get') return { run: { attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null, sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null, id: runId, origin: { kind: 'direct' }, state: 'running', revision: 0, machineId: 'machine-1', workflowCustodyState: 'pending', originDeliveryAckRevision: null, availability: { pause: true, resumeBoundary: false,    restoreWorkspace: false, cancel: true, inspectExecution: true, disabledReasons: [] }, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }, acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null };
      if (operation.operation === 'wait') return { observation: 'changed', run: { revision: 1 } };
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => 'account-1', storage: { execute: withStoredRoot(runId, execute) }, definitions: { get: vi.fn() }, resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }), prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }), doesImmediateEligibleStepTargetSession: () => false });
    // An agent wait without an authored deadline is one exact terminal read; only a bounded wait observes and rechecks.
    await expect(owner.execute({ actionId: 'workflow.run.wait', input: { runId, timeoutSeconds: 30 }, context: { surface: 'agent', defaultSessionId: 'calling-session' } })).rejects.toMatchObject({ code: 'workflow_wait_self_dependency', details: { runId } });
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ operation: 'wait', afterRevision: 0 }), expect.anything());
  });

  it('propagates caller abort while waiting without an authored deadline', async () => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const reason = new Error('caller stopped waiting');
    const controller = new AbortController();
    const execute = vi.fn(async (
      operation: Readonly<Record<string, unknown>>,
      options?: Readonly<{ signal?: AbortSignal }>,
    ) => {
      expect(operation).toEqual({ operation: 'wait', runId });
      expect(options?.signal).toBe(controller.signal);
      if (options?.signal?.aborted) throw options.signal.reason;
      return await new Promise<never>((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true });
      });
    });
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1', storage: { execute }, definitions: { get: vi.fn() },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
    });
    const waiting = owner.execute({
      actionId: 'workflow.run.wait', input: { runId }, context: { signal: controller.signal },
    });
    controller.abort(reason);
    await expect(waiting).rejects.toBe(reason);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it.each([
    { siblingCanContinue: true, completedFailStopReason: false, target: 'failed' },
    { siblingCanContinue: false, completedFailStopReason: false, target: 'failed' },
    { siblingCanContinue: true, completedFailStopReason: true, target: 'failed' },
    { siblingCanContinue: true, completedFailStopReason: false, target: 'cancelled' },
  ])('derives the full private fail-stop causal closure: $siblingCanContinue/$completedFailStopReason/$target', async ({ siblingCanContinue, completedFailStopReason, target }) => {
    const runId = '31111111-1111-4111-8111-111111111111';
    const parentId = '32222222-2222-4222-8222-222222222220';
    const failedId = '32222222-2222-4222-8222-222222222221';
    const siblingId = '32222222-2222-4222-8222-222222222222';
    const completedId = '32222222-2222-4222-8222-222222222223';
    const selectedId = target === 'cancelled' ? siblingId : failedId;
    const normalizedDefinition = validateWorkflowDefinition({
      ...definition,
      blocks: [{ kind: 'parallel', id: 'parallel-1', failurePolicy: 'fail_stop', branches: [
        { id: 'a', blocks: [{ kind: 'step', id: 'work-a', document: { text: 'a', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] },
        { id: 'b', blocks: [{ kind: 'step', id: 'work-b', document: { text: 'b', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] },
        { id: 'c', blocks: [{ kind: 'step', id: 'work-c', document: { text: 'c', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] },
      ] }],
    }).normalizedDefinition!;
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: {
        startedBy: 'user', authoredDefinition: normalizedDefinition, workDepth: 0, materializedLeaves: [], frozenChildren: {}, metadata: null,
        definition: normalizedDefinition, source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      },
    }));
    const run = { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
      attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      id: runId, origin: { kind: 'direct' as const }, state: 'interrupted' as const, revision: 1,
      machineId: 'machine-1', workflowCustodyState: 'settled' as const, originDeliveryAckRevision: null,
      availability: { pause: false, resumeBoundary: false, restoreWorkspace: false, cancel: false, inspectExecution: true, disabledReasons: [] },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:01.000Z',
    };
    const index = (id: string, sequence: string, parentRecordId: string | null, memberOrdinal: string, lifecycle: 'failed' | 'cancelled' | 'needs_attention' | 'completed') => ({
      id, runId, sequence, parentRecordId, memberOrdinal, attempt: '0', contentRevision: '0', lifecycle,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:01.000Z',
    });
    const rows = [
      { index: index(parentId, '1', STORED_ROOT_ID, '0', 'needs_attention'), progress: {
        kind: 'happier.workflow-progress.v1' as const, invocationPath: { blockId: 'parallel-1', scope: [] }, blockKind: 'parallel' as const,
        attempt: '0', logicalInvocationRecordId: parentId, container: { kind: 'parallel' as const, nextBranchOrdinal: '2' }, reason: { code: 'step_failed' },
      } },
      { index: index(failedId, '2', parentId, '0', 'failed'), progress: {
        kind: 'happier.workflow-progress.v1' as const, invocationPath: { blockId: 'work-a', scope: [] }, blockKind: 'step' as const,
        attempt: '0', logicalInvocationRecordId: failedId, input: { document: { text: 'a', references: [], attachments: [] }, input: [] }, reason: { code: 'step_failed' },
        execution: { kind: 'session_ready' as const, sessionId: 'failed-step-session' },
      } },
      { index: index(siblingId, '3', parentId, '1', 'cancelled'), progress: {
        kind: 'happier.workflow-progress.v1' as const, invocationPath: { blockId: 'work-b', scope: [] }, blockKind: 'step' as const,
        attempt: '0', logicalInvocationRecordId: siblingId, input: { document: { text: 'b', references: [], attachments: [] }, input: [] }, reason: { code: `container_fail_stop:${parentId}` },
        execution: { kind: 'session_ready' as const, sessionId: 'cancelled-step-session' },
      } },
      { index: index(completedId, '4', parentId, '2', 'completed'), progress: {
        kind: 'happier.workflow-progress.v1' as const, invocationPath: { blockId: 'work-c', scope: [] }, blockKind: 'step' as const,
        attempt: '0', logicalInvocationRecordId: completedId, result: 'retained success',
        ...(completedFailStopReason ? { reason: { code: `container_fail_stop:${parentId}` } } : {}),
      } },
    ];
    const details = new Map(rows.map((row) => [row.index.id, {
      invocation: {
        index: row.index,
        parentRevision: 1,
        contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
          mode: 'plain', binding: {
            v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
            recordId: row.index.id, sequence: row.index.sequence, parentRecordId: row.index.parentRecordId,
            memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt,
          }, progress: row.progress,
        })),
      },
    }]));
    let recoverOperation: Readonly<Record<string, unknown>> | null = null;
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'get') return { run, acceptedEnvelope, checkpointEnvelope: checkpointEnvelope(runId, parentId, '5'), resultEnvelope: null };
      if (operation.operation === 'invocations.list') return { invocations: rows.map((row) => row.index), parentRevision: 1,
        progressEnvelopesByInvocationId: Object.fromEntries([...details].map(([id, row]) => [id, row.invocation.contentEnvelope])) };
      if (operation.operation === 'invocations.get') return details.get(String(operation.invocationId));
      if (operation.operation === 'invocations.recover') {
        recoverOperation = operation;
        const recoveries = operation.recoveries as readonly Readonly<{ newInvocationId: string }>[];
        return {
          disposition: 'accepted', run: { ...run, revision: 2, state: 'queued' },
          invocations: recoveries.map((recovery, position) => ({
            ...rows[position]!.index,
            id: recovery.newInvocationId,
            sequence: String(position + 5),
            parentRecordId: position === 0 ? STORED_ROOT_ID : recoveries[0]!.newInvocationId,
            attempt: '1', lifecycle: 'pending',
          })),
        };
      }
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1', storage: { execute: withStoredRoot(runId, execute) }, definitions: { get: vi.fn() },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
      observeRecovery: async ({ index }) => ({ activity: 'not_active', canReattach: false,
        canContinueConversation: index.id !== siblingId || siblingCanContinue }),
    });
    await expect(owner.execute({
      actionId: 'workflow.run.invocations.get', input: { runId, invocationId: selectedId }, context: {},
    })).resolves.toMatchObject({ invocation: { recoveryAvailability: { continueSameConversation: {
      kind: siblingCanContinue ? 'available' : 'unavailable',
    }, retry: {
      kind: 'available', causalInvocationIds: [parentId, failedId, siblingId],
    } } } });
    if (!siblingCanContinue) {
      await expect(owner.execute({ actionId: 'workflow.run.invocations.retry',
        input: { runId, expectedRevision: 1, invocation: { recordId: selectedId }, causalInvocationIds: [parentId, failedId, siblingId], conversation: 'same_conversation', input: { kind: 'original' } },
        context: { callerPermissionMode: 'default', actionRequestId: 'unavailable-sibling-conversation' },
      })).rejects.toMatchObject({ code: 'ineligible_state' });
      expect(recoverOperation).toBeNull();
    }
    await expect(owner.execute({ actionId: 'workflow.run.resume',
      input: { mode: 'recover', runId, expectedRevision: 1, invocations: [{ kind: 'continue',
        invocation: { recordId: selectedId }, conversation: 'fresh_agent',
        input: { document: { text: 'Retry the reviewed objective', references: [], attachments: [] }, input: [] } }] },
      context: { callerPermissionMode: 'default', actionRequestId: 'incomplete-prepared-causal-review' },
    })).rejects.toMatchObject({ code: 'invalid_input' });
    expect(recoverOperation).toBeNull();
    await expect(owner.execute({
      actionId: 'workflow.run.invocations.retry',
      input: { runId, expectedRevision: 1, invocation: { recordId: selectedId }, causalInvocationIds: [selectedId], conversation: 'fresh_agent', input: { kind: 'original' } },
      context: { callerPermissionMode: 'default', actionRequestId: 'incomplete-causal-review' },
    })).rejects.toMatchObject({ code: 'invalid_input' });
    expect(execute.mock.calls.some(([operation]) => operation.operation === 'invocations.recover')).toBe(false);
    await expect(owner.execute({
      actionId: 'workflow.run.invocations.retry',
      input: { runId, expectedRevision: 1, invocation: { recordId: selectedId }, causalInvocationIds: [parentId, failedId, siblingId], conversation: 'fresh_agent', input: { kind: 'original' } },
      context: { callerPermissionMode: 'default', actionRequestId: 'complete-causal-review' },
    })).resolves.toMatchObject({ disposition: 'accepted', invocation: { id: expect.any(String) } });
    expect(recoverOperation).toMatchObject({
      operation: 'invocations.recover',
      recoveries: [
        expect.objectContaining({ invocationId: parentId }),
        expect.objectContaining({ invocationId: failedId }),
        expect.objectContaining({ invocationId: siblingId }),
      ],
    });
  });
  it.each([
    { defaultTarget: 'session', conversationKind: 'existing_session', caller: 'calling-session', refuses: true },
    { defaultTarget: 'detached_run', conversationKind: 'existing_session', caller: 'calling-session', refuses: true },
    { defaultTarget: 'detached_run', conversationKind: 'origin_session', caller: 'calling-session', refuses: true },
    { defaultTarget: 'detached_run', conversationKind: 'origin_session', caller: 'other-agent-session', refuses: false },
  ] as const)('checks a $conversationKind wait before rows exist from $caller under a $defaultTarget default', async ({ defaultTarget, conversationKind, caller, refuses }) => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const normalizedDefinition = validateWorkflowDefinition({
      ...definition,
      blocks: [
        {
          kind: 'step', id: 'completed', document: { text: 'completed', references: [], attachments: [] },
          execution: { conversation: { kind: 'existing_session', sessionId: 'another-session', machineId: 'machine-1' } },
          input: [], result: { kind: 'text' },
        },
        {
          kind: 'step', id: 'work', document: { text: 'work', references: [], attachments: [] },
          execution: { conversation: conversationKind === 'origin_session' ? { kind: 'origin_session' }
            : { kind: 'existing_session', sessionId: 'calling-session', machineId: 'machine-1' } },
          input: [], result: { kind: 'text' },
        },
      ],
    }).normalizedDefinition!;
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: {
        startedBy: 'user', authoredDefinition: normalizedDefinition, workDepth: 0, frozenChildren: {}, metadata: null,
        definition: normalizedDefinition, source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1',
        executionTarget: { kind: defaultTarget },
        materializedLeaves: normalizedDefinition.blocks.flatMap((block) => block.kind === 'step' ? [{
          sourceKey: '$root', blockId: block.id, kind: 'step' as const,
          authoredWorkspace: { kind: 'inherit' as const },
          selection: block.execution ?? {}, executionTarget: { kind: 'session' as const },
        }] : []),
        workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct', originSessionId: 'calling-session' },
        authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      },
    }));
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'invocations.list') return { invocations: [], parentRevision: 0 };
      const run = { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
          attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
          id: runId, origin: { kind: 'direct' }, state: 'queued', revision: 0, machineId: 'machine-1',
          workflowCustodyState: 'pending', originDeliveryAckRevision: null,
          availability: { pause: true, resumeBoundary: false,
              restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      };
      if (operation.operation === 'get') return { run, acceptedEnvelope,
        checkpointEnvelope: checkpointEnvelope(runId, 'root-record', '1'), resultEnvelope: null };
      if (operation.operation === 'wait') return { observation: 'timeout', run };
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1', storage: { execute }, definitions: { get: vi.fn() },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
      doesImmediateEligibleStepTargetSession: doesWorkflowImmediateEligibleStepTargetSession,
    });

    const outcome: unknown = await owner.execute({
      actionId: 'workflow.run.wait', input: { runId, timeoutSeconds: 1 },
      context: { surface: 'agent', defaultSessionId: caller },
    }).catch((error: unknown) => error);
    if (refuses) expect(outcome).toMatchObject({ code: 'workflow_wait_self_dependency' });
    else expect(outcome).toMatchObject({ observation: 'timeout', run: { id: runId } });
  });

  it('refuses a narrower controller before mutation and preserves typed storage codes', async () => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const priorId = '44444444-4444-4444-8444-444444444444';
    const normalizedDefinition = validateWorkflowDefinition(definition).normalizedDefinition!;
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: {
        startedBy: 'user', authoredDefinition: normalizedDefinition, workDepth: 0, materializedLeaves: [], frozenChildren: {}, metadata: null,
        definition: normalizedDefinition, source: { kind: 'inline' },
        inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      },
    }));
    const runRow = { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null, id: runId, origin: { kind: 'direct' }, state: 'failed', revision: 1,
      attentionRequired: true, failureUnseen: true, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      machineId: 'machine-1', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
      availability: { pause: false, resumeBoundary: false,    restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
    const getExecute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'get') return { run: runRow, acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null };
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const narrowOwner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1', storage: { execute: getExecute }, definitions: { get: vi.fn() },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
    });
    await expect(narrowOwner.execute({
      actionId: 'workflow.run.invocations.retry',
      input: { runId, expectedRevision: 1, invocation: { recordId: priorId }, causalInvocationIds: [priorId], conversation: 'same_conversation', input: { kind: 'original' } },
      context: { callerPermissionMode: 'read-only' },
    })).rejects.toMatchObject({ code: 'run_access_denied' });
    expect(getExecute).toHaveBeenCalledTimes(1);

    const deniedExecute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'get') return { run: runRow, acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null };
      if (operation.operation === 'invocations.get') throw Object.assign(new Error('ineligible'), { response: { status: 422, data: { error: 'ineligible_state' } } });
      if (operation.operation === 'invocations.list') return { invocations: [{
        id: priorId, runId, sequence: '5', parentRecordId: null, memberOrdinal: '0', attempt: '0', contentRevision: '0', lifecycle: 'failed',
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }], nextCursor: undefined, parentRevision: 1 };
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const deniedOwner = createWorkflowRunActionOwner({
      resolveAccountId: async () => 'account-1', storage: { execute: deniedExecute }, definitions: { get: vi.fn() },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
    });
    await expect(deniedOwner.execute({
      actionId: 'workflow.run.invocations.retry',
      input: { runId, expectedRevision: 1, invocation: { recordId: priorId }, causalInvocationIds: [priorId], conversation: 'same_conversation', input: { kind: 'original' } },
      context: { callerPermissionMode: 'default' },
    })).rejects.toMatchObject({ code: 'ineligible_state' });
  });
});

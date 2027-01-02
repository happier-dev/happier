import { describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { x25519 } from '@noble/curves/ed25519';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '../../crypto/accountScopedCipher.js';
import { sealEncryptedDataKeyEnvelopeV1 } from '../../crypto/encryptedDataKeyEnvelopeV1.js';
import { encodeBase64 } from '../../crypto/base64.js';

import { createWorkflowAccountRunActionOwner, type WorkflowAccountRunActionDeps } from './workflowRunActions.js';
import { createWorkflowActionExecutor } from './workflowAccountActions.js';
import { createActionExecutor } from '../actionExecutor.js';
import { ActionRequestAttributionV1Schema } from '../actionRequestAttributionV1.js';
import { createEmptyActionAutomationPortV1 } from './actionAutomationAdmission.testkit.js';
import { normalizeActionsSettingsV1, setActionApprovalOverride, type ActionsSettingsV1 } from '../actionSettings.js';
import { API_TOKEN_FULL_GRANT_V1 } from '../../auth/apiTokenGrant.js';
import type { WorkflowActionExecuteArgs } from './types.js';
import {
  WorkflowDefinitionV1Schema, WorkflowProgressEnvelopeV1Schema, WorkflowRunInvocationIndexV1Schema,
  WorkflowRunSummaryV1Schema, deriveWorkflowReplacementId,
  openWorkflowProgressStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
  type WorkflowDefinitionV1, type WorkflowProgressEnvelopeV1, type WorkflowMaterializedLeafV1,
  type WorkflowAcceptedAuthorizationV1,
  validateWorkflowDefinition,
} from '../../workflows/index.js';
import { OPEN_A_PULL_REQUEST_WORKFLOW_V1 } from '../../workflows/builtins/openAPullRequest.js';

const runId = '11111111-1111-4111-8111-111111111111';
const rootId = '22222222-2222-4222-8222-222222222222';
const heldId = '33333333-3333-4333-8333-333333333333';
const childRunId = '44444444-4444-4444-8444-444444444444';
const timestamp = '2026-01-01T00:00:00.000Z';
const actor = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } as const;
const target = { runId, invocation: { recordId: heldId }, expectedContentRevision: '4' };
const program = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [
  { kind: 'step', id: 'draft', document: { text: 'Draft', references: [], attachments: [] }, input: [],
    result: { kind: 'decision', decisions: ['continue', 'stop'] }, pauseForReview: true },
] });

// Storage is the HTTP boundary. Domain authority, strict envelopes, and the result codec remain real.
function harness(options: Readonly<{
  definition?: WorkflowDefinitionV1;
  progress?: Partial<WorkflowProgressEnvelopeV1>;
  lifecycle?: 'admitting' | 'running' | 'waiting_for_approval' | 'waiting_for_review';
  callerAccountId?: string;
  loseResponse?: boolean;
  canContinue?: boolean;
  e2ee?: boolean;
  encryptedCaller?: boolean;
  unavailableKeyReason?: 'history_not_readable' | 'encryption_setup_required' | 'waiting_for_keys';
  materializedLeaves?: WorkflowMaterializedLeafV1[];
  access?: 'view' | 'edit';
  authorization?: WorkflowAcceptedAuthorizationV1;
  startedPlan?: WorkflowDefinitionV1;
  startedPlanSource?: 'inline' | 'saved';
  materializedStartedPlan?: WorkflowDefinitionV1;
}> = {}) {
  const runDataKey = options.e2ee ? randomBytes(32) : undefined;
  const ownerMachineKey = options.e2ee ? randomBytes(32) : undefined;
  const callerMachineKey = options.e2ee || options.encryptedCaller ? randomBytes(32) : undefined;
  const ownerMaterial = ownerMachineKey && createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
    material: { type: 'dataKey', machineKey: ownerMachineKey }, dataKeyPublicKey: x25519.getPublicKey(ownerMachineKey) });
  const callerMaterial = callerMachineKey && createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
    material: { type: 'dataKey', machineKey: callerMachineKey }, dataKeyPublicKey: x25519.getPublicKey(callerMachineKey) });
  const crypto = runDataKey ? { mode: 'e2ee' as const, runDataKey, randomBytes } : { mode: 'plain' as const };
  const ownerWitness = ownerMaterial ? { mode: 'e2ee' as const, version: 8, contentKeyFingerprint: ownerMaterial.contentPublicKeyFingerprint }
    : { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
  const ownerKeyEnvelope = ownerMachineKey && runDataKey ? encodeBase64(sealEncryptedDataKeyEnvelopeV1({
    purpose: 'workflow-run',
    suite: 'legacy',
    dataKey: runDataKey, recipientPublicKey: x25519.getPublicKey(ownerMachineKey), randomBytes })) : null;
  const callerKeyEnvelope = callerMachineKey && runDataKey ? encodeBase64(sealEncryptedDataKeyEnvelopeV1({
    purpose: 'workflow-run',
    suite: 'legacy',
    dataKey: runDataKey, recipientPublicKey: x25519.getPublicKey(callerMachineKey), randomBytes })) : null;
  const definition = options.definition ?? program;
  const run = WorkflowRunSummaryV1Schema.parse({ sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null, id: runId, origin: { kind: 'direct' }, state: 'waiting_for_review', revision: 7,
    attentionRequired: true, failureUnseen: false, invocationAttentionRequired: true, attentionSeenFailureAt: null, finishedAt: null,
    machineId: 'machine-a', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
    availability: { pause: true, resumeBoundary: false,
       restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
    createdAt: timestamp, updatedAt: timestamp });
  const rows = new Map<string, { index: ReturnType<typeof WorkflowRunInvocationIndexV1Schema.parse>; contentEnvelope: string; parentRevision: number }>();
  function storeRow(id: string, ordinal: string, progress: WorkflowProgressEnvelopeV1, lifecycle: 'admitting' | 'running' | 'waiting_for_approval' | 'waiting_for_review' | 'superseded') {
    const index = WorkflowRunInvocationIndexV1Schema.parse({ id, runId, sequence: id === rootId ? '0' : String(BigInt(progress.attempt) + 1n),
      parentRecordId: id === rootId ? null : rootId, memberOrdinal: ordinal, attempt: progress.attempt, contentRevision: id === rootId ? '0' : '4',
      lifecycle, createdAt: timestamp, updatedAt: timestamp });
    rows.set(id, { index, parentRevision: run.revision, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      ...crypto, binding: { v: 1, purpose: 'invocation_progress', accountId: 'owner', runId, recordId: id,
        sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: ordinal, attempt: progress.attempt }, progress })) });
  }
  storeRow(rootId, '0', WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
    invocationPath: { blockId: '$root', scope: [] }, blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId }), 'running');
  const leaf = definition.blocks[0]!;
  const heldProgress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
    invocationPath: { blockId: leaf.id, scope: [] }, blockKind: leaf.kind, attempt: '0', logicalInvocationRecordId: heldId,
    ...(leaf.kind === 'step' ? { execution: { kind: 'session', sessionId: 'conversation', localInputId: 'initial-input' },
      ...(leaf.pauseForReview ? { result: 'continue', review: { resultSource: { kind: 'execution_input' } } } : {}) } : {}), ...options.progress });
  if (heldProgress.execution === undefined) delete heldProgress.execution;
  storeRow(heldId, '0', heldProgress, options.lifecycle ?? 'waiting_for_review');
  const snapshot = { run, keyCensus: { runId, ownerAccountId: 'owner', encryptionMode: crypto.mode, access: options.access ?? 'edit',
    ownerAccountCurrentness: ownerWitness,
    dataEncryptionKey: options.unavailableKeyReason === 'history_not_readable' ? null : ownerKeyEnvelope,
    // A member who still holds a key opens the Run after its owner is erased, so unreadable history has neither key.
    callerDataEncryptionKey: options.unavailableKeyReason === 'waiting_for_keys' || options.unavailableKeyReason === 'history_not_readable'
      ? null : callerKeyEnvelope, visibleTeamId: null, recipients: [] },
    acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...crypto,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'owner', runId }, acceptedSnapshot: {
        definition, authoredDefinition: definition, startedBy: 'user', workDepth: 0, metadata: null, frozenChildren: {},
        materializedLeaves: options.materializedLeaves ?? [{ sourceKey: '$root', blockId: leaf.id,
          kind: leaf.kind === 'wait' ? 'wait' : 'step', selection: definition.defaults ?? {},
          authoredWorkspace: { kind: 'inherit' }, executionTarget: { kind: 'session' } }],
        source: { kind: 'inline' }, inputs: {}, machineId: 'machine-a', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: options.authorization ?? { admittedPermissionCeiling: 'safe-yolo', principal: { kind: 'host' } },
      } })), checkpointEnvelope: null, resultEnvelope: null };
  const operations: Readonly<Record<string, unknown>>[] = [];
  let lost = false;
  const deps: WorkflowAccountRunActionDeps = {
    resolveAccountId: async () => options.callerAccountId ?? 'owner',
    resolveEncryption: async () => callerMaterial && options.unavailableKeyReason !== 'encryption_setup_required' ? { kind: 'available', material: callerMaterial,
      witness: { mode: 'e2ee', version: 3, contentKeyFingerprint: callerMaterial.contentPublicKeyFingerprint } }
      : { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } },
    definitions: { get: async () => { throw new Error('frozen_review_must_not_read_live_definition'); } },
    normalizeAbsolutePath: directory => directory.startsWith('/') ? directory : null,
    randomBytes: length => {
      if (!options.e2ee) throw new Error('plain_run_is_keyless');
      return randomBytes(length);
    },
    observeRecovery: async () => {
      if (options.canContinue === false) throw new Error('offline_machine_cannot_be_observed');
      return { activity: 'not_active', canReattach: false, canContinueConversation: true };
    },
    storage: { execute: async operation => {
      operations.push(operation);
      if (operation.operation === 'get') {
        if (operation.runId === runId) return snapshot;
        if (operation.runId !== childRunId || !options.startedPlan) throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        return { ...snapshot, run: { ...run, id: childRunId, sourceArtifactId: options.startedPlanSource === 'saved' ? childRunId : null }, keyCensus: { ...snapshot.keyCensus, runId: childRunId },
          acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...crypto,
            binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'owner', runId: childRunId }, acceptedSnapshot: {
              definition: options.materializedStartedPlan ?? options.startedPlan, authoredDefinition: options.startedPlan, workDepth: 0, startedBy: 'user',
              metadata: null, frozenChildren: {}, materializedLeaves: [],
              source: options.startedPlanSource === 'saved'
                ? { kind: 'saved', definitionId: childRunId, revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: null }
                : { kind: 'inline' }, inputs: {},
              machineId: 'machine-a', executionTarget: { kind: 'session' },
              workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
              origin: { kind: 'direct' }, authorization: { admittedPermissionCeiling: 'safe-yolo', principal: { kind: 'host' } },
            } })) };
      }
      if (operation.operation === 'run-key.census') return snapshot.keyCensus;
      if (operation.operation === 'run-revisions.read') return 'recordId' in Object(operation.selector)
        ? { revisionRecord: null } : { revisionRecords: [] };
      if (operation.operation === 'invocations.list') return { invocations: [], parentRevision: run.revision };
      if (operation.operation === 'invocations.get') {
        const invocation = rows.get(String(operation.invocationId));
        if (!invocation) throw Object.assign(new Error('invocation_not_found'), { code: 'invocation_not_found' });
        return { invocation };
      }
      if (operation.operation === 'invocations.current') return { invocation: rows.get(heldId), parentRevision: run.revision };
      if (operation.operation === 'invocations.publish_draft' || operation.operation === 'invocations.complete_review') {
        if (options.access === 'view') throw Object.assign(new Error('run_access_denied'), {
          response: { status: 403, data: { error: 'run_access_denied' } },
        });
        const row = rows.get(String(operation.invocationId))!;
        if (row.index.contentRevision !== operation.expectedContentRevision) throw Object.assign(new Error('currentness_conflict'), { code: 'currentness_conflict' });
        row.contentEnvelope = String(operation.contentEnvelope);
        row.index = { ...row.index, contentRevision: String(BigInt(row.index.contentRevision) + 1n),
          ...(operation.mode === 'use_result' || operation.mode === 'withdraw' ? { lifecycle: 'completed' as const } : {}) };
        if (operation.operation === 'invocations.complete_review') {
          run.revision += 1;
          run.state = 'queued';
        }
        row.parentRevision = run.revision;
        if (options.loseResponse && !lost) { lost = true; throw new Error('response_lost'); }
        return operation.operation === 'invocations.publish_draft' ? { invocation: { index: row.index, contentEnvelope: row.contentEnvelope }, parentRevision: run.revision }
          : { run, invocation: row, disposition: operation.mode === 'generate' ? 'generation_requested' : 'completed' };
      }
      throw new Error(`unexpected_storage_operation:${String(operation.operation)}`);
    } },
  };
  const progress = (id = heldId) => {
    const row = rows.get(id)!;
    const opened = openWorkflowProgressStoredEnvelopeV1({ ...crypto, envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope)!,
      binding: { v: 1, purpose: 'invocation_progress', accountId: 'owner', runId, recordId: id,
        sequence: row.index.sequence, parentRecordId: row.index.parentRecordId, memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt } });
    if (opened.kind !== 'available') throw new Error('progress_unavailable');
    return opened.content;
  };
  return { owner: createWorkflowAccountRunActionOwner(deps), deps, rows, operations, progress, run, ownerWitness, storeRow };
}

describe('Account review Actions', () => {
  const richWait = (options?: Parameters<typeof harness>[0]) => harness({
    definition: WorkflowDefinitionV1Schema.parse({ version: 1, blocks: [{ kind: 'wait', id: 'release',
      document: { text: 'Ready to deploy?', references: [], attachments: [] },
      waitKind: 'Deployment approval',
      choices: [{ id: 'hold', label: 'Hold', description: 'Leave the preview running', requireNote: true }],
      links: [{ label: 'Preview', intent: { kind: 'external_url', url: 'https://preview.example.com/' } }],
      result: { kind: 'decision', decisions: ['hold'] },
    }] }),
    callerAccountId: 'editor', e2ee: true,
    progress: { timing: { startedAt: timestamp }, result: 'hold', review: { resultSource: { kind: 'published', by: 'agent' } } },
    ...options,
  });

  it('requires an authored reason and stamps the authenticated rich answer once', async () => {
    const h = richWait();
    const finish = (note?: string) => h.owner.execute({ actionId: 'workflow.run.invocations.complete_review',
      input: { ...target, mode: 'use_result', value: 'hold', ...(note === undefined ? {} : { note }) }, context: actor });
    await expect(finish('   ')).rejects.toMatchObject({ code: 'invalid_input' });
    expect(h.operations.filter(row => row.operation === 'invocations.complete_review')).toHaveLength(0);
    await expect(finish('  Ship on Monday  ')).resolves.toMatchObject({ invocation: { lifecycle: 'completed' } });
    const progress = h.progress();
    expect(progress).toMatchObject({ result: 'hold', timing: { finishedAt: expect.any(String) },
      review: { resultSource: { kind: 'human', accountId: 'editor' },
        decision: { kind: 'use_result', requestedFromContentRevision: '4', note: 'Ship on Monday' } } });
    await expect(finish('Ship on Monday')).resolves.toMatchObject({ invocation: { lifecycle: 'completed' } });
    await expect(finish('Different reason')).rejects.toMatchObject({ code: 'currentness_conflict' });
    expect(h.operations.filter(row => row.operation === 'invocations.complete_review')).toHaveLength(1);
    expect(h.progress()).toEqual(progress);
  });

  it('withdraws a wait without carrying a private draft forward, then rejoins the same revision', async () => {
    const h = richWait();
    const finish = () => h.owner.execute({ actionId: 'workflow.run.invocations.complete_review',
      input: { ...target, mode: 'withdraw' }, context: actor });
    await expect(finish()).resolves.toMatchObject({ disposition: 'completed', invocation: { lifecycle: 'completed' } });
    expect(h.progress().result).toBeUndefined();
    expect(h.progress()).toMatchObject({ timing: { finishedAt: expect.any(String) }, review: {
      resultSource: { kind: 'human', accountId: 'editor' }, decision: { kind: 'withdraw', requestedFromContentRevision: '4' },
    } });
    await expect(finish()).resolves.toMatchObject({ invocation: { lifecycle: 'completed' } });
    expect(h.operations.filter(row => row.operation === 'invocations.complete_review')).toHaveLength(1);
  });

  it('reads an old plain Run but sends no answer with the owning Account in encrypted mode', async () => {
    const h = richWait({ e2ee: false, encryptedCaller: true, callerAccountId: 'owner' });
    await expect(h.owner.execute({ actionId: 'workflow.run.invocations.get',
      input: { runId, invocationId: heldId }, context: actor }))
      .resolves.toMatchObject({ invocation: { index: { lifecycle: 'waiting_for_review' } } });
    await expect.soft(h.owner.execute({ actionId: 'workflow.run.invocations.complete_review',
      input: { ...target, mode: 'use_result', value: 'hold', note: 'Waiting for the preview' }, context: actor }))
      .rejects.toMatchObject({ code: 'waiting_for_keys' });
    expect(h.operations.filter(row => row.operation === 'invocations.complete_review')).toHaveLength(0);
  });

  it('does not take a withdrawal as the yes that opens a pull request after a second opinion disagreed', async () => {
    const disagreed = OPEN_A_PULL_REQUEST_WORKFLOW_V1.blocks[1]!;
    if (disagreed.kind !== 'if') throw new Error('fixture');
    const h = harness({ definition: WorkflowDefinitionV1Schema.parse({ version: 1, blocks: disagreed.then }), callerAccountId: 'editor' });
    const finish = (mode: 'withdraw' | 'use_result') => h.owner.execute({ actionId: 'workflow.run.invocations.complete_review',
      input: { ...target, mode }, context: actor });
    await expect(finish('withdraw')).rejects.toMatchObject({ code: 'invalid_input' });
    expect(h.rows.get(heldId)!.index).toMatchObject({ contentRevision: '4', lifecycle: 'waiting_for_review' });
    await expect(finish('use_result')).resolves.toMatchObject({ invocation: { lifecycle: 'completed' } });
  });

  it.each([
    ['use_result', 'storage_unavailable'], ['generate', 'storage_unavailable'],
    ['use_result', 'automation_api_request_failed'], ['generate', 'automation_api_request_failed'],
  ] as const)('preserves a received fetch storage refusal for %s (%s) instead of reporting a stale review', async (mode, code) => {
    const h = harness({ callerAccountId: 'editor', e2ee: true });
    const execute = h.deps.storage.execute;
    const owner = createWorkflowAccountRunActionOwner({ ...h.deps, storage: { execute: async (operation, options) => {
      if (operation.operation === 'invocations.complete_review') {
        // Fetch's AutomationApiError carries status/code, unlike Axios's response wrapper.
        throw Object.assign(new Error(code), { code, status: 503 });
      }
      return execute(operation, options);
    } } });
    await expect(owner.execute({ actionId: 'workflow.run.invocations.complete_review',
      input: { ...target, mode }, context: actor })).rejects.toMatchObject({ code: 'storage_unavailable', status: 503 });
    expect(h.rows.get(heldId)!.index).toMatchObject({ contentRevision: '4', lifecycle: 'waiting_for_review' });
  });

  it.each([false, true])('completes an auto-approved agent review with agent provenance and exact currentness (stale=%s)', async stale => {
    const h = harness({ callerAccountId: 'account-1' });
    const actionsSettings = setActionApprovalOverride({ settings: normalizeActionsSettingsV1({ v: 1 }),
      actionId: 'workflow.run.invocations.complete_review', surface: 'agent', approvalRequired: false });
    // These unreachable ports represent other transport boundaries. Review uses
    // the real Workflow owner above and only substitutes HTTP/Artifact storage.
    const unreachable = async (): Promise<never> => { throw new Error('unexpected_transport'); };
    const unavailable = async () => ({ ok: false as const, errorCode: 'source_unavailable' as const, error: 'unused' });
    const executor = createActionExecutor({
      readActionsSettings: () => actionsSettings,
      executionRunStart: unreachable, executionRunList: unreachable, executionRunGet: unreachable,
      detachedExecutionRunSend: unreachable, executionRunStop: unreachable, executionRunAction: unreachable,
      executionRunWait: unreachable, sessionOpen: unreachable, sessionFork: unreachable, sessionRollback: unreachable,
      sessionSpawnNew: unreachable, pathsListRecent: unreachable, machinesList: unreachable, serversList: unreachable,
      reviewEnginesList: unreachable, agentsBackendsList: unreachable, agentsModelsList: unreachable,
      sessionSendMessage: unreachable, sessionModeSet: unreachable, sessionModesList: unreachable,
      sessionList: unreachable, sessionActivityGet: unreachable,
      daemonMemorySearch: unreachable, daemonMemoryGetWindow: unreachable, daemonMemoryEnsureUpToDate: unreachable,
      resetGlobalVoiceAgent: unreachable,
      workflowAction: createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs: h.owner,
        definitions: { list: unavailable, get: unavailable, create: unavailable, update: unavailable, edit: unavailable, delete: unavailable } }),
      approvalsCreate: unreachable,
    });
    const input = { ...target, mode: 'use_result', value: 'stop' };
    const context = { surface: 'agent', authority: 'account_automation', serverId: 'home',
      runtimeAccountId: 'account-1', actionRequestId: 'review-attempt', actionCaller: { kind: 'host' },
      callerPermissionMode: 'safe-yolo' } as const;
    if (stale) h.rows.get(heldId)!.index = { ...h.rows.get(heldId)!.index, contentRevision: '5' };
    const decision = await executor.execute('workflow.run.invocations.complete_review', input, context);
    if (stale) {
      expect(decision).toMatchObject({ ok: false, errorCode: 'currentness_conflict' });
      expect(h.operations.some(operation => operation.operation === 'invocations.complete_review')).toBe(false);
      expect(h.progress().result).toBe('continue');
    } else {
      expect(decision).toMatchObject({ ok: true, result: { disposition: 'completed' } });
      expect(h.progress()).toMatchObject({ result: 'stop', review: { resultSource: { kind: 'published', by: 'agent' },
        decision: { kind: 'use_result', requestedFromContentRevision: '4' } } });
    }
  });

  describe('an answer that also changes the Run', () => {
    const answerId = 'workflow.run.invocations.complete_review';
    const editId = 'workflow.run.update';
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, blocks: [
      { kind: 'wait', id: 'release', document: { text: 'Go on?', references: [], attachments: [] }, waitKind: 'Question',
        choices: [{ id: 'yes', label: 'Yes' }], result: { kind: 'decision', decisions: ['yes'] } },
      { kind: 'step', id: 'build', document: { text: 'Build it', references: [], attachments: [] }, input: [] },
    ] });
    const changed = WorkflowDefinitionV1Schema.parse({ ...definition, blocks: [definition.blocks[0],
      { ...definition.blocks[1], document: { text: 'Build it smaller', references: [], attachments: [] } }] });
    const plain = { ...target, mode: 'use_result', value: 'yes' };
    const withUpdate = { ...plain, update: { requestId: 'answer-edit', expectedRevision: 0, definition: changed } };
    const waived = (...actionIds: readonly (typeof answerId | typeof editId)[]) => actionIds.reduce<ActionsSettingsV1>((settings, actionId) =>
      setActionApprovalOverride({ settings, actionId, surface: 'agent', approvalRequired: false }), normalizeActionsSettingsV1({ v: 1 }));
    const off = (settings: ActionsSettingsV1): ActionsSettingsV1 => normalizeActionsSettingsV1({ ...settings,
      actions: { ...settings.actions, [editId]: { ...settings.actions[editId], disabledSurfaces: ['agent'] } } });
    const agent = { surface: 'agent', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'account-1',
      actionRequestId: 'answer', actionCaller: { kind: 'host' }, callerPermissionMode: 'safe-yolo' } as const;
    const token = (...ids: string[]) => ({ ...agent, surface: 'api',
      externalActionTarget: { kind: 'machine', machineId: 'machine-a' }, externalActionCredential: { accountId: 'account-1', principalId: 'token',
      credentialId: 'token', grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids }, approve: false } } } as const);
    async function answer(input: unknown, context: typeof agent | ReturnType<typeof token>, settings = waived(answerId, editId)) {
      // The Run belongs to whoever answers: the token's Run to that token.
      const h = harness({ definition, callerAccountId: 'account-1',
        ...('externalActionCredential' in context ? { authorization: { admittedPermissionCeiling: 'safe-yolo' as const,
          principal: { kind: 'api' as const, accountId: 'account-1', principalId: 'token', credentialId: 'token' } } } : {}) });
      // The host's own check says that this token still counts.
      const runs = createWorkflowAccountRunActionOwner({ ...h.deps, isAcceptedAuthorizationCurrent: async () => true });
      const asked: unknown[] = [];
      const unavailable = async () => ({ ok: false as const, errorCode: 'source_unavailable' as const, error: 'unused' });
      const executor = createActionExecutor({
        readActionsSettings: () => settings,
        actionAutomations: createEmptyActionAutomationPortV1('account-1'),
        workflowAction: createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs,
          definitions: { list: unavailable, get: unavailable, create: unavailable, update: unavailable, edit: unavailable, delete: unavailable } }),
        approvalsCreate: async request => { asked.push(request); return { ok: true, artifactId: 'answer-ask' }; },
      });
      const result = await executor.execute(answerId, input, context);
      return { result, asked, operations: h.operations, stored: h.operations.filter(row => row.operation === 'invocations.complete_review') };
    }

    it('needs both rights from a token and refuses the missing one before it touches the Run', async () => {
      const refused = await answer(withUpdate, token(answerId));
      expect(refused.result).toMatchObject({ ok: false, errorCode: 'credential_scope_denied',
        details: { reason: 'action_not_granted', actionId: editId } });
      expect(refused.operations).toEqual([]);
      expect(refused.asked).toEqual([]);

      const allowed = await answer(withUpdate, token(answerId, editId));
      expect(allowed.result).toMatchObject({ ok: true, result: { disposition: 'completed' } });
      expect(allowed.stored).toMatchObject([{ updateRequestId: 'answer-edit' }]);

      const withoutChange = await answer(plain, token(answerId));
      expect(withoutChange.result).toMatchObject({ ok: true, result: { disposition: 'completed' } });
      expect(withoutChange.operations.some(row => row.operation === 'run-revisions.read')).toBe(false);
    });

    it('keeps a Session guest from adding a Saved Secret through a review answer', async () => {
      const sessionId = 'shared-session';
      const authorization = { admittedPermissionCeiling: 'safe-yolo',
        principal: { kind: 'session', sessionId } } as const;
      const h = harness({ definition, authorization, callerAccountId: 'owner' });
      const actionCaller = { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } as const;
      const actionRequestAttributionV1 = ActionRequestAttributionV1Schema.parse({ requestRef: 'guest-turn',
        requester: { serverId: 'home', accountId: 'guest' }, persona: { serverId: 'home', sessionId }, origin: null });
      const edited = WorkflowDefinitionV1Schema.parse({ ...definition, defaults: {
        ...definition.defaults, secretReferenceOverlay: { v: 1, bindings: { API_KEY: { ref: 'happier:shared-secret:v1:example', revision: 1 } } },
      } });
      const input = { ...withUpdate, mode: 'use_result' as const, update: { ...withUpdate.update, definition: edited } };
      const before = h.rows.get(heldId)!.contentEnvelope;
      await expect(h.owner.execute({ actionId: answerId, input, context: {
        ...agent, actionCaller, actionRequestAttributionV1, runtimeAccountId: 'owner',
      } })).rejects.toMatchObject({ code: 'permission_denied', effectAttempted: false });
      // The Run owner can answer, and even they cannot attach a new secret to an already admitted Run.
      await expect(h.owner.execute({ actionId: answerId, input, context: actor }))
        .rejects.toMatchObject({ code: 'unsupported_change' });
      expect(h.rows.get(heldId)!.contentEnvelope).toBe(before);
      expect(h.rows.get(heldId)!.index.lifecycle).toBe('waiting_for_review');
    });

    it('says why the change was refused, never that storage is unavailable, and leaves the question open', async () => {
      const grouped = WorkflowDefinitionV1Schema.parse({ ...definition, blocks: [...definition.blocks,
        { kind: 'group', id: 'together', body: [{ kind: 'wait', id: 'agree', document: { text: 'Agree', references: [], attachments: [] } }] }] });
      const refused = await answer({ ...withUpdate, update: { ...withUpdate.update, definition: grouped } }, agent);
      expect(refused.result).toMatchObject({ ok: false, errorCode: 'unsupported_change' });
      expect(refused.stored).toEqual([]);
      const late = await answer({ ...withUpdate, update: { ...withUpdate.update, expectedRevision: 3 } }, agent);
      expect(late.result).toMatchObject({ ok: false, errorCode: 'stale_revision' });
      expect(late.stored).toEqual([]);
    });

    it('follows the stricter saved choice for the change when an Agent answers', async () => {
      const ask = setActionApprovalOverride({ settings: waived(answerId), actionId: editId, surface: 'agent', approvalRequired: true });
      const waiting = await answer(withUpdate, agent, ask);
      expect(waiting.result).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'answer-ask' } });
      expect(waiting.asked).toHaveLength(1);
      expect(waiting.stored).toEqual([]);

      const never = await answer(withUpdate, agent, off(waived(answerId, editId)));
      expect(never.result).toMatchObject({ ok: false, errorCode: 'action_disabled' });
      expect(never.operations).toEqual([]);
      expect(never.asked).toEqual([]);

      const allowed = await answer(withUpdate, agent);
      expect(allowed.result).toMatchObject({ ok: true, result: { disposition: 'completed' } });
      expect(allowed.stored).toMatchObject([{ updateRequestId: 'answer-edit' }]);

      // The choice for changes says nothing about an answer without one.
      for (const settings of [ask, off(waived(answerId))]) {
        const withoutChange = await answer(plain, agent, settings);
        expect(withoutChange.result).toMatchObject({ ok: true, result: { disposition: 'completed' } });
        expect(withoutChange.asked).toEqual([]);
      }
    });
  });

  it('routes Voice review completion through the shared Ask and waiver policy across authorities', async () => {
    const unreachable = async (): Promise<never> => { throw new Error('unexpected_transport'); };
    const unavailable = async () => ({ ok: false as const, errorCode: 'source_unavailable' as const, error: 'unused' });
    const createExecutor = (
      h: ReturnType<typeof harness>,
      actionsSettings: ReturnType<typeof normalizeActionsSettingsV1>,
      approvalsCreated: unknown[],
    ) => createActionExecutor({
      readActionsSettings: () => actionsSettings,
      executionRunStart: unreachable, executionRunList: unreachable, executionRunGet: unreachable,
      detachedExecutionRunSend: unreachable, executionRunStop: unreachable, executionRunAction: unreachable,
      executionRunWait: unreachable, sessionOpen: unreachable, sessionFork: unreachable, sessionRollback: unreachable,
      sessionSpawnNew: unreachable, pathsListRecent: unreachable, machinesList: unreachable, serversList: unreachable,
      reviewEnginesList: unreachable, agentsBackendsList: unreachable, agentsModelsList: unreachable,
      sessionSendMessage: unreachable, sessionModeSet: unreachable, sessionModesList: unreachable,
      sessionList: unreachable, sessionActivityGet: unreachable,
      daemonMemorySearch: unreachable, daemonMemoryGetWindow: unreachable, daemonMemoryEnsureUpToDate: unreachable,
      resetGlobalVoiceAgent: unreachable,
      workflowAction: createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs: h.owner,
        definitions: { list: unavailable, get: unavailable, create: unavailable, update: unavailable, edit: unavailable, delete: unavailable } }),
      approvalsCreate: async args => {
        approvalsCreated.push(args);
        return { ok: true, artifactId: 'voice-review-ask-1' };
      },
    });
    const input = { ...target, mode: 'use_result', value: 'stop' };
    const baseContext = { surface: 'voice', authority: 'account_automation', serverId: 'home',
      runtimeAccountId: 'account-1', actionRequestId: 'voice-review-attempt', actionCaller: { kind: 'host' },
      callerPermissionMode: 'safe-yolo' } as const;

    // Default Ask ON creates an approval request without mutating the held invocation.
    const defaultHarness = harness({ callerAccountId: 'account-1' });
    const defaultApprovals: unknown[] = [];
    const defaultDecision = await createExecutor(defaultHarness, normalizeActionsSettingsV1({ v: 1 }), defaultApprovals)
      .execute('workflow.run.invocations.complete_review', input, baseContext);
    expect(defaultDecision).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'voice-review-ask-1' } });
    expect(defaultApprovals).toHaveLength(1);
    expect(defaultHarness.operations.some(operation => operation.operation === 'invocations.complete_review')).toBe(false);

    // Disabled Voice refuses before creating an approval or touching storage.
    const disabledHarness = harness({ callerAccountId: 'account-1' });
    const disabledApprovals: unknown[] = [];
    const disabledSettings = normalizeActionsSettingsV1({ v: 1, actions: {
      'workflow.run.invocations.complete_review': { disabledSurfaces: ['voice'] },
    } });
    const disabledDecision = await createExecutor(disabledHarness, disabledSettings, disabledApprovals)
      .execute('workflow.run.invocations.complete_review', input, baseContext);
    expect(disabledDecision).toMatchObject({ ok: false, errorCode: 'action_disabled' });
    expect(disabledApprovals).toEqual([]);
    expect(disabledHarness.operations).toEqual([]);

    // Waived Voice completes review cleanly with authority-accurate provenance and rejects stale revisions.
    for (const authority of ['account_automation', 'present_user'] as const) {
      const h = harness({ callerAccountId: 'account-1' });
      const approvalsCreated: unknown[] = [];
      const waived = setActionApprovalOverride({ settings: normalizeActionsSettingsV1({ v: 1 }),
        actionId: 'workflow.run.invocations.complete_review', surface: 'voice', approvalRequired: false });
      const executor = createExecutor(h, waived, approvalsCreated);
      const decision = await executor.execute('workflow.run.invocations.complete_review', input, { ...baseContext, authority });
      expect(decision).toMatchObject({ ok: true, result: { disposition: 'completed' } });
      expect(approvalsCreated).toEqual([]);
      expect(h.progress()).toMatchObject({
        result: 'stop',
        review: {
          resultSource: authority === 'present_user' ? { kind: 'human', accountId: 'account-1' } : { kind: 'published', by: 'agent' },
          decision: { kind: 'use_result', requestedFromContentRevision: '4' },
        },
      });
      await expect(executor.execute('workflow.run.invocations.complete_review',
        { ...input, value: 'continue' }, { ...baseContext, authority }))
        .resolves.toMatchObject({ ok: false, errorCode: 'currentness_conflict' });
    }
  });

  it.each(['history_not_readable', 'encryption_setup_required', 'waiting_for_keys'] as const)(
    'keeps %s visible at review ingress without mutating the held row', async unavailableKeyReason => {
      const h = harness({ e2ee: true, unavailableKeyReason });
      const unavailable = async () => ({ ok: false as const, errorCode: 'source_unavailable' as const, error: 'unused' });
      const execute = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs: h.owner,
        definitions: { list: unavailable, get: unavailable, create: unavailable, update: unavailable, edit: unavailable, delete: unavailable } });
      const before = h.rows.get(heldId)!.contentEnvelope;
      await expect(execute({ actionId: 'workflow.run.invocations.complete_review',
        input: { ...target, mode: 'use_result' }, context: actor }))
        .resolves.toMatchObject({ ok: false, errorCode: unavailableKeyReason });
      expect(h.rows.get(heldId)!.contentEnvelope).toBe(before);
      expect(h.operations.some(operation => operation.operation === 'invocations.complete_review')).toBe(false);
    },
  );

  it.each([false, true])('refuses attaching an earlier Plan Run to a changed proposal (supplied=%s)', async supplied => {
    const proposalA = WorkflowDefinitionV1Schema.parse({ ...program, defaults: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
    } });
    const proposalB = WorkflowDefinitionV1Schema.parse({ ...proposalA, blocks: [{ ...program.blocks[0],
      document: { text: 'A different proposal', references: [], attachments: [] } }] });
    expect(validateWorkflowDefinition(proposalA).valid).toBe(true);
    expect(validateWorkflowDefinition(proposalB).valid).toBe(true);
    const definition = WorkflowDefinitionV1Schema.parse({ ...program, blocks: [{ ...program.blocks[0],
      result: { kind: 'json', schema: { type: 'object' } } }] });
    const value = { document: 'Proposal B', proposal: proposalB };
    const h = harness({ definition, startedPlan: proposalA, progress: { result: supplied ? { document: 'Proposal A', proposal: proposalA } : value } });
    const before = h.rows.get(heldId)!.contentEnvelope;
    await expect(h.owner.execute({ actionId: 'workflow.run.invocations.complete_review', input: { ...target, mode: 'use_result',
      ...(supplied ? { value } : {}), followUp: { kind: 'run_started', runId: childRunId } }, context: actor }))
      .rejects.toMatchObject({ code: 'invalid_input' });
    expect(h.rows.get(heldId)!.contentEnvelope).toBe(before);
    expect(h.operations.some(operation => operation.operation === 'invocations.complete_review')).toBe(false);
  });

  it.each(['inline', 'saved'] as const)('accepts a matching normalized Plan proposal and rejoins its lost completion response (source=%s)', async startedPlanSource => {
    const definition = WorkflowDefinitionV1Schema.parse({ ...program, blocks: [{ ...program.blocks[0],
      result: { kind: 'json', schema: { type: 'object' } } }] });
    const proposal = WorkflowDefinitionV1Schema.parse({ ...program, defaults: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
    } });
    expect(validateWorkflowDefinition(proposal).valid).toBe(true);
    const materialized = WorkflowDefinitionV1Schema.parse({ ...proposal, defaults: { ...proposal.defaults, permissionMode: 'read-only' } });
    const h = harness({ definition, startedPlan: proposal, startedPlanSource, materializedStartedPlan: materialized,
      progress: { result: { document: 'Proposal A', proposal } }, loseResponse: true });
    const child = await h.owner.execute({ actionId: 'workflow.run.get', input: { runId: childRunId }, context: actor });
    expect(child).toMatchObject({ definition: materialized, authoredDefinition: proposal });
    const args = { actionId: 'workflow.run.invocations.complete_review', input: { ...target, mode: 'use_result',
      followUp: { kind: 'run_started', runId: childRunId } }, context: actor } as const;
    await expect(h.owner.execute(args)).resolves.toMatchObject({ disposition: 'completed' });
    await expect(h.owner.execute(args)).resolves.toMatchObject({ disposition: 'completed' });
    expect(h.progress().review?.decision).toMatchObject({ followUp: { kind: 'run_started', runId: childRunId } });
    expect(h.operations.filter(operation => operation.operation === 'invocations.complete_review')).toHaveLength(1);
  });
  it('records a later offline Generate against the last retained same-conversation attempt', async () => {
    const historicalId = '44444444-4444-4444-8444-444444444444';
    const h = harness({ canContinue: false, progress: { execution: undefined, attempt: '1',
      logicalInvocationRecordId: historicalId, previousAttemptRecordId: historicalId,
      reason: { code: 'workflow_conversation_unavailable' },
      recovery: { conversation: 'same_conversation', input: { kind: 'original' } } } });
    h.storeRow(historicalId, '0', WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
      invocationPath: { blockId: 'draft', scope: [] }, blockKind: 'step', attempt: '0', logicalInvocationRecordId: historicalId,
      execution: { kind: 'session', sessionId: 'conversation', localInputId: 'initial-input' }, result: 'continue',
      review: { decision: { kind: 'generate', requestedFromContentRevision: '3' } } }), 'superseded');
    await expect(h.owner.execute({ actionId: 'workflow.run.invocations.complete_review', input: { ...target, mode: 'generate' },
      context: actor })).resolves.toMatchObject({ disposition: 'generation_requested' });
    expect(h.progress()).toMatchObject({ attempt: '1', review: { decision: { kind: 'generate' } } });
    expect(h.progress().execution).toBeUndefined();
    expect(h.progress(historicalId)).toMatchObject({ result: 'continue', execution: { localInputId: 'initial-input' } });
  });
  it.each(['use_result', 'generate'] as const)('allows %s from an authorized automated caller without a present-user floor', async mode => {
    const h = harness();
    await expect(h.owner.execute({ actionId: 'workflow.run.invocations.complete_review', input: { ...target, mode },
      context: { ...actor, authority: 'account_automation', externalActionTarget: { kind: 'machine', machineId: 'machine-a' } } }))
      .resolves.toMatchObject({ disposition: mode === 'use_result' ? 'completed' : 'generation_requested' });
    expect(h.operations.filter(operation => operation.operation === 'invocations.current')).toHaveLength(0);
  });

  it('accepts supplied bytes with the answering Account while retaining exact owned input', async () => {
    const h = harness({ callerAccountId: 'editor' });
    const result = await h.owner.execute({ actionId: 'workflow.run.invocations.complete_review',
      input: { ...target, mode: 'use_result', value: 'stop' }, context: actor });
    expect(result).toMatchObject({ disposition: 'completed', invocation: { lifecycle: 'completed', contentRevision: '5' } });
    expect(h.progress()).toMatchObject({ result: 'stop', execution: { localInputId: 'initial-input' }, review: {
      resultSource: { kind: 'human', accountId: 'editor' }, decision: { kind: 'use_result', requestedFromContentRevision: '4' } } });
  });

  it.each([false, true])('attributes agent-sourced complete_review without turning the Account into a human (e2ee=%s)', async e2ee => {
    const contexts = [
      { ...actor, actionCaller: { kind: 'session', sessionId: 'agent-session' } },
      { ...actor, surface: 'cli', sessionInputSource: { sourceSessionId: 'agent-session', sourceTurnId: 'turn-1', via: 'action' } },
      { ...actor, surface: 'mcp' },
      { ...actor, authority: 'account_automation', surface: 'agent' },
      { ...actor, approvedActionReplay: { artifactId: 'review-approval', origin: { surface: 'agent', accountId: 'editor',
        caller: { kind: 'session', sessionId: 'agent-session' } } } },
    ] satisfies WorkflowActionExecuteArgs['context'][];
    for (const context of contexts) {
      const h = harness({ callerAccountId: 'editor', e2ee, loseResponse: true });
      const args = { actionId: 'workflow.run.invocations.complete_review',
        input: { ...target, mode: 'use_result', value: 'stop' }, context } as const;
      await expect(h.owner.execute(args)).resolves.toMatchObject({ disposition: 'completed' });
      expect(h.progress()).toMatchObject({ result: 'stop', review: { resultSource: { kind: 'published', by: 'agent' } } });
      await expect(h.owner.execute(args)).resolves.toMatchObject({ disposition: 'completed' });
      expect(h.operations.filter(operation => operation.operation === 'invocations.complete_review')).toHaveLength(1);
      // Matching bytes do not let a different caller source claim this acknowledgement.
      await expect(h.owner.execute({ ...args, context: actor })).rejects.toMatchObject({ code: 'currentness_conflict' });
    }
  });

  it.each([false, true])('finishes the accepted occurrence once with its exact stored value and source (e2ee=%s)', async e2ee => {
    const h = harness({ e2ee, progress: { timing: { startedAt: '2026-10-11T10:00:00.000Z' } } });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-11T10:03:00.000Z'));
    try {
      await h.owner.execute({ actionId: 'workflow.run.invocations.complete_review', input: { ...target, mode: 'use_result' }, context: actor });
      expect(h.progress()).toMatchObject({ result: 'continue', review: { resultSource: { kind: 'execution_input' } },
        timing: { startedAt: '2026-10-11T10:00:00.000Z', finishedAt: '2026-10-11T10:03:00.000Z' } });
      clock.mockReturnValue(Date.parse('2026-10-11T11:00:00.000Z'));
      await h.owner.execute({ actionId: 'workflow.run.invocations.complete_review', input: { ...target, mode: 'use_result' }, context: actor });
      expect(h.progress().timing?.finishedAt).toBe('2026-10-11T10:03:00.000Z');
      expect(h.operations.filter(operation => operation.operation === 'invocations.complete_review')).toHaveLength(1);
    } finally { clock.mockRestore(); }
  });

  it('validates against the frozen leaf rather than a cached progress contract', async () => {
    const h = harness({ progress: { resultContract: { kind: 'text' } } });
    const before = h.rows.get(heldId)!.contentEnvelope;
    await expect(h.owner.execute({ actionId: 'workflow.run.invocations.publish_draft', input: { ...target, value: 'maybe' }, context: actor }))
      .rejects.toMatchObject({ code: 'invalid_input' });
    expect(h.rows.get(heldId)!.contentEnvelope).toBe(before);
  });

  it('never rebases a stale human decision onto a newer publication', async () => {
    const h = harness();
    h.rows.get(heldId)!.index = { ...h.rows.get(heldId)!.index, contentRevision: '5' };
    await expect(h.owner.execute({ actionId: 'workflow.run.invocations.complete_review',
      input: { ...target, mode: 'use_result', value: 'stop' }, context: actor })).rejects.toMatchObject({ code: 'currentness_conflict' });
    expect(h.progress().result).toBe('continue');
    expect(h.operations.some(operation => operation.operation === 'invocations.complete_review')).toBe(false);
  });

  it('rejoins the exact accepted plan after response loss and conflicts on different follow-up', async () => {
    const definition = WorkflowDefinitionV1Schema.parse({ ...program, blocks: [{ ...program.blocks[0],
      result: { kind: 'json', schema: { type: 'object', properties: { document: { type: 'string' } }, required: ['document'], additionalProperties: false } } }] });
    const h = harness({ definition, progress: { result: { document: 'First plan' } }, loseResponse: true });
    const args = { actionId: 'workflow.run.invocations.complete_review', input: { ...target, mode: 'use_result',
      value: { document: 'Edited plan' }, followUp: { kind: 'editing' } }, context: actor } as const;
    await expect(h.owner.execute(args)).resolves.toMatchObject({ disposition: 'completed' });
    await expect(h.owner.execute(args)).resolves.toMatchObject({ disposition: 'completed' });
    await expect(h.owner.execute({ ...args, input: { ...args.input, followUp: { kind: 'run_started', runId } } }))
      .rejects.toMatchObject({ code: 'currentness_conflict' });
    expect(h.operations.filter(operation => operation.operation === 'invocations.complete_review')).toHaveLength(1);
    expect(h.progress().result).toEqual({ document: 'Edited plan' });
  });

  it('requires an exact uncertainty acknowledgement before generation', async () => {
    const h = harness({ progress: { uncertainPriorEffects: { activity: 'stopped' } } });
    await expect(h.owner.execute({ actionId: 'workflow.run.invocations.complete_review', input: { ...target, mode: 'generate' }, context: actor }))
      .rejects.toMatchObject({ code: 'workflow_outcome_unresolved' });
    await expect(h.owner.execute({ actionId: 'workflow.run.invocations.complete_review',
      input: { ...target, mode: 'generate', acknowledgeUncertainPriorEffects: true }, context: actor })).resolves.toMatchObject({ disposition: 'generation_requested' });
  });

  it('records offline generation intent without live continuation capability', async () => {
    const h = harness({ canContinue: false });
    await expect(h.owner.execute({ actionId: 'workflow.run.invocations.complete_review', input: { ...target, mode: 'generate' }, context: actor }))
      .resolves.toMatchObject({ disposition: 'generation_requested', invocation: { id: heldId, lifecycle: 'waiting_for_review' } });
    expect(h.progress()).toMatchObject({ result: 'continue', execution: { localInputId: 'initial-input' },
      review: { decision: { kind: 'generate', requestedFromContentRevision: '4' } } });
    expect(h.run.state).toBe('queued');
    expect(h.rows.size).toBe(2);
  });

  describe('a Run started with a token, where nothing here can look the token up', () => {
    const tokenRun = (canContinue: boolean) => harness({ canContinue, authorization: { admittedPermissionCeiling: 'safe-yolo',
      principal: { kind: 'api', accountId: 'owner', principalId: 'api-user', credentialId: 'revocable-token' } } });

    it.each([['use_result', 'completed'], ['generate', 'generation_requested']] as const)(
      'lets the person in the App decide (%s)', async (mode, disposition) => {
        await expect(tokenRun(false).owner.execute({ actionId: 'workflow.run.invocations.complete_review', input: { ...target, mode },
          context: actor })).resolves.toMatchObject({ disposition });
      });

    it.each([
      ['a token', { authority: 'account_automation' }], ['an Agent', { surface: 'agent', authority: 'account_automation' }],
      ['an Agent’s Session', { actionCaller: { kind: 'session', sessionId: 'session-1' } }],
      ['a document an Agent wrote', { agentAuthoredContent: true }], ['a document of another person', { contentFromAnotherPerson: true }],
      ['an approved request', { approvedActionReplay: { artifactId: 'approved' } }],
      ['a plugin page’s button', { presentedActionControlRequestId: 'page-button' }], ['Voice', { surface: 'voice' }],
      ['the command line', { surface: 'cli' }], ['a person below the Run’s ceiling', { callerPermissionMode: 'default' }],
    ] as const)('refuses %s', async (_who, context) => {
      for (const mode of ['use_result', 'generate'] as const) {
        const h = tokenRun(false);
        await expect(h.owner.execute({ actionId: 'workflow.run.invocations.complete_review', input: { ...target, mode },
          context: { ...actor, ...context } })).rejects.toMatchObject({ code: 'run_access_denied' });
        expect(h.rows.get(heldId)!.index.contentRevision).toBe('4');
        expect(h.run.state).not.toBe('queued');
      }
    });
  });

  it.each([true, false])('publishes separately only when a running step opts in (%s)', async showProvisionalResult => {
    const definition = WorkflowDefinitionV1Schema.parse({ ...program, blocks: [{ ...program.blocks[0],
      pauseForReview: false, ...(showProvisionalResult ? { showProvisionalResult } : {}),
    }] });
    const h = harness({ definition, lifecycle: 'running' });
    const publish = (value: string, expectedContentRevision = '4') => h.owner.execute({
      actionId: 'workflow.run.invocations.publish_draft', input: { ...target, value, expectedContentRevision },
      context: { ...actor, surface: 'agent', authority: 'account_automation' },
    });
    if (!showProvisionalResult) {
      await expect(publish('stop')).rejects.toMatchObject({ code: 'ineligible_state' });
      return;
    }
    await expect(publish('invalid')).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(publish('stop')).resolves.toMatchObject({
      invocation: { index: { lifecycle: 'running', contentRevision: '5' }, progress: { provisionalResult: 'stop' } },
    });
    await expect(publish('continue')).rejects.toMatchObject({ code: 'currentness_conflict' });
    await expect(publish('continue', '5')).resolves.toMatchObject({
      invocation: { index: { lifecycle: 'running', contentRevision: '6' }, progress: { provisionalResult: 'continue' } },
    });
    expect(h.progress().result).toBeUndefined();
    expect(h.progress().review).toBeUndefined();
  });

  it('rejects combining provisional publication with a review hold', () => {
    const definition = WorkflowDefinitionV1Schema.safeParse({ ...program, blocks: [{ ...program.blocks[0],
      showProvisionalResult: true,
    }] });
    expect(definition.error?.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: ['blocks', 0, 'showProvisionalResult'], code: 'custom' }),
    ]));
  });

  it.each(['admitting', 'running', 'waiting_for_approval'] as const)('publishes the %s initial input without releasing it', async lifecycle => {
    const h = harness({ lifecycle });
    const published = await h.owner.execute({ actionId: 'workflow.run.invocations.publish_draft', input: { ...target, value: 'stop' },
      context: { ...actor, surface: 'agent', authority: 'account_automation' } });
    expect(published).toMatchObject({ invocation: { index: { lifecycle, contentRevision: '5' }, progress: {
      result: 'stop', review: { resultSource: { kind: 'published', by: 'agent' } }, execution: { localInputId: 'initial-input' } } } });
    expect(h.run.revision).toBe(7);
    expect(h.operations.filter(operation => operation.operation === 'invocations.current')).toHaveLength(0);
  });

  it('records generation intent on the held row and rejoins a lost response once', async () => {
    const h = harness({ loseResponse: true });
    const args = { actionId: 'workflow.run.invocations.complete_review', input: { ...target, mode: 'generate' }, context: actor } as const;
    await expect(h.owner.execute(args)).resolves.toMatchObject({ disposition: 'generation_requested', invocation: { id: heldId, lifecycle: 'waiting_for_review' } });
    await expect(h.owner.execute(args)).resolves.toMatchObject({ disposition: 'generation_requested' });
    expect(h.progress()).toMatchObject({ result: 'continue', execution: { localInputId: 'initial-input' },
      review: { decision: { kind: 'generate', requestedFromContentRevision: '4' } } });
    expect(h.operations.filter(operation => operation.operation === 'invocations.complete_review')).toHaveLength(1);
    expect(h.rows.size).toBe(2);
  });

  it('rejoins generation after supersession through the deterministic replacement', async () => {
    const h = harness();
    const args = { actionId: 'workflow.run.invocations.complete_review', input: { ...target, mode: 'generate' }, context: actor } as const;
    await h.owner.execute(args);
    const old = h.rows.get(heldId)!;
    old.index = { ...old.index, lifecycle: 'superseded', contentRevision: '6' };
    const replacementId = deriveWorkflowReplacementId(['workflow.review.generate', runId, heldId, '4']);
    const index = { ...old.index, id: replacementId, sequence: '2', attempt: '1', lifecycle: 'pending' as const, contentRevision: '0' };
    h.rows.set(replacementId, { index, parentRevision: h.run.revision, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'owner', runId, recordId: replacementId,
        sequence: '2', attempt: '1', memberOrdinal: '0', parentRecordId: rootId }, progress: { kind: 'happier.workflow-progress.v1',
        blockKind: 'step', invocationPath: { blockId: 'draft', scope: [] }, attempt: '1', logicalInvocationRecordId: heldId, previousAttemptRecordId: heldId } })) });
    await expect(h.owner.execute(args)).resolves.toMatchObject({ disposition: 'generation_requested', invocation: { id: replacementId } });
    expect(h.operations.filter(operation => operation.operation === 'invocations.complete_review')).toHaveLength(1);
    for (const lifecycle of ['superseded', 'cancelled'] as const) {
      const replacement = h.rows.get(replacementId)!;
      replacement.index = { ...replacement.index, lifecycle };
      await expect(h.owner.execute(args)).rejects.toMatchObject({ code: 'currentness_conflict' });
    }
  });

  it.each(['use_result', 'generate'] as const)('requires current controller dominance for %s', async mode => {
    const h = harness();
    await expect(h.owner.execute({ actionId: 'workflow.run.invocations.complete_review', input: { ...target, mode },
      context: { ...actor, callerPermissionMode: 'read-only' } })).rejects.toMatchObject({ code: 'run_access_denied' });
    expect(h.rows.get(heldId)!.index.contentRevision).toBe('4');
  });

  it.each([
    { name: 'the person', context: actor, source: { kind: 'human', accountId: 'editor' } },
    { name: 'an Agent', context: { ...actor, authority: 'account_automation', surface: 'agent' }, source: { kind: 'published', by: 'agent' } },
  ] as const)('records Continue by $name on a fieldless Wait without an answer value', async ({ context, source }) => {
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [
      { kind: 'wait', id: 'wait', document: { text: 'Continue?', references: [], attachments: [] } },
    ] });
    const h = harness({ definition, callerAccountId: 'editor' });
    await expect(h.owner.execute({ actionId: 'workflow.run.invocations.complete_review', input: { ...target, mode: 'generate' }, context: actor }))
      .rejects.toMatchObject({ code: 'continuation_unavailable' });
    await expect(h.owner.execute({ actionId: 'workflow.run.invocations.complete_review', input: { ...target, mode: 'use_result' }, context }))
      .resolves.toMatchObject({ disposition: 'completed', invocation: { lifecycle: 'completed' } });
    expect(h.progress().result).toBeUndefined();
    expect(h.progress().review).toEqual({ resultSource: source, decision: { kind: 'use_result', requestedFromContentRevision: '4' } });
  });

  it('routes both review operations through the Account Action ingress', async () => {
    const h = harness();
    const unavailable = async () => ({ ok: false as const, errorCode: 'source_unavailable' as const, error: 'unused' });
    const execute = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs: h.owner,
      definitions: { list: unavailable, get: unavailable, create: unavailable, update: unavailable, edit: unavailable, delete: unavailable } });
    await expect(execute({ actionId: 'workflow.run.invocations.publish_draft', input: { ...target, value: 'stop' }, context: actor }))
      .resolves.toMatchObject({ invocation: { progress: { result: 'stop' } } });
    const args: WorkflowActionExecuteArgs<'workflow.run.invocations.complete_review'> = { actionId: 'workflow.run.invocations.complete_review',
      input: { ...target, expectedContentRevision: '5', mode: 'use_result' }, context: actor };
    await expect(execute(args)).resolves.toMatchObject({ disposition: 'completed' });
  });

  it('rejects publication during the exact generated input but permits a held failed generation', async () => {
    const previousId = '44444444-4444-4444-8444-444444444444';
    const h = harness({ lifecycle: 'running', progress: { attempt: '1', previousAttemptRecordId: previousId, logicalInvocationRecordId: previousId } });
    const index = { ...h.rows.get(heldId)!.index, id: previousId, attempt: '0', sequence: '1', lifecycle: 'superseded' as const };
    h.rows.set(previousId, { index, parentRevision: 7, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'owner', runId, recordId: previousId,
        sequence: '1', parentRecordId: rootId, memberOrdinal: '0', attempt: '0' }, progress: {
        kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'draft', scope: [] }, attempt: '0',
        logicalInvocationRecordId: previousId, review: { decision: { kind: 'generate', requestedFromContentRevision: '3' } }, result: 'continue' } })) });
    const args = { actionId: 'workflow.run.invocations.publish_draft', input: { ...target, value: 'stop' }, context: actor } as const;
    await expect(h.owner.execute(args)).rejects.toMatchObject({ code: 'ineligible_state' });
    expect(h.progress().result).toBe('continue');
    h.rows.get(heldId)!.index = { ...h.rows.get(heldId)!.index, lifecycle: 'waiting_for_review' };
    await expect(h.owner.execute(args)).resolves.toMatchObject({ invocation: { progress: { result: 'stop' } } });
  });

  it('distinguishes an explicit Wait text contract from fieldless Continue', async () => {
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [
      { kind: 'wait', id: 'wait', document: { text: 'Answer', references: [], attachments: [] }, result: { kind: 'text' } },
    ] });
    const h = harness({ definition });
    await expect(h.owner.execute({ actionId: 'workflow.run.invocations.complete_review', input: { ...target, mode: 'use_result' }, context: actor }))
      .rejects.toMatchObject({ code: 'invalid_input' });
    await expect(h.owner.execute({ actionId: 'workflow.run.invocations.complete_review', input: { ...target, mode: 'use_result', value: 'Answered' }, context: actor }))
      .resolves.toMatchObject({ disposition: 'completed' });
  });

  it.each(['use_result', 'generate'] as const)('checks live revocation for %s even when the admitted ceiling still fits', async mode => {
    const h = harness();
    const owner = createWorkflowAccountRunActionOwner({ ...h.deps, isAcceptedAuthorizationCurrent: async () => false });
    await expect(owner.execute({ actionId: 'workflow.run.invocations.complete_review', input: { ...target, mode }, context: actor }))
      .rejects.toMatchObject({ code: 'run_access_denied' });
    expect(h.rows.get(heldId)!.index.contentRevision).toBe('4');
  });

  it('answers an E2EE owner-bound hold using only the Team editor recipient key', async () => {
    const h = harness({ e2ee: true, callerAccountId: 'editor' });
    await h.owner.execute({ actionId: 'workflow.run.invocations.complete_review', input: { ...target, mode: 'use_result', value: 'stop' }, context: actor });
    expect(h.progress()).toMatchObject({ result: 'stop', review: { resultSource: { kind: 'human', accountId: 'editor' } } });
    const mutation = h.operations.find(operation => operation.operation === 'invocations.complete_review');
    expect(mutation?.accountCurrentness).toEqual(h.ownerWitness);
    expect(parseWorkflowStoredContentEnvelopeV1(h.rows.get(heldId)!.contentEnvelope)?.t).toBe('encrypted');
  });

  it.each([false, true])('uses the frozen Action contract (terminal completion: %s) without conversation generation', async terminal => {
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [
      { kind: 'action', id: 'draft', actionId: 'notify_me', input: {}, pauseForReview: true },
    ] });
    const h = harness({ definition, progress: { result: terminal ? 'terminal' : 'frozen', resultContract: { kind: 'text' } }, materializedLeaves: [{
      sourceKey: '$root', blockId: 'draft', kind: 'action', selection: {}, authoredWorkspace: { kind: 'inherit' }, executionTarget: { kind: 'session' }, actionId: 'notify_me',
      actionContract: { inputSchema: { type: 'object' }, outputSchema: { type: 'string', enum: ['frozen'] },
        ...(terminal ? { completion: { awaits: 'execution_runs', terminalOutputSchema: { type: 'string', enum: ['terminal'] } } } : {}) },
    }] });
    await expect(h.owner.execute({ actionId: 'workflow.run.invocations.publish_draft', input: { ...target, value: 'other' }, context: actor }))
      .rejects.toMatchObject({ code: 'invalid_input' });
    await expect(h.owner.execute({ actionId: 'workflow.run.invocations.complete_review', input: { ...target, mode: 'generate' }, context: actor }))
      .rejects.toMatchObject({ code: 'continuation_unavailable' });
    await expect(h.owner.execute({ actionId: 'workflow.run.invocations.complete_review', input: { ...target, mode: 'use_result' }, context: actor }))
      .resolves.toMatchObject({ disposition: 'completed' });
  });

  it.each(['workflow.run.invocations.publish_draft', 'workflow.run.invocations.complete_review'] as const)('preserves the view-level grant refusal through %s ingress', async actionId => {
    const h = harness({ access: 'view', callerAccountId: 'viewer' });
    const before = h.rows.get(heldId)!.contentEnvelope;
    const unavailable = async () => ({ ok: false as const, errorCode: 'source_unavailable' as const, error: 'unused' });
    const execute = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs: h.owner,
      definitions: { list: unavailable, get: unavailable, create: unavailable, update: unavailable, edit: unavailable, delete: unavailable } });
    const args: Parameters<typeof execute>[0] = actionId === 'workflow.run.invocations.publish_draft'
      ? { actionId, input: { ...target, value: 'stop' }, context: actor }
      : { actionId, input: { ...target, mode: 'use_result' as const }, context: actor };
    await expect(execute(args)).resolves.toMatchObject({ ok: false, errorCode: 'run_access_denied' });
    expect(h.rows.get(heldId)!.contentEnvelope).toBe(before);
    expect(h.rows.get(heldId)!.index.contentRevision).toBe('4');
  });

  it('rejects review actions on finish leaves and validates code leaves against their output contract', async () => {
    const finishDef = WorkflowDefinitionV1Schema.parse({
      version: 1,
      inputs: [],
      defaults: {},
      blocks: [{ kind: 'finish', id: 'draft', outcome: 'no_work' }],
    });
    const finishHarness = harness({ definition: finishDef, progress: { blockKind: 'finish' } });
    await expect(finishHarness.owner.execute({
      actionId: 'workflow.run.invocations.complete_review',
      input: { ...target, mode: 'use_result' },
      context: actor,
    })).rejects.toMatchObject({ code: 'ineligible_state' });

    const codeDef = WorkflowDefinitionV1Schema.parse({
      version: 1,
      inputs: [],
      defaults: {},
      blocks: [{
        kind: 'code',
        id: 'draft',
        code: 'return { decision: "continue" };',
        output: { kind: 'decision', decisions: ['continue', 'stop'] },
        pauseForReview: true,
      }],
    });
    const codeReview = (result: NonNullable<WorkflowProgressEnvelopeV1['result']>) => harness({
      definition: codeDef,
      progress: { blockKind: 'code', result },
      materializedLeaves: [{
        sourceKey: '$root',
        blockId: 'draft',
        kind: 'code',
        selection: {},
        authoredWorkspace: { kind: 'inherit' },
        executionTarget: { kind: 'session' },
      }],
    });
    const codeHarness = codeReview({ decision: 'continue' });
    await expect(codeHarness.owner.execute({
      actionId: 'workflow.run.invocations.publish_draft',
      input: { ...target, value: 'invalid-choice' },
      context: actor,
    })).rejects.toMatchObject({ code: 'invalid_input' });
    const complete = () => codeHarness.owner.execute({
      actionId: 'workflow.run.invocations.complete_review',
      input: { ...target, mode: 'use_result', value: 'stop' },
      context: actor,
    });
    await expect(complete()).resolves.toMatchObject({ disposition: 'completed', invocation: { lifecycle: 'completed' } });
    expect(codeHarness.progress().result).toEqual({ decision: 'stop' });
    await expect(complete()).resolves.toMatchObject({ disposition: 'completed' });

    const publication = codeReview({ decision: 'continue' });
    await publication.owner.execute({
      actionId: 'workflow.run.invocations.publish_draft',
      input: { ...target, value: 'stop' },
      context: actor,
    });
    expect(publication.progress().result).toEqual({ decision: 'stop' });
    await expect(publication.owner.execute({
      actionId: 'workflow.run.invocations.complete_review',
      input: { ...target, expectedContentRevision: publication.rows.get(heldId)!.index.contentRevision, mode: 'use_result' },
      context: actor,
    })).resolves.toMatchObject({ disposition: 'completed' });
    expect(publication.progress().result).toEqual({ decision: 'stop' });

    const legacy = codeReview('stop');
    await expect(legacy.owner.execute({
      actionId: 'workflow.run.invocations.complete_review',
      input: { ...target, mode: 'use_result' },
      context: actor,
    })).resolves.toMatchObject({ disposition: 'completed' });
    expect(legacy.progress().result).toEqual({ decision: 'stop' });
  });

  it.each([
    { title: 'without a declaration', output: undefined },
    { title: 'with a legacy Text declaration', output: { kind: 'text' } },
    { title: 'with an explicit open JSON declaration', output: { kind: 'json', schema: { type: 'object', additionalProperties: true } } },
  ])('uses the Code object contract in Review $title', async ({ output }) => {
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1,
      inputs: [],
      defaults: {},
      blocks: [{ kind: 'code', id: 'draft', code: 'return { outcome: "no_work" };', ...(output === undefined ? {} : { output }), pauseForReview: true }],
    });
    const result = { outcome: 'no_work', summary: 'Original' };
    const codeReview = () => harness({
      definition,
      progress: { blockKind: 'code', result },
      materializedLeaves: [{
        sourceKey: '$root',
        blockId: 'draft',
        kind: 'code',
        selection: {},
        authoredWorkspace: { kind: 'inherit' },
        executionTarget: { kind: 'session' },
      }],
    });
    const unchanged = codeReview();
    await expect(unchanged.owner.execute({
      actionId: 'workflow.run.invocations.complete_review',
      input: { ...target, mode: 'use_result' },
      context: actor,
    })).resolves.toMatchObject({ disposition: 'completed' });
    expect(unchanged.progress().result).toEqual(result);

    const publication = codeReview();
    const publish = (value: string | Record<string, string | boolean>) => publication.owner.execute({
      actionId: 'workflow.run.invocations.publish_draft',
      input: { ...target, value },
      context: actor,
    });
    await expect(publish(JSON.stringify(result))).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(publish({ outcome: false })).rejects.toMatchObject({ code: 'invalid_input' });
    const edited = { outcome: 'done', summary: 'Edited' };
    await publish(edited);
    expect(publication.progress().result).toEqual(edited);

    const usePublished = () => publication.owner.execute({
      actionId: 'workflow.run.invocations.complete_review',
      input: { ...target, expectedContentRevision: '5', mode: 'use_result' },
      context: actor,
    });
    await expect(usePublished()).resolves.toMatchObject({ disposition: 'completed' });
    await expect(usePublished()).resolves.toMatchObject({ disposition: 'completed' });
    expect(publication.progress().result).toEqual(edited);
  });
});

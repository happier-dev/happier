import { SessionAgentSpawnPolicyV1StrictSchema } from '../account/settings/sessionAgentSpawnPolicyV1.js';
import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createActionExecutor } from './actionExecutor.js';
import { WORKFLOW_STORE_ACTION_IDS_V1 as ids } from './actionIds.js';
import { createWorkflowActionExecutor } from './executor/workflowAccountActions.js';
import { createWorkflowDefinitionActions, type WorkflowDefinitionArtifactReadResult } from './executor/workflowDefinitions.js';
import { WorkflowDefinitionArtifactHeaderV1Schema } from '../workflows/workflowDefinitionV1.js';
import { WorkflowActionOutputSchemasV1 } from '../workflows/actionsV1.js';
import { freezeRegistryWorkflowV1 } from '../registries/registryWorkflowPublicationV1.js';
import { hashRegistryCopyContentV1 } from '../registries/registryCopyLineageV1.js';
import { RegistryFetchErrorV1 } from '../registries/registryListV1.js';
import { ActionApprovalRequestCreatedResultSchema } from './actionExecutionResult.js';
import type { ActionExecutorDeps, ActionExecutorContext } from './executor/types.js';

it('copies a pinned Store Workflow for the agent requester, protects saved edits, updates and keeps a separate copy without arming recipes', async () => {
  const stored = new Map<string, WorkflowDefinitionArtifactReadResult>();
  const savedBy: unknown[] = [];
  const definitions = createWorkflowDefinitionActions({ encodeListCursor: () => '', resolveMaterializer: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    artifactStore: {
      list: async () => ({ items: [] }), read: async id => stored.get(id) ?? null,
      create: async input => {
        savedBy.push(input.savedBy);
        stored.set(input.artifactId, { ...input, ownerAccountId: 'requester', access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 } });
      },
      update: async input => {
        const current = stored.get(input.artifactId);
        if (!current) return { ok: false, errorCode: 'not_found', error: 'not_found' };
        const revision = { headerVersion: current.revision.headerVersion + 1, bodyVersion: current.revision.bodyVersion + 1 };
        stored.set(input.artifactId, { ...current, ...input, revision });
        return { ok: true, revision };
      },
      delete: async () => ({ ok: true }),
    },
  });
  const workflowAction = createWorkflowActionExecutor({ definitions, isWorkflowFeatureEnabled: () => true,
    runs: { execute: async () => { throw new Error('Store copying must not start a Run'); } } });
  const source = { sourceId: 'community', itemId: 'review', version: '1' };
  const v1 = { version: 1 as const, inputs: [], defaults: {}, blocks: [{ kind: 'wait' as const, id: 'review', document: { text: 'Version one', references: [], attachments: [] } }] };
  const v2 = { ...v1, blocks: [{ ...v1.blocks[0]!, document: { ...v1.blocks[0]!.document, text: 'Version two' } }] };
  const lineage = { source, baseContentHash: hashRegistryCopyContentV1(v1) };
  const context = { surface: 'agent', callerPermissionMode: 'yolo', runtimeAccountId: 'requester', serverId: 'home',
    actionCaller: { kind: 'session', sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 },
    sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({}),
    causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
    sessionInputSource: { sourceSessionId: 'requester-session', sourceTurnId: 'turn', via: 'action' },
    agentStartContext: { caller: { kind: 'session', sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 },
      baseline: { machineId: 'requester-machine', directory: '/repo' }, roles: {}, ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'yolo' },
  } satisfies ActionExecutorContext;
  const requestedVersions: unknown[] = [];
  let registryRestricted = false;
  type ApprovalRequest = Parameters<NonNullable<ActionExecutorDeps['approvalsCreate']>>[0]['request'];
  const approvalRequests: ApprovalRequest[] = [];
  const approvals = new Map<string, ApprovalRequest>();
  const approvalDeliveries: Parameters<NonNullable<ActionExecutorDeps['sessionSendMessage']>>[0][] = [];
  const executor = createActionExecutor({ workflowAction, randomUUID,
    sessionSendMessage: async input => {
      approvalDeliveries.push(input);
      return { status: 'accepted', localId: input.localId };
    },
    approvalsCreate: async ({ request }) => {
      approvalRequests.push(request);
      const artifactId = 'store-apply-approval-' + approvalRequests.length;
      approvals.set(artifactId, request);
      return { artifactId };
    },
    approvalsGet: async ({ artifactId }) => approvals.get(artifactId) ?? null,
    approvalsUpdate: async ({ artifactId, request }) => { approvals.set(artifactId, request); return { ok: true }; },
    // Session-origin currentness is the external requester availability boundary.
    isApprovalExecutionOriginCurrent: async () => true,
    registryActionExecute: async ({ input, context: caller }) => {
      if (caller.runtimeAccountId !== 'requester') return { ok: false, errorCode: 'permission_denied', error: 'permission_denied', details: { reason: 'requester_not_allowed' } };
      if (registryRestricted) throw new RegistryFetchErrorV1({ state: 'restricted', reason: 'listing_restricted' });
      expect(caller.runtimeAccountId).toBe('requester');
      // Fixed client Actions replay as the deciding person. Their Account and
      // immutable proposal/delivery still belong to the originating requester.
      expect(caller.actionCaller).toMatchObject(caller.approvedActionReplay
        ? { kind: 'host' } : { kind: 'session', sessionId: 'requester-session' });
      const request = input as { version?: string };
      requestedVersions.push(request.version);
      const version = request.version ?? '2';
      return { item: { summary: { sourceId: source.sourceId, itemId: source.itemId, kind: 'workflow', title: 'Review', version },
        payload: freezeRegistryWorkflowV1({ version, definition: version === '1' ? v1 : v2, automations: [{ name: 'Daily review', triggers: [{ kind: 'schedule', schedule: { kind: 'once', scheduledAt: 1800000000000 } }] }] }), fetchedAt: 1 } };
    } });
  // Known-good control through the same family, policy and persistence boundaries.
  const control = await executor.execute('workflow.definition.create', { definitionId: randomUUID(), definition: v1, metadata: { title: 'Control' } }, context);
  expect(control).toMatchObject({ ok: true, result: { definition: v1 } });
  stored.clear(); savedBy.length = 0;
  const copied = await executor.execute(ids.adopt, { source }, context);
  expect(copied, JSON.stringify(copied)).toMatchObject({ ok: true, result: { definitionId: expect.any(String) } });
  if (!copied.ok) return;
  const { definitionId } = WorkflowActionOutputSchemasV1[ids.adopt].parse(copied.result);
  expect(stored.size).toBe(1);
  expect(WorkflowDefinitionArtifactHeaderV1Schema.parse(stored.get(definitionId)!.header).metadata.storeCopy?.automations).toMatchObject([{ name: 'Daily review' }]);
  expect(savedBy).toEqual([{ kind: 'agent', accountId: 'requester', sessionId: 'requester-session' }]);
  const checked = await executor.execute(ids.check, { kind: 'workflow', definitionId }, context);
  expect(checked, JSON.stringify(checked)).toMatchObject({ ok: true, result: { state: 'update_available', latestVersion: '2' } });
  expect(stored.size).toBe(1);
  expect(savedBy).toHaveLength(1);
  expect(await executor.execute('workflow.definition.update', { definitionId,
    expectedRevision: { headerVersion: 1, bodyVersion: 1 }, definition: v2,
    metadata: { title: 'My review', storeCopy: { lineage, automations: [] } },
  }, context)).toMatchObject({ ok: true, result: { definition: v2 } });
  expect(await executor.execute(ids.check, { kind: 'workflow', definitionId }, context))
    .toMatchObject({ ok: true, result: { state: 'needs_choice', locallyModified: true } });
  expect(stored.size).toBe(1);
  expect(savedBy).toHaveLength(1);
  const exact = await executor.execute(ids.version, { lineage, latestVersion: '2' }, context);
  expect(exact).toMatchObject({ ok: true, result: { definition: v2 } });
  const update = { definitionId, expectedRevision: { headerVersion: 2, bodyVersion: 2 }, latestVersion: '2' };
  expect(await executor.execute(ids.check, { kind: 'workflow', definitionId }, { ...context, runtimeAccountId: 'other-person' }))
    .toMatchObject({ ok: true, result: { state: 'restricted', failure: { ok: false, errorCode: 'permission_denied', details: { reason: 'requester_not_allowed' } } } });
  const normalContext = { ...context, callerPermissionMode: 'default' as const, authority: 'account_automation' as const,
    actionRequestId: 'store-apply-request',
    causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'default' as const },
    agentStartContext: { ...context.agentStartContext, callerPermissionCeiling: 'default' as const } };
  expect(await executor.execute(ids.apply, { ...update, mode: 'replace_unedited' }, normalContext))
    .toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'store-apply-approval-1', actionId: ids.apply } });
  expect(approvalRequests).toMatchObject([{ actionId: ids.apply, status: 'open' }]);
  expect(approvalRequests[0]).toMatchObject({ executionOriginV1: {
    accountId: 'requester', caller: { kind: 'session', sessionId: 'requester-session' },
  } });
  expect(stored.get(definitionId)?.revision).toEqual({ headerVersion: 2, bodyVersion: 2 });
  const approve = async (artifactId: string, expectedStatus: 'executed' | 'failed' = 'executed') => {
    const result = await executor.execute('approval.request.decide', { artifactId, decision: 'approve' },
      { surface: 'ui', authority: 'present_user', serverId: 'home', runtimeAccountId: 'requester' });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    if (result.ok) expect(result.result, JSON.stringify(result.result)).toMatchObject({ status: expectedStatus });
    return result;
  };
  const applyApproved = async (input: unknown, actionRequestId: string, expectedStatus: 'executed' | 'failed' = 'executed') => {
    const pending = await executor.execute(ids.apply, input, { ...normalContext, actionRequestId });
    expect(pending).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    if (!pending.ok) throw new Error('Expected deferred Store update');
    return approve(ActionApprovalRequestCreatedResultSchema.parse(pending.result).artifactId, expectedStatus);
  };
  expect(await approve('store-apply-approval-1'))
    .toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true, result: { kind: 'needs_choice' } } } });
  expect(stored.size).toBe(1);
  expect(await applyApproved({ ...update, mode: 'copy_separate' }, 'store-copy-request'))
    .toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true, result: { kind: 'separate', definitionId: expect.any(String) } } } });
  expect(stored.size).toBe(2);
  expect(savedBy).toEqual([
    { kind: 'agent', accountId: 'requester', sessionId: 'requester-session' },
    { kind: 'agent', accountId: 'requester', sessionId: 'requester-session' },
  ]);
  expect(await applyApproved({ ...update, mode: 'replace_confirmed' }, 'store-replace-request'))
    .toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true, result: { kind: 'replaced', receipt: { definition: v2 } } } } });
  expect(WorkflowDefinitionArtifactHeaderV1Schema.parse(stored.get(definitionId)!.header).metadata)
    .toMatchObject({ title: 'My review', storeCopy: { lineage: { source: { ...source, version: '2' } } } });
  expect(approvalDeliveries).toHaveLength(3);
  expect(approvalDeliveries).toEqual(Array.from({ length: 3 }, () => expect.objectContaining({
    sessionId: 'requester-session', context: expect.objectContaining({ runtimeAccountId: 'requester' }),
  })));
  expect(requestedVersions).toEqual(['1', undefined, undefined, '2', '2', '2']);
  expect(await executor.execute(ids.adopt, { source }, { ...context, runtimeAccountId: 'other-person' }))
    .toMatchObject({ ok: false, errorCode: 'permission_denied', details: { reason: 'requester_not_allowed' } });
  expect(stored.size).toBe(2);
  const editedDefinitionId = randomUUID();
  const editedDefinition = { ...v1, blocks: [{ ...v1.blocks[0]!,
    document: { ...v1.blocks[0]!.document, text: 'My saved local edits' } }] };
  expect(await executor.execute('workflow.definition.create', {
    definitionId: editedDefinitionId, definition: editedDefinition,
    metadata: { title: 'My edited copy', storeCopy: { lineage, automations: [] } },
  }, context)).toMatchObject({ ok: true, result: { definition: editedDefinition } });
  const editedBefore = structuredClone(stored.get(editedDefinitionId));
  expect(await executor.execute(ids.check, { kind: 'workflow', definitionId: editedDefinitionId }, context))
    .toMatchObject({ ok: true, result: { state: 'needs_choice', locallyModified: true } });
  expect(await executor.execute(ids.check, { kind: 'workflow', definitionId: editedDefinitionId,
    lineage, definition: v1 }, context)).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
  const editedUpdate = { definitionId: editedDefinitionId,
    expectedRevision: { headerVersion: 1, bodyVersion: 1 }, latestVersion: '2' };
  // The agent's claimed original must never override the saved copy's edit decision.
  expect(await executor.execute(ids.apply, { ...editedUpdate, mode: 'replace_unedited',
    definition: v1, lineage, metadata: { title: 'Agent claimed original' },
  }, { ...normalContext, actionRequestId: 'store-forged-copy-request' }))
    .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
  expect(stored.get(editedDefinitionId)).toEqual(editedBefore);
  expect(await applyApproved({ ...editedUpdate, mode: 'replace_unedited' }, 'store-edited-copy-request'))
    .toMatchObject({ ok: true, result: { status: 'executed', execution: {
      ok: true, result: { kind: 'needs_choice', update: { locallyModified: true } },
    } } });
  expect(stored.get(editedDefinitionId)).toEqual(editedBefore);
  for (const mode of ['replace_unedited', 'replace_confirmed', 'copy_separate'] as const) {
    expect(await applyApproved({ ...editedUpdate, mode,
      expectedRevision: { headerVersion: 0, bodyVersion: 0 } }, `store-stale-copy-${mode}`, 'failed'))
      .toMatchObject({ ok: true, result: { status: 'failed', execution: {
        ok: false, errorCode: 'currentness_conflict',
      } } });
    expect(stored.get(editedDefinitionId)).toEqual(editedBefore);
    expect(stored.size).toBe(3);
  }
  registryRestricted = true;
  expect(await executor.execute(ids.check, { kind: 'workflow', definitionId }, context))
    .toMatchObject({ ok: true, result: { state: 'restricted' } });
});

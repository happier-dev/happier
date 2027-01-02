import { createActionExecuteFailureError } from './actionExecutionResult.js';
import { SessionAgentSpawnPolicyV1StrictSchema } from '../account/settings/sessionAgentSpawnPolicyV1.js';
import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createActionExecutor } from './actionExecutor.js';
import { getActionSpec } from './actionSpecs.js';
import { WORKFLOW_STORE_ACTION_IDS_V1 as ids } from './actionIds.js';
import { createWorkflowActionExecutor } from './executor/workflowAccountActions.js';
import { createWorkflowDefinitionActions, type WorkflowDefinitionArtifactReadResult } from './executor/workflowDefinitions.js';
import { WorkflowDefinitionArtifactHeaderV1Schema } from '../workflows/workflowDefinitionV1.js';
import { WorkflowActionOutputSchemasV1 } from '../workflows/actionsV1.js';
import { freezeRegistryWorkflowV1, type RegistryWorkflowPublicationV1 } from '../registries/registryWorkflowPublicationV1.js';
import { formatWorkflowDefinitionRefV1 } from '../workflows/workflowDefinitionRefV1.js';
import { resolveWorkflowDefinitionRefV1 } from '../workflows/workflowDefinitionResolverV1.js';
import type { WorkflowMaterializationEffectsV1 } from '../workflows/materializeWorkflowAcceptedSnapshotV1.js';
import { materializeWorkflowAcceptedSnapshotV1 } from '../workflows/materializeWorkflowAcceptedSnapshotV1.js';
import { hashRegistryCopyContentV1 } from '../registries/registryCopyLineageV1.js';
import { createRegistryHostV1 } from '../registries/registryHostV1.js';
import { REGISTRY_UPDATES_CHECK_ACTION_ID_V1 } from '../registries/registryActionIdsV1.js';
import type { RegistrySourceStatusV1 } from '../registries/registryListV1.js';
import type { RegistrySourceDescriptorV1 } from '../registries/registrySourcesV1.js';
import { ActionApprovalRequestCreatedResultSchema } from './actionExecutionResult.js';
import { buildMentionRefForKindV1, MENTION_KIND_V1 } from '../runtime/input/mentionRefV1.js';
import { formatInlineReferenceTokenV1 } from '../runtime/input/inlineReferenceTokenV1.js';
import type { ActionExecutorDeps, ActionExecutorContext } from './executor/types.js';

it('copies a pinned Store Workflow for the agent requester, protects saved edits, updates and keeps a separate copy without arming recipes', async () => {
  const stored = new Map<string, WorkflowDefinitionArtifactReadResult>();
  const savedBy: unknown[] = [];
  // The host opens nested saved Workflows through the same artifact owner; only persistence is a boundary fake.
  const readWorkflowDefinition: NonNullable<WorkflowMaterializationEffectsV1['readWorkflowDefinition']> = ref =>
    resolveWorkflowDefinitionRefV1(formatWorkflowDefinitionRefV1(ref), {
      readArtifact: definitionId => definitions.read({ definitionId }),
    });
  const definitions = createWorkflowDefinitionActions({ encodeListCursor: () => '',
    resolveMaterializer: async () => ({ effects: { readWorkflowDefinition, resolveTargetAvailability: async () => true } }),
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
  let bundlePublication: RegistryWorkflowPublicationV1 | undefined;
  let latestVersion = '1';
  let registryFailure: Exclude<RegistrySourceStatusV1, { state: 'ok' }> | undefined;
  const registryReads: string[] = [];
  const registrySource = { id: source.sourceId, title: 'Community', format: 'happier-catalog',
    url: 'https://store.example/v1/community-index/catalog.json', kinds: ['workflow'], enabled: true,
    addedAt: 0, origin: { kind: 'built_in' }, removable: false } satisfies RegistrySourceDescriptorV1;
  const registry = createRegistryHostV1({ host: 'node', readSources: async () => [registrySource], http: {
    async getJson(url) {
      const path = new URL(url).pathname;
      registryReads.push(path);
      if (registryFailure) return { ok: false, status: registryFailure };
      const base = '/v1/community-index/listings/review';
      const version = path.startsWith(base + '/versions/') ? path.slice((base + '/versions/').length) : latestVersion;
      const summary = { sourceId: source.sourceId, itemId: source.itemId, kind: 'workflow', title: 'Review', version };
      if (path === base) return { ok: true, fetchedAt: 1, value: { status: 'live', summary,
        markdownDescription: '', galleryKeys: [], cover: null, creatorAccountId: null, versions: [] } };
      if (path === base + '/versions' || path === base + '/versions/' + version) {
        requestedVersions.push(path === base + '/versions' ? undefined : version);
        return { ok: true, fetchedAt: 1, value: { summary,
          payload: bundlePublication ?? freezeRegistryWorkflowV1({ version, definition: version === '1' ? v1 : v2,
            automations: [{ name: 'Daily review', triggers: [{ kind: 'schedule', schedule: { kind: 'once', scheduledAt: 1800000000000 } }] }] }), fetchedAt: 1 } };
      }
      throw new Error('Unexpected Registry demand: ' + path);
    },
    async postJson(url, body) {
      registryReads.push(new URL(url).pathname);
      if (registryFailure) return { ok: false, status: registryFailure };
      return { ok: true, fetchedAt: 1, value: { listings: (body as { slugs: string[] }).slugs
        .map(slug => ({ slug, status: 'live', kind: 'workflow', version: latestVersion })) } };
    },
    async getText() { throw new Error('Unexpected text read'); },
    async getBytes() { throw new Error('Unexpected bytes read'); },
  } });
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
    registryActionExecute: async ({ actionId, input, context: caller }) => {
      if (caller.runtimeAccountId !== 'requester') return { ok: false, errorCode: 'permission_denied', error: 'permission_denied', details: { reason: 'requester_not_allowed' } };
      expect(caller.runtimeAccountId).toBe('requester');
      // Fixed client Actions replay as the deciding person. Their Account and
      // immutable proposal/delivery still belong to the originating requester.
      expect(caller.actionCaller).toMatchObject(caller.approvedActionReplay
        ? { kind: 'host' } : { kind: 'session', sessionId: 'requester-session' });
      return registry.execute(actionId, input);
    } });
  // Known-good control through the same family, policy and persistence boundaries.
  const control = await executor.execute('workflow.definition.create', { definitionId: randomUUID(), definition: v1, metadata: { title: 'Control' } }, context);
  expect(control).toMatchObject({ ok: true, result: { definition: v1 } });
  // A copy is a create: another person's turn can't bring in a Workflow that uses one of the Account's Saved Secrets.
  bundlePublication = freezeRegistryWorkflowV1({ version: '9', definition: { ...v1, blocks: [{ ...v1.blocks[0]!,
    document: { ...v1.blocks[0]!.document, text: 'happier:shared-secret:v1:key' } }] }, automations: [] });
  const copyAs = (accountId: string) => executor.execute(ids.adopt, { source: { ...source, version: '9' } }, { ...context,
    actionRequestAttributionV1: { requestRef: 'turn', requester: { serverId: 'home', accountId }, persona: { serverId: 'home', sessionId: 'requester-session' }, origin: null } });
  expect(await copyAs('guest')).toMatchObject({ ok: false, errorCode: 'permission_denied' });
  expect(stored.size).toBe(1);
  expect(await copyAs('requester')).toMatchObject({ ok: true });
  bundlePublication = undefined; requestedVersions.length = 0; registryReads.length = 0;
  stored.clear(); savedBy.length = 0;
  const copied = await executor.execute(ids.adopt, { source }, context);
  expect(copied, JSON.stringify(copied)).toMatchObject({ ok: true, result: { definitionId: expect.any(String) } });
  if (!copied.ok) return;
  const { definitionId } = WorkflowActionOutputSchemasV1[ids.adopt].parse(copied.result);
  expect(stored.size).toBe(1);
  expect(WorkflowDefinitionArtifactHeaderV1Schema.parse(stored.get(definitionId)!.header).metadata.storeCopy?.automations).toMatchObject([{ name: 'Daily review' }]);
  expect(savedBy).toEqual([{ kind: 'agent', accountId: 'requester', sessionId: 'requester-session' }]);
  registryReads.length = 0;
  const unchangedBefore = structuredClone(stored.get(definitionId));
  expect(await executor.execute(ids.check, { kind: 'workflow', definitionId }, context))
    .toMatchObject({ ok: true, result: { state: 'up_to_date', currentVersion: '1' } });
  expect(registryReads).toEqual(['/v1/community-index/listings/updates']);
  expect(stored.get(definitionId)).toEqual(unchangedBefore);
  expect(savedBy).toHaveLength(1);
  latestVersion = '2';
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
  expect(requestedVersions).toEqual(['1', '2', '2', '2']);
  expect(await executor.execute(ids.adopt, { source }, { ...context, runtimeAccountId: 'other-person' }))
    .toMatchObject({ ok: false, errorCode: 'permission_denied', details: { reason: 'requester_not_allowed' } });
  expect(stored.size).toBe(2);
  const acceptedVersion = structuredClone(stored.get(definitionId)!);
  expect(await executor.execute(ids.check, { kind: 'workflow', definitionId }, context))
    .toMatchObject({ ok: true, result: { state: 'up_to_date', currentVersion: '2', locallyModified: false } });
  expect(await applyApproved({ definitionId, expectedRevision: acceptedVersion.revision,
    latestVersion: '1', mode: 'replace_unedited' }, 'store-older-version-request'))
    .toMatchObject({ ok: true, result: { execution: { ok: true, result: { kind: 'needs_choice' } } } });
  expect(stored.get(definitionId)).toEqual(acceptedVersion);
  expect(stored.size).toBe(2);
  expect(requestedVersions).toEqual(['1', '2', '2', '2']);
  const editedV2 = { ...v2, blocks: [{ ...v2.blocks[0]!,
    document: { ...v2.blocks[0]!.document, text: 'My edits to Version two' } }] };
  expect(await executor.execute('workflow.definition.update', { definitionId, expectedRevision: acceptedVersion.revision,
    definition: editedV2, metadata: WorkflowDefinitionArtifactHeaderV1Schema.parse(acceptedVersion.header).metadata,
  }, context)).toMatchObject({ ok: true, result: { definition: editedV2 } });
  const editedV2Before = structuredClone(stored.get(definitionId)!);
  expect(await applyApproved({ definitionId, expectedRevision: editedV2Before.revision, latestVersion: '1',
    mode: 'replace_confirmed' }, 'store-older-confirmed-version-request'))
    .toMatchObject({ ok: true, result: { execution: { ok: true, result: { kind: 'needs_choice' } } } });
  expect(stored.get(definitionId)).toEqual(editedV2Before);
  expect(stored.size).toBe(2);

  latestVersion = '3';
  const beforeSeparate = new Set(stored.keys());
  expect(await applyApproved({ definitionId, expectedRevision: editedV2Before.revision,
    latestVersion, mode: 'copy_separate' }, 'store-newer-separate-request'))
    .toMatchObject({ ok: true, result: { execution: { ok: true, result: { kind: 'separate', version: '3' } } } });
  expect(stored.get(definitionId)).toEqual(editedV2Before);
  const addedIds = [...stored.keys()].filter(id => !beforeSeparate.has(id));
  expect(addedIds).toHaveLength(1);
  expect(WorkflowDefinitionArtifactHeaderV1Schema.parse(stored.get(addedIds[0]!)!.header).metadata.storeCopy?.lineage.source.version).toBe('3');

  expect(await applyApproved({ definitionId, expectedRevision: editedV2Before.revision,
    latestVersion, mode: 'replace_confirmed' }, 'store-offered-version-request'))
    .toMatchObject({ ok: true, result: { execution: { ok: true, result: { kind: 'replaced', version: '3' } } } });
  expect(WorkflowDefinitionArtifactHeaderV1Schema.parse(stored.get(definitionId)!.header).metadata.storeCopy?.lineage.source.version).toBe('3');
  latestVersion = '2';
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
    expect(stored.size).toBe(4);
  }
  // Asking for the version the copy already follows is no update, so the person's edits stay.
  latestVersion = '1';
  expect(await applyApproved({ ...editedUpdate, latestVersion: '1', mode: 'replace_unedited' }, 'store-held-version-request'))
    .toMatchObject({ ok: true, result: { status: 'executed', execution: {
      ok: true, result: { update: { state: 'up_to_date', currentVersion: '1', locallyModified: true } },
    } } });
  expect(stored.get(editedDefinitionId)).toEqual(editedBefore);
  expect(stored.size).toBe(4);
  latestVersion = '2';
  registryFailure = { state: 'restricted', reason: 'listing_restricted' };
  expect(await executor.execute(ids.check, { kind: 'workflow', definitionId }, context))
    .toMatchObject({ ok: true, result: { state: 'restricted', reason: 'listing_restricted',
      sourceStatus: registryFailure } });
  registryFailure = { state: 'unreachable' };
  expect(await executor.execute(ids.check, { kind: 'workflow', definitionId }, context))
    .toMatchObject({ ok: true, result: { state: 'unreachable', sourceStatus: registryFailure } });

  registryFailure = undefined;
  const memberKey = randomUUID();
  const authorMemberId = randomUUID();
  const root = { ...v1, blocks: [{ kind: 'workflow' as const, id: 'checklist', name: 'Checklist', workflowRef: authorMemberId }] };
  const recipe = (scheduledAt: number) => ({ memberKey, name: 'Daily checklist',
    triggers: [{ kind: 'schedule' as const, schedule: { kind: 'once' as const, scheduledAt } }] });
  const publication = (version: string, definition: typeof v1, scheduledAt: number) => freezeRegistryWorkflowV1({
    version, definition: root, members: [{ key: memberKey, sourceRef: authorMemberId, title: 'Release checklist', definition }],
    automations: [recipe(scheduledAt)],
  })!;
  bundlePublication = publication('1', v1, 1800000000000);
  const bundleCopy = await executor.execute(ids.adopt, { source }, context);
  expect(bundleCopy, JSON.stringify(bundleCopy)).toMatchObject({ ok: true });
  if (!bundleCopy.ok) throw new Error('bundle_copy_failed');
  const bundleId = WorkflowActionOutputSchemasV1[ids.adopt].parse(bundleCopy.result).definitionId;
  const savedRoot = await executor.execute('workflow.definition.get', { definitionId: bundleId }, context);
  if (!savedRoot.ok) throw new Error('bundle_read_failed');
  const copiedRoot = WorkflowActionOutputSchemasV1['workflow.definition.get'].parse(savedRoot.result);
  const invocation = copiedRoot.definition.blocks[0]!;
  if (invocation.kind !== 'workflow') throw new Error('expected_workflow_block');
  expect(invocation.workflowRef).not.toBe(authorMemberId);
  expect(invocation.workflowRef).not.toBe(memberKey);
  const beforeCompare = structuredClone([...stored]);
  bundlePublication = publication('2', v2, 1800100000000);
  const compared = await executor.execute(ids.version, { definitionId: bundleId, latestVersion: '2' }, context);
  expect(compared, JSON.stringify(compared)).toMatchObject({ ok: true, result: {
    definition: copiedRoot.definition,
    comparison: { members: [{ key: memberKey,
      local: { title: 'Release checklist', definition: v1, automations: [{ name: 'Daily checklist', triggers: recipe(1800000000000).triggers }] },
      current: { title: 'Release checklist', definition: v2, automations: [{ name: 'Daily checklist', triggers: recipe(1800100000000).triggers }] },
    }] },
  } });
  expect([...stored]).toEqual(beforeCompare);
  if (!compared.ok) throw new Error('bundle_compare_failed');
  WorkflowActionOutputSchemasV1[ids.version].parse(compared.result);
  const memberLocal = { ...v1, inputs: [{ name: 'release', valueType: 'string' as const, required: false, default: 'My release' }] };
  expect(await executor.execute('workflow.definition.update', { definitionId: invocation.workflowRef,
    expectedRevision: { headerVersion: 1, bodyVersion: 1 }, definition: memberLocal,
    metadata: WorkflowDefinitionArtifactHeaderV1Schema.parse(stored.get(invocation.workflowRef)!.header).metadata,
  }, context)).toMatchObject({ ok: true });
  expect(await executor.execute(ids.version, { definitionId: bundleId, latestVersion: '2' }, context))
    .toMatchObject({ ok: true, result: { comparison: { members: [{ local: { definition: memberLocal } }] } } });

  const rootLocal = { ...copiedRoot.definition, blocks: [{ ...invocation, name: 'My checklist' }] };
  expect(await executor.execute('workflow.definition.update', { definitionId: bundleId,
    expectedRevision: { headerVersion: 1, bodyVersion: 1 }, definition: rootLocal, metadata: copiedRoot.metadata,
  }, context)).toMatchObject({ ok: true });
  const heldBundle = structuredClone([...stored]);
  bundlePublication = publication('1', v1, 1800000000000);
  expect(await applyApproved({ definitionId: bundleId, expectedRevision: { headerVersion: 2, bodyVersion: 2 },
    latestVersion: '1', mode: 'replace_confirmed' }, 'store-held-bundle-request'))
    .toMatchObject({ ok: true, result: { status: 'executed', execution: {
      ok: true, result: { kind: 'needs_choice', update: { state: 'up_to_date', currentVersion: '1', locallyModified: true } },
    } } });
  expect([...stored]).toEqual(heldBundle);

  const agent = (definitionId: string) => ({ kind: 'agent' as const,
    identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId });
  const handler = (id: string, definitionId: string) => ({
    kind: 'step' as const, id, document: { text: id, references: [], attachments: [] },
    input: [], result: { kind: 'text' as const }, execution: { agentTarget: agent(definitionId) },
  });
  const recipientDefinition = { ...v1, defaults: { permissionMode: 'default' as const },
    onRunFailure: [handler('record-failure', 'recipient-recorder')],
    alwaysAtEnd: [handler('cleanup', 'recipient-cleaner')],
  };
  const sourceV1 = freezeRegistryWorkflowV1({ version: '1', definition: v1 });
  if (!sourceV1) throw new Error('Invalid Store v1 fixture');
  bundlePublication = sourceV1;
  const initialCopy = await executor.execute(ids.adopt, { source }, context);
  if (!initialCopy.ok) throw new Error(JSON.stringify(initialCopy));
  const handlerCopy = WorkflowActionOutputSchemasV1[ids.adopt].parse(initialCopy.result).definitionId;
  const editedHandlers = await executor.execute('workflow.definition.update', { definitionId: handlerCopy,
    expectedRevision: { headerVersion: 1, bodyVersion: 1 }, definition: recipientDefinition,
    metadata: WorkflowDefinitionArtifactHeaderV1Schema.parse(stored.get(handlerCopy)!.header).metadata,
  }, context);
  expect(editedHandlers, JSON.stringify(editedHandlers)).toMatchObject({ ok: true });
  const sourceV2 = freezeRegistryWorkflowV1({ version: '2', definition: { ...v2,
    defaults: { permissionMode: 'read-only' },
    onRunFailure: [handler('record-failure', 'author-recorder')],
    alwaysAtEnd: [handler('cleanup', 'author-cleaner')],
  } });
  if (!sourceV2) throw new Error('Invalid Store v2 fixture');
  bundlePublication = sourceV2;
  const project = { machineId: 'requester-machine', directory: '/repo', checkoutRootPath: '/repo' };
  for (const mode of ['copy_separate', 'replace_confirmed'] as const) {
    const applied = await applyApproved({ definitionId: handlerCopy, latestVersion: '2',
      expectedRevision: { headerVersion: 2, bodyVersion: 2 }, mode }, `store-handler-${mode}`);
    expect(applied).toMatchObject({ ok: true, result: { execution: { ok: true,
      result: { definitionId: expect.any(String) } } } });
    if (!applied.ok) throw new Error('Store update failed');
    const { execution } = applied.result as { execution: { result: { definitionId: string } } };
    const saved = await definitions.get({ definitionId: execution.result.definitionId });
    const admitted = await materializeWorkflowAcceptedSnapshotV1({ definition: saved.definition,
      context: { source: { kind: 'inline', sourceArtifactId: saved.definitionId }, inputs: {},
        machineId: project.machineId, workspaceTarget: { project }, executionTarget: { kind: 'session' },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true },
    });
    expect(admitted).toMatchObject({ ok: true, snapshot: { materializedLeaves: expect.arrayContaining([
      expect.objectContaining({ kind: 'step', blockId: 'record-failure',
        selection: expect.objectContaining({ agentTarget: agent('recipient-recorder'), permissionMode: 'read-only' }) }),
      expect.objectContaining({ kind: 'step', blockId: 'cleanup',
        selection: expect.objectContaining({ agentTarget: agent('recipient-cleaner'), permissionMode: 'read-only' }) }),
    ]) } });
  }

  const sourceV3 = freezeRegistryWorkflowV1({ version: '3', definition: { ...sourceV2.definition,
    alwaysAtEnd: [handler('cleanup', 'author-cleaner'), handler('archive', 'author-archiver')],
  } });
  if (!sourceV3) throw new Error('Invalid Store v3 fixture');
  bundlePublication = sourceV3;
  latestVersion = '3';
  const beforeAgentUpdate = structuredClone([...stored]);
  const heldHandlers = await definitions.get({ definitionId: handlerCopy });
  expect(await applyApproved({ definitionId: handlerCopy, latestVersion: '3',
    expectedRevision: heldHandlers.revision, mode: 'replace_confirmed' }, 'store-agent-needs-setup'))
    .toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true, result: {
      kind: 'needs_setup', source: { ...source, version: '3' }, setup: { definitionId: handlerCopy,
        definition: { alwaysAtEnd: [
          { id: 'cleanup', execution: { agentTarget: agent('recipient-cleaner') } }, { id: 'archive' },
        ] } },
    } } } });
  expect([...stored]).toEqual(beforeAgentUpdate);
  bundlePublication = sourceV2;
  latestVersion = '2';

  stored.delete(invocation.workflowRef);
  expect(await executor.execute(ids.version, { definitionId: bundleId, latestVersion: '2' }, context))
    .toMatchObject({ ok: true, result: { comparison: { members: [] } } });
  bundlePublication = publication('2', v2, 1800100000000);
  const missingLocal = await executor.execute(ids.version, { definitionId: bundleId, latestVersion: '2' }, context);
  expect(missingLocal).toMatchObject({ ok: true, result: { comparison: { members: [{ key: memberKey,
    current: { title: 'Release checklist', definition: v2 },
  }] } } });
  if (!missingLocal.ok) throw new Error('bundle_compare_failed');
  expect(WorkflowActionOutputSchemasV1[ids.version].parse(missingLocal.result).comparison?.members[0])
    .not.toHaveProperty('local');
});


it.each(['root_conflict', 'member_failure', 'cleanup_failure', 'member_projection_cleanup_failure',
  'root_retry_conflict', 'root_committed', 'root_projection'] as const)(
  'cleans only unreferenced new Store copies after %s', async scenario => {
    const stored = new Map<string, WorkflowDefinitionArtifactReadResult>();
    const removed: string[] = [];
    let fail = false;
    let memberCreates = 0;
    let releaseFirst: (() => void) | undefined;
    const firstCanFinish = new Promise<void>(resolve => { releaseFirst = resolve; });
    let winner: WorkflowDefinitionArtifactReadResult | undefined;
    let rootId: string | undefined;
    const primaryCause = { phase: 'workflow.definition.create', errorClass: 'HttpStatusError',
      errorCode: 'storage_unavailable', httpStatus: 503 } as const;
    const definitions = createWorkflowDefinitionActions({ encodeListCursor: () => '',
      resolveMaterializer: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      artifactStore: {
        list: async () => ({ items: [] }), read: async id => stored.get(id) ?? null,
        create: async input => {
          if (fail) memberCreates += 1;
          if (fail && scenario === 'member_failure') {
            if (memberCreates === 1) await firstCanFinish;
            else { releaseFirst?.(); throw Object.assign(new Error('Member storage failed'), {
              code: 'storage_unavailable', failureCause: primaryCause,
            }); }
          }
          if (stored.has(input.artifactId)) throw Object.assign(new Error('Already exists'), { code: 'conflict' });
          stored.set(input.artifactId, { ...input, ownerAccountId: 'requester', access: 'owner',
            revision: { headerVersion: 1, bodyVersion: 1 } });
          if (fail && scenario === 'root_conflict' && memberCreates === 2) {
            const current = stored.get(rootId!)!;
            winner = { ...current, header: { ...current.header, revision: { headerVersion: 2, bodyVersion: 2 } },
              body: JSON.stringify({ kind: 'workflow-definition.v1', definition: member }),
              revision: { headerVersion: 2, bodyVersion: 2 } };
            stored.set(rootId!, winner);
          }
          if (fail && (scenario === 'member_projection_cleanup_failure' || scenario === 'cleanup_failure') && memberCreates === 2) {
            // The real create owner recovers its lost ACK from storage. Its outer
            // receipt parser rejects the timestamp, while its own stored-content
            // reader produces the typed invalid_header failure for a bad header.
            stored.set(input.artifactId, { ...stored.get(input.artifactId)!,
              ...(scenario === 'cleanup_failure' ? { header: { kind: 'invalid' } } : { updatedAt: -1 }) });
            throw new Error('Lost member create acknowledgement');
          }
        },
        update: async input => {
          const current = stored.get(input.artifactId);
          if (!current) throw new Error('Missing root');
          if (scenario === 'root_committed' || scenario === 'root_projection' || scenario === 'root_retry_conflict') {
            stored.set(input.artifactId, { ...current, ...input, revision: { headerVersion: 2, bodyVersion: 2 } });
            if (scenario === 'root_projection') return { ok: true, revision: { headerVersion: -1, bodyVersion: -1 } };
            // The transport can retry after losing the first committed reply.
            if (scenario === 'root_retry_conflict') return { ok: false, errorCode: 'version_mismatch', error: 'Concurrent root write' };
            // Storage committed, but its lost reply leaves the effect ambiguous to the real owner.
            throw Object.assign(new Error('Lost committed receipt'), { code: 'storage_unavailable' });
          }
          throw new Error('Pre-write conflict must not issue an Artifact update');
        },
        delete: async id => {
          removed.push(id);
          if (scenario === 'cleanup_failure' || scenario === 'member_projection_cleanup_failure')
            return { ok: false, errorCode: 'storage_unavailable', error: 'Delete storage failed' };
          stored.delete(id);
          return { ok: true };
        },
      },
    });
    const workflowAction = createWorkflowActionExecutor({ definitions, isWorkflowFeatureEnabled: () => true,
      runs: { execute: async () => { throw new Error('Copy must not start a Run'); } } });
    const member = { version: 1 as const, inputs: [], defaults: {}, blocks: [{ kind: 'wait' as const,
      id: 'review', document: { text: 'Review', references: [], attachments: [] } }] };
    const memberRefs = [randomUUID(), randomUUID()];
    const memberKeys = [randomUUID(), randomUUID()];
    const publication = (version: string) => freezeRegistryWorkflowV1({ version,
      definition: { ...member, blocks: memberRefs.map((workflowRef, index) => ({ kind: 'workflow' as const, id: `child-${index}`, workflowRef })) },
      members: memberRefs.map((sourceRef, index) => ({ key: memberKeys[index]!, sourceRef, title: `Review ${index}`, definition: member })) });
    const source = { sourceId: 'community', itemId: 'bundle', version: '1' };
    const executor = createActionExecutor({ workflowAction, randomUUID,
      registryActionExecute: async ({ actionId, input, context }) => {
        expect(context.runtimeAccountId).toBe('requester');
        if (actionId === REGISTRY_UPDATES_CHECK_ACTION_ID_V1) {
          return { checkedAt: 1, results: [{ kind: 'workflow', key: source.itemId,
            upstream: { state: 'update_available', latest: { kind: 'version', version: '2' } } }] };
        }
        const version = (input as { version: string }).version;
        return { item: { summary: { ...source, version, kind: 'workflow', title: 'Review bundle' },
          payload: publication(version), fetchedAt: 1 } };
      } });
    const context = { surface: 'ui', authority: 'present_user', runtimeAccountId: 'requester', serverId: 'home' } satisfies ActionExecutorContext;
    const adopted = await executor.execute(ids.adopt, { source }, context);
    expect(adopted).toMatchObject({ ok: true, result: { definitionId: expect.any(String) } });
    if (!adopted.ok) throw new Error('Control adoption failed');
    const { definitionId } = WorkflowActionOutputSchemasV1[ids.adopt].parse(adopted.result);
    rootId = definitionId;
    expect(stored.size).toBe(3);
    const originals = new Map(stored);
    fail = true;
    const result = scenario === 'member_failure' || scenario === 'cleanup_failure' || scenario === 'member_projection_cleanup_failure'
      ? await executor.execute(ids.adopt, { source: { ...source, version: '2' } }, context)
      : await executor.execute(ids.apply, { definitionId, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
          latestVersion: '2', mode: 'replace_confirmed' }, context);
    expect(result).toMatchObject(scenario === 'root_projection' || scenario === 'member_projection_cleanup_failure' ? { ok: false } : { ok: false,
      errorCode: scenario === 'cleanup_failure' ? 'content_unavailable'
        : scenario === 'member_failure' || scenario === 'root_committed' ? 'storage_unavailable' : 'currentness_conflict' });
    expect(removed.every(id => !originals.has(id))).toBe(true);
    if (scenario === 'root_conflict') expect(result).toMatchObject({ effectAttempted: false });
    if (scenario === 'root_committed' || scenario === 'root_projection' || scenario === 'root_retry_conflict') {
      expect(removed).toEqual([]);
      const root = stored.get(definitionId)!;
      const body = JSON.parse(String(root.body)) as { definition: { blocks: { workflowRef: string }[] } };
      for (const block of body.definition.blocks) expect(stored.has(block.workflowRef)).toBe(true);
      return;
    }
    for (const [id, original] of originals) expect(stored.get(id)).toEqual(id === definitionId && winner ? winner : original);
    if (scenario === 'cleanup_failure') {
      expect(result).toMatchObject({ errorCode: 'content_unavailable', failureCause: {
        phase: 'workflow.definition.create', errorClass: 'Error', errorCode: null, httpStatus: null,
      }, details: { reason: 'invalid_header', cleanupFailures: [
        { definitionId: expect.any(String), errorCode: 'storage_unavailable' },
      ] } });
      expect(removed).toHaveLength(1);
      expect(stored.size).toBe(originals.size + 2);
    } else if (scenario === 'member_projection_cleanup_failure') {
      expect(result).toMatchObject({ errorCode: 'action_failed', failureCause: { errorClass: expect.stringMatching(/ZodError/) },
        details: { cleanupFailures: [{ definitionId: expect.any(String), errorCode: 'storage_unavailable' }] } });
      expect(removed).toHaveLength(1);
      // The unparseable member receipt is ambiguous and cannot safely be deleted.
      expect(stored.size).toBe(originals.size + 2);
    } else {
      if (scenario === 'member_failure') expect(result).toMatchObject({ failureCause: primaryCause });
      expect([...stored.keys()].sort()).toEqual([...originals.keys()].sort());
    }
  });

it('avoids duplicate transitive reads and overlaps Store publication with per-wave saved bundle member reads during compare and update check', async () => {
  const stored = new Map<string, WorkflowDefinitionArtifactReadResult>();
  let totalArtifactReads = 0;
  let inFlight = 0;
  let peakInFlight = 0;
  let memberReadWaves = 0;
  let waveOpen = false;
  let activeWaveCount = 0;
  let registryOverlappedMemberRead = false;
  let memberReadActive = false;
  let registryReadActive = false;
  const barrier = async (kind: 'registry' | 'member', isMemberRead: boolean) => {
    if (kind === 'registry') registryReadActive = true;
    if (isMemberRead) {
      memberReadActive = true;
      if (!waveOpen) {
        waveOpen = true;
        memberReadWaves += 1;
      }
      activeWaveCount += 1;
    }
    inFlight += 1;
    peakInFlight = Math.max(peakInFlight, inFlight);
    if (registryReadActive && memberReadActive) registryOverlappedMemberRead = true;
    await new Promise<void>(resolve => setImmediate(resolve));
    inFlight -= 1;
    if (isMemberRead) {
      activeWaveCount -= 1;
      if (activeWaveCount === 0) {
        waveOpen = false;
        memberReadActive = false;
      }
    }
    if (kind === 'registry') registryReadActive = false;
  };

  let rootId: string | undefined;
  const definitions = createWorkflowDefinitionActions({
    encodeListCursor: () => '',
    resolveMaterializer: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    artifactStore: {
      list: async () => ({ items: [] }),
      read: async id => {
        if (rootId !== undefined) totalArtifactReads += 1;
        const isMember = rootId !== undefined && id !== rootId;
        if (isMember) await barrier('member', true);
        return stored.get(id) ?? null;
      },
      create: async input => {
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
  const workflowAction = createWorkflowActionExecutor({
    definitions, isWorkflowFeatureEnabled: () => true,
    runs: { execute: async () => { throw new Error('Compare must not start a Run'); } },
  });
  const leaf = (text: string) => ({
    version: 1 as const, inputs: [], defaults: {},
    blocks: [{ kind: 'wait' as const, id: 'step', document: { text, references: [], attachments: [] } }],
  });
  const nestedSourceRef = randomUUID();
  const nestedKey = randomUUID();
  const directSourceRefs = Array.from({ length: 5 }, () => randomUUID());
  const directKeys = Array.from({ length: 5 }, () => randomUUID());
  const buildPublication = (version: string) => freezeRegistryWorkflowV1({
    version,
    definition: {
      version: 1 as const, inputs: [], defaults: {},
      blocks: directSourceRefs.map((workflowRef, index) => ({ kind: 'workflow' as const, id: `direct-${index}`, workflowRef })),
    },
    members: [
      ...directSourceRefs.map((sourceRef, index) => ({
        key: directKeys[index]!,
        sourceRef,
        title: `Direct ${index}`,
        definition: index === 0
          ? { version: 1 as const, inputs: [], defaults: {}, blocks: [{ kind: 'workflow' as const, id: 'nested', workflowRef: nestedSourceRef }] }
          : leaf(`Direct ${index} v${version}`),
      })),
      { key: nestedKey, sourceRef: nestedSourceRef, title: 'Nested child', definition: leaf(`Nested v${version}`) },
    ],
  });
  const source = { sourceId: 'community', itemId: 'multi-member-bundle', version: '1' };
  let activePublication = buildPublication('1');
  let trackRegistry = false;
  const executor = createActionExecutor({
    workflowAction, randomUUID,
    registryActionExecute: async ({ actionId, input }) => {
      if (actionId === 'registries.updates.check') return { checkedAt: 1, results: [{ kind: 'workflow', key: source.itemId,
        upstream: { state: 'update_available', latest: { kind: 'version', version: activePublication.version } } }] };
      if (trackRegistry) await barrier('registry', false);
      const version = (input as { version?: string }).version ?? activePublication.version;
      return {
        item: {
          summary: { ...source, version, kind: 'workflow', title: 'Multi-member bundle' },
          payload: activePublication,
          fetchedAt: 1,
        },
      };
    },
  });
  const context = { surface: 'ui', authority: 'present_user', runtimeAccountId: 'requester', serverId: 'home' } satisfies ActionExecutorContext;
  const adopted = await executor.execute(ids.adopt, { source }, context);
  expect(adopted).toMatchObject({ ok: true });
  if (!adopted.ok) throw new Error('Adoption failed');
  rootId = WorkflowActionOutputSchemasV1[ids.adopt].parse(adopted.result).definitionId;

  // 1. Compare (`workflow.store.version`): reads each saved Artifact once (14 -> 7), overlaps Store
  //    publication with wave-1 member reads, and completes 5 direct + 1 nested member in 2 depth waves.
  activePublication = buildPublication('2');
  trackRegistry = true;
  totalArtifactReads = 0; inFlight = 0; peakInFlight = 0; memberReadWaves = 0; registryOverlappedMemberRead = false;
  const compared = await executor.execute(ids.version, { definitionId: rootId, latestVersion: '2' }, context);
  expect(compared).toMatchObject({ ok: true });
  if (!compared.ok) throw new Error('Compare failed');
  const parsedCompare = WorkflowActionOutputSchemasV1[ids.version].parse(compared.result);
  expect(parsedCompare.comparison?.members).toHaveLength(6);
  expect(new Set(parsedCompare.comparison?.members.map(member => member.key))).toEqual(new Set([...directKeys, nestedKey]));
  expect(totalArtifactReads).toBe(7);
  expect(registryOverlappedMemberRead).toBe(true);
  expect(memberReadWaves).toBe(2);
  expect(peakInFlight).toBe(6);

  // 2. Update check (`workflow.store.check`): skips destinations crawl (14 -> 7) while reading lazily
  //    so edited members can short-circuit before opening later siblings.
  trackRegistry = false;
  totalArtifactReads = 0; inFlight = 0; peakInFlight = 0; memberReadWaves = 0;
  const checked = await executor.execute(ids.check, { kind: 'workflow', definitionId: rootId }, context);
  expect(checked).toMatchObject({ ok: true, result: { state: 'update_available', latestVersion: '2' } });
  expect(totalArtifactReads).toBe(7);
});

it('stops replace_unedited on the first edited member without opening later siblings or fetching the Registry, and preserves Registry refusal precedence on Compare', async () => {
  const stored = new Map<string, {
    artifactId: string;
    header: Record<string, unknown>;
    body: Record<string, unknown>;
    ownerAccountId: string;
    access: 'owner';
    revision: { headerVersion: number; bodyVersion: number };
  }>();
  let blockedSiblingId: string | null = null;
  let siblingReadOpened = false;
  let failingLocalMemberId: string | null = null;
  const siblingBlocker = new Promise<never>(() => {});
  const definitions = createWorkflowDefinitionActions({
    artifactStore: {
      list: async () => [...stored.values()].map(item => ({
        artifactId: item.artifactId, header: item.header, ownerAccountId: item.ownerAccountId,
        access: item.access, revision: item.revision,
      })),
      read: async id => {
        if (id === blockedSiblingId) {
          siblingReadOpened = true;
          return await siblingBlocker;
        }
        if (id === failingLocalMemberId) {
          throw createActionExecuteFailureError({ ok: false, errorCode: 'artifact_not_found', error: 'Local member disappeared.' });
        }
        return stored.get(id) ?? null;
      },
      create: async input => {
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
  const workflowAction = createWorkflowActionExecutor({
    definitions, isWorkflowFeatureEnabled: () => true,
    runs: { execute: async () => { throw new Error('Must not start a Run'); } },
  });
  const leaf = (text: string) => ({
    version: 1 as const, inputs: [], defaults: {},
    blocks: [{ kind: 'wait' as const, id: 'step', document: { text, references: [], attachments: [] } }],
  });
  const firstRef = randomUUID();
  const secondRef = randomUUID();
  const firstKey = randomUUID();
  const secondKey = randomUUID();
  const publicationV1 = freezeRegistryWorkflowV1({
    version: '1',
    definition: {
      version: 1 as const, inputs: [], defaults: {},
      blocks: [
        { kind: 'workflow' as const, id: 'first', workflowRef: firstRef },
        { kind: 'workflow' as const, id: 'second', workflowRef: secondRef },
      ],
    },
    members: [
      { key: firstKey, sourceRef: firstRef, title: 'First member', definition: leaf('First v1') },
      { key: secondKey, sourceRef: secondRef, title: 'Second member', definition: leaf('Second v1') },
    ],
  });
  const source = { sourceId: 'community', itemId: 'early-exit-bundle', version: '1' };
  let registryCalls = 0;
  let registryGate: Promise<void> | null = null;
  let releaseRegistry: (() => void) | null = null;
  let registryFailure: { ok: false; errorCode: string; error: string } | null = null;

  const executor = createActionExecutor({
    workflowAction, randomUUID,
    registryActionExecute: async () => {
      registryCalls += 1;
      if (registryGate) await registryGate;
      if (registryFailure) throw createActionExecuteFailureError(registryFailure);
      return {
        item: {
          summary: { ...source, version: '1', kind: 'workflow', title: 'Early exit bundle' },
          payload: publicationV1,
          fetchedAt: 1,
        },
      };
    },
  });
  const context = { surface: 'ui', authority: 'present_user', runtimeAccountId: 'requester', serverId: 'home' } satisfies ActionExecutorContext;
  const adopted = await executor.execute(ids.adopt, { source }, context);
  expect(adopted).toMatchObject({ ok: true });
  if (!adopted.ok) throw new Error('Adoption failed');
  const rootId = WorkflowActionOutputSchemasV1[ids.adopt].parse(adopted.result).definitionId;
  const rootSaved = await definitions.get({ definitionId: rootId });
  const workflowBlocks = rootSaved.definition.blocks.filter(
    (block): block is Extract<typeof block, { kind: 'workflow' }> => block.kind === 'workflow',
  );
  const firstMemberId = workflowBlocks[0]!.workflowRef;
  const secondMemberId = workflowBlocks[1]!.workflowRef;

  // Edit only the first member in place through the canonical definition owner.
  const firstSaved = await definitions.get({ definitionId: firstMemberId });
  expect(await executor.execute('workflow.definition.update', {
    definitionId: firstMemberId,
    expectedRevision: firstSaved.revision,
    definition: leaf('First locally edited'),
    metadata: firstSaved.metadata,
  }, context)).toMatchObject({ ok: true });

  // 1. Early-exit demand: replace_unedited stops on the first edited member with 0 Registry fetches and 0 sibling opens.
  blockedSiblingId = secondMemberId;
  siblingReadOpened = false;
  registryCalls = 0;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const updated = await Promise.race([
    executor.execute(ids.apply, {
      definitionId: rootId,
      expectedRevision: rootSaved.revision,
      latestVersion: '2',
      mode: 'replace_unedited',
    }, context),
    new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error('replace_unedited waited on held later sibling')), 250);
    }),
  ]).finally(() => {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  });
  expect(updated).toMatchObject({ ok: true, result: { kind: 'needs_choice', update: { state: 'needs_choice' } } });
  expect(siblingReadOpened).toBe(false);
  expect(registryCalls).toBe(0);

  // 2. Failure precedence on Compare: hold Registry, fail local member first, then fail Registry -> Registry refusal wins.
  blockedSiblingId = null;
  failingLocalMemberId = firstMemberId;
  registryGate = new Promise<void>(resolve => { releaseRegistry = resolve; });
  registryFailure = { ok: false, errorCode: 'listing_unavailable', error: 'Pinned Registry version is gone.' };
  const comparePromise = executor.execute(ids.version, { definitionId: rootId, latestVersion: '2' }, context);
  await new Promise(resolve => setTimeout(resolve, 10));
  releaseRegistry!();
  const compared = await comparePromise;
  expect(compared).toMatchObject({ ok: false, errorCode: 'listing_unavailable', error: 'Pinned Registry version is gone.' });
  registryFailure = undefined;
  expect(await executor.execute(ids.version, { definitionId: rootId, latestVersion: '1' }, context))
    .toMatchObject({ ok: false, errorCode: 'content_unavailable' });
});


it('keeps already saved Store setup members after a failed retry and completes with the same ids', async () => {
  const definitionId = randomUUID();
  const members = [0, 1].map(index => ({
    sourceRef: randomUUID(), key: randomUUID(), copyId: randomUUID(), title: `Review ${index}`,
    definition: { version: 1 as const, inputs: [], defaults: {}, blocks: [{ kind: 'wait' as const,
      id: 'review', document: { text: `Published member ${index}`, references: [], attachments: [] } }] },
  }));
  const root = (refs: string[]) => ({ version: 1 as const, inputs: [], defaults: {},
    blocks: refs.map((workflowRef, index) => ({ kind: 'workflow' as const, id: `review-${index}`, workflowRef })) });
  const source = { sourceId: 'community', itemId: 'retry-bundle', version: '1' };
  const publication = freezeRegistryWorkflowV1({ version: source.version,
    definition: root(members.map(member => member.sourceRef)),
    members: members.map(({ sourceRef, key, title, definition }) => ({ sourceRef, key, title, definition })),
  });
  const setup = { definitionId, definition: root(members.map(member => member.copyId)), title: 'Edited root',
    memberIds: Object.fromEntries(members.map(member => [member.key, member.copyId])), promptIds: {} };
  const unavailableId = members[1]!.copyId;
  const stored = new Map<string, WorkflowDefinitionArtifactReadResult>();
  const deleted: string[] = [];
  let unavailable = false;
  const definitions = createWorkflowDefinitionActions({ encodeListCursor: () => '', artifactStore: {
    list: async () => ({ items: [] }),
    read: async id => unavailable && id === unavailableId ? null : stored.get(id) ?? null,
    create: async input => {
      if (unavailable && input.artifactId === unavailableId) throw Object.assign(new Error('Member unavailable'), { code: 'storage_unavailable' });
      // The Home treats a repeated request with the same ID as a successful write.
      if (stored.has(input.artifactId)) return;
      stored.set(input.artifactId, { ...input, ownerAccountId: 'requester', access: 'owner',
        revision: { headerVersion: 1, bodyVersion: 1 } });
    },
    update: async () => { throw new Error('Store setup must create, not update'); },
    delete: async id => { deleted.push(id); stored.delete(id); return { ok: true }; },
  } });
  const workflowAction = createWorkflowActionExecutor({ definitions, isWorkflowFeatureEnabled: () => true,
    runs: { execute: async () => { throw new Error('Store setup must not start a Run'); } } });
  const executor = createActionExecutor({ workflowAction, randomUUID, registryActionExecute: async () => ({
    item: { summary: { ...source, kind: 'workflow', title: 'Published root' }, payload: publication, fetchedAt: 1 },
  }) });
  const context = { surface: 'ui', authority: 'present_user', runtimeAccountId: 'requester', serverId: 'home' } satisfies ActionExecutorContext;
  const save = () => executor.execute(ids.adopt, { source, setup }, context);
  const loseAnswer = async () => {
    const result = await save();
    if (!result.ok) throw new Error(`The first Save failed: ${result.errorCode} ${result.error}`);
    expect(result.result).toMatchObject({ definitionId, receipt: { metadata: { title: setup.title } } });
    throw new Error('Save response was lost');
  };

  await expect(loseAnswer()).rejects.toThrow('Save response was lost');
  expect(stored.size).toBe(3);
  const originals = new Map(stored);
  unavailable = true;
  expect(await save()).toMatchObject({ ok: false, errorCode: 'storage_unavailable' });
  expect(deleted).toEqual([]);
  expect(stored).toEqual(originals);
  unavailable = false;
  expect(await save()).toMatchObject({ ok: true, result: { definitionId, receipt: { definition: setup.definition } } });
  expect(stored).toEqual(originals);
});

it.each(['root', 'member', 'mixed bundle', 'edited setup', 'safe failure', 'Group Always'] as const)(
  'checks Store editability for a %s before copying to a different Account',
  async scenario => {
    const source = { sourceId: 'community', itemId: 'retained-cleanup', version: '1' };
    const sourcePromptId = randomUUID();
    const document = { text: 'Review', references: [], attachments: [] };
    const kind = MENTION_KIND_V1.artifact;
    const ref = buildMentionRefForKindV1(kind, sourcePromptId);
    const token = formatInlineReferenceTokenV1({ label: 'Prompt', ref });
    const work = { kind: 'wait' as const, id: 'work', document };
    const cleanup = { ...work, id: 'cleanup' };
    const base = { version: 1 as const, inputs: [], defaults: {}, blocks: [work] };
    const legacy = { ...base, blocks: [work, { ...cleanup, runWhen: 'always' as const }] };
    const first = { key: randomUUID(), sourceRef: randomUUID(), title: 'First member',
      definition: scenario === 'member' ? legacy : base };
    const second = { key: randomUUID(), sourceRef: randomUUID(), title: 'Second member', definition: legacy };
    const members = scenario === 'mixed bundle' ? [first, second]
      : scenario === 'member' || scenario === 'edited setup' ? [first] : [];
    const invocation = members.map(({ sourceRef: workflowRef }, index) => ({ kind: 'workflow' as const, id: 'call-' + index, workflowRef }));
    const root = scenario === 'safe failure' ? { ...base, blocks: [work, { ...cleanup, runWhen: 'failure' as const }] }
      : scenario === 'Group Always' ? { ...base, blocks: [{ kind: 'group' as const, id: 'group', body: [work], always: [cleanup] }] }
      : members.length ? { ...base, blocks: [...invocation, ...(scenario === 'mixed bundle' ? [{
        kind: 'wait' as const, id: 'read-prompt', document: { text: token, references: [{ kind, ref, token }], attachments: [] },
      }] : [])] } : legacy;
    const publication = freezeRegistryWorkflowV1({ version: source.version, definition: root, members,
      prompts: scenario === 'mixed bundle' ? [{ key: randomUUID(), sourceRef: sourcePromptId, title: 'Prompt', markdown: 'Review carefully' }] : [] });
    if (!publication) throw new Error('Invalid Store fixture');
    if (scenario === 'mixed bundle') expect(publication.prompts).toHaveLength(1);
    const frozenBytes = JSON.stringify(publication);
    const stored = new Map<string, WorkflowDefinitionArtifactReadResult>();
    const effects: string[] = [];
    const definitions = createWorkflowDefinitionActions({ encodeListCursor: () => '', artifactStore: {
      list: async () => ({ items: [] }), read: async id => stored.get(id) ?? null,
      create: async input => {
        effects.push('create Workflow');
        stored.set(input.artifactId, { ...input, ownerAccountId: 'recipient', access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 } });
      },
      update: async () => { throw new Error('Unexpected Workflow update'); },
      delete: async id => { effects.push('delete Workflow'); stored.delete(id); return { ok: true }; },
    } });
    const workflowAction = createWorkflowActionExecutor({ definitions, isWorkflowFeatureEnabled: () => true,
      runs: { execute: async () => { throw new Error('Copy must not start a Run'); } } });
    const executor = createActionExecutor({
      workflowAction, randomUUID,
      artifactAction: async ({ actionId }) => {
        effects.push(actionId);
        return { ok: false, errorCode: 'storage_unavailable', error: 'Unexpected library effect' };
      },
      registryActionExecute: async ({ context }) => {
        expect(context.runtimeAccountId).toBe('recipient');
        return { item: { summary: { ...source, kind: 'workflow', title: 'Cleanup' },
          payload: publication, fetchedAt: 1 } };
      },
    });
    const context = { surface: 'ui', authority: 'present_user', runtimeAccountId: 'recipient', serverId: 'home' } satisfies ActionExecutorContext;
    const memberCopyId = randomUUID();
    const setup = scenario === 'edited setup' ? {
      title: 'Edited cleanup', definitionId: randomUUID(), memberIds: { [first.key]: memberCopyId }, promptIds: {},
      definition: { ...legacy, blocks: [{ kind: 'workflow' as const, id: 'member', workflowRef: memberCopyId }, ...legacy.blocks] },
    } : undefined;
    const copied = await executor.execute(ids.adopt, { source, ...(setup ? { setup } : {}) }, context);
    expect(JSON.stringify(publication)).toBe(frozenBytes);
    if (scenario !== 'safe failure' && scenario !== 'Group Always') {
      expect.soft(copied).toMatchObject({ ok: false, errorCode: 'legacy_run_when_requires_manual_migration', effectAttempted: false });
      expect(effects).toEqual([]);
      expect(stored.size).toBe(0);
      return;
    }
    expect(copied).toMatchObject({ ok: true });
    if (!copied.ok) throw new Error(copied.error);
    const { definitionId } = WorkflowActionOutputSchemasV1[ids.adopt].parse(copied.result);
    const reopened = await executor.execute('workflow.definition.get', { definitionId }, context);
    expect(reopened).toMatchObject({ ok: true, result: { definition: { blocks: scenario === 'safe failure'
      ? [{ id: 'work', onFailure: { then: 'continue', steps: [cleanup] } }]
      : [{ kind: 'group', body: [work], always: [cleanup] }],
    } } });
    expect(effects).toEqual(['create Workflow']);
  },
);

it('explains in the Store setup approval what supplies the root and the bundle members', () => {
  const spec = getActionSpec(ids.adopt);
  const source = { sourceId: 'community', itemId: 'retry-bundle', version: '1' };
  const setup = { definitionId: randomUUID(), title: 'Edited root', memberIds: {}, promptIds: {},
    definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'review',
      document: { text: 'Edited instructions', references: [], attachments: [] } }] } };
  expect(spec.approvalPresentation?.summary?.({ source, setup })).toMatch(/edited.*root.*bundled Workflows and Prompts.*publication/i);
});

it.each(['replace_unedited', 'replace_confirmed', 'copy_separate'] as const)('offers the setup a newer Store version needs instead of failing (%s)', async (mode) => {
  const definitionId = randomUUID();
  const source = { sourceId: 'community', itemId: 'review', version: '1' };
  const v1 = { version: 1 as const, inputs: [], defaults: {}, blocks: [{ kind: 'wait' as const, id: 'review',
    document: { text: 'Version one', references: [], attachments: [] } }] };
  const cleanup = { kind: 'step' as const, id: 'cleanup', document: { text: 'Clean up', references: [], attachments: [] },
    input: [], result: { kind: 'text' as const }, execution: { agentTarget: { kind: 'agent' as const,
      identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'author-cleaner' } } };
  const publications = new Map([['1', freezeRegistryWorkflowV1({ version: '1', definition: v1 })],
    ['2', freezeRegistryWorkflowV1({ version: '2', definition: { ...v1, alwaysAtEnd: [cleanup] } })]]);
  const stored = new Map<string, WorkflowDefinitionArtifactReadResult>();
  const definitions = createWorkflowDefinitionActions({ encodeListCursor: () => '', artifactStore: {
    list: async () => ({ items: [] }), read: async id => stored.get(id) ?? null,
    create: async input => { stored.set(input.artifactId, { ...input, ownerAccountId: 'requester', access: 'owner',
      revision: { headerVersion: 1, bodyVersion: 1 } }); },
    update: async input => {
      const current = stored.get(input.artifactId)!;
      const revision = { headerVersion: current.revision.headerVersion + 1, bodyVersion: current.revision.bodyVersion + 1 };
      stored.set(input.artifactId, { ...current, ...input, revision });
      return { ok: true, revision };
    },
    delete: async id => { stored.delete(id); return { ok: true }; },
  } });
  const workflowAction = createWorkflowActionExecutor({ definitions, isWorkflowFeatureEnabled: () => true,
    runs: { execute: async () => { throw new Error('Store updates must not start a Run'); } } });
  const registry = createRegistryHostV1({ host: 'node', readSources: async () => [{ id: source.sourceId, title: 'Community',
    format: 'happier-catalog', url: 'https://store.example/v1/community-index/catalog.json', kinds: ['workflow'],
    enabled: true, addedAt: 0, origin: { kind: 'built_in' }, removable: false }], http: {
    async getJson(url) {
      const version = /\/versions\/(\d)$/u.exec(new URL(url).pathname)?.[1] ?? '2';
      const summary = { sourceId: source.sourceId, itemId: source.itemId, kind: 'workflow', title: 'Review', version };
      return { ok: true, fetchedAt: 1, value: /\/versions(\/|$)/u.test(new URL(url).pathname)
        ? { summary, payload: publications.get(version), fetchedAt: 1 }
        : { status: 'live', summary, markdownDescription: '', galleryKeys: [], cover: null, creatorAccountId: null, versions: [] } };
    },
    async postJson(_url, body) {
      return { ok: true, fetchedAt: 1, value: { listings: (body as { slugs: string[] }).slugs
        .map(slug => ({ slug, status: 'live', kind: 'workflow', version: '2' })) } };
    },
    async getText() { throw new Error('Unexpected text read'); },
    async getBytes() { throw new Error('Unexpected bytes read'); },
  } });
  const executor = createActionExecutor({ workflowAction, randomUUID,
    registryActionExecute: async ({ actionId, input }) => registry.execute(actionId, input) });
  const context = { surface: 'ui', authority: 'present_user', runtimeAccountId: 'requester', serverId: 'home' } satisfies ActionExecutorContext;
  expect(await executor.execute(ids.adopt, { source, setup: { definitionId, definition: v1, title: 'Review', memberIds: {}, promptIds: {} } }, context))
    .toMatchObject({ ok: true, result: { definitionId } });
  const first = await definitions.get({ definitionId });
  const edited = { ...v1, blocks: [{ ...v1.blocks[0]!, document: { ...v1.blocks[0]!.document, text: 'My edited review' } }] };
  if (mode !== 'replace_unedited') {
    expect(await executor.execute('workflow.definition.update', { definitionId, expectedRevision: first.revision,
      definition: edited, metadata: first.metadata }, context)).toMatchObject({ ok: true });
  }
  expect(await executor.execute(ids.check, { kind: 'workflow', definitionId }, context))
    .toMatchObject({ ok: true, result: { state: mode === 'replace_unedited' ? 'update_available' : 'needs_choice', latestVersion: '2' } });
  const saved = await definitions.get({ definitionId });
  const update = { definitionId, expectedRevision: saved.revision, latestVersion: '2', mode };
  if (mode !== 'replace_unedited') {
    expect(await executor.execute(ids.apply, { ...update, mode: 'replace_unedited' }, context))
      .toMatchObject({ ok: true, result: { kind: 'needs_choice' } });
  }
  const before = structuredClone([...stored]);

  const applied = await executor.execute(ids.apply, update, context);
  expect([...stored]).toEqual(before);
  expect(applied, JSON.stringify(applied)).toMatchObject({ ok: true, result: { kind: 'needs_setup',
    source: { ...source, version: '2' }, setup: { definition: { alwaysAtEnd: [{ id: 'cleanup' }] } } } });
  if (!applied.ok) throw new Error(applied.error);
  const draft = WorkflowActionOutputSchemasV1[ids.apply].parse(applied.result);
  if (draft.kind !== 'needs_setup') throw new Error('Missing setup draft');
  expect(draft.setup.definitionId === definitionId).toBe(mode !== 'copy_separate');
  expect(draft.setup.definition.alwaysAtEnd?.[0]).not.toMatchObject({ execution: cleanup.execution });
  // Leaving the draft and returning to the saved definition reveals the original.
  expect(await definitions.get({ definitionId })).toMatchObject({
    definition: mode === 'replace_unedited' ? v1 : edited,
    revision: saved.revision, metadata: { storeCopy: { lineage: { source } } },
  });

  // Even an explicit Save of the incomplete draft must leave the store untouched.
  expect(await executor.execute(ids.apply, { ...update, setup: draft.setup }, context)).toMatchObject({ ok: false });
  expect([...stored]).toEqual(before);

  const localCleanup = { ...cleanup, execution: { agentTarget: { ...cleanup.execution.agentTarget, definitionId: 'recipient-cleaner' } } };
  const definition = { ...draft.setup.definition, alwaysAtEnd: [localCleanup] };
  const completed = await executor.execute(ids.apply, { ...update, setup: { ...draft.setup, definition } }, context);
  expect(completed, JSON.stringify(completed)).toMatchObject({ ok: true, result: {
    kind: mode === 'copy_separate' ? 'separate' : 'replaced', definitionId: draft.setup.definitionId, version: '2',
  } });
  const reopened = await definitions.get({ definitionId: draft.setup.definitionId });
  expect(reopened).toMatchObject({ definition, metadata: { storeCopy: {
    lineage: { source: { ...source, version: '2' } },
  } } });
  expect(stored.size).toBe(mode === 'copy_separate' ? 2 : 1);
  if (mode === 'copy_separate') expect(stored.get(definitionId)).toEqual(before[0]?.[1]);
});

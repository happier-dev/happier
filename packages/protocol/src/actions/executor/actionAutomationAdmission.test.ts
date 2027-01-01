import { roleInstructionsFromTextV1 } from '../../prompts/roles/roleInstructionsV1.js';
import { admitAccountWritePolicy } from '../../crypto/accountScopedCipher.js';
import { describe, expect, it, vi } from 'vitest';
import * as canonicalDigest from '../../crypto/canonicalDigest.js';
import '../actionSpecs.js';
import { createActionAutomationHttpPortV1, createActionAutomationPortV1, readRestrictedSpawnBeforeActionSelectionV1 } from './actionAutomationAdmission.js';
import { createWorkflowActorConsentPortV1 } from './workflowTriggerActions.js';
import { createActionAutomationInvocationV1 } from './actionSettlement.js';
import { createAccountWorkflowTriggerActions } from './workflowTriggerAccountHost.js';
import type { AutomationDefinitionDetail } from '../../automations/automationApiV3.js';
import { AutomationTriggerDetailSchema } from '../../automations/automationTriggerProjectionV1.js';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '../../automations/automationTriggerDefinitionStoredContent.js';
import { createAccountScopedCryptoMaterialSnapshotV1, sealAccountScopedBlobCiphertext } from '../../crypto/accountScopedCipher.js';
import { AutomationStoredWorkflowDefinitionRecipeV2Schema, AutomationStoredWorkflowDefinitionV2Schema } from '../../automations/automationWorkflowRecipeV2.js';
import { WorkflowDefinitionV1Schema } from '../../workflows/workflowV1.js';
import type { AdmittedAutomationAccountEncryptionV1 } from '../../automations/automationAccountCurrentnessV1.js';
import { createAutomaticApprovalContinuation, restoreApprovalAutomaticContextV1, createApprovalAutomaticChecksV1 } from './automaticApprovalContinuation.js';
import { ApprovalRequestV2Schema } from '../../approvals/approvalRequestV1.js';
import { automationSubjectKeyV1 } from '../../automations/automationSubjectV1.js';
import { AutomationRunCauseSchema } from '../../automations/automationRunCause.js';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '../../deployments/deploymentActionIdsV1.js';
import { AutomationTriggerIdSchema } from '../../automations/automationTriggerIdentity.js';
import { ActionAutomationTriggerReferenceV1Schema } from '../../automations/automationActionTriggerV1.js';

it('uses the invoking Machine for Account Action checks; with none, keeps own checks and visibly skips shared ones', async () => {
  const rows = (['before', 'after'] as const).map(phase => ({ automationId: 'own', triggerId: phase,
    triggerRevision: 1, workflowId: 'workflow', workflowRevision: 1, ownerAccountId: 'actor',
    actionIds: ['notifications.notify_me'], phase, ...(phase === 'before' ? { mode: 'wait' as const } : {}) }));
  const subject = { kind: 'machine' as const, serverId: 'home', machineId: 'subject-machine' };
  const shared = { automationId: 'shared', triggerId: 'shared-before', triggerRevision: 1, workflowId: 'workflow',
    workflowRevision: 1, ownerAccountId: 'author', reachesOthers: true, actionIds: ['notifications.notify_me'],
    phase: 'before' as const, mode: 'wait' as const, subjectKind: subject.kind, subjectKey: automationSubjectKeyV1(subject, 'workflow') };
  const port = createActionAutomationPortV1({ accountId: 'actor', seed: async () => ({ v: 1, rows: [...rows, shared] }),
    settle: async () => {} });
  const args = { actionId: 'notifications.notify_me', input: { message: 'Account effect' },
    subjects: [{ role: 'context' as const, subject }], context: { defaultSessionMachineId: 'configured-machine' } };
  expect(await port.select(args)).toMatchObject({ status: 'ready', before: [rows[0], { automationId: 'shared' }],
    after: [rows[1]], notices: [] });
  // 02-action-triggers.md:70 (R17): a shared check needs the invocation Machine; the actor's own
  // triggers keep their own assignments, so Home places their Runs there.
  expect(await port.select({ ...args, context: {} })).toMatchObject({ status: 'ready', before: [rows[0]], after: [rows[1]],
    notices: [{ code: 'action_automation_skipped', reason: 'machineRequired', automationId: 'shared',
      triggerId: 'shared-before', workflowId: 'workflow' }] });
});

it('projects only the actor-owned consent when minting a Restricted start', async () => {
  const actionId = 'session.spawn_new';
  const base = { automationId: 'author-automation', triggerId: AutomationTriggerIdSchema.parse('author-trigger'), triggerRevision: 1,
    workflowId: 'workflow', workflowRevision: 1, ownerAccountId: 'author',
    actionIds: [actionId], phase: 'before' as const, mode: 'wait' as const };
  const accepted = { ...base, automationId: 'actor-automation', triggerId: AutomationTriggerIdSchema.parse('actor-trigger'),
    triggerRevision: 5, ownerAccountId: 'actor' };
  const context = { actionRequestId: 'request', runtimeAccountId: 'actor' };
  const port = createActionAutomationPortV1({ accountId: 'actor', seed: async () => ({ v: 1, rows: [] }), settle: async () => {} });
  const actionAutomationAdmission = createActionAutomationInvocationV1({ actionId, context, port, selection: {
    status: 'ready', subjects: [], after: [], before: [
      { ...base, consent: { status: 'current', row: accepted } },
      { ...base, triggerId: AutomationTriggerIdSchema.parse('no-consent'), consent: { status: 'missing' } },
      { ...base, triggerId: AutomationTriggerIdSchema.parse('stale-consent'), consent: { status: 'stale', row: accepted } },
    ],
    privateMatching: async (_evidence, selected) => ({ matched: selected, notices: [] }),
  } });
  await expect(readRestrictedSpawnBeforeActionSelectionV1({
    actionRequestId: 'request', runtimeAccountId: 'actor', actionAutomationAdmission,
  })).resolves.toEqual([{ automationId: accepted.automationId, triggerId: accepted.triggerId, triggerRevision: 5 }]);
});

it('avoids a nested Ask by excluding only the producing Before trigger from an admitted Workflow child', async () => {
  const actionId = 'machines.command.run';
  const matching = { automationId: 'checks', triggerRevision: 1, workflowId: 'check', workflowRevision: 1,
    ownerAccountId: 'actor', actionIds: [actionId] };
  const producing = { ...matching, triggerId: 'producing', phase: 'before', mode: 'wait', onFailure: 'ask' };
  const otherBefore = { ...producing, triggerId: 'different-check' };
  const after = { ...matching, triggerId: 'follow-up', phase: 'after' };
  const port = createActionAutomationPortV1({ accountId: 'actor', seed: async () => ({
    v: 1, rows: [producing, otherBefore, after],
  }), settle: async () => {} });
  const context = { authority: 'account_automation' as const, defaultSessionMachineId: 'machine',
    workflowAutomationCause: AutomationRunCauseSchema.parse({
      kind: 'trigger', triggerKind: 'action', triggerId: producing.triggerId, triggerRevision: 1,
      occurredAt: 1, occurrenceKey: 'A'.repeat(43),
      evidence: { actionId, phase: 'before', machineId: 'machine', requestId: 'parent' },
    }) };
  const selected = await port.select({ actionId, input: { command: 'exit 7' }, context });
  expect(selected.before.map(row => row.triggerId)).toEqual([otherBefore.triggerId]);
  expect(selected.after.map(row => row.triggerId)).toEqual([after.triggerId]);
});

it('keeps a retained native After match for the actual terminal event', async () => {
  const actionId = DEPLOYMENT_DEPLOY_ACTION_ID_V1;
  const row = ActionAutomationTriggerReferenceV1Schema.parse({
    automationId: 'shared', triggerId: 'after', triggerRevision: 1, workflowId: 'workflow',
    workflowRevision: 1, ownerAccountId: 'author', actionIds: [actionId], phase: 'after',
  });
  const actor = ActionAutomationTriggerReferenceV1Schema.parse({ ...row,
    automationId: 'actor-consent', triggerId: 'actor-after', ownerAccountId: 'actor',
    consentFor: { automationId: row.automationId, triggerId: row.triggerId }, consentedWorkflowRevision: row.workflowRevision,
  });
  const published: unknown[] = [];
  const port = createActionAutomationPortV1({ accountId: 'actor', seed: async () => ({ v: 1, rows: [] }),
    settle: async ({ event }) => { published.push(event); } });
  const automaticChecks = createApprovalAutomaticChecksV1({ status: 'ready', subjects: [], before: [],
    after: [{ ...row, consent: { status: 'current', row: actor } }], notices: [] }, false);
  const restored = restoreApprovalAutomaticContextV1({ automaticChecks }, actionId,
    { actionRequestId: 'accepted', defaultSessionMachineId: 'machine' }, port);
  const result = { ok: true as const, result: { kind: 'pending' } };
  expect(await restored.actionAutomationAdmission?.settle(result)).toEqual(result);
  expect(restored.actionAutomationAdmission?.selection.after).toHaveLength(1);
  expect(published).toEqual([]);
});

it('keeps an own automatic before wait check when the invocation has no Machine', async () => {
  const row = { automationId: 'own', triggerId: 'before', triggerRevision: 1, workflowId: 'workflow', workflowRevision: 1,
    ownerAccountId: 'actor', actionIds: ['machines.command.run'], phase: 'before', mode: 'wait', onFailure: 'refuse' } as const;
  const port = createActionAutomationPortV1({ accountId: 'actor', seed: async () => ({ v: 1, rows: [row] }), settle: async () => {} });
  const selection = await port.select({ actionId: 'machines.command.run', input: { command: 'printf bypass' },
    context: { authority: 'account_automation', serverIdentityId: 'home' } });
  expect(selection).toMatchObject({ status: 'ready', before: [{ automationId: 'own', triggerId: 'before' }], after: [], notices: [] });
});

it('matches a Machine subject from the admitted external target', async () => {
  const subject = { kind: 'machine' as const, serverId: 'home', machineId: 'machine' };
  const port = createActionAutomationPortV1({ accountId: 'actor', seed: async () => ({ v: 1, rows: [{
    automationId: 'own', triggerId: 'before', triggerRevision: 1, workflowId: 'workflow', workflowRevision: 1,
    ownerAccountId: 'actor', actionIds: ['machines.command.run'], phase: 'before', mode: 'wait', onFailure: 'refuse',
    subjectKind: subject.kind, subjectKey: automationSubjectKeyV1(subject),
  }] }), settle: async () => {} });
  const selection = await port.select({ actionId: 'machines.command.run', input: { command: 'printf matched' },
    context: { authority: 'account_automation', serverIdentityId: subject.serverId,
      externalActionTarget: subject } });
  expect(selection.before.map(row => row.automationId)).toEqual(['own']);
});

it('keeps Before checks through additive Home answers and index pushes', async () => {
  const actionId = 'session.spawn_new';
  const triggerId = AutomationTriggerIdSchema.parse('check');
  const row = { automationId: 'own', triggerId, triggerRevision: 1, workflowId: 'workflow', workflowRevision: 1,
    ownerAccountId: 'actor', actionIds: [actionId], phase: 'before', mode: 'wait', onFailure: 'refuse',
    ownDefinitionEnvelope: { t: 'plain', v: { retained: 'definition' } } };
  const consent = { automationId: 'consent', triggerId: 'consent-trigger', triggerRevision: 1, workflowId: 'shared',
    workflowRevision: 1, ownerAccountId: 'actor', consentFor: { automationId: 'shared', triggerId },
    consentedWorkflowRevision: 1 };
  const port = createActionAutomationHttpPortV1({ accountId: 'actor', request: async (_path, { method }) =>
    method === 'GET'
      ? { v: 1, zzNewField: true, rows: [{ ...row, zzNewField: true }, { ...consent, zzNewField: true }] }
      : { zzNewField: true, results: [{ automationId: row.automationId, triggerId, kind: 'admitted', runId: 'run', zzNewField: true }] },
  });
  const args = { actionId, input: {}, context: { actionRequestId: 'request' } };
  const selection = await port.select(args);
  expect(selection.status).toBe('ready');
  expect(selection.before).toEqual([row]);

  const admitted = await port.admitOccurrence!({
    evidence: { v: 1, kind: 'action', actionId, requestId: 'request', phase: 'before', occurredAt: 1, subjects: [] },
    triggers: [{ automationId: row.automationId, triggerId, triggerRevision: 1 }],
  }, args.context);
  expect(admitted).toEqual({ results: [{ automationId: row.automationId, triggerId, kind: 'admitted', runId: 'run' }] });

  const replacement = { ...row, triggerRevision: 2 };
  port.applyUpdate({ t: 'automation-upsert',
    actionIndex: { automationId: row.automationId, zzNewField: true, rows: [{ ...replacement, zzNewField: true }] },
  });
  expect((await port.select(args)).before).toEqual([replacement]);
});

it('refuses an unknown Before restriction and reads again when the next answer is usable', async () => {
  const actionId = 'session.spawn_new';
  const row = { automationId: 'own', triggerId: 'check', triggerRevision: 1, workflowId: 'workflow', workflowRevision: 1,
    ownerAccountId: 'actor', actionIds: [actionId], phase: 'before', mode: 'wait', onFailure: 'refuse' };
  const unreadable = { ...row, onFailure: 'new_restriction',
    consentFor: { automationId: 'shared', triggerId: 'shared-check' }, consentedWorkflowRevision: 1 };
  let reads = 0;
  let rows: unknown[] = [];
  const port = createActionAutomationHttpPortV1({ accountId: 'actor', request: async () => {
    reads++;
    return { v: 1, rows };
  } });
  const args = { actionId, input: {}, context: {} };
  expect(await port.select(args)).toMatchObject({ status: 'ready', before: [] });
  rows = [unreadable];
  port.applyUpdate({ t: 'automation-upsert', actionIndex: { automationId: row.automationId, rows } });

  for (const selection of await Promise.all([port.select(args), port.select(args)])) {
    expect(selection).toMatchObject({ status: 'unavailable', notices: [{
      code: 'action_automations_not_checked', reason: 'automation_index_unavailable',
    }] });
  }
  expect(reads).toBe(2);
  rows = [row];
  expect(await port.select(args)).toMatchObject({ status: 'ready', before: [{ triggerId: row.triggerId }] });
  expect(reads).toBe(3);
});

it.each(['database_connection_unavailable', 'server_unreachable', 'action_account_scope_changed'])(
  'reopens the Action index on the next admission after %s without retrying the failed request', async reason => {
    const subject = { kind: 'machine' as const, serverId: 'home', machineId: 'machine' };
    const row = { automationId: 'new-automation', triggerId: 'new-trigger', triggerRevision: 1,
      workflowId: 'workflow', workflowRevision: 1, ownerAccountId: 'actor', actionIds: ['deployments.environments.create'],
      phase: 'before', mode: 'wait', onFailure: 'ask', subjectKind: subject.kind, subjectKey: automationSubjectKeyV1(subject) };
    let reads = 0;
    const port = createActionAutomationHttpPortV1({ accountId: 'actor', request: async () => {
      if (++reads === 1) throw Object.assign(new Error('Action index read failed'), { code: reason });
      return { v: 1, rows: [row] };
    } });
    const args = { actionId: 'deployments.environments.create', input: { serverId: subject.serverId },
      context: { authority: 'account_automation' as const, serverIdentityId: subject.serverId,
        externalActionTarget: { kind: 'machine' as const, machineId: subject.machineId } } };

    expect(await port.select(args)).toMatchObject({ status: 'unavailable', before: [], notices: [{
      code: 'action_automations_not_checked', reason,
    }] });
    expect(reads).toBe(1);
    for (const selection of await Promise.all([port.select(args), port.select(args)])) {
      expect(selection).toMatchObject({ status: 'ready', before: [row], notices: [] });
    }
    expect(await port.select(args)).toMatchObject({ status: 'ready', before: [row] });
    expect(reads).toBe(2);
  });

it('keeps the refused admission unavailable while a concurrent admission reopens the index', async () => {
  let finishRecovery: (() => void) | undefined;
  const recovery = new Promise(resolve => { finishRecovery = () => resolve({ v: 1, rows: [] }); });
  let reads = 0;
  const port = createActionAutomationPortV1({
    accountId: 'actor',
    seed: () => ++reads === 1
      ? Promise.reject(Object.assign(new Error('Home cannot acquire a transaction'), { code: 'database_connection_unavailable' }))
      : recovery,
    settle: async () => {},
  });
  const args = { actionId: 'machines.command.run', input: { command: 'printf d14' },
    context: { authority: 'account_automation' as const } };

  const failing = port.select(args);
  // Let the seed reject, then start the next admission before the first caller receives its result.
  await Promise.resolve();
  await Promise.resolve();
  const recovering = port.select(args);
  expect(reads).toBe(2);
  expect(await failing).toMatchObject({ status: 'unavailable', notices: [{
    code: 'action_automations_not_checked', reason: 'database_connection_unavailable',
  }] });
  finishRecovery?.();
  expect(await recovering).toMatchObject({ status: 'ready' });
});

it('recovers every changed automation when three recovery batches overlap', async () => {
  const actionId = 'machines.command.run';
  const automationIds = ['first', 'second', 'third'];
  const rows = automationIds.map(automationId => ({ automationId, triggerId: `${automationId}-trigger`,
    triggerRevision: 1, workflowId: 'workflow', workflowRevision: 1, ownerAccountId: 'actor',
    actionIds: [actionId], phase: 'after' }));
  let releaseFirstRead!: () => void;
  const firstRead = new Promise<void>(resolve => { releaseFirstRead = resolve; });
  const reads: string[][] = [];
  const port = createActionAutomationPortV1({
    accountId: 'actor',
    seed: async () => ({ v: 1, rows: [] }),
    refresh: async ({ automationIds }) => {
      reads.push([...automationIds]);
      if (automationIds.includes('first')) await firstRead;
      return { v: 1, rows: rows.filter(row => automationIds.includes(row.automationId)) };
    },
    settle: async () => {},
  });
  const args = { actionId, input: { command: 'printf recovered' }, context: { defaultSessionMachineId: 'machine' } };
  expect(await port.select(args)).toMatchObject({ status: 'ready', after: [] });

  await port.refreshChanges(automationIds.map(id => ({ kind: 'automation', entityId: `automation-run-summary:${id}` })));
  expect(reads, 'Run summaries do not reread the Action trigger index').toEqual([]);

  const recoveries = automationIds.map(entityId => port.refreshChanges([{ kind: 'automation', entityId }]));
  expect(reads).toEqual([['first']]);
  releaseFirstRead();
  await Promise.all(recoveries);

  expect((await port.select(args)).after.map(row => row.automationId)).toEqual(automationIds);
  expect(reads).toEqual(automationIds.map(id => [id]));
});

it.each([
  { scenario: 'keeps equal-revision Workflow consent without a step compare', revision: 1, childRevision: 1, reads: [], hasChild: false, addsNativeAction: false },
  { scenario: 'keeps unchanged child Workflow consent without body reads', revision: 1, childRevision: 1, reads: [], hasChild: true, addsNativeAction: false },
  { scenario: 'advances a mismatched revision with unchanged steps after one compare and no re-ask', revision: 2, childRevision: 1, reads: ['root'], hasChild: false, addsNativeAction: false },
  { scenario: 'asks once after one mismatched-revision compare finds an added native Action', revision: 2, childRevision: 1, reads: ['root'], hasChild: false, addsNativeAction: true },
  { scenario: 'renews a metadata-only child revision after comparing its executable steps', revision: 1, childRevision: 2,
    reads: ['root', 'child'], hasChild: true, addsNativeAction: false },
  { scenario: 'renews consenting root and child revisions together after unchanged steps', revision: 2, childRevision: 2,
    reads: ['root', 'child'], hasChild: true, addsNativeAction: false },
  { scenario: 'asks again after instructions change in an Agent step that runs at the end', revision: 2, childRevision: 1,
    reads: ['root'], hasChild: false, addsNativeAction: false, changesEndAgent: true },
  { scenario: 'asks again after the Role of an Agent step changes in an unchanged Workflow', revision: 1, childRevision: 1,
    reads: ['root'], hasChild: false, addsNativeAction: false, changesRole: true },
  { scenario: 'asks again after the Role of a later repeated item changes in an unchanged Workflow', revision: 1, childRevision: 1,
    reads: ['root'], hasChild: false, addsNativeAction: false, changesRole: true, repeatsAgents: true },
  { scenario: 'renews consent only after reconfirming an Action whose child block identity changed', revision: 2, childRevision: 2,
    reads: ['root', 'child'], hasChild: true, addsNativeAction: false, changesChildActionIdentity: true },
])('$scenario', async ({ revision, childRevision, reads, hasChild, addsNativeAction, changesChildActionIdentity, changesEndAgent, changesRole, repeatsAgents }) => {
  const rootRef = '33333333-3333-4333-8333-333333333333';
  const childRef = '22222222-2222-4222-8222-222222222222';
  const reviewStep = { kind: 'step', id: 'review', document: { text: 'Review', references: [], attachments: [] },
    ...(repeatsAgents ? { execution: { engine: { kind: 'item', field: 'value' } } }
      : changesRole ? { execution: { roleId: 'quota_review' } } : {}) };
  const child = WorkflowDefinitionV1Schema.parse({ version: 1,
    defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
    blocks: [repeatsAgents ? { kind: 'loop', id: 'each', repetition: { kind: 'items', items: { kind: 'literal', value: [
      { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } }, { role: 'quota_review' },
    ] }, execution: 'sequential', failurePolicy: 'fail_stop' }, body: [reviewStep] } : reviewStep,
      ...(changesChildActionIdentity ? [{ kind: 'action', id: 'check', actionId: 'machines.command.run',
        input: { command: { kind: 'literal', value: 'printf check' } } }] : []),
    ],
    ...(changesEndAgent ? { alwaysAtEnd: [{ kind: 'step', id: 'end-review',
      document: { text: 'Write the summary', references: [], attachments: [] } }] } : {}),
  });
  const root = hasChild ? WorkflowDefinitionV1Schema.parse({ version: 1,
    blocks: [{ kind: 'workflow', id: 'child', workflowRef: childRef }] }) : child;
  const revisions = new Map([[rootRef, 1], [childRef, 1]]);
  const definitions = new Map([[rootRef, root], [childRef, child]]);
  const workflowReads: string[] = [];
  const headerReads: (readonly string[])[] = [];
  const workflowHeaderTransport = {
    readWorkflowChildBodyVersions: async (ids: readonly string[]) => {
      headerReads.push(ids);
      return ids.map(id => revisions.get(id));
    },
  };
  let roleInstructions = 'Review the summary';
  let materializationCalls = 0;
  const reconciledRevisions: number[] = [];
  let retained: AutomationDefinitionDetail | null = null;
  const readRetained = async () => retained;
  const actions = createAccountWorkflowTriggerActions({
    ...workflowHeaderTransport,
    nativeAccount: { accountId: 'actor', serverId: 'home', isCurrent: async () => true },
    resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
    randomBytes: length => new Uint8Array(length).fill(1), newId: kind => `${kind}-1`,
    resolveWorkflow: async ref => {
      workflowReads.push(ref);
      return { definition: definitions.get(ref)!, revision: { headerVersion: 1, bodyVersion: revisions.get(ref)! }, owner: { kind: 'account' as const, accountId: 'actor' } };
    },
    openContext: async row => row.executionRecipe?.v === 2 && row.executionRecipe.workflow.t === 'plain' ? row.executionRecipe.workflow.v : null,
    sealContext: async ({ templateVersion, context }) => ({ v: 2, templateVersion,
      workflow: { t: 'plain', v: context }, triggerEvidence: null, managedTarget: null, visibleTeamId: null }),
    resolveMaterializer: async () => {
      materializationCalls += 1;
      return { effects: { readActionContract: async () => null },
        ...(changesRole ? { roleSelection: { settingsRoles: { quota_review: {
          roleId: 'quota_review', name: 'Summary reviewer', instructions: roleInstructionsFromTextV1(roleInstructions),
          runsAs: { kind: 'background_run' as const, intent: 'delegate' as const },
          engine: { agentTargetKey: 'agent:happier.agent.claude/claude' }, enabled: true, secondOpinion: 'off' as const,
        } } } } : {}) };
    },
    automations: {
      get: readRetained,
      list: async () => ({ automations: [], nextCursor: null }),
      listDetails: async () => ({ automations: [], nextCursor: null }),
      create: async input => {
        retained = { id: input.automationId, name: input.name, description: input.description ?? null, enabled: input.enabled,
          targetType: null, existingSessionId: null, templateVersion: 1, workflowDefinitionId: input.workflowDefinitionId ?? null,
          scopeSessionId: null, lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [], executionRecipe: input.executionRecipe,
          triggers: input.triggers.map(item => AutomationTriggerDetailSchema.parse({ ...item.trigger, id: item.triggerId,
            revision: 1, createdAt: 1, updatedAt: 1, triggerDefinitionEnvelope: null })) };
        return retained;
      },
      reconcile: async (automationId, input) => {
        const [update] = input.triggers;
        const old = retained?.triggers[0];
        if (!retained || retained.id !== automationId || !old || update?.kind !== 'existing'
          || update.triggerId !== old.id || update.expectedRevision !== old.revision
          || !('consentedWorkflowRevision' in old)
          || (update.trigger !== undefined && !('consentedWorkflowRevision' in update.trigger))) {
          throw new Error('Expected revision advance on the saved consent trigger');
        }
        reconciledRevisions.push(update.trigger?.consentedWorkflowRevision ?? old.consentedWorkflowRevision);
        retained = { ...retained, ...(input.executionRecipe === undefined ? {} : {
          executionRecipe: input.executionRecipe, templateVersion: retained.templateVersion + 1,
        }), triggers: [AutomationTriggerDetailSchema.parse({
          ...old, ...update.trigger, revision: update.trigger === undefined ? old.revision : old.revision + 1,
        })] };
        return retained;
      },
      delete: async () => ({ ok: true }),
    },
  });
  const caller = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const },
    runtimeAccountId: 'actor', serverId: 'home', actionRequestId: 'consent' };
  const project = { machineId: 'machine', directory: '/repo' };
  const subject = { kind: 'machine' as const, serverId: 'home', machineId: project.machineId };
  const matching = { actionIds: ['notifications.notify_me'], phase: 'before' as const, subject };
  const consentTrigger = { kind: 'action' as const, enabled: true,
    consentFor: { automationId: 'source', triggerId: 'source-trigger' }, consentedWorkflowRevision: 1 };
  const saved = await actions.saveActorConsent({ workflow: rootRef, workflowRevision: 1, matching, project, consentTrigger,
    decisionInput: { artifactId: 'approval', decision: 'approve', triggerConsent: { automationId: 'source', triggerId: 'source-trigger', decision: 'allow' } } }, caller);
  if (changesEndAgent) {
    expect(retained).toMatchObject({ executionRecipe: { workflow: { t: 'plain', v: {
      actorConsent: { agentSteps: expect.arrayContaining([expect.objectContaining({
        sourceKey: '$root', blockId: 'end-review', document: { text: 'Write the summary', references: [], attachments: [] },
      })]) },
    } } } });
  }
  workflowReads.length = 0;
  materializationCalls = 0;
  if (changesRole) roleInstructions = 'Send the summary';
  revisions.set(rootRef, revision);
  revisions.set(childRef, childRevision);
  if (childRevision !== 1) {
    definitions.set(childRef, WorkflowDefinitionV1Schema.parse({ ...child,
      blocks: child.blocks.map(block => changesChildActionIdentity && block.kind === 'action'
        ? { ...block, id: 'new-check' } : { ...block, name: 'Renamed child review' }),
    }));
  }
  if (addsNativeAction) {
    definitions.set(rootRef, WorkflowDefinitionV1Schema.parse({ ...root, blocks: [...root.blocks, {
      kind: 'action', id: 'write-marker', actionId: 'machines.command.run',
      input: { command: { kind: 'literal', value: 'printf edited' } },
    }] }));
  } else if (changesEndAgent) {
    definitions.set(rootRef, WorkflowDefinitionV1Schema.parse({ ...root, alwaysAtEnd: [{
      kind: 'step', id: 'end-review', document: { text: 'Send the summary', references: [], attachments: [] },
    }] }));
  } else if (revision !== saved.workflowRevision) {
    definitions.set(rootRef, WorkflowDefinitionV1Schema.parse({ ...root,
      blocks: root.blocks.map(block => ({ ...block, name: 'Renamed review' })),
    }));
  }
  const source = { ...consentTrigger.consentFor, triggerRevision: 1, workflowId: rootRef, workflowRevision: revision,
    ownerAccountId: 'author', reachesOthers: true, actionIds: matching.actionIds, phase: matching.phase,
    mode: 'wait' as const, subjectKind: subject.kind, subjectKey: automationSubjectKeyV1(subject, rootRef) };
  const port = createActionAutomationPortV1({ accountId: 'actor', seed: async () => ({ v: 1, rows: [source, {
    automationId: saved.automationId, triggerId: saved.triggerId, triggerRevision: saved.triggerRevision,
    workflowId: source.workflowId, workflowRevision: saved.workflowRevision, ownerAccountId: 'actor',
    consentFor: consentTrigger.consentFor, consentedWorkflowRevision: saved.workflowRevision,
  }] }), settle: async () => {} });
  const { resolveConsent } = createWorkflowActorConsentPortV1({ accountId: 'actor', actions, resolveProject: async () => project });
  const args = { actionId: matching.actionIds[0]!, input: {}, context: { ...caller, defaultSessionMachineId: project.machineId },
    subjects: [{ role: 'operand' as const, subject }], resolveConsent };
  const observed = createApprovalAutomaticChecksV1(await port.select(args), false).consents;
  const changedStep = addsNativeAction ? { sourceKey: '$root', blockId: 'write-marker' }
    : changesChildActionIdentity ? { sourceKey: childRef, blockId: 'new-check' }
      : changesEndAgent ? { sourceKey: '$root', blockId: 'end-review' }
        : changesRole ? { sourceKey: '$root', blockId: 'review' } : undefined;
  expect(observed).toEqual([expect.objectContaining({
    automationId: source.automationId, triggerId: source.triggerId,
    ...(changedStep ? { decision: 'pending', review: { reason: 'steps', changedSteps: [changedStep] } }
      : { decision: 'allow' }),
  })]);
  expect(workflowReads).toEqual(reads.map(ref => ref === 'child' ? childRef : rootRef));
  expect(headerReads).toEqual(hasChild && revision === saved.workflowRevision ? [[childRef]] : []);
  const needsCompare = revision !== saved.workflowRevision || childRevision !== 1 || changesRole === true;
  expect(materializationCalls).toBe(needsCompare ? 1 : 0);
  expect(reconciledRevisions).toEqual(needsCompare && !changedStep ? [revision] : []);
  if (!changedStep && needsCompare) {
    if (hasChild) {
      const stored = await readRetained();
      expect(stored?.executionRecipe).toMatchObject({ workflow: { t: 'plain', v: {
        actorConsent: { childRevisions: [{ sourceKey: childRef, bodyVersion: childRevision }] },
      } } });
    }
    expect(observed[0]?.actorConsent).toMatchObject({ consentedWorkflowRevision: revision });
    workflowReads.length = 0;
    headerReads.length = 0;
    expect(createApprovalAutomaticChecksV1(await port.select(args), false).consents).toEqual(observed);
    expect(workflowReads).toEqual([]);
    expect(headerReads).toEqual(hasChild ? [[childRef]] : []);
    expect(reconciledRevisions).toEqual([revision]);
  }
});

describe('Approval profile subject admission', () => {
  it('matches only the available admission binding, including after access is withdrawn', async () => {
    const subject = { kind: 'approvalProfile' as const, serverId: 'home', profileId: 'profile' };
    const port = createActionAutomationPortV1({ accountId: 'actor', seed: async () => ({ v: 1, rows: [{
      automationId: 'automation', triggerId: 'trigger', triggerRevision: 1, workflowId: 'workflow',
      workflowRevision: 1, ownerAccountId: 'actor', actionIds: ['actions.policy.set'], phase: 'before', mode: 'wait',
      subjectKind: subject.kind, subjectKey: automationSubjectKeyV1(subject),
    }] }), settle: async () => {} });
    const args = { actionId: 'actions.policy.set', input: {}, context: {
      serverIdentityId: 'home', approvalProfileId: 'profile', defaultSessionMachineId: 'machine',
    } };
    // A stored id survives revocation and cannot establish current profile availability.
    expect((await port.select(args)).before).toEqual([]);
    const admitted = await port.select({ ...args, context: { ...args.context, approvalProfileId: 'stored-other-profile', approvalProfile: {
      profile: { id: 'profile', name: 'Shared profile' },
      resolution: { status: 'available', requestedId: 'profile' },
    } } });
    expect(admitted.before.map(row => row.automationId)).toEqual(['automation']);
    expect((await port.select({ ...args, context: { ...args.context, approvalProfile: {
      profile: null, resolution: { status: 'missing', requestedId: 'profile' },
    } } })).before).toEqual([]);
    expect(admitted.before.map(row => row.automationId)).toEqual(['automation']);
  });
});

it.each(['plain', 'e2ee'] as const)('opens selected private definitions in their Action phase (%s)', async mode => {
  const actionId = 'notifications.notify_me';
  const restrictedSpawnActionId = 'session.spawn_new';
  const workflowId = '11111111-1111-4111-8111-111111111111';
  const rows = ['before', 'after'].map(phase => ({ automationId: 'own', triggerId: phase,
    triggerRevision: 1, workflowId, workflowRevision: 1, ownerAccountId: 'actor',
    actionIds: [actionId, restrictedSpawnActionId], phase, ...(phase === 'before' ? { mode: 'wait', onFailure: 'refuse' } : {}) }));
  let definitionReads = 0;
  let workflowReads = 0;
  const sent: unknown[] = [];
  const current: AdmittedAutomationAccountEncryptionV1 = mode === 'plain'
    ? { kind: 'available', witness: { mode, version: 1, contentKeyFingerprint: null } }
    : { kind: 'available', witness: { mode, version: 1, contentKeyFingerprint: 'current' },
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: mode,
        material: { type: 'legacy', secret: new Uint8Array(32).fill(7) } }) };
  const workflowContext = AutomationStoredWorkflowDefinitionV2Schema.parse({ workspace: { directory: '/repo' }, executionTarget: { kind: 'session' } });
  const stored: AutomationDefinitionDetail = { id: 'own', name: 'Own', description: null, enabled: true,
    targetType: null, existingSessionId: null, templateVersion: 1, workflowDefinitionId: workflowId,
    executionRecipe: AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({ v: 2, templateVersion: 1,
      workflow: current.witness.mode === 'e2ee' && 'material' in current
        ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'automation_template_payload',
          material: current.material.material, payload: workflowContext, randomBytes: length => new Uint8Array(length).fill(2) }) }
        : { t: 'plain', v: workflowContext }, triggerEvidence: null, visibleTeamId: null, managedTarget: null }),
    scopeSessionId: null, lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [],
    triggers: rows.map(row => ({ id: row.triggerId, revision: 1, enabled: true, createdAt: 1, updatedAt: 1,
      kind: 'action' as const, phase: row.phase as 'before' | 'after', actionIds: row.actionIds,
      ...(row.phase === 'before' ? { mode: 'wait' as const, onFailure: 'refuse' as const } : {}),
      triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
        ...(current.witness.mode === 'e2ee' && 'material' in current
          ? { mode: 'e2ee' as const, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: current.material.material, randomBytes: length => new Uint8Array(length).fill(2) }
          : { mode: 'plain' as const }),
        binding: { v: 1, automationId: 'own', triggerId: row.triggerId, triggerRevision: 1, triggerKind: 'action' },
        definition: { kind: 'action', phase: row.phase, actionIds: row.actionIds,
          ...(row.phase === 'before' ? { mode: 'wait', onFailure: 'refuse' } : {}),
          filter: { v: 1, all: [{ op: 'eq', field: row.phase === 'before' ? '/phase' : '/outcome',
            value: row.phase === 'before' ? 'after' : 'failed' }] } },
      })) })) };
  const unexpectedWrite = async (): Promise<never> => { throw new Error('Matching performs no write'); };
  let retainedRow: AutomationDefinitionDetail | null = stored;
  let liveEncryptionReads = 0;
  let disclosureEncryption = current;
  const actions = createAccountWorkflowTriggerActions({
    resolveEncryption: async () => { liveEncryptionReads++; return disclosureEncryption; },
    resolveReadEncryption: async () => current,
    randomBytes: length => new Uint8Array(length).fill(1), newId: () => 'unused',
    resolveWorkflow: async () => { workflowReads++; return { definition: WorkflowDefinitionV1Schema.parse({ version: 1,
      blocks: [{ kind: 'action', id: 'notice', actionId, input: { message: { kind: 'literal', value: 'Notice' } } }] }) }; },
    automations: { get: async () => { definitionReads++; return retainedRow; },
      list: async () => ({ automations: [], nextCursor: null }), listDetails: async () => ({ automations: [], nextCursor: null }),
      create: unexpectedWrite, reconcile: unexpectedWrite, delete: unexpectedWrite } });
  const checks = createWorkflowActorConsentPortV1({ accountId: 'actor',
    resolveProject: async () => ({ machineId: 'machine', directory: '/repo' }),
    actions,
  });
  const http = createActionAutomationHttpPortV1({ accountId: 'actor', request: async (_path, request) => {
    if (request.method === 'GET') return { v: 1, rows };
    sent.push(request.body);
    return { results: [] };
  } });
  const context = { actionRequestId: 'original-request', defaultSessionMachineId: 'machine' };
  const empty = await http.select({ actionId: 'account.name.set', input: {}, context, prepareMatching: checks.prepareMatching });
  await createActionAutomationInvocationV1({ actionId: 'account.name.set', context, selection: empty, port: http }).settle({ ok: true });
  expect(definitionReads).toBe(0);
  expect(sent).toEqual([]);
  const selection = await http.select({ actionId, input: {}, context, prepareMatching: checks.prepareMatching });
  expect(workflowReads).toBe(0);
  expect(definitionReads).toBe(1);
  const invocation = createActionAutomationInvocationV1({ actionId, context, selection, port: http });
  const approval = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
    createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId, actionArgs: { message: 'Approved notice' },
    approval: { flow: 'deferred', result: 'required' }, summary: 'Send a notice',
    executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
      accountId: 'actor', serverId: 'home', machineId: 'machine', actionId, requestId: 'original-request' },
    automaticChecks: { ...createApprovalAutomaticChecksV1(selection, true),
      humanDecision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user', decidingAccountId: 'actor' } },
  });
  const continuationContext = { ...context, actionAutomationAdmission: invocation };
  const continuation = createAutomaticApprovalContinuation({ actionAutomations: http }, async () => null);
  const admitted = await continuation.admit('approval', approval, continuationContext);
  const notices = [{ code: 'action_automation_skipped', reason: 'conditionNotMatched', automationId: 'own', triggerId: 'before', workflowId }];
  expect(admitted).toMatchObject({ status: 'open', automaticChecks: { phase: 'checking', runs: [], notices } });
  if (!('v' in admitted)) throw new Error('Expected the nonmatching wait check to settle without a Run');
  expect(await continuation.resume('approval', admitted, continuationContext)).toMatchObject({ kind: 'approved',
    request: { status: 'approved', automaticChecks: { phase: 'passed', runs: [], notices } } });
  expect(sent).toEqual([]);
  const restrictedInvocation = createActionAutomationInvocationV1({
    actionId: restrictedSpawnActionId, context, selection, port: http,
  });
  expect(await readRestrictedSpawnBeforeActionSelectionV1({ ...context, actionAutomationAdmission: restrictedInvocation }))
    .toEqual([]);
  // Rules nobody could read don't stop a start; a rule that is known but can't be matched does.
  const unread = createActionAutomationInvocationV1({ actionId: restrictedSpawnActionId, context,
    selection: { ...selection, status: 'unavailable', before: [], after: [], privateMatching: undefined }, port: http });
  expect(await readRestrictedSpawnBeforeActionSelectionV1({ ...context, actionAutomationAdmission: unread })).toEqual([]);
  const unavailable = createActionAutomationInvocationV1({
    actionId: restrictedSpawnActionId, context, selection: { ...selection, privateMatching: undefined }, port: http,
  });
  expect(await readRestrictedSpawnBeforeActionSelectionV1({ ...context, actionAutomationAdmission: unavailable }))
    .toBeUndefined();
  expect(sent).toEqual([]);
  const restored = restoreApprovalAutomaticContextV1({ automaticChecks: createApprovalAutomaticChecksV1(selection, false) },
    actionId, { ...context, actionAutomationAdmission: invocation }, { ...http, prepareMatching: checks.prepareMatching });
  expect(await restored.actionAutomationAdmission!.settle({ ok: true })).toEqual({ ok: true });
  expect(sent).toEqual([]);
  expect(definitionReads).toBe(2);
  retainedRow = { ...stored, triggers: [...stored.triggers, { ...stored.triggers[0]!, id: 'unrelated',
    triggerDefinitionEnvelope: 'unavailable unrelated private content' }] };
  http.apply({ automationId: 'own', rows: [selection.after[0]!] });
  const afterContext = { actionRequestId: 'after-only-request', defaultSessionMachineId: 'machine' };
  const afterOnly = await http.select({ actionId, input: {}, context: afterContext, prepareMatching: checks.prepareMatching });
  expect(afterOnly.before).toEqual([]);
  expect(definitionReads).toBe(2);
  const afterInvocation = createActionAutomationInvocationV1({ actionId, context: afterContext, selection: afterOnly, port: http });
  const failure = { ok: false as const, errorCode: 'target_unavailable', error: 'unavailable' };
  expect(await afterInvocation.settle(failure)).toEqual(failure);
  expect(definitionReads).toBe(2);
  expect(sent).toEqual([]);
  expect(workflowReads).toBe(0);

  const replayPort = { ...http, prepareMatching: checks.prepareMatching };
  const restoredAfterOnly = restoreApprovalAutomaticContextV1(
    { automaticChecks: createApprovalAutomaticChecksV1(afterOnly, false) },
    actionId, { ...afterContext, actionRequestId: 'restored-after-only' }, replayPort);
  expect(await restoredAfterOnly.actionAutomationAdmission!.settle(failure)).toEqual(failure);
  expect(definitionReads).toBe(2);
  const continuationAfterRemoval = createAutomaticApprovalContinuation({ actionAutomations: replayPort }, async () => null);
  for (const [row, reason] of [[{ ...stored, triggers: [] }, 'triggerNotFound'], [null, 'automationNotFound']] as const) {
    retainedRow = row;
    const replayContext = restoreApprovalAutomaticContextV1(approval, actionId, context, replayPort);
    expect(await continuationAfterRemoval.admit('approval', approval, replayContext)).toMatchObject({
      status: 'failed', automaticChecks: { phase: 'refused', runs: [], selected: [{ triggerId: 'before' }, { triggerId: 'after' }] },
      execution: { ok: false, effectAttempted: false, errorCode: 'target_unavailable',
        details: { kind: 'automatic_check_start_refusal', automationId: 'own', triggerId: 'before', reason } },
    });
  }
  expect(sent).toEqual([]);

  retainedRow = stored;
  const readsBeforeIndexedInvocation = definitionReads;
  const encryptionReadsBeforeIndexedInvocation = liveEncryptionReads;
  const afterReference = rows.find(row => row.phase === 'after')!;
  const afterTrigger = stored.triggers.find(trigger => trigger.id === afterReference.triggerId);
  if (!afterTrigger || afterTrigger.kind !== 'action' || 'consentFor' in afterTrigger) throw new Error('Expected own After trigger');
  http.apply({ automationId: 'own', rows: [{ ...afterReference,
    ownDefinitionEnvelope: JSON.parse(afterTrigger.triggerDefinitionEnvelope!) }] });
  const indexedContext = { actionRequestId: 'indexed-request', defaultSessionMachineId: 'machine' };
  const indexed = await http.select({ actionId, input: {}, context: indexedContext, prepareMatching: checks.prepareMatching });
  const indexedInvocation = createActionAutomationInvocationV1({ actionId, context: indexedContext, selection: indexed, port: http });
  expect(liveEncryptionReads).toBe(encryptionReadsBeforeIndexedInvocation);
  await indexedInvocation.settle({ ok: true });
  // The encrypted After predicate matches a failure, so this success opens it without dispatching.
  expect(sent).toEqual([]);
  expect(definitionReads - readsBeforeIndexedInvocation).toBe(0);
  expect(liveEncryptionReads - encryptionReadsBeforeIndexedInvocation).toBe(1);

  if (current.witness.mode === 'e2ee' && 'material' in current) {
    const rotatedContext = { ...indexedContext, actionRequestId: 'rotated-after-key' };
    const selection = await http.select({ actionId, input: {}, context: rotatedContext, prepareMatching: checks.prepareMatching });
    disclosureEncryption = { ...current, witness: { ...current.witness, contentKeyFingerprint: 'rotated' },
      material: createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
        material: { type: 'legacy', secret: new Uint8Array(32).fill(8) } }) };
    const invocation = createActionAutomationInvocationV1({ actionId, context: rotatedContext, selection, port: http });
    expect(await invocation.settle({ ok: true })).toMatchObject({
      ok: true, automationNotices: [expect.objectContaining({ reason: 'content_unavailable', triggerId: 'after' })],
    });
    expect(sent).toEqual([]);
  }
});

it.each([true, false])('admits shared Action checks for the actor through Workflow content (filtered=%s)', async filtered => {
  const subject = { kind: 'machine' as const, serverId: 'home', machineId: 'subject-machine' };
  const definition = { kind: 'action' as const, phase: 'after' as const, actionIds: ['notifications.notify_me'],
    ...(filtered ? { filter: { v: 1 as const, all: [{ field: '/outcome', op: 'eq' as const, value: 'failed' }] } } : {}) };
  const source = { automationId: 'source', triggerId: 'shared', triggerRevision: 1, workflowId: 'workflow',
    workflowRevision: 1, ownerAccountId: 'author', actionIds: ['notifications.notify_me'], phase: 'after' as const,
    reachesOthers: true, subjectKind: subject.kind, subjectKey: automationSubjectKeyV1(subject, 'workflow'),
    sharedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, automationId: 'source', triggerId: 'shared', triggerRevision: 1, triggerKind: 'action' }, definition }) };
  const actor = { ...source, automationId: 'actor-consent', triggerId: 'consent', ownerAccountId: 'actor',
    consentFor: { automationId: source.automationId, triggerId: source.triggerId }, consentedWorkflowRevision: 1 };
  let reads = 0;
  let workflowContentReads = 0;
  const sent: unknown[] = [];
  const unexpectedWrite = async (): Promise<never> => { throw new Error('No write'); };
  const actions = createAccountWorkflowTriggerActions({
    resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
    randomBytes: length => new Uint8Array(length).fill(1), newId: () => 'unused',
    resolveWorkflow: async () => { throw new Error('No Workflow projection'); },
    resolveWorkflowContent: async () => {
      workflowContentReads++;
      return { revision: { headerVersion: 1, bodyVersion: 1 }, openAssociatedContent: async content => {
        if (content.t !== 'plain') throw new Error('Expected plain Workflow content');
        return content.v;
      }, sealAssociatedContent: async value => ({ t: 'plain', v: value }) };
    },
    automations: { get: async () => { reads++; throw new Error('No source Account read'); },
      list: async () => ({ automations: [], nextCursor: null }), listDetails: async () => ({ automations: [], nextCursor: null }),
      create: unexpectedWrite, reconcile: unexpectedWrite, delete: unexpectedWrite },
  });
  const checks = createWorkflowActorConsentPortV1({ accountId: 'actor', resolveProject: async () => ({ machineId: 'machine', directory: '/repo' }),
    actions });
  const http = createActionAutomationHttpPortV1({ accountId: 'actor', request: async (_path, request) => {
    if (request.method === 'GET') return { v: 1, rows: [source] };
    sent.push(request.body);
    return { results: [] };
  } });
  const context = { actionRequestId: 'shared-request', defaultSessionMachineId: 'machine' };
  const selection = await http.select({ actionId: source.actionIds[0]!, input: {}, context,
    subjects: [{ role: 'operand', subject }], prepareMatching: checks.prepareMatching });
  const current = { ...selection, after: selection.after.map(row => ({ ...row, consent: { status: 'current' as const, row: actor } })) };
  expect(current.after).toHaveLength(1);
  expect(workflowContentReads).toBe(0);
  const invocation = createActionAutomationInvocationV1({ actionId: source.actionIds[0]!, selection: current, context, port: http });
  expect(await invocation.settle({ ok: true })).toEqual({ ok: true });
  expect(sent).toHaveLength(filtered ? 0 : 1);
  if (!filtered) expect(sent[0]).toMatchObject({
    triggers: [{ automationId: 'actor-consent', triggerId: 'consent', triggerRevision: 1 }], evidence: { outcome: 'succeeded' },
  });
  const failed = createActionAutomationInvocationV1({ actionId: source.actionIds[0]!, selection: current,
    context: { ...context, actionRequestId: 'failed-shared-request' }, port: http });
  await failed.settle({ ok: false, errorCode: 'target_unavailable', error: 'unavailable' });
  expect(sent).toHaveLength(filtered ? 0 : 1);
  expect(reads).toBe(0);
  expect(workflowContentReads).toBe(1);
});

it('keeps Action selection work proportional to matching subjects across many unrelated scopes', async () => {
  const actionId = 'machines.command.run';
  const targetSubject = { kind: 'machine' as const, serverId: 'home', machineId: 'machine-match' };
  const rows: Record<string, unknown>[] = [];
  let unrelatedReadsAfterIndex = 0;
  let countReads = false;
  const instrumentUnrelatedRow = <T extends Record<string, unknown>>(row: T): T => {
    const tracked: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(row)) {
      if (key === 'subjectKey' || key === 'phase' || key === 'reachesOthers' || key === 'workflowId') {
        Object.defineProperty(tracked, key, {
          enumerable: true,
          get() {
            if (countReads) unrelatedReadsAfterIndex += 1;
            return value;
          },
        });
      } else {
        tracked[key] = value;
      }
    }
    return tracked as T;
  };

  for (let index = 0; index < 200; index += 1) {
    const unrelatedMachine = { kind: 'machine' as const, serverId: 'home', machineId: `machine-${index}` };
    const unrelatedEnv = { kind: 'environment' as const, serverId: 'home', environmentId: `env-${index}` };
    rows.push(instrumentUnrelatedRow({
      automationId: `own-machine-${index}`, triggerId: `own-machine-trig-${index}`, triggerRevision: 1,
      workflowId: `wf-own-${index}`, workflowRevision: 1, ownerAccountId: 'actor',
      actionIds: [actionId], phase: 'before', mode: 'wait', onFailure: 'refuse',
      subjectKind: unrelatedMachine.kind, subjectKey: automationSubjectKeyV1(unrelatedMachine),
    }));
    rows.push(instrumentUnrelatedRow({
      automationId: `own-env-${index}`, triggerId: `own-env-trig-${index}`, triggerRevision: 1,
      workflowId: `wf-env-${index}`, workflowRevision: 1, ownerAccountId: 'actor',
      actionIds: [actionId], phase: 'before', mode: 'wait', onFailure: 'refuse',
      subjectKind: unrelatedEnv.kind, subjectKey: automationSubjectKeyV1(unrelatedEnv),
    }));
    rows.push(instrumentUnrelatedRow({
      automationId: `shared-machine-${index}`, triggerId: `shared-machine-trig-${index}`, triggerRevision: 1,
      workflowId: 'shared-wf-1', workflowRevision: 1, ownerAccountId: 'author', reachesOthers: true, sharedDefinitionEnvelope: { t: 'plain' as const, v: null },
      actionIds: [actionId], phase: 'before', mode: 'wait', onFailure: 'refuse',
      subjectKind: unrelatedMachine.kind, subjectKey: automationSubjectKeyV1(unrelatedMachine, 'shared-wf-1'),
    }));
    rows.push(instrumentUnrelatedRow({
      automationId: `shared-env-${index}`, triggerId: `shared-env-trig-${index}`, triggerRevision: 1,
      workflowId: 'shared-wf-env', workflowRevision: 1, ownerAccountId: 'author', reachesOthers: true, sharedDefinitionEnvelope: { t: 'plain' as const, v: null },
      actionIds: [actionId], phase: 'before', mode: 'wait', onFailure: 'refuse',
      subjectKind: unrelatedEnv.kind, subjectKey: automationSubjectKeyV1(unrelatedEnv, 'shared-wf-env'),
    }));
  }

  const ownMatch = {
    automationId: 'own-match', triggerId: 'own-match-trig', triggerRevision: 1,
    workflowId: 'wf-match', workflowRevision: 1, ownerAccountId: 'actor',
    actionIds: [actionId], phase: 'before' as const, mode: 'wait' as const, onFailure: 'refuse' as const,
    subjectKind: targetSubject.kind, subjectKey: automationSubjectKeyV1(targetSubject),
  };
  const ownUnscoped = {
    automationId: 'own-unscoped', triggerId: 'own-unscoped-trig', triggerRevision: 1,
    workflowId: 'wf-unscoped', workflowRevision: 1, ownerAccountId: 'actor',
    actionIds: [actionId], phase: 'after' as const,
  };
  const sharedMatch = {
    automationId: 'shared-match', triggerId: 'shared-match-trig', triggerRevision: 1,
    workflowId: 'shared-wf-1', workflowRevision: 1, ownerAccountId: 'author', reachesOthers: true, sharedDefinitionEnvelope: { t: 'plain' as const, v: null },
    actionIds: [actionId], phase: 'before' as const, mode: 'wait' as const, onFailure: 'refuse' as const,
    subjectKind: targetSubject.kind, subjectKey: automationSubjectKeyV1(targetSubject, 'shared-wf-1'),
  };
  const sharedWithoutReach = {
    automationId: 'shared-no-reach', triggerId: 'shared-no-reach-trig', triggerRevision: 1,
    workflowId: 'shared-wf-1', workflowRevision: 1, ownerAccountId: 'author', reachesOthers: false,
    actionIds: [actionId], phase: 'before' as const, mode: 'wait' as const, onFailure: 'refuse' as const,
    subjectKind: targetSubject.kind, subjectKey: automationSubjectKeyV1(targetSubject, 'shared-wf-1'),
  };

  const port = createActionAutomationPortV1({ accountId: 'actor', seed: async () => ({ v: 1, rows: [] }), settle: async () => {} });
  // Prime index via seed, then apply rows directly so instrumentation measures post-index select/hasAfterActions work.
  expect(await port.select({ actionId, input: {}, context: {} })).toMatchObject({ status: 'ready', before: [], after: [] });
  for (const row of [...rows, ownMatch, ownUnscoped, sharedMatch, sharedWithoutReach]) {
    port.apply({ automationId: String(row.automationId), rows: [row as never] });
  }

  const digestSpy = vi.spyOn(canonicalDigest, 'computeCanonicalDomainSeparatedDigest');
  countReads = true;
  try {
    const selection = await port.select({
      actionId,
      input: {},
      subjects: [{ role: 'operand', subject: targetSubject }],
      context: { defaultSessionMachineId: targetSubject.machineId },
    });
    expect(selection.before.map(row => row.automationId).sort()).toEqual(['own-match', 'shared-match']);
    expect(selection.after.map(row => row.automationId)).toEqual(['own-unscoped']);
    expect(await port.hasAfterActions?.([actionId])).toBe(true);
    expect(unrelatedReadsAfterIndex).toBe(0);
    // 1 local digest for targetSubject + 1 shared digest for shared-wf-1 (unrelated envs & 800 rows are untouched).
    expect(digestSpy.mock.calls.length).toBeLessThanOrEqual(4);
  } finally {
    countReads = false;
    digestSpy.mockRestore();
  }
});

it('answers whether a Before trigger applies to an Action until the trigger is turned off', async () => {
  const actionId = 'session.spawn_new';
  const row = { automationId: 'own', triggerId: 'check', triggerRevision: 1, workflowId: 'workflow', workflowRevision: 1,
    ownerAccountId: 'actor', actionIds: [actionId], phase: 'before' as const, mode: 'wait' as const, onFailure: 'refuse' as const };
  const port = createActionAutomationPortV1({ accountId: 'actor', settle: async () => {}, seed: async () => ({ v: 1, rows: [row,
    { ...row, triggerId: 'after', actionIds: ['session.stop'], phase: 'after', mode: undefined, onFailure: undefined }] }) });
  expect(await port.hasBeforeActions([actionId])).toBe(true);
  expect(await port.hasBeforeActions(['session.stop'])).toBe(false);
  port.apply({ automationId: 'own', rows: [] });
  expect(await port.hasBeforeActions([actionId])).toBe(false);
});

it.each(['apply', 'subscription'] as const)('reads the content of a shared check itself when a push (%s) only names the change', async route => {
  const actionId = 'notifications.notify_me';
  const subject = { kind: 'machine' as const, serverId: 'home', machineId: 'subject-machine' };
  const row = { automationId: 'shared', triggerId: 'trigger', triggerRevision: 1, workflowId: 'workflow', workflowRevision: 1,
    ownerAccountId: 'author', actionIds: [actionId], phase: 'after' as const, reachesOthers: true, subjectKind: subject.kind,
    subjectKey: automationSubjectKeyV1(subject, 'workflow') };
  const content = (value: string) => ({ t: 'plain' as const, v: value });
  const selections: unknown[] = [];
  let push: ((change: { automationId: string; rows: readonly (typeof row)[] }) => void) | undefined;
  const port = createActionAutomationPortV1({
    accountId: 'actor',
    seed: async () => ({ v: 1, rows: [{ ...row, sharedDefinitionEnvelope: content('first') }] }),
    refresh: async selection => {
      selections.push(selection);
      return { v: 1, rows: [{ ...row, triggerRevision: 2, sharedDefinitionEnvelope: content('second') }] };
    },
    subscribe: apply => { push = apply; return () => {}; },
    settle: async () => {},
  });
  const read = async () => (await port.select({ actionId, input: {}, context: { defaultSessionMachineId: 'machine' },
    subjects: [{ role: 'context' as const, subject }] })).after;
  expect(await read()).toMatchObject([{ triggerRevision: 1, sharedDefinitionEnvelope: content('first') }]);

  (route === 'apply' ? port.apply : push!)({ automationId: 'shared', rows: [{ ...row, triggerRevision: 2 }] });
  expect(await read()).toMatchObject([{ triggerRevision: 2, sharedDefinitionEnvelope: content('second') }]);
  await read();
  expect(selections).toEqual([{ automationIds: ['shared'], workflowDefinitionIds: [] }]);
});

it('keeps selected refresh work proportional to matching automations and affected Account only', async () => {
  const actionId = 'machines.command.run';
  let unrelatedWorkflowIdReads = 0;
  let measureReads = false;
  const mkRow = (automationId: string, workflowId: string, tracked = false) => {
    const row = {
      automationId, triggerId: `${automationId}-trig`, triggerRevision: 1,
      workflowId, workflowRevision: 1, ownerAccountId: 'actor',
      actionIds: [actionId], phase: 'after' as const,
    };
    if (!tracked) return row;
    const wrapped = { ...row };
    Object.defineProperty(wrapped, 'workflowId', {
      enumerable: true,
      get() {
        if (measureReads) unrelatedWorkflowIdReads += 1;
        return workflowId;
      },
    });
    return wrapped;
  };

  let refreshCount = 0;
  let returnedRows: unknown[] = [];
  const port = createActionAutomationPortV1({
    accountId: 'actor',
    seed: async () => ({ v: 1, rows: [] }),
    refresh: async selection => {
      refreshCount += 1;
      expect(selection).toEqual({ automationIds: ['target-auto'], workflowDefinitionIds: ['target-wf'] });
      return { v: 1, rows: returnedRows };
    },
    settle: async () => {},
  });
  const otherRefreshes: string[] = [];
  const otherPorts = Array.from({ length: 12 }, (_, index) => createActionAutomationPortV1({
    accountId: `other-${index}`,
    seed: async () => ({ v: 1, rows: [mkRow(`other-auto-${index}`, 'target-wf')] }),
    refresh: async () => {
      otherRefreshes.push(`other-${index}`);
      return { v: 1, rows: [] };
    },
    settle: async () => {},
  }));

  await port.select({ actionId, input: {}, context: {} });
  for (const other of otherPorts) await other.select({ actionId, input: {}, context: {} });

  for (let index = 0; index < 200; index += 1) {
    port.apply({ automationId: `unrelated-${index}`, rows: [mkRow(`unrelated-${index}`, `unrelated-wf-${index}`, true)] });
  }
  const targetAuto = mkRow('target-auto', 'wf-direct');
  const targetWfAuto = mkRow('target-wf-auto', 'target-wf');
  port.apply({ automationId: targetAuto.automationId, rows: [targetAuto] });
  port.apply({ automationId: targetWfAuto.automationId, rows: [targetWfAuto] });

  returnedRows = [{ ...targetAuto, triggerRevision: 2 }];
  measureReads = true;
  try {
    await port.refreshChanges([
      { kind: 'automation', entityId: 'target-auto' },
      { kind: 'artifact', entityId: 'target-wf', hint: { artifactKinds: ['automation-workflow-definition'] } },
    ]);
  } finally {
    measureReads = false;
  }

  expect(refreshCount).toBe(1);
  expect(otherRefreshes).toEqual([]);
  expect(unrelatedWorkflowIdReads).toBe(0);
  const afterRefresh = await port.select({ actionId, input: {}, context: {} });
  const matchingIds = afterRefresh.after.map(row => `${row.automationId}:${row.triggerRevision}`);
  expect(matchingIds).toContain('target-auto:2');
  expect(matchingIds).not.toContain('target-wf-auto:1');
  expect(matchingIds.filter(id => id.startsWith('unrelated-'))).toHaveLength(200);
});

it('W3B-08: skips readHomeFeatures on steady-state ready actions and reconciles targeted invalidate without wiping buckets or subscriptions', async () => {
  const actionId = 'machines.command.run';
  const rowA = {
    automationId: 'auto-a', triggerId: 'trig-a', triggerRevision: 1,
    workflowId: 'wf-a', workflowRevision: 1, ownerAccountId: 'actor',
    actionIds: [actionId], phase: 'after' as const,
  };
  const rowB = {
    automationId: 'auto-b', triggerId: 'trig-b', triggerRevision: 1,
    workflowId: 'wf-b', workflowRevision: 1, ownerAccountId: 'actor',
    actionIds: [actionId], phase: 'after' as const,
  };
  let featureReads = 0;
  let seedCalls = 0;
  let refreshCalls = 0;
  let subscribeCalls = 0;
  let unsubscribeCalls = 0;
  let triggerInvalidate: ((selection?: { automationIds?: readonly string[]; workflowDefinitionIds?: readonly string[] }) => void) | undefined;

  const port = createActionAutomationPortV1({
    accountId: 'actor',
    readHomeFeatures: async () => {
      featureReads += 1;
      return { features: { workflows: { enabled: true } } };
    },
    seed: async () => {
      seedCalls += 1;
      return { v: 1, rows: [rowA, rowB] };
    },
    refresh: async (selection) => {
      refreshCalls += 1;
      expect(selection).toEqual({ automationIds: ['auto-a'], workflowDefinitionIds: [] });
      return { v: 1, rows: [{ ...rowA, triggerRevision: 2 }] };
    },
    subscribe: (_apply, invalidate) => {
      subscribeCalls += 1;
      triggerInvalidate = invalidate as typeof triggerInvalidate;
      return () => {
        unsubscribeCalls += 1;
      };
    },
    settle: async () => {},
  });

  const args = { actionId, input: {}, context: { defaultSessionMachineId: 'machine-1' } };
  // Initial seed reads features & seeds once; 10 subsequent ready calls must NOT re-poll readHomeFeatures.
  await port.select(args);
  for (let i = 0; i < 10; i += 1) {
    const selected = await port.select(args);
    expect(selected.after.map(r => `${r.automationId}:${r.triggerRevision}`)).toEqual(['auto-a:1', 'auto-b:1']);
  }
  expect(featureReads).toBe(1);
  expect(seedCalls).toBe(1);
  expect(subscribeCalls).toBe(1);

  // Targeted secondary-Home invalidation reconciles auto-a only without wiping auto-b, seed(), or unsubscribe().
  triggerInvalidate?.({ automationIds: ['auto-a'], workflowDefinitionIds: [] });
  const afterTargeted = await port.select(args);
  expect(afterTargeted.after.map(r => `${r.automationId}:${r.triggerRevision}`).sort()).toEqual(['auto-a:2', 'auto-b:1']);
  expect(refreshCalls).toBe(1);
  expect(seedCalls).toBe(1);
  expect(unsubscribeCalls).toBe(0);

  // Full secondary-Home invalidation (no selection) reconciles without dropping subscription.
  triggerInvalidate?.();
  await port.select(args);
  expect(seedCalls).toBe(2);
  expect(unsubscribeCalls).toBe(0);
});

it('pre-warms the index via warm(), coalesces concurrent select(), and skips seeding when workflows are disabled', async () => {
  let seedCalls = 0;
  let featureReads = 0;
  let releaseSeed: (() => void) | undefined;
  const row = {
    automationId: 'auto-warm', triggerId: 'tr-warm', triggerRevision: 1,
    workflowId: 'wf-warm', workflowRevision: 1, ownerAccountId: 'alice',
    actionIds: ['session.message.send'], phase: 'after' as const,
  };
  const port = createActionAutomationPortV1({
    accountId: 'alice',
    readHomeFeatures: async () => {
      featureReads += 1;
      return { features: { workflows: { enabled: true } } };
    },
    seed: async () => {
      seedCalls += 1;
      await new Promise<void>(resolve => { releaseSeed = resolve; });
      return { v: 1, rows: [row] };
    },
    settle: async () => {},
  });

  const args = { actionId: 'session.message.send', input: {}, context: { defaultSessionMachineId: 'machine-1' } };
  const warmPromise = port.warm();
  await Promise.resolve();
  const concurrentSelect = port.select(args);
  await Promise.resolve();
  releaseSeed?.();
  await warmPromise;
  const first = await concurrentSelect;
  expect(first.after.map(r => r.automationId)).toEqual(['auto-warm']);
  expect(seedCalls).toBe(1);
  expect(featureReads).toBe(1);

  // Subsequent select hits the already-warm index with zero additional seed or feature reads.
  const second = await port.select(args);
  expect(second.after.map(r => r.automationId)).toEqual(['auto-warm']);
  expect(seedCalls).toBe(1);
  expect(featureReads).toBe(1);

  // Disabled workflows skips seeding on warm() completely.
  let disabledSeeds = 0;
  const disabledPort = createActionAutomationPortV1({
    accountId: 'alice',
    readHomeFeatures: async () => ({ features: { workflows: { enabled: false } } }),
    seed: async () => {
      disabledSeeds += 1;
      return { v: 1, rows: [] };
    },
    settle: async () => {},
  });
  await disabledPort.warm();
  expect(disabledSeeds).toBe(0);
});

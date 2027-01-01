import { installationKeyPairFixture } from '../machines/identity/installationRecipientV1.testkit.js';
import { signExternalActionApprovalInputV1, verifyExternalActionApprovalInputV1 } from './externalActionMachineSignature.js';
import { PASSWORD_ENVELOPE_WRITER_PROFILE_V1 } from '../auth/accountPasswordCredential.js';
import { ActionIdSchema } from './actionIds.js';
import { createScmCapabilities, ScmWorkingSnapshotSchema } from '../scm/index.js';
import { createActionExecuteFailureError } from './actionExecutionResult.js';
import { createDeploymentEnvironmentHeaderV1 } from '../testing/deploymentHeaderFixturesV1.js';
import { describe, expect, it, vi } from 'vitest';
import { isDeepStrictEqual } from 'node:util';

import { APPROVAL_REQUESTER_NOT_ASKABLE_MESSAGE_V1, ApprovalRequestSchema, ApprovalRequestPublicSettlementSchema, ApprovalRequestV1Schema, ApprovalRequestV2Schema, StoredApprovalRequestSchema, type ApprovalRequest, type ApprovalRequestV1, type ApprovalRequestV2 } from '../approvals/approvalRequestV1.js';
import { resolveApprovalExecutor } from '../approvals/resolveApprovalExecutor.js';
import { TargetActionApprovalRequestV1Schema } from '../approvals/targetActionApprovalRequestV1.js';
import { readLiveCliApprovalOriginScope } from '../approvals/liveCliOrigin.js';
import { buildUiActionDispatchRequestV1, UiActionDispatchRequestV1Schema } from './clientDispatchV1.js';
import { getActionSpec } from './actionSpecs.js';
import { buildApprovalExecutionOriginV1, createActionExecutor, type ActionExecutorDeps, type ActionExecutorContext } from './actionExecutor.js';
import { resolveApprovalExecutionOriginV1 } from './executor/approvalOrigins.js';
import { computeExternalActionRequestEnvelopeDigestV1 } from './externalActionExecutionAuthorization.js';
import { ExternalActionExecutionAuthorizationV1Schema, projectDeploymentPreparationAdmissionV1, type ExternalActionExecutionAuthorizationV1 } from './externalActionApi.js';
import { isApprovalRequiredByActionsSettings, requiresAgentEgressRedaction } from './actionApprovalPolicy.js';
import { projectApprovalRequestForPublicRead, resolveApprovalRequestApproveAdmission } from './actionApprovalPresentation.js';
import { readApprovalExecutionFailure } from '../approvals/approvalExecutionFailure.js';
import { isApprovalPersonReviewedV1 } from '../approvals/approvalAutomaticChecks.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';
import { API_TOKEN_FULL_GRANT_V1 } from '../auth/apiTokenGrant.js';
import { createWorkflowActorConsentPortV1, createWorkflowTriggerActions } from './executor/workflowTriggerActions.js';
import { createWorkflowDefinitionActions } from './executor/workflowDefinitions.js';
import { createWorkflowActionExecutor } from './executor/workflowAccountActions.js';
import { AutomationDefinitionDetailSchema, AutomationDefinitionReconcileRequestSchema, type AutomationDefinitionDetail } from '../automations/automationApiV3.js';
import { WorkflowDefinitionV1Schema } from '../workflows/workflowV1.js';
import { createPluginInstallationReviewFixture } from '../testing/pluginInstallationReviewFixture.js';
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '../automations/automationWorkflowRecipeV2.js';
import { resolveWorkflowDefinitionRefV1 } from '../workflows/workflowDefinitionResolverV1.js';
import { decideApprovalRequestTransition, resolveApprovalRequestExecutionInput } from '../approvals/approvalRequestTransition.js';
import { assertApprovalRequestCreationBinding, deriveManagedStartApprovalRequestIdV1 } from '../approvals/creation.js';
import { approvalArtifactBodyMatchesHeaderV1, buildApprovalRequestArtifactHeaderV1 } from '../approvals/approvalArtifactHeaderV1.js';
import { readApprovalArtifactSubjectIndexedKindV1 } from '../approvals/approvalArtifactKindV1.js';
import { createWorkBoardArtifactBoundary } from '../boards/workBoardArtifactV1.testkit.js';
import { createWidgetDefinitionArtifactPortV1 } from '../widgets/widgetDefinitionArtifactV1.js';
import { createBlockingApprovalCoordinator } from './blockingApprovalCoordinator.js';
import { computeActionInputApprovalDigestV1 } from './decisionAuthority.js';
import { AccountRecipientKeyUnavailableError } from '../teams/resourceRecipientKeyPreparationV1.js';
import { MachineServiceLogsResourceContinuationV1Schema } from '../daemon/machineServiceLogsResource.js';
import { RPC_METHODS } from '../rpc/methods.js';
import { createDeploymentApprovalScopeResolverV1 } from '../deployments/deploymentApprovalScopeV1.js';
import { DeploymentEnvironmentGetResultV1Schema } from '../deployments/deploymentActionsV1.js';
import { mapApprovalCreatedBySurface } from './executor/approvalPreparation.js';

import { createActionAutomationHttpPortV1, createActionAutomationPortV1 } from './executor/actionAutomationAdmission.js';
import { automationSubjectKeyV1 } from '../automations/automationSubjectV1.js';
import { createEmptyActionAutomationPortV1 } from './executor/actionAutomationAdmission.testkit.js';
import { createApprovalAutomaticChecksV1 } from './executor/automaticApprovalContinuation.js';
import { revokeMachineWithProviderCleanup } from '../machines/account/revokeWithProviderCleanup.js';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } from '../providers/connections/connectionRowsV1.js';

const defaultActionsSettings = ActionsSettingsV1Schema.parse({ v: 1 });

it.each([
  { surface: 'ui', actionCaller: { kind: 'host' }, actionRequestId: undefined },
  { surface: 'ui', actionCaller: { kind: 'host' }, actionRequestId: 'native-allow-request' },
  { surface: 'cli', actionCaller: undefined, actionRequestId: undefined },
] as const)('admits a native $surface shared-check Allow (caller request id: $actionRequestId)', async caller => {
  const humanApprovalRequired = caller.surface === 'ui';
  const selected = { automationId: 'shared-check', triggerId: 'shared-trigger', triggerRevision: 1,
    workflowId: '11111111-1111-4111-8111-111111111111', workflowRevision: 1, ownerAccountId: 'author',
    actionIds: ['notifications.notify_me'], phase: 'before', mode: 'wait' };
  let stored = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
    createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId: 'notifications.notify_me',
    actionArgs: { message: 'Deploy ready' }, approval: { flow: 'deferred', result: 'required' }, summary: 'Notify.',
    executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli', caller: { kind: 'host' },
      serverId: 'home', serverIdentityId: 'home', accountId: 'actor', machineId: 'machine',
      target: { kind: 'machine', machineId: 'machine', project: { machineId: 'machine', directory: '/repo' } },
      actionId: 'notifications.notify_me', requestId: 'original-request' },
    automaticChecks: { phase: 'consent', humanApprovalRequired, selectionStatus: 'ready', subjects: [],
      selected: [selected], consents: [{ automationId: selected.automationId, triggerId: selected.triggerId,
        decision: 'pending' }], runs: [], results: [], notices: [] },
  });
  const writes: AutomationDefinitionDetail[] = [];
  const admissions: unknown[] = [];
  const effects: unknown[] = [];
  const unused = async (): Promise<never> => { throw new Error('Unexpected consent boundary operation'); };
  const definition = WorkflowDefinitionV1Schema.parse({ version: 1,
    blocks: [{ kind: 'action', id: 'notice', actionId: 'notifications.notify_me',
      input: { message: { kind: 'literal', value: 'Reviewed notice' } } }] });
  const triggers = createWorkflowTriggerActions({
    nativeAccount: { accountId: 'actor', serverId: 'home', isCurrent: async () => true },
    resolveWorkflow: async ref => {
      const source = await resolveWorkflowDefinitionRefV1(ref, {
        // The authorized Artifact read is the persistent boundary.
        readArtifact: async id => id === selected.workflowId
          ? { definition, owner: { kind: 'account', accountId: selected.ownerAccountId } } : null,
      });
      if (!source) throw new Error('Missing shared Workflow');
      return source;
    },
    openSharedActionTrigger: async () => ({ kind: 'action', phase: 'before', actionIds: selected.actionIds,
      mode: 'wait', filter: { v: 1, all: [{ field: '/requestId', op: 'eq', value: 'original-request' }] } }),
    newId: kind => `actor-${kind}`,
    openContext: async row => row.executionRecipe?.v === 2 && row.executionRecipe.workflow.t === 'plain'
      ? row.executionRecipe.workflow.v : null,
    sealContext: async ({ templateVersion, context }) => ({ v: 2, templateVersion,
      workflow: { t: 'plain', v: context }, triggerEvidence: null, visibleTeamId: null, managedTarget: null }),
    // Automation persistence is the system boundary; consent and durable approval stay real.
    automations: { list: async () => ({ automations: [], nextCursor: null }),
      listDetails: async () => ({ automations: [], nextCursor: null }), get: async () => null,
      reconcile: unused, delete: unused, create: async input => {
        const row = AutomationDefinitionDetailSchema.parse({ id: input.automationId, name: input.name,
          description: input.description ?? null, enabled: input.enabled, workflowDefinitionId: input.workflowDefinitionId,
          targetType: null, existingSessionId: null, templateVersion: 1, scopeSessionId: null, lastRunAt: null,
          createdAt: 1, updatedAt: 1, assignments: [], executionRecipe: input.executionRecipe,
          triggers: input.triggers.map(item => ({ ...item.trigger, id: item.triggerId, revision: 0,
            createdAt: 1, updatedAt: 1, triggerDefinitionEnvelope: null })) });
        writes.push(row);
        return row;
      } },
  });
  const checks = createWorkflowActorConsentPortV1({ accountId: 'actor', actions: triggers,
    resolveProject: async () => ({ machineId: 'machine', directory: '/repo' }) });
  const decisionInput = { artifactId: 'approval', decision: 'approve' as const,
    triggerConsent: { automationId: selected.automationId, triggerId: selected.triggerId, decision: 'allow' as const } };
  const port = createActionAutomationHttpPortV1({ accountId: 'actor', request: async (_path, request) => {
    if (request.method !== 'POST' || humanApprovalRequired) return unused();
    admissions.push(request.body);
    return { results: [{ kind: 'admitted', automationId: 'actor-automation', triggerId: 'actor-trigger', runId: 'actor-run' }] };
  } });
  const executor = createExecutor({ approvalsGet: async () => stored, approvalsCreate: unused,
    approvalsUpdate: async ({ request, expectedStatus }) => {
      const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
      if (!transition.ok) return transition;
      stored = ApprovalRequestV2Schema.parse(request);
      return { ok: true };
    },
    actionAutomations: { ...port, ...checks, wait: async () => ({ state: 'succeeded' }) },
    notificationsNotifyMe: async input => { effects.push(input); return { attemptedChannels: 1, deliveredChannels: 1 }; },
  });
  // Native CLI and UI supply person authority; the invocation owner supplies a missing request ID.
  const result = await executor.execute('approval.request.decide', decisionInput,
    { ...caller, authority: 'present_user', serverId: 'home', runtimeAccountId: 'actor' });
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  expect(stored.automaticChecks?.consents).toMatchObject([{ decision: 'allow', actorConsent: { ownerAccountId: 'actor' } }]);
  expect(writes).toHaveLength(1);
  if (humanApprovalRequired) {
    expect(stored).toMatchObject({ status: 'open', automaticChecks: { phase: 'consent' } });
    expect(admissions).toEqual([]);
    expect(effects).toEqual([]);
  } else {
    expect(admissions).toEqual([expect.objectContaining({
      evidence: expect.objectContaining({ requestId: 'original-request' }),
      triggers: [{ automationId: 'actor-automation', triggerId: 'actor-trigger', triggerRevision: 0 }],
    })]);
    expect(stored).toMatchObject({ status: 'executed', execution: { ok: true }, automaticChecks: {
      phase: 'passed', runs: [{ runId: 'actor-run' }], results: [{ runId: 'actor-run', outcome: 'passed' }],
    } });
    expect(effects).toEqual([{ message: 'Deploy ready' }]);
  }
});

it.each([
  { name: 'Machine only', project: undefined, sessionMachineId: undefined, requiresProject: false },
  { name: 'Project', project: { machineId: 'invoking-machine', directory: '/invoking-project' }, sessionMachineId: undefined, requiresProject: true },
  { name: 'Machine only with an authored Project checkout', project: undefined, sessionMachineId: undefined, requiresProject: true },
  { name: 'Session Project', project: undefined, sessionMachineId: 'invoking-machine', requiresProject: false },
  { name: 'Machine operand outside the Session Project', project: undefined, sessionMachineId: 'session-machine', requiresProject: false },
  { name: 'Machine only followed by a Project request', project: undefined, sessionMachineId: undefined, requiresProject: false, revisitInProject: true },
] as const)('answers a shared install check on the retained $name placement', async scenario => {
  const { project, sessionMachineId, requiresProject } = scenario;
  const selected = { automationId: 'author-check', triggerId: 'author-trigger', triggerRevision: 1,
    workflowId: '11111111-1111-4111-8111-111111111111', workflowRevision: 1, ownerAccountId: 'author',
    actionIds: ['plugins.install'], phase: 'before' as const, mode: 'wait' as const };
  const actionArgs = { path: '/fixtures/plugin', kind: 'path', machineId: 'invoking-machine' };
  const target = { kind: 'machine' as const, machineId: 'invoking-machine', ...(project ? { project } : {}) };
  const sessionId = 'original-install-session';
  const sessionProject = sessionMachineId ? { machineId: sessionMachineId, directory: '/session-project' } : undefined;
  const pinnedProject = project ?? (sessionProject?.machineId === target.machineId ? sessionProject : undefined);
  const sessionOrigin = sessionMachineId ? resolveApprovalExecutionOriginV1({ actionId: 'plugins.install', input: actionArgs,
    targetSessionId: sessionId, context: { surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' },
      serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'actor', actionRequestId: 'request-install',
      defaultSessionId: sessionId, defaultSessionMachineId: sessionMachineId } }) : undefined;
  if (sessionOrigin?.ok === false) throw new Error(JSON.stringify(sessionOrigin));
  if (sessionOrigin) expect(sessionOrigin.origin.target).toEqual({ kind: 'machine', machineId: target.machineId });
  let stored = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
    createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId: 'plugins.install', actionArgs,
    preview: { pluginInstall: { pendingReview: { kind: 'reviewRequired', reviewKind: 'installation',
      pendingChangeId: 'pending-install', reason: 'firstInstall', currentVersion: null, authorityExpansion: [],
      review: createPluginInstallationReviewFixture() } } },
    approval: { flow: 'deferred', result: 'optional' }, summary: 'Install plugin',
    executionOriginV1: sessionOrigin?.origin ?? { v: 1, authority: 'account_automation', surface: 'cli', caller: { kind: 'host' },
      serverId: 'home', serverIdentityId: 'home', accountId: 'actor', machineId: target.machineId,
      target, actionId: 'plugins.install', requestId: 'request-install' },
    automaticChecks: { phase: 'consent', humanApprovalRequired: true, selectionStatus: 'ready', subjects: [],
      selected: [selected], consents: [{ automationId: selected.automationId, triggerId: selected.triggerId,
        decision: 'pending' }], runs: [], results: [], notices: [] },
  });
  let saved: AutomationDefinitionDetail | undefined;
  let definitionWrites = 0;
  const admissions: unknown[] = [];
  const unused = async (): Promise<never> => { throw new Error('Unexpected consent boundary operation'); };
  const definition = WorkflowDefinitionV1Schema.parse({ version: 1,
    ...(requiresProject ? { defaults: { workspace: { kind: 'project_checkout' } } } : {}),
    blocks: [{ kind: 'action', id: 'check', actionId: 'machines.command.run',
      input: { command: { kind: 'literal', value: 'true' } } }] });
  const triggers = createWorkflowTriggerActions({
    nativeAccount: { accountId: 'actor', serverId: 'home', isCurrent: async () => true },
    resolveWorkflow: async ref => {
      const source = await resolveWorkflowDefinitionRefV1(ref, {
        readArtifact: async id => id === selected.workflowId
          ? { definition, owner: { kind: 'account', accountId: selected.ownerAccountId } } : null,
      });
      if (!source) throw new Error('Missing shared Workflow');
      return source;
    },
    openSharedActionTrigger: async () => ({ kind: 'action', phase: 'before', actionIds: [...selected.actionIds], mode: 'wait' }),
    newId: kind => `actor-${kind}`,
    openContext: async row => row.executionRecipe?.v === 2 && row.executionRecipe.workflow.t === 'plain'
      ? row.executionRecipe.workflow.v : null,
    sealContext: async ({ templateVersion, context }) => ({ v: 2, templateVersion,
      workflow: { t: 'plain', v: context }, triggerEvidence: null,
      ...(context.workspace === undefined ? { placement: 'action_invocation' } : {}) }),
    automations: { list: async () => ({ automations: [], nextCursor: null }),
      listDetails: async () => ({ automations: [], nextCursor: null }),
      get: async id => saved?.id === id ? saved : null,
      reconcile: unused, delete: unused, create: async input => {
        definitionWrites += 1;
        saved = AutomationDefinitionDetailSchema.parse({ id: input.automationId, name: input.name,
          description: input.description ?? null, enabled: input.enabled, workflowDefinitionId: input.workflowDefinitionId,
          targetType: null, existingSessionId: null, templateVersion: 1, scopeSessionId: null, lastRunAt: null,
          createdAt: 1, updatedAt: 1, assignments: input.assignments, executionRecipe: input.executionRecipe,
          triggers: input.triggers.map(item => ({ ...item.trigger, id: item.triggerId, revision: 0,
            createdAt: 1, updatedAt: 1, triggerDefinitionEnvelope: null })) });
        return saved;
      } },
  });
  const checks = createWorkflowActorConsentPortV1({ accountId: 'actor', actions: triggers,
    resolveProject: async context => context.defaultSessionId === sessionId ? sessionProject : undefined });
  const port = createActionAutomationHttpPortV1({ accountId: 'actor', request: async (_path, request) => {
    if (request.method !== 'POST') return unused();
    admissions.push(request.body);
    return { results: [{ kind: 'admitted', automationId: 'actor-automation', triggerId: 'actor-trigger', runId: 'actor-run' }] };
  } });
  const executor = createExecutor({ approvalsGet: async () => stored, approvalsCreate: unused,
    approvalsUpdate: async ({ request, expectedStatus }) => {
      const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
      if (!transition.ok) return transition;
      stored = ApprovalRequestV2Schema.parse(request);
      return { ok: true };
    }, actionAutomations: { ...port, ...checks, wait: async () => ({ state: 'succeeded' }) },
    pluginsDevLoopAction: async () => ({ ok: true, kind: 'plugins_install', outcome: 'applied', proofArtifactId: null }),
  });
  const consent = { artifactId: 'approval', decision: 'approve',
    triggerConsent: { automationId: selected.automationId, triggerId: selected.triggerId, decision: 'allow' } };
  const decider: ActionExecutorContext = { surface: 'ui', authority: 'present_user', serverId: 'home',
    runtimeAccountId: 'actor', defaultSessionId: 'unrelated-decider-session', defaultSessionMachineId: 'different-machine' };
  await expect(executor.execute('approval.request.decide', consent, { ...decider, runtimeAccountId: 'author' }))
    .resolves.toMatchObject({ ok: false, errorCode: 'present_user_required' });
  expect(definitionWrites).toBe(0);
  if (requiresProject && !project) {
    await expect(executor.execute('approval.request.decide', consent, decider))
      .resolves.toMatchObject({ ok: false, errorCode: 'workflow_check_project_required' });
    expect(definitionWrites).toBe(0);
    expect(admissions).toEqual([]);
    expect(stored.automaticChecks?.consents[0]?.decision).toBe('pending');
    return;
  }
  await expect(executor.execute('approval.request.decide', consent, decider)).resolves.toMatchObject({ ok: true });
  expect(definitionWrites).toBe(1);
  expect(saved).toMatchObject({ assignments: [] });
  if (saved?.executionRecipe?.v !== 2 || saved.executionRecipe.workflow.t !== 'plain') throw new Error('Expected the saved consent recipe');
  expect(saved.executionRecipe.workflow.v.workspace).toEqual(pinnedProject ? { directory: pinnedProject.directory } : undefined);
  expect(saved.executionRecipe.placement).toBe(pinnedProject ? undefined : 'action_invocation');
  expect(stored).toMatchObject({ status: 'open', automaticChecks: { phase: 'consent',
    consents: [{ decision: 'allow', actorConsent: { ownerAccountId: 'actor' } }] } });
  expect(admissions).toEqual([]);
  const consentRef = stored.automaticChecks?.consents[0]?.actorConsent;
  if (!consentRef) throw new Error('Missing actor consent row');
  const consentSelection = { ...selected, consent: { status: 'current' as const, row: {
    ...selected, ...consentRef, ownerAccountId: 'actor', consentedWorkflowRevision: selected.workflowRevision,
  } } };
  await expect(checks.resolveConsent({ selection: consentSelection,
    context: { surface: 'cli', externalActionTarget: target, runtimeAccountId: 'actor' } }))
    .resolves.toMatchObject({ current: true });
  if ('revisitInProject' in scenario) {
    await expect(checks.resolveConsent({ selection: consentSelection, context: { surface: 'cli', runtimeAccountId: 'actor',
      externalActionTarget: { ...target, project: { machineId: target.machineId, directory: '/later-project' } },
    } })).resolves.toMatchObject({ current: false });
  }
  expect(definitionWrites).toBe(1);
  await executor.execute('approval.request.decide', { artifactId: 'approval', decision: 'approve' }, decider);
  expect(admissions).toEqual([expect.objectContaining({ evidence: expect.objectContaining({ machineId: 'invoking-machine' }),
    triggers: [{ automationId: 'actor-automation', triggerId: 'actor-trigger', triggerRevision: 0 }] })]);
});

it.each([
  ['skip', 'missing disclosure', true],
  ['allow', 'host refusal', true],
  ['skip', 'missing disclosure', false],
] as const)('records shared-check %s with root spend refusal %s (human approval: %s)', async (answer, spendRefusal, humanApprovalRequired) => {
  const selected = { automationId: 'shared-check', triggerId: 'shared-trigger', triggerRevision: 1,
    workflowId: 'workflow', workflowRevision: 1, ownerAccountId: 'author',
    actionIds: ['plugins.install'], phase: 'before', mode: 'wait' };
  const target = { kind: 'machine', machineId: 'installer-machine' };
  let stored = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
    createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId: 'plugins.install',
    actionArgs: { path: '/fixtures/plugin', kind: 'path', machineId: target.machineId },
    ...(spendRefusal === 'host refusal' ? { preview: { pluginInstall: { pendingReview: {
      kind: 'reviewRequired', reviewKind: 'installation', pendingChangeId: 'pending-install',
      reason: 'firstInstall', currentVersion: null, authorityExpansion: [], review: createPluginInstallationReviewFixture(),
    } } } } : {}),
    approval: { flow: 'deferred', result: 'optional' }, summary: 'Install plugin',
    executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli', caller: { kind: 'host' },
      serverId: 'home', serverIdentityId: 'home', accountId: 'actor', machineId: target.machineId,
      target, actionId: 'plugins.install', requestId: 'request-install' },
    automaticChecks: { phase: 'consent', humanApprovalRequired, selectionStatus: 'ready', subjects: [],
      selected: [selected], consents: [{ automationId: selected.automationId, triggerId: selected.triggerId,
        decision: 'pending' }], runs: [], results: [], notices: [] },
  });
  const allowConsent = vi.fn(async () => ({ ...stored.automaticChecks!.selected[0]!,
    automationId: 'actor-consent', triggerId: 'actor-trigger', ownerAccountId: 'actor',
    consentFor: { automationId: selected.automationId, triggerId: selected.triggerId },
    consentedWorkflowRevision: selected.workflowRevision }));
  const pluginsDevLoopAction = vi.fn<NonNullable<ActionExecutorDeps['pluginsDevLoopAction']>>();
  const executor = createExecutor({ approvalsGet: async () => stored, approvalsUpdate: async ({ request, expectedStatus }) => {
    const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
    if (!transition.ok) return transition;
    stored = ApprovalRequestV2Schema.parse(request);
    return { ok: true };
  }, pluginsDevLoopAction, actionAutomations: { ...createEmptyActionAutomationPortV1('actor'), allowConsent },
    admitOpenApprovalDecision: () => ({ ok: false, errorCode: 'approval_origin_unavailable', error: 'approval_origin_unavailable' }),
  });
  const person: ActionExecutorContext = { surface: 'ui', authority: 'present_user', serverId: 'home', runtimeAccountId: 'actor' };
  const decide = { artifactId: 'approval', decision: 'approve' };
  const consent = { ...decide, triggerConsent: { automationId: selected.automationId,
    triggerId: selected.triggerId, decision: answer } };
  await expect(executor.execute('approval.request.decide', decide, person)).resolves.toMatchObject({
    ok: false, errorCode: spendRefusal === 'missing disclosure' ? 'approval_context_unavailable' : 'approval_origin_unavailable',
  });
  const result = await executor.execute('approval.request.decide', consent, person);
  expect(stored.automaticChecks).toMatchObject({ consents: [{ decision: answer }], runs: [] });
  if (humanApprovalRequired) {
    expect(result).toMatchObject({ ok: true });
    expect(stored.status).toBe('open');
    expect(stored.decision).toBeUndefined();
  } else {
    expect(stored, JSON.stringify(result)).toMatchObject({ status: 'failed',
      execution: { ok: false, errorCode: 'approval_context_unavailable', effectAttempted: false } });
  }
  expect(pluginsDevLoopAction).not.toHaveBeenCalled();
  if (answer === 'skip') {
    expect(stored.automaticChecks?.notices).toMatchObject([{ code: 'action_automation_skipped', reason: 'consentSkipped' }]);
    expect(allowConsent).not.toHaveBeenCalled();
  } else {
    expect(stored.automaticChecks?.consents[0]?.actorConsent).toMatchObject({ automationId: 'actor-consent' });
    expect(allowConsent).toHaveBeenCalledOnce();
  }
});


it('lets a person-selected Approval Profile delegate shared-check Skip without delegating Allow', async () => {
  const selected = { automationId: 'shared-check', triggerId: 'shared-trigger', triggerRevision: 1,
    workflowId: 'workflow', workflowRevision: 1, ownerAccountId: 'author',
    actionIds: ['session.message.send'], phase: 'before', mode: 'wait', onFailure: 'ask' };
  let stored = ApprovalRequestV2Schema.parse({ ...createApprovalRequest(), automaticChecks: {
    phase: 'consent', humanApprovalRequired: true, selectionStatus: 'ready', subjects: [], selected: [selected],
    consents: [{ automationId: selected.automationId, triggerId: selected.triggerId, decision: 'pending' }],
    runs: [], results: [], notices: [],
  } });
  const profile = { id: 'decide-profile', name: 'Decide ordinary requests',
    approvalWaivedSurfaces: { 'approval.request.decide': ['agent' as const] } };
  const executor = createExecutor({ readActionsSettings: () => defaultActionsSettings,
    readActionApprovalProfileId: async context => context.defaultSessionId === 'legacy-row-session' ? undefined
      : { approvalProfileId: profile.id, approvalProfileTeamOrGroupDerived: context.defaultSessionId === 'inherited-session' },
    readApprovalProfile: id => ({ profile, resolution: { status: 'available', requestedId: id } }),
    readSessionApprovalConsents: async context => context.defaultSessionId === 'legacy-row-session' ? {
      sessionId: 'legacy-row-session', rows: [{ actionId: 'approval.request.decide', audience: 'agent', mode: 'allowed' }],
    } : null,
    approvalsGet: async () => stored,
    approvalsUpdate: async ({ request, expectedStatus }) => {
      const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
      if (!transition.ok) return transition;
      stored = ApprovalRequestV2Schema.parse(request);
      return { ok: true };
    },
  });
  const context = (sessionId: string): ActionExecutorContext => ({ surface: 'agent', authority: 'account_automation',
    defaultSessionId: sessionId, actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
    runtimeAccountId: 'actor', serverId: 'server-1' });
  const decide = (sessionId: string, decision: 'allow' | 'skip') => executor.execute('approval.request.decide', {
    artifactId: 'approval', decision: 'approve', triggerConsent: {
      automationId: selected.automationId, triggerId: selected.triggerId, decision,
    },
  }, context(sessionId));

  for (const [sessionId, decision] of [
    ['deciding-session', 'allow'], ['inherited-session', 'skip'], ['legacy-row-session', 'skip'], ['s1', 'skip'],
  ] as const) {
    expect(await decide(sessionId, decision)).toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(stored.automaticChecks?.consents).toMatchObject([{ decision: 'pending' }]);
  }
  const skipped = await decide('deciding-session', 'skip');
  expect(skipped, JSON.stringify(skipped)).toMatchObject({ ok: true });
  expect(stored.automaticChecks).toMatchObject({ consents: [{ decision: 'skip' }], runs: [],
    notices: [{ code: 'action_automation_skipped', reason: 'consentSkipped' }] });
});

it('retains Voice attribution when a human approves a request with automatic checks', async () => {
  let stored = ApprovalRequestV2Schema.parse({
    ...createApprovalRequest(),
    automaticChecks: { phase: 'consent', humanApprovalRequired: true, selectionStatus: 'ready',
      subjects: [], selected: [], consents: [], runs: [], results: [], notices: [] },
  });
  const executor = createExecutor({
    approvalsGet: async () => stored,
    approvalsUpdate: async ({ request, expectedStatus }) => {
      const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
      if (!transition.ok) return transition;
      stored = ApprovalRequestV2Schema.parse(request);
      return { ok: true };
    },
    sessionSendMessage: async () => ({ status: 'accepted', localId: 'voice-message' }),
  });

  const result = await executor.execute('approval.request.decide', { artifactId: 'approval', decision: 'approve' },
    { surface: 'voice', authority: 'present_user', actionCaller: { kind: 'host' },
      runtimeAccountId: 'reviewer', serverId: 'server-1' });
  expect(result).toMatchObject({ ok: true });
  expect(stored.decision).toMatchObject({ kind: 'approve', authority: 'present_user', decidedVia: 'voice' });
});

it('retains Session attribution through a check approval and an MCP override', async () => {
  const check = { automationId: 'review', triggerId: 'before', triggerRevision: 1, workflowId: 'workflow',
    workflowRevision: 1, ownerAccountId: 'account', actionIds: ['session.message.send'],
    phase: 'before', mode: 'wait', onFailure: 'ask' } as const;
  const checks = createApprovalAutomaticChecksV1({ status: 'ready', subjects: [], after: [], before: [check] }, true);
  let stored = ApprovalRequestV2Schema.parse({ ...createApprovalRequest(), automaticChecks: checks });
  const port = createActionAutomationPortV1({ accountId: 'account', seed: async () => ({ v: 1, rows: [] }),
    start: async () => ({ runs: [{ automationId: check.automationId, triggerId: check.triggerId, runId: 'check' }], notices: [] }),
    settle: async () => {} });
  const executor = createExecutor({
    actionAutomations: { ...port, wait: async () => ({ state: 'failed', errorCode: 'command_failed' }) },
    approvalsGet: async () => stored,
    approvalsUpdate: async ({ request, expectedStatus }) => {
      const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
      if (!transition.ok) return transition;
      stored = ApprovalRequestV2Schema.parse(request);
      return { ok: true };
    },
    sessionSendMessage: async () => ({ status: 'accepted', localId: 'checked-message' }),
  });
  const decide = (surface: 'agent' | 'mcp') => executor.execute('approval.request.decide',
    { artifactId: 'approval', decision: 'approve' }, {
      surface, authority: 'account_automation', runtimeAccountId: 'account', serverId: 'server-1',
      actionCaller: { kind: 'session', sessionId: 'deciding-session', starterDepth: 0, turnDepth: 0 },
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'approval.request.decide': ['agent'] } }),
    });
  try {
    expect(await decide('agent')).toMatchObject({ ok: true, result: { status: 'open' } });
    expect(stored).toMatchObject({ status: 'open', automaticChecks: { phase: 'override' } });
    expect.soft(stored.automaticChecks?.humanDecision).toMatchObject({ kind: 'approve', decidedVia: 'agent' });
    expect.soft(isApprovalPersonReviewedV1(stored)).toBe(false);

    const overridden = await decide('mcp');
    expect(overridden, JSON.stringify(overridden)).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(stored).toMatchObject({ status: 'executed', automaticChecks: { phase: 'passed' } });
    expect.soft(stored.decision).toMatchObject({ kind: 'approve', decidedVia: 'agent' });
    expect(isApprovalPersonReviewedV1(stored)).toBe(false);
  } finally {
    port.dispose();
  }
});

it('retains qualified contributed identity when an approved automatic check settles', async () => {
  const qualifiedId = 'example.fixture/actions/write';
  const input = { action: { pluginId: 'example.fixture', localId: 'write' }, input: { value: 'accepted' } };
  let stored = ApprovalRequestV2Schema.parse({ v: 2, status: 'approved', createdAtMs: 1, updatedAtMs: 2,
    createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId: 'action.invoke', actionArgs: input,
    summary: 'Write fixture', decision: { kind: 'approve', decidedAtMs: 2 },
    executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
      serverId: 'server-1', machineId: 'machine-1', actionId: 'action.invoke', requestId: 'qualified-request' },
    automaticChecks: { phase: 'passed', humanApprovalRequired: false, selectionStatus: 'ready', subjects: [],
      selected: [{ automationId: 'automation', triggerId: 'trigger', triggerRevision: 1, workflowId: 'workflow',
        workflowRevision: 1, ownerAccountId: 'account', actionIds: [qualifiedId], phase: 'after' }],
      consents: [], runs: [], results: [], notices: [] },
  });
  const settlements: string[] = [];
  let effects = 0;
  const executor = createExecutor({
    approvalsGet: async () => stored,
    approvalsUpdate: async ({ request, expectedStatus }) => {
      const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
      if (!transition.ok) return transition;
      stored = ApprovalRequestV2Schema.parse(request);
      return { ok: true };
    },
    actionAutomations: {
      select: async () => { throw new Error('An admitted selection must not be selected again'); },
      settle: async ({ event }) => { settlements.push(event.actionId); },
    },
    // The contributed runtime is an external execution boundary. It consumes
    // the retained token exactly as the committed contributed Action invoker does.
    invokeContributedAction: async ({ context }) => {
      effects += 1;
      const result = { ok: true as const, result: { written: true } };
      return context.actionAutomationAdmission?.settle(result, context) ?? result;
    },
  });
  expect(await executor.replayApprovedApprovalRequest({ artifactId: 'qualified-approval', callerAuthority: 'present_user' }))
    .toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true, result: { written: true } } } });
  expect(stored.execution).toMatchObject({ ok: true, result: { written: true } });
  expect(effects).toBe(1);
  expect(settlements).toEqual([qualifiedId]);
});

it.each(['approve', 'cancel', 'reject', 'replay', 'settle'] as const)('keeps retired Publish approval history readable without executing its %s decision', async decision => {
  // Historical PUBLISH-REMOVE-1106 V2 wire shape, before the combined Action and
  // its operation:publish admission were withdrawn. No current writer emits it.
  const actionArgs = { serverId: 'home', requestKey: 'historical-publish', hostMachineId: 'machine',
    project: { kind: 'existing', projectSourceId: 'source', sourceRevision: 1 },
    definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}` },
    destination: { kind: 'ownServer', controllerMachineId: 'machine', buildMachineId: 'machine',
      machines: [{ machineId: 'machine', installationId: 'installation' }] },
    environment: { kind: 'existing', environmentId: 'environment', expectedRevision: 1 } };
  const target = { kind: 'machine' as const, machineId: 'machine' };
  const originalActionEnvelope = { v: 1 as const, requestId: 'historical-publish', target, input: actionArgs };
  const historical = { v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
    createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId: 'deployments.publish', actionArgs, summary: 'Publish app',
    executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
      serverId: 'home', serverIdentityId: 'home', accountId: 'owner', machineId: 'machine', target,
      actionId: 'deployments.publish', requestId: 'historical-publish', originalActionEnvelope,
      externalActionInputSignature: 's'.repeat(4_412),
      externalActionExecutionAuthorization: { v: 1, token: 'historical-private-token', binding: {
        accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
        accountEncryptionMode: 'plain', serverIdentityId: 'home', machineId: 'machine', installationId: 'installation',
        actionId: 'deployments.publish', requestId: 'historical-publish', target,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope),
        deploymentPreparationAdmission: { operation: 'publish', source: { id: 'source', revision: 1 },
          environment: { id: 'environment', revision: 1 },
          candidate: { contentArtifactId: 'candidate', contentHeaderVersion: 1, contentBodyVersion: 1 } },
      } } } };
  const stored = StoredApprovalRequestSchema.parse(JSON.parse(JSON.stringify(historical)));
  expect(stored).toEqual(historical);
  const terminalFailure = StoredApprovalRequestSchema.parse({ ...historical, status: 'failed', updatedAtMs: 3,
    decision: { kind: 'approve', decidedAtMs: 2 }, execution: { ok: false, executedAtMs: 3,
      errorCode: 'deployment_failed', error: 'Publish failed', details: { token: 'private-failure-detail' } } });
  const expectedFailure = { ok: false, errorCode: 'deployment_failed', error: 'Publish failed' };
  expect(readApprovalExecutionFailure(terminalFailure)).toEqual(expectedFailure);
  const publicFailure = projectApprovalRequestForPublicRead(terminalFailure);
  expect(readApprovalExecutionFailure(publicFailure)).toEqual(expectedFailure);
  expect(publicFailure.execution).toMatchObject(expectedFailure);
  expect(publicFailure.execution).not.toHaveProperty('details');
  expect(ApprovalRequestV2Schema.safeParse(historical).success).toBe(false);
  expect(resolveApprovalExecutor(stored)).toEqual({ kind: 'unavailable', reason: 'invalid_input' });
  expect(resolveApprovalRequestApproveAdmission(stored)).toMatchObject({ status: 'unavailable', reason: 'legacy_request' });
  // A terminal deferred agent request would settle through its V2 outcome publisher; retired history never does.
  let row = StoredApprovalRequestSchema.parse(decision === 'replay'
    ? { ...historical, status: 'approved', decision: { kind: 'approve', decidedAtMs: 2 }, updatedAtMs: 2 }
    : decision === 'settle' ? { ...historical, status: 'executed', updatedAtMs: 3, approval: { flow: 'deferred', result: 'required' },
      decision: { kind: 'approve', decidedAtMs: 2 }, execution: { ok: true, executedAtMs: 3, result: {} },
      executionOriginV1: { ...historical.executionOriginV1, surface: 'agent', authority: 'account_automation',
        caller: { kind: 'session', sessionId: 'requester', starterDepth: 0, turnDepth: 0 } } }
    : historical);
  const deploymentAction = vi.fn<NonNullable<ActionExecutorDeps['deploymentAction']>>();
  const approvalRequestOutcomePublication = vi.fn<NonNullable<ActionExecutorDeps['approvalRequestOutcomePublication']>>();
  const sessionSendMessage = vi.fn<NonNullable<ActionExecutorDeps['sessionSendMessage']>>();
  const executor = createExecutor({ deploymentAction, approvalRequestOutcomePublication, sessionSendMessage, approvalsGet: async () => row,
    approvalsUpdate: async ({ request, expectedStatus }) => {
      const transition = decideApprovalRequestTransition(row, request, { expectedStatus });
      if (!transition.ok) return transition;
      row = StoredApprovalRequestSchema.parse(request);
      return { ok: true };
    } });
  const read = await executor.execute('approval.request.get', { artifactId: 'historical-publish' }, { surface: 'cli' });
  expect(read).toMatchObject({ ok: true, result: { request: { v: 2, actionId: 'deployments.publish', actionArgs } } });
  for (const privateField of ['historical-private-token', 'externalActionExecutionAuthorization', 'originalActionEnvelope', 'externalActionInputSignature']) {
    expect(JSON.stringify(read)).not.toContain(privateField);
  }
  const result = decision === 'replay'
    ? await executor.replayApprovedApprovalRequest({ artifactId: 'historical-publish', callerAuthority: 'present_user' })
    : await executor.execute('approval.request.decide', { artifactId: 'historical-publish',
      decision: decision === 'settle' ? 'approve' : decision }, decision === 'settle'
      ? { surface: 'cli', authority: 'present_user', runtimeAccountId: 'owner', serverId: 'home', serverIdentityId: 'home' } : undefined);
  expect(approvalRequestOutcomePublication).not.toHaveBeenCalled();
  expect(sessionSendMessage).not.toHaveBeenCalled();
  if (decision === 'cancel' || decision === 'reject') {
    const status = decision === 'cancel' ? 'canceled' : 'rejected';
    expect(row.status).toBe(status);
    expect(result).toMatchObject({ ok: true, result: { status } });
  } else {
    expect(result).toMatchObject({ ok: false, errorCode: 'approval_stale' });
  }
  expect(deploymentAction).not.toHaveBeenCalled();
  expect(StoredApprovalRequestSchema.parse(row)).toMatchObject({ v: 2, actionId: 'deployments.publish' });
});
const securityTokenSummary = {
  tokenId: 'dd03e74b-4aae-4a0a-81ee-1c23ddc4525d', label: 'Requested embed', displayPrefix: 'hap_v1_dd03e74b',
  createdAt: '2026-10-01T12:00:00.000Z', lastUsedAt: null, expiresAt: null,
  hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
  grant: API_TOKEN_FULL_GRANT_V1, parentTokenId: null, activeChildCount: 0, embedConfig: null,
};
const securityToken = `hap_v1_${securityTokenSummary.tokenId}_${'a'.repeat(43)}`;

describe('approval Machine origin defaults', () => {
  it.each([undefined, 'explicit-machine'] as const)('uses the admitted plugin Machine only behind explicit custody (%s)', explicitMachineId => {
    const context: ActionExecutorContext = {
      surface: 'plugin', authority: 'account_automation', serverId: 'home', serverIdentityId: 'srv_home',
      runtimeAccountId: 'account', actionRequestId: 'request',
      actionCaller: { kind: 'plugin', pluginId: 'example.observer', contributionLocalId: 'observer',
        sourceCustody: { kind: 'development', registeredRootId: 'observer-root' },
        materialization: { pluginId: 'example.observer', machineId: 'source-machine', materializationId: 'materialization' } },
      ...(explicitMachineId ? { externalActionTarget: { kind: 'machine', machineId: explicitMachineId } } : {}),
    };
    const origin = buildApprovalExecutionOriginV1({ actionId: 'automation.event.sources.list',
      input: { transport: { kind: 'checkpointedPull' } }, context, targetSessionId: null });
    expect(origin?.machineId).toBe(explicitMachineId ?? 'source-machine');
    expect(origin?.target).toEqual(context.externalActionTarget);
    expect(origin?.authority).toBe('account_automation');
    expect(context.defaultSessionMachineId).toBeUndefined();
  });
});

describe('Session public link approval narrowing', () => {
  it('admits only turning public networking off while preserving the original share operands', () => {
    const narrowing = getActionSpec('session.public_link.create').approvalNarrowing;
    const original = { sessionId: 'session', maxUses: 3, isConsentRequired: true };
    const off = { ...original, networkOff: true };
    expect(narrowing?.narrow(original, off)).toEqual(off);
    expect(narrowing?.narrow({ ...original, networkOff: true }, original)).toBeNull();
    expect(narrowing?.narrow(original, { ...off, sessionId: 'different' })).toBeNull();
    expect(narrowing?.narrow(original, { ...off, maxUses: 10 })).toBeNull();
    expect(narrowing?.narrow(original, { ...off, isConsentRequired: false })).toBeNull();
  });
});

function createApprovalRequest(
  status: ApprovalRequestV1['status'] = 'open',
  overrides: Partial<ApprovalRequestV1> = {},
): ApprovalRequest {
  const actionId = overrides.actionId ?? 'session.message.send';
  const createdBy = overrides.createdBy ?? { surface: 'mcp', sessionId: 's1' };
  const requestedSurface = overrides.requestedSurface === undefined ? 'mcp' : overrides.requestedSurface;
  const sessionId = createdBy.sessionId ?? 's1';
  const serverId = typeof overrides.serverId === 'string' ? overrides.serverId : 'server-1';
  const executionSurface = requestedSurface === 'plugin'
    ? 'plugin'
    : requestedSurface === 'agent'
      ? 'agent'
      : requestedSurface === 'cli'
        ? 'cli'
        : 'mcp';
  const base: ApprovalRequestV2 = {
    v: 2,
    status,
    createdAtMs: 1,
    updatedAtMs: 1,
    createdBy,
    executionOriginV1: {
      v: 1,
      authority: 'account_automation',
      surface: executionSurface,
      caller: { kind: 'host' },
      serverId,
      machineId: 'machine-1',
      ...(sessionId ? { sessionId, target: { kind: 'session' as const, sessionId } } : {}),
      ...(actionId === 'session.list'
        && (executionSurface === 'agent' || executionSurface === 'mcp' || executionSurface === 'plugin')
        ? { sessionListAccess: 'current_session' as const }
        : {}),
      actionId,
      requestId: 'request-1',
    },
    actionId,
    actionArgs: { sessionId: 's1', message: 'hello' },
    summary: 'Send message',
    requestedSurface,
  };

  const { serverId: _legacyServerId, v: _legacyVersion, ...safeOverrides } = overrides;

  if (status === 'approved') {
    return { ...base, ...safeOverrides, decision: { kind: 'approve', decidedAtMs: 2 } };
  }

  if (status === 'rejected') {
    return { ...base, ...safeOverrides, decision: { kind: 'reject', decidedAtMs: 2 } };
  }

  if (status === 'executed') {
    return {
      ...base,
      ...safeOverrides,
      decision: { kind: 'approve', decidedAtMs: 2 },
      execution: { executedAtMs: 3, ok: true, result: { ok: true } },
    };
  }

  if (status === 'failed') {
    return {
      ...base,
      ...safeOverrides,
      decision: { kind: 'approve', decidedAtMs: 2 },
      execution: { executedAtMs: 3, ok: false, errorCode: 'action_failed', error: 'action_failed' },
    };
  }

  return { ...base, ...safeOverrides };
}

function createExecutor(overrides: Partial<ActionExecutorDeps> = {}, options?: Parameters<typeof createActionExecutor>[1]) {
  const executor = createActionExecutor({
    actionAutomations: createEmptyActionAutomationPortV1(),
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
    sessionSendMessage: async () => ({ status: 'accepted' as const, localId: 'local-1' }),
    sessionPermissionRespond: async () => ({}),
    sessionUserActionAnswer: async () => ({}),
    sessionTargetPrimarySet: async () => ({}),
    sessionTargetTrackedSet: async () => ({}),
    sessionList: async () => ({}),
    sessionActivityGet: async () => ({}),
    daemonMemorySearch: async () => ({ v: 1, ok: true as const, hits: [] }),
    daemonMemoryGetWindow: async () => ({ v: 1, snippets: [], citations: [] }),
    daemonMemoryEnsureUpToDate: async () => ({}),
    resetGlobalVoiceAgent: async () => {},
    isApprovalExecutionOriginCurrent: async () => true,
    ...overrides,
  }, options);
  return {
    ...executor,
    execute: (
      actionId: Parameters<typeof executor.execute>[0],
      input: Parameters<typeof executor.execute>[1],
      context: Parameters<typeof executor.execute>[2] = {
        surface: 'ui',
        authority: 'present_user',
        actionCaller: { kind: 'host' },
      },
    ) => executor.execute(actionId, input, {
      ...(actionId === 'approval.request.decide'
        ? {}
        : { serverId: 'server-1', actionRequestId: `test-request:${actionId}` }),
      // This approval harness represents a Session-bound host. Agent list
      // admission requires the same explicit corpus boundary as its runtime.
      defaultSessionId: 's1',
      defaultSessionMachineId: 'machine-1',
      sessionListAccess: 'current_session',
      ...context,
    }),
  };
}

it.each([
  ['an API token', { surface: 'api', externalActionCredential: {
    accountId: 'owner', principalId: 'token', credentialId: 'token', grant: API_TOKEN_FULL_GRANT_V1,
  } }],
  ['a daemon plugin', { surface: 'plugin', actionCaller: { kind: 'plugin', pluginId: 'example.agent', contributionLocalId: 'quota' } }],
  ['a Workflow', { surface: 'agent', runtimeAccountId: 'owner', actionCaller: {
    kind: 'workflowRun', runId: 'workflow-run',
    authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
    authenticatedStarterV1: { requestRef: 'workflow-invocation', requester: { accountId: 'owner', serverId: 'server-1' } },
  } }],
  ['an automation', { surface: 'agent', actionCaller: {
    kind: 'automationRun', runId: 'automation-run', automationId: 'automation',
    cause: { kind: 'manual', invokedAt: 1 },
  } }],
] satisfies readonly (readonly [string, ActionExecutorContext])[])(
  'refuses a Connected Account reset from %s before asking a person to approve',
  async (_caller, context) => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'unexpected-approval' }));
    const executor = createExecutor({ approvalsCreate, readActionsSettings: () => defaultActionsSettings });
    expect(await executor.execute('connectedServices.quota.reset', {
      machineId: 'machine-1', serviceId: 'openai-codex', profileId: 'work',
    }, { authority: 'account_automation', ...context })).toMatchObject({
      ok: false, errorCode: 'connected_service_quota_recovery_credit_unavailable',
    });
    expect(approvalsCreate).not.toHaveBeenCalled();
  },
);

describe('Environment binding pending-input hold', () => {
  it('keeps person_selects despite a waiver and executes the choice once on the verified phone Home', async () => {
    let request: ApprovalRequest | null = null;
    const writes: unknown[] = [];
    const settings = ActionsSettingsV1Schema.parse({ v: 1,
      approvalWaivedSurfaces: { 'deployments.bindings.set': ['agent'] } });
    const current = DeploymentEnvironmentGetResultV1Schema.parse({ ok: true, targetLinks: [], environment: {
      v: 1, id: 'environment', serverId: 'home', projectSourceId: 'source', revision: 7,
      owner: { kind: 'account', accountId: 'account' }, protection: 'nonProduction', purpose: 'standard',
      deployerMode: 'managers', dataEditorMode: 'off', dataAgentAccess: 'read',
      controllerMachineId: 'machine-1', contentArtifactId: 'content',
      contentHeaderVersion: 1, contentBodyVersion: 1, createdByAccountId: 'account', createdAtMs: 1, updatedAtMs: 1,
      capabilities: { editData: false, role: 'manager', read: true, deploy: true, manage: true, manageBindings: true,
        manageTargets: true, delete: true },
    } });
    // Home persistence/transport are the boundaries; scope, policy, narrowing
    // and the original approval claim/settlement remain real shared owners.
    const transport: NonNullable<ActionExecutorDeps['deploymentAction']> = async (actionId, input) => {
      if (actionId === 'deployments.environments.get') return current;
      writes.push(input);
      return { ok: true, environmentId: 'environment', revision: 8 };
    };
    const executor = createExecutor({ deploymentAction: transport,
      resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(transport),
      readActionsSettings: () => settings,
      approvalsCreate: async ({ request: value }) => { request = value; return { artifactId: 'binding-choice' }; },
      approvalsGet: async () => request,
      approvalsUpdate: async ({ request: next, expectedStatus }) => {
        if (!request) throw new Error('Expected pending approval');
        const transition = decideApprovalRequestTransition(request, next, { expectedStatus });
        if (!transition.ok) return transition;
        request = ApprovalRequestV2Schema.parse(next);
        return { ok: true };
      },
    });
    const context = { surface: 'agent' as const, authority: 'account_automation' as const, serverId: 'home',
      runtimeAccountId: 'account', actionsSettings: settings, serverIdentityId: 'stable-home',
      actionCaller: { kind: 'session' as const, sessionId: 's1', starterDepth: 0, turnDepth: 0 } };
    expect(await executor.execute('deployments.bindings.set', { serverId: 'home', environmentId: 'environment',
      expectedRevision: 7, contentArtifactId: 'candidate', contentHeaderVersion: 1, contentBodyVersion: 1,
      referencedSavedSecretRevisions: [] }, context)).toMatchObject({ ok: true });
    expect(writes).toHaveLength(1);
    writes.length = 0;
    const pending = { serverId: 'stable-home', environmentId: 'environment', expectedRevision: 7,
      set: [{ purpose: 'variable', name: 'API_TOKEN', phase: 'runtime',
        source: { kind: 'secret', ref: 'person_selects' } }], remove: [] };
    // Selecting an exact secret in the person's editor is the link approval;
    // only unresolved person_selects still needs the person's choice below.
    const selected = { ...pending, set: [{ ...pending.set[0]!, source: {
      kind: 'secret', ref: 'happier:shared-secret:v1:credential', resourceRevision: 3,
    } }] };
    expect(await executor.execute('deployments.bindings.set', selected, {
      ...context, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
    })).toMatchObject({ ok: true });
    expect(writes).toEqual([{ ...selected, serverId: 'stable-home' }]);
    expect(request).toBeNull();
    writes.length = 0;
    expect(await executor.execute('deployments.bindings.set', pending, {
      ...context, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      actionRequestId: 'native-binding-choice',
      presentUserConfirmation: { actionId: 'deployments.bindings.set', accountId: 'account', serverId: 'stable-home',
        requestId: 'native-binding-choice', target: null,
        inputDigest: computeActionInputApprovalDigestV1('deployments.bindings.set', pending) },
    })).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'binding-choice' } });
    expect(request).toMatchObject({ status: 'open', actionArgs: pending });
    expect(writes).toEqual([]);
    expect(await executor.execute('deployments.bindings.set', pending, context)).toMatchObject({
      ok: true, result: { kind: 'approval_request_created', artifactId: 'binding-choice' },
    });
    expect(request).toMatchObject({ status: 'open', actionArgs: pending });
    expect(writes).toEqual([]);
    const chosen = { ...pending, set: [{ ...pending.set[0]!, source: {
      kind: 'secret', ref: 'happier:shared-secret:v1:credential', resourceRevision: 3,
    } }] };
    const phone = { surface: 'ui' as const, authority: 'present_user' as const,
      actionCaller: { kind: 'host' as const }, serverId: 'phone-profile', serverIdentityId: 'stable-home', runtimeAccountId: 'account' };
    expect(await executor.execute('approval.request.decide', {
      artifactId: 'binding-choice', decision: 'approve', narrowedInput: chosen,
    }, phone)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
    expect(writes).toEqual([{ ...chosen, serverId: 'stable-home' }]);
    // A finished request keeps no inputs; its digest still names the original ones.
    expect(request).toMatchObject({ status: 'executed', actionArgs: null, decision: { kind: 'approve' },
      requestInputDigest: computeActionInputApprovalDigestV1('deployments.bindings.set', pending) });
    await executor.execute('approval.request.decide', { artifactId: 'binding-choice', decision: 'approve' }, phone);
    expect(writes).toHaveLength(1);
  });
});

describe('Machine reboot approval review', () => {
  it.each(['complete', 'partial', 'unavailable', 'paged', 'wrong-target', 'no-reader'] as const)('presents fresh %s role context before the existing person confirmation without another approval floor', async coverage => {
    const trace: string[] = [];
    const previews: unknown[] = [];
    const input = { serverId: 'server-1', machineId: 'machine-1', expectedInstallationId: 'installation' };
    const references = { homeId: 'stable-home', machineId: input.machineId,
      coverage: coverage === 'partial' ? 'partial' as const : 'complete' as const,
      references: [{ kind: 'deployment_environment' as const, id: 'environment', name: 'Production', deploymentRoles: ['edge' as const] }],
      nextCursor: null };
    // Home and Machine reads, the person dialog, and the reboot target are genuine
    // system boundaries; shared preparation, policy and dispatch stay real.
    const ports = {
      machineRebootReferences: coverage === 'no-reader' ? undefined : async (request: Parameters<NonNullable<ActionExecutorDeps['machineRebootReferences']>>[0]) => {
        trace.push('roles');
        expect(request.input).toEqual(input);
        expect(request.context.runtimeAccountId).toBe('account');
        if (coverage === 'unavailable') throw new Error('Home unavailable');
        if (coverage === 'wrong-target') return { ...references, machineId: 'other-machine' };
        if (coverage === 'paged' && !request.cursor) return { ...references, references: [], nextCursor: 'next' };
        return references;
      },
      machineServiceAction: async () => { trace.push('services'); return { kind: 'snapshot', services: [] }; },
      machineReboot: async () => { trace.push('effect'); return { kind: 'unavailable', reason: 'admission_unavailable' }; },
      presentUserActionConfirmation: async (request: Parameters<NonNullable<ActionExecutorDeps['presentUserActionConfirmation']>>[0]) => {
        trace.push('confirmation'); previews.push(request.preview); return false;
      },
    };
    const executor = createExecutor(ports, { confirmUiDefault: true });
    const result = await executor.execute('machines.reboot', input, { surface: 'ui', authority: 'present_user',
      actionCaller: { kind: 'host' }, serverId: input.serverId, serverIdentityId: 'stable-home',
      runtimeAccountId: 'account', actionsSettings: defaultActionsSettings });
    expect(previews).toEqual([expect.objectContaining({ machineRebootReview: {
      kind: 'machineReboot', ...input, deploymentReferences: coverage === 'no-reader' ? null
        : coverage === 'unavailable' || coverage === 'wrong-target' ? { ...references, coverage: 'partial', references: [] } : references,
      services: { kind: 'snapshot', services: [] },
    } })]);
    expect(trace.at(-1)).toBe('confirmation');
    expect(trace).not.toContain('effect');
    expect(result).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
  });
});

function sharedRequesterContext(actionId: ApprovalRequest['actionId'], input: unknown,
  attribution?: Pick<ActionExecutorContext, 'actionRequestAttributionV1'>, externalSender = false,
  /** The Session the Action targets; the asking Session (the caller) stays s1. */ targetSessionId = 's1'): ActionExecutorContext {
  const key = installationKeyPairFixture(new Uint8Array(32).fill(39));
  const caller = { kind: 'session' as const, sessionId: 's1', starterDepth: 0, turnDepth: 0 };
  const target = { kind: 'session' as const, sessionId: targetSessionId };
  const causalPermissionAuthority = { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'yolo' as const,
    ...(externalSender ? { sourceAuthority: { kind: 'mediatedExternal' as const, mediatorPluginId: 'happier.channels',
      sourceRef: 'channels:binding:binding-1', sourceRevisionOrEpoch: '4:7', admittedPermissionCeiling: 'yolo' as const,
      remoteApprovalMaxScope: 'session' as const } } : {}) };
  const actionRequestAttributionV1 = attribution ? attribution.actionRequestAttributionV1 : {
    requestRef: 'bob-input', requester: { serverId: 'server-1', accountId: 'bob' },
    persona: { serverId: 'server-1', sessionId: 's1' }, origin: null,
  };
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-source', binding: {
    serverIdentityId: 'stable-home', accountId: 'alice', custodianAccountId: 'alice',
    machineId: 'machine-1', installationId: 'installation', actionId, requestId: 'action-1', target,
    authentication: { kind: 'account', tokenEpoch: 0 },
    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId: 'action-1', target, input }),
    sessionActionOrigin: { v: 1, caller, sourceTurnId: 'turn-1', callerPermissionMode: 'yolo', requestId: 'action-1',
      causalPermissionAuthority, actionRequestAttributionV1 },
    sessionActionSource: { machineId: 'machine-1', installationId: 'installation' },
  } });
  return { surface: 'agent', authority: 'account_automation', runtimeAccountId: 'alice',
    defaultSessionId: 's1', serverId: 'server-1', serverIdentityId: 'stable-home', actionRequestId: 'action-1',
    actionCaller: caller, callerPermissionMode: 'yolo', causalPermissionAuthority,
    sessionInputSource: { sourceSessionId: 's1', sourceTurnId: 'turn-1', via: 'action' },
    externalActionExecutionAuthorization: authorization, externalActionTarget: target,
    signExternalActionApprovalInput: args => signExternalActionApprovalInputV1({ authorizationToken: args.authorization.token,
      actionId: args.actionId, target: args.target, input: args.input, privateKey: key.secretKey,
      requesterConfirmation: args.requesterConfirmation, sessionTargetsV1: args.sessionTargetsV1 }),
    actionRequestAttributionV1,
    actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }),
  };
}

function sharedRequesterCurrentUiContext(input: unknown): ActionExecutorContext {
  const context = sharedRequesterContext('ui.current_context.command.invoke', input);
  const authorization = context.externalActionExecutionAuthorization;
  const sign = context.signExternalActionApprovalInput;
  if (!authorization || !sign) throw new Error('Expected admitted Session authorization');
  return {
    ...context,
    // The Session authorization remains bound to its source Session while the
    // client dispatcher targets the machine that currently owns the UI frame.
    externalActionTarget: { kind: 'machine', machineId: 'machine-1' },
    signExternalActionApprovalInput: args => {
      if (!isDeepStrictEqual(args.target, authorization.binding.target)) {
        throw new Error('approval_origin_unavailable');
      }
      return sign(args);
    },
  };
}

describe('createActionExecutor (approvals)', () => {
  it('carries the Team item shown in an Agent’s Account deletion approval to the answering App', async () => {
    const artifactId = 'account-deletion-approval';
    const actionId = 'account.delete';
    const input = { serverId: 'server-1', accountId: 'alice' };
    const teamItemsEnding = [{ artifactId: 'private-settings', name: 'Operations · private-settings' }];
    let stored: ApprovalRequestV2 | null = null;
    const received: unknown[] = [];
    const clientActionExecute: NonNullable<ActionExecutorDeps['clientActionExecute']> = async request => {
      const wire = UiActionDispatchRequestV1Schema.parse(JSON.parse(JSON.stringify(buildUiActionDispatchRequestV1(request))));
      received.push(wire.context);
      return { ok: true, result: { status: 'deleted', unconfirmedExternalSteps: [] } };
    };
    const executeOnApp = vi.fn(clientActionExecute);
    const executor = createExecutor({
      readAccountErasureReview: async () => ({ sharedEnvironments: [], teamItemsEnding }),
      approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId }; },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        if (!stored) throw new Error('Missing deletion approval');
        const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
        if (!transition.ok) return transition;
        stored = ApprovalRequestV2Schema.parse(request);
        return { ok: true };
      },
      clientActionExecute: executeOnApp,
    });
    const requested = await executor.execute(actionId, input, {
      surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' },
      runtimeAccountId: 'alice', serverId: 'server-1', serverIdentityId: 'stable-home',
    });
    expect(requested).toMatchObject({ ok: true, result: { artifactId, accountErasure: { teamItemsEnding } } });
    expect(executeOnApp).not.toHaveBeenCalled();
    const decided = await executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      runtimeAccountId: 'alice', serverId: 'server-1', serverIdentityId: 'stable-home',
    });
    expect(received).toMatchObject([{ accountErasureConsent: { reviewedTeamArtifactIds: ['private-settings'] } }]);
    expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
  });

  it('refuses an unknown approval kind at decision and replay without updating the artifact', async () => {
    // The artifact store may return persisted data from an unrecognized producer.
    const request = TargetActionApprovalRequestV1Schema.parse({
      v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'cli' }, requestedSurface: 'cli', qualifiedActionId: 'example.plugin/actions/run',
      input: {}, sourceCustody: { kind: 'development', registeredRootId: 'root' },
      policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), summary: 'Run',
    });
    const kind = 'unknown_approval_kind';
    const approvalsGet = vi.fn().mockResolvedValue({ ...request, kind });
    const approvalsUpdate = vi.fn().mockResolvedValue({ ok: true });
    const executor = createExecutor({ approvalsGet, approvalsUpdate });

    expect(await executor.execute('approval.request.decide', { artifactId: 'unknown', decision: 'approve' }))
      .toMatchObject({ ok: false, errorCode: 'approval_invalid' });

    const approved = TargetActionApprovalRequestV1Schema.parse({ ...request, status: 'approved', updatedAtMs: 2,
      decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' } });
    approvalsGet.mockResolvedValue({ ...approved, kind });
    expect(await executor.replayApprovedApprovalRequest({
      artifactId: 'unknown', callerAuthority: 'present_user',
      currentAccount: { accountId: 'alice', serverId: 'server-1', serverIdentityId: 'stable-home' },
    })).toMatchObject({ ok: false, effectAttempted: false, errorCode: 'approval_invalid' });
    expect(approvalsUpdate).not.toHaveBeenCalled();
  });

  it.each(['policy', 'explicit', 'missing-admitted-scope', 'guest-policy', 'guest-explicit'] as const)(
    'replays the built-in Environment Ask with its admitted scope (%s)', async scenario => {
      const actionId = 'deployments.cancel';
      const scope = { kind: 'environment' as const, environmentId: 'preview', inheritedEnvironmentId: 'template' };
      const environment = createDeploymentEnvironmentHeaderV1({ id: scope.environmentId, serverId: 'stable-home',
        purpose: 'preview', previewTemplateEnvironmentId: scope.inheritedEnvironmentId,
        previewRepositoryId: 'source-app', previewPullRequestId: '17', previewTargetLinkId: 'template-runtime' });
      const input = { serverId: environment.serverId, environmentId: environment.id,
        deploymentId: 'deployment', expectedReceiptRevision: 1 };
      const artifactId = 'environment-ask';
      const effects: ActionExecutorContext[] = [];
      const scopeReads: string[] = [];
      let stored: ApprovalRequestV2 | undefined;
      const deploymentAction: NonNullable<ActionExecutorDeps['deploymentAction']> = async (id, _input, context) => {
        expect(id).toBe(actionId);
        effects.push(context);
        return { ok: true, environmentId: environment.id, revision: environment.revision + 1, deploymentId: 'deployment',
          deploymentRevision: 1, state: 'outcome_unknown', cancellation: 'pending_controller' };
      };
      const executor = createExecutor({ deploymentAction,
        resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(deploymentAction, async ({ context }) => {
          scopeReads.push(context.runtimeAccountId ?? '');
          return { ok: true, environment: { id: environment.id, projectSourceId: environment.projectSourceId,
            purpose: 'preview', previewTemplateEnvironmentId: scope.inheritedEnvironmentId } };
        }),
        approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId }; },
        approvalsGet: async () => stored ?? null,
        approvalsUpdate: async ({ request, expectedStatus }) => {
          if (!stored) throw new Error('Missing Environment Ask');
          const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
          if (!transition.ok) return transition;
          stored = ApprovalRequestV2Schema.parse(request);
          return { ok: true };
        },
      });
      const guest = scenario === 'guest-policy' || scenario === 'guest-explicit';
      const shared = sharedRequesterContext(actionId, input);
      const source = { ...guest ? shared : sharedRequesterContext(actionId, input, { actionRequestAttributionV1: {
        ...shared.actionRequestAttributionV1!, requestRef: 'alice-input', requester: { serverId: 'server-1', accountId: 'alice' } } }),
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } }) };
      const created = scenario === 'explicit' || scenario === 'guest-explicit'
        ? await executor.execute('approval.request.create', { actionId, actionArgs: input,
            summary: 'Stop the preview deployment', createdBy: { surface: 'agent' } }, source)
        : await executor.execute(actionId, input, source);
      if (guest) {
        // Whatever runs the Environment is the Session owner's, so another person's turn is refused before anybody is asked.
        expect(created).toMatchObject({ ok: false, errorCode: 'machine_reach_denied' });
        expect(stored).toBeUndefined();
        expect(effects).toEqual([]);
        return;
      }
      expect(created, JSON.stringify(created)).toMatchObject({ ok: true, result: { artifactId } });
      expect(stored).toMatchObject({ status: 'open', environmentApprovalScope: scope });
      expect(stored).not.toHaveProperty('requesterConfirmation');
      if (!stored) throw new Error('Missing Environment Ask');
      expect(projectApprovalRequestForPublicRead(stored)).not.toHaveProperty('environmentApprovalScope');
      expect(scopeReads).toEqual(['alice']);
      expect(effects).toEqual([]);
      if (scenario === 'missing-admitted-scope') {
        const { environmentApprovalScope: _scope, ...earlierRequest } = stored;
        stored = ApprovalRequestV2Schema.parse(earlierRequest);
      }
      const result = await executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, {
        surface: 'ui', authority: 'present_user', runtimeAccountId: 'alice', serverId: 'server-1',
        serverIdentityId: 'stable-home', actionCaller: { kind: 'host' },
      });
      if (scenario === 'missing-admitted-scope') {
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'failed',
          execution: { ok: false, errorCode: 'approval_stale', effectAttempted: false } } });
      } else {
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
        expect(effects).toHaveLength(1);
        expect(effects[0]).toMatchObject({ runtimeAccountId: 'alice', actionCaller: { kind: 'session', sessionId: 's1' },
          actionRequestAttributionV1: { requester: { accountId: 'alice' } },
          presentUserApproval: { decidingAccountId: 'alice' } });
      }
      if (scenario === 'missing-admitted-scope') expect(effects).toEqual([]);
      expect(scopeReads).toEqual(['alice']);
    },
  );
  it.each(['generation', 'service', 'source', 'missing-carrier', 'invocation'] as const)('refuses mismatched signed logs Resource custody before creating a detached approval (%s)', async mismatch => {
    const actionId = 'machines.services.logs.read' as const;
    const input = getActionSpec(actionId).inputSchema.parse({ serverId: 'server-1', machineId: 'machine-1', serviceId: 'service' });
    const target = { kind: 'machine' as const, machineId: input.machineId };
    const envelope = { v: 1 as const, requestId: 'mismatched-logs-request', target, input,
      ...(mismatch === 'source' ? { resourceContinuation: MachineServiceLogsResourceContinuationV1Schema.parse({
        method: RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ,
        params: { machineId: input.machineId, resource: { hostRead: 'machines.services.logs', input,
          expectedGeneration: 'signed-generation', sourceRevision: 'signed-source' } },
      }) } : { machineServiceLogsGeneration: { expectedGeneration: 'signed-generation' } }) };
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(42));
    const authorization: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'home-admitted-logs-root', binding: {
      accountId: 'account', custodianAccountId: 'account', authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: 'plain', serverIdentityId: 'stable-home', machineId: input.machineId,
      installationId: 'installation', actionId, requestId: mismatch === 'invocation' ? 'another-invocation' : envelope.requestId, target,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
    } };
    const lifetime = new AbortController();
    const coordinator = createBlockingApprovalCoordinator();
    let announceWaiter!: () => void;
    const waiterReady = new Promise<void>(resolve => { announceWaiter = resolve; });
    let stored: ApprovalRequest | null = null;
    let nativeReads = 0;
    // Only Artifact persistence and native log IO are substituted. The real
    // approval owner must reject broken private custody before either boundary.
    const executor = createExecutor({
      approvalsCreate: async ({ request }) => { stored = ApprovalRequestSchema.parse(request); return { artifactId: 'unsafe-detached-logs' }; },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        if (!stored) throw new Error('Missing logs approval');
        const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
        if (!transition.ok) return transition;
        stored = ApprovalRequestSchema.parse(request);
        coordinator.notifyApprovalUpdated({ artifactId: 'unsafe-detached-logs', request: stored });
        return { ok: true };
      },
      approvalsWaitForDecision: async args => {
        const pending = coordinator.waitForDecision(args);
        announceWaiter();
        const decision = await pending;
        return { ...decision, request: ApprovalRequestSchema.parse(decision.request) };
      },
      machineServiceLogsRead: async () => { nativeReads++; return { kind: 'unavailable', reason: 'unavailable' }; },
    });
    const admittedInput = mismatch === 'service' ? { ...input, serviceId: 'different-service' } : input;
    const pending = executor.execute(actionId, admittedInput, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: input.serverId, serverIdentityId: 'stable-home', runtimeAccountId: 'account',
        actionRequestId: envelope.requestId, signal: lifetime.signal, originalActionEnvelope: envelope,
        externalActionExecutionAuthorization: authorization, externalActionTarget: target,
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } } }),
        signExternalActionApprovalInput: args => signExternalActionApprovalInputV1({ authorizationToken: args.authorization.token,
          actionId: args.actionId, target: args.target, input: args.input, privateKey: keys.secretKey }),
        ...(mismatch === 'missing-carrier' ? {} : { machineServiceLogsResource: {
          expectedGeneration: mismatch === 'generation' ? 'different-generation' : 'signed-generation',
          ...(mismatch === 'source' ? { sourceRevision: 'different-source' } : {}),
        } }),
    });
    try {
      const admission = await Promise.race([
        pending.then(result => ({ kind: 'completed' as const, result })),
        waiterReady.then(() => ({ kind: 'waiting' as const })),
      ]);
      expect(admission).toMatchObject({ kind: 'completed', result: { ok: false, errorCode: 'approval_context_unavailable' } });
      expect(stored).toBeNull();
      expect(nativeReads).toBe(0);
    } finally { lifetime.abort(); coordinator.dispose(); await pending.catch(() => {}); }
  });

  it.each([
    { outcome: 'read', sourceRevision: undefined },
    { outcome: 'read', sourceRevision: 'source' },
    { outcome: 'read-normalized', sourceRevision: undefined },
    { outcome: 'cancel-after-decision', sourceRevision: undefined },
    { outcome: 'token-mismatch', sourceRevision: undefined },
    { outcome: 'binding-mismatch', sourceRevision: undefined },
    { outcome: 'detached', sourceRevision: undefined },
  ] as const)(
    'retains signed terminal-origin native logs Resource until authenticated approval ($outcome, source $sourceRevision)', async ({ outcome, sourceRevision }) => {
      const actionId = 'machines.services.logs.read' as const;
      const rawInput = { serverId: 'server-1', machineId: 'machine-1', serviceId: outcome === 'read-normalized' ? ' service ' : 'service' };
      const input = getActionSpec(actionId).inputSchema.parse(rawInput);
      const target = { kind: 'machine' as const, machineId: input.machineId };
      const envelope = { v: 1 as const, requestId: 'logs-request', target, input: rawInput,
        machineServiceLogsGeneration: { expectedGeneration: 'generation' } };
      const keys = installationKeyPairFixture(new Uint8Array(32).fill(41));
      const authorization: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'home-admitted-logs-root', binding: {
        accountId: 'account', custodianAccountId: 'account', authentication: { kind: 'terminal', tokenEpoch: 1 },
        accountEncryptionMode: 'plain', serverIdentityId: 'stable-home', machineId: input.machineId,
        installationId: 'installation', actionId, requestId: envelope.requestId, target,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      } };
      const lifetime = new AbortController();
      const coordinator = createBlockingApprovalCoordinator();
      let stored: ApprovalRequest | null = null;
      let announceWaiter!: () => void;
      const waiterReady = new Promise<void>(resolve => { announceWaiter = resolve; });
      let nativeReads = 0;
      let originChecks = 0;
      let disposed = false;
      const subscription = { dispose() { disposed = true; } };
      let accepted: Readonly<{ dispose(): void | Promise<void> }> | undefined;
      const emitted: unknown[] = [];
      const page = { kind: 'page' as const, page: { sourceRevision: 'source', text: 'admitted logs', nextCursor: null, truncated: false } };
      // Artifact persistence, authenticated Home verification and native log IO
      // are boundaries; signatures, approval transitions and the coordinator stay real.
      const executor = createExecutor({
        approvalsCreate: async ({ request }) => { stored = ApprovalRequestSchema.parse(request); return { artifactId: 'logs-approval' }; },
        approvalsGet: async () => stored,
        approvalsUpdate: async ({ request, expectedStatus }) => {
          if (!stored) throw new Error('Missing logs approval');
          const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
          if (!transition.ok) return transition;
          stored = ApprovalRequestSchema.parse(request);
          coordinator.notifyApprovalUpdated({ artifactId: 'logs-approval', request: stored });
          if (outcome === 'cancel-after-decision' && request.status === 'approved') lifetime.abort();
          return { ok: true };
        },
        approvalsResolveBlockingDecision: args => coordinator.resolveBlockingDecision(args),
        approvalsWaitForDecision: async args => {
          const pending = coordinator.waitForDecision(args);
          announceWaiter();
          const decision = await pending;
          if ((outcome === 'token-mismatch' || outcome === 'binding-mismatch') && decision.request.v === 2) {
            const origin = decision.request.executionOriginV1;
            const authorization = origin.externalActionExecutionAuthorization;
            if (!authorization) throw new Error('Missing signed logs origin');
            // An editable Artifact cannot substitute a different requester
            // root after the authenticated ingress released the bound waiter.
            stored = ApprovalRequestSchema.parse({ ...decision.request, executionOriginV1: { ...origin,
              externalActionExecutionAuthorization: outcome === 'token-mismatch'
                ? { ...authorization, token: 'different-root' }
                : { ...authorization, binding: { ...authorization.binding, requestId: 'different-request' } },
            } });
            return { ...decision, request: stored };
          }
          return { ...decision, request: ApprovalRequestSchema.parse(decision.request) };
        },
        isApprovalExecutionOriginCurrent: async ({ origin, request }) => {
          originChecks++;
          return Boolean(!lifetime.signal.aborted && origin.target && origin.externalActionInputSignature
          && origin.externalActionExecutionAuthorization?.token === authorization.token
          && isDeepStrictEqual(origin.externalActionExecutionAuthorization.binding, authorization.binding)
          && verifyExternalActionApprovalInputV1({ authorizationToken: authorization.token, actionId: request.actionId,
            target: origin.target, input: request.actionArgs, publicKey: keys.publicKey, signature: origin.externalActionInputSignature }));
        },
        machineServiceLogsRead: async ({ input: readInput, context }) => {
          nativeReads++;
          expect(readInput).toEqual(input);
          // Strict Artifact decoding cannot recreate the original ingress's
          // private authorization facets; the exact live object must survive.
          expect(context.externalActionExecutionAuthorization).toBe(authorization);
          const observation = context.machineServiceLogsResource?.observation;
          observation?.accept(subscription);
          observation?.emit(page);
          return page;
        },
      });
      // A terminal-origin Resource is automation even when its mounted observer
      // uses the UI surface. It must retain agent approval, not native UI consent.
      const context: ActionExecutorContext = { surface: 'ui', authority: 'account_automation', actionCaller: { kind: 'host' },
        serverId: input.serverId, serverIdentityId: 'stable-home', runtimeAccountId: 'account',
        actionRequestId: envelope.requestId, signal: lifetime.signal, originalActionEnvelope: envelope,
        externalActionExecutionAuthorization: authorization, externalActionTarget: target,
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } } }),
        signExternalActionApprovalInput: args => signExternalActionApprovalInputV1({ authorizationToken: args.authorization.token,
          actionId: args.actionId, target: args.target, input: args.input, privateKey: keys.secretKey }),
        machineServiceLogsResource: { expectedGeneration: 'generation', ...(sourceRevision ? { sourceRevision } : {}), observation: {
          signal: lifetime.signal, emit: value => emitted.push(value), retire() {}, accept: value => { accepted = value; },
        } },
      };
      const pending = executor.execute(actionId, input, context);
      try {
        const admission = await Promise.race([
          pending.then(result => ({ kind: 'completed' as const, result })),
          waiterReady.then(() => ({ kind: 'waiting' as const })),
        ]);
        expect(admission).toEqual({ kind: 'waiting' });
        expect(nativeReads).toBe(0);
        if (admission.kind !== 'waiting') return;
        expect(stored).toMatchObject({ approval: { flow: 'blocking' }, executionOriginV1: {
          surface: 'ui', authority: 'account_automation',
          externalActionExecutionAuthorization: authorization,
        } });
        if (outcome === 'detached') {
          if (!stored) throw new Error('Missing logs approval');
          const approved = ApprovalRequestSchema.parse({ ...stored, status: 'approved',
            decision: { kind: 'approve', authority: 'present_user', decidedAtMs: stored.updatedAtMs },
          });
          stored = approved;
          coordinator.notifyApprovalUpdated({ artifactId: 'logs-approval', request: approved });
          expect(await executor.replayApprovedApprovalRequest({ artifactId: 'logs-approval' }))
            .toMatchObject({ ok: false, effectAttempted: false, errorCode: 'approval_origin_unavailable',
              details: { reason: 'live_invocation_unavailable' } });
          expect(await executor.replayApprovedApprovalRequest({ artifactId: 'logs-approval', callerAuthority: 'present_user' }))
            .toMatchObject({ ok: false, effectAttempted: false, errorCode: 'approval_origin_unavailable',
              details: { reason: 'live_invocation_unavailable' } });
          expect(coordinator.getLiveWaiterCount('logs-approval')).toBe(1);
          expect(nativeReads).toBe(0);
          expect(accepted).toBeUndefined();
          return;
        }
        const decision = await executor.execute('approval.request.decide', { artifactId: 'logs-approval', decision: 'approve' }, {
          surface: 'ui', authority: 'account_automation', serverId: input.serverId, serverIdentityId: 'stable-home',
          runtimeAccountId: 'account', actionCaller: { kind: 'host' },
        });
        if (outcome === 'cancel-after-decision') {
          expect(decision).toMatchObject({ ok: false, effectAttempted: false });
          expect(stored).toMatchObject({ status: 'approved' });
          expect(ApprovalRequestSchema.parse(stored).execution).toBeUndefined();
        } else expect(decision).toMatchObject({ ok: true });
        const result = await pending;
        if (outcome === 'cancel-after-decision' || outcome === 'token-mismatch' || outcome === 'binding-mismatch') {
          expect(result).toMatchObject({ ok: false });
          expect(nativeReads).toBe(0);
          expect(accepted).toBeUndefined();
        } else {
          expect(result).toEqual({ ok: true, result: page });
          expect(nativeReads).toBe(1);
          // The signed Home root is admitted once, before the executing claim.
          expect(originChecks).toBe(1);
          expect(accepted).toBe(subscription);
          expect(emitted).toEqual([page]);
          await accepted?.dispose();
          expect(disposed).toBe(true);
        }
      } finally {
        lifetime.abort();
        coordinator.dispose();
        await pending.catch(() => {});
        await accepted?.dispose();
      }
    });

  it.each(['open', 'approved'] as const)('refuses a retained personless Workflow %s card before decision or replay effects', async status => {
    let effects = 0;
    let writes = 0;
    const stored = ApprovalRequestV2Schema.parse({ v: 2, status, createdAtMs: 1, updatedAtMs: 2,
      createdBy: { surface: 'agent' }, requestedSurface: 'agent', actionId: 'discussion.post', summary: 'Retained Workflow post',
      actionArgs: { discussionId: 'discussion', localId: 'retained-post',
        content: { v: 1, parts: [{ t: 'text', text: 'Retained output' }] } },
      ...(status === 'approved' ? { decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2 } } : {}),
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', serverId: 'server-1',
        accountId: 'alice', machineId: 'machine-1', actionId: 'discussion.post', requestId: 'retained-invocation',
        caller: { kind: 'workflowRun', runId: 'retained-personless', authorization: {
          principal: { kind: 'host' }, admittedPermissionCeiling: 'default',
        } } },
    });
    const executor = createExecutor({ approvalsGet: async () => stored,
      approvalsUpdate: async () => { writes++; return { ok: true }; },
      discussionAction: async () => { effects++; throw new Error('A personless card cannot execute'); },
    });
    const result = status === 'approved'
      ? await executor.replayApprovedApprovalRequest({ artifactId: 'retained-card', callerAuthority: 'present_user',
        currentAccount: { accountId: 'alice', serverId: 'server-1', serverIdentityId: 'server-1' } })
      : await executor.execute('approval.request.decide', { artifactId: 'retained-card', decision: 'approve' },
        { surface: 'ui', authority: 'present_user', serverId: 'server-1', runtimeAccountId: 'alice' });
    expect(result).toMatchObject({ ok: false, errorCode: 'approval_requester_unavailable' });
    expect(effects).toBe(0); expect(writes).toBe(0);
  });

  it.each(['starter', 'missing', 'foreign-account', 'foreign-home'] as const)(
    'binds Sessionless Workflow approval to its authenticated Account starter (%s)', async kind => {
      let stored: ApprovalRequest | null = null;
      let effects = 0;
      let cards = 0;
      const executor = createExecutor({
        approvalsCreate: async ({ request }) => { cards++; stored = ApprovalRequestSchema.parse(request); return { artifactId: 'starter-approval' }; },
        approvalsGet: async () => stored,
        approvalsUpdate: async ({ request }) => { stored = ApprovalRequestSchema.parse(request); return { ok: true }; },
        discussionAction: async () => { effects++; return { v: 1, serverId: 'server-1', messageSeq: 1, message: {
          id: 'published', discussionId: 'discussion', localId: 'workflow-post', seq: 1, authorAccountId: null,
          accountActor: null, producerV1: null, content: { v: 1, parts: [{ t: 'text', text: 'Workflow output' }] },
          mentionedAccountIds: [], createdAt: 1,
          messageRef: { kind: 'discussion', discussion: { serverId: 'server-1', discussionId: 'discussion' }, messageId: 'published' },
        } }; },
      });
      const starter = { requestRef: 'authenticated-start', requester: {
        serverId: kind === 'foreign-home' ? 'other-home' : 'server-1',
        accountId: kind === 'foreign-account' ? 'bob' : 'alice',
      } };
      const caller = { kind: 'workflowRun' as const, runId: 'workflow-person', authorization: {
        principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const,
      }, ...(kind === 'missing' ? {} : { authenticatedStarterV1: starter }) };
      const input = getActionSpec('discussion.post').inputSchema.parse({ discussionId: 'discussion', localId: 'workflow-post',
        content: { v: 1, parts: [{ t: 'text', text: 'Workflow output' }] }, mentionedSessionIds: [] });
      const result = await executor.execute('discussion.post', input, { surface: 'agent', authority: 'account_automation',
        runtimeAccountId: 'alice', serverId: 'server-1', defaultSessionId: undefined, sessionListAccess: undefined, actionCaller: caller });
      if (kind !== 'starter') {
        expect(result).toMatchObject({ ok: false, errorCode: 'approval_requester_unavailable' });
        expect(cards).toBe(0); expect(effects).toBe(0); return;
      }
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'starter-approval' } });
      expect(stored).toMatchObject({ executionOriginV1: { caller: { authenticatedStarterV1: starter } } });
      expect(cards).toBe(1); expect(effects).toBe(0);
      const decide = (accountId: string) => executor.execute('approval.request.decide', { artifactId: 'starter-approval', decision: 'approve' },
        { surface: 'ui', authority: 'present_user', serverId: 'server-1', runtimeAccountId: accountId });
      expect(await decide('bob')).toMatchObject({ ok: false, errorCode: 'present_user_required' });
      expect(effects).toBe(0);
      expect(await decide('alice')).toMatchObject({ ok: true });
      expect(await decide('alice')).toMatchObject({ ok: true });
      expect(effects).toBe(1);
    });

  it.each(['policy', 'explicit'] as const)('refuses a detached Workflow danger approval without inventing a Session (%s)', async path => {
    let cards = 0;
    let effects = 0;
    const executor = createExecutor({
      approvalsCreate: async () => { cards++; return { artifactId: 'must-not-create' }; },
      executionRunPermissionRespond: async () => { effects++; return { ok: true }; },
    });
    const context: ActionExecutorContext = { surface: 'agent', authority: 'account_automation',
      runtimeAccountId: 'alice', serverId: 'server-1', executionRunWorkflowRunId: 'workflow-1',
      defaultSessionId: undefined, sessionListAccess: undefined, actionCaller: { kind: 'plugin', pluginId: 'example.workflow-agent',
        contributionLocalId: 'agent', occurrenceId: 'agent-occurrence',
        sourceCustody: { kind: 'development', registeredRootId: 'agent-root' } } };
    const input = { runId: 'native-run', requestId: 'permission-1', approved: true };
    const result = path === 'policy'
      ? await executor.execute('execution.run.permission.respond', input, context)
      : await executor.execute('approval.request.create', { actionId: 'execution.run.permission.respond',
        actionArgs: input, summary: 'Approve native permission', createdBy: { surface: 'agent' } }, context);
    expect(result).toMatchObject({ ok: false, errorCode: 'approval_requester_unavailable' });
    expect(cards).toBe(0);
    expect(effects).toBe(0);
  });

  it.each(['direct', 'nested', 'explicit'] as const)('refuses a personless Workflow danger Action before artifacts or effects (%s)', async path => {
    let cards = 0;
    let appends = 0;
    const workflowRunId = '41414141-4141-4141-8141-414141414164';
    const workflowCaller = { kind: 'workflowRun' as const, runId: workflowRunId, authorization: {
      principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const,
    } };
    const executor = createExecutor({
      approvalsCreate: async () => { cards++; return { artifactId: 'must-not-create' }; },
      discussionAction: async () => { appends++; return {}; },
    });
    const caller = path !== 'nested' ? workflowCaller : { kind: 'plugin' as const, pluginId: 'example.workflow-action',
      contributionLocalId: 'action', occurrenceId: 'workflow-action-occurrence',
      sourceCustody: { kind: 'development' as const, registeredRootId: 'workflow-action-root' }, initiatingCaller: workflowCaller };
    const input = getActionSpec('discussion.post').inputSchema.parse({
      discussionId: '41414141-4141-4141-8141-414141414165', localId: '41414141-4141-4141-8141-414141414166',
      content: { v: 1, parts: [{ t: 'text', text: 'Workflow output' }] }, mentionedSessionIds: [],
    });
    const context: ActionExecutorContext = { surface: 'agent', authority: 'account_automation',
      runtimeAccountId: 'alice', serverId: 'server-1', executionRunWorkflowRunId: workflowRunId,
      defaultSessionId: 'trigger-origin', actionCaller: caller };
    const result = path === 'explicit'
      ? await executor.execute('approval.request.create', { actionId: 'discussion.post', actionArgs: input,
        summary: 'Publish Workflow output', createdBy: { surface: 'agent' } }, context)
      : await executor.execute('discussion.post', input, context);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'approval_requester_unavailable' });
    expect(cards).toBe(0);
    expect(appends).toBe(0);
  });

  it.each(['policy', 'explicit'] as const)('refuses Workflow requester consent without a signed binding (%s)', async path => {
    const requests: ApprovalRequest[] = [];
    const appends: unknown[] = [];
    const executor = createExecutor({ approvalsCreate: async ({ request }) => {
      requests.push(request); return { artifactId: 'must-not-create' };
    }, discussionAction: async request => {
      // The Session takes part, so only the missing binding can refuse the post.
      if (request.actionId === 'discussion.participants.list') return { discussionId: 'discussion', ownerAccountId: 'alice', access: 'owner',
        grants: [], participants: [{ participant: { kind: 'session', sessionId: 's1' }, answerPolicy: 'when_addressed', createdAt: 1 }] };
      appends.push(request); return {};
    } });
    const input = getActionSpec('discussion.post').inputSchema.parse({
      discussionId: 'discussion', localId: 'workflow-post', content: { v: 1, parts: [{ t: 'text', text: 'Workflow output' }] },
      mentionedSessionIds: [],
    });
    const context: ActionExecutorContext = { surface: 'agent', authority: 'account_automation',
      runtimeAccountId: 'alice', serverId: 'server-1', defaultSessionId: 's1',
      actionCaller: { kind: 'workflowRun', runId: 'workflow-person', authorization: {
        principal: { kind: 'host' }, admittedPermissionCeiling: 'default',
      } }, actionRequestAttributionV1: { requestRef: 'person-input', requester: { serverId: 'server-1', accountId: 'bob' },
        persona: { serverId: 'server-1', sessionId: 's1' }, origin: null },
    };
    const result = path === 'policy' ? await executor.execute('discussion.post', input, context)
      : await executor.execute('approval.request.create', { actionId: 'discussion.post', actionArgs: input,
        summary: 'Publish Workflow output', createdBy: { surface: 'agent' } }, context);
    expect(result).toMatchObject({ ok: false, errorCode: 'approval_requester_unavailable' });
    // Bob is known; only the way to ask him is missing. The refusal must not send him back to sign in.
    expect(result).toMatchObject({ error: APPROVAL_REQUESTER_NOT_ASKABLE_MESSAGE_V1 });
    expect(requests).toEqual([]);
    expect(appends).toEqual([]);
  });

  it('keeps an attributed person-started Workflow danger approval available', async () => {
    const requests: ApprovalRequest[] = [];
    const executor = createExecutor({ approvalsCreate: async ({ request }) => {
      requests.push(ApprovalRequestSchema.parse(request)); return { artifactId: 'person-workflow-approval' };
    } });
    const input = getActionSpec('discussion.post').inputSchema.parse({
      discussionId: '41414141-4141-4141-8141-414141414165', localId: '41414141-4141-4141-8141-414141414166',
      content: { v: 1, parts: [{ t: 'text', text: 'Workflow output' }] }, mentionedSessionIds: [],
    });
    expect(await executor.execute('discussion.post', input, {
      surface: 'agent', authority: 'account_automation', runtimeAccountId: 'alice', serverId: 'server-1',
      actionCaller: { kind: 'workflowRun', runId: 'workflow-person', authorization: {
        principal: { kind: 'host' }, admittedPermissionCeiling: 'default',
      } }, actionRequestAttributionV1: { requestRef: 'person-input', requester: { serverId: 'server-1', accountId: 'alice' },
        persona: { serverId: 'server-1', sessionId: 's1' }, origin: null },
    })).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'person-workflow-approval' } });
    expect(requests).toHaveLength(1);
  });

  it.each(['approve', 'reject', 'cancel'] as const)('refuses subjectless requester-only %s on attribution-absent V1 history', async decision => {
    const row = ApprovalRequestV1Schema.parse({ v: 1, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'mcp', sessionId: 's1' }, requestedSurface: 'mcp', actionId: 'session.message.send',
      actionArgs: { sessionId: 's1', message: 'hello' }, summary: 'Send message' });
    const transitions: ApprovalRequest[] = [];
    const executor = createExecutor({ approvalsGet: async () => row,
      approvalsUpdate: async ({ request }) => { transitions.push(request); return { ok: true }; } });
    expect(await executor.execute('approval.request.decide', { artifactId: 'legacy', decision }, {
      surface: 'rpc', authority: 'present_user', runtimeAccountId: 'alice', requesterApprovalDecision: { sessionId: 's1',
        actor: { kind: 'accountUser', accountId: 'bob', relationship: 'sharedApprover' }, isCurrent: async () => true },
    })).toMatchObject({ ok: false, errorCode: 'approval_requester_unavailable' });
    expect(transitions).toEqual([]);
  });

  it.each(['approve', 'reject', 'cancel'] as const)('refuses subjectless requester-only %s on Alice ordinary Run approval', async decision => {
    const actionId = 'execution.run.permission.respond';
    const input = { runId: 'alice-run', requestId: 'alice-permission', approved: true };
    const source = sharedRequesterContext(actionId, input);
    const ownerSource = sharedRequesterContext(actionId, input, { actionRequestAttributionV1: { ...source.actionRequestAttributionV1!,
      requestRef: 'alice-input', requester: { serverId: 'server-1', accountId: 'alice' } } });
    let row: ApprovalRequestV2 | null = null;
    const effects: ActionExecutorContext[] = [];
    const executor = createExecutor({
      approvalsCreate: async ({ request }) => { row = ApprovalRequestV2Schema.parse(request); return { artifactId: 'alice-own-run' }; },
      approvalsGet: async () => row,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        if (!row) throw new Error('Missing approval');
        const transition = decideApprovalRequestTransition(row, request, { expectedStatus });
        if (!transition.ok) return transition;
        row = ApprovalRequestV2Schema.parse(request);
        return { ok: true };
      },
      executionRunPermissionRespond: async (_input, context) => { effects.push(context); return { ok: true }; },
    });
    expect(await executor.execute(actionId, input, ownerSource))
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'alice-own-run' } });
    expect(row).not.toHaveProperty('requesterConfirmation');
    expect(await executor.execute('approval.request.decide', { artifactId: 'alice-own-run', decision }, {
      surface: 'rpc', authority: 'present_user', runtimeAccountId: 'alice', requesterApprovalDecision: { sessionId: 's1',
        actor: { kind: 'accountUser', accountId: 'bob', relationship: 'sharedApprover' }, isCurrent: async () => true },
    })).toMatchObject({ ok: false, errorCode: 'approval_requester_unavailable' });
    expect(row).toMatchObject({ status: 'open' });
    expect(effects).toEqual([]);
    // Alice's own Account-person proof remains sufficient for the same row.
    expect(await executor.execute('approval.request.decide', { artifactId: 'alice-own-run', decision }, {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: 'alice',
      serverId: 'server-1', serverIdentityId: 'stable-home',
    })).toMatchObject({ ok: true, result: { status: decision === 'approve' ? 'executed' : decision === 'reject' ? 'rejected' : 'canceled' } });
    expect(effects).toHaveLength(decision === 'approve' ? 1 : 0);
  });

  it.each(['owner', 'requester', 'recovery', 'shared-owner', 'shared-recovery'] as const)('refuses subjectless retained unknown/shared V2 (%s)', async route => {
    const recovery = route.endsWith('recovery');
    const actionId = route === 'requester' ? 'execution.run.permission.respond' : 'session.message.send';
    const input = route === 'requester' ? { runId: 'alice-run', requestId: 'alice-permission', approved: true }
      : { sessionId: 's1', message: 'hello' };
    const source = sharedRequesterContext(actionId, input);
    const context = sharedRequesterContext(actionId, input, { actionRequestAttributionV1: { ...source.actionRequestAttributionV1!,
      requester: route.startsWith('shared-') ? source.actionRequestAttributionV1!.requester : null } });
    const origin = buildApprovalExecutionOriginV1({ actionId, input, context, targetSessionId: 's1' });
    if (!origin?.externalActionExecutionAuthorization || !origin.target || !origin.externalActionInputSignature) {
      throw new Error('Missing signed historical origin');
    }
    expect(verifyExternalActionApprovalInputV1({ authorizationToken: origin.externalActionExecutionAuthorization.token,
      actionId, target: origin.target, input, signature: origin.externalActionInputSignature,
      publicKey: installationKeyPairFixture(new Uint8Array(32).fill(39)).publicKey })).toBe(true);
    let row = ApprovalRequestV2Schema.parse({ ...createApprovalRequest(recovery ? 'approved' : 'open'),
      actionId, requestedSurface: 'agent', actionArgs: input, executionOriginV1: origin });
    const effects: ActionExecutorContext[] = [];
    const executor = createExecutor({ approvalsGet: async () => row, approvalsUpdate: async ({ request, expectedStatus }) => {
      const transition = decideApprovalRequestTransition(row, request, { expectedStatus });
      if (!transition.ok) return transition;
      row = ApprovalRequestV2Schema.parse(request);
      return { ok: true };
    }, sessionSendMessage: async ({ context }) => { effects.push(context); return { status: 'accepted', localId: 'retained-unknown' }; },
    executionRunPermissionRespond: async (_input, context) => { effects.push(context); return { ok: true }; } });
    const decisionContext: ActionExecutorContext = { surface: route === 'requester' ? 'rpc' : 'ui', authority: 'present_user',
      actionCaller: { kind: 'host' }, serverId: 'server-1', serverIdentityId: 'stable-home', runtimeAccountId: 'alice',
      ...(route === 'requester' ? { requesterApprovalDecision: { sessionId: 's1',
        actor: { kind: 'accountUser', accountId: 'bob', relationship: 'sharedApprover' }, isCurrent: async () => true } } : {}) };
    const result = recovery
      ? await executor.replayApprovedApprovalRequest({ artifactId: 'retained-unknown', callerAuthority: 'present_user',
        currentAccount: { accountId: 'alice', serverId: 'server-1', serverIdentityId: 'stable-home' } })
      : await executor.execute('approval.request.decide', { artifactId: 'retained-unknown', decision: 'approve' }, decisionContext);
    expect(result).toMatchObject({ ok: false, errorCode: 'approval_requester_unavailable' });
    expect(effects).toEqual([]);
    expect(row.status).toBe(recovery ? 'approved' : 'open');
    // Refusing new execution must not erase a settled historical receipt.
    row = ApprovalRequestV2Schema.parse({ ...row, ...createApprovalRequest('executed'),
      actionId, requestedSurface: 'agent', actionArgs: input, executionOriginV1: origin });
    expect(await executor.replayApprovedApprovalRequest({ artifactId: 'retained-unknown', callerAuthority: 'present_user',
      currentAccount: { accountId: 'alice', serverId: 'server-1', serverIdentityId: 'stable-home' } }))
      .toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
    expect(effects).toEqual([]);
  });

  it.each(['policy', 'explicit'] as const)('refuses unknown requester %s consent without falling back to the Bot owner', async route => {
    const requests: ApprovalRequest[] = [];
    const effects: ActionExecutorContext[] = [];
    const executor = createExecutor({
      approvalsCreate: async ({ request }) => { requests[0] = ApprovalRequestV2Schema.parse(request); return { artifactId: 'unknown-requester' }; },
      approvalsGet: async () => requests[0] ?? null,
      approvalsUpdate: async ({ request }) => { requests[0] = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
      sessionSendMessage: async ({ context }) => { effects.push(context); return { status: 'accepted', localId: 'unknown-input' }; },
    });
    const input = { sessionId: 's1', message: 'hello' };
    const source = sharedRequesterContext('session.message.send', input);
    const context = sharedRequesterContext('session.message.send', input,
      { actionRequestAttributionV1: { ...source.actionRequestAttributionV1!, requester: null } });
    const created = route === 'policy'
      ? await executor.execute('session.message.send', input, context)
      : await executor.execute('approval.request.create', { actionId: 'session.message.send', actionArgs: input,
        summary: 'Send message', createdBy: { surface: 'agent' } }, context);
    expect(created, JSON.stringify(created)).toMatchObject({ ok: false, errorCode: 'approval_requester_unavailable' });
    expect(requests).toEqual([]);
    expect(effects).toEqual([]);
    expect(await executor.execute('session.message.send', input, { ...context,
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'session.message.send': ['agent'] } }) }))
      .toMatchObject({ ok: true });
    expect(requests).toEqual([]);
    expect(effects).toHaveLength(1);
  });

  it('accepts the delegated Voice decision for an existing public-link request without a second tap', async () => {
    const actionId = 'artifact.public_link.create';
    let row = createApprovalRequest('open', { actionId,
      actionArgs: getActionSpec(actionId).inputSchema.parse({ artifactId: '11111111-1111-4111-8111-111111111111' }) });
    const transitions: ApprovalRequest[] = [];
    const executor = createExecutor({ approvalsGet: async () => row,
      approvalsUpdate: async ({ request }) => { row = request; transitions.push(request); return { ok: true }; } });
    await executor.execute('approval.request.decide', { artifactId: 'public-link-voice', decision: 'approve' }, {
      surface: 'voice', authority: 'present_user', runtimeAccountId: 'alice', actionCaller: { kind: 'host' },
    });
    expect(transitions[0]).toMatchObject({ status: 'approved', decision: {
      kind: 'approve', authority: 'present_user', decidingAccountId: 'alice',
    } });
  });

  // Public-link approval needs no extra confirmation (owner ruling 2026-10-16/10-29):
  // a person approves directly; Voice without the person's approval setting cannot.
  it.each([
    { context: { surface: 'voice', authority: 'account_automation', actionCaller: { kind: 'host' } }, approves: false },
    { context: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } }, approves: true },
  ] satisfies { context: ActionExecutorContext; approves: boolean }[])('decides a public-link request by ordinary decision authority (%j)', async ({ context, approves }) => {
    const actionId = 'artifact.public_link.create';
    const row = createApprovalRequest('open', { actionId,
      actionArgs: getActionSpec(actionId).inputSchema.parse({ artifactId: '11111111-1111-4111-8111-111111111111' }) });
    const transitions: ApprovalRequest[] = [];
    const executor = createExecutor({ approvalsGet: async () => row,
      approvalsUpdate: async ({ request }) => { transitions.push(request); return { ok: true }; } });
    const decided = await executor.execute('approval.request.decide', { artifactId: 'public-link-voice', decision: 'approve' }, context);
    if (approves) {
      expect(decided).not.toMatchObject({ ok: false, errorCode: 'present_user_required' });
      expect(transitions[0]).toMatchObject({ status: 'approved', decision: { kind: 'approve', authority: 'present_user' } });
    } else {
      expect(decided).toMatchObject({ ok: false, errorCode: 'present_user_required' });
      expect(transitions).toEqual([]);
    }
  });

  it('keeps a retained public-link request with the Account owner when the shared requester confirms it', async () => {
    const actionId = 'artifact.public_link.create';
    const actionArgs = getActionSpec(actionId).inputSchema.parse({ artifactId: '11111111-1111-4111-8111-111111111111' });
    const requesterConfirmation = { requestRef: 'bob-input', requesterAccountId: 'bob',
      personaSessionRef: { serverId: 'server-1', sessionId: 's1' }, executionAccountId: 'alice',
      inputDigest: computeActionInputApprovalDigestV1(actionId, actionArgs) };
    const executionOriginV1 = buildApprovalExecutionOriginV1({ actionId, input: actionArgs,
      context: sharedRequesterContext(actionId, actionArgs), targetSessionId: 's1', requesterConfirmation });
    if (!executionOriginV1) throw new Error('Expected signed public-link origin');
    const request = ApprovalRequestV2Schema.parse({ ...createApprovalRequest(), actionId, actionArgs,
      requestedSurface: 'agent', executionOriginV1, requesterConfirmation });
    const transitions: ApprovalRequest[] = [];
    const executor = createExecutor({ approvalsGet: async () => request,
      approvalsUpdate: async ({ request }) => { transitions.push(request); return { ok: true }; } });
    expect(await executor.execute('approval.request.decide', { artifactId: 'public-link-approval', decision: 'approve' }, {
      surface: 'rpc', authority: 'present_user', runtimeAccountId: 'alice', requesterApprovalDecision: { sessionId: 's1',
        actor: { kind: 'accountUser', accountId: 'bob', relationship: 'sharedApprover' }, isCurrent: async () => true },
    })).toMatchObject({ ok: true, result: { status: 'failed', execution: { ok: false, errorCode: 'permission_denied' } } });
  });

  it.each([false, true])('keeps detached Run person authority separate from requester consent (shared requester: %s)', async shared => {
    const actionId = 'execution.run.permission.respond';
    const actionArgs = { runId: 'alice-run', requestId: 'alice-permission', approved: true };
    const source = sharedRequesterContext(actionId, actionArgs);
    const requests: ApprovalRequestV2[] = [];
    const effects: ActionExecutorContext[] = [];
    const executor = createExecutor({
      // Artifact persistence and the detached Run process transport are boundaries.
      approvalsCreate: async ({ request }) => { requests[0] = ApprovalRequestV2Schema.parse(request); return { artifactId: 'run-approval' }; },
      approvalsGet: async () => requests[0] ?? null,
      approvalsUpdate: async ({ request: next, expectedStatus }) => {
        const transition = decideApprovalRequestTransition(requests[0], next, { expectedStatus });
        if (!transition.ok) return transition;
        requests[0] = ApprovalRequestV2Schema.parse(next);
        return { ok: true };
      },
      executionRunPermissionRespond: async (_input, context) => { effects.push(context); return { ok: true }; },
    });
    expect(await executor.execute(actionId, actionArgs,
      shared ? source : sharedRequesterContext(actionId, actionArgs, { actionRequestAttributionV1: undefined })))
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'run-approval' } });
    expect(requests[0]).toMatchObject({ status: 'open', actionId, actionArgs,
      ...(shared ? { requesterConfirmation: { requesterAccountId: 'bob', executionAccountId: 'alice' } } : {}) });
    expect(effects).toEqual([]);
    const result = await executor.execute('approval.request.decide', { artifactId: 'run-approval', decision: 'approve' }, {
      surface: shared ? 'rpc' : 'ui', authority: 'present_user', runtimeAccountId: 'alice',
      serverId: 'server-1', serverIdentityId: 'stable-home', actionCaller: { kind: 'host' },
      ...(shared ? { requesterApprovalDecision: { sessionId: 's1',
        // Bob's proof grants invocation of this Bot only, not Alice's detached Run.
        actor: { kind: 'accountUser' as const, accountId: 'bob', relationship: 'sharedApprover' as const },
        isCurrent: async () => true } } : {}),
    });
    if (shared) {
      expect(effects).toEqual([]);
      expect(requests[0]).toMatchObject({ status: 'failed', execution: { ok: false, errorCode: 'present_user_required' } });
    } else {
      expect(result).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
      expect(effects).toHaveLength(1);
      expect(effects[0]).toMatchObject({ authority: 'present_user', runtimeAccountId: 'alice' });
    }
  });

  it.each(['ui', 'agent'] as const)('leaves the target of a push from %s to Git, also when the repository cannot be read', async surface => {
    const snapshot = ScmWorkingSnapshotSchema.parse({ projectKey: 'work', fetchedAt: 1, capabilities: createScmCapabilities(), hasConflicts: false, entries: [],
      repo: { isRepo: true, rootPath: '/work', backendId: 'git', mode: '.git', remotes: [{ name: 'studio' }] },
      branch: { head: 'main', upstream: 'studio/main', ahead: 1, behind: 0, detached: false },
      totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0, includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 } });
    for (const answer of [{ success: false, error: 'offline' }, { success: true, snapshot }]) {
      const asked: ApprovalRequest[] = [];
      const executor = createExecutor({
        approvalsCreate: async ({ request }) => { asked.push(request); return { artifactId: 'push' }; },
        scmActionExecute: async () => answer,
      });
      expect(await executor.execute('scm.remote.push', { cwd: '/work' }, { surface, authority: 'account_automation', defaultSessionId: 's1',
        serverId: 'server-1', actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'scm.remote.push': { approvalRequiredSurfaces: ['ui', 'agent'] } } }) }))
        .toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
      expect(asked).toMatchObject([{ actionArgs: { cwd: '/work' } }]);
      expect(asked[0]!.actionArgs).not.toHaveProperty('remote');
    }
  });

  it('reads a spoken push back with the remote and branch that Git has configured', async () => {
    const snapshot = ScmWorkingSnapshotSchema.parse({ projectKey: 'work', fetchedAt: 1, capabilities: createScmCapabilities(), hasConflicts: false, entries: [],
      repo: { isRepo: true, rootPath: '/work', backendId: 'git', mode: '.git', remotes: [{ name: 'team' }, { name: 'team/upstream' }] },
      branch: { head: 'main', upstream: 'team/upstream/main', upstreamTarget: { remote: 'team/upstream', branch: 'main' }, ahead: 1, behind: 0, detached: false },
      totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0, includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 } });
    const asked: ApprovalRequest[] = [];
    const executor = createExecutor({
      approvalsCreate: async ({ request }) => { asked.push(request); return { artifactId: 'push' }; },
      scmActionExecute: async () => ({ success: true, snapshot }),
    });
    expect(await executor.execute('scm.remote.push', { cwd: '/work' }, { surface: 'voice', authority: 'account_automation', defaultSessionId: 's1', serverId: 'server-1',
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'scm.remote.push': { approvalRequiredSurfaces: ['voice'] } } }) }))
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(asked).toMatchObject([{ actionArgs: { remote: 'team/upstream', branch: 'main' } }]);
  });

  it.each([
    ['names the request\u2019s own folder when the repository may not be read', { cwd: '/home/ada/field-guide' }, 'child_not_derived', { name: 'field-guide', branch: null }],
    ['names nothing when the request has no folder of its own', { cwd: '.' }, 'child_not_derived', undefined],
    ['names nothing when the folder is not a repository', { cwd: '/home/ada/field-guide' }, 'NOT_REPOSITORY', undefined],
  ])('asks about a commit from the CLI and %s', async (_case, place, errorCode, scmRepository) => {
    const actionId = 'scm.commit.create';
    const asked: ApprovalRequest[] = [];
    const executor = createExecutor({
      approvalsCreate: async ({ request }) => { asked.push(request); return { artifactId: 'commit' }; },
      scmActionExecute: async () => ({ ok: false, errorCode, error: errorCode }),
    });
    expect(await executor.execute(actionId, { ...place, message: 'Add a page', scope: { kind: 'all-pending' } }, { surface: 'cli', authority: 'account_automation',
      serverId: 'server-1', actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['cli'] } } }) }))
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect((asked[0]!.preview as { scmRepository?: unknown }).scmRepository).toEqual(scmRepository);
  });

  it('approves a guest\u2019s commit after their turn with the name of the message that asked, and keeps no name in the Ask', async () => {
    const actionId = 'scm.commit.create';
    const input = { cwd: '/work', message: 'Guest change', scope: { kind: 'all-pending' as const } };
    const turn = { sessionId: 's1', accountId: 'bob', messageId: 'bob-input' };
    let row: ApprovalRequestV2 | null = null;
    const commits: unknown[] = [];
    const asked: unknown[] = [];
    let named = true;
    const executor = createExecutor({
      approvalsCreate: async ({ request }) => { row = ApprovalRequestV2Schema.parse(request); return { artifactId: 'bob-commit' }; },
      approvalsGet: async () => row,
      approvalsUpdate: async ({ request: next, expectedStatus }) => {
        const transition = decideApprovalRequestTransition(row!, next, { expectedStatus });
        if (!transition.ok) return transition;
        row = ApprovalRequestV2Schema.parse(next);
        return { ok: true };
      },
      hasRequesterGitIdentity: async of => { asked.push(of); return named; },
      scmActionExecute: async ({ actionId: id, input: request }) => { if (id === actionId) commits.push(request); return { success: true, commitSha: 'a'.repeat(40) }; },
    });
    const ask = async () => expect(await executor.execute(actionId, input, sharedRequesterContext(actionId, input)))
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'bob-commit' } });
    const approve = async (by: 'bob' | 'alice' = 'bob', surface: 'rpc' | 'ui' = 'rpc') => await executor.execute('approval.request.decide', { artifactId: 'bob-commit', decision: 'approve' }, {
      surface, authority: 'present_user', runtimeAccountId: 'alice', serverId: 'server-1', serverIdentityId: 'stable-home',
      ...(by === 'bob' ? { requesterApprovalDecision: { sessionId: 's1', actor: { kind: 'accountUser' as const, accountId: 'bob', relationship: 'sharedApprover' as const }, isCurrent: async () => true } } : {}),
    });
    await ask();
    expect(row).toMatchObject({ actionArgs: { gitIdentityOfTurn: turn } });
    // The owner of the Session can't answer for Bob; the Ask stays open for him.
    for (const surface of ['rpc', 'ui'] as const) expect(await approve('alice', surface)).toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect([row, commits]).toMatchObject([{ status: 'open' }, []]);
    expect(await approve()).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(commits).toEqual([expect.objectContaining({ gitIdentityOfTurn: turn })]);
    expect(JSON.stringify(row)).not.toMatch(/"(?:gitIdentity|sealedGitIdentityV1)"/);
    // The message is gone by the time Bob approves.
    await ask();
    named = false;
    expect(await approve()).toMatchObject({ ok: true, result: { status: 'failed', execution: { ok: false, errorCode: 'permission_denied' } } });
    expect(commits).toHaveLength(1);
    expect(new Set(asked.map(of => JSON.stringify(of)))).toEqual(new Set([JSON.stringify(turn)]));
  });

  it('defaults the admitted shared request outward effect to requester confirmation and respects its Action waiver', async () => {
    let stored: ApprovalRequest | null = null;
    const effects: ActionExecutorContext[] = [];
    const executor = createExecutor({
      approvalsCreate: async ({ request }) => { stored = request; return { artifactId: 'bob-confirmation' }; },
      sessionSendMessage: async ({ context }) => { effects.push(context); return { status: 'accepted', localId: 'waived' }; },
    });
    const input = { sessionId: 's1', message: 'hello' };
    const sourceContext = sharedRequesterContext('session.message.send', input);
    const context = { ...sharedRequesterContext('session.message.send', input, { actionRequestAttributionV1: {
      ...sourceContext.actionRequestAttributionV1!, persona: { serverId: 'server-1', sessionId: 'manager-on-another-machine' },
    } }), serverId: 'executor-local-home-profile' };
    const { externalActionExecutionAuthorization: _authorization, signExternalActionApprovalInput: _sign,
      actionCaller: _caller, sessionInputSource: _source, callerPermissionMode: _mode, causalPermissionAuthority: _ceiling, ...unsigned } = context;
    expect(await executor.execute('session.message.send', input, { ...unsigned, surface: 'mcp' }))
      .toMatchObject({ ok: false, errorCode: 'approval_requester_unavailable' });
    expect(stored).toBeNull();
    expect(effects).toEqual([]);
    const created = await executor.execute('session.message.send', input, context);
    expect(created, JSON.stringify(created))
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'bob-confirmation' } });
    expect(stored).toMatchObject({ requesterConfirmation: { requestRef: 'bob-input', requesterAccountId: 'bob',
      executionAccountId: 'alice', personaSessionRef: { serverId: 'executor-local-home-profile', sessionId: 's1' } },
      executionOriginV1: { actionRequestAttributionV1: { persona: { sessionId: 'manager-on-another-machine' } } } });
    expect(effects).toEqual([]);
    stored = null;
    expect(await executor.execute('session.message.send', input, { ...context,
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'session.message.send': ['agent'] } }) }))
      .toMatchObject({ ok: true });
    expect(stored).toBeNull();
    expect(effects).toHaveLength(1);
    expect(effects[0]).toMatchObject({ runtimeAccountId: 'alice' });
    expect(effects[0].presentUserApproval).toBeUndefined();
  });

  it.each([true, false])('admits the shared requester decision and origin once per approved execution (requester current: %s)', async requesterCurrent => {
    const input = { sessionId: 's1', message: 'hello' };
    let row: ApprovalRequestV2 | null = null;
    const effects: ActionExecutorContext[] = [];
    let originChecks = 0;
    const executor = createExecutor({
      approvalsCreate: async ({ request }) => { row = ApprovalRequestV2Schema.parse(request); return { artifactId: 'bob-confirmation' }; },
      approvalsGet: async () => row,
      approvalsUpdate: async ({ request: next, expectedStatus }) => {
        if (!row) throw new Error('Missing approval');
        const transition = decideApprovalRequestTransition(row, next, { expectedStatus });
        if (!transition.ok) return transition;
        row = ApprovalRequestV2Schema.parse(next);
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: async () => { originChecks++; return true; },
      sessionSendMessage: async ({ context }) => { effects.push(context); return { status: 'accepted', localId: 'confirmed' }; },
    });
    expect(await executor.execute('session.message.send', input, sharedRequesterContext('session.message.send', input)))
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'bob-confirmation' } });
    let proofChecks = 0;
    const result = await executor.execute('approval.request.decide', { artifactId: 'bob-confirmation', decision: 'approve' }, {
      surface: 'rpc', authority: 'present_user', runtimeAccountId: 'alice', serverId: 'server-1', serverIdentityId: 'stable-home',
      requesterApprovalDecision: { sessionId: 's1',
        actor: { kind: 'accountUser', accountId: 'bob', relationship: 'sharedApprover' },
        isCurrent: async () => { proofChecks++; return requesterCurrent; } },
    });
    if (requesterCurrent) {
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'executed' } });
      expect(effects).toHaveLength(2);
      expect(effects[0]).toMatchObject({ runtimeAccountId: 'alice' });
      expect(effects[1]).toMatchObject({ runtimeAccountId: 'alice', serverIdentityId: 'stable-home',
        surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' } });
      expect(effects[1].presentUserApproval).toBeUndefined();
      // One admission at the executing boundary; the claim, replay preparation
      // and effect consume it instead of re-deciding the same facts.
      expect({ proofChecks, originChecks }).toEqual({ proofChecks: 2, originChecks: 1 });
    } else {
      expect(result).toMatchObject({ ok: false, errorCode: 'approval_stale' });
      expect(effects).toEqual([]);
      expect(row).toMatchObject({ status: 'open' });
    }
  });

  describe('an external sender Ask (a Channel message has no Happier requester)', () => {
    // The sender's record names the Home by its identity; the daemon's own id for it ('server-1') is a different string.
    const channelCause = (sessionId = 's1', serverId = 'stable-home') => ({ actionRequestAttributionV1: { requestRef: 'channel-input',
      requester: null, persona: { serverId, sessionId }, origin: null } });
    const input = { sessionId: 's1', message: 'hello' };
    const setup = (extraDeps: Partial<ActionExecutorDeps> = {}) => {
      let row: ApprovalRequestV2 | null = null;
      // The decision also tells the Session its outcome; only the Action's own message is the effect.
      const effects: string[] = [];
      const executor = createExecutor({
        approvalsCreate: async ({ request }) => { row = ApprovalRequestV2Schema.parse(request); return { artifactId: 'owner-ask' }; },
        approvalsGet: async () => row,
        approvalsUpdate: async ({ request: next }) => {
          if (!row) throw new Error('Missing approval');
          const transition = decideApprovalRequestTransition(row, next);
          if (!transition.ok) return transition;
          row = ApprovalRequestV2Schema.parse(next);
          return { ok: true };
        },
        isApprovalExecutionOriginCurrent: async () => true,
        sessionSendMessage: async ({ message }) => { if (message === input.message) effects.push(message); return { status: 'accepted', localId: 'confirmed' }; },
        ...extraDeps,
      });
      return { executor, effects, row: () => row };
    };
    const owner = (authority: 'present_user' | 'account_automation' = 'present_user', runtimeAccountId = 'alice'): ActionExecutorContext => ({
      surface: 'rpc', authority, runtimeAccountId, serverId: 'server-1', serverIdentityId: 'stable-home' });

    it.each([
      ['approve', 's1'], ['reject', 's1'], ['approve', 's2'], ['reject', 's2'],
    ] as const)('asks the Session owner once and %s decides the one effect (message to %s)', async (decision, target) => {
      const { executor, effects, row } = setup();
      const input = { sessionId: target, message: 'hello' };
      const asked = await executor.execute('session.message.send', input, sharedRequesterContext('session.message.send', input, channelCause(), true, target));
      expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'owner-ask' } });
      expect(effects).toEqual([]);
      const result = await executor.execute('approval.request.decide', { artifactId: 'owner-ask', decision }, owner());
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
      expect(effects).toEqual(decision === 'approve' ? [input.message] : []);
      expect(row()).toMatchObject({ status: decision === 'approve' ? 'executed' : 'rejected' });
    });

    it('takes the Home identity from origin preparation when the context does not carry it yet', async () => {
      const { executor, row } = setup({ prepareApprovalExecutionOriginContext: async () => ({ serverIdentityId: 'stable-home' }) });
      const context = { ...sharedRequesterContext('session.message.send', input, channelCause(), true), serverIdentityId: undefined };
      expect(await executor.execute('session.message.send', input, context))
        .toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'owner-ask' } });
      expect(row()).toMatchObject({ status: 'open', executionOriginV1: { serverIdentityId: 'stable-home' } });
    });

    it.each([
      ['an Agent', 'account_automation', 'alice'],
      ['another Account', 'present_user', 'bob'],
    ] as const)('does not let %s decide the Ask', async (_name, authority, accountId) => {
      const { executor, effects, row } = setup();
      await executor.execute('session.message.send', input, sharedRequesterContext('session.message.send', input, channelCause(), true));
      expect(await executor.execute('approval.request.decide', { artifactId: 'owner-ask', decision: 'approve' }, owner(authority, accountId)))
        .toMatchObject({ ok: false, errorCode: 'present_user_required' });
      expect(effects).toEqual([]);
      expect(row()).toMatchObject({ status: 'open' });
    });

    it.each([
      ['no recognised external sender', channelCause(), false],
      ['a cause admitted by another Session', channelCause('s2'), true],
      ['a cause naming another Home', channelCause('s1', 'server-1'), true],
    ] as const)('still refuses to ask for %s', async (_name, cause, externalSender) => {
      const { executor, effects, row } = setup();
      expect(await executor.execute('session.message.send', input, sharedRequesterContext('session.message.send', input, cause, externalSender)))
        .toMatchObject({ ok: false, errorCode: 'approval_requester_unavailable' });
      expect(row()).toBeNull();
      expect(effects).toEqual([]);
    });
  });

  it('names approval creation when the requester approval cannot be sealed, without running the effect', async () => {
    const effects: ActionExecutorContext[] = [];
    const executor = createExecutor({
      approvalsCreate: async () => { throw new AccountRecipientKeyUnavailableError('encryption_inconsistent'); },
      sessionSendMessage: async ({ context }) => { effects.push(context); return { status: 'accepted', localId: 'unexpected' }; },
    });
    const input = { sessionId: 's1', message: 'hello' };
    const result = await executor.execute('session.message.send', input, sharedRequesterContext('session.message.send', input));
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'recipient_key_unavailable', effectAttempted: false,
      details: { reason: 'encryption_inconsistent' },
      failureCause: { phase: 'approval.artifact_create', errorCode: 'recipient_key_unavailable' } });
    expect(effects).toEqual([]);
  });

  it('lets a fresh shared current-context command reach the resolved Action approval owner', async () => {
    const input = { commandId: 'current-ui:frame-b:continue' };
    const innerApproval = {
      kind: 'approval_request_created',
      artifactId: 'account-home-continuation-approval',
      actionId: 'account.home_continuation.invoke',
    };
    const uiCurrentContextAction = vi.fn(async () => ({ ok: true as const, result: innerApproval }));
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'must-not-create-outer-approval' }));
    const executor = createExecutor({
      uiCurrentContextAction,
      approvalsCreate,
    });

    await expect(executor.execute('ui.current_context.command.invoke', input, sharedRequesterCurrentUiContext(input)))
      .resolves.toEqual({ ok: true, result: innerApproval });
    expect(uiCurrentContextAction).toHaveBeenCalledWith(expect.objectContaining({
      actionId: 'ui.current_context.command.invoke', input,
    }));
    expect(approvalsCreate).not.toHaveBeenCalled();
  });

  it('returns the typed stale refusal from the current-context owner before any outer approval', async () => {
    const input = { commandId: 'current-ui:frame-a:continue' };
    const stale = { ok: false as const, errorCode: 'unsupported_action', error: 'stale_surface' };
    const uiCurrentContextAction = vi.fn(async () => stale);
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'must-not-create-outer-approval' }));
    const executor = createExecutor({
      uiCurrentContextAction,
      approvalsCreate,
    });

    await expect(executor.execute('ui.current_context.command.invoke', input, sharedRequesterCurrentUiContext(input)))
      .resolves.toEqual({ ...stale, requestId: 'action-1' });
    expect(uiCurrentContextAction).toHaveBeenCalledWith(expect.objectContaining({
      actionId: 'ui.current_context.command.invoke', input,
    }));
    expect(approvalsCreate).not.toHaveBeenCalled();
  });

  it("tells a Bot's requester that a shared check was left out, also when another computer carries out the decision", async () => {
    const input = { command: 'printf bot' };
    const target = { kind: 'machine' as const, machineId: 'machine-1' };
    const { signExternalActionApprovalInput: _sign, externalActionExecutionAuthorization: source, ...asked } =
      sharedRequesterContext('machines.command.run', input);
    if (!source) throw new Error('Expected admitted Session authorization');
    const key = installationKeyPairFixture(new Uint8Array(32).fill(39));
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ ...source, binding: { ...source.binding, target,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId: 'action-1', target, input }) } });
    const requests: ApprovalRequest[] = [];
    const subject = { kind: 'machine' as const, serverId: 'stable-home', machineId: 'machine-1' };
    const executor = createExecutor({
      approvalsCreate: async ({ request }) => { requests.push(request as ApprovalRequest); return { artifactId: 'bot-approval' }; },
      actionAutomations: createActionAutomationPortV1({ accountId: 'alice', settle: async () => undefined, seed: async () => ({ v: 1, rows: [
        { automationId: 'shared-automation', triggerId: 'shared-trigger', triggerRevision: 1, workflowId: 'shared-workflow',
          workflowRevision: 1, ownerAccountId: 'bob', reachesOthers: true, actionIds: ['machines.command.run'], phase: 'before', mode: 'wait',
          onFailure: 'ask', subjectKind: subject.kind, subjectKey: automationSubjectKeyV1(subject, 'shared-workflow') }] }) }),
    });
    const result = await executor.execute('machines.command.run', input, { ...asked, externalActionTarget: target,
      defaultSessionMachineId: 'machine-1', externalActionExecutionAuthorization: authorization,
      signExternalActionApprovalInput: args => signExternalActionApprovalInputV1({ authorizationToken: args.authorization.token,
        actionId: args.actionId, target: args.target, input: args.input, privateKey: key.secretKey,
        requesterConfirmation: args.requesterConfirmation, sessionTargetsV1: args.sessionTargetsV1 }) });
    expect(requests, JSON.stringify(result)).toHaveLength(1);
    expect(requests[0], JSON.stringify(requests[0])).toMatchObject({ requesterConfirmation: { requesterAccountId: 'bob' }, automaticChecks: { notices: [
      { code: 'action_automation_skipped', reason: 'actorConsentUnavailableForRequester',
        automationId: 'shared-automation', triggerId: 'shared-trigger', workflowId: 'shared-workflow' }] } });

    // The requester's own app hands the decision to the computer that asked; its answer holds the result alone.
    const executed = { ok: true as const, result: { ok: true as const, status: 'executed' as const } };
    const requester = createExecutor({ approvalsGet: async () => requests[0], approvalRequestApprovedReplay: async () => executed });
    await expect(requester.execute('approval.request.decide', { artifactId: 'bot-approval', decision: 'approve' })).resolves.toEqual({
      ...executed, automationNotices: [expect.objectContaining({ code: 'action_automation_skipped',
        reason: 'actorConsentUnavailableForRequester', triggerId: 'shared-trigger' })] });
  });

  it.each([
    { automaticChecks: false, status: 'executed' },
    { automaticChecks: true, status: 'executed' },
    { automaticChecks: false, status: 'outcome_unknown' },
  ])('binds a shared Bot decision to Bob while replay retains Alice and rejoins the same effect ($status, checks: $automaticChecks)', async ({ automaticChecks, status }) => {
    const original = createApprovalRequest();
    if (original.v !== 2) throw new Error('Expected current approval');
    const requesterConfirmation = { requestRef: 'bob-input', requesterAccountId: 'bob',
        personaSessionRef: { serverId: 'server-1', sessionId: 's1' }, executionAccountId: 'alice',
        inputDigest: computeActionInputApprovalDigestV1(original.actionId, original.actionArgs) };
    const executionOriginV1 = buildApprovalExecutionOriginV1({ actionId: original.actionId, input: original.actionArgs,
      context: sharedRequesterContext(original.actionId, original.actionArgs), targetSessionId: 's1', requesterConfirmation });
    if (!executionOriginV1) throw new Error('Expected signed shared origin');
    let request: ApprovalRequest = ApprovalRequestV2Schema.parse({ ...original, requestedSurface: 'agent', executionOriginV1, requesterConfirmation,
      ...(automaticChecks ? { automaticChecks: { phase: 'consent', humanApprovalRequired: true, selectionStatus: 'ready',
        subjects: [], selected: [], consents: [], runs: [], results: [],
        notices: [{ code: 'action_automation_skipped', reason: 'actorConsentUnavailableForRequester',
          automationId: 'shared-automation', triggerId: 'shared-trigger', workflowId: 'shared-workflow' }] } } : {}),
    });
    const effects: Array<{ message: string; accountId: string | undefined }> = [];
    const credentialUses = [{ v: 1 as const, kind: 'connected_account' as const, label: 'Personal GitHub',
      owner: { kind: 'account' as const, accountId: 'alice' }, service: { pluginId: 'example.service', localId: 'github' },
      why: { kind: 'purpose_binding' as const, purpose: { consumer: { pluginId: 'example.worker', localId: 'publish' }, purpose: 'repository-write' }, target: 'account' as const },
      currentness: { kind: 'current_at_materialization' as const } },
      { v: 1 as const, kind: 'team_resource' as const, label: 'Acme GitHub',
        owner: { kind: 'team' as const, teamId: 'acme' }, service: { pluginId: 'example.service', localId: 'github' },
        why: { kind: 'purpose_binding' as const, purpose: { consumer: { pluginId: 'example.worker', localId: 'publish' }, purpose: 'repository-write' }, target: 'account' as const },
        currentness: { kind: 'current_at_materialization' as const, resourceRevision: 7 } }];
    let entitled = true;
    const executor = createExecutor({ approvalsGet: async () => request,
      actionAutomations: createActionAutomationPortV1({ accountId: 'alice', seed: async () => ({ v: 1, rows: [] }),
        settle: async () => undefined }),
      approvalsUpdate: async ({ request: next, expectedStatus }) => {
        const transition = decideApprovalRequestTransition(request, next, { expectedStatus });
        if (!transition.ok) return transition;
        request = ApprovalRequestV2Schema.parse(next);
        return { ok: true };
      },
      sessionSendMessage: async ({ message, context }) => {
        // Session transport is this Protocol executor's external effect port;
        // CLI owner tests prove these events come from actual credential admission.
        for (const use of credentialUses) context?.recordOperationCredentialUse?.(use);
        effects.push({ message, accountId: context?.runtimeAccountId });
        if (status === 'outcome_unknown') return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown', effectAttempted: true };
        return { status: 'accepted', localId: 'one-effect' };
      },
    });
    const input = { artifactId: 'shared-bot-approval', decision: 'approve' };
    const decisionContext = (accountId: string): ActionExecutorContext => ({ surface: 'rpc', authority: 'present_user',
      runtimeAccountId: 'alice', requesterApprovalDecision: { sessionId: 's1',
        actor: { kind: 'accountUser', accountId, relationship: 'sharedApprover' }, isCurrent: async () => entitled } });
    expect(await executor.execute('approval.request.decide', input, decisionContext('carol')))
      .toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(request.status).toBe('open');
    expect(effects).toEqual([]);
    expect(await executor.execute('approval.request.decide', input, { surface: 'agent', authority: 'account_automation',
      defaultSessionId: 'other-session', actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'approval.request.decide': ['agent'] } }) }))
      .toMatchObject({ ok: false, errorCode: 'present_user_required' });
    entitled = false;
    expect(await executor.execute('approval.request.decide', input, decisionContext('bob')))
      .toMatchObject({ ok: false, errorCode: 'approval_stale' });
    expect(request.status).toBe('open');
    entitled = true;
    const admittedRequest = request;
    request = { ...request, actionArgs: { sessionId: 's1', message: 'changed after preview' } };
    expect(await executor.execute('approval.request.decide', input, decisionContext('bob')))
      .toMatchObject({ ok: false, errorCode: 'approval_stale' });
    expect(effects).toEqual([]);
    request = admittedRequest;
    const decided = await executor.execute('approval.request.decide', input, decisionContext('bob'));
    expect(decided).toMatchObject({ ok: true, result: { status } });
    expect(request).toMatchObject({ decision: { authority: 'present_user', decidingAccountId: 'bob' } });
    expect(request.execution).toMatchObject({ operationCredentialUses: credentialUses });
    expect(decided).toMatchObject({ result: { execution: { operationCredentialUses: credentialUses } } });
    expect(request.executionOriginV1.actionRequestAttributionV1).toEqual(executionOriginV1.actionRequestAttributionV1);
    expect(effects).toEqual([{ message: 'hello', accountId: 'alice' }]);
    if (status === 'outcome_unknown') {
      expect(request).toMatchObject({ status, actionArgs: {}, execution: { ok: false,
        errorCode: 'outcome_unknown', effectAttempted: true } });
      expect(await executor.execute('approval.request.decide', input, decisionContext('carol')))
        .toMatchObject({ ok: false, errorCode: 'present_user_required' });
    }
    expect(await executor.execute('approval.request.decide', input, decisionContext('bob'))).toEqual(decided);
    expect(effects).toHaveLength(1);
    expect(await executor.replayApprovedApprovalRequest({ artifactId: 'shared-bot-approval', callerAuthority: 'present_user' }))
      .toMatchObject({ ok: false, errorCode: 'present_user_required' });
  });

  it('preserves requester consent when signed Session admission refuses before the claim', async () => {
    const original = createApprovalRequest();
    if (original.v !== 2) throw new Error('Expected current approval');
    const requesterConfirmation = { requestRef: 'bob-input', requesterAccountId: 'bob',
      personaSessionRef: { serverId: 'server-1', sessionId: 's1' }, executionAccountId: 'alice',
      inputDigest: computeActionInputApprovalDigestV1(original.actionId, original.actionArgs) };
    const executionOriginV1 = buildApprovalExecutionOriginV1({ actionId: original.actionId, input: original.actionArgs,
      context: sharedRequesterContext(original.actionId, original.actionArgs), targetSessionId: 's1', requesterConfirmation });
    if (!executionOriginV1) throw new Error('Expected signed shared origin');
    let request = ApprovalRequestV2Schema.parse({ ...original, requestedSurface: 'agent', executionOriginV1, requesterConfirmation });
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'must-not-send' }));
    const failureCause = { phase: 'home.authorization.source_after_principal', errorClass: 'HttpStatusError',
      errorCode: 'action_forbidden', httpStatus: 401 };
    const executor = createExecutor({
      isApprovalExecutionOriginCurrent: async ({ reportStale }) => {
        reportStale?.('session_changed', failureCause);
        return false;
      },
      approvalsGet: async () => request,
      approvalsUpdate: async ({ request: next, expectedStatus }) => {
        const transition = decideApprovalRequestTransition(request, next, { expectedStatus });
        if (!transition.ok) return transition;
        request = ApprovalRequestV2Schema.parse(next);
        return { ok: true };
      },
      sessionSendMessage,
    });
    const context: ActionExecutorContext = { surface: 'rpc', authority: 'present_user', runtimeAccountId: 'alice',
      requesterApprovalDecision: { sessionId: 's1', actor: { kind: 'accountUser', accountId: 'bob', relationship: 'sharedApprover' },
        isCurrent: async () => true } };

    const decided = await executor.execute('approval.request.decide',
      { artifactId: 'shared-bot-stale-approval', decision: 'approve' }, context);

    expect(decided).toMatchObject({ ok: false,
      effectAttempted: false, errorCode: 'approval_stale', details: { reason: 'session_changed' }, failureCause,
    });
    expect(request).toMatchObject({ status: 'approved', decision: {
      kind: 'approve', authority: 'present_user', decidingAccountId: 'bob',
    } });
    expect(request.execution).toBeUndefined();
    expect(sessionSendMessage).not.toHaveBeenCalled();
    expect(await executor.execute('approval.request.decide',
      { artifactId: 'shared-bot-stale-approval', decision: 'approve' }, context)).toEqual(decided);
    expect(sessionSendMessage).not.toHaveBeenCalled();
  });

  it.each([true, false])('returns a strict decision receipt for an ACP catalog approval (write succeeds: %s)', async succeeds => {
    const backend = { id: 'approval-agent', name: 'approval-agent', title: 'Approval agent',
      launch: { kind: 'command', command: 'approval-agent', args: ['--acp'] } };
    let stored: ApprovalRequest | null = null;
    let settings: unknown = { v: 2, backends: [] };
    const executor = createExecutor({
      // Artifact IO and Account catalog persistence are the system boundaries.
      approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'catalog-approval' }; },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        if (!stored) throw new Error('missing_approval');
        const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
        if (!transition.ok) return transition;
        stored = ApprovalRequestV2Schema.parse(request);
        return { ok: true };
      },
      updateAccountAcpCatalogSettings: async ({ mutate }) => {
        if (!succeeds) return { ok: false, errorCode: 'catalog_write_failed', error: 'catalog_write_failed' };
        settings = mutate(settings);
        return { ok: true, revision: 1 };
      },
    });
    const created = await executor.execute('agents.acp.backends.upsert', { backend }, { surface: 'cli', authority: 'account_automation',
      actionCaller: { kind: 'host' } });
    expect(created, JSON.stringify(created)).toMatchObject({ ok: true,
      result: { kind: 'approval_request_created', artifactId: 'catalog-approval' } });
    const decided = await executor.execute('approval.request.decide', { artifactId: 'catalog-approval', decision: 'approve' });
    expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: succeeds ? 'executed' : 'failed',
      execution: succeeds ? { ok: true, result: { backend: { id: backend.id }, revision: 1 } }
        : { ok: false, errorCode: 'catalog_write_failed' } } });
    if (!decided.ok) throw new Error(decided.errorCode);
    expect(getActionSpec('approval.request.decide').outputSchema!.safeParse(decided.result).success).toBe(true);
    expect(ApprovalRequestV2Schema.parse(stored).status).toBe(succeeds ? 'executed' : 'failed');
    expect(settings).toMatchObject({ backends: succeeds ? [expect.objectContaining({ id: backend.id })] : [] });
    // Re-observation must retain the settled result and never reapply the write.
    expect(await executor.execute('approval.request.decide', { artifactId: 'catalog-approval', decision: 'approve' }))
      .toEqual(decided);
  });

  it.each(['teams.invitations.create', 'teams.invitations.reissue'] as const)(
    'keeps signed %s bearer output out of the original Agent invocation', async actionId => {
      const caller = { kind: 'session' as const, sessionId: 'source', starterDepth: 0, turnDepth: 0 };
      const target = { kind: 'machine' as const, machineId: 'source-machine' };
      const input = getActionSpec(actionId).inputSchema.parse(actionId.endsWith('create')
        ? { v: 1, teamId: 'team', role: 'member', historyAccess: 'from_membership', recipientEmail: null, requestKey: 'create-request' }
        : { v: 1, teamId: 'team', invitationId: 'old-invitation', recipientEmail: null, requestKey: 'reissue-request' });
      const signing = installationKeyPairFixture(new Uint8Array(32).fill(29));
      const authorization: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'signed-proposal-fixture', binding: {
        serverIdentityId: 'stable-home', accountId: 'account', authentication: { kind: 'account', tokenEpoch: 0 },
        machineId: target.machineId, custodianAccountId: 'account', installationId: 'installation',
        actionId, requestId: 'proposal-request', target,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId: 'proposal-request', target, input }),
        sessionActionOrigin: { v: 1, caller, sourceTurnId: 'turn', callerPermissionMode: null, requestId: 'proposal-request' },
        sessionActionSource: { machineId: target.machineId, installationId: 'installation' },
      } };
      let stored: ApprovalRequest | null = null;
      const contexts: ActionExecutorContext[] = [];
      const observations: unknown[] = [];
      const invitation = { id: 'invitation', teamId: 'team', state: 'active', role: 'member',
        historyAccess: 'from_membership', recipientEmailMask: null, expiresAt: 2, createdAt: 1,
        createdByAccountId: 'account', acceptedByAccountId: null, lastEmailDelivery: null };
      const joinUrl = 'https://home.invalid/join/live-result-sentinel';
      const output = actionId.endsWith('create') ? { invitation, joinUrl }
        : { previous: { ...invitation, id: 'old-invitation', state: 'revoked' }, replacement: invitation, joinUrl };
      // The Artifact store, authenticated Home verifier and HTTP effect are process boundaries.
      const deps = {
        approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'signed-invitation' }; },
        approvalsGet: async () => stored,
        approvalsUpdate: async ({ request, expectedStatus }) => {
          if (!stored) throw new Error('missing_approval');
          const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
          if (!transition.ok) return transition;
          stored = ApprovalRequestV2Schema.parse(request);
          return { ok: true as const };
        },
        isApprovalExecutionOriginCurrent: async ({ origin, request }) => Boolean(origin.target && origin.externalActionInputSignature
          && verifyExternalActionApprovalInputV1({ authorizationToken: authorization.token, actionId: request.actionId,
            target: origin.target, input: request.actionArgs, publicKey: signing.publicKey, signature: origin.externalActionInputSignature })),
        homeDomainAction: async ({ input: effectInput, context }) => {
          contexts.push(context);
          if (!isDeepStrictEqual(effectInput, input)) {
            return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
          }
          return output;
        },
        sessionSendMessage: async request => { observations.push(request); return { status: 'accepted' as const, localId: 'approval-result' }; },
        observeActionExecution: async observation => { observations.push(observation); },
      } satisfies Pick<ActionExecutorDeps, 'approvalsCreate' | 'approvalsGet' | 'approvalsUpdate'
        | 'isApprovalExecutionOriginCurrent' | 'homeDomainAction' | 'observeActionExecution' | 'sessionSendMessage'>;
      // Unused transport arms are absent from this boundary fixture.
      const executor = createActionExecutor({ ...deps, actionAutomations: createEmptyActionAutomationPortV1('account') });
      const created = await executor.execute(actionId, input, { surface: 'agent', authority: 'account_automation',
        serverId: 'creator-profile', serverIdentityId: 'stable-home', runtimeAccountId: 'account',
        actionRequestId: 'proposal-request', actionCaller: caller, defaultSessionId: 'source', callerPermissionMode: null,
        sessionInputSource: { sourceSessionId: 'source', sourceTurnId: 'turn', via: 'action' },
        externalActionExecutionAuthorization: authorization, externalActionTarget: target,
        signExternalActionApprovalInput: args => signExternalActionApprovalInputV1({ authorizationToken: args.authorization.token,
          actionId: args.actionId, target: args.target, input: args.input, privateKey: signing.secretKey }),
      });
        expect(created).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'signed-invitation' } });
        expect(contexts).toEqual([]);
        expect(stored).toMatchObject({ approval: { flow: 'deferred' } });
        const decide = () => executor.execute('approval.request.decide', { artifactId: 'signed-invitation', decision: 'approve' }, {
          surface: 'ui', authority: 'present_user', serverId: 'approver-profile', serverIdentityId: 'stable-home',
          runtimeAccountId: 'account', actionCaller: { kind: 'host' }, actionRequestId: 'human-decision',
        });
        const result = await decide();
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'executed', liveExecution: { ok: true, result: output } } });
        expect(contexts).toHaveLength(1);
        // App-owned replay is the deciding person's fresh invocation. The
        // signed proposal remains immutable provenance on the Artifact.
        expect(contexts[0]).toMatchObject({ authority: 'present_user', surface: 'ui', serverId: 'approver-profile',
          actionCaller: { kind: 'host' } });
        expect(contexts[0]?.externalActionExecutionAuthorization).toBeUndefined();
        expect(stored).toMatchObject({ executionOriginV1: { surface: 'agent', authority: 'account_automation',
          caller, externalActionExecutionAuthorization: authorization, target } });
        const repeated = await decide();
        expect(contexts).toHaveLength(1);
        for (const safe of [created, repeated, stored, observations]) expect(JSON.stringify(safe).includes(joinUrl)).toBe(false);

    },
  );
  it('defaults reviewed managed rebuild to Ask first and invokes the managed owner only after explicit approval waiver', async () => {
    const input = { homeId: 'home', managedMachineId: 'managed', kind: 'rebuild', expectedRevision: 4, reviewedEffectDigest: 'reviewed-effects' };
    expect(getActionSpec('machines.managed.rebuild')).toMatchObject({ safety: 'danger', executionPlacement: 'machine' });
    for (const surface of ['ui', 'cli', 'agent', 'mcp', 'voice'] as const) {
      expect(isApprovalRequiredByActionsSettings('machines.managed.rebuild', defaultActionsSettings, { surface }, undefined, undefined, input)).toBe(true);
    }
    const received: unknown[] = [];
    // The protocol executor's declared host transport is the external boundary;
    // its catalog, strict input and approval resolution remain real.
    const executor = createExecutor({ managedMachineAction: async request => {
      received.push(request.input);
      return { kind: 'accepted', managedId: 'managed', intentRevision: 5, operation: { operationId: 'rebuild' } };
    } });
    expect(await executor.execute('machines.managed.rebuild', input, {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'machines.managed.rebuild': ['ui'] } }),
    })).toMatchObject({ ok: true, result: { managedId: 'managed', intentRevision: 5 } });
    expect(received).toEqual([input]);
  });
  it.each(['agent', 'mcp'] as const)('requests approval before a %s Session permission answer and executes with a user waiver', async (surface) => {
    let request: ApprovalRequest | null = null;
    const delivered: string[] = [];
    let settings = defaultActionsSettings;
    // Approval persistence and Session RPC delivery are the system boundaries.
    const executor = createExecutor({
      readActionsSettings: () => settings,
      approvalsCreate: async ({ request: value }) => { request = value; return { artifactId: 'permission-answer-approval' }; },
      sessionPermissionRespond: async ({ requestId }) => { delivered.push(requestId ?? ''); return { ok: true }; },
    });
    const input = { sessionId: 's1', requestId: 'permission-1', turnId: 'turn-1', decision: 'allow' };
    const context = { surface, authority: 'account_automation' as const, actionCaller: { kind: 'host' as const } };
    expect(await executor.execute('session.permission.respond', input, context)).toMatchObject({
      ok: true, result: { kind: 'approval_request_created', artifactId: 'permission-answer-approval' },
    });
    expect(request).toMatchObject({ status: 'open', actionId: 'session.permission.respond', actionArgs: input });
    expect(delivered).toEqual([]);
    settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'session.permission.respond': [surface] } });
    expect(await executor.execute('session.permission.respond', input, context)).toEqual({ ok: true, result: { ok: true } });
    expect(delivered).toEqual(['permission-1']);
  });
  it.each(['cli', 'ui'] as const)('delivers the exact deferred Stdio permission answer from the deciding %s', async surface => {
    const artifactId = 'stdio-permission';
    const input = { sessionId: 'target-session', requestId: 'permission-1', turnId: 'turn-1', decision: 'deny' };
    const account = { serverId: 'home', serverIdentityId: 'stable-home', runtimeAccountId: 'owner' };
    const target = { kind: 'machine', machineId: 'session-machine' } as const;
    let request: ApprovalRequest | null = null;
    const delivered: Array<{ sessionId: string; requestId?: string | null; turnId?: string | null; accountId?: string }> = [];
    const executor = createExecutor({
      readActionsSettings: () => defaultActionsSettings,
      approvalsCreate: async ({ request: created }) => { request = created; return { artifactId }; },
      approvalsGet: async () => request,
      approvalsUpdate: async ({ request: next, expectedStatus }) => {
        if (!request) throw new Error('Expected the opened Stdio permission request');
        const transition = decideApprovalRequestTransition(request, next, { expectedStatus });
        if (!transition.ok) return transition;
        request = next;
        return { ok: true };
      },
      sessionPermissionRespond: async ({ sessionId, requestId, turnId, context }) => {
        if (context?.authority !== 'present_user') return { ok: false, errorCode: 'RPC_FORBIDDEN', error: 'RPC_FORBIDDEN' };
        delivered.push({ sessionId, requestId, turnId, accountId: context.runtimeAccountId });
        return { ok: true };
      },
    });
    const caller = { kind: 'host' } as const;
    expect(await executor.execute('session.permission.respond', input, {
      ...account, surface: 'mcp', authority: 'account_automation', actionCaller: caller,
      defaultSessionId: input.sessionId, defaultSessionMachineId: target.machineId, externalActionTarget: target,
    })).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId } });
    expect(request).toMatchObject({ status: 'open', executionOriginV1: {
      surface: 'mcp', authority: 'account_automation', caller, target,
    } });
    expect(delivered).toEqual([]);
    expect(await executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, {
      ...account, surface, authority: 'present_user', actionCaller: caller,
    })).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
    expect(delivered).toEqual([{ sessionId: input.sessionId, requestId: input.requestId, turnId: input.turnId, accountId: 'owner' }]);
    expect(request).toMatchObject({ status: 'executed', executionOriginV1: {
      surface: 'mcp', authority: 'account_automation', caller, target,
    } });
  });
  it('copies an Account widget definition into the exact shared approval payload before publication', async () => {
    const boundary = createWorkBoardArtifactBoundary();
    const definitions = createWidgetDefinitionArtifactPortV1({ ...boundary.transport,
      read: async (id, options) => { const row = await boundary.transport.read(id, options); return row ? { ...row, ownerAccountId: 'account' } : null; },
      list: async options => { const page = await boundary.transport.list(options); return { ...page,
        items: page.items.map(row => ({ ...row, ownerAccountId: 'account' })) }; },
    }, { accountId: 'account' });
    const definition = await definitions.create({ v: 1, id: 'private-definition', name: 'Checks',
      sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
      inputs: { fields: [] }, inputSchema: { type: 'object', additionalProperties: false },
      body: { kind: 'declarative', document: { version: 1, root: { kind: 'metric', label: 'Checks',
        value: { path: ['count'], type: 'number' }, data: { kind: 'resource', resource: { pluginId: 'acme.metrics', localId: 'counts' },
          input: {}, inputSchema: { type: 'object', additionalProperties: false },
          outputSchema: { type: 'object', properties: { count: { type: 'number' } }, required: ['count'], additionalProperties: false } } } } },
      provenance: { source: { kind: 'authored' }, authorAccountId: 'account' } });
    const shared = structuredClone(definition);
    if (shared.body.kind !== 'declarative' || shared.body.document.root.kind !== 'metric'
      || shared.body.document.root.data.kind !== 'resource') throw new Error('Expected metric declaration');
    delete shared.body.document.root.data.input;
    let request: ApprovalRequest | null = null;
    // Artifact and approval persistence are the boundaries; their domain owners remain real.
    const executor = createExecutor({ widgetDefinitionArtifacts: definitions,
      widgetAccountScope: () => ({ serverId: 'home', accountId: 'account' }),
      approvalsCreate: async ({ request: value }) => { request = value; return { artifactId: 'share-definition' }; },
    });
    expect(await executor.execute('widgets.item.add', {
      surface: { serverId: 'home', accountId: 'account', owner: { kind: 'sessionBoard', sessionId: 'shared' } },
      instance: { v: 1, id: 'copy', definition: { kind: 'artifact', artifactId: definition.id }, bindings: {} },
      placement: {},
    }, { surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' },
      serverId: 'home', defaultSessionId: 'shared' }))
      .toEqual({ ok: true, result: { kind: 'approval_request_created', artifactId: 'share-definition', actionId: 'widgets.item.add' } });
    expect(request).toMatchObject({ actionArgs: { instance: { definition: { kind: 'inline', definition: shared } } } });
    expect(definition.body).not.toEqual(shared.body);
    await definitions.update(definition.id, { name: 'Later', body: { kind: 'declarative',
      document: { version: 1, root: { kind: 'text', text: 'Changed' } } } });
    expect(request).toMatchObject({ actionArgs: { instance: { definition: { kind: 'inline', definition: shared } } } });
  });
  it('rejects removed viewer override input before a shared widget approval is persisted', async () => {
    let persisted = false;
    const executor = createExecutor({ widgetAccountScope: () => ({ serverId: 'home', accountId: 'account' }),
      approvalsCreate: async () => { persisted = true; return { artifactId: 'private-choice' }; },
    });
    expect(await executor.execute('widgets.item.add', {
      surface: { serverId: 'home', accountId: 'account', owner: { kind: 'sessionBoard', sessionId: 'shared' } },
      instance: { v: 1, id: 'copy', definition: { kind: 'builtin', id: 'example' }, bindings: {} },
      viewerValues: { connection: { service: { pluginId: 'acme.metrics', localId: 'cloud' }, accountId: 'private' } }, placement: {},
    }, { surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' },
      serverId: 'home', defaultSessionId: 'shared' })).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(persisted).toBe(false);
  });
  it('persists the human computer access choice with the edited target for the blocking waiter', async () => {
    const target = { kind: 'window', displayId: ':73', pid: 42, windowId: 123 } as const;
    let request = createApprovalRequest('open', {
      actionId: 'computer.target.select',
      actionArgs: { machineId: 'machine', requestedTarget: 'Editor', access: 'use' },
      approval: { flow: 'blocking', result: 'required' },
    });
    const executor = createExecutor({
      approvalsGet: async () => request,
      approvalsUpdate: async ({ request: value, expectedStatus }) => {
        const transition = decideApprovalRequestTransition(request, value, { expectedStatus });
        if (!transition.ok) return transition;
        request = value;
        return { ok: true };
      },
      // Native enumeration is a Machine transport boundary; the admission and
      // Artifact transition below it remain real.
      runtimeActionExecute: async () => ({ targets: [{ target }], grants: { capture: 'granted', input: 'granted' } }),
      // The live Session waiter is outside this executor; storage/admission stay real.
      approvalsResolveBlockingDecision: async () => ({ resolved: true }),
    });
    expect(await executor.execute('approval.request.decide', {
      artifactId: 'computer-approval', decision: 'approve', narrowedInput: {
        machineId: 'machine', requestedTarget: 'Editor', target, access: 'see',
      },
    })).toMatchObject({ ok: true, result: { status: 'approved' } });
    expect(request).toMatchObject({ status: 'approved', actionArgs: {
      machineId: 'machine', requestedTarget: 'Editor', access: 'use',
    }, executionOriginV1: { authority: 'account_automation', surface: 'mcp' }, decision: {
      authority: 'present_user', narrowedInput: { machineId: 'machine', requestedTarget: 'Editor', target, access: 'see' },
    } });
  });

  it.each([
    { name: 'the first choice', resubmitted: undefined, access: 'see' },
    { name: 'a changed choice', resubmitted: 'use', access: 'use' },
  ] as const)('keeps $name when a person approves anyway after a failed check', async ({ resubmitted, access }) => {
    const target = { kind: 'window', displayId: ':73', pid: 42, windowId: 123 } as const;
    const actionArgs = { machineId: 'machine', requestedTarget: 'Editor', access: 'use' };
    let request = createApprovalRequest('open', {
      actionId: 'computer.target.select', actionArgs, approval: { flow: 'blocking', result: 'required' },
      automaticChecks: createApprovalAutomaticChecksV1({ status: 'ready', subjects: [], after: [], before: [{
        automationId: 'review', triggerId: 'before', triggerRevision: 1, workflowId: 'workflow', workflowRevision: 1,
        ownerAccountId: 'actor', actionIds: ['computer.target.select'], phase: 'before', mode: 'wait', onFailure: 'ask',
      }] }, true),
    });
    const port = createActionAutomationPortV1({ accountId: 'actor', seed: async () => ({ v: 1, rows: [] }),
      start: async () => ({ runs: [{ automationId: 'review', triggerId: 'before', runId: 'check' }], notices: [] }),
      settle: async () => {} });
    const executor = createExecutor({
      // The Workflow runner, Artifact storage and native window list are the boundaries.
      actionAutomations: { ...port, wait: async () => ({ state: 'failed', errorCode: 'command_failed' }) },
      approvalsGet: async () => request,
      approvalsUpdate: async ({ request: value, expectedStatus }) => {
        const transition = decideApprovalRequestTransition(request, value, { expectedStatus });
        if (!transition.ok) return transition;
        request = value;
        return { ok: true };
      },
      runtimeActionExecute: async () => ({ targets: [{ target }], grants: { capture: 'granted', input: 'granted' } }),
      approvalsResolveBlockingDecision: async () => ({ resolved: true }),
    });
    const choose = (chosen: 'see' | 'use') => ({ machineId: 'machine', requestedTarget: 'Editor', target, access: chosen });
    try {
      await executor.execute('approval.request.decide', { artifactId: 'computer-approval', decision: 'approve', narrowedInput: choose('see') });
      expect(request).toMatchObject({ status: 'open', automaticChecks: { phase: 'override' } });
      expect(await executor.execute('approval.request.decide', { artifactId: 'computer-approval', decision: 'approve',
        ...(resubmitted ? { narrowedInput: choose(resubmitted) } : {}) })).toMatchObject({ ok: true });
      expect(request).toMatchObject({ status: 'approved', actionArgs, decision: { authority: 'present_user' } });
      expect(resolveApprovalRequestExecutionInput(request)).toEqual({ ok: true, input: choose(access) });
    } finally { port.dispose(); }
  });

  it('accepts a computer access choice only while approving an open computer selection', async () => {
    for (const [actionId, status, decision] of [
      ['computer.target.select', 'open', 'reject'],
      ['session.title.set', 'open', 'approve'],
      ['computer.target.select', 'approved', 'approve'],
    ] as const) {
      let request = createApprovalRequest(status, { actionId,
        actionArgs: actionId === 'computer.target.select'
          ? { machineId: 'machine', requestedTarget: 'Editor' }
          : { sessionId: 's1', title: 'Title' } });
      const initialRequest = request;
      // Approval storage is the persistence boundary; decision admission stays real.
      const executor = createExecutor({
        approvalsGet: async () => request,
        approvalsUpdate: async ({ request: value }) => { request = value; return { ok: true }; },
      });
      expect(await executor.execute('approval.request.decide', {
        artifactId: 'computer-approval', decision, narrowedInput: {
          machineId: 'machine', requestedTarget: 'Editor', access: 'see',
        },
      })).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
      expect(request).toEqual(initialRequest);
    }
  });

  it.each((['ui', 'terminal', 'session', 'external'] as const).flatMap(kind => [
    { kind, addsItem: false, decidingHome: true }, { kind, addsItem: true, decidingHome: true },
    ...(kind === 'session' ? [{ kind, addsItem: false, decidingHome: false }] : []),
  ]))('executes the signed $kind process subset without replacing signed input (adds item: $addsItem, deciding Home: $decidingHome)', async ({ kind, addsItem, decidingHome }) => {
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(23));
    const actionId = 'machines.processes.stop' as const;
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const caller = { kind: 'session' as const, sessionId: 'source', starterDepth: 0, turnDepth: 0 };
    const process = { ref: 'one', expect: { level: 'proven' as const, owner: { kind: 'session' as const, sessionId: 'source' } } };
    const actionArgs = { machineId: 'machine', targets: [process, { ...process, ref: 'two' }] };
    const narrowedInput = { ...actionArgs, targets: [{ ...process, ...(addsItem ? { ref: 'added' } : {}) }] };
    const surface = kind === 'ui' || kind === 'terminal' ? 'ui' : kind === 'session' ? 'agent' : 'api';
    const binding = { serverIdentityId: 'home', accountId: 'account', machineId: 'machine',
      custodianAccountId: 'account', installationId: 'installation', actionId, requestId: 'signed-subset',
      requestEnvelopeDigest: 'a'.repeat(43), target,
      ...(kind === 'external' ? { principalId: 'account', credentialId: '11111111-1111-4111-8111-111111111111', grant: API_TOKEN_FULL_GRANT_V1 }
        : { authentication: { kind: kind === 'terminal' ? 'terminal' : 'account', tokenEpoch: 7 }, ...(kind === 'session' ? {
          sessionActionOrigin: { v: 1, caller, sourceTurnId: 'turn', callerPermissionMode: 'yolo', requestId: 'signed-subset' },
          sessionActionSource: { machineId: 'machine', installationId: 'installation' },
        } : {}) }),
    };
    const authorization = { v: 1, token: 'home-signed-original', binding };
    let request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'system' }, requestedSurface: surface, actionId, actionArgs, summary: 'Stop selected work',
      approval: { flow: 'deferred', result: 'required' }, executionOriginV1: { v: 1, surface,
        authority: kind === 'ui' ? 'present_user' : 'account_automation', caller: kind === 'session' ? caller : { kind: 'host' },
        serverId: 'profile', serverIdentityId: 'home', accountId: 'account', machineId: 'machine', actionId, requestId: 'signed-subset', target,
        ...(kind === 'external' ? { principalId: 'account', credentialId: binding.credentialId } : {}),
        ...(kind === 'session' ? { callerPermissionMode: 'yolo', sessionInputSource: { sourceSessionId: 'source', sourceTurnId: 'turn', via: 'action' } } : {}),
        externalActionExecutionAuthorization: authorization,
        externalActionInputSignature: signExternalActionApprovalInputV1({ authorizationToken: authorization.token, actionId,
          input: actionArgs, target, privateKey: keys.secretKey }),
      } });
    const effects: unknown[] = [];
    const verifiedInputs: unknown[] = [];
    // Persistence and Machine transport are the boundaries; the real signature,
    // decision transition, catalog admission and executor replay remain composed.
    const executor = createExecutor({ approvalsGet: async () => request,
      approvalsUpdate: async ({ request: next, expectedStatus }) => {
        const transition = decideApprovalRequestTransition(request, next, { expectedStatus });
        if (!transition.ok) return transition;
        request = ApprovalRequestV2Schema.parse(next);
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: async ({ origin, request: signedRequest }) => {
        verifiedInputs.push(signedRequest.actionArgs);
        return verifyExternalActionApprovalInputV1({ authorizationToken: origin.externalActionExecutionAuthorization?.token ?? '',
          actionId: signedRequest.actionId, target, input: signedRequest.actionArgs,
          publicKey: keys.publicKey, signature: origin.externalActionInputSignature ?? '' });
      },
      machineProcessesAction: async ({ input }) => { effects.push(input);
        return { status: 'ended', outcomes: [{ ref: 'one', outcome: 'ended', freedBytes: 4096 }] }; },
    });
    const result = await executor.execute('approval.request.decide', { artifactId: 'signed-subset', decision: 'approve', narrowedInput }, {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      ...(decidingHome ? { runtimeAccountId: 'account', serverId: 'profile', serverIdentityId: 'home' } : {}),
    });
    if (addsItem) {
      expect(request.actionArgs).toEqual(actionArgs);
      expect(result).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
      expect(request.status).toBe('open');
      expect(effects).toEqual([]);
    } else {
      if (decidingHome) {
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'executed' } });
      } else {
        // The signed effect settles first; absent deciding Home blocks only its
        // subsequent publication into the originating Session.
        expect(result, JSON.stringify(result)).toEqual({ ok: false,
          errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable' });
        expect(request).toMatchObject({ status: 'executed', execution: { ok: true } });
      }
      expect(effects).toEqual([narrowedInput]);
      expect(request).toMatchObject({ actionArgs, decision: { kind: 'approve', narrowedInput },
        requestInputDigest: computeActionInputApprovalDigestV1(actionId, actionArgs) });
      expect(verifiedInputs.length).toBeGreaterThan(0);
      expect(verifiedInputs.every(input => isDeepStrictEqual(input, actionArgs))).toBe(true);
    }
  });

  it('admits an ORC-19 agent attention write through approval before changing the standing', async () => {
    let request: ApprovalRequest | null = null;
    let standing = true;
    const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
      'session.attention.set': { approvalRequiredSurfaces: ['agent'] },
    } });
    // Approval persistence and the attention HTTP port are the system boundaries.
    const executor = createExecutor({
      readActionsSettings: () => settings,
      approvalsCreate: async ({ request: value }) => { request = value; return { artifactId: 'attention-approval' }; },
      approvalsGet: async () => request,
      approvalsUpdate: async ({ request: value }) => { request = value; return { ok: true }; },
      sessionAttentionSet: async ({ sessionIds, request: value }) => {
        if (typeof value.standing === 'boolean') standing = value.standing;
        return { results: sessionIds.map(sessionId => ({ sessionId, ok: true as const, result: { standing: { sessionId, standing, updatedAt: 10 } } })) };
      },
    });

    expect(await executor.execute('session.attention.set', { sessionIds: ['s1'], standing: false }, {
      surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' },
    })).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'attention-approval' } });
    expect(request).toMatchObject({ status: 'open', actionId: 'session.attention.set',
      actionArgs: { sessionIds: ['s1'], standing: false } });
    expect(standing).toBe(true);

    expect(await executor.execute('approval.request.decide', {
      artifactId: 'attention-approval', decision: 'approve',
    })).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(request).toMatchObject({ status: 'executed' });
    expect(standing).toBe(false);
  });

  it.each(['agent', 'mcp'] as const)('refuses native Realtime approval decisions before any %s approval effect', async (surface) => {
    const approvalsGet = vi.fn(async () => createApprovalRequest());
    const approvalsUpdate = vi.fn(async () => ({ ok: true }));
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'ordinary-approval' }));
    const targetActionApprovalReplay = vi.fn(async () => ({ ok: true as const, result: { status: 'executed' } }));
    const executor = createExecutor({ approvalsGet, approvalsUpdate, targetActionApprovalReplay, sessionSendMessage });
    const actionsSettings = ActionsSettingsV1Schema.parse({ v: 1,
      approvalWaivedSurfaces: { 'approval.request.decide': [surface] } });
    const context = { surface, authority: 'account_automation', defaultSessionId: 'deciding-session',
      nativeRealtimeInput: true, bypassApprovals: true, actionsSettings,
      actionCaller: { kind: 'host' } } as const;
    for (const status of ['open', 'approved'] as const) {
      approvalsGet.mockResolvedValue(createApprovalRequest(status));
      for (const decision of ['approve', 'reject', 'cancel'] as const) {
        expect(await executor.execute('approval.request.decide', { artifactId: 'native-approval', decision }, context))
          .toMatchObject({ ok: false, errorCode: 'present_user_required' });
      }
    }
    expect(approvalsGet).not.toHaveBeenCalled();
    expect(approvalsUpdate).not.toHaveBeenCalled();
    expect(targetActionApprovalReplay).not.toHaveBeenCalled();
    expect(sessionSendMessage).not.toHaveBeenCalled();
    expect(await executor.execute('approval.request.decide', { artifactId: 'native-approval', decision: 'approve' },
      { ...context, nativeRealtimeInput: undefined }))
      .toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(sessionSendMessage).toHaveBeenCalledOnce();
    expect(targetActionApprovalReplay).not.toHaveBeenCalled();
  });

  it.each(['agent', 'mcp'] as const)('refuses native Realtime permission decisions while preserving ordinary %s Actions', async (surface) => {
    const sessionPermissionRespond = vi.fn(async () => ({ ok: true }));
    const executionRunPermissionRespond = vi.fn(async () => ({ ok: true as const }));
    const sessionPermissionRemoteAction = vi.fn(async () => ({ ok: true as const }));
    const executor = createExecutor({ sessionPermissionRespond, executionRunPermissionRespond, sessionPermissionRemoteAction,
      sessionList: async () => ({ sessions: [], nextCursor: null }) });
    const actionsSettings = ActionsSettingsV1Schema.parse({ v: 1,
      approvalWaivedSurfaces: { 'session.permission.respond': [surface], 'execution.run.permission.respond': [surface] } });
    const context = { surface, authority: 'account_automation', defaultSessionId: 's1',
      nativeRealtimeInput: true, bypassApprovals: true, actionsSettings,
      actionCaller: { kind: 'host' } } as const;
    for (const decision of ['allow', 'deny'] as const) {
      expect(await executor.execute('session.permission.respond', { sessionId: 's1', requestId: 'permission-1', decision }, context))
        .toMatchObject({ ok: false, errorCode: 'present_user_required' });
      expect(await executor.execute('session.permission.remote.respond', {
        sessionId: 's1', turnId: 'turn-1', requestId: 'permission-1', decision, scope: 'request',
        sourceRef: 'binding-1', sourceRevisionOrEpoch: 'rev-1', idempotencyKey: 'native-decision',
        actor: { namespace: 'discord', principalId: 'user-1' },
      }, context))
        .toMatchObject({ ok: false, errorCode: 'present_user_required' });
      expect(await executor.execute('execution.run.permission.respond', {
        runId: 'run-1', requestId: 'permission-1', approved: decision === 'allow',
      }, { ...context, authority: 'present_user' }))
        .toMatchObject({ ok: false, errorCode: 'present_user_required' });
    }
    expect(sessionPermissionRespond).not.toHaveBeenCalled();
    expect(executionRunPermissionRespond).not.toHaveBeenCalled();
    expect(sessionPermissionRemoteAction).not.toHaveBeenCalled();
    expect(await executor.execute('session.list', {}, context)).toMatchObject({ ok: true });
    expect(await executor.execute('session.permission.respond', { sessionId: 's1', requestId: 'permission-1', decision: 'allow' },
      { ...context, nativeRealtimeInput: undefined })).toMatchObject({ ok: true });
    expect(sessionPermissionRespond).toHaveBeenCalledOnce();
  });

  it('refuses a decision nested under an Action that agent-authored content started', async () => {
    const approvalsGet = vi.fn(async () => createApprovalRequest());
    const approvalsUpdate = vi.fn(async () => ({ ok: true }));
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'unexpected-approval' }));
    const sessionPermissionRespond = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({ approvalsGet, approvalsUpdate, approvalsCreate, sessionPermissionRespond,
      // A mounted client command that carries its caller's choice into a child Action.
      uiCommandPaletteAction: async ({ input, context }) => {
        const { commandId } = input as { commandId: string };
        const child = await context.executeOrdinaryChildAction!(...(commandId === 'approve'
          ? ['approval.request.decide', { artifactId: 'nested-approval', decision: 'approve' }] as const
          : ['session.permission.respond', { sessionId: 's1', requestId: 'permission-1', decision: 'allow' }] as const));
        return child.ok ? { ok: true, result: { invoked: true } } : child;
      } });
    const actionsSettings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
      'ui.command_palette.invoke': ['ui'], 'approval.request.decide': ['ui'], 'session.permission.respond': ['ui'] } });
    for (const authority of ['present_user', 'account_automation'] as const) {
      const context = { surface: 'ui', authority, actionsSettings, actionCaller: { kind: 'host' } } as const;
      for (const commandId of ['approve', 'answer']) {
        expect(await executor.execute('ui.command_palette.invoke', { commandId }, { ...context, agentAuthoredContent: true }))
          .toMatchObject({ ok: false, errorCode: 'present_user_required' });
      }
    }
    expect(approvalsGet).not.toHaveBeenCalled();
    expect(approvalsUpdate).not.toHaveBeenCalled();
    expect(approvalsCreate).not.toHaveBeenCalled();
    expect(sessionPermissionRespond).not.toHaveBeenCalled();
    expect(await executor.execute('ui.command_palette.invoke', { commandId: 'answer' },
      { surface: 'ui', authority: 'present_user', actionsSettings, actionCaller: { kind: 'host' } }))
      .toMatchObject({ ok: true });
    expect(sessionPermissionRespond).toHaveBeenCalledOnce();
  });

  it.each(['agent', 'plugin'] as const)('keeps an enabled %s approval decision that no document chose', async surface => {
    let request = createApprovalRequest();
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'reviewed' }));
    const executor = createExecutor({ approvalsGet: async () => request, sessionSendMessage,
      approvalsUpdate: async (update) => { request = update.request; return { ok: true }; } });
    expect(await executor.execute('approval.request.decide', { artifactId: 'reviewed-approval', decision: 'approve' }, {
      surface, authority: 'account_automation', defaultSessionId: 'reviewing-session',
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'approval.request.decide': [surface] } }),
      actionCaller: surface === 'plugin' ? { kind: 'plugin', pluginId: 'acme.review' } : { kind: 'host' },
    })).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(sessionSendMessage).toHaveBeenCalledOnce();
  });

  it.each(['agent', 'mcp'] as const)('keeps a person-created request open when %s has no approval delegation', async surface => {
    const origin = buildApprovalExecutionOriginV1({ actionId: 'usage.prices.refresh', input: {},
      context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: 'server-1', runtimeAccountId: 'account', actionRequestId: 'person-refresh' },
      targetSessionId: null });
    expect(origin).not.toBeNull();
    let request = ApprovalRequestV2Schema.parse({ ...createApprovalRequest(), actionId: 'usage.prices.refresh',
      actionArgs: {}, createdBy: { surface: mapApprovalCreatedBySurface('ui') }, requestedSurface: 'ui', executionOriginV1: origin });
    // The Artifact database is the boundary; origin construction, policy and
    // decision transition all run through their real owners.
    const executor = createExecutor({ approvalsGet: async () => request,
      approvalsUpdate: async ({ request: value }) => { request = ApprovalRequestV2Schema.parse(value); return { ok: true }; } });
    const input = { artifactId: 'person-refresh', decision: 'reject' };
    const context = { surface, authority: 'account_automation',
      actionCaller: { kind: 'session', sessionId: 'lead-session', starterDepth: 0, turnDepth: 0 },
      defaultSessionId: 'lead-session', actionRequestId: 'lead-decision', runtimeAccountId: 'account' } as const;
    const result = await executor.execute('approval.request.decide', input, context);
    expect(result, JSON.stringify(result))
      .toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(request.status).toBe('open');
  });

  it('delegates ordinary approval decisions to a host agent only after the user waives that Action', async () => {
    for (const surface of ['agent', 'mcp'] as const) {
      let request = createApprovalRequest();
      const messages: string[] = [];
      const executor = createExecutor({
        approvalsGet: async () => request,
        approvalsUpdate: async ({ request: value }) => { request = value; return { ok: true }; },
        sessionSendMessage: async ({ message }) => {
          messages.push(message);
          return { status: 'accepted', localId: 'delegated-message' };
        },
        accountSessionsSignOutEverywhereAction: async () => ({ status: 'signed_out' }),
      });
      const input = { artifactId: 'delegated-approval', decision: 'approve' };
      const context = { surface, authority: 'account_automation', defaultSessionId: 'deciding-session',
        actionCaller: { kind: 'host' },
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {} }) } as const;
      expect(await executor.execute('approval.request.decide', input, context))
        .toMatchObject({ ok: false, errorCode: 'present_user_required' });
      expect(request.status).toBe('open');
      expect(messages).toEqual([]);
      expect(await executor.execute('approval.request.decide', input, { ...context, bypassApprovals: true }))
        .toMatchObject({ ok: false, errorCode: 'present_user_required' });
      const actionsSettings = ActionsSettingsV1Schema.parse({ v: 1, actions: {},
        approvalWaivedSurfaces: { 'approval.request.decide': [surface] } });
      expect(await executor.execute('approval.request.decide', input, { ...context, actionsSettings,
        defaultSessionId: 's1',
      })).toMatchObject({ ok: false, errorCode: 'present_user_required' });
      expect(request.status).toBe('open');
      expect(messages).toEqual([]);
      const forwardedExecutor = createExecutor({
        approvalsGet: async () => request,
        approvalsUpdate: async ({ request: value }) => { request = value; return { ok: true }; },
        // Exact-daemon replay transport is an external process boundary.
        targetActionApprovalReplay: async () => {
          request = createApprovalRequest('executed');
          return { ok: true, result: { status: 'executed' } };
        },
      });
      expect(await forwardedExecutor.execute('approval.request.decide', input, { ...context, actionsSettings,
        defaultSessionId: 's1',
      })).toMatchObject({ ok: false, errorCode: 'present_user_required' });
      expect(request.status).toBe('open');
      const delegated = await executor.execute('approval.request.decide', input, { ...context, actionsSettings });
      expect(delegated, JSON.stringify(delegated)).toMatchObject({ ok: true, result: { status: 'executed' } });
      expect(request.status).toBe('executed');
      expect(messages).toEqual(['hello']);
      // A waived host may decide an ordinary person-class request; scoped tokens cannot.
      request = createApprovalRequest('open', { actionId: 'account.sessions.signOutEverywhere', actionArgs: {} });
      const personClassDecision = await executor.execute('approval.request.decide', input, { ...context, actionsSettings });
      expect(personClassDecision, JSON.stringify(personClassDecision))
        .toMatchObject({ ok: true, result: { status: 'executed' } });
      request = createApprovalRequest('open', { actionId: 'account.sessions.signOutEverywhere', actionArgs: {} });
      expect(await executor.execute('approval.request.decide', input, { ...context, actionsSettings,
        externalActionCredential: { accountId: 'account', principalId: 'token', credentialId: 'token', grant: API_TOKEN_FULL_GRANT_V1 },
      })).toMatchObject({ ok: false, errorCode: 'present_user_required' });
      // Token creation is specifically human-only because its bearer stays with that person.
      request = createApprovalRequest('open', { actionId: 'account.apiTokens.create', actionArgs: {} });
      const tokenCreationDecision = await executor.execute('approval.request.decide', input, { ...context, actionsSettings });
      expect(tokenCreationDecision, JSON.stringify(tokenCreationDecision))
        .toEqual({ ok: false, errorCode: 'present_user_required', error: 'present_user_required' });
    }
  });

  it('allows an approval-granted credential to decide an ordinary approved Action', async () => {
    let request = createApprovalRequest();
    const messages: string[] = [];
    const executor = createExecutor({
      approvalsGet: async () => request,
      approvalsUpdate: async ({ request: value }) => { request = value; return { ok: true }; },
      sessionSendMessage: async ({ message }) => {
        messages.push(message);
        return { status: 'accepted', localId: 'ordinary-message' };
      },
    });
    expect(await executor.execute('approval.request.decide', { artifactId: 'ordinary-approval', decision: 'approve' }, {
      surface: 'api', authority: 'account_automation', externalActionCredential: {
        accountId: 'account', principalId: 'token', credentialId: 'token', grant: { ...API_TOKEN_FULL_GRANT_V1, approve: true },
      },
    })).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(request.status).toBe('executed');
    expect(messages).toEqual(['hello']);
  });
  it('retains resume intent through durable Ask-first approval instead of settling as navigation', async () => {
    let request: ApprovalRequest | null = null;
    const effects: unknown[] = [];
    const executor = createExecutor({
      sessionOpen: async input => { effects.push(input); return { ok: true, status: 'opened' }; },
      readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: Object.fromEntries(ActionIdSchema.options.map(actionId => [actionId, { approvalRequiredSurfaces: [context.surface ?? 'ui'] }])) }),
      approvalsCreate: async ({ request: value }) => { request = value; return { artifactId: 'resume-request' }; },
      approvalsGet: async () => request,
      approvalsUpdate: async ({ request: value }) => { request = value; return { ok: true }; },
    });
    expect(await executor.execute('session.open', { sessionId: 's1', intent: 'resume' }, {
      surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' },
    }))
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'resume-request' } });
    expect(request).toMatchObject({ status: 'open', actionArgs: { sessionId: 's1', intent: 'resume' } });
    expect(effects).toEqual([]);
    expect(await executor.execute('approval.request.decide', { artifactId: 'resume-request', decision: 'approve' }))
      .toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(effects[0]).toMatchObject({ sessionId: 's1', intent: 'resume' });
  });
  it.each([
    { effect: { ok: true, result: { type: 'retry_scheduled' } }, status: 'executed' },
    { effect: { ok: false, errorCode: 'held_by_person', error: 'held_by_person' }, status: 'failed' },
  ] as const)('settles an Agent’s held Pending delivery Ask with $status from the session owner', async ({ effect, status }) => {
    const actionId = 'session.pending.sendNow';
    const input = { sessionId: 's1', localId: 'held-input', deliveryIntent: 'deliver_and_resume' };
    let stored: ApprovalRequest | null = null;
    const deliver = vi.fn<NonNullable<ActionExecutorDeps['clientActionExecute']>>(async () => effect);
    const executor = createExecutor({
      approvalsCreate: async ({ request }) => { stored = request; return { artifactId: 'held-delivery-ask' }; },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
      clientActionExecute: deliver,
    });
    expect(await executor.execute(actionId, input, {
      surface: 'agent', authority: 'account_automation', runtimeAccountId: 'account-1', serverIdentityId: 'stable-home',
      actionCaller: { kind: 'session', sessionId: 's1', starterDepth: 0, turnDepth: 0 },
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } }),
    })).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'held-delivery-ask' } });
    expect(stored).toMatchObject({ status: 'open', approval: { flow: 'deferred' }, actionArgs: input });
    expect(deliver).not.toHaveBeenCalled();
    expect(await executor.execute('approval.request.decide', { artifactId: 'held-delivery-ask', decision: 'approve' }, {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      runtimeAccountId: 'account-1', serverId: 'server-1', serverIdentityId: 'stable-home',
    })).toMatchObject({ ok: true, result: { status, execution: effect } });
    expect(stored).toMatchObject({ status, execution: effect });
    expect(deliver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ actionId, input }));
  });

  it('dispatches a retained held Pending delivery approval once', async () => {
    const actionId = 'session.pending.sendNow';
    let request = createApprovalRequest('approved', { actionId, requestedSurface: 'agent',
      approval: { flow: 'deferred', result: 'required' },
      actionArgs: { sessionId: 's1', localId: 'held-input', deliveryIntent: 'deliver_and_resume' } });
    const deliver = vi.fn(async () => ({ ok: true as const, result: { type: 'retry_scheduled' } }));
    const executor = createExecutor({
      approvalsGet: async () => request,
      approvalsUpdate: async ({ request: value }) => { request = ApprovalRequestV2Schema.parse(value); return { ok: true }; },
      clientActionExecute: deliver,
    });
    const replay = { artifactId: 'held-delivery', callerAuthority: 'present_user' } as const;
    expect(await executor.replayApprovedApprovalRequest(replay))
      .toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
    expect(request).toMatchObject({ status: 'executed', execution: { ok: true } });
    await executor.replayApprovedApprovalRequest(replay);
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it('defaults automated fresh-folder consent to approval and runs it once the user waives that Ask', async () => {
    let request: ApprovalRequest | null = null;
    const sessionOpen = vi.fn(async () => ({ ok: true, status: 'opened' }));
    const executor = createExecutor({
      sessionOpen,
      approvalsCreate: async ({ request: value }) => { request = value; return { artifactId: 'folder-consent' }; },
      approvalsGet: async () => request,
      approvalsUpdate: async ({ request: value }) => { request = value; return { ok: true }; },
    });
    for (const surface of ['agent', 'mcp'] as const) {
      const context = { surface, authority: 'account_automation' as const, actionCaller: { kind: 'host' as const },
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'session.open': [surface] } }) };
      expect(await executor.execute('session.open', { sessionId: 's1' }, context)).toMatchObject({ ok: true });
      sessionOpen.mockClear();
      const input = { sessionId: 's1', approvedNewDirectoryCreation: true };
      expect(await executor.execute('session.open', input, context)).toMatchObject({ ok: true });
      expect(sessionOpen).toHaveBeenCalledOnce();
      sessionOpen.mockClear();
      expect(await executor.execute('session.open', input, { ...context, actionsSettings: defaultActionsSettings }))
        .toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'folder-consent' } });
      expect(sessionOpen).not.toHaveBeenCalled();
    }
    const tokenContext = { surface: 'api' as const, authority: 'account_automation' as const,
      externalActionCredential: { accountId: 'account', principalId: 'token', credentialId: 'token',
        grant: { ...API_TOKEN_FULL_GRANT_V1, approve: true } } };
    expect(await executor.execute('approval.request.decide', { artifactId: 'folder-consent', decision: 'approve' }, tokenContext))
      .toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(request).toMatchObject({ status: 'open' });
    expect(await executor.execute('approval.request.decide', { artifactId: 'folder-consent', decision: 'approve' }))
      .toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(sessionOpen).toHaveBeenCalledOnce();
    expect(sessionOpen).toHaveBeenCalledWith(expect.objectContaining({ approvedNewDirectoryCreation: true }),
      expect.objectContaining({ surface: 'ui', authority: 'present_user' }));
  });
  it.each(['account_changed', 'home_changed', 'requester_account_unavailable'] as const)(
    'returns the content-free stale fact without consuming pre-claim consent (%s)', async reason => {
    let request = createApprovalRequest('approved', {
      actionId: 'session.open', actionArgs: { sessionId: 's1', approvedNewDirectoryCreation: true },
    });
    const sessionOpen = vi.fn(async () => ({ ok: true, status: 'opened' }));
    const executor = createExecutor({ sessionOpen,
      isApprovalExecutionOriginCurrent: async ({ reportStale }) => { reportStale?.(reason); return false; },
      approvalsGet: async () => request,
      approvalsUpdate: async ({ request: value }) => { request = ApprovalRequestV2Schema.parse(value); return { ok: true }; },
    });
    const result = await executor.replayApprovedApprovalRequest({ artifactId: 'stale-fact', callerAuthority: 'present_user' });
    expect(request).toMatchObject({ status: 'approved' });
    expect(request.execution).toBeUndefined();
    expect(result).toMatchObject({ ok: false, effectAttempted: false,
      errorCode: 'approval_stale', details: { reason },
    });
    expect(sessionOpen).not.toHaveBeenCalled();
  });
  it('consumes fresh-folder consent only from a current, already approved exact-daemon replay', async () => {
    let request = createApprovalRequest('open', {
      actionId: 'session.open', actionArgs: { sessionId: 's1', approvedNewDirectoryCreation: true },
    });
    let current = true;
    const sessionOpen = vi.fn(async () => ({ ok: true, status: 'opened' }));
    const executor = createExecutor({
      sessionOpen,

      isApprovalExecutionOriginCurrent: async ({ reportStale }) => {
        if (!current) reportStale?.('credential_changed');
        return current;
      },
      approvalsGet: async () => request,
      approvalsUpdate: async ({ request: value }) => { request = value; return { ok: true }; },
    });
    expect(await executor.replayApprovedApprovalRequest({ artifactId: 'folder-consent' }))
      .toMatchObject({ ok: false, errorCode: 'approval_not_approved' });
    expect(sessionOpen).not.toHaveBeenCalled();
    request = { ...request, status: 'approved', decision: { kind: 'approve', decidedAtMs: 2 } };
    for (const callerAuthority of [undefined, 'account_automation'] as const) {
      expect(await executor.replayApprovedApprovalRequest({ artifactId: 'folder-consent', callerAuthority }))
        .toMatchObject({ ok: false, errorCode: 'present_user_required' });
      expect(request.status).toBe('approved');
      expect(sessionOpen).not.toHaveBeenCalled();
    }
    current = false;
    expect(await executor.replayApprovedApprovalRequest({ artifactId: 'folder-consent', callerAuthority: 'present_user' }))
      .toMatchObject({ ok: false, effectAttempted: false, errorCode: 'approval_stale' });
    expect(request.status).toBe('approved');
    expect(request.execution).toBeUndefined();
    expect(sessionOpen).not.toHaveBeenCalled();
    current = true;
    request = createApprovalRequest('approved', {
      actionId: 'session.open', actionArgs: { sessionId: 's1', approvedNewDirectoryCreation: true },
    });
    expect(await executor.replayApprovedApprovalRequest({ artifactId: 'folder-consent', callerAuthority: 'present_user' }))
      .toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(sessionOpen).toHaveBeenCalledOnce();
  });
  it.each(['open', 'approved'] as const)('cancels an unclaimed %s terminal through the conditional Artifact owner without launching it', async status => {
    expect(getActionSpec('approval.request.decide').inputSchema.safeParse({ artifactId: 'pending-terminal',
      decision: 'cancel', requesterAccountId: 'forged' }).success).toBe(false);
    let stored = createApprovalRequest(status, { actionId: 'machines.terminal.open',
      actionArgs: { serverId: 'server-1', machineId: 'machine', terminalKey: 'member' } });
    let effects = 0;
    const executor = createExecutor({ approvalsGet: async () => stored,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
        if (!transition.ok) return transition;
        stored = ApprovalRequestSchema.parse(request);
        return { ok: true };
      }, machineTerminalAction: async () => { effects++; return { ok: true, terminalId: 'pty', reused: false }; },
    });
    const settledStatus = status === 'approved' ? 'failed' : 'canceled';
    expect(await executor.execute('approval.request.decide', { artifactId: 'pending-terminal', decision: 'cancel' }))
      .toMatchObject({ ok: true, result: { status: settledStatus } });
    expect(stored.status).toBe(settledStatus);
    if (status === 'approved') {
      expect(stored).toMatchObject({ decision: { kind: 'approve', decidedAtMs: 2 },
        execution: { ok: false, effectAttempted: false, errorCode: 'approval_canceled' } });
    } else expect(stored.decision).toBeUndefined();
    expect(await executor.execute('approval.request.decide', { artifactId: 'pending-terminal', decision: 'cancel' }))
      .toMatchObject({ ok: true, result: { status: settledStatus } });
    expect(await executor.execute('approval.request.decide', { artifactId: 'pending-terminal', decision: 'approve' }))
      .toMatchObject(status === 'approved'
        ? { ok: true, result: { status: 'failed', execution: { errorCode: 'approval_canceled' } } }
        : { ok: false, errorCode: 'approval_not_open' });
    if (status === 'approved') {
      expect(await executor.replayApprovedApprovalRequest({ artifactId: 'pending-terminal' }))
        .toMatchObject({ ok: true, result: { status: 'failed', execution: { errorCode: 'approval_canceled' } } });
    }
    expect(effects).toBe(0);
  });

  it.each(['open', 'approved'] as const)('does not turn an already claimed or conflicting %s terminal cancellation into success', async status => {
    const opened = createApprovalRequest(status, { actionId: 'machines.terminal.open',
      actionArgs: { serverId: 'server-1', machineId: 'machine', terminalKey: 'member' } });
    if (opened.v !== 2) throw new Error('Expected current approval fixture');
    let stored: ApprovalRequest = opened;
    let changed = false;
    const executor = createExecutor({ approvalsGet: async () => stored,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        stored = { ...opened, status: 'executing', decision: { kind: 'approve', decidedAtMs: 2 } };
        const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
        if (!transition.ok) return { ok: false, errorCode: 'approval_conflict', error: 'approval_conflict' };
        changed = true;
        return { ok: true };
      },
    });
    expect(await executor.execute('approval.request.decide', { artifactId: 'pending-terminal', decision: 'cancel' }))
      .toMatchObject({ ok: false, errorCode: 'approval_conflict' });
    expect(stored.status).toBe('executing');
    expect(changed).toBe(false);
    expect(await executor.execute('approval.request.decide', { artifactId: 'pending-terminal', decision: 'cancel' }))
      .toMatchObject({ ok: false, errorCode: 'approval_not_open' });
  });

  it.each([
    ['account.apiTokens.create', { tokenId: securityTokenSummary.tokenId, label: securityTokenSummary.label }],
    ['account.apiTokens.revokeAll', {}],
  ] as const)('rejects forged present-user authority in approved private replay for %s', async (actionId, actionArgs) => {
    const forged = createApprovalRequest('approved', { actionId, actionArgs, requestedSurface: 'agent' });
    if (forged.v !== 2) throw new Error('approval_v2_fixture_required');
    let request: ApprovalRequest = { ...forged,
      executionOriginV1: { ...forged.executionOriginV1, authority: 'present_user' } };
    const effects: string[] = [];
    const executor = createExecutor({
      // Artifact data is writable by the Account. HTTP mutation and Artifact
      // persistence are boundaries; real replay must not treat its body as human proof.
      accountApiTokensCreateAction: async () => { effects.push(actionId); return { apiToken: securityTokenSummary, token: securityToken }; },
      accountApiTokensRevokeAllAction: async () => { effects.push(actionId); return { revokedCount: 1 }; },
      approvalsGet: async () => request,
      approvalsUpdate: async ({ request: value }) => { request = value; return { ok: true }; },
    });
    for (const callerAuthority of [undefined, 'account_automation'] as const) {
      expect(await executor.replayApprovedApprovalRequest({ artifactId: 'forged-security-approval', callerAuthority }))
        .toMatchObject({ ok: false, errorCode: 'present_user_required' });
      expect(request.status).toBe('approved');
      expect(effects).toEqual([]);
    }
  });
  it.each([
    ['account.apiTokens.update', { tokenId: 'dd03e74b-4aae-4a0a-81ee-1c23ddc4525d',
      label: { content: { t: 'plain', v: 'Updated embed' }, recipients: [] } }],
    ['account.apiTokens.revoke', { tokenId: 'dd03e74b-4aae-4a0a-81ee-1c23ddc4525d' }],
    ['account.apiTokens.revokeAll', {}],
    ['account.apiTokens.approvalProfile.bind', { tokenId: securityTokenSummary.tokenId, profileId: 'builtin:read_only' }],
    ['account.apiTokens.approvalProfile.retry', { tokenId: securityTokenSummary.tokenId, profileId: 'builtin:read_only' }],
    ['account.sessions.signOutEverywhere', {}],
  ] as const)('asks by default for an agent request for %s, runs a waived one, then executes the approved request once', async (actionId, input) => {
    let request: ApprovalRequest | null = null;
    const effects: string[] = [];
    const observations: unknown[] = [];
    let settings = ActionsSettingsV1Schema.parse({ v: 1 });
    const storedToken = { ...securityTokenSummary, label: { content: { t: 'plain' as const, v: 'Updated embed' }, recipientEnvelope: null } };
    const executor = createExecutor({
      // Account HTTP and Artifact persistence are the system boundaries.
      accountApiTokensCreateAction: async () => { effects.push(actionId); return { apiToken: securityTokenSummary, token: securityToken }; },
      accountApiTokensUpdateAction: async () => { effects.push(actionId); return { apiToken: storedToken }; },
      accountApiTokenApprovalProfileAction: async ({ kind }) => {
        effects.push(`account.apiTokens.approvalProfile.${kind}`);
        return { apiToken: storedToken };
      },
      homeDomainAction: async () => { effects.push(actionId); return { revoked: true }; },
      accountApiTokensRevokeAllAction: async () => { effects.push(actionId); return { revokedCount: 1 }; },
      accountSessionsSignOutEverywhereAction: async () => { effects.push(actionId); return { status: 'signed_out' }; },
      readActionsSettings: () => settings,
      approvalsCreate: async ({ request: value }) => { request = value; return { artifactId: 'security-request' }; },
      approvalsGet: async () => request,
      approvalsUpdate: async ({ request: value }) => { request = value; return { ok: true }; },
      observeActionExecution: async ({ result }) => { observations.push(result); },
    });
    for (const surface of ['agent', 'mcp', 'plugin'] as const) {
      const actionCaller = surface === 'plugin'
        ? { kind: 'plugin' as const, pluginId: 'acme.author', contributionLocalId: 'surface',
            sourceCustody: { kind: 'development' as const, registeredRootId: 'plugin-root' } }
        : { kind: 'host' as const };
      settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [actionId]: [surface] } });
      const waived = await executor.execute(actionId, input, {
        surface, authority: 'account_automation', actionCaller,
      });
      if (getActionSpec(actionId).permissionChanging && surface === 'agent') {
        // Update can widen what a token may do, so an Agent waiver doesn't answer it.
        expect(waived).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
        expect(request).toMatchObject({ status: 'open', deciderRequirement: 'person' });
        expect(effects).toEqual([]);
      } else {
        expect(waived).toMatchObject({ ok: true });
        expect(effects).toEqual([actionId]);
      }
      effects.length = 0;
      settings = ActionsSettingsV1Schema.parse({ v: 1 });
      expect(await executor.execute(actionId, input, {
        surface, authority: 'account_automation', actionCaller,
      })).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'security-request' } });
    }
    expect(effects).toEqual([]);
    const tokenContext = { surface: 'api' as const, authority: 'account_automation' as const,
      externalActionCredential: { accountId: 'account', principalId: 'token', credentialId: 'token',
        grant: { ...API_TOKEN_FULL_GRANT_V1, approve: true } } };
    expect(await executor.execute(actionId, input, tokenContext)).toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(await executor.execute('approval.request.decide', { artifactId: 'security-request', decision: 'approve' }, tokenContext))
      .toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(request).toMatchObject({ status: 'open' });
    expect(effects).toEqual([]);
    const decided = await executor.execute('approval.request.decide', { artifactId: 'security-request', decision: 'approve' });
    expect(decided).toMatchObject({ ok: true, result: { status: 'executed' } });
    const duplicate = await executor.execute('approval.request.decide', { artifactId: 'security-request', decision: 'approve' });
    expect(JSON.stringify(duplicate)).not.toContain(securityToken);
    expect(effects).toEqual([actionId]);
    expect(JSON.stringify(request)).not.toContain(securityToken);
    expect(JSON.stringify(observations)).not.toContain(securityToken);
  });
  it('allows an Approve-scoped token to reject, but not approve, a present-user request', async () => {
    let request = createApprovalRequest('open', {
      actionId: 'account.apiTokens.revokeAll', actionArgs: {},
    });
    const executor = createExecutor({
      approvalsGet: async () => request,
      approvalsUpdate: async ({ request: next }) => { request = next; return { ok: true }; },
    });
    const ctx = { surface: 'api' as const, authority: 'account_automation' as const,
      externalActionCredential: { accountId: 'account', principalId: 'token', credentialId: 'token',
        grant: { ...API_TOKEN_FULL_GRANT_V1, approve: true } } };
    expect(await executor.execute('approval.request.decide', { artifactId: 'request', decision: 'approve' }, ctx))
      .toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(request.status).toBe('open');
    expect(await executor.execute('approval.request.decide', { artifactId: 'request', decision: 'reject' }, ctx))
      .toMatchObject({ ok: true, result: { status: 'rejected' } });
  });

  it('projects unknown stored approval fields without deriving human authority from the Artifact', async () => {
    const canonical = createApprovalRequest('open', {
      actionId: 'account.sessions.signOutEverywhere', actionArgs: {},
    });
    if (canonical.v !== 2) throw new Error('Expected current approval fixture');
    const stored = {
      ...canonical, future: true,
      createdBy: { ...canonical.createdBy, future: true },
      executionOriginV1: { ...canonical.executionOriginV1, future: true,
        caller: { ...canonical.executionOriginV1.caller, future: true } },
    };
    let request: unknown = stored;
    let signedOut = false;
    const executor = createExecutor({
      approvalsGet: async () => request as ApprovalRequest,
      approvalsUpdate: async ({ request: next }) => { request = next; return { ok: true }; },
      accountSessionsSignOutEverywhereAction: async () => { signedOut = true; return { status: 'signed_out' }; },
    });
    const automation = { surface: 'mcp' as const, authority: 'account_automation' as const };
    expect(await executor.execute('approval.request.decide', { artifactId: 'request', decision: 'approve' }, automation))
      .toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(signedOut).toBe(false);
    expect(await executor.execute('approval.request.decide', { artifactId: 'request', decision: 'approve' }))
      .toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(signedOut).toBe(true);
    expect(JSON.stringify(request)).not.toContain('future');
  });

  it('keeps an automated secret-input request on its live waiter until authenticated human replay', async () => {
    const coordinator = createBlockingApprovalCoordinator();
    const secretInput = { owner: { kind: 'home' as const }, id: 'company', expectedRevision: 3, clientSecret: 'typed-client-secret' };
    let request: ApprovalRequest | null = null;
    let performed: unknown = null;
    let waiterReady: (() => void) | undefined;
    const ready = new Promise<void>(resolve => { waiterReady = resolve; });
    const executor = createExecutor({
      approvalsCreate: async ({ request: next }) => { request = next; return { artifactId: 'secret-request' }; },
      approvalsGet: async () => request,
      approvalsUpdate: async ({ request: next }) => { request = next; coordinator.notifyApprovalUpdated({ artifactId: 'secret-request', request: next }); return { ok: true }; },
      approvalsResolveBlockingDecision: async (args) => coordinator.resolveBlockingDecision(args),
      approvalsWaitForDecision: async (args) => {
        const pending = coordinator.waitForDecision(args);
        waiterReady?.();
        const result = await pending;
        return { ...result, request: ApprovalRequestSchema.parse(result.request) };
      },
      homeDomainAction: async ({ input, context }) => {
        performed = { input, authority: context.authority };
        return { v: 1, owner: secretInput.owner, id: 'company', displayName: 'Company', enabled: false, firstEnabledAt: null,
          securityRevision: 4, revision: 4, lastSuccessfulTest: null, createdByAccountId: 'account', createdAt: 1, updatedAt: 2,
          kind: 'oidc', secret: { configured: true, health: 'configured' },
          config: { v: 1, kind: 'oidc', issuer: 'https://identity.example.test', clientId: 'client', clientAuthenticationMethod: 'client_secret_basic',
            scopes: 'openid', httpTimeoutSeconds: 30, claims: { login: 'sub', email: 'email', groups: 'groups' },
            allow: { usersAllowlist: [], emailDomains: [], groupsAny: [], groupsAll: [] },
            fetchUserInfo: false, storeRefreshToken: false, ui: { buttonColor: null, iconHint: 'oidc' } } };
      },
    });
    const pending = executor.execute('identity.providers.secret.replace', secretInput, {
      surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' },
      defaultSessionId: 's1', defaultSessionMachineId: 'machine',
    });
    const admission = await Promise.race([
      pending.then(result => ({ kind: 'completed' as const, result })),
      ready.then(() => ({ kind: 'waiting' as const })),
    ]);
    expect(admission).toEqual({ kind: 'waiting' });
    expect(performed).toBeNull();
    expect(JSON.stringify(request)).not.toContain(secretInput.clientSecret);
    if (admission.kind !== 'waiting' || !request) return;
    const pendingRequest = ApprovalRequestV2Schema.parse(request);
    const decision = { kind: 'approve' as const, decidedAtMs: Date.now() };
    // A stored approval with settled checks still cannot authenticate the caller.
    request = ApprovalRequestV2Schema.parse({ ...pendingRequest, status: 'approved', decision,
      automaticChecks: { ...pendingRequest.automaticChecks, phase: 'passed', humanDecision: decision } });
    expect(await executor.replayApprovedApprovalRequest({ artifactId: 'secret-request', callerAuthority: 'account_automation' }))
      .toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(performed).toBeNull();
    expect(await executor.replayApprovedApprovalRequest({ artifactId: 'secret-request', callerAuthority: 'present_user' }))
      .toMatchObject({ ok: true });
    expect(await pending).toMatchObject({ ok: true, result: { id: 'company', revision: 4 } });
    expect(performed).toEqual({ input: secretInput, authority: 'present_user' });
    expect(JSON.stringify(request)).not.toContain(secretInput.clientSecret);
    coordinator.dispose();
  });

  it('refuses a password change from an Agent before anything is stored', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'password-request' }));
    const accountPasswordChangeAction = vi.fn(async () => ({ v: 1 as const, status: 'updated' as const }));
    const executor = createExecutor({ approvalsCreate, accountPasswordChangeAction });
    const passwordInput = { v: 1 as const, kind: 'plain' as const, expectedCredentialRevision: 1,
      currentAuthKey: Buffer.alloc(32, 1).toString('base64url'),
      newPasswordKey: { authKey: Buffer.alloc(32, 2).toString('base64url'), kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: Buffer.alloc(16, 3).toString('base64url') } } };
    for (const surface of ['agent', 'mcp'] as const) {
      expect(await executor.execute('account.password.change', passwordInput, {
        surface, authority: 'account_automation', actionCaller: { kind: 'host' },
        defaultSessionId: 's1', defaultSessionMachineId: 'machine',
      })).toMatchObject({ ok: false, details: { reason: 'unsupported_surface' } });
    }
    expect(approvalsCreate).not.toHaveBeenCalled();
    expect(accountPasswordChangeAction).not.toHaveBeenCalled();
  });
  it.each(['agent', 'mcp', 'cli'] as const)('defaults %s trigger removal to approval and executes a waived write without promoting authority', async surface => {
    let request: ApprovalRequest | null = null;
    const workflow = '11111111-1111-4111-8111-111111111111';
    const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
      v: 2, templateVersion: 1, triggerEvidence: null,
      workflow: { t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' } } },
    });
    if (recipe.kind !== 'available') throw new Error('Invalid workflow recipe fixture');
    let row: AutomationDefinitionDetail = { id: 'automation', name: 'Triggers', description: null,
      enabled: true, targetType: null, existingSessionId: null, templateVersion: 1,
      lastRunAt: null, createdAt: 1, updatedAt: 1, workflowDefinitionId: workflow, scopeSessionId: null,
      executionRecipe: recipe.recipe,
      assignments: [{ machineId: 'machine', enabled: true, priority: 0, updatedAt: 1 }],
      triggers: [{ id: 'trigger', revision: 0, enabled: true, createdAt: 1, updatedAt: 1,
        kind: 'schedule', schedule: { kind: 'interval', scheduleExpr: null, everyMs: 60_000, timezone: null },
        nextRunAt: 2, triggerDefinitionEnvelope: null }] };
    const unused = async (): Promise<never> => { throw new Error('Unexpected boundary operation'); };
    // Persistent Automation/Artifact and approval transports are the fake system boundaries.
    const definitions = createWorkflowDefinitionActions({ artifactStore: {
      read: async () => null, list: async () => ({ items: [] }), create: unused, update: unused, delete: unused,
    }, encodeListCursor: (row) => row.artifactId, assertDefinitionWriteAllowed: unused });
    const triggers = createWorkflowTriggerActions({ automations: {
      list: async () => ({ automations: [row], nextCursor: null }), get: async () => row,
      listDetails: async () => ({ automations: [row], nextCursor: null }),
      create: unused, delete: unused,
      reconcile: async (_id, raw) => {
        const input = AutomationDefinitionReconcileRequestSchema.parse(raw);
        row = { ...row, triggers: row.triggers.filter((trigger) => input.triggers.some((item) => item.triggerId === trigger.id)) };
        return row;
      },
    },
      openContext: async (row) => row.executionRecipe?.v === 2 && row.executionRecipe.workflow.t === 'plain'
        ? row.executionRecipe.workflow.v : null,
      sealContext: unused, newId: () => 'unused',
      resolveWorkflow: async (ref) => {
        const source = await resolveWorkflowDefinitionRefV1(ref, { readArtifact: (definitionId) => definitions.get({ definitionId }) });
        if (!source) throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
        return source.definition;
      },
    });
    const originalTriggers = row.triggers;
    let settings = ActionsSettingsV1Schema.parse({ v: 1 });
    const authorities: ActionExecutorContext['authority'][] = [];
    let confirmationAccepted = false;
    const confirm = vi.fn(async () => confirmationAccepted);
    const executor = createExecutor({
      presentUserActionConfirmation: confirm,
      workflowAction: createWorkflowActionExecutor({
        // This is the server feature-bit boundary; family dispatch/trigger semantics stay real.
        isWorkflowFeatureEnabled: () => true, definitions, triggers, runs: { execute: unused },
      }),
      readActionsSettings: (context) => {
        authorities.push(context?.authority);
        return settings;
      },
      approvalsCreate: async (input) => { request = input.request; return { artifactId: 'approval' }; },
      approvalsGet: async () => request,
      approvalsUpdate: async (input) => { request = input.request; return { ok: true }; },
    } satisfies Pick<ActionExecutorDeps, 'workflowAction' | 'readActionsSettings' | 'presentUserActionConfirmation'
      | 'approvalsCreate' | 'approvalsGet' | 'approvalsUpdate'>, { confirmUiDefault: true });
    expect(await executor.execute('workflow.trigger.remove', { automationId: 'automation', triggerId: 'trigger' }, {
      surface, authority: 'account_automation', actionCaller: { kind: 'host' },
    })).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'approval' } });
    expect(row.triggers).toHaveLength(1);
    expect(request).toMatchObject({ status: 'open', actionId: 'workflow.trigger.remove' });
    await executor.execute('approval.request.decide', { artifactId: 'approval', decision: 'approve' });
    expect(request).toMatchObject({ status: 'executed' });
    expect(row.triggers).toHaveLength(0);
    row = { ...row, triggers: originalTriggers };
    request = null;
    settings = ActionsSettingsV1Schema.parse({ v: 1,
      approvalWaivedSurfaces: { 'workflow.trigger.remove': [surface] } });
    authorities.length = 0;
    expect(await executor.execute('workflow.trigger.remove', { automationId: 'automation', triggerId: 'trigger' }, {
      surface, authority: 'account_automation', actionCaller: { kind: 'host' },
    })).toMatchObject({ ok: true });
    expect(row.triggers).toHaveLength(0);
    expect(request).toBeNull();
    expect(authorities.length).toBeGreaterThan(0);
    expect(authorities.every(authority => authority === 'account_automation')).toBe(true);
    // The same real family/trigger path admits the person's reversible UI edit.
    row = { ...row, triggers: originalTriggers };
    settings = ActionsSettingsV1Schema.parse({ v: 1 });
    request = null;
    expect(await executor.execute('workflow.trigger.remove', { automationId: 'automation', triggerId: 'trigger' }, {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
    })).toMatchObject({ ok: true });
    expect(row.triggers).toHaveLength(0);
    expect(request).toBeNull();
    row = { ...row, triggers: originalTriggers };
    settings = ActionsSettingsV1Schema.parse({ v: 1,
      actions: { 'workflow.trigger.remove': { approvalRequiredSurfaces: ['ui'] } } });
    expect(await executor.execute('workflow.trigger.remove', { automationId: 'automation', triggerId: 'trigger' }, {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, actionsSettings: settings,
    })).toEqual({ ok: false, errorCode: 'approval_canceled', error: 'approval_canceled',
      requestId: 'test-request:workflow.trigger.remove' });
    expect(row.triggers).toHaveLength(1);
    expect(request).toBeNull();
    confirmationAccepted = true;
    expect(await executor.execute('workflow.trigger.remove', { automationId: 'automation', triggerId: 'trigger' }, {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, actionsSettings: settings,
    })).toMatchObject({ ok: true });
    expect(row.triggers).toHaveLength(0);
    expect(request).toBeNull();
    expect(confirm).toHaveBeenCalledTimes(2);
  });
  it('refuses a credential approval of its own saved request and allows another token or the person to approve once', async () => {
    const initial = createApprovalRequest();
    if (initial.v !== 2) throw new Error('Expected current approval fixture');
    const { actionId, actionArgs } = initial;
    const { requestId } = initial.executionOriginV1;
    const accountId = 'account-1';
    const requesterId = '11111111-1111-4111-8111-111111111111';
    const otherCredentialId = '22222222-2222-4222-8222-222222222222';
    const target = { kind: 'session' as const, sessionId: 's1' };
    const grant = { ...API_TOKEN_FULL_GRANT_V1, approve: true };
    const authorization: ExternalActionExecutionAuthorizationV1 = {
      v: 1, token: 'home-signed-approval-fixture',
      binding: {
        serverIdentityId: 'home', accountId, principalId: accountId, credentialId: requesterId,
        machineId: 'machine-1', custodianAccountId: accountId, installationId: 'installation',
        actionId, requestId, target, grant,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input: actionArgs }),
      },
    };
    const signing = installationKeyPairFixture(new Uint8Array(32).fill(23));
    const saved = ApprovalRequestV2Schema.parse({
      ...initial, requestedSurface: 'api', approval: { flow: 'deferred', result: 'required' },
      executionOriginV1: {
        ...initial.executionOriginV1, surface: 'api', serverIdentityId: 'home',
        accountId, principalId: accountId, credentialId: requesterId,
        externalActionExecutionAuthorization: authorization,
        externalActionInputSignature: signExternalActionApprovalInputV1({
          authorizationToken: authorization.token, actionId, target, input: actionArgs, privateKey: signing.secretKey,
        }),
      },
    });
    let request: ApprovalRequest = saved;
    const messages: string[] = [];
    // The Artifact store, Machine's currentness verifier and Session effects are the system boundaries.
    const executor = createExecutor({
      approvalsGet: async () => request,
      approvalsUpdate: async ({ request: next, expectedStatus }) => {
        const transition = decideApprovalRequestTransition(request, next, { expectedStatus });
        if (!transition.ok) return transition;
        request = ApprovalRequestV2Schema.parse(next);
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: async ({ origin, request: next }) => verifyExternalActionApprovalInputV1({
        authorizationToken: origin.externalActionExecutionAuthorization?.token ?? '',
        actionId: next.actionId, target, input: next.actionArgs, publicKey: signing.publicKey,
        signature: origin.externalActionInputSignature ?? '',
      }),
      sessionSendMessage: async ({ message }) => {
        messages.push(message);
        return { status: 'accepted', localId: 'sent-message' };
      },
    });
    const credential = (credentialId: string): ActionExecutorContext => ({
      surface: 'api', authority: 'account_automation',
      externalActionCredential: { accountId, principalId: accountId, credentialId, grant },
    });
    const decide = { artifactId: 'a1', decision: 'approve' as const };
    for (const approver of [credential(otherCredentialId), undefined]) {
      request = saved;
      messages.length = 0;
      const refused = await executor.execute('approval.request.decide', decide, credential(requesterId));
      expect(refused, JSON.stringify(refused)).toMatchObject({
        ok: false, errorCode: 'approval_self_approval_forbidden', effectAttempted: false,
      });
      expect(request).toEqual(saved);
      expect(messages).toEqual([]);
      const approved = await executor.execute('approval.request.decide', decide, approver);
      expect(approved, JSON.stringify(approved)).toMatchObject({ ok: true, result: { status: 'executed' } });
      expect(await executor.execute('approval.request.decide', decide, credential(requesterId)))
        .toMatchObject({ ok: true, result: { status: 'executed' } });
      expect(request.status).toBe('executed');
      expect(messages).toEqual(['hello']);
    }
    for (const [decision, status] of [['reject', 'rejected'], ['cancel', 'canceled']] as const) {
      request = saved;
      messages.length = 0;
      expect(await executor.execute('approval.request.decide', { artifactId: 'a1', decision }, credential(requesterId)))
        .toMatchObject({ ok: true, result: { status } });
      expect(request.status).toBe(status);
      expect(messages).toEqual([]);
    }
  });

  it('lets an approve token decide a request without a saved credential ID or a grant for the requested Action', async () => {
    const request = createApprovalRequest();
    const approvalsUpdate = vi.fn(async () => ({ ok: true }));
    const executor = createExecutor({
      approvalsGet: async () => request,
      approvalsUpdate,
      sessionSendMessage: async () => ({ status: 'accepted' as const, localId: 'local-1' }),
    });
    const result = await executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' }, {
      surface: 'api', authority: 'account_automation',
      externalActionCredential: {
        accountId: 'account-1', principalId: 'token-1', credentialId: 'token-1',
        grant: { v: 1, actions: { families: [], ids: ['session.title.set'] }, targets: { sessions: ['s1'], machines: [] },
          approve: true, origins: [], models: null, permissionModes: null, create: null },
      },
    });
    expect(result).toMatchObject({ ok: true });
    expect(approvalsUpdate).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({ status: 'executed' }) }));
  });

  it('refuses approval target escape before artifact mutation', async () => {
    const request = createApprovalRequest();
    const approvalsUpdate = vi.fn(async () => ({ ok: true }));
    // The contributed-artifact transport reports that this is an ordinary host artifact.
    const targetActionApprovalReplay = async () => null;
    const executor = createExecutor({ approvalsGet: async () => request, approvalsUpdate, targetActionApprovalReplay });
    const result = await executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'reject' }, {
      surface: 'api', authority: 'account_automation',
      externalActionCredential: {
        accountId: 'account-1', principalId: 'token-1', credentialId: 'token-1',
        grant: { v: 1, actions: null, targets: { sessions: ['other-session'], machines: [] },
          approve: true, origins: [], models: null, permissionModes: null, create: null },
      },
    });
    expect(result).toMatchObject({ ok: false, errorCode: 'credential_scope_denied',
      error: 'The token does not allow access to this target.',
      details: { reason: 'target_not_granted' } });
    expect(approvalsUpdate).not.toHaveBeenCalled();
  });

  it('does not let approve cover token management or a missing approve grant', async () => {
    const executor = createExecutor();
    const context = {
      surface: 'api' as const, authority: 'account_automation' as const,
      externalActionCredential: {
        accountId: 'account-1', principalId: 'token-1', credentialId: 'token-1',
        grant: { v: 1 as const, actions: null, targets: null, approve: false,
          origins: [], models: null, permissionModes: null, create: null },
      },
    };
    expect(await executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' }, context))
      .toMatchObject({ ok: false, errorCode: 'present_user_required' });
    context.externalActionCredential.grant.approve = true;
    expect(await executor.execute('account.apiTokens.create', {}, context))
      .toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(await executor.execute('account.apiTokens.revokeAll', {}, context))
      .toMatchObject({ ok: false, errorCode: 'present_user_required' });
  });

  it('requires an Artifact owner for durable Session approvals instead of a Session-local confirmation', async () => {
    const sessionActionConfirmation = vi.fn(async () => ({ decision: 'approve' as const, isCurrent: () => true }));
    const sessionWorkStateGet = vi.fn();
    const executor = createExecutor({
      sessionActionConfirmation,
      sessionWorkStateGet,
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: {
        'session.work_state.get': { approvalRequiredSurfaces: ['agent'] },
      } }),
    });
    expect(await executor.execute('session.work_state.get', { sessionId: 's1' }, {
      surface: 'agent', authority: 'account_automation', defaultSessionId: 's1',
    })).toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
    expect(sessionActionConfirmation).not.toHaveBeenCalled();
    expect(sessionWorkStateGet).not.toHaveBeenCalled();
  });

  it('routes plugin dev-loop actions through one executor dependency on the agent surface', async () => {
    const pluginsDevLoopAction = vi.fn(async ({ actionId }) => ({
      kind: actionId.replaceAll('.', '_'),
      ok: true,
    }));
    const executor = createExecutor({ pluginsDevLoopAction } as any);

    for (const [actionId, input] of [
      ['plugins.list', {}],
      ['plugins.uninstall', { pluginId: 'acme.dev-loop' }],
    ] as const) {
      const result = await executor.execute(
        actionId as any,
        input,
        {
          surface: 'agent' as any,
          bypassApprovals: true,
          ...(actionId === 'plugins.uninstall'
            ? { authority: 'present_user' as const }
            : {}),
        },
      );

      expect(result).toEqual({
        ok: true,
        result: {
          kind: actionId.replaceAll('.', '_'),
          ok: true,
        },
      });
      expect(pluginsDevLoopAction).toHaveBeenCalledWith({
        actionId,
        input,
        context: expect.objectContaining({ surface: 'agent' }),
      });
    }
  });

  it.each(['rpc', 'cli', 'agent', 'mcp'] as const)('lists approval requests through the bounded approval artifact store on %s', async surface => {
    const approvalsList = vi.fn(async () => ({
      items: [
        {
          artifactId: 'a1',
          status: 'open',
          actionId: 'session.message.send',
          summary: 'Send message',
          updatedAtMs: 2,
        },
      ],
      queryPlan: {
        kind: 'approval_artifact_header_scan',
        hydratedTranscripts: false,
      },
    }));

    const executor = createExecutor({ approvalsList } as any);
    const res = await executor.execute(
      'approval.request.list' as any,
      { status: 'open', limit: 5 },
      { surface, serverId: 'server-1' },
    );

    expect(res).toEqual({
      ok: true,
      result: {
        items: [
          {
            artifactId: 'a1',
            status: 'open',
            actionId: 'session.message.send',
            summary: 'Send message',
            updatedAtMs: 2,
          },
        ],
        queryPlan: {
          kind: 'approval_artifact_header_scan',
          hydratedTranscripts: false,
        },
      },
    });
    expect(approvalsList).toHaveBeenCalledWith({
      status: 'open',
      limit: 5,
      serverId: 'server-1',
    });
  });

  it('binds public approval list reads to the external Session target', async () => {
    const approvalsList = vi.fn(async () => ({
      items: [],
      nextCursor: null,
      queryPlan: { kind: 'approval_artifact_header_scan', hydratedTranscripts: false },
    }));
    const executor = createExecutor({ approvalsList } as any);
    await executor.execute('approval.request.list' as any, { status: 'open' }, {
      surface: 'ui', externalActionTarget: { kind: 'session', sessionId: 'mounted-session' },
    });
    expect(approvalsList).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'mounted-session' }));
  });

  it.each(['rpc', 'cli', 'agent', 'mcp'] as const)('gets approval requests through the keyed approval artifact dependency on %s', async surface => {
    const request = createApprovalRequest();
    const approvalsGet = vi.fn(async () => request);

    const executor = createExecutor({ approvalsGet });
    const res = await executor.execute(
      'approval.request.get' as any,
      { artifactId: 'a1' },
      { surface, serverId: 'server-1' },
    );

    expect(res).toEqual({
      ok: true,
      result: {
        artifactId: 'a1',
        request,
        canAllow: false,
        queryPlan: {
          kind: 'approval_artifact_id_lookup',
          backingStore: 'ArtifactStore',
          boundedBy: 'approval artifact id',
          hydratedTranscripts: false,
        },
      },
    });
    expect(approvalsGet).toHaveBeenCalledWith({ artifactId: 'a1', serverId: 'server-1' });
  });

  it.each(['ui', 'cli'] as const)('reads a first-use registry install approval through the public %s Action', async surface => {
    const actionId = 'agents.acp.backends.installFromRegistry';
    const fromRegistry = { sourceId: 'builtin:acp-registry', itemId: 'codex-acp', version: '2.2.2' };
    const actionArgs = getActionSpec(actionId).inputSchema.parse({ fromRegistry });
    const request = ApprovalRequestV2Schema.parse(createApprovalRequest('open', { actionId, actionArgs }));
    // The private Artifact read is the persistence boundary; public projection,
    // Action dispatch and strict output validation retain their real wiring.
    const executor = createExecutor({ approvalsGet: async () => request });
    const response = await executor.execute('approval.request.get', { artifactId: 'first-use' }, { surface });
    expect(response).toMatchObject({ ok: true, result: { request: { v: 2, actionId, actionArgs } } });
    if (!response.ok) throw new Error(response.errorCode);
    expect(getActionSpec('approval.request.get').outputSchema.parse(response.result)).toMatchObject({
      request: { actionArgs: { fromRegistry } },
    });
  });

  it('does not disclose an approval outside the external Session target', async () => {
    const approvalsGet = vi.fn(async () => createApprovalRequest('open', {
      createdBy: { surface: 'mcp', sessionId: 'other-session' },
    }));
    const executor = createExecutor({ approvalsGet });
    const res = await executor.execute('approval.request.get' as any, { artifactId: 'a1' }, {
      surface: 'ui', externalActionTarget: { kind: 'session', sessionId: 'mounted-session' },
    });
    expect(res).toEqual({ ok: false, errorCode: 'approval_not_found', error: 'approval_not_found',
      requestId: 'test-request:approval.request.get' });
  });

  it('reads released V1 approval history without publishing unknown retained authority fields', async () => {
    // V1's released reader preserves unknown stored fields; that does not make
    // those fields public display metadata or current replay authority.
    const request = ApprovalRequestV1Schema.parse({
      v: 1, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'cli' },
      actionId: 'session.message.send', actionArgs: { sessionId: 's1', message: 'hello' }, summary: 'Send message',
      retainedCredential: 'synthetic-legacy-private-authority',
      executionOriginV1: { externalActionExecutionAuthorization: { token: 'synthetic-legacy-private-authority' } },
    });
    const executor = createExecutor({ approvalsGet: async () => request });
    const response = await executor.execute('approval.request.get', { artifactId: 'legacy' }, { surface: 'cli' });
    expect(response).toMatchObject({ ok: true, result: { request: {
      v: 1, actionId: request.actionId, actionArgs: request.actionArgs, summary: request.summary,
    } } });
    expect(JSON.stringify(response)).not.toContain('synthetic-legacy-private-authority');
    expect(request).toHaveProperty('retainedCredential', 'synthetic-legacy-private-authority');
  });

  it.each([1, 2] as const)('reads retained V%s predecessor approval history through the current token observation policy', async (version) => {
    const legacySummary = securityTokenSummary;
    const publicSummary = { ...legacySummary, label: {
      content: { t: 'plain', v: legacySummary.label }, recipientEnvelope: null, legacyPlaintext: true,
    } };
    const historicalV1 = ApprovalRequestV1Schema.parse({
      v: 1, status: 'executed', createdAtMs: 1, updatedAtMs: 3, createdBy: { surface: 'cli' },
      actionId: 'account.apiTokens.create', actionArgs: { tokenId: securityTokenSummary.tokenId, label: 'Requested embed' },
      summary: 'Create token', decision: { kind: 'approve', decidedAtMs: 2 },
      execution: { executedAtMs: 3, ok: true, result: { apiToken: securityTokenSummary, token: securityToken } },
    });
    // This is the terminal V2 safe-summary shape emitted by the pre-label
    // projectSettledApprovalExecution writer. It never persisted the bearer.
    const historicalV2: ApprovalRequest = {
      ...createApprovalRequest('executed', {
        createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId: 'account.apiTokens.create',
        actionArgs: { tokenId: legacySummary.tokenId, label: legacySummary.label },
      }),
      execution: { executedAtMs: 3, ok: true, result: { apiToken: legacySummary } },
    };
    const request = version === 1 ? historicalV1 : historicalV2;
    const executor = createExecutor({ approvalsGet: async () => request });
    const response = await executor.execute('approval.request.get', { artifactId: 'legacy-token' }, { surface: 'mcp' });
    expect(response).toMatchObject({ ok: true, result: { request: {
      execution: { result: { apiToken: publicSummary } },
    } } });
    expect(JSON.stringify(response).includes(securityToken)).toBe(false);
    if (!response.ok || typeof response.result !== 'object' || response.result === null) throw new Error('Expected approval read');
    const publicRequest = Reflect.get(response.result, 'request');
    expect(ApprovalRequestPublicSettlementSchema.parse(publicRequest)).toMatchObject({ actionId: request.actionId,
      status: 'executed', execution: { ok: true, result: { apiToken: publicSummary } } });
    expect(ApprovalRequestPublicSettlementSchema.safeParse({ ...publicRequest, status: 'open' }).success).toBe(false);
    expect(ApprovalRequestPublicSettlementSchema.safeParse({ ...publicRequest, status: 'failed' }).success).toBe(false);
    expect(request.execution?.result).toMatchObject({ apiToken: { label: legacySummary.label } });
    if (request.v === 1) expect(request.execution?.result).toHaveProperty('token', securityToken);
    else expect(request.execution?.result).not.toHaveProperty('token');
  });

  it('reads released V1 approval history through the current credential input observation policy', async () => {
    const input = { password: 'synthetic-legacy-password', reauthenticationProof: 'synthetic-legacy-proof' };
    const request = ApprovalRequestV1Schema.parse({
      v: 1, status: 'approved', createdAtMs: 1, updatedAtMs: 2, createdBy: { surface: 'cli' },
      actionId: 'account.password.change', actionArgs: input, summary: 'Change password',
      origin: { kind: 'transcript_tool_call', sessionId: 's1', toolName: 'action_execute', toolInput: { actionId: 'account.password.change', input } },
      preview: { actionArgs: input }, decision: { kind: 'approve', decidedAtMs: 2, narrowedInput: input },
    });
    const executor = createExecutor({ approvalsGet: async () => request });
    const response = await executor.execute('approval.request.get', { artifactId: 'legacy-password' }, { surface: 'cli' });
    expect(response).toMatchObject({ ok: true, result: { request: { actionId: request.actionId, actionArgs: {} } } });
    expect(JSON.stringify(response)).not.toContain('synthetic-legacy-password');
    expect(JSON.stringify(response)).not.toContain('synthetic-legacy-proof');
    expect(request.actionArgs).toEqual(input);
  });

  it.each(['cli', 'agent', 'mcp'] as const)('discovers both approval reads through real %s Action search', async surface => {
    const result = await createExecutor().execute('action.spec.search', { query: 'approval', limit: 100 }, { surface });
    expect(result).toMatchObject({ ok: true, result: { actionSpecs: expect.arrayContaining([
      expect.objectContaining({ id: 'approval.request.list' }), expect.objectContaining({ id: 'approval.request.get' }),
    ]) } });
  });

  it('does not route non-surfaced actions through approvals even when a policy requires approvals', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'a1' }));

    const executor = createExecutor({
      approvalsCreate,
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: { ['ui.voice_global.reset']: { approvalRequiredSurfaces: ['cli'] } } }),
    } as any);

    const res = await executor.execute(
      'ui.voice_global.reset' as any,
      {},
      { surface: 'cli' },
    );

    expect(res).toEqual(expect.objectContaining({
      ok: false,
      errorCode: 'action_disabled',
      error: 'action_disabled',
      details: expect.objectContaining({
        actionId: 'ui.voice_global.reset',
        surface: 'cli',
        reason: 'unsupported_surface',
      }),
    }));
    expect(approvalsCreate).not.toHaveBeenCalled();
  });

  it('routes actions through approvals when required by the caller policy', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'a1' }));
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-1' }));

    const executor = createExecutor({
      approvalsCreate,
      sessionSendMessage,
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: { ['session.message.send']: { approvalRequiredSurfaces: ['mcp'] } } }),
    } as any);

    const res = await executor.execute(
      'session.message.send' as any,
      { sessionId: 's1', message: 'hello' },
      { surface: 'mcp' },
    );

    expect(res.ok).toBe(true);
    expect(sessionSendMessage).not.toHaveBeenCalled();
    expect(approvalsCreate).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        actionId: 'session.message.send',
        createdBy: expect.objectContaining({ surface: 'mcp', sessionId: 's1' }),
      }),
    }));
    expect((res as any).result?.kind).toBe('approval_request_created');
    expect((res as any).result?.artifactId).toBe('a1');
  });

  it('puts the Action-owned human summary in the canonical approval preview', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'a1' }));
    const executor = createExecutor({
      approvalsCreate,
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: { ['session.message.send']: { approvalRequiredSurfaces: ['mcp'] } } }),
    } as any);

    const authoredSummary = 'Caller-authored replacement summary';
    await executor.execute('approval.request.create', { actionId: 'session.message.send',
      actionArgs: { sessionId: 's1', message: 'hello' }, summary: authoredSummary, createdBy: { surface: 'mcp', sessionId: 's1' } });

    const produced = approvalsCreate.mock.calls[0]?.[0]?.request;
    const consumed = ApprovalRequestV2Schema.parse(produced);
    expect(consumed.summary).not.toBe(authoredSummary);
    expect(consumed.preview).toEqual(expect.objectContaining({
      summary: consumed.summary,
    }));
    expect(ApprovalRequestV2Schema.safeParse({
      ...produced,
      unknownField: true,
    }).success).toBe(false);
  });

  it('uses host-provided approval preview metadata for plugin installs', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'a1' }));
    const buildApprovalPreview = vi.fn(async ({ actionId, input }) => ({
      pluginInstall: {
        actionId,
        path: (input as any).path,
        plugin: {
          id: 'acme.dev-loop',
          version: '1.0.0',
          title: 'Acme Dev Loop',
        },
        provenance: {
          sourceKind: 'path',
        },
        permissions: {
          required: ['network'],
          optional: ['filesystem.read'],
        },
      },
    }));
    const executor = createExecutor({
      approvalsCreate,
      buildApprovalPreview,
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: { ['plugins.install']: { approvalRequiredSurfaces: ['agent'] } } }),
    } as any);

    const res = await executor.execute(
      'plugins.install' as any,
      { path: '/tmp/acme-dev-loop', dev: true },
      { surface: 'agent' as any, authority: 'present_user' },
    );

    expect(res.ok).toBe(true);
    expect(buildApprovalPreview).toHaveBeenCalledWith({
      actionId: 'plugins.install',
      input: { path: '/tmp/acme-dev-loop', dev: true },
      context: expect.objectContaining({ surface: 'agent' }),
      defaultPreview: {
        actionId: 'plugins.install',
        actionArgs: { path: '/tmp/acme-dev-loop', dev: true },
        summary: expect.any(String),
      },
    });
    expect(approvalsCreate).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        actionId: 'plugins.install',
        preview: expect.objectContaining({
          summary: expect.any(String),
          pluginInstall: expect.objectContaining({
            plugin: {
              id: 'acme.dev-loop',
              version: '1.0.0',
              title: 'Acme Dev Loop',
            },
            provenance: expect.objectContaining({ sourceKind: 'path' }),
            permissions: {
              required: ['network'],
              optional: ['filesystem.read'],
            },
          }),
        }),
      }),
    }));
  });

  it('does not persist an explicit approval request after preview cancellation', async () => {
    const controller = new AbortController();
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'must-not-exist' }));
    const executor = createExecutor({
      approvalsCreate,
      buildApprovalPreview: async ({ defaultPreview }) => {
        controller.abort();
        return defaultPreview;
      },
    });

    await expect(executor.execute('approval.request.create' as any, {
      actionId: 'session.message.send',
      actionArgs: { sessionId: 's1', message: 'hello' },
      summary: 'Send message',
      createdBy: { surface: 'system' },
    }, {
      surface: 'mcp',
      signal: controller.signal,
    })).resolves.toEqual({
      ok: false,
      errorCode: 'cancelled',
      error: 'cancelled',
      failureCause: { errorClass: 'Error', errorCode: 'cancelled', httpStatus: null, phase: 'dispatch' },
      requestId: 'test-request:approval.request.create',
    });
    expect(approvalsCreate).not.toHaveBeenCalled();
  });

  it('returns a failed domain preparation without creating an unrepresentable approval', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'must-not-exist' }));
    const failure = { ok: false as const, errorCode: 'install_unavailable', error: 'Exact source is unavailable' };
    const executor = createExecutor({ approvalsCreate, buildApprovalPreview: async () => failure });
    await expect(executor.execute('approval.request.create', {
      actionId: 'plugins.install', actionArgs: { path: '@acme/external', kind: 'npm' },
      summary: 'Install plugin', createdBy: { surface: 'system' },
    }, { surface: 'mcp' })).resolves.toEqual({ ...failure, requestId: 'test-request:approval.request.create' });
    expect(approvalsCreate).not.toHaveBeenCalled();
  });

  it('records transcript tool-call origin metadata on policy-created approvals', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'a1' }));
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-1' }));

    const executor = createExecutor({
      approvalsCreate,
      sessionSendMessage,
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: { ['session.message.send']: { approvalRequiredSurfaces: ['agent'] } } }),
    } as any);

    const res = await executor.execute(
      'session.message.send' as any,
      { sessionId: 's1', message: 'hello' },
      {
        surface: 'agent',
        defaultSessionId: 's1',
        callerPermissionMode: 'yolo',
        causalPermissionAuthority: {
          kind: 'admittedSessionInputV1',
          admittedPermissionCeiling: 'read-only',
        },
        sessionInputSource: {
          sourceSessionId: 's1',
          sourceTurnId: 'turn-1',
          via: 'action',
        },
        approvalOrigin: {
          kind: 'transcript_tool_call',
          sessionId: 's1',
          toolCallId: 'tool-1',
          toolName: 'session_message_send',
          toolInput: { sessionId: 's1', message: 'hello' },
        },
      } as any,
    );

    expect(res.ok).toBe(true);
    expect(sessionSendMessage).not.toHaveBeenCalled();
    expect(approvalsCreate).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        actionId: 'session.message.send',
        origin: {
          kind: 'transcript_tool_call',
          sessionId: 's1',
          toolCallId: 'tool-1',
          toolName: 'session_message_send',
          toolInput: { sessionId: 's1', message: 'hello' },
        },
      }),
    }));
  });

  it('leaves private child preferences unread when a signed requester demands no reviewed child', async () => {
    // bob runs on alice's Machine. His admission already carries his policy, and
    // the Machine cannot open his private Settings.
    const actionId = 'session.message.send' as const;
    const input = { sessionId: 's1', message: 'hello' };
    const own = sharedRequesterContext(actionId, input);
    const authorization = own.externalActionExecutionAuthorization!;
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-1' }));
    const readActionsSettings = vi.fn(() => { throw createActionExecuteFailureError({ ok: false,
      errorCode: 'requester_account_material_unavailable', error: 'requester_account_material_unavailable' }); });
    const executor = createExecutor({ sessionSendMessage, readActionsSettings });

    const result = await executor.execute(actionId, input, { ...own, runtimeAccountId: 'bob', actionsSettings: undefined,
      externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({
        ...authorization, binding: { ...authorization.binding, accountId: 'bob' } }),
      externalRequesterPolicy: { actionId, requestId: authorization.binding.requestId, approvalRequired: false } });

    expect(result).toMatchObject({ ok: true, result: { status: 'accepted' } });
    expect(sessionSendMessage).toHaveBeenCalledTimes(1);
    expect(readActionsSettings).not.toHaveBeenCalled();
  });

  it('rejects a policy-created cross-session Agent approval before persistence when its source witness is missing', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'must-not-exist' }));
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-1' }));

    const executor = createExecutor({
      approvalsCreate,
      sessionSendMessage,
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: { ['session.message.send']: { approvalRequiredSurfaces: ['agent'] } } }),
    } as any);

    const res = await executor.execute(
      'session.message.send' as any,
      { sessionId: 'target-session', message: 'hello target' },
      {
        surface: 'agent',
        defaultSessionId: 'requesting-session',
        callerPermissionMode: 'yolo',
        causalPermissionAuthority: {
          kind: 'admittedSessionInputV1',
          admittedPermissionCeiling: 'read-only',
        },
      } as any,
    );

    expect(res).toEqual({
      ok: false,
      errorCode: 'causal_permission_authority_invalid',
      error: 'Happier can’t tell whose request this turn answers, so it didn’t run this. Ask the person to send a message, then try again.',
      requestId: 'test-request:session.message.send',
    });
    expect(approvalsCreate).not.toHaveBeenCalled();
    expect(sessionSendMessage).not.toHaveBeenCalled();
  });

  it('lets the message owner authorize a policy-created cross-session Agent approval with a host-stamped source witness', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'a1' }));
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-1' }));

    const executor = createExecutor({
      approvalsCreate,
      sessionSendMessage,
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: { ['session.message.send']: { approvalRequiredSurfaces: ['agent'] } } }),
    } as any);

    const res = await executor.execute(
      'session.message.send' as any,
      { sessionId: 'target-session', message: 'hello target' },
      {
        surface: 'agent',
        defaultSessionId: 'requesting-session',
        callerPermissionMode: 'yolo',
        causalPermissionAuthority: {
          kind: 'admittedSessionInputV1',
          admittedPermissionCeiling: 'read-only',
        },
        sessionInputSource: {
          sourceSessionId: 'requesting-session',
          sourceTurnId: 'turn-cross-session',
          via: 'action',
        },
        approvalOrigin: {
          kind: 'transcript_tool_call',
          sessionId: 'requesting-session',
          toolCallId: 'tool-cross-session',
          toolName: 'session_message_send',
          toolInput: { sessionId: 'target-session', message: 'hello target' },
        },
      } as any,
    );

    expect(res).toMatchObject({
      ok: true,
      result: { kind: 'approval_request_created', artifactId: 'a1' },
    });
    expect(sessionSendMessage).not.toHaveBeenCalled();
    expect(approvalsCreate).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        actionId: 'session.message.send',
        actionArgs: { sessionId: 'target-session', message: 'hello target' },
        createdBy: expect.objectContaining({
          surface: 'agent',
          sessionId: 'requesting-session',
        }),
        origin: expect.objectContaining({
          kind: 'transcript_tool_call',
          sessionId: 'requesting-session',
          toolCallId: 'tool-cross-session',
          toolName: 'session_message_send',
        }),
        executionOriginV1: expect.objectContaining({
          causalPermissionAuthority: {
            kind: 'admittedSessionInputV1',
            admittedPermissionCeiling: 'read-only',
          },
          sessionInputSource: {
            sourceSessionId: 'requesting-session',
            sourceTurnId: 'turn-cross-session',
            via: 'action',
          },
        }),
      }),
    }));
  });

  it('records createdBy.surface=cli when approvals are created from the CLI surface', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'a1' }));
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-1' }));

    const executor = createExecutor({
      approvalsCreate,
      sessionSendMessage,
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: { ['session.message.send']: { approvalRequiredSurfaces: ['cli'] } } }),
    });

    const res = await executor.execute(
      'session.message.send' as any,
      { sessionId: 's1', message: 'hello' },
      { surface: 'cli' },
    );

    expect(res.ok).toBe(true);
    expect(sessionSendMessage).not.toHaveBeenCalled();
    expect(approvalsCreate).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        createdBy: expect.objectContaining({ surface: 'cli', sessionId: 's1' }),
      }),
    }));
  });

  it('marks approval requests created from the CLI surface as createdBy.surface=cli', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'a1' }));

    const executor = createExecutor({
      approvalsCreate,
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: { ['session.message.send']: { approvalRequiredSurfaces: ['cli'] } } }),
    } as any);

    const res = await executor.execute(
      'session.message.send' as any,
      { sessionId: 's1', message: 'hello' },
      { surface: 'cli' },
    );

    expect(res.ok).toBe(true);
    expect(approvalsCreate).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        createdBy: expect.objectContaining({ surface: 'cli', sessionId: 's1' }),
      }),
    }));
  });

  it('routes eligible actions through approvals when required by the caller policy', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'a1' }));
    const executionRunStart = vi.fn(async () => ({ ok: true }));

    const executor = createExecutor({
      approvalsCreate,
      executionRunStart,
      readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: { ['review.start']: { approvalRequiredSurfaces: [context.surface ?? 'ui'] } } }),
    } as any);

    const res = await executor.execute(
      'review.start' as any,
      { sessionId: 's1', reviewers: [{ kind: 'engine', engineId: 'x' }], instructions: 'y' },
      { surface: 'cli' },
    );

    expect(res.ok).toBe(true);
    expect(executionRunStart).not.toHaveBeenCalled();
    expect((res as any).result?.kind).toBe('approval_request_created');
    expect((res as any).result?.artifactId).toBe('a1');
  });

  it.each([
    {
      name: 'approval storage is unavailable',
      overrides: {},
      context: { surface: 'cli' as const, actionCaller: { kind: 'host' as const } },
    },
    {
      name: 'plugin approval provenance is incomplete',
      overrides: { approvalsCreate: vi.fn(async () => ({ artifactId: 'a1' })) },
      context: {
        surface: 'plugin' as const,
        actionCaller: { kind: 'plugin' as const, pluginId: 'acme.plugin' },
      },
    },
  ])('classifies $name before execution.run.start dispatch as noRunCreated', async ({ overrides, context }) => {
    const executionRunStart = vi.fn(async () => ({
      runId: 'run-1',
      callId: 'call-1',
      sidechainId: 'sidechain-1',
    }));
    const executor = createExecutor({
      executionRunStart,
      readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: { ['execution.run.start']: { approvalRequiredSurfaces: [context.surface ?? 'ui'] } } }),
      ...overrides,
    });

    await expect(executor.execute('execution.run.start' as any, {
      sessionId: 's1',
      intent: 'delegate',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Inspect the change.',
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
    }, context)).resolves.toEqual({
      ok: false,
      errorCode: context.surface === 'plugin'
        ? 'plugin_action_caller_required'
        : 'approvals_not_supported',
      error: context.surface === 'plugin'
        ? 'plugin_action_caller_required'
        : 'approvals_not_supported',
      ...(context.surface === 'plugin' ? {} : { failureCause: {
        phase: 'approval.artifact_create', errorClass: 'Error', errorCode: 'approvals_not_supported', httpStatus: null,
        nativeErrorReason: 'request_creation_unavailable',
      } }),
      details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } },
      requestId: 'test-request:execution.run.start',
    });
    expect(executionRunStart).not.toHaveBeenCalled();
  });

  it('distinguishes a host that cannot continue an admitted Ask from one that cannot create it', async () => {
    const execute = vi.fn(async () => ({ ok: true as const, result: { items: [] } }));
    const approval = {
      actionId: 'agents.backends.list' as const,
      input: {},
      context: { surface: 'cli' as const, serverId: 'server-1', actionCaller: { kind: 'host' as const } },
      execute,
    };
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'a1' }));
    await expect(createExecutor({ approvalsCreate }).requestApprovalForAdmittedInvocation(approval))
      .resolves.toMatchObject({
        ok: false,
        errorCode: 'approvals_not_supported',
        failureCause: { phase: 'approval.continuation', nativeErrorReason: 'continuation_unavailable' },
      });
    expect(approvalsCreate).toHaveBeenCalledOnce();
    await expect(createExecutor().requestApprovalForAdmittedInvocation(approval)).resolves.toMatchObject({
      ok: false,
      errorCode: 'approvals_not_supported',
      failureCause: { phase: 'approval.artifact_create', nativeErrorReason: 'request_creation_unavailable' },
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it.each(['cli', 'mcp'] as const)('routes %s approval custody without executing when no live waiter is available', async (surface) => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'a1' }));
    const agentsBackendsList = vi.fn(async () => ({ items: [] }));

    const executor = createExecutor({
      approvalsCreate,
      agentsBackendsList,
      readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: { ['agents.backends.list']: { approvalRequiredSurfaces: [context.surface ?? 'ui'] } } }),
    } as any);

    const res = await executor.execute(
      'agents.backends.list' as any,
      {},
      { surface },
    );

    expect(res).toEqual({ ok: true, result: { kind: 'approval_request_created', artifactId: 'a1', actionId: 'agents.backends.list' } });
    expect(agentsBackendsList).not.toHaveBeenCalled();
    expect(approvalsCreate).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        actionId: 'agents.backends.list',
        approval: { flow: 'deferred', result: 'required' },
        createdBy: expect.objectContaining({ surface }),
      }),
    }));
  });

  it('defers API policy approvals even when the Action normally has a blocking result', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'api-approval-1' }));
    const approvalsUpdate = vi.fn(async () => ({ ok: true as const }));
    const approvalsWaitForDecision = vi.fn(async () => {
      throw new Error('external API approvals must not wait for a decision');
    });

    const executor = createExecutor({
      approvalsCreate,
      approvalsUpdate,
      approvalsWaitForDecision,
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: { ['action.spec.search']: { approvalRequiredSurfaces: ['api'] } } }),
    });

    await expect(executor.execute(
      'action.spec.search',
      { query: 'approval', limit: 1 },
      {
        surface: 'api',
        authority: 'account_automation',
        actionCaller: { kind: 'host' },
        externalActionCredential: { accountId: 'account-1', principalId: 'account-1', credentialId: 'credential-1', grant: API_TOKEN_FULL_GRANT_V1 },
        externalActionTarget: { kind: 'machine', machineId: 'machine-1' },
        externalActionExecutionAuthorization: {
          v: 1,
          token: 'invocation-authorization',
          binding: {
            serverIdentityId: 'server-1',
            accountId: 'account-1',
            principalId: 'account-1',
            credentialId: 'credential-1',
            grant: API_TOKEN_FULL_GRANT_V1,
            machineId: 'machine-1',
            custodianAccountId: 'account-1',
            installationId: 'installation-1',
            actionId: 'action.spec.search',
            requestId: 'test-request:action.spec.search',
            requestEnvelopeDigest: 'a'.repeat(43),
            target: { kind: 'machine', machineId: 'machine-1' },
          },
        },
        signExternalActionApprovalInput: () => 'a'.repeat(4_412),
      },
    )).resolves.toEqual({
      ok: true,
      result: {
        kind: 'approval_request_created',
        artifactId: 'api-approval-1',
        actionId: 'action.spec.search',
      },
    });
    expect(approvalsWaitForDecision).not.toHaveBeenCalled();
    expect(approvalsCreate).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        actionId: 'action.spec.search',
        executionOriginV1: expect.objectContaining({ credentialId: 'credential-1' }),
        approval: { flow: 'deferred', result: 'required' },
      }),
    }));
  });

  it('declines the person’s own invitation confirmation before any effect or approval Artifact', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'ui-home-approval-1' }));
    const approvalsUpdate = vi.fn(async () => ({ ok: true as const }));
    const approvalsWaitForDecision = vi.fn(async ({ request }: { request: ApprovalRequest }) => ({
      decision: 'reject' as const,
      request: {
        ...request,
        status: 'rejected' as const,
        decision: { kind: 'reject' as const, decidedAtMs: 2 },
      },
    }));
    const homeDomainAction = vi.fn(async () => {
      throw new Error('the mutation must remain gated until the approval owner replays it');
    });
    const executor = createExecutor({
      approvalsCreate,
      approvalsUpdate,
      approvalsWaitForDecision,
      presentUserActionConfirmation: async () => false,
      homeDomainAction,
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: { ['teams.invitations.create']: { approvalRequiredSurfaces: ['ui'] } } }),
    }, { confirmUiDefault: true });

    await expect(executor.execute(
      'teams.invitations.create' as any,
      {
        v: 1,
        teamId: 'team-1',
        role: 'member',
        historyAccess: 'from_membership',
        recipientEmail: null,
        requestKey: 'invite-request-1',
      },
      {
        surface: 'ui',
        authority: 'present_user',
        actionCaller: { kind: 'host' },
        runtimeAccountId: 'account-1',
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
          'teams.invitations.create': { approvalRequiredSurfaces: ['ui'] },
        } }),
      },
    )).resolves.toEqual({ ok: false, errorCode: 'approval_canceled', error: 'approval_canceled',
      requestId: 'test-request:teams.invitations.create' });
    expect(approvalsWaitForDecision).not.toHaveBeenCalled();
    expect(homeDomainAction).not.toHaveBeenCalled();
    expect(approvalsCreate).not.toHaveBeenCalled();
  });

  it.each(['execute', 'prepare'] as const)('holds a blocking automated MCP sign-in result after %s while preserving the original person custody', async mode => {
    const actionId = 'mcp.servers.signIn.start';
    const input = getActionSpec(actionId).inputSchema.parse({ serverId: 'mcp-server' });
    const output = getActionSpec(actionId).outputSchema!.parse({ attemptId: 'attempt',
      authorizationUrl: 'https://home.example/sign-in/private-one-time-bearer', expiresAtMs: 100, machineId: 'machine-1' });
    for (const surface of ['agent', 'cli'] as const) {
      const coordinator = createBlockingApprovalCoordinator();
      let stored: ApprovalRequest | null = null;
      let signalWaiting!: () => void;
      const waiting = new Promise<void>(resolve => { signalWaiting = resolve; });
      const effects: unknown[] = [];
      const executor = createExecutor({
        // The Artifact store and native MCP sign-in adapter are the system boundaries.
        approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'mcp-sign-in' }; },
        approvalsGet: async () => stored,
        approvalsUpdate: async ({ request, expectedStatus }) => {
          if (!stored) throw new Error('missing_approval');
          const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
          if (!transition.ok) return transition;
          stored = ApprovalRequestV2Schema.parse(request);
          coordinator.notifyApprovalUpdated({ artifactId: 'mcp-sign-in', request: stored });
          return { ok: true };
        },
        approvalsResolveBlockingDecision: args => coordinator.resolveBlockingDecision(args),
        // This host holds the live waiter, so the person's decision is answered here.
        admitOpenApprovalDecision: ({ artifactId }) => coordinator.getLiveWaiterCount(artifactId) > 0 ? { kind: 'local' } : null,
        approvalsWaitForDecision: async args => {
          const pending = coordinator.waitForDecision(args); signalWaiting(); return pending;
        },
        isApprovalExecutionOriginCurrent: async () => true,
        readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: [context.surface ?? 'ui'] } } }),
        mcpServerAction: async request => { effects.push(request.input); return { ok: true, result: output }; },
      });
      const context: ActionExecutorContext = { surface, authority: surface === 'cli' ? 'present_user' : 'account_automation',
        actionCaller: { kind: 'host' }, runtimeAccountId: 'account-1', serverId: 'server-1', defaultSessionMachineId: 'machine-1',
        actionRequestId: 'mcp-private-result' };
      const pending = mode === 'execute' ? executor.execute(actionId, input, context)
        : executor.prepare(actionId, input, context).then(prepared => prepared.kind === 'ready'
          ? prepared.invocation.run() : prepared.result);
      try {
        expect(await Promise.race([pending.then(result => ({ kind: 'completed', result })),
          waiting.then(() => ({ kind: 'waiting' }))])).toEqual({ kind: 'waiting' });
        expect(effects).toEqual([]);
        expect(stored).toMatchObject({ status: 'open', approval: { flow: 'blocking' } });
        expect(await executor.execute('approval.request.decide', { artifactId: 'mcp-sign-in', decision: 'approve' },
          { surface: 'ui', authority: 'present_user', runtimeAccountId: 'account-1', serverId: 'server-1', actionCaller: { kind: 'host' } }))
          .toMatchObject({ ok: true, result: { status: 'approved' } });
        const result = await pending;
        expect(result).toMatchObject(surface === 'cli' ? { ok: true, result: output }
          : { ok: false, errorCode: 'approval_result_held' });
        expect(effects).toEqual([input]);
        expect(stored).toMatchObject({ status: 'executed', execution: { ok: true,
          result: getActionSpec(actionId).projectObservationOutput!(output) } });
        expect(JSON.stringify(stored)).not.toContain('private-one-time-bearer');
        if (surface === 'agent') expect(JSON.stringify(result)).not.toContain('private-one-time-bearer');
      } finally { coordinator.dispose(); await Promise.allSettled([pending]); }
    }
  });

  it.each([false, true])('executes deferred automation authentication on the daemon after its caller exits (nativeFailure=%s)', async nativeFailure => {
    let stored: ApprovalRequest | null = null;
    const persisted: ApprovalRequest[] = [];
    const effects: unknown[] = [];
    const boundary: Partial<ActionExecutorDeps> = {
      approvalsCreate: async ({ request }) => { stored = ApprovalRequestSchema.parse(request); return { artifactId: 'detached-connect' }; },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        if (!stored) throw new Error('Missing approval');
        const next = ApprovalRequestSchema.parse(request);
        const transition = decideApprovalRequestTransition(stored, next, { expectedStatus });
        if (!transition.ok) return transition;
        stored = next; persisted.push(next); return { ok: true };
      },
      // The native service transport is the boundary. New daemon composition
      // below shares durable Artifact storage, never the original CLI closure.
      connectedServiceAction: async ({ input }) => {
        effects.push(input);
        // Mirrors the native producer's typed carrier (connectedServiceActionDeps); a bare Error code is not authority.
        if (nativeFailure) throw createActionExecuteFailureError({ ok: false, errorCode: 'connected_account_service_unavailable',
          error: 'connected_account_service_unavailable' });
        return { status: 'awaitingManual', attemptId: 'connected-attempt' };
      },
      approvalsWaitForDecision: async () => { throw new Error('Deferred CLI requests must not retain a waiter'); },
    };
    const caller = new AbortController();
    const input = { machineId: 'machine-1', service: { pluginId: 'example.accounts', localId: 'service' }, modeId: 'manual' };
    const context = { surface: 'agent' as const, authority: 'account_automation' as const,
      actionCaller: { kind: 'host' as const }, runtimeAccountId: 'account-1', serverId: 'server-1',
      serverIdentityId: 'srv_home', actionRequestId: 'detached-connect', signal: caller.signal,
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
        'connectedServices.authentication.beginConnect': { approvalRequiredSurfaces: ['agent'] },
      } }) };
    expect(await createExecutor(boundary).execute('connectedServices.authentication.beginConnect', input, context))
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'detached-connect' } });
    expect(effects).toEqual([]);
    caller.abort();
    const decision = await createExecutor(boundary).execute('approval.request.decide', {
      artifactId: 'detached-connect', decision: 'approve',
    }, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
      runtimeAccountId: 'account-1', serverId: 'server-1', serverIdentityId: 'srv_home' });
    expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true, result: {
      status: nativeFailure ? 'failed' : 'executed', execution: { ok: !nativeFailure },
    } });
    expect(effects).toEqual([input]);
    expect(JSON.stringify(persisted)).not.toContain('RPC_TRANSPORT_UNAVAILABLE');
    expect(stored).toMatchObject({ status: nativeFailure ? 'failed' : 'executed', execution: { ok: !nativeFailure } });
    const collected = await createExecutor(boundary).execute('approval.request.get', {
      artifactId: 'detached-connect',
    }, { surface: 'cli', authority: 'present_user', runtimeAccountId: 'account-1', serverId: 'server-1' });
    expect(collected).toMatchObject({ ok: true, result: { request: {
      status: nativeFailure ? 'failed' : 'executed',
      execution: nativeFailure
        ? { ok: false, errorCode: 'connected_account_service_unavailable' }
        : { ok: true, result: { status: 'awaitingManual', attemptId: 'connected-attempt' } },
    } } });
  });

  it.each(['configurationRequired', 'awaitingOAuth'] as const)('returns fresh deferred beginConnect custody through daemon replay (%s)', async status => {
    const actionId = 'connectedServices.authentication.beginConnect';
    const service = { pluginId: 'example.accounts', localId: 'service' };
    const input = { machineId: 'machine-1', service, modeId: 'password' };
    const output = getActionSpec(actionId).outputSchema!.parse(status === 'configurationRequired'
      ? { status, attemptId: 'attempt', target: { kind: 'attempt', attemptId: 'attempt', service, modeId: 'password' }, missingFieldIds: ['mailbox'] }
      : { status, attemptId: 'attempt', callbackUrl: 'https://callback.example.test/', authorizationUrl: 'https://authorize.example.test/private' });
    let stored: ApprovalRequest | null = null;
    let effects = 0;
    const boundary: Partial<ActionExecutorDeps> = {
      approvalsCreate: async ({ request }) => { stored = ApprovalRequestSchema.parse(request); return { artifactId: 'connect-replay' }; },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        if (!stored) throw new Error('Missing approval');
        const next = ApprovalRequestSchema.parse(request);
        const transition = decideApprovalRequestTransition(stored, next, { expectedStatus });
        if (!transition.ok) return transition;
        stored = next; return { ok: true };
      },
      // Native authentication and Artifact storage are system boundaries.
      connectedServiceAction: async () => { effects++; return output; },
    };
    const origin = { surface: 'agent' as const, authority: 'account_automation' as const,
      actionCaller: { kind: 'host' as const }, runtimeAccountId: 'account-1', serverId: 'server-1', serverIdentityId: 'srv_home' };
    const daemon = createExecutor(boundary);
    expect(await daemon.execute(actionId, input, { ...origin, actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
      [actionId]: { approvalRequiredSurfaces: ['agent'] },
    } }) })).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'connect-replay' } });
    const deciding = createExecutor({ ...boundary,
      // The exact-Machine RPC transport calls the real daemon replay entry.
      approvalRequestApprovedReplay: async ({ artifactId, context }) => daemon.replayApprovedApprovalRequest({ artifactId, callerAuthority: context.authority }),
    });
    const decision = await deciding.execute('approval.request.decide', { artifactId: 'connect-replay', decision: 'approve' }, { ...origin, surface: 'cli', authority: 'present_user' });
    expect(decision).toMatchObject({ ok: true, result: { status: 'executed', liveExecution: { ok: true, result: output } } });
    if (decision.ok && decision.result && typeof decision.result === 'object' && 'liveExecution' in decision.result) {
      expect(getActionSpec(actionId).outputSchema!.parse((decision.result.liveExecution as { result: unknown }).result)).toEqual(output);
    }
    const repeat = await deciding.execute('approval.request.decide', { artifactId: 'connect-replay', decision: 'approve' }, { ...origin, surface: 'cli', authority: 'present_user' });
    expect(repeat).toMatchObject({ ok: true, result: { status: 'executed' } });
    if (repeat.ok) expect(repeat.result).not.toHaveProperty('liveExecution');
    expect(effects).toBe(1);
    expect(JSON.stringify(stored)).not.toContain('https://authorize.example.test/private');
    if (status === 'configurationRequired') expect(ApprovalRequestSchema.parse(stored).execution?.result).not.toHaveProperty('target');
  });

  function deferredSessionList() {
    let stored: ApprovalRequest | null = null;
    const result = { sessions: [{ id: 's1', active: false, presence: 'offline', updatedAt: 1, title: 'One' }], nextCursor: null };
    const sessionList = vi.fn(async () => result);
    const approvalsWaitForDecision = vi.fn(async () => { throw new Error('Durable requests do not wait'); });
    const executor = createExecutor({ sessionList, approvalsWaitForDecision,
      approvalsCreate: async ({ request }) => { stored = ApprovalRequestSchema.parse(request); return { artifactId: 'a1' }; },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        if (!stored) throw new Error('Missing approval');
        const next = ApprovalRequestSchema.parse(request);
        const transition = decideApprovalRequestTransition(stored, next, { expectedStatus });
        if (!transition.ok) return transition;
        stored = next;
        return { ok: true };
      },
    });
    return { executor, sessionList, result, approvalsWaitForDecision, read: () => stored };
  }

  it.each(['approve', 'reject'] as const)('settles a deferred Session list through authenticated %s exactly once', async decision => {
    const h = deferredSessionList();
    expect(await h.executor.execute('session.list', { limit: 10 }, { surface: 'mcp', authority: 'account_automation',
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'session.list': { approvalRequiredSurfaces: ['mcp'] } } }),
    })).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'a1' } });
    expect(h.read()).toMatchObject({ status: 'open', approval: { flow: 'deferred', result: 'required' } });
    expect(h.sessionList).not.toHaveBeenCalled();
    expect(h.approvalsWaitForDecision).not.toHaveBeenCalled();
    const decided = await h.executor.execute('approval.request.decide', { artifactId: 'a1', decision });
    expect(decided).toMatchObject({ ok: true, result: { status: decision === 'approve' ? 'executed' : 'rejected',
      ...(decision === 'approve' ? { execution: { ok: true, result: h.result } } : {}) } });
    expect(await h.executor.execute('approval.request.decide', { artifactId: 'a1', decision })).toEqual(decided);
    expect(h.sessionList).toHaveBeenCalledTimes(decision === 'approve' ? 1 : 0);
  });

  it('preserves a durable deferred approval after its originating Session turn ends', async () => {
    const h = deferredSessionList();
    const turn = new AbortController();
    expect(await h.executor.execute('session.list', {}, { surface: 'agent', authority: 'account_automation', signal: turn.signal,
      sessionInputSource: { sourceSessionId: 'discussion-session', sourceTurnId: 'discussion-turn', sourceInputId: 'discussion-input', via: 'action' },
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'session.list': { approvalRequiredSurfaces: ['agent'] } } }),
    })).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    turn.abort();
    expect(h.read()).toMatchObject({ status: 'open', approval: { flow: 'deferred' } });
    expect(h.sessionList).not.toHaveBeenCalled();
    expect(await h.executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' }))
      .toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true, result: h.result } } });
    expect(h.sessionList).toHaveBeenCalledOnce();
  });

  it('routes session.title.set through approvals when required by the caller policy', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'a1' }));
    const sessionStateFieldSet = vi.fn(async () => ({ ok: true }));

    const executor = createExecutor({
      approvalsCreate,
      sessionStateFieldSet,
      readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: { ['session.title.set']: { approvalRequiredSurfaces: [context.surface ?? 'ui'] } } }),
    } as any);

    const res = await executor.execute(
      'session.title.set' as any,
      { sessionId: 's1', title: 'Renamed' },
      { surface: 'mcp' },
    );

    expect(res.ok).toBe(true);
    expect((res as any).result?.kind).toBe('approval_request_created');
    expect((res as any).result?.artifactId).toBe('a1');
    expect(sessionStateFieldSet).not.toHaveBeenCalled();
    expect(approvalsCreate).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        actionId: 'session.title.set',
        createdBy: expect.objectContaining({ surface: 'mcp', sessionId: 's1' }),
      }),
    }));
  });

  it('allows approval.request.create for a non-internal, non-approval Action', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'a1' }));

    const executor = createExecutor({ approvalsCreate });

    const res = await executor.execute('approval.request.create' as any, {
      actionId: 'agents.backends.list',
      actionArgs: {},
      summary: 'List backends',
      createdBy: { surface: 'system' },
    });

    expect(res.ok).toBe(true);
    expect(approvalsCreate).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        actionId: 'agents.backends.list',
        summary: 'List agent backends.',
      }),
    }));
  });

  it.each(['ui', 'agent', 'mcp'] as const)(
    'delivers an explicit %s result-only proposal bearer once to the deciding person', async surface => {
      const actionId = 'teams.identity.workos.adminPortalLink.create';
      const input = getActionSpec(actionId).inputSchema.parse({ v: 1, teamId: 'team', connectionId: 'connection', intent: 'sso' });
      const output = getActionSpec(actionId).outputSchema!.parse({ url: 'https://home.example/portal?token=explicit-private-bearer' });
      let stored: ApprovalRequest | null = null;
      let effects = 0;
      // Artifact persistence and the Home's WorkOS API adapter are the boundaries.
      const executor = createExecutor({
        approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'explicit-result' }; },
        approvalsGet: async () => stored,
        approvalsUpdate: async ({ request, expectedStatus }) => {
          if (!stored) throw new Error('missing_approval');
          const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
          if (!transition.ok) return transition;
          stored = ApprovalRequestV2Schema.parse(request);
          return { ok: true };
        },
        homeDomainAction: async () => { effects++; return output; },
      });
      const requester: ActionExecutorContext = { surface, authority: surface === 'ui' ? 'present_user' : 'account_automation',
        actionCaller: { kind: 'host' }, serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account' };
      const created = await executor.execute('approval.request.create', {
        actionId, actionArgs: input, summary: 'Open admin portal', createdBy: { surface: 'system' },
      }, requester);
      expect(created).toEqual({ ok: true, result: { artifactId: 'explicit-result' } });
      expect(effects).toBe(0);
      const person: ActionExecutorContext = { ...requester, surface: 'ui', authority: 'present_user' };
      const decide = () => executor.execute('approval.request.decide', { artifactId: 'explicit-result', decision: 'approve' }, person);
      const fresh = await decide();
      expect(fresh, JSON.stringify(fresh)).toMatchObject({ ok: true, result: {
        status: 'executed', liveExecution: { ok: true, result: output } } });
      expect(stored).toMatchObject({ status: 'executed', approval: { flow: 'deferred' }, execution: { ok: true,
        result: getActionSpec(actionId).projectObservationOutput!(output) } });
      const repeated = await decide();
      const read = await executor.execute('approval.request.get', { artifactId: 'explicit-result' }, requester);
      for (const safe of [created, repeated, read, stored]) expect(JSON.stringify(safe)).not.toContain('explicit-private-bearer');
      expect(effects).toBe(1);
    },
  );

  it.each([
    { surface: 'cli', deciderRequirement: undefined },
    { surface: 'agent', deciderRequirement: undefined },
    { surface: 'agent', deciderRequirement: 'person' },
  ] as const)('runs app replay as the deciding person ($surface, $deciderRequirement)', async ({ surface, deciderRequirement }) => {
    let storedRequest: ApprovalRequest | null = null;
    const homeDomainAction = vi.fn(async () => ({ success: true as const }));
    const executor = createExecutor({
      readActionsSettings: () => defaultActionsSettings,
      approvalsCreate: async ({ request }) => {
        storedRequest = ApprovalRequestV2Schema.parse(request);
        return { artifactId: 'stopped-session-delete' };
      },
      approvalsGet: async () => storedRequest,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        if (!storedRequest) throw new Error('missing approval fixture');
        const parsed = ApprovalRequestV2Schema.parse(request);
        const transition = decideApprovalRequestTransition(storedRequest, parsed, { expectedStatus });
        if (!transition.ok) return transition;
        storedRequest = parsed;
        return { ok: true as const };
      },
      homeDomainAction,
    });

    await expect(executor.execute('session.delete', { sessionId: 'stopped-session' }, {
      surface, authority: 'account_automation', actionCaller: { kind: 'host' }, actionsSettings: defaultActionsSettings,
      runtimeAccountId: 'delete-account', serverIdentityId: 'delete-home',
      approvalDeciderRequirement: deciderRequirement,
    })).resolves.toMatchObject({ ok: true, result: {
      kind: 'approval_request_created', artifactId: 'stopped-session-delete',
    } });
    expect(storedRequest).toMatchObject({ actionId: 'session.delete', actionArgs: { sessionId: 'stopped-session' },
      executionOriginV1: { surface, caller: { kind: 'host' } } });
    expect(storedRequest && resolveApprovalExecutor(storedRequest)).toEqual({ kind: 'app', placement: 'account' });
    if (deciderRequirement) expect(storedRequest).toHaveProperty('deciderRequirement', deciderRequirement);
    expect(homeDomainAction).not.toHaveBeenCalled();

    const decision = await executor.execute('approval.request.decide', {
      artifactId: 'stopped-session-delete', decision: 'approve',
    }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      runtimeAccountId: 'delete-account', serverIdentityId: 'delete-home', actionsSettings: defaultActionsSettings });
    expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
    expect(homeDomainAction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      actionId: 'session.delete', input: { sessionId: 'stopped-session' },
      context: expect.objectContaining({ surface: 'ui', authority: 'present_user' }),
    }));
  });

  it.each([
    {
      actionId: 'teams.invitations.accept.prepareApproval',
      actionArgs: { v: 1, token: 's'.repeat(43) },
    },
    {
      actionId: 'sessions.subagents.upsert',
      actionArgs: {
        id: 'subagent-1',
        parentSessionId: 's1',
        origin: 'agent',
        kind: 'native',
        status: 'running',
      },
    },
  ] as const)('rejects a public approval request targeting internal Action $actionId', async ({ actionId, actionArgs }) => {
    const persistedRequests: ApprovalRequest[] = [];
    const approvalsCreate = vi.fn(async ({ request }: { request: ApprovalRequest }) => {
      persistedRequests.push(request);
      return { artifactId: 'must-not-exist' };
    });
    const homeDomainAction = vi.fn(async () => ({ outcome: 'ok' as const }));
    const executor = createExecutor({ approvalsCreate, homeDomainAction } as any);

    await expect(executor.execute('approval.request.create', {
      actionId,
      actionArgs,
      summary: 'Approve internal host work',
      createdBy: { surface: 'system' },
    }, {
      surface: 'mcp',
      authority: 'account_automation',
      actionCaller: { kind: 'host' },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
      requestId: 'test-request:approval.request.create',
    });

    expect(homeDomainAction).not.toHaveBeenCalled();
    expect(approvalsCreate).not.toHaveBeenCalled();
    expect(persistedRequests).toEqual([]);
    expect(JSON.stringify(persistedRequests)).not.toContain('s'.repeat(43));
  });

  it.each(['decision', 'replay'] as const)(
    'refuses a forged V2 approval targeting an internal Action during $mode',
    async (mode) => {
      const forged = createApprovalRequest('approved', {
        actionId: 'teams.invitations.accept.prepareApproval',
        actionArgs: { v: 1, token: 'f'.repeat(43) },
        summary: 'Forged internal approval',
      });
      const approvalsGet = vi.fn(async () => forged);
      const approvalsUpdate = vi.fn(async () => ({ ok: true as const }));
      const homeDomainAction = vi.fn(async () => ({ outcome: 'ok' as const }));
      const executor = createExecutor({ approvalsGet, approvalsUpdate, homeDomainAction } as any);

      const result = mode === 'decision'
        ? await executor.execute('approval.request.decide', {
            artifactId: 'forged-internal-approval',
            decision: 'approve',
          })
        : await executor.replayApprovedApprovalRequest({ artifactId: 'forged-internal-approval' });

      expect(result).toEqual({
        ok: false,
        errorCode: 'invalid_parameters',
        error: 'invalid_parameters',
        ...(mode === 'replay' ? { effectAttempted: false } : {}),
      });
      expect(approvalsUpdate).not.toHaveBeenCalled();
      expect(homeDomainAction).not.toHaveBeenCalled();
    },
  );

  it('rejects deciding approval artifacts that target approval queue actions', async () => {
    for (const actionId of ['approval.request.list', 'approval.request.get'] as const) {
      const approvalsGet = vi.fn(async () => createApprovalRequest('open', {
        actionId,
        actionArgs: actionId === 'approval.request.get' ? { artifactId: 'a2' } : {},
        summary: 'Nested approval action',
      }));
      const approvalsUpdate = vi.fn(async () => ({ ok: true as const }));
      const approvalsList = vi.fn(async () => ({ items: [], queryPlan: { kind: 'approval_artifact_header_scan', hydratedTranscripts: false } }));

      const executor = createExecutor({
        approvalsGet,
        approvalsUpdate,
        approvalsList,
      } as any);

      const res = await executor.execute('approval.request.decide' as any, {
        artifactId: 'a1',
        decision: 'approve',
      });

      expect(res).toEqual({ ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' });
      expect(approvalsUpdate).not.toHaveBeenCalled();
      expect(approvalsList).not.toHaveBeenCalled();
    }
  });

  it('creates an approval request via deps.approvalsCreate', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'a1' }));

    const executor = createExecutor({ approvalsCreate });

    const res = await executor.execute('approval.request.create' as any, {
      actionId: 'session.message.send',
      actionArgs: { sessionId: 's1', message: 'hello' },
      summary: 'Send message',
      createdBy: { surface: 'system' },
    });

    expect(res.ok).toBe(true);
    expect(approvalsCreate).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        status: 'open',
        actionId: 'session.message.send',
      }),
    }));
  });

  it('inherits transcript tool-call origin metadata from context for approval.request.create', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'a1' }));

    const executor = createExecutor({ approvalsCreate });

    const res = await executor.execute('approval.request.create' as any, {
      actionId: 'session.message.send',
      actionArgs: { sessionId: 's1', message: 'hello' },
      summary: 'Send message',
      createdBy: { surface: 'system' },
    }, {
      surface: 'agent',
      defaultSessionId: 's1',
      approvalOrigin: {
        kind: 'transcript_tool_call',
        sessionId: 's1',
        messageId: 'msg-context',
        toolCallId: 'tool-context',
        toolName: 'approval_request_create',
        toolInput: { actionId: 'session.message.send' },
      },
    } as any);

    expect(res.ok).toBe(true);
    expect(approvalsCreate).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        origin: {
          kind: 'transcript_tool_call',
          sessionId: 's1',
          messageId: 'msg-context',
          toolCallId: 'tool-context',
          toolName: 'approval_request_create',
          toolInput: { actionId: 'session.message.send' },
        },
      }),
    }));
  });

  it('rejects approval.request.create when target action args fail target schema validation', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'a1' }));

    const executor = createExecutor({ approvalsCreate });

    const res = await executor.execute('approval.request.create' as any, {
      actionId: 'session.message.send',
      actionArgs: { sessionId: 's1', message: '' },
      summary: 'Send message',
      createdBy: { surface: 'system' },
    });

    expect(res).toEqual({ ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters',
      requestId: 'test-request:approval.request.create' });
    expect(approvalsCreate).not.toHaveBeenCalled();
  });

  it('rejects creating approval requests with a blank (trimmed) summary', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'a1' }));

    const executor = createExecutor({ approvalsCreate });

    const res = await executor.execute('approval.request.create' as any, {
      actionId: 'session.message.send',
      actionArgs: { sessionId: 's1', message: 'hello' },
      summary: '   ',
      createdBy: { surface: 'system' },
    });

    expect(res).toEqual({ ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters',
      requestId: 'test-request:approval.request.create' });
    expect(approvalsCreate).not.toHaveBeenCalled();
  });

  it('forces approval.request.create createdBy.surface to match the execution surface', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'a1' }));

    const executor = createExecutor({ approvalsCreate });

    const res = await executor.execute('approval.request.create' as any, {
      actionId: 'session.message.send',
      actionArgs: { sessionId: 's1', message: 'hello' },
      summary: 'Send message',
      createdBy: { surface: 'cli' },
    }, {
      surface: 'mcp',
    });

    expect(res.ok).toBe(true);
    expect(approvalsCreate).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        createdBy: expect.objectContaining({
          surface: 'mcp',
        }),
      }),
    }));
  });

  it('host-stamps plugin provenance for approval-queue requests without publishing the raw action', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'a1' }));
    const executor = createExecutor({ approvalsCreate });

    const res = await executor.execute('approval.request.create' as any, {
      actionId: 'session.list',
      actionArgs: {},
      summary: 'List sessions',
      createdBy: { surface: 'cli', pluginId: 'forged.plugin' },
    }, {
      surface: 'plugin',
      actionCaller: {
        kind: 'plugin',
        pluginId: 'acme.plugin',
        contributionLocalId: 'approval-queue',
        occurrenceId: 'plugin-occurrence-1',
        sourceCustody: { kind: 'development', registeredRootId: 'plugin-root' },
      },
      defaultSessionId: 'requesting-session',
    });

    expect(res.ok).toBe(true);
    expect(approvalsCreate).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        createdBy: {
          surface: 'system',
          pluginId: 'acme.plugin',
          contributionLocalId: 'approval-queue',
          sessionId: 'requesting-session',
        },
        requestedSurface: 'plugin',
      }),
    }));
  });

  it('links approval.request.create cross-session approvals to the requesting session', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'a1' }));

    const executor = createExecutor({ approvalsCreate });

    const res = await executor.execute('approval.request.create' as any, {
      actionId: 'session.message.send',
      actionArgs: { sessionId: 'target-session', message: 'hello' },
      summary: 'Send message',
      createdBy: { surface: 'cli', sessionId: 'injected-session' },
    }, {
      surface: 'mcp',
      defaultSessionId: 'requesting-session',
      approvalOrigin: {
        kind: 'transcript_tool_call',
        sessionId: 'requesting-session',
        toolCallId: 'tool-create-cross-session',
        toolName: 'approval_request_create',
        toolInput: { actionId: 'session.message.send' },
      },
    });

    expect(res.ok).toBe(true);
    expect(approvalsCreate).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        actionArgs: expect.objectContaining({ sessionId: 'target-session' }),
        createdBy: expect.objectContaining({
          surface: 'mcp',
          sessionId: 'requesting-session',
        }),
        origin: expect.objectContaining({
          sessionId: 'requesting-session',
          toolCallId: 'tool-create-cross-session',
        }),
      }),
    }));
  });

  it('ignores approval.request.create createdBy.sessionId when actionArgs.sessionId is missing and uses ctx.defaultSessionId instead', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'a1' }));

    const executor = createExecutor({ approvalsCreate });

    const res = await executor.execute('approval.request.create' as any, {
      actionId: 'session.message.send',
      actionArgs: { message: 'hello' },
      summary: 'Send message',
      createdBy: { surface: 'cli', sessionId: 's-injected' },
    }, {
      surface: 'mcp',
      defaultSessionId: 's-default',
    });

    expect(res.ok).toBe(true);
    expect(approvalsCreate).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        createdBy: expect.objectContaining({
          surface: 'mcp',
          sessionId: 's-default',
        }),
      }),
    }));
  });

  it('persists the server hint on created approval requests when present in the execution context', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'a1' }));

    const executor = createExecutor({ approvalsCreate });

    const res = await executor.execute('approval.request.create' as any, {
      actionId: 'session.message.send',
      actionArgs: { sessionId: 's1', message: 'hello' },
      summary: 'Send message',
      createdBy: { surface: 'system', sessionId: 's1' },
    }, {
      surface: 'ui',
      serverId: 'server-a',
    });

    expect(res.ok).toBe(true);
    expect(approvalsCreate).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        executionOriginV1: expect.objectContaining({ serverId: 'server-a' }),
      }),
      serverId: 'server-a',
    }));
  });

  it('allows creating approval requests for safe actions (eligibility is policy-driven, not safety-driven)', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'a1' }));

    const executor = createExecutor({ approvalsCreate });

    const res = await executor.execute('approval.request.create' as any, {
      actionId: 'review.start',
      actionArgs: { sessionId: 's1', reviewers: [{ kind: 'engine', engineId: 'x' }], instructions: 'y' },
      summary: 'Run review',
      createdBy: { surface: 'system' },
    });

    expect(res.ok).toBe(true);
    expect(approvalsCreate).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        actionId: 'review.start',
        actionArgs: expect.objectContaining({ sessionId: 's1', reviewers: [{ kind: 'engine', engineId: 'x' }], engines: {}, instructions: 'y' }),
      }),
    }));
  });

  it('restores the requesting transcript correlation when an approved Stop executes', async () => {
    const origin = { kind: 'transcript_tool_call' as const, sessionId: 'requesting-session', toolCallId: 'requesting-tool',
      toolInput: { sessionId: 'target-session', privateInput: 'never-log-this' } };
    let stored = ApprovalRequestV2Schema.parse(createApprovalRequest('open', {
      actionId: 'session.stop', actionArgs: { sessionId: 'target-session' },
      createdBy: { surface: 'mcp', sessionId: 'requesting-session' }, origin,
    }));
    let stoppedContext: ActionExecutorContext | undefined;
    const executor = createExecutor({
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
      // Native Session control is the effect boundary; approval and replay remain real.
      sessionStop: async ({ context }) => { stoppedContext = context; return { ok: true, stopped: true }; },
    });
    const result = await executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' }, {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      approvalOrigin: { kind: 'transcript_tool_call', sessionId: 'approving-session', toolCallId: 'approving-tool' },
    });
    expect(result).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(stoppedContext?.approvalOrigin).toEqual(origin);
    expect(stoppedContext?.approvedActionReplay?.origin?.surface).toBe('mcp');
  });

  it('executes the underlying action when an approval is approved', async () => {
    const approvalsGet = vi.fn(async () => createApprovalRequest());
    const approvalsUpdate = vi.fn(async () => ({ ok: true as const }));
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-1' }));

    const executor = createExecutor({ approvalsGet, approvalsUpdate, sessionSendMessage });

    const res = await executor.execute('approval.request.decide' as any, {
      artifactId: 'a1',
      decision: 'approve',
    });

    expect(res.ok).toBe(true);
    expect(sessionSendMessage).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 's1',
      message: 'hello',
      requestedAction: { v: 1, kind: 'steer_if_active' },
    }));
    // Decide commits open→approved, claims approved→executing, then settles the
    // terminal row. The claim is what makes the effect exactly-once.
    expect(approvalsUpdate).toHaveBeenCalledTimes(3);
    expect(approvalsUpdate).toHaveBeenNthCalledWith(1, expect.objectContaining({
      artifactId: 'a1',
      request: expect.objectContaining({
        status: 'approved',
        decision: expect.objectContaining({ kind: 'approve' }),
      }),
    }));
    expect(approvalsUpdate).toHaveBeenNthCalledWith(2, expect.objectContaining({
      artifactId: 'a1',
      request: expect.objectContaining({
        status: 'executing',
        decision: expect.objectContaining({ kind: 'approve' }),
      }),
    }));
    expect(approvalsUpdate).toHaveBeenNthCalledWith(3, expect.objectContaining({
      artifactId: 'a1',
      request: expect.objectContaining({
        status: 'executed',
        execution: expect.objectContaining({ ok: true }),
      }),
    }));
  });

  it('admits only one executor for a persisted approved V2 request', async () => {
    const dateNow = vi.spyOn(Date, 'now').mockReturnValue(2);
    let storedRequest = createApprovalRequest('approved');
    let releaseEffect!: () => void;
    let markEffectStarted!: () => void;
    const effectStarted = new Promise<void>((resolve) => { markEffectStarted = resolve; });
    const effectBlocked = new Promise<void>((resolve) => { releaseEffect = resolve; });
    let releaseInitialReads!: () => void;
    const initialReadsCompleted = new Promise<void>((resolve) => { releaseInitialReads = resolve; });
    let initialReads = 0;
    const approvalsGet = vi.fn(async () => {
      const snapshot = structuredClone(storedRequest);
      if (snapshot.status === 'approved' && initialReads < 2) {
        initialReads += 1;
        if (initialReads === 2) releaseInitialReads();
        await initialReadsCompleted;
      }
      return snapshot;
    });
    let markSecondClaimAttempted!: () => void;
    const secondClaimAttempted = new Promise<void>((resolve) => { markSecondClaimAttempted = resolve; });
    let claimAttempts = 0;
    const approvalsUpdate = vi.fn(async ({ request }: { request: ApprovalRequest }) => {
      if (request.status === 'executing') {
        claimAttempts += 1;
        if (claimAttempts === 2) markSecondClaimAttempted();
      }
      // Match the real Artifact adapter contract: terminal equality is
      // idempotent, while observing an equal executing row loses the claim.
      if (isDeepStrictEqual(storedRequest, request)) {
        return request.status === 'executing'
          ? { ok: false as const, errorCode: 'invalid_transition', error: 'approval_request_invalid_transition' }
          : { ok: true as const };
      }
      const isExecutionClaim = storedRequest.status === 'approved' && request.status === 'executing';
      const isTerminal = storedRequest.status === 'executing'
        && (request.status === 'executed' || request.status === 'failed');
      if (!isExecutionClaim && !isTerminal) {
        return { ok: false as const, errorCode: 'version_mismatch', error: 'artifact_version_mismatch' };
      }
      storedRequest = structuredClone(request);
      return { ok: true as const };
    });
    let effects = 0;
    const sessionSendMessage = vi.fn(async () => {
      effects += 1;
      markEffectStarted();
      await effectBlocked;
      return { status: 'accepted' as const, localId: 'local-1' };
    });
    const executor = createExecutor({ approvalsGet, approvalsUpdate, sessionSendMessage });

    const decide = executor.execute('approval.request.decide', {
      artifactId: 'a1', decision: 'approve',
    });
    const replay = executor.replayApprovedApprovalRequest({ artifactId: 'a1' });
    await effectStarted;
    await secondClaimAttempted;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(effects).toBe(1);

    const loser = await Promise.race([decide, replay]);
    expect(loser).toMatchObject({
      ok: false,
      errorCode: 'approval_execution_outcome_unknown',
    });
    expect(effects).toBe(1);
    expect(storedRequest.status).toBe('executing');

    const freshExecutor = createExecutor({ approvalsGet, approvalsUpdate, sessionSendMessage });
    await expect(freshExecutor.replayApprovedApprovalRequest({ artifactId: 'a1' })).resolves.toMatchObject({
      ok: false,
      errorCode: 'approval_execution_outcome_unknown',
    });
    expect(effects).toBe(1);

    releaseEffect();
    await Promise.all([decide, replay]);
    expect(effects).toBe(1);
    expect(storedRequest.status).toBe('executed');
    dateNow.mockRestore();
  });

  it.each(['self', 'self-clean', 'independent', 'lost-acknowledgment'] as const)(
    'settles Machine revocation through the executing claim (%s)', async scenario => {
      const actionId = 'machines.remove';
      const actionArgs = { machineId: 'machine-1' };
      const context = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: 'server-1', actionRequestId: 'remove-machine' } as const;
      const unauthorized = { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' } as const;
      let stored = ApprovalRequestV2Schema.parse({ ...createApprovalRequest('open', {
        actionId, actionArgs, createdBy: { surface: 'cli' }, requestedSurface: 'cli',
      }), approval: { flow: 'deferred', result: 'required' },
      executionOriginV1: buildApprovalExecutionOriginV1({ actionId, input: actionArgs, context, targetSessionId: null }) });
      let boundSignInRevoked = false;
      let revokeRequests = 0;
      const executor = createExecutor({
        isApprovalExecutionOriginCurrent: async () => !boundSignInRevoked,
        approvalsGet: async () => {
          if (boundSignInRevoked) throw createActionExecuteFailureError(unauthorized);
          return stored;
        },
        approvalsUpdate: async ({ request, expectedStatus }) => {
          if (boundSignInRevoked) return unauthorized;
          const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
          if (!transition.ok) return transition;
          stored = ApprovalRequestV2Schema.parse(request);
          return { ok: true };
        },
        machinePageAction: async () => revokeMachineWithProviderCleanup(actionArgs.machineId, {
          revoke: async () => {
            expect(stored.status).toBe('executing');
            revokeRequests += 1;
            boundSignInRevoked = scenario !== 'independent';
            return scenario === 'lost-acknowledgment'
              ? { ok: false, status: 503, error: 'revoke_outcome_unknown' } : { ok: true };
          },
          readCatalog: async () => {
            if (boundSignInRevoked && scenario !== 'self-clean') throw new Error('Unauthorized');
            return { status: 'ready', revision: 'absent', catalog: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 };
          },
          writeCatalog: async () => { throw new Error('Empty catalog needs no cleanup write'); },
        }),
      });
      const decision = { artifactId: 'remove-machine', decision: 'approve' };
      const result = await executor.execute('approval.request.decide', decision, context);
      if (scenario === 'lost-acknowledgment') {
        expect(result).toMatchObject({ ok: false, errorCode: 'revoke_outcome_unknown' });
      } else if (scenario === 'independent') {
        expect(result).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true,
          result: { ok: true, machineAlreadyRevoked: false, providerCleanup: 'not_needed' } } } });
        expect(stored.status).toBe('executed');
      } else {
        const status = scenario === 'self' ? 'revoked_cleanup_pending' : 'revoked';
        const receipt = { ok: true, result: { status } };
        expect(result).toEqual(expect.objectContaining({
          ok: true, result: expect.objectContaining({
            status: 'executed', liveExecution: receipt, execution: expect.objectContaining(receipt),
          }),
        }));
      }
      if (boundSignInRevoked) {
        expect(stored.status).toBe('executing');
        await expect(executor.execute('approval.request.decide', decision, context)).resolves.toMatchObject({ ok: false });
      }
      expect(revokeRequests).toBe(1);
    });

  it.each(['throws', 'refuses'] as const)('preserves a known signed-out outcome when that effect retires its approval Account authority (%s)', async (settlement) => {
    let storedRequest: ApprovalRequest | null = null;
    let authorityRetired = false;
    const signOut = vi.fn(async () => {
      authorityRetired = true;
      return { status: 'signed_out' };
    });
    const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
      'account.sessions.signOutEverywhere': { approvalRequiredSurfaces: ['agent'] },
    } });
    const executor = createExecutor({
      isApprovalExecutionOriginCurrent: async () => !authorityRetired,
      readActionsSettings: () => settings,
      approvalsCreate: async ({ request }) => {
        storedRequest = ApprovalRequestV2Schema.parse(request);
        return { artifactId: 'leaving' };
      },
      approvalsGet: async () => storedRequest,
      approvalsUpdate: async ({ request }) => {
        // The authenticated Artifact HTTP boundary rejects the just-revoked bearer.
        if (authorityRetired) {
          if (settlement === 'throws') throw new Error('unauthorized');
          return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
        }
        storedRequest = request;
        return { ok: true };
      },
      accountSessionsSignOutEverywhereAction: signOut,
    });
    const proposed = await executor.execute('account.sessions.signOutEverywhere', {}, {
      surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' }, actionsSettings: settings,
    });
    expect(proposed).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'leaving' } });
    expect(authorityRetired).toBe(false);
    const outcome = await executor.execute('approval.request.decide', { artifactId: 'leaving', decision: 'approve' });
    expect(authorityRetired).toBe(true);
    expect(outcome).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(storedRequest).toMatchObject({ status: 'executing' });
    await expect(executor.execute('approval.request.decide', { artifactId: 'leaving', decision: 'approve' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'approval_execution_outcome_unknown' });
    expect(signOut).toHaveBeenCalledOnce();
  });

  it.each([
    [false, 'server_unreachable', 'failed', false],
    [true, 'server_unreachable', 'failed', true],
    [undefined, 'server_unreachable', 'failed', undefined],
    [false, 'outcome_unknown', 'failed', false],
    ['throws', 'outcome_unknown', 'outcome_unknown', undefined],
  ] as const)('settles producer effect evidence %s with %s into the durable receipt', async (evidence, errorCode, status, effectAttempted) => {
    let storedRequest = createApprovalRequest('approved', { actionId: 'ui.command_palette.invoke',
      actionArgs: { commandId: 'session.pending.next' } });
    let dispatches = 0;
    const executor = createExecutor({
      approvalsGet: async () => structuredClone(storedRequest),
      approvalsUpdate: async ({ request, expectedStatus }) => {
        const next = ApprovalRequestV2Schema.parse(request);
        const transition = decideApprovalRequestTransition(storedRequest, next, { expectedStatus });
        if (!transition.ok) return transition;
        storedRequest = next;
        return { ok: true };
      },
      // The answering-client transport supplies its typed terminal result;
      // execution, transitions, persistence and public observation stay real.
      clientActionExecute: async () => {
        dispatches += 1;
        if (evidence === 'throws') throw Object.assign(new Error('lost response'), { code: errorCode, effectAttempted: false });
        return { ok: false, errorCode, error: errorCode,
          ...(evidence === undefined ? {} : { effectAttempted: evidence }) };
      },
    });
    const result = await executor.execute('approval.request.decide', { artifactId: 'effect-evidence', decision: 'approve' });
    // Dispatch is not producer-authored effect evidence (docs/actions.md,
    // approval settlement). Missing evidence stays absent, including throws.
    const receipt = { ok: false, errorCode, ...(effectAttempted === undefined ? {} : { effectAttempted }) };
    expect(result).toMatchObject({ ok: true, result: { status, execution: receipt } });
    expect(storedRequest).toMatchObject({ status, execution: receipt });
    if (effectAttempted === undefined) expect(storedRequest.execution).not.toHaveProperty('effectAttempted');
    expect(ApprovalRequestPublicSettlementSchema.safeParse(storedRequest).success).toBe(true);
    expect(await executor.replayApprovedApprovalRequest({ artifactId: 'effect-evidence' })).toEqual(result);
    expect(dispatches).toBe(1);
  });

  it('does not report signed out when the effect has no confirmed retirement and settlement fails', async () => {
    let storedRequest = createApprovalRequest('approved', { actionId: 'account.sessions.signOutEverywhere', actionArgs: {} });
    const executor = createExecutor({
      approvalsGet: async () => storedRequest,
      approvalsUpdate: async ({ request }) => {
        if (request.status === 'executing') {
          storedRequest = request;
          return { ok: true };
        }
        throw new Error('transport unavailable');
      },
      accountSessionsSignOutEverywhereAction: async () => ({ ok: false, errorCode: 'server_unreachable', error: 'server_unreachable' }),
    });
    await expect(executor.execute('approval.request.decide', { artifactId: 'leaving', decision: 'approve' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'approval_execution_outcome_unknown' });
    expect(storedRequest.status).toBe('executing');
  });

  it('reports outcome unknown when the effect succeeds but terminal persistence fails', async () => {
    let storedRequest = createApprovalRequest('approved');
    const approvalsGet = vi.fn(async () => structuredClone(storedRequest));
    const approvalsUpdate = vi.fn(async ({ request }: { request: ApprovalRequest }) => {
      if (storedRequest.status === 'approved' && request.status === 'executing') {
        storedRequest = structuredClone(request);
        return { ok: true as const };
      }
      return { ok: false as const, errorCode: 'version_mismatch', error: 'artifact_version_mismatch' };
    });
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-1' }));
    const executor = createExecutor({ approvalsGet, approvalsUpdate, sessionSendMessage });

    await expect(executor.replayApprovedApprovalRequest({ artifactId: 'a1' })).resolves.toEqual({
      ok: false,
      errorCode: 'approval_execution_outcome_unknown',
      error: 'approval_execution_outcome_unknown',
      details: { reasonCode: 'version_mismatch' },
    });
    expect(sessionSendMessage).toHaveBeenCalledOnce();
    expect(storedRequest.status).toBe('executing');
  });

  it('reports outcome unknown when the terminal persistence write throws a transport error', async () => {
    let storedRequest = createApprovalRequest('approved');
    const approvalsGet = vi.fn(async () => structuredClone(storedRequest));
    const approvalsUpdate = vi.fn(async ({ request }: { request: ApprovalRequest }) => {
      if (storedRequest.status === 'approved' && request.status === 'executing') {
        storedRequest = structuredClone(request);
        return { ok: true as const };
      }
      throw Object.assign(new Error('reset'), { code: 'ECONNRESET' });
    });
    let effects = 0;
    const sessionSendMessage = vi.fn(async () => {
      effects += 1;
      return { status: 'accepted' as const, localId: 'local-1' };
    });
    const executor = createExecutor({ approvalsGet, approvalsUpdate, sessionSendMessage });

    await expect(executor.replayApprovedApprovalRequest({ artifactId: 'a1' })).resolves.toEqual({
      ok: false,
      errorCode: 'approval_execution_outcome_unknown',
      error: 'approval_execution_outcome_unknown',
      details: { reasonCode: 'server_unreachable' },
      failureCause: { errorClass: 'Error', errorCode: 'ECONNRESET', httpStatus: null, phase: 'approval.settlement' },
    });
    expect(effects).toBe(1);
    expect(storedRequest.status).toBe('executing');

    // The claim stays persisted, so a replay of the same Artifact reports the
    // same post-effect uncertainty rather than running the effect again.
    const freshExecutor = createExecutor({ approvalsGet, approvalsUpdate, sessionSendMessage });
    await expect(freshExecutor.replayApprovedApprovalRequest({ artifactId: 'a1' })).resolves.toMatchObject({
      ok: false,
      errorCode: 'approval_execution_outcome_unknown',
    });
    expect(effects).toBe(1);
  });

  it('persists strict Board conflict details after deferred approval execution', async () => {
    const boardInput = {
      sessionId: 's1',
      expectedLayoutRevision: null,
      operation: { op: 'tab.create' as const, tabId: 'overview', title: 'Overview' },
    };
    let storedRequest = createApprovalRequest('approved', {
      actionId: 'session.board.layout.update',
      actionArgs: boardInput,
      requestedSurface: 'mcp',
      createdBy: { surface: 'mcp', sessionId: 's1' },
    });
    const approvalsGet = vi.fn(async () => structuredClone(storedRequest));
    const approvalsUpdate = vi.fn(async ({ request }: { request: ApprovalRequest }) => {
      storedRequest = structuredClone(request);
      return { ok: true as const };
    });
    const sessionBoardAction = vi.fn(async () => ({
      ok: false as const,
      errorCode: 'session_board_revision_conflict' as const,
      error: 'session_board_revision_conflict' as const,
      details: { currentLayoutRevision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ' },
    }));
    const executor = createExecutor({ approvalsGet, approvalsUpdate, sessionBoardAction });

    await expect(executor.replayApprovedApprovalRequest({ artifactId: 'a1' })).resolves.toMatchObject({
      ok: true,
      result: {
        status: 'failed',
        execution: {
          ok: false,
          errorCode: 'session_board_revision_conflict',
          details: { currentLayoutRevision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ' },
        },
      },
    });
    expect(storedRequest).toMatchObject({
      status: 'failed',
      execution: {
        ok: false,
        errorCode: 'session_board_revision_conflict',
        details: { currentLayoutRevision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ' },
      },
    });
  });

  it('preserves a request-bound Board outcome-unknown recovery packet after deferred approval', async () => {
    const boardInput = {
      sessionId: 's1',
      expectedLayoutRevision: null,
      operation: { op: 'tab.create' as const, tabId: 'overview', title: 'Overview' },
    };
    const mutationRequest = {
      operation: 'update_layout' as const,
      expectedLayoutRevision: null,
      layoutContent: {
        t: 'plain' as const,
        v: { v: 1 as const, tabs: [{ id: 'overview', title: 'Overview', items: [] }] },
      },
    };
    const recovery = {
      v: 1 as const,
      actionId: 'session.board.layout.update' as const,
      serverId: 'server-1',
      sessionId: 's1',
      requestBody: JSON.stringify(mutationRequest),
      mutationRequest,
      intent: boardInput,
    };
    let storedRequest = createApprovalRequest('approved', {
      actionId: 'session.board.layout.update',
      actionArgs: boardInput,
      requestedSurface: 'mcp',
      createdBy: { surface: 'mcp', sessionId: 's1' },
    });
    const approvalsGet = vi.fn(async () => structuredClone(storedRequest));
    const approvalsUpdate = vi.fn(async ({ request }: { request: ApprovalRequest }) => {
      storedRequest = structuredClone(request);
      return { ok: true as const };
    });
    const executor = createExecutor({
      approvalsGet,
      approvalsUpdate,
      sessionBoardAction: vi.fn(async () => ({
        ok: false as const,
        errorCode: 'outcome_unknown' as const,
        error: 'outcome_unknown' as const,
        details: { recovery },
      })),
    });

    await expect(executor.replayApprovedApprovalRequest({ artifactId: 'a1' })).resolves.toMatchObject({
      ok: true,
      result: {
        status: 'outcome_unknown',
        execution: { ok: false, errorCode: 'outcome_unknown', details: { recovery } },
      },
    });
    expect(storedRequest).toMatchObject({
      status: 'outcome_unknown',
      execution: { ok: false, errorCode: 'outcome_unknown', details: { recovery } },
    });
  });

  it('does not persist unvalidated failure details from another Action family', async () => {
    let storedRequest = createApprovalRequest('approved');
    const approvalsGet = vi.fn(async () => structuredClone(storedRequest));
    const approvalsUpdate = vi.fn(async ({ request }: { request: ApprovalRequest }) => {
      storedRequest = structuredClone(request);
      return { ok: true as const };
    });
    const sessionSendMessage = vi.fn(async () => ({
      ok: false as const,
      errorCode: 'action_failed',
      error: 'action_failed',
      details: { bearer: 'must-not-persist' },
    }));
    const executor = createExecutor({ approvalsGet, approvalsUpdate, sessionSendMessage });

    await executor.replayApprovedApprovalRequest({ artifactId: 'a1' });
    expect(storedRequest.execution).toEqual({
      executedAtMs: expect.any(Number),
      ok: false,
      errorCode: 'action_failed',
      error: 'action_failed',
      requestId: 'request-1',
    });
  });

  it('refuses RPC automation before claiming a live CLI approval and preserves present-user delivery', async () => {
    const proposal = ApprovalRequestV2Schema.parse(createApprovalRequest('open', {
      actionId: 'session.title.set', actionArgs: { sessionId: 's1', title: 'Reviewed title' },
      createdBy: { surface: 'cli' }, requestedSurface: 'cli',
      approval: { flow: 'blocking', result: 'required' },
    }));
    const { machineId: _contextualMachine, ...origin } = proposal.executionOriginV1;
    let storedRequest = ApprovalRequestV2Schema.parse({ ...proposal,
      executionOriginV1: { ...origin, authority: 'present_user' } });
    const originalRequest = structuredClone(storedRequest);
    expect(readLiveCliApprovalOriginScope(storedRequest)).not.toBeNull();
    // Artifact storage and the exact live-origin RPC are the boundaries. All
    // caller authority, approval admission and transition logic remain real.
    const approvalsUpdate = vi.fn(async ({ request, expectedStatus }: { request: ApprovalRequest; expectedStatus?: ApprovalRequest['status'] }) => {
      const next = ApprovalRequestV2Schema.parse(request);
      const transition = decideApprovalRequestTransition(storedRequest, next, { expectedStatus });
      if (!transition.ok) return transition;
      storedRequest = next;
      return { ok: true as const };
    });
    const approvalRequestApprovedReplay = vi.fn(async () => ({ ok: true as const,
      result: { ok: true, status: 'executed' } }));
    const executor = createExecutor({ approvalsGet: async () => storedRequest,
      approvalsUpdate, approvalRequestApprovedReplay });
    const input = { artifactId: 'a1', decision: 'approve' };
    const context = { surface: 'rpc' as const, actionCaller: { kind: 'host' as const } };

    expect(await executor.execute('approval.request.decide', input, { ...context, authority: 'account_automation' }))
      .toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(storedRequest).toEqual(originalRequest);
    expect(approvalsUpdate).not.toHaveBeenCalled();
    expect(approvalRequestApprovedReplay).not.toHaveBeenCalled();

    expect(await executor.execute('approval.request.decide', input, { ...context, authority: 'present_user' }))
      .toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(storedRequest).toMatchObject({ status: 'approved', decision: { authority: 'present_user' } });
    expect(approvalsUpdate).toHaveBeenCalledOnce();
    expect(approvalRequestApprovedReplay).toHaveBeenCalledOnce();
  });

  it.each([
    { flow: 'blocking', deciderRequirement: undefined, managedAction: 'start' },
    { flow: 'blocking', deciderRequirement: undefined, managedAction: 'exec' },
    { flow: 'blocking', deciderRequirement: 'person', managedAction: 'start' },
    { flow: 'deferred', deciderRequirement: 'person', managedAction: undefined },
  ] as const)('decides an approval with $flow custody from stored admission ($deciderRequirement, $managedAction)', async ({ flow, deciderRequirement, managedAction }) => {
    const managedStart = { homeId: 'home', managedId: 'guest', expectedRevision: 1, intent: 'start', when: 'now' };
    const proposal = ApprovalRequestV2Schema.parse(createApprovalRequest('open', {
      ...(managedAction === 'start' ? { actionId: 'machines.managed.power.set', actionArgs: managedStart }
        : managedAction === 'exec' ? { actionId: 'machines.managed.exec', actionArgs: { homeId: 'home', managedId: 'guest', argv: ['id'] } }
        : { actionId: 'session.message.send', actionArgs: { sessionId: 's1', message: 'Reviewed message' } }),
      createdBy: { surface: 'cli' }, requestedSurface: 'cli',
      approval: { flow, result: 'required' },
    }));
    const { sessionId: _session, ...machineOrigin } = proposal.executionOriginV1;
    let stored = ApprovalRequestV2Schema.parse({ ...proposal, ...(deciderRequirement ? { deciderRequirement } : {}),
      executionOriginV1: flow === 'blocking' ? { ...machineOrigin, accountId: 'owner',
        authority: deciderRequirement === 'person' ? 'account_automation' : 'present_user',
        requestId: managedAction === 'start' ? deriveManagedStartApprovalRequestIdV1(managedStart) : 'managed-exec',
        target: { kind: 'machine', machineId: 'machine-1' },
      } : { ...proposal.executionOriginV1, accountId: 'owner' },
    });
    const route = resolveApprovalExecutor(stored);
    const liveCliScope = readLiveCliApprovalOriginScope(stored);

    const liveDelivery = vi.fn(async () => ({ ok: true as const, result: { ok: true, status: 'executed' } }));
    const send = vi.fn(async () => ({ status: 'accepted' as const, localId: 'person-only' }));
    const forAccount = (accountId: string): ReturnType<typeof createExecutor> => createExecutor({
      approvalsGet: async () => accountId === 'owner' ? stored : null,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        const next = ApprovalRequestV2Schema.parse(request);
        const transition = decideApprovalRequestTransition(stored, next, { expectedStatus });
        if (!transition.ok) return transition;
        stored = next;
        return { ok: true };
      },
      approvalRequestApprovedReplay: flow === 'blocking' ? liveDelivery : async ({ artifactId }) =>
        owner.replayApprovedApprovalRequest({ artifactId, callerAuthority: 'account_automation' }),
      sessionSendMessage: send,
    });
    const owner = forAccount('owner');
    const input = { artifactId: 'person-only', decision: 'approve' };
    const person = { surface: flow === 'blocking' ? 'ui' as const : 'rpc' as const, authority: 'present_user' as const, runtimeAccountId: 'owner', actionCaller: { kind: 'host' as const } };
    const nonPerson = { ...person, surface: 'rpc' as const, authority: 'account_automation' as const };
    const agentSettings = ActionsSettingsV1Schema.parse({ v: 1, actions: {},
      approvalWaivedSurfaces: { 'approval.request.decide': ['agent', 'mcp'] } });
    for (const context of [
      nonPerson,
      { ...nonPerson, surface: 'agent' as const, defaultSessionId: 'deciding-session', actionsSettings: agentSettings },
      { ...nonPerson, surface: 'mcp' as const, defaultSessionId: 'deciding-session', actionsSettings: agentSettings },
      { ...nonPerson, surface: 'api' as const, externalActionCredential: { accountId: 'owner',
        principalId: 'principal', credentialId: 'credential', grant: { ...API_TOKEN_FULL_GRANT_V1, approve: true } } },
    ]) {
      const refused = await owner.execute('approval.request.decide', input, context);
      expect(refused, context.surface).toMatchObject({ ok: false, errorCode: 'present_user_required' });
    }
    await expect(forAccount('other').execute('approval.request.decide', input, { ...person, runtimeAccountId: 'other' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'approval_not_found' });
    expect(stored.status).toBe('open');
    expect(liveDelivery).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    if (flow === 'deferred') expect(route).toMatchObject({ kind: 'daemon' });
    // The policy's marked Ask is answered at its controller; an unmarked one at the host that is waiting on it.
    else if (deciderRequirement) {
      expect(route).toEqual({ kind: 'live_invocation', daemonMachineId: 'machine-1' });
      expect(liveCliScope).toBeNull();
    } else expect(liveCliScope).not.toBeNull();

    const accepted = await owner.execute('approval.request.decide', input, person);
    expect(accepted, JSON.stringify(accepted)).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(stored.deciderRequirement).toBe(deciderRequirement);
    if (route.kind === 'live_invocation' && route.daemonMachineId) {
      // Its controller holds the waiting call and records the decision; this host only forwards the person's answer.
      expect(liveDelivery).toHaveBeenCalledWith(expect.objectContaining({ artifactId: 'person-only', decision: 'approve' }));
      expect(stored).toMatchObject({ status: 'open' });
    } else expect(stored).toMatchObject({ decision: { authority: 'present_user' } });
    if (flow === 'deferred') {
      const replay = await owner.replayApprovedApprovalRequest({ artifactId: 'person-only',
        callerAuthority: 'account_automation' });
      expect(replay).toEqual(accepted);
      expect(send).toHaveBeenCalledOnce();
    } else expect(liveDelivery).toHaveBeenCalledOnce();
  });

  it('binds the created decider requirement and refuses to add or remove it during decisions and reads', () => {
    const legacy = ApprovalRequestV2Schema.parse(createApprovalRequest('open'));
    const marked = ApprovalRequestV2Schema.parse({ ...legacy, deciderRequirement: 'person' });
    const { deciderRequirement: _removed, ...stripped } = marked;
    expect(ApprovalRequestV2Schema.safeParse({ ...legacy, deciderRequirement: 'automation' }).success).toBe(false);
    expect(() => assertApprovalRequestCreationBinding(marked, stripped)).toThrow('approval_request_conflict');
    expect(() => assertApprovalRequestCreationBinding(legacy, marked)).toThrow('approval_request_conflict');
    const markedHeader = buildApprovalRequestArtifactHeaderV1(marked);
    const legacyHeader = buildApprovalRequestArtifactHeaderV1(legacy);
    expect(readApprovalArtifactSubjectIndexedKindV1(markedHeader)).toBe(readApprovalArtifactSubjectIndexedKindV1(legacyHeader));
    expect(approvalArtifactBodyMatchesHeaderV1(legacyHeader, JSON.stringify(legacy))).toMatchObject({ request: legacy });
    expect(approvalArtifactBodyMatchesHeaderV1(markedHeader, JSON.stringify(marked))).toMatchObject({ request: marked });
    expect(approvalArtifactBodyMatchesHeaderV1(markedHeader, JSON.stringify(stripped))).toBeNull();
    expect(approvalArtifactBodyMatchesHeaderV1(legacyHeader, JSON.stringify(marked))).toBeNull();
    expect(decideApprovalRequestTransition(marked, stripped)).toMatchObject({ ok: false, errorCode: 'subject_mismatch' });
    expect(decideApprovalRequestTransition(legacy, marked)).toMatchObject({ ok: false, errorCode: 'subject_mismatch' });
  });

  it('does not mark an explicit deferred managed Start as person-only even with the policy request ID', async () => {
    const actionId = 'machines.managed.power.set';
    const actionArgs = { homeId: 'home', managedId: 'guest', expectedRevision: 1, intent: 'start', when: 'now' };
    const actionRequestId = deriveManagedStartApprovalRequestIdV1(actionArgs);
    let stored: ApprovalRequestV2 | undefined;
    const executor = createExecutor({
      approvalsCreate: async ({ request }) => {
        stored = ApprovalRequestV2Schema.parse(request);
        return { artifactId: 'explicit-start' };
      },
      approvalsGet: async () => stored ?? null,
      approvalsUpdate: async ({ request }) => {
        stored = ApprovalRequestV2Schema.parse(request);
        return { ok: true };
      },
      approvalRequestApprovedReplay: async () => ({ ok: true, result: { ok: true, status: 'executed' } }),
    });
    const result = await executor.execute('approval.request.create', {
      actionId, actionArgs, summary: 'Start managed Machine', createdBy: { surface: 'cli' },
    }, {
      surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' },
      actionRequestId, serverId: 'home', runtimeAccountId: 'owner',
      externalActionTarget: { kind: 'machine', machineId: 'machine-1' },
    });
    expect(result).toMatchObject({ ok: true });
    expect(stored).toMatchObject({
      actionId, actionArgs, approval: { flow: 'deferred' },
      executionOriginV1: { authority: 'account_automation', caller: { kind: 'host' },
        requestId: actionRequestId, surface: 'cli', target: { kind: 'machine', machineId: 'machine-1' } },
    });
    expect(stored?.executionOriginV1.externalActionExecutionAuthorization).toBeUndefined();
    expect(stored).not.toHaveProperty('deciderRequirement');
    expect(await executor.execute('approval.request.decide', { artifactId: 'explicit-start', decision: 'approve' },
      { surface: 'rpc', authority: 'present_user', actionCaller: { kind: 'host' },
        approvalDeciderRequirement: 'person' })).toMatchObject({ ok: true, result: { status: 'executed' } });
  });


  it('captures the trusted creation context as the stored decider requirement and honors explicit Deny', async () => {
    let stored: ApprovalRequest | undefined;
    const sessionAttentionSet = vi.fn(async ({ sessionIds, request }: Parameters<NonNullable<ActionExecutorDeps['sessionAttentionSet']>>[0]) =>
      ({ results: sessionIds.map(sessionId => ({ sessionId, ok: true as const, result: { standing: { sessionId, standing: request.standing ?? false, updatedAt: 10 } } })) }));
    const owner = createExecutor({
      sessionAttentionSet,
      approvalsCreate: async ({ request }) => { stored = request; return { artifactId: 'person-only' }; },
    });
    await expect(owner.execute('approval.request.create', {
      actionId: 'session.message.send', actionArgs: { sessionId: 's1', message: 'Reviewed message' },
      summary: 'Send a message', createdBy: { surface: 'cli' },
    }, { surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' },
      approvalDeciderRequirement: 'person' })).resolves.toMatchObject({ ok: true });
    expect(stored).toHaveProperty('deciderRequirement', 'person');

    stored = undefined;
    const id = 'session.attention.set';
    const input = { sessionIds: ['s1'], standing: false };
    const context = { surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' },
      approvalDeciderRequirement: 'person' } as const;
    await expect(owner.execute(id, input, { ...context, actionsSettings: ActionsSettingsV1Schema.parse({
      v: 1, actions: { [id]: { disabledSurfaces: ['agent'] } },
    }) })).resolves.toMatchObject({ ok: false, errorCode: 'action_disabled' });
    expect(stored).toBeUndefined();
    expect(sessionAttentionSet).not.toHaveBeenCalled();

    const settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [id]: ['agent'] } });
    await expect(owner.execute(id, input, { ...context, actionsSettings: settings, interactivePresentation: 'unavailable' }))
      .resolves.toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(stored).toHaveProperty('deciderRequirement', 'person');
    expect(sessionAttentionSet).not.toHaveBeenCalled();
    const { approvalDeciderRequirement: _removed, ...legacyContext } = context;
    await expect(owner.execute(id, input, { ...legacyContext, actionsSettings: settings })).resolves.toMatchObject({ ok: true });
    expect(sessionAttentionSet).toHaveBeenCalledOnce();
  });

  it.each(['deferred', 'blocking'] as const)('delegates the present-user decision at the correct Artifact stage with %s custody', async flow => {
    let storedRequest = ApprovalRequestV2Schema.parse({ ...createApprovalRequest('open'),
      approval: { flow, result: 'required' } });
    const statusAtDispatch = flow === 'deferred' ? 'open' : 'approved';
    const coordinator = createBlockingApprovalCoordinator();
    const pending = flow === 'blocking' ? coordinator.waitForDecision({ artifactId: 'a1', request: storedRequest }) : null;
    void pending?.catch(() => {});
    const approvalsGet = vi.fn(async () => storedRequest);
    const approvalsUpdate = vi.fn(async ({ request }: { request: ApprovalRequest }) => {
      storedRequest = ApprovalRequestV2Schema.parse(request);
      return { ok: true as const };
    });
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-1' }));
    const approvalRequestApprovedReplay = vi.fn(async ({ request }: { request: ApprovalRequest }) => {
      expect(request.status).toBe(statusAtDispatch);
      if (flow === 'deferred') expect(request.decision).toBeUndefined();
      else expect(request.decision).toMatchObject({ kind: 'approve' });
      expect(storedRequest).toEqual(request);
      return {
        ok: true as const,
        result: { ok: true as const, status: 'executed' as const },
      };
    });

    const executor = createExecutor({
      approvalsGet,
      approvalsUpdate,
      sessionSendMessage,
      approvalRequestApprovedReplay,
      approvalsResolveBlockingDecision: args => coordinator.resolveBlockingDecision(args),
    });

    try {
      await expect(executor.execute('approval.request.decide', {
        artifactId: 'a1',
        decision: 'approve',
      })).resolves.toEqual({
        ok: true,
        result: { ok: true, status: 'executed' },
      });

      expect(approvalsUpdate).toHaveBeenCalledTimes(flow === 'deferred' ? 0 : 1);
      expect(approvalRequestApprovedReplay).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        artifactId: 'a1',
        request: expect.objectContaining({ status: statusAtDispatch }),
        ...(flow === 'deferred' ? { decision: 'approve' } : {}),
        context: expect.objectContaining({ surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } }),
        requestId: 'request-1',
      }));
      expect(sessionSendMessage).not.toHaveBeenCalled();
      if (flow === 'blocking') expect(coordinator.getLiveWaiterCount('a1')).toBe(1);
    } finally {
      coordinator.dispose();
      await pending?.catch(() => {});
    }
  });

  it.each([
    ['approval_context_unavailable', 'approved', false, false, undefined],
    ['approval_context_unavailable', 'failed', false, true, false],
    ['requester_account_material_unavailable', 'failed', false, true, false],
    ['target_unavailable', 'failed', false, true, false],
    ['approval_stale', 'approved', false, false, undefined],
    ['approval_context_unavailable', 'approved', undefined, true, undefined],
    ['outcome_unknown', 'approved', undefined, true, undefined],
    ['invalid_action_transport_output', 'approved', undefined, true, undefined],
  ] as const)('settles approved delete replay refusal %s as %s without a second effect', async (errorCode, status, effectAttempted, dispatched, producerEffectAttempted) => {
    let storedRequest = ApprovalRequestV2Schema.parse(createApprovalRequest('open', {
      actionId: 'daemon.filesystem.delete', actionArgs: getActionSpec('daemon.filesystem.delete').inputSchema.parse({
        rootPath: '/repo', path: 'tracked.txt', recursive: false,
      }),
    }));
    const coordinator = createBlockingApprovalCoordinator();
    const pending = coordinator.waitForDecision({ artifactId: 'a1', request: storedRequest,
      readRequest: async () => storedRequest, subscribeChanges: listener => coordinator.subscribeApprovalChanges(listener) });
    void pending.catch(() => {});
    let replayDispatches = 0;
    const executor = createExecutor({
      approvalsGet: async () => storedRequest,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        const next = ApprovalRequestV2Schema.parse(request);
        const transition = decideApprovalRequestTransition(storedRequest, next, { expectedStatus });
        if (!transition.ok) return transition;
        storedRequest = next;
        coordinator.notifyApprovalUpdated({ artifactId: 'a1', request: next });
        return { ok: true as const };
      },
      // Genuine exact-daemon transport boundary: a returned pre-dispatch
      // refusal or lost dispatched acknowledgement, never internal replay logic.
      approvalRequestApprovedReplay: async ({ onReplayDispatched }) => {
        replayDispatches++;
        if (dispatched) onReplayDispatched?.();
        return { ok: false as const, errorCode, error: errorCode,
          ...(producerEffectAttempted === undefined ? {} : { effectAttempted: producerEffectAttempted }) };
      },
      approvalsResolveBlockingDecision: args => coordinator.resolveBlockingDecision(args),
    });
    try {
      const result = await executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' });
      expect(replayDispatches).toBe(1);
      // READY71: lost replies do not transfer the remote executor's settlement
      // authority. A producer-confirmed non-effect refusal can still settle.
      const recordedCode = dispatched && producerEffectAttempted === undefined && errorCode !== 'outcome_unknown'
        ? 'approval_execution_outcome_unknown' : errorCode;
      if (status === 'approved') {
        expect(result).toMatchObject({ ok: false, errorCode: recordedCode,
          ...(effectAttempted === undefined ? {} : { effectAttempted }) });
        if (effectAttempted === undefined) expect(result).not.toHaveProperty('effectAttempted');
        expect(storedRequest.status).toBe('approved');
        expect(storedRequest.execution).toBeUndefined();
        expect(coordinator.getLiveWaiterCount('a1')).toBe(1);
        expect(await executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' })).toEqual(result);
        expect(replayDispatches).toBe(2);
        return;
      }
      expect(result).toMatchObject({ ok: true, result: { status, execution: { ok: false, errorCode: recordedCode, effectAttempted,
        ...(recordedCode !== errorCode ? { details: { reasonCode: errorCode } } : {}) } } });
      expect(storedRequest.status).toBe(status);
      expect(ApprovalRequestPublicSettlementSchema.safeParse(storedRequest).success).toBe(true);
      expect((await pending).request.status).toBe(status);
      expect(await executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' })).toEqual(result);
      expect(replayDispatches).toBe(1);
    } finally {
      coordinator.dispose();
      await pending.catch(() => {});
    }
  });

  it('executes an approved delete once through the canonical filesystem boundary', async () => {
    let storedRequest = ApprovalRequestV2Schema.parse(createApprovalRequest('open', {
      actionId: 'daemon.filesystem.delete', actionArgs: getActionSpec('daemon.filesystem.delete').inputSchema.parse({
        rootPath: '/repo', path: 'tracked.txt', recursive: false,
      }),
    }));
    const removed: unknown[] = [];
    const executor = createExecutor({
      approvalsGet: async () => storedRequest,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        const next = ApprovalRequestV2Schema.parse(request);
        const transition = decideApprovalRequestTransition(storedRequest, next, { expectedStatus });
        if (!transition.ok) return transition;
        storedRequest = next;
        return { ok: true as const };
      },
      // The actual filesystem effect is the system boundary. All approval,
      // replay, policy, claim and output-validation logic above it stays real.
      filesystemActionExecute: async ({ input }) => { removed.push(input); return { success: true }; },
    });
    const result = await executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' });
    expect(result).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
    expect(removed).toEqual([{ rootPath: '/repo', path: 'tracked.txt', recursive: false }]);
    expect(await executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' })).toEqual(result);
    expect(removed).toHaveLength(1);
  });

  it('preserves consent on an unavailable exact-daemon route without releasing its live waiter', async () => {
    let storedRequest = ApprovalRequestV2Schema.parse({ ...createApprovalRequest('open'),
      approval: { flow: 'blocking', result: 'required' } });
    const coordinator = createBlockingApprovalCoordinator();
    const pending = coordinator.waitForDecision({ artifactId: 'a1', request: storedRequest,
      readRequest: async () => storedRequest,
      subscribeChanges: listener => coordinator.subscribeApprovalChanges(listener),
    });
    void pending.catch(() => {});
    // This is the exact-daemon RPC admission boundary, not a mock of replay.
    const approvalRequestApprovedReplay = async () => ({ ok: false as const,
      errorCode: 'approval_origin_unavailable', error: 'approval_origin_unavailable' });
    const executor = createExecutor({
      approvalsGet: async () => storedRequest,
      approvalsUpdate: async ({ request }) => {
        storedRequest = ApprovalRequestV2Schema.parse(request);
        coordinator.notifyApprovalUpdated({ artifactId: 'a1', request: storedRequest });
        return { ok: true as const };
      },
      approvalsResolveBlockingDecision: args => coordinator.resolveBlockingDecision(args),
      approvalRequestApprovedReplay,
    });
    try {
      expect(await executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' }))
        .toMatchObject({ ok: false, effectAttempted: false, errorCode: 'approval_origin_unavailable' });
      expect(storedRequest.status).toBe('approved');
      expect(storedRequest.execution).toBeUndefined();
      expect(coordinator.getLiveWaiterCount('a1')).toBe(1);
    } finally {
      coordinator.dispose();
      await pending.catch(() => {});
    }
  });

  it.each(['open', 'approved'] as const)('preserves an origin-less CLI Session approval from %s without replaying its effect', async status => {
    const proposal = ApprovalRequestV2Schema.parse(createApprovalRequest(status, {
        actionId: 'session.board.layout.update',
        requestedSurface: 'cli',
        createdBy: { surface: 'cli' },
        actionArgs: {
          sessionId: 's1', expectedLayoutRevision: null,
          operation: { op: 'tab.create', tabId: 'overview', title: 'Overview' },
        },
      }));
    let storedRequest = ApprovalRequestV2Schema.parse({ ...proposal,
      executionOriginV1: { ...proposal.executionOriginV1, machineId: undefined } });
    const sessionBoardAction = vi.fn(async () => ({
      v: 1 as const, serverId: 'server-1', sessionId: 's1', destination: null,
      result: { operation: 'update_layout' as const, outcome: 'created' as const,
        layoutRevision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ' },
    }));
    // Exact-daemon replay is an RPC boundary; lack of origin cannot be repaired there.
    const approvalRequestApprovedReplay = vi.fn(async () => ({
      ok: false as const, errorCode: 'approval_origin_unavailable', error: 'approval_origin_unavailable',
    }));
    const executor = createExecutor({
      approvalsGet: async () => storedRequest,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        const parsed = ApprovalRequestV2Schema.parse(request);
        const transition = decideApprovalRequestTransition(storedRequest, parsed, { expectedStatus });
        if (!transition.ok) return transition;
        storedRequest = parsed;
        return { ok: true as const };
      },
      sessionBoardAction,
      approvalRequestApprovedReplay,
    });
    const expected = {
      ok: false,
      effectAttempted: false,
      errorCode: 'approval_origin_unavailable',
      error: expect.stringMatching(/cannot run.*origin.*unavailable/i),
    };
    await expect(status === 'approved'
      ? executor.replayApprovedApprovalRequest({ artifactId: 'a1' })
      : executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' }))
      .resolves.toMatchObject(expected);
    expect(storedRequest.status).toBe('approved');
    expect(storedRequest.execution).toBeUndefined();
    // A repeated decision still cannot issue an effect without its origin.
    await expect(executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' }))
      .resolves.toMatchObject(expected);
    expect(sessionBoardAction).not.toHaveBeenCalled();
    expect(approvalRequestApprovedReplay).not.toHaveBeenCalled();
  });

  it('never delegates a rejected decision to an execution host', async () => {
    const approvalsGet = vi.fn(async () => createApprovalRequest('open'));
    const approvalsUpdate = vi.fn(async () => ({ ok: true as const }));
    const approvalRequestApprovedReplay = vi.fn(async () => ({
      ok: true as const,
      result: { ok: true as const, status: 'executed' as const },
    }));

    const executor = createExecutor({
      approvalsGet,
      approvalsUpdate,
      approvalRequestApprovedReplay,
    });

    await expect(executor.execute('approval.request.decide' as any, {
      artifactId: 'a1',
      decision: 'reject',
    })).resolves.toEqual({
      ok: true,
      result: { ok: true, status: 'rejected' },
    });
    expect(approvalRequestApprovedReplay).not.toHaveBeenCalled();
  });

  it('parses the exact Approval body once when requester preview falls through to a local decision', async () => {
    const request = createApprovalRequest('open');
    const approvalsGet = vi.fn(async () => request);
    const approvalsUpdate = vi.fn(async () => ({ ok: true as const }));
    const executor = createExecutor({ approvalsGet, approvalsUpdate, approvalRequestApprovedReplay: async () => null });
    const parse = vi.spyOn(StoredApprovalRequestSchema, 'safeParse');
    try {
      await expect(executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'reject' }))
        .resolves.toEqual({ ok: true, result: { ok: true, status: 'rejected' } });
      expect(approvalsGet).toHaveBeenCalledTimes(1);
      expect(approvalsUpdate).toHaveBeenCalledTimes(1);
      expect(parse.mock.calls.filter(([raw]) => raw === request)).toHaveLength(1);
    } finally {
      parse.mockRestore();
    }
  });

  it.each(['api', 'ui'] as const)('keeps Session-caller egress redacted when replaying a stored %s origin', async surface => {
    const base = createApprovalRequest('approved', {
      actionId: 'session.title.set', actionArgs: { sessionId: 's1', title: 'Title' },
    });
    const target = { kind: 'session' as const, sessionId: 's1' };
    const authorization: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'home-admitted-api-replay', binding: {
      serverIdentityId: 'stable-home', accountId: 'alice', principalId: 'token', credentialId: 'credential',
      custodianAccountId: 'alice', installationId: 'installation',
      machineId: 'machine-1', actionId: base.actionId, requestId: 'stored-replay', target,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({
        v: 1, requestId: 'stored-replay', target, input: base.actionArgs,
      }),
      grant: API_TOKEN_FULL_GRANT_V1,
    } };
    let storedRequest = ApprovalRequestV2Schema.parse({ ...base, requestedSurface: surface, executionOriginV1: {
      v: 1, authority: 'account_automation', surface,
      caller: { kind: 'session', sessionId: 's1', starterDepth: 0, turnDepth: 0 },
      serverId: 'server-1', machineId: 'machine-1', sessionId: 's1', accountId: 'alice',
      ...(surface === 'api' ? {
        serverIdentityId: 'stable-home', principalId: 'token', credentialId: 'credential', target,
        externalActionExecutionAuthorization: authorization,
        externalActionInputSignature: signExternalActionApprovalInputV1({
          authorizationToken: authorization.token, actionId: base.actionId, target, input: base.actionArgs,
          privateKey: installationKeyPairFixture(new Uint8Array(32).fill(39)).secretKey,
        }),
      } : {}),
      callerPermissionMode: 'yolo', actionId: base.actionId, requestId: 'stored-replay',
    } });
    const egressDecisions: boolean[] = [];
    const executor = createExecutor({
      approvalsGet: async () => storedRequest,
      approvalsUpdate: async ({ request }) => { storedRequest = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
      sessionStateFieldSet: async ({ context }) => {
        egressDecisions.push(requiresAgentEgressRedaction(context));
        return { updated: true };
      },
    });
    const replay = await executor.replayApprovedApprovalRequest({ artifactId: 'session-replay' });
    expect(replay, JSON.stringify(replay))
      .toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(egressDecisions).toEqual([true]);
  });

  it('replays only an already-approved Artifact through the immutable origin', async () => {
    let storedRequest = createApprovalRequest('open');
    const approvalsGet = vi.fn(async () => storedRequest);
    const approvalsUpdate = vi.fn(async ({ request }: { request: ApprovalRequest }) => {
      storedRequest = request;
      return { ok: true as const };
    });
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-1' }));

    const executor = createExecutor({ approvalsGet, approvalsUpdate, sessionSendMessage });

    await expect(executor.replayApprovedApprovalRequest({ artifactId: 'a1' })).resolves.toEqual({
      ok: false,
      errorCode: 'approval_not_approved',
      error: 'approval_not_approved',
      effectAttempted: false,
    });
    expect(approvalsUpdate).not.toHaveBeenCalled();
    expect(sessionSendMessage).not.toHaveBeenCalled();

    storedRequest = createApprovalRequest('approved');
    await expect(executor.replayApprovedApprovalRequest({ artifactId: 'a1' })).resolves.toEqual({
      ok: true,
      result: {
        ok: true,
        status: 'executed',
        execution: expect.objectContaining({ ok: true }),
      },
    });
    expect(sessionSendMessage).toHaveBeenCalledTimes(1);
    // Replay owns no decision authority, so it writes only the claim and the
    // terminal row — never a decision.
    expect(approvalsUpdate).toHaveBeenCalledTimes(2);
    expect(approvalsUpdate).toHaveBeenNthCalledWith(1, expect.objectContaining({
      artifactId: 'a1',
      serverId: 'server-1',
      request: expect.objectContaining({ status: 'executing' }),
    }));
    expect(approvalsUpdate).toHaveBeenNthCalledWith(2, expect.objectContaining({
      artifactId: 'a1',
      serverId: 'server-1',
      request: expect.objectContaining({ status: 'executed' }),
    }));
  });

  it('sends an approved Workflow message as the step that asked', async () => {
    let stored: ApprovalRequestV2 | null = null;
    const sent: ActionExecutorContext[] = [];
    const executor = createExecutor({
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1,
        actions: { 'session.message.send': { approvalRequiredSurfaces: ['agent'] } } }),
      approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'a1' }; },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
      isApprovalExecutionOriginCurrent: async () => true,
      sessionSendMessage: async ({ context }) => { sent.push(context!); return { status: 'accepted', localId: 'local-1' }; },
    });
    const step = { purpose: 'invocation', runId: 'run', invocationRecordId: 'step-record' } as const;
    await expect(executor.execute('session.message.send', { sessionId: 's1', message: 'hello' }, {
      surface: 'agent', authority: 'account_automation', serverId: 'server-1', runtimeAccountId: 'guest', defaultSessionId: 's1',
      actionRequestId: 'run/logical-step/0', executionRunWorkflowRunId: 'run', workflowSessionInput: step,
      actionCaller: { kind: 'workflowRun', runId: 'run', authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
        authenticatedStarterV1: { requestRef: 'start', requester: { serverId: 'server-1', accountId: 'guest' } } },
    })).resolves.toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'a1' } });
    const decided = await executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' }, {
      surface: 'cli', authority: 'present_user', serverId: 'server-1', runtimeAccountId: 'guest' });
    expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
    expect(sent).toMatchObject([{ workflowSessionInput: step }]);
  });

  it.each([['this Session', 's1', true], ["another Session of the owner", 's2', false]] as const)(
    'sends the approved message of a Workflow a guest\'s turn started as the owner\'s own work, to %s', async (_name, sessionId, sends) => {
    let stored: ApprovalRequestV2 | null = null;
    const sent: ActionExecutorContext[] = [];
    const executor = createExecutor({
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1,
        actions: { 'session.message.send': { approvalRequiredSurfaces: ['agent'] } } }),
      approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'a1' }; },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
      isApprovalExecutionOriginCurrent: async () => true,
      // Home knows no Session that this one leads.
      sessionRead: async ({ sessionIds }) => ({ results: sessionIds.map(id => ({ sessionId: id, detail: { status: 404, body: { error: 'Session not found' } } })) }),
      prepareApprovalExecutionAuthorization: async ({ authorization }) => ({ authorization }),
      sessionSendMessage: async ({ context }) => { sent.push(context!); return { status: 'accepted', localId: 'local-1' }; },
    });
    const step = { purpose: 'invocation' as const, runId: 'run', invocationRecordId: 'step-record', workDepth: 1 };
    const cause = { requestRef: 'turn', requester: { serverId: 'server-1', accountId: 'guest' }, persona: { serverId: 'server-1', sessionId: 's1' }, origin: null };
    // Home admitted the shared Session's turn, which names the guest, to start this Run as the owner.
    const start = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-start', binding: {
      accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: 'home',
      actionId: 'workflow.run.start', requestId: 'start', machineId: 'machine-1', installationId: 'installation-1',
      target: { kind: 'machine', machineId: 'machine-1' }, requestEnvelopeDigest: 'a'.repeat(43),
      sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: 's1', starterDepth: 0, turnDepth: 0 }, sourceTurnId: 'turn',
        callerPermissionMode: 'default', requestId: 'start', actionRequestAttributionV1: cause },
      sessionActionSource: { machineId: 'machine-1', installationId: 'installation-1' } } });
    const asked = await executor.execute('session.message.send', { sessionId, message: 'hello' }, {
      surface: 'agent', authority: 'account_automation', serverId: 'server-1', serverIdentityId: 'home', runtimeAccountId: 'owner', defaultSessionId: 's1',
      sessionListAccess: 'led_subtree',
      actionRequestId: 'run/logical-step/0', executionRunWorkflowRunId: 'run', workflowSessionInput: step,
      actionRequestAttributionV1: cause, signExternalActionApprovalInput: () => 'A'.repeat(4_412),
      actionCaller: { kind: 'workflowRun', runId: 'run', authorization: { principal: { kind: 'session', sessionId: 's1' },
        admittedPermissionCeiling: 'default', externalActionExecutionAuthorization: start } },
    });
    const decided = await executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' }, {
      surface: 'rpc', authority: 'present_user', serverId: 'server-1', serverIdentityId: 'home', runtimeAccountId: 'owner', requesterApprovalDecision: { sessionId: 's1',
        actor: { kind: 'accountUser', accountId: 'guest', relationship: 'sharedApprover' }, isCurrent: async () => true } });
    const evidence = JSON.stringify({ asked, decided });
    expect(sent.map(context => context.externalActionExecutionAuthorization?.binding.actionId ?? 'own work'), evidence).toEqual(sends ? ['own work'] : []);
    // The Agent that reads the message learns the same about its step as without an Ask.
    expect(sent.map(context => context.workflowSessionInput), evidence).toEqual(sends ? [step] : []);
    expect(sent.map(context => context.agentStartWorkDepth), evidence).toEqual(sends ? [undefined] : []);
    // The receiving Session still learns whose turn asked.
    expect(sent.map(context => context.actionRequestAttributionV1), evidence).toEqual(sends ? [cause] : []);
    expect(sends ? decided : asked, evidence).toMatchObject(sends ? { ok: true, result: { status: 'executed', execution: { ok: true } } }
      : { ok: false, errorCode: 'permission_denied' });
  });

  it('returns an approved blocking decision without executing when an external waiter owns execution', async () => {
    const approvalsGet = vi.fn(async () => createApprovalRequest('open', {
      actionId: 'session.list',
      actionArgs: {},
      approval: { flow: 'blocking', result: 'required' },
      summary: 'List sessions',
      requestedSurface: 'mcp',
    }));
    const approvalsUpdate = vi.fn(async () => ({ ok: true as const }));
    const approvalsResolveBlockingDecision = vi.fn(async () => ({ resolved: true }));
    const sessionList = vi.fn(async () => ({ sessions: [{ id: 's1', title: 'One' }] }));

    const executor = createExecutor({
      approvalsGet,
      approvalsUpdate,
      approvalsResolveBlockingDecision,
      sessionList,
    } as any);

    const res = await executor.execute('approval.request.decide' as any, {
      artifactId: 'a1',
      decision: 'approve',
    });

    expect(res).toEqual({
      ok: true,
      result: {
        ok: true,
        status: 'approved',
      },
    });
    expect(approvalsResolveBlockingDecision).toHaveBeenCalledWith(expect.objectContaining({
      artifactId: 'a1',
      decision: 'approve',
      request: expect.objectContaining({
        status: 'approved',
        actionId: 'session.list',
      }),
    }));
    expect(sessionList).not.toHaveBeenCalled();
  });

  it('executes an approved blocking decision when no live waiter owns execution', async () => {
    const approvalsGet = vi.fn(async () => createApprovalRequest('open', {
      actionId: 'session.list',
      actionArgs: {},
      // Even a stale/manually-created deferred request cannot turn the
      // Artifact into durable bearer custody.
      approval: { flow: 'deferred', result: 'required' },
      summary: 'List sessions',
      requestedSurface: 'mcp',
    }));
    const approvalsUpdate = vi.fn(async () => ({ ok: true as const }));
    const approvalsResolveBlockingDecision = vi.fn(async () => ({ resolved: false }));
    const sessionList = vi.fn(async () => ({
      sessions: [{ id: 's1', active: false, presence: 'offline', updatedAt: 1, title: 'One' }],
      nextCursor: null,
    }));

    const executor = createExecutor({
      approvalsGet,
      approvalsUpdate,
      approvalsResolveBlockingDecision,
      sessionList,
    } as any);

    const res = await executor.execute('approval.request.decide' as any, {
      artifactId: 'a1',
      decision: 'approve',
    });

    expect(res).toEqual({
      ok: true,
      result: {
        ok: true,
        status: 'executed',
        execution: expect.objectContaining({
          ok: true,
          result: {
            sessions: [{ id: 's1', active: false, presence: 'offline', updatedAt: 1, title: 'One' }],
            nextCursor: null,
          },
        }),
      },
    });
    expect(sessionList).toHaveBeenCalledTimes(1);
  });

  it('preserves legacy V1 consent when its execution origin is unprovable before effects', async () => {
    let legacyRequest: ApprovalRequestV1 = {
      v: 1,
      status: 'open',
      createdAtMs: 1,
      updatedAtMs: 1,
      createdBy: { surface: 'system', sessionId: 's1' },
      actionId: 'session.message.send',
      actionArgs: { sessionId: 's1', message: 'hello' },
      summary: 'Send message',
    };
    const approvalsGet = vi.fn(async () => legacyRequest);
    const approvalsUpdate = vi.fn(async ({ request }: { request: ApprovalRequestV1 }) => {
      legacyRequest = request;
      return { ok: true as const };
    });
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-1' }));

    const executor = createExecutor({ approvalsGet, approvalsUpdate, sessionSendMessage });

    const res = await executor.execute('approval.request.decide' as any, {
      artifactId: 'a1',
      decision: 'approve',
    });

    expect(res).toMatchObject({ ok: false, effectAttempted: false, errorCode: 'approval_stale' });
    expect(sessionSendMessage).not.toHaveBeenCalled();
    expect(approvalsUpdate).toHaveBeenCalledOnce();
    expect(legacyRequest.status).toBe('approved');
    expect(legacyRequest.execution).toBeUndefined();
  });

  it('preserves an already-approved legacy V1 replay that cannot prove its execution origin', async () => {
    let legacyRequest: ApprovalRequestV1 = {
      v: 1,
      status: 'approved',
      createdAtMs: 1,
      updatedAtMs: 2,
      createdBy: { surface: 'system', sessionId: 's1' },
      decision: { kind: 'approve', decidedAtMs: 2 },
      actionId: 'session.message.send',
      actionArgs: { sessionId: 's1', message: 'hello' },
      summary: 'Send message',
    };
    const approvalsGet = vi.fn(async () => legacyRequest);
    const approvalsUpdate = vi.fn(async ({ request }: { request: ApprovalRequestV1 }) => {
      legacyRequest = request;
      return { ok: true as const };
    });
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-1' }));
    const executor = createExecutor({ approvalsGet, approvalsUpdate, sessionSendMessage });

    await expect(executor.replayApprovedApprovalRequest({ artifactId: 'a1' }))
      .resolves.toMatchObject({ ok: false, effectAttempted: false, errorCode: 'approval_stale' });
    expect(approvalsUpdate).not.toHaveBeenCalled();
    expect(sessionSendMessage).not.toHaveBeenCalled();
    expect(legacyRequest.status).toBe('approved');
    expect(legacyRequest.execution).toBeUndefined();
  });

  it('does not re-route already-approved actions through approvals when executing them', async () => {
    const approvalsGet = vi.fn(async () => createApprovalRequest('open', { createdBy: { surface: 'mcp', sessionId: 's1' } }));
    const approvalsUpdate = vi.fn(async () => ({ ok: true as const }));
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'nested' }));
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-1' }));

    const executor = createExecutor({
      approvalsGet,
      approvalsUpdate,
      approvalsCreate,
      sessionSendMessage,
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: { ['session.message.send']: { approvalRequiredSurfaces: ['mcp'] } } }),
    } as any);

    const res = await executor.execute('approval.request.decide' as any, {
      artifactId: 'a1',
      decision: 'approve',
    }, {
      surface: 'mcp',
      authority: 'present_user',
    });

    expect(res.ok).toBe(true);
    expect(approvalsCreate).not.toHaveBeenCalled();
    expect(sessionSendMessage).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 's1',
      message: 'hello',
      requestedAction: { v: 1, kind: 'steer_if_active' },
    }));
  });

  it('uses the stored approval serverId when the decision context omits one', async () => {
    const approvalsGet = vi.fn(async () => createApprovalRequest('open', { serverId: 'server-a' }));
    const approvalsUpdate = vi.fn(async () => ({ ok: true as const }));
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-1' }));

    const executor = createExecutor({ approvalsGet, approvalsUpdate, sessionSendMessage });

    const res = await executor.execute('approval.request.decide' as any, {
      artifactId: 'a1',
      decision: 'approve',
    });

    expect(res.ok).toBe(true);
    expect(approvalsGet).toHaveBeenCalledWith({ artifactId: 'a1', serverId: null });
    expect(sessionSendMessage).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 's1',
      message: 'hello',
      serverId: 'server-a',
      requestedAction: { v: 1, kind: 'steer_if_active' },
    }));
    expect(approvalsUpdate).toHaveBeenNthCalledWith(1, expect.objectContaining({
      artifactId: 'a1',
      serverId: 'server-a',
      request: expect.objectContaining({
        executionOriginV1: expect.objectContaining({ serverId: 'server-a' }),
        status: 'approved',
      }),
    }));
    expect(approvalsUpdate).toHaveBeenNthCalledWith(2, expect.objectContaining({
      artifactId: 'a1',
      serverId: 'server-a',
      request: expect.objectContaining({
        executionOriginV1: expect.objectContaining({ serverId: 'server-a' }),
        status: 'executing',
      }),
    }));
    expect(approvalsUpdate).toHaveBeenNthCalledWith(3, expect.objectContaining({
      artifactId: 'a1',
      serverId: 'server-a',
      request: expect.objectContaining({
        executionOriginV1: expect.objectContaining({ serverId: 'server-a' }),
        status: 'executed',
      }),
    }));
  });

  it('executes approved prompt library actions even when the decision surface is ui', async () => {
    const approvalsGet = vi.fn(async () => createApprovalRequest('open', {
      actionId: 'prompt_doc.update',
      actionArgs: {
        artifactId: 'doc-1',
        title: 'Review prompt',
        markdown: '# Review',
      },
      summary: 'Update prompt',
    }));
    const approvalsUpdate = vi.fn(async () => ({ ok: true as const }));
    const promptDocUpdate = vi.fn(async () => ({ ok: true, artifactId: 'doc-1' }));

    const executor = createExecutor({ approvalsGet, approvalsUpdate, promptDocUpdate });

    const res = await executor.execute('approval.request.decide' as any, {
      artifactId: 'a1',
      decision: 'approve',
    }, {
      surface: 'ui',
      authority: 'present_user',
    });

    expect(res).toEqual({
      ok: true,
      result: {
        ok: true,
        status: 'executed',
        execution: expect.objectContaining({ ok: true }),
      },
    });
    expect(promptDocUpdate).toHaveBeenCalledWith({
      artifactId: 'doc-1',
      title: 'Review prompt',
      markdown: '# Review',
    }, expect.objectContaining({ surface: 'ui', authority: 'present_user', approvedActionReplay: expect.objectContaining({ artifactId: 'a1' }) }));
  });

  it('does not bypass per-surface disablement when executing approved actions', async () => {
    const approvalsGet = vi.fn(async () => createApprovalRequest('open', {
      createdBy: { surface: 'system', sessionId: 's1' },
      requestedSurface: 'agent',
    }));
    const approvalsUpdate = vi.fn(async () => ({ ok: true as const }));
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-1' }));

    const executor = createExecutor({
      approvalsGet,
      approvalsUpdate,
      sessionSendMessage,
      isActionEnabled: (_id, ctx) => ctx.surface !== 'agent',
    });

    const res = await executor.execute('approval.request.decide' as any, {
      artifactId: 'a1',
      decision: 'approve',
    }, {
      surface: 'ui',
      authority: 'present_user',
    });

    expect(res).toEqual({
      ok: true,
      result: {
        ok: true,
        status: 'failed',
        execution: expect.objectContaining({ ok: false, errorCode: 'action_disabled' }),
      },
    });
    expect(sessionSendMessage).not.toHaveBeenCalled();
  });

  it('does not bypass per-surface disablement when executing approvals created from the CLI surface', async () => {
    const approvalsGet = vi.fn(async () => createApprovalRequest('open', {
      createdBy: { surface: 'cli', sessionId: 's1' },
      requestedSurface: 'cli',
    }));
    const approvalsUpdate = vi.fn(async () => ({ ok: true as const }));
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-1' }));

    const executor = createExecutor({
      approvalsGet,
      approvalsUpdate,
      sessionSendMessage,
      isActionEnabled: (_id, ctx) => ctx.surface !== 'cli',
    });

    const res = await executor.execute('approval.request.decide' as any, {
      artifactId: 'a1',
      decision: 'approve',
    }, {
      surface: 'ui',
      authority: 'present_user',
    });

    expect(res).toEqual({
      ok: true,
      result: {
        ok: true,
        status: 'failed',
        execution: expect.objectContaining({ ok: false, errorCode: 'action_disabled' }),
      },
    });
    expect(sessionSendMessage).not.toHaveBeenCalled();
  });

  it('resumes an already-approved approval by finalizing execution', async () => {
    const approvalsGet = vi.fn(async () => createApprovalRequest('approved'));
    const approvalsUpdate = vi.fn(async () => ({ ok: true as const }));
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-1' }));

    const executor = createExecutor({ approvalsGet, approvalsUpdate, sessionSendMessage });

    const res = await executor.execute('approval.request.decide' as any, {
      artifactId: 'a1',
      decision: 'approve',
    });

    expect(res.ok).toBe(true);
    expect(sessionSendMessage).toHaveBeenCalledTimes(1);
    expect(sessionSendMessage).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 's1',
      message: 'hello',
      requestedAction: { v: 1, kind: 'steer_if_active' },
    }));
    // Resuming an already-approved row still claims it before the effect.
    expect(approvalsUpdate).toHaveBeenCalledTimes(2);
    expect(approvalsUpdate).toHaveBeenNthCalledWith(1, expect.objectContaining({
      artifactId: 'a1',
      request: expect.objectContaining({ status: 'executing' }),
    }));
    expect(approvalsUpdate).toHaveBeenNthCalledWith(2, expect.objectContaining({
      artifactId: 'a1',
      request: expect.objectContaining({
        status: 'executed',
        execution: expect.objectContaining({ ok: true }),
      }),
    }));
  });

  it.each(['initial-read', 'initial-replay-read', 'read', 'claim', 'claim-response', 'decision', 'settlement'] as const)('records the proven approval outcome when %s is unavailable before execution', async failurePhase => {
    const initiallyApproved = failurePhase === 'initial-read' || failurePhase === 'initial-replay-read';
    let stored = createApprovalRequest(initiallyApproved ? 'approved' : 'open');
    let unavailable = true;
    let effects = 0;
    const executor = createExecutor({
      isApprovalExecutionOriginCurrent: async () => failurePhase !== 'settlement' || !unavailable,
      ...(failurePhase === 'read' ? {
        approvalRequestApprovedReplay: async () => unavailable
          ? { ok: false as const, effectAttempted: false as const, errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable' }
          : null,
      } : {}),
      // Artifact IO is the real storage boundary; transitions and receipts use
      // the production owner and canonical schema beneath this boundary.
      approvalsGet: async () => {
        if (unavailable && (initiallyApproved
          || (failurePhase === 'read' || failurePhase === 'decision') && stored.status === 'approved')) {
          throw Object.assign(new Error('pool acquisition failed'), { code: 'P2024' });
        }
        return structuredClone(stored);
      },
      approvalsUpdate: async ({ request, expectedStatus }) => {
        if (unavailable && failurePhase === 'claim-response' && request.status === 'executing') {
          return { ok: false, errorCode: 'update_failed', error: 'Failed to update artifact' };
        }
        if (unavailable && (failurePhase === 'claim' && request.status === 'executing'
          || failurePhase === 'settlement' && request.status === 'failed')) {
          throw Object.assign(new Error('pool acquisition failed'), { code: 'P2024' });
        }
        const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
        if (!transition.ok) return transition;
        stored = ApprovalRequestV2Schema.parse(request);
        if (unavailable && failurePhase === 'decision' && request.status === 'approved') {
          throw Object.assign(new Error('lost decision acknowledgement'), { code: 'P2024' });
        }
        return { ok: true };
      },
      sessionSendMessage: async () => {
        effects += 1;
        return { status: 'accepted', localId: 'recovered' };
      },
    });
    const decide = () => failurePhase === 'initial-replay-read'
      ? executor.replayApprovedApprovalRequest({ artifactId: 'a1' })
      : executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' });
    await expect(decide())
      .resolves.toMatchObject({ ok: false, errorCode: failurePhase === 'claim-response' ? 'update_failed'
        : failurePhase === 'decision' || failurePhase === 'read' ? 'P2024' : 'approval_context_unavailable' });
    expect(stored).toMatchObject({ status: 'approved', decision: { kind: 'approve' } });
    expect(stored.execution).toBeUndefined();
    expect(effects).toBe(0);

    unavailable = false;
    const recovered = await decide();
    expect(recovered).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
    expect(getActionSpec('approval.request.decide').outputSchema!.safeParse(recovered.ok ? recovered.result : null).success).toBe(true);
    expect(ApprovalRequestV2Schema.parse(stored).status).toBe('executed');
    await expect(decide()).resolves.toEqual(recovered);
    expect(effects).toBe(1);
  });

  it('preserves the Artifact read failure cause before approval execution', async () => {
    let stored = createApprovalRequest('open');
    let effects = 0;
    const executor = createExecutor({
      approvalRequestApprovedReplay: async () => ({
        ok: false as const,
        effectAttempted: false as const,
        errorCode: 'approval_context_unavailable',
        error: 'approval_context_unavailable',
      }),
      approvalsGet: async () => {
        if (stored.status === 'approved') throw Object.assign(new Error('pool acquisition failed'), { code: 'P2024' });
        return structuredClone(stored);
      },
      approvalsUpdate: async ({ request, expectedStatus }) => {
        const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
        if (!transition.ok) return transition;
        stored = ApprovalRequestV2Schema.parse(request);
        return { ok: true };
      },
      sessionSendMessage: async () => { effects += 1; return { status: 'accepted', localId: 'unexpected' }; },
    });
    await expect(executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'P2024', effectAttempted: false,
        failureCause: { errorClass: 'Error', errorCode: 'P2024', httpStatus: null, phase: 'approval.artifact_read' } });
    expect(stored.status).toBe('approved');
    expect(effects).toBe(0);
  });

  it('preserves the settlement failure cause when the execution outcome is unknown', async () => {
    let stored = createApprovalRequest('approved');
    let effects = 0;
    const executor = createExecutor({
      approvalsGet: async () => structuredClone(stored),
      approvalsUpdate: async ({ request, expectedStatus }) => {
        if (request.status === 'executed') throw Object.assign(new Error('pool acquisition failed'), { code: 'P2024' });
        const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
        if (!transition.ok) return transition;
        stored = ApprovalRequestV2Schema.parse(request);
        return { ok: true };
      },
      sessionSendMessage: async () => { effects += 1; return { status: 'accepted', localId: 'executed' }; },
    });
    await expect(executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'approval_execution_outcome_unknown',
        failureCause: { errorClass: 'Error', errorCode: 'P2024', httpStatus: null, phase: 'approval.settlement' } });
    expect(stored.status).toBe('executing');
    expect(effects).toBe(1);
  });

  it.each(['throws', 'refuses'] as const)('keeps a lost execution claim acknowledgement outcome unknown instead of inviting a retry (%s)', async acknowledgement => {
    let stored = createApprovalRequest('approved');
    let effects = 0;
    const executor = createExecutor({
      approvalsGet: async () => structuredClone(stored),
      approvalsUpdate: async ({ request, expectedStatus }) => {
        const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
        if (!transition.ok) return transition;
        stored = ApprovalRequestV2Schema.parse(request);
        if (request.status === 'executing') {
          if (acknowledgement === 'throws') throw Object.assign(new Error('lost acknowledgement'), { code: 'P2024' });
          return { ok: false, errorCode: 'update_failed', error: 'Failed to update artifact' };
        }
        return { ok: true };
      },
      sessionSendMessage: async () => { effects += 1; return { status: 'accepted', localId: 'unexpected' }; },
    });
    await expect(executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' }))
      .resolves.toMatchObject({ ok: true, result: { status: 'outcome_unknown', execution: {
        ok: false, errorCode: 'approval_execution_outcome_unknown',
      } } });
    expect(stored.status).toBe('outcome_unknown');
    expect(stored.execution).not.toHaveProperty('effectAttempted');
    await expect(executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' }))
      .resolves.toMatchObject({ ok: true, result: { status: 'outcome_unknown' } });
    expect(effects).toBe(0);
  });

  it.each(['origin', 'decision', 'unreadable'] as const)('does not invite approval recovery from a different or unreadable claim receipt (%s)', async receipt => {
    const stored = createApprovalRequest('approved');
    let claimRefused = false;
    let effects = 0;
    const executor = createExecutor({
      approvalsGet: async () => {
        if (!claimRefused) return structuredClone(stored);
        if (receipt === 'unreadable') throw new Error('read unavailable');
        if (stored.v !== 2) throw new Error('Expected current approval');
        return ApprovalRequestV2Schema.parse({ ...stored,
          ...(receipt === 'origin' ? { executionOriginV1: { ...stored.executionOriginV1, requestId: 'another-request' } }
            : { decision: { ...stored.decision, decidedAtMs: (stored.decision?.decidedAtMs ?? 0) + 1 } }),
        });
      },
      approvalsUpdate: async () => {
        claimRefused = true;
        return { ok: false, errorCode: 'update_failed', error: 'Failed to update artifact' };
      },
      sessionSendMessage: async () => { effects += 1; return { status: 'accepted', localId: 'unexpected' }; },
    });
    await expect(executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' }))
      .resolves.toMatchObject({ ok: false,
        errorCode: receipt === 'unreadable' ? 'approval_execution_outcome_unknown' : 'update_failed' });
    expect(effects).toBe(0);
    expect(stored.status).toBe('approved');
  });

  it('preserves an explicit execution claim permission refusal even while the approved receipt is unchanged', async () => {
    const stored = createApprovalRequest('approved');
    const executor = createExecutor({
      approvalsGet: async () => structuredClone(stored),
      approvalsUpdate: async () => ({ ok: false, errorCode: 'permission_denied', error: 'permission_denied' }),
    });
    await expect(executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'permission_denied' });
  });

  it.each([
    {
      status: 'rejected',
      decision: 'reject',
      expected: { ok: true, result: { ok: true, status: 'rejected' } },
    },
    {
      status: 'executed',
      decision: 'approve',
      expected: {
        ok: true,
        result: { ok: true, status: 'executed', execution: expect.objectContaining({ ok: true }) },
      },
    },
    {
      status: 'failed',
      decision: 'approve',
      expected: {
        ok: true,
        result: { ok: true, status: 'failed', execution: expect.objectContaining({ ok: false, errorCode: 'action_failed' }) },
      },
    },
  ] as const)('returns the existing terminal result for duplicate $decision decisions on $status approvals', async ({ status, decision, expected }) => {
    const approvalsGet = vi.fn(async () => createApprovalRequest(status));
    const approvalsUpdate = vi.fn(async () => ({ ok: true as const }));
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-1' }));

    const executor = createExecutor({ approvalsGet, approvalsUpdate, sessionSendMessage });

    const res = await executor.execute('approval.request.decide' as any, {
      artifactId: 'a1',
      decision,
    });

    expect(res).toEqual(expected);
    expect(approvalsUpdate).not.toHaveBeenCalled();
    expect(sessionSendMessage).not.toHaveBeenCalled();
  });

  it.each([
    {
      actionId: 'identity.githubApps.manifestSetup.start',
      actionArgs: { owner: { kind: 'home' }, appName: 'Fixture App', githubOwner: { kind: 'account' } },
      rawResult: { authorizeUrl: 'https://github.example/fixture-manifest' },
    },
    {
      actionId: 'identity.githubApps.verifyInstallation',
      actionArgs: { owner: { kind: 'home' }, registrationId: 'registration-1',
        expectedRegistrationRevision: 1, expectedInstallationRevision: 0,
        githubInstallationId: '123', githubOrganizationId: '456' },
      rawResult: { authorizeUrl: 'https://github.example/fixture-verification', attemptId: 'attempt-1' },
    },
  ] as const)('refuses $actionId when its blocking live caller is gone', async ({ actionId, actionArgs, rawResult }) => {
    const request = createApprovalRequest('open', {
      actionId, actionArgs, createdBy: { surface: 'system' }, requestedSurface: 'ui',
      approval: { flow: 'blocking', result: 'required' },
    });
    if (request.v !== 2) throw new Error('expected V2 approval fixture');
    const { sessionId: _sessionId, target: _target, ...origin } = request.executionOriginV1;
    let storedRequest: ApprovalRequestV2 = {
      ...request, executionOriginV1: { ...origin, authority: 'present_user', surface: 'ui' },
    };
    const executor = createExecutor({
      approvalsGet: async () => storedRequest,
      approvalsUpdate: async ({ request: next }) => {
        if (next.v !== 2) throw new Error('expected V2 approval update');
        storedRequest = next;
        return { ok: true };
      },
      homeDomainAction: async () => rawResult,
    });

    await expect(executor.execute('approval.request.decide', {
      artifactId: 'a1', decision: 'approve',
    })).resolves.toMatchObject({ ok: false, effectAttempted: false, errorCode: 'approval_origin_unavailable',
      details: { reason: 'live_invocation_unavailable' } });
    expect(storedRequest.status).toBe('approved');
    expect(storedRequest.execution).toBeUndefined();
  });

  it('refuses to mint an invitation when its blocking live caller is gone', async () => {
    const invitation = {
      id: 'invitation-1',
      teamId: 'team-1',
      state: 'active' as const,
      role: 'member' as const,
      historyAccess: 'from_membership' as const,
      recipientEmailMask: null,
      expiresAt: 2,
      createdAt: 1,
      createdByAccountId: 'account-1',
      acceptedByAccountId: null,
      lastEmailDelivery: null,
    };
    const rawResult = {
      invitation,
      joinUrl: 'https://home.example/join/one-time-bearer',
    };
    const request = createApprovalRequest('open', {
      actionId: 'teams.invitations.create',
      actionArgs: {
        v: 1,
        teamId: 'team-1',
        role: 'member',
        historyAccess: 'from_membership',
        recipientEmail: null,
        requestKey: 'request-1',
      },
      // `createdBy` is descriptive Artifact provenance; the immutable
      // execution origin below is the present-user UI authority.
      createdBy: { surface: 'system' },
      requestedSurface: 'ui',
      approval: { flow: 'blocking', result: 'required' },
    });
    if (request.v !== 2) throw new Error('expected V2 approval fixture');
    const {
      sessionId: _fixtureSessionId,
      target: _fixtureTarget,
      ...originWithoutFixtureSession
    } = request.executionOriginV1;
    let storedRequest: ApprovalRequestV2 = {
      ...request,
      executionOriginV1: {
        ...originWithoutFixtureSession,
        authority: 'present_user',
        surface: 'ui',
      },
    };
    const approvalsGet = vi.fn(async () => storedRequest);
    const approvalsUpdate = vi.fn(async ({ request: next }: { request: ApprovalRequest }) => {
      if (next.v !== 2) throw new Error('expected V2 approval update');
      storedRequest = next;
      return { ok: true as const };
    });
    const homeDomainAction = vi.fn(async () => rawResult);
    const executor = createExecutor({ approvalsGet, approvalsUpdate, homeDomainAction });

    await expect(executor.execute('approval.request.decide', {
      artifactId: 'a1',
      decision: 'approve',
    })).resolves.toMatchObject({
      ok: false, effectAttempted: false, errorCode: 'approval_origin_unavailable',
      details: { reason: 'live_invocation_unavailable' },
    });

    // The Artifact cannot restore a lost live result recipient. Refuse before
    // minting rather than strand a bearer behind its redacted history.
    expect(storedRequest.status).toBe('approved');
    expect(storedRequest.execution).toBeUndefined();
    await expect(executor.replayApprovedApprovalRequest({ artifactId: 'a1', callerAuthority: 'present_user' })).resolves.toMatchObject({
      ok: false, effectAttempted: false, errorCode: 'approval_origin_unavailable',
    });
    expect(homeDomainAction).not.toHaveBeenCalled();
    expect(approvalsUpdate).toHaveBeenCalledOnce();
  });

  it.each([
    { status: 'approved', decision: 'reject' },
    { status: 'rejected', decision: 'approve' },
    { status: 'executed', decision: 'reject' },
    { status: 'failed', decision: 'reject' },
    { status: 'canceled', decision: 'approve' },
    { status: 'canceled', decision: 'reject' },
  ] as const)('rejects deciding a $status approval without mutating or executing', async ({ status, decision }) => {
    const approvalsGet = vi.fn(async () => createApprovalRequest(status));
    const approvalsUpdate = vi.fn(async () => ({ ok: true as const }));
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-1' }));

    const executor = createExecutor({ approvalsGet, approvalsUpdate, sessionSendMessage });

    const res = await executor.execute('approval.request.decide' as any, {
      artifactId: 'a1',
      decision,
    });

    expect(res).toEqual({ ok: false, errorCode: 'approval_not_open', error: 'approval_not_open' });
    expect(approvalsUpdate).not.toHaveBeenCalled();
    expect(sessionSendMessage).not.toHaveBeenCalled();
  });

  it('does not re-execute an approval on duplicate approve delivery', async () => {
    let storedRequest = createApprovalRequest('open');
    const approvalsGet = vi.fn(async () => storedRequest);
    const approvalsUpdate = vi.fn(async ({ request }: { request: ApprovalRequest }) => {
      storedRequest = request;
      return { ok: true as const };
    });
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-1' }));

    const executor = createExecutor({ approvalsGet, approvalsUpdate, sessionSendMessage });

    const first = await executor.execute('approval.request.decide' as any, {
      artifactId: 'a1',
      decision: 'approve',
    });
    const second = await executor.execute('approval.request.decide' as any, {
      artifactId: 'a1',
      decision: 'approve',
    });

    expect(first.ok).toBe(true);
    expect(second).toEqual({
      ok: true,
      result: {
        ok: true,
        status: 'executed',
        execution: expect.objectContaining({ ok: true }),
      },
    });
    expect(sessionSendMessage).toHaveBeenCalledTimes(1);
    // approved, executing, executed. The duplicate delivery reads the terminal
    // row and writes nothing.
    expect(approvalsUpdate).toHaveBeenCalledTimes(3);
  });

  // FINALIZATION-PLAN §3.2 activation proof: after the per-family `RUNTIME_ACTION_DISABLED_SURFACES`
  // flip, a dangerous AGENT-initiated runtime action now passes the enablement gate and REACHES the
  // surface-keyed approval floor (`AGENT_INITIATED_APPROVAL_REQUIRED_ACTION_IDS`, wired through the
  // real `isApprovalRequiredByActionsSettings`) — it is no longer short-circuited by `action_disabled`
  // (finding #31). User-initiated forms execute the runtime directly with no prompt.
  it('keeps approved template Apply unclaimed when its requester Home goes down during preparation', async () => {
    const actionId = 'deployments.templates.instantiate';
    const target = { kind: 'machine' as const, machineId: 'controller' };
    const input = getActionSpec(actionId).inputSchema.parse({ mode: 'apply', serverId: 'home',
      machineId: target.machineId, projectSourceId: 'source',
      templateRef: { sourceId: 'apps', itemId: 'postgresql', version: '1',
        ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
      environment: { kind: 'create', name: 'PostgreSQL', requestKey: 'create', protection: 'nonProduction',
        purpose: 'standard', deployerMode: 'managers', controllerMachineId: target.machineId },
      target: { kind: 'new', installationId: 'installation' }, destination: { kind: 'stored' },
      bindings: [], deploy: { requestKey: 'deploy' } });
    const requestId = 'template-apply';
    const envelope = { v: 1 as const, requestId, target, input };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-Home-root',
      binding: { accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'terminal', tokenEpoch: 0 },
        accountEncryptionMode: 'plain', serverIdentityId: 'stable-home', machineId: target.machineId,
        installationId: 'installation', actionId, requestId, target,
        deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(actionId, input),
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } });
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(71));
    const origin = buildApprovalExecutionOriginV1({ actionId, input, targetSessionId: null, context: {
      surface: 'cli', actionCaller: { kind: 'host' }, authority: 'account_automation', runtimeAccountId: 'owner',
      serverId: 'home', serverIdentityId: 'stable-home', actionRequestId: requestId,
      externalActionExecutionAuthorization: authorization, externalActionTarget: target, originalActionEnvelope: envelope,
      signExternalActionApprovalInput: proof => signExternalActionApprovalInputV1({ ...proof,
        authorizationToken: authorization.token, privateKey: keys.secretKey }),
    } });
    let stored = ApprovalRequestV2Schema.parse({ v: 2, status: 'approved', createdAtMs: 1, updatedAtMs: 2,
      createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId, actionArgs: input,
      summary: 'Apply PostgreSQL', approval: { flow: 'deferred', result: 'required' },
      decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2 }, executionOriginV1: origin });
    let homeAvailable = true;
    const homeFailure = createActionExecuteFailureError({ ok: false, errorCode: 'project_requester_home_unavailable',
      error: 'project_requester_home_unavailable',
      failureCause: { phase: 'requester.profile', errorClass: 'HttpStatusError', errorCode: null, httpStatus: 502 } });
    const deploymentTemplateInstantiate = vi.fn(async () => { throw new Error('Unexpected native effect'); });
    const executor = createExecutor({
      // The signed requester Home port and Artifact persistence share the interrupted Home.
      prepareApprovalExecutionAuthorization: async () => { homeAvailable = false; throw homeFailure; },
      approvalsGet: async () => { if (!homeAvailable) throw homeFailure; return stored; },
      approvalsUpdate: async ({ request, expectedStatus }) => {
        if (!homeAvailable) throw homeFailure;
        const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
        if (!transition.ok) return { ...transition, writeCommitted: false };
        stored = ApprovalRequestV2Schema.parse(request);
        return { ok: true };
      },
      deploymentTemplateInstantiate,
    });
    const result = await executor.replayApprovedApprovalRequest({ artifactId: 'template-approval', callerAuthority: 'present_user' });
    homeAvailable = true;
    expect(await executor.execute('approval.request.get', { artifactId: 'template-approval' }))
      .toMatchObject({ ok: true, result: { request: { status: 'approved' } } });
    expect(result).toMatchObject({ ok: false, errorCode: 'project_requester_home_unavailable', effectAttempted: false,
      failureCause: { phase: 'requester.profile', httpStatus: 502 } });
    expect(deploymentTemplateInstantiate).not.toHaveBeenCalled();
  });

  describe('§3.2 agent-approval activation (runtime families flipped on agent)', () => {
    // Runtime proposals use the same durable create/decide boundary as other Actions.
    const wireApprovalFloor = (
      runtimeActionExecute: ReturnType<typeof vi.fn>,
      approvalsCreate: ReturnType<typeof vi.fn>,
      decision: 'approve' | 'reject' = 'reject',
    ) => {
      let stored: ApprovalRequest | null = null;
      let artifactId = '';
      const executor = createExecutor({ runtimeActionExecute,
        approvalsCreate: async args => {
          stored = ApprovalRequestSchema.parse(args.request);
          const created = await approvalsCreate(args);
          artifactId = created.artifactId;
          return created;
        },
        approvalsGet: async () => stored,
        approvalsUpdate: async ({ request, expectedStatus }) => {
          if (!stored) throw new Error('Missing approval');
          const next = ApprovalRequestSchema.parse(request);
          const transition = decideApprovalRequestTransition(stored, next, { expectedStatus });
          if (!transition.ok) return transition;
          stored = next;
          return { ok: true };
        },
        readActionsSettings: () => defaultActionsSettings,
      });
      return { ...executor, decide: () => executor.execute('approval.request.decide', { artifactId, decision }) };
    };
    const capturedPageResult = {
      v: 1,
      kind: 'browserPageReference',
      contextId: 'context_1',
      sourceViewId: 'v1',
      sourceAdapterKind: 'localPreview',
      fidelity: 'previewProxy',
      capturedAtMs: 1,
      navigationGeneration: 0,
      lifecycleState: 'available',
      redactionLevel: 'none',
    } as const;
    const attachedContextResult = {
      v: 1,
      attachmentId: 'attachment_1',
      contextId: 'context_1',
      sourceViewId: 'v1',
      capturedNavigationGeneration: 0,
      currentNavigationGeneration: 0,
      state: 'available',
    } as const;

    it('routes an agent-initiated dangerous capture to the approval gate (not action_disabled)', async () => {
      const runtimeActionExecute = vi.fn(async () => ({ captured: true }));
      const approvalsCreate = vi.fn(async () => ({ artifactId: 'cap-1' }));
      const executor = wireApprovalFloor(runtimeActionExecute, approvalsCreate, 'reject');

      const res = await executor.execute(
        'browser.context.capturePage' as any,
        { browserSessionId: 'bs1', viewId: 'v1' },
        { surface: 'agent', defaultSessionId: 's1' },
      );

      expect(res).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
      expect(await executor.decide()).toMatchObject({ ok: true, result: { status: 'rejected' } });
      expect(approvalsCreate).toHaveBeenCalledTimes(1);
      expect(runtimeActionExecute).not.toHaveBeenCalled();
    });

    it('runs the runtime executor for an agent capture once approval is granted', async () => {
      const runtimeActionExecute = vi.fn(async () => capturedPageResult);
      const approvalsCreate = vi.fn(async () => ({ artifactId: 'cap-3' }));
      const executor = wireApprovalFloor(runtimeActionExecute, approvalsCreate, 'approve');

      const res = await executor.execute(
        'browser.context.capturePage' as any,
        { browserSessionId: 'bs1', viewId: 'v1' },
        { surface: 'agent', defaultSessionId: 's1' },
      );

      expect(res).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
      expect(runtimeActionExecute).not.toHaveBeenCalled();
      expect(await executor.decide()).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true, result: capturedPageResult } } });
      expect(approvalsCreate).toHaveBeenCalledTimes(1);
      expect(runtimeActionExecute).toHaveBeenCalledTimes(1);
    });

    it('executes the same capture user-initiated (ui) with no approval prompt', async () => {
      const runtimeActionExecute = vi.fn(async () => capturedPageResult);
      const approvalsCreate = vi.fn(async () => ({ artifactId: 'cap-2' }));
      const executor = wireApprovalFloor(runtimeActionExecute, approvalsCreate, 'reject');

      const res = await executor.execute(
        'browser.context.capturePage' as any,
        { browserSessionId: 'bs1', viewId: 'v1' },
        { surface: 'ui', defaultSessionId: 's1' },
      );

      expect(res).toEqual({ ok: true, result: capturedPageResult });
      expect(runtimeActionExecute).toHaveBeenCalledTimes(1);
      expect(approvalsCreate).not.toHaveBeenCalled();
    });

    it('routes agent-initiated browser context attach to approvals by default', async () => {
      const runtimeActionExecute = vi.fn(async () => ({ attached: true }));
      const approvalsCreate = vi.fn(async () => ({ artifactId: 'attach-1' }));
      const executor = wireApprovalFloor(runtimeActionExecute, approvalsCreate, 'reject');

      const res = await executor.execute(
        'browser.context.attachToComposer' as any,
        { browserSessionId: 'bs1', viewId: 'v1' },
        { surface: 'agent', defaultSessionId: 's1' },
      );

      expect(res).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
      expect(await executor.decide()).toMatchObject({ ok: true, result: { status: 'rejected' } });
      expect(approvalsCreate).toHaveBeenCalledTimes(1);
      expect(runtimeActionExecute).not.toHaveBeenCalled();
    });

    it('keeps user-initiated browser context attach unprompted', async () => {
      const runtimeActionExecute = vi.fn(async () => attachedContextResult);
      const approvalsCreate = vi.fn(async () => ({ artifactId: 'attach-2' }));
      const executor = wireApprovalFloor(runtimeActionExecute, approvalsCreate, 'reject');

      const res = await executor.execute(
        'browser.context.attachToComposer' as any,
        { browserSessionId: 'bs1', viewId: 'v1' },
        { surface: 'ui', defaultSessionId: 's1' },
      );

      expect(res).toEqual({
        ok: true,
        result: {
          ...attachedContextResult,
          requiresReconfirmBeforeSend: false,
        },
      });
      expect(runtimeActionExecute).toHaveBeenCalledTimes(1);
      expect(approvalsCreate).not.toHaveBeenCalled();
    });

    it('still fail-closes an unsurfaced runtime action on agent (devices.simulator.input.orientation)', async () => {
      const runtimeActionExecute = vi.fn(async () => ({ ok: true }));
      const approvalsCreate = vi.fn(async () => ({ artifactId: 'd-1' }));
      const executor = wireApprovalFloor(runtimeActionExecute, approvalsCreate, 'reject');

      const res = await executor.execute(
        'devices.simulator.input.orientation' as any,
        { type: 'simulator.input.orientation', orientation: 'landscapeLeft' },
        { surface: 'agent', defaultSessionId: 's1' },
      );

      // Statically-unbacked (no producer) → UNSURFACED on every surface; the approval gate is never
      // reached. (The browser-diagnostics interaction verbs are now executor-backed and surfaced.)
      expect(res).toEqual(expect.objectContaining({
        ok: false,
        errorCode: 'action_disabled',
        error: 'action_disabled',
        details: expect.objectContaining({
          actionId: 'devices.simulator.input.orientation',
          surface: 'agent',
          reason: 'unsupported_surface',
        }),
      }));
      expect(approvalsCreate).not.toHaveBeenCalled();
      expect(runtimeActionExecute).not.toHaveBeenCalled();
    });
  });
});


it.each([
  { decision: 'reject', status: 'open', flow: 'blocking' },
  { decision: 'cancel', status: 'open', flow: 'blocking' },
  { decision: 'reject', status: 'open', flow: 'deferred' },
  { decision: 'cancel', status: 'open', flow: 'deferred' },
  { decision: 'cancel', status: 'approved', flow: 'deferred' },
] as const)('F2 automation $decision on $status person-required $flow follows withdrawal rules', async ({ decision, status, flow }) => {
  const managedStart = { homeId: 'home', managedId: 'guest', expectedRevision: 1, intent: 'start', when: 'now' };
  const proposal = ApprovalRequestV2Schema.parse(createApprovalRequest(status, {
    ...(flow === 'blocking' ? { actionId: 'machines.managed.power.set',
      actionArgs: managedStart,
      createdBy: { surface: 'cli' }, requestedSurface: 'cli' } : {}),
    approval: { flow, result: 'required' },
  }));
  const { sessionId: _session, ...machineOrigin } = proposal.executionOriginV1;
  let stored = ApprovalRequestV2Schema.parse({ ...proposal, deciderRequirement: 'person',
    executionOriginV1: flow === 'blocking' ? { ...machineOrigin, accountId: 'owner',
      requestId: deriveManagedStartApprovalRequestIdV1(managedStart), target: { kind: 'machine', machineId: 'machine-1' } }
      : { ...proposal.executionOriginV1, accountId: 'owner' },
  });
  const executor = createExecutor({ approvalsGet: async () => stored,
    approvalsUpdate: async ({ request, expectedStatus }) => {
      const next = ApprovalRequestV2Schema.parse(request);
      const transition = decideApprovalRequestTransition(stored, next, { expectedStatus });
      if (!transition.ok) return transition;
      stored = next;
      return { ok: true };
    },
  });
  const result = await executor.execute('approval.request.decide', { artifactId: 'person-withdrawal', decision },
    { surface: 'rpc', authority: 'account_automation', actionCaller: { kind: 'host' }, runtimeAccountId: 'owner' });
  const expectedStatus = status === 'approved' ? 'failed' : decision === 'reject' ? 'rejected' : 'canceled';
  expect(result).toMatchObject({ ok: true, result: { status: expectedStatus } });
  expect(stored).toMatchObject({ status: expectedStatus, deciderRequirement: 'person' });
  if (status === 'approved') expect(stored.execution).toMatchObject({ errorCode: 'approval_canceled', effectAttempted: false });
});


describe('approval HTTP round-trip and CAS arbitration contracts', () => {
  it('executes open -> approved -> executing -> executed with a single approvalsGet call', async () => {
    let stored = createApprovalRequest('open');
    const approvalsGet = vi.fn(async () => structuredClone(stored));
    const approvalsUpdate = vi.fn(async ({ request, expectedStatus }: { request: ApprovalRequest; expectedStatus?: ApprovalRequest['status'] }) => {
      const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
      if (!transition.ok) return transition;
      stored = ApprovalRequestV2Schema.parse(request);
      return { ok: true as const };
    });
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-single-get' }));
    const executor = createExecutor({ approvalsGet, approvalsUpdate, sessionSendMessage });

    const res = await executor.execute('approval.request.decide', {
      artifactId: 'a1',
      decision: 'approve',
    });

    expect(res).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
    expect(approvalsGet).toHaveBeenCalledTimes(1);
    expect(approvalsUpdate).toHaveBeenCalledTimes(3);
    expect(sessionSendMessage).toHaveBeenCalledTimes(1);
  });

  it('replays an approved request with a single approvalsGet call', async () => {
    let stored = createApprovalRequest('approved');
    const approvalsGet = vi.fn(async () => structuredClone(stored));
    const approvalsUpdate = vi.fn(async ({ request, expectedStatus }: { request: ApprovalRequest; expectedStatus?: ApprovalRequest['status'] }) => {
      const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
      if (!transition.ok) return transition;
      stored = ApprovalRequestV2Schema.parse(request);
      return { ok: true as const };
    });
    const sessionSendMessage = vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-replay-get' }));
    const executor = createExecutor({ approvalsGet, approvalsUpdate, sessionSendMessage });

    const res = await executor.replayApprovedApprovalRequest({ artifactId: 'a1' });

    expect(res).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
    expect(approvalsGet).toHaveBeenCalledTimes(1);
    expect(approvalsUpdate).toHaveBeenCalledTimes(2);
    expect(sessionSendMessage).toHaveBeenCalledTimes(1);
  });

  it('returns a forwarded Archive result to the asking Session through its Account', async () => {
    const artifactId = 'guest-archive';
    const actionId = 'session.archive';
    const context: ActionExecutorContext = {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      runtimeAccountId: 'guest', serverId: 'home', serverIdentityId: 'srv_home',
    };
    const actionArgs = { sessionId: 'archive-target' };
    let stored = ApprovalRequestV2Schema.parse({
      v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'agent' },
      summary: 'Archive a Session', actionId, actionArgs, approval: { flow: 'deferred', result: 'none' },
      executionOriginV1: buildApprovalExecutionOriginV1({ actionId, input: actionArgs,
        context: { ...context, surface: 'agent', authority: 'account_automation', actionRequestId: 'guest-archive-request',
          actionCaller: { kind: 'session', sessionId: 'asking-session', starterDepth: 0, turnDepth: 0 } },
        targetSessionId: actionArgs.sessionId }),
    });
    const deliveries: Array<{ sessionId: string; localId?: string }> = [];
    const executor = createExecutor({
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
      approvalRequestApprovedReplay: async () => {
        const execution = { executedAtMs: 2, ok: true as const,
          result: { success: true, sessionId: actionArgs.sessionId, archivedAt: 2 } };
        stored = ApprovalRequestV2Schema.parse({ ...stored, status: 'executed', updatedAtMs: 2,
          decision: { kind: 'approve', decidedAtMs: 2 }, execution });
        return { ok: true, result: { status: 'executed', execution } };
      },
      sessionSendMessage: async ({ context: sender, sessionId, localId }) => {
        expect(sender.runtimeAccountId).toBe('guest');
        deliveries.push({ sessionId, ...(localId ? { localId } : {}) });
        return { status: 'accepted', localId };
      },
    });
    const decide = () => executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, context);
    expect(await decide()).toMatchObject({ ok: true, result: { status: 'executed',
      execution: { ok: true }, delivery: { status: 'accepted', localId: 'approval-result:guest-archive' } } });
    expect(await decide()).toMatchObject({ ok: true, result: { status: 'executed', delivery: { status: 'accepted' } } });
    expect(deliveries).toEqual([{ sessionId: 'asking-session', localId: 'approval-result:guest-archive' }]);
  });

  it('skips trailing approvalsGet in settleApprovalExecutionPublication when replay acknowledgement carries terminal execution and non-retryable delivery, while preserving origin checks and incomplete/retryable fallbacks', async () => {
    const createDeferredSessionApproval = (overrides: Record<string, unknown> = {}) => ApprovalRequestV2Schema.parse({
      ...createApprovalRequest('open', { requestedSurface: 'agent' }),
      approval: { flow: 'deferred', result: 'required' },
      executionOriginV1: {
        v: 1,
        authority: 'account_automation',
        surface: 'agent',
        caller: { kind: 'session', sessionId: 's1', starterDepth: 0, turnDepth: 0 },
        serverId: 'home-1',
        serverIdentityId: 'srv-1',
        accountId: 'account-1',
        sessionId: 's1',
        requesterSessionMachineId: 'machine-1',
        target: { kind: 'session', sessionId: 's1' },
        actionId: 'session.message.send',
        requestId: 'req-settle-1',
        ...overrides,
      },
    });

    // Case 1: Complete terminal replay acknowledgement with non-retryable delivery -> 0 trailing approvalsGet calls.
    {
      let stored = createDeferredSessionApproval();
      const approvalsGet = vi.fn(async () => structuredClone(stored));
      const approvalsUpdate = vi.fn(async ({ request, expectedStatus }: { request: ApprovalRequest; expectedStatus?: ApprovalRequest['status'] }) => {
        const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
        if (!transition.ok) return transition;
        stored = ApprovalRequestV2Schema.parse(request);
        return { ok: true as const };
      });
      const executor = createExecutor({
        approvalsGet,
        approvalsUpdate,
        approvalRequestApprovedReplay: vi.fn(async () => ({
          ok: true as const,
          result: {
            ok: true,
            status: 'executed',
            execution: { executedAtMs: 10, ok: true, effectAttempted: true, result: { status: 'accepted' } },
            delivery: { status: 'accepted', localId: 'approval-result:a1' },
          },
        })),
      });
      const res = await executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' }, {
        surface: 'ui',
        authority: 'present_user',
        serverId: 'home-1',
        serverIdentityId: 'srv-1',
        runtimeAccountId: 'account-1',
      });
      expect(res).toMatchObject({
        ok: true,
        result: { status: 'executed', delivery: { status: 'accepted', localId: 'approval-result:a1' } },
      });
      expect(approvalsGet).toHaveBeenCalledTimes(1);
    }

    // Case 2: Foreign Account / Home must still be refused even when replayAcknowledgement is complete.
    {
      let stored = createDeferredSessionApproval();
      const approvalsGet = vi.fn(async () => structuredClone(stored));
      const approvalsUpdate = vi.fn(async ({ request, expectedStatus }: { request: ApprovalRequest; expectedStatus?: ApprovalRequest['status'] }) => {
        const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
        if (!transition.ok) return transition;
        stored = ApprovalRequestV2Schema.parse(request);
        return { ok: true as const };
      });
      const executor = createExecutor({
        approvalsGet,
        approvalsUpdate,
        approvalRequestApprovedReplay: vi.fn(async () => ({
          ok: true as const,
          result: {
            ok: true,
            status: 'executed',
            execution: { executedAtMs: 10, ok: true, effectAttempted: true },
            delivery: { status: 'accepted', localId: 'approval-result:a1' },
          },
        })),
      });
      const res = await executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' }, {
        surface: 'ui',
        authority: 'present_user',
        serverId: 'home-1',
        serverIdentityId: 'srv-1',
        runtimeAccountId: 'foreign-account',
      });
      expect(res).toMatchObject({ ok: false, errorCode: 'approval_context_unavailable' });
      expect(approvalsGet).toHaveBeenCalledTimes(1);
    }

    // Case 3: Incomplete acknowledgement (missing delivery) still triggers trailing approvalsGet to settle delivery.
    {
      let stored = createDeferredSessionApproval();
      const approvalsGet = vi.fn(async () => structuredClone(stored));
      const approvalsUpdate = vi.fn(async ({ request, expectedStatus }: { request: ApprovalRequest; expectedStatus?: ApprovalRequest['status'] }) => {
        const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
        if (!transition.ok) return transition;
        stored = ApprovalRequestV2Schema.parse(request);
        return { ok: true as const };
      });
      const approvalRequestOutcomePublication = vi.fn(async () => ({
        ok: true as const,
        result: { delivery: { status: 'accepted', localId: 'approval-result:a1' } },
      }));
      const executor = createExecutor({
        approvalsGet,
        approvalsUpdate,
        approvalRequestOutcomePublication,
        approvalRequestApprovedReplay: vi.fn(async () => {
          const executedAtMs = Math.max(stored.updatedAtMs, 10);
          stored = ApprovalRequestV2Schema.parse({
            ...stored,
            status: 'executed',
            updatedAtMs: executedAtMs,
            decision: { kind: 'approve', decidedAtMs: executedAtMs, authority: 'present_user' },
            execution: { executedAtMs, ok: true, effectAttempted: true, result: { status: 'accepted' } },
          });
          return {
            ok: true as const,
            result: {
              ok: true,
              status: 'executed',
              execution: { executedAtMs, ok: true, effectAttempted: true, result: { status: 'accepted' } },
            },
          };
        }),
      });
      const res = await executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' }, {
        surface: 'ui',
        authority: 'present_user',
        serverId: 'home-1',
        serverIdentityId: 'srv-1',
        runtimeAccountId: 'account-1',
      });
      expect(res, JSON.stringify(res)).toMatchObject({ ok: true, result: { delivery: { status: 'accepted', localId: 'approval-result:a1' } } });
      expect(approvalsGet).toHaveBeenCalledTimes(2);
      expect(approvalRequestOutcomePublication).toHaveBeenCalledTimes(1);
    }

    // Case 4: Retryable delivery acknowledgement still falls through to trailing approvalsGet + delivery retry.
    {
      let stored = createDeferredSessionApproval();
      const retryableDelivery = {
        status: 'rejected' as const,
        code: 'session_input_target_unavailable' as const,
        failureCause: {
          errorClass: 'Error',
          errorCode: 'server_unreachable',
          httpStatus: null,
          phase: 'approval.result.delivery' as const,
        },
      };
      const approvalsGet = vi.fn(async () => structuredClone(stored));
      const approvalsUpdate = vi.fn(async ({ request, expectedStatus }: { request: ApprovalRequest; expectedStatus?: ApprovalRequest['status'] }) => {
        const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
        if (!transition.ok) return transition;
        stored = ApprovalRequestV2Schema.parse(request);
        return { ok: true as const };
      });
      const approvalRequestOutcomePublication = vi.fn(async () => ({
        ok: true as const,
        result: { delivery: { status: 'accepted', localId: 'approval-result:a1' } },
      }));
      const executor = createExecutor({
        approvalsGet,
        approvalsUpdate,
        approvalRequestOutcomePublication,
        approvalRequestApprovedReplay: vi.fn(async () => {
          const executedAtMs = Math.max(stored.updatedAtMs, 10);
          stored = ApprovalRequestV2Schema.parse({
            ...stored,
            status: 'executed',
            updatedAtMs: executedAtMs,
            decision: { kind: 'approve', decidedAtMs: executedAtMs, authority: 'present_user' },
            execution: { executedAtMs, ok: true, effectAttempted: true, result: { status: 'accepted' } },
            delivery: retryableDelivery,
          });
          return {
            ok: true as const,
            result: {
              ok: true,
              status: 'executed',
              execution: { executedAtMs, ok: true, effectAttempted: true, result: { status: 'accepted' } },
              delivery: retryableDelivery,
            },
          };
        }),
      });
      const res = await executor.execute('approval.request.decide', { artifactId: 'a1', decision: 'approve' }, {
        surface: 'ui',
        authority: 'present_user',
        serverId: 'home-1',
        serverIdentityId: 'srv-1',
        runtimeAccountId: 'account-1',
      });
      expect(res).toMatchObject({ ok: true, result: { delivery: { status: 'accepted', localId: 'approval-result:a1' } } });
      expect(approvalsGet).toHaveBeenCalledTimes(2);
      expect(approvalRequestOutcomePublication).toHaveBeenCalledTimes(1);
    }
  });
});

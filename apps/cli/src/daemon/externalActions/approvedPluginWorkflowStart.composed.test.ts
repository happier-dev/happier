import { expect, it } from 'vitest';

import { accountSettingsParse, TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol';
import { resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { createActionExecutor, createWorkflowAccountRunActionOwner, createWorkflowActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from '@happier-dev/protocol/actions';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { createBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { bindPresentUserActionConfirmationV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { openWorkflowAcceptedSnapshotStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows';
import type { WorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { WORKFLOW_TRIGGER_LIST_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { StoredApprovalRequestSchema, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';

import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';

import { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID, SOCIAL_POSTS_PAGE, SOCIAL_PURPOSE } from '../../../../../packages/plugins/social/src/actionIds';
import { scheduledPosts } from '../../../../../packages/plugins/social/src/postRecords';
import { updateInput, updateScheduled } from '../../../../../packages/plugins/social/src/scheduled';

import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { createProductionPluginInvocationServiceOwners } from '@/plugins/runtime/invocation/services/production';
import { createCommittedContributedActionDefinitionLister } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import { createDeferred } from '@/testkit/async/deferred';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';

import { createSessionMembershipReadFixture } from '../../../../../packages/protocol/src/sessions/read/sessionReadBatchV1.testkit';

import { createDaemonExternalActionContributedApprovalReplay, createDaemonExternalActionContributedInvoker } from './createDaemonExternalActionContributedInvoker';
import { createExternalActionRuntime } from './externalActionRuntime.testkit';

const owner = 'account-1';
const runId = '1283b2cc-47fb-4324-b19a-3053514b5002';
const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, blocks: [{ kind: 'action', id: 'call', actionId: 'webhooks.call',
    input: { url: { kind: 'literal', value: 'https://hooks.example.test/run' }, body: { kind: 'literal', value: null } } }] });

/** Runs a plugin Action whose own code starts a Workflow, and opens what the Run was accepted with. */
async function acceptPluginWorkflowStart(surface: 'agent' | 'ui', start: (executor: ReturnType<typeof createActionExecutor>) => Promise<unknown>,
    forSession = false) {
    let acceptedEnvelope: string | undefined;
    const runs = createWorkflowAccountRunActionOwner({
        resolveAccountId: async () => owner,
        resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        normalizeAbsolutePath: path => path.startsWith('/') ? path : null,
        randomBytes: () => { throw new Error('A plain Account needs no key material'); },
        definitions: { get: async () => { throw new Error('The Workflow is inline'); } },
        prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-local', directory: '/repo', checkoutRootPath: '/repo' } } }),
        resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
            readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) } }),
        // Only Home's Run storage is a stand-in.
        storage: { async execute(operation) {
            if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
            if (operation.operation !== 'admit') throw new Error('Unexpected Run storage operation');
            acceptedEnvelope = String(operation.acceptedEnvelope);
            return { kind: 'created', run: { id: runId, sourceArtifactId: null, ownerAccountId: owner, visibleTeamId: null, origin: { kind: 'direct' },
                state: 'queued', revision: 0, machineId: 'machine-local', workflowCustodyState: 'pending', originDeliveryAckRevision: null, finishedAt: null,
                attentionSeenFailureAt: null, failureUnseen: false, invocationAttentionRequired: false, attentionRequired: false,
                availability: { pause: true, resumeBoundary: false, restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
                createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' } };
        } },
    });
    const workflows = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs });
    const services = createProductionPluginInvocationServiceOwners({
        invokeContributedAction: async () => { throw new Error('Unexpected contributed child'); },
        actionExecutor: createActionExecutor({ ...createUnavailableActionTransportDeps(), actionAutomations: createEmptyActionAutomationPort(owner),
            // The Session's folder comes from its host.
            workflowAction: async args => await workflows({ ...args, context: { ...args.context,
                workflowStartProject: { machineId: 'machine-local', directory: '/repo' } } }) }),
    });
    const runtime = createExternalActionRuntime('global', 'acme.external', async context => {
        await context.services.actions.execute('workflow.run.start', { runId, source: { kind: 'inline', definition } });
    }, undefined, undefined, undefined, services, 'writesRemote', undefined,
        // As Design's own page: the person's press is the yes.
        { surfaces: [surface], ...(surface === 'ui' ? { placementBindings: [], confirmationWhen: { presentUserUi: false } } : {}),
            ...(forSession ? { sessionTarget: { field: 'sessionId', cardinality: 'one' as const }, inputSchema: { type: 'object', additionalProperties: false,
                properties: { sessionId: { type: 'string' } }, required: ['sessionId'] } } : {}) });
    const acquireRuntimeRegistryLease = async (): Promise<PluginRuntimeRegistryLease> => ({
        registry: runtime, source: 'ephemeral', durableRevision: -1, release: async () => {},
    });
    let stored: TargetActionApprovalRequestV1 | null = null;
    const read = async () => stored;
    const executor = createActionExecutor({
        actionAutomations: createEmptyActionAutomationPort(owner),
        invokeContributedAction: createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease,
            requestCurrentIntent: createTargetActionCurrentIntentAdapter({ create: async request => { stored = request; return { artifactId: 'panel-start' }; }, read }) }),
        ...(forSession ? {
            listContributedActionDefinitions: createCommittedContributedActionDefinitionLister({
                tryAcquireRuntimeRegistryLease: () => ({ registry: runtime, source: 'ephemeral', durableRevision: -1, release: async () => {} }) }),
            resolveSessionReference: async ({ sessionId }) => ({ kind: 'unique', address: { serverId: 'server-external', sessionId: sessionId! } }),
            sessionRead: async ({ sessionIds }) => createSessionMembershipReadFixture(sessionIds),
        } : {}),
        approvalsGet: read,
        targetActionApprovalReplay: createDaemonExternalActionContributedApprovalReplay({
            credentials: { token: 'fixture', encryption: null }, acquireRuntimeRegistryLease, isApprovalExecutionOriginCurrent: async () => true,
            targetActionApprovals: { targetActionApprovalsGet: read, targetActionApprovalsUpdate: async ({ request }) => {
                stored = TargetActionApprovalRequestV1Schema.parse(request);
                return { ok: true };
            } },
        }),
    });
    try {
        const settled = await start(executor);
        if (!acceptedEnvelope) throw new Error(JSON.stringify({ settled, stored }));
    } finally {
        await runtime.dispose();
        await services.dispose();
    }
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain', envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope),
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: owner, runId } });
    if (opened.kind !== 'available') throw new Error('accepted_snapshot_unavailable');
    return opened.content;
}

/** An Agent asks for a plugin Action that starts a Workflow; `decider` answers the Action's question. */
async function startThroughApprovedPluginAction(decider: Readonly<{ accountId: string; authority: 'present_user' | 'account_automation' }>) {
    return acceptPluginWorkflowStart('agent', async executor => {
        const asked = await executor.execute('action.invoke', { action: { pluginId: 'acme.external', localId: 'inspect' }, input: {} }, {
            surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'session', sessionId: 'asking-session', starterDepth: 0, turnDepth: 0 },
            serverId: 'server-external', serverIdentityId: 'srv_home', runtimeAccountId: owner, executionRunTargetMachineId: 'machine-local',
            callerPermissionMode: 'default',
        });
        expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'panel-start' } });
        const decided = await executor.execute('approval.request.decide', { artifactId: 'panel-start', decision: 'approve' },
            { surface: 'ui', authority: decider.authority, actionCaller: { kind: 'host' }, runtimeAccountId: decider.accountId });
        return decided;
    });
}

/** The App sends the Action that ran from a plugin page to the person's own computer; `caller` is what it says about it. */
async function startFromPluginPage(caller: Readonly<{ startedBy?: 'user' }>, sessionId?: string) {
    const target = { kind: 'machine' as const, machineId: 'machine-local' };
    return acceptPluginWorkflowStart('ui', async executor => await executor.execute('action.invoke',
        { action: { pluginId: 'acme.external', localId: 'inspect' }, input: sessionId ? { sessionId } : {} }, {
            surface: 'ui', authority: 'account_automation', actionCaller: { kind: 'plugin', pluginId: 'acme.external', contributionLocalId: 'page',
                sourceCustody: { kind: 'development', registeredRootId: 'panel' }, ...caller },
            mountedHostedUiAction: true,
            serverId: 'server-external', serverIdentityId: 'srv_home', runtimeAccountId: owner, executionRunTargetMachineId: 'machine-local',
            externalActionTarget: target, actionRequestId: 'page-press', callerPermissionMode: 'default', signExternalActionApprovalInput: () => 'home-signature',
            // Home verified this request for the person.
            externalActionExecutionAuthorization: { v: 1, token: 'home-receipt', binding: {
                actionId: 'action.invoke', requestId: 'page-press', accountId: owner, custodianAccountId: owner,
                authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: 'srv_home', machineId: 'machine-local', installationId: 'installed',
                accountEncryptionMode: 'plain', admittedMachineRole: 'manage', requestEnvelopeDigest: 'a'.repeat(43), target,
            }, requesterAccountProjection: { accountId: owner, accountEncryptionMode: 'plain', isCurrent: async () => true } as never },
        }), sessionId !== undefined);
}

/** A step of a triggered Run calls a plugin Action, whose own code calls a webhook. */
async function callWebhookFromPluginInStep(accepted: Pick<WorkflowAcceptedSnapshotV1, 'source' | 'origin'>) {
    const called: unknown[] = [];
    let nested: unknown;
    const services = createProductionPluginInvocationServiceOwners({
        invokeContributedAction: async () => { throw new Error('Unexpected contributed child'); },
        // Only the outgoing request is a stand-in.
        actionExecutor: createActionExecutor({ ...createUnavailableActionTransportDeps(),
            webhookCall: async input => { called.push(input); return { status: 200, body: '' }; } }),
    });
    const runtime = createExternalActionRuntime('global', 'acme.external', async context => {
        nested = await context.services.actions.execute('webhooks.call', { url: 'https://hooks.example.test/run', body: null })
            .catch((error: unknown) => error);
    }, undefined, undefined, undefined, services, 'safe', undefined, { surfaces: ['agent'] });
    try {
        const step = buildWorkflowActionContext({ runId, sourceKey: '$root', source: accepted.source, ...(accepted.origin ? { origin: accepted.origin } : {}),
            authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' }, automationId: 'nightly',
            automationCause: AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId: 'every-night', triggerRevision: 1,
                occurrenceKey: 'A'.repeat(43), occurredAt: 1, evidence: { scheduledFor: 1 } }) });
        const executor = createActionExecutor({ invokeContributedAction: createDaemonExternalActionContributedInvoker({
            acquireRuntimeRegistryLease: async () => ({ registry: runtime, source: 'ephemeral', durableRevision: -1, release: async () => {} }) }) });
        const ran = await executor.execute('action.invoke', { action: { pluginId: 'acme.external', localId: 'inspect' }, input: {} }, { ...step,
            actionRequestId: `${runId}/step/0`, serverId: 'server-external', serverIdentityId: 'srv_home', runtimeAccountId: owner, executionRunTargetMachineId: 'machine-local' });
        expect(ran, JSON.stringify(ran)).toMatchObject({ ok: true });
    } finally {
        await runtime.dispose();
        await services.dispose();
    }
    return { called: called.length, nested };
}

function asks(accepted: WorkflowAcceptedSnapshotV1, step: 'webhook' | 'pluginSavesDocument' | 'pluginQuestion', ask = false): boolean {
    const run = buildWorkflowActionContext({ runId, source: accepted.source, sourceKey: '$root', authorization: accepted.authorization,
        ...(accepted.origin ? { origin: accepted.origin } : {}) });
    const context: ActionExecutorContext = step === 'pluginSavesDocument'
        ? { ...run, surface: 'plugin', actionCaller: { kind: 'plugin', pluginId: 'acme.external', initiatingCaller: run.actionCaller } as never } : run;
    const action = step === 'webhook' ? 'webhooks.call' as const : step === 'pluginSavesDocument' ? 'artifact.create' as const : 'action.invoke' as const;
    const profileActionId = 'acme.external/actions/save' as const;
    return resolveActionApprovalRouting({ actionId: action, spec: getActionSpec(action), input: {}, context,
        ...(step === 'pluginQuestion' ? { profileActionId, defaultConfirmation: true, defaultUiConfirmation: true } : {}),
        settings: normalizeActionsSettingsV1({ v: 1, actions: ask
            ? { [step === 'pluginQuestion' ? profileActionId : action]: { approvalRequiredSurfaces: ['agent', 'plugin'] } } : {} }),
    }).required;
}

it('counts the owner\'s yes to the plugin Action an Agent asked for as their own start', async () => {
    const accepted = await startThroughApprovedPluginAction({ accountId: owner, authority: 'present_user' });
    expect({ webhook: asks(accepted, 'webhook'), document: asks(accepted, 'pluginSavesDocument'), question: asks(accepted, 'pluginQuestion') })
        .toEqual({ webhook: false, document: false, question: false });
    // The same yes doesn't cover steps that another person saved.
    const saved = { kind: 'saved', definitionId: 'shared', revision: 1, savedBy: { accountId: 'somebody-else' } };
    expect(asks({ ...accepted, source: saved } as unknown as WorkflowAcceptedSnapshotV1, 'webhook')).toBe(true);
    // An Ask the person chose for the Action still asks.
    expect({ webhook: asks(accepted, 'webhook', true), question: asks(accepted, 'pluginQuestion', true) }).toEqual({ webhook: true, question: true });
});

it.each([
    { answered: 'another person in the shared Session', accountId: 'guest', authority: 'present_user' as const },
    { answered: 'an Agent', accountId: owner, authority: 'account_automation' as const },
])('keeps asking in the Run when $answered said yes', async decider => {
    const accepted = await startThroughApprovedPluginAction(decider);
    expect({ webhook: asks(accepted, 'webhook'), document: asks(accepted, 'pluginSavesDocument'), question: asks(accepted, 'pluginQuestion') })
        .toEqual({ webhook: true, document: true, question: true });
});

it.each([
    { step: 'own version', author: owner, called: 1 },
    { step: 'own version, trigger set to Ask', author: owner, triggerAsks: true as const, called: 0 },
    { step: 'a colleague\'s version', author: 'colleague', called: 0 },
])('lets a plugin in a triggered step do what asks by default only where the step is the owner\'s: $step', async row => {
    const result = await callWebhookFromPluginInStep({
        source: { kind: 'automation', automationId: 'nightly', definitionId: 'bd7ee83d-32c2-4eb1-9d35-efcf5212ef98',
            revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: { kind: 'person', accountId: row.author } },
        origin: { kind: 'direct', ...(row.triggerAsks ? { triggerAsks: row.triggerAsks } : {}),
            authenticatedStarterV1: { requestRef: 'start', requester: { serverId: 'srv_home', accountId: owner } } } });
    expect(result.called, String(result.nested)).toBe(row.called);
});

it.each(['no Session', 'a Session'])('counts the person\'s press on a plugin page for %s as their own start of the Workflow it starts', async pressedFor => {
    const accepted = await startFromPluginPage({ startedBy: 'user' }, pressedFor === 'a Session' ? 'session-1' : undefined);
    // For one Session the executor names the press itself as the request behind the Run.
    expect(accepted.origin?.actionRequestAttributionV1?.persona.sessionId).toBe(pressedFor === 'a Session' ? 'session-1' : undefined);
    expect({ webhook: asks(accepted, 'webhook'), document: asks(accepted, 'pluginSavesDocument'), question: asks(accepted, 'pluginQuestion') })
        .toEqual({ webhook: false, document: false, question: false });
    // Steps that another person saved, and an Ask the person chose, still ask.
    const saved = { kind: 'saved', definitionId: 'shared', revision: 1, savedBy: { accountId: 'somebody-else' } };
    expect(asks({ ...accepted, source: saved } as unknown as WorkflowAcceptedSnapshotV1, 'webhook')).toBe(true);
    expect({ webhook: asks(accepted, 'webhook', true), document: asks(accepted, 'pluginSavesDocument', true), question: asks(accepted, 'pluginQuestion', true) })
        .toEqual({ webhook: true, document: true, question: true });
});

it.each(['no Session', 'a Session'])('keeps asking in the Run when the plugin page started it for %s without a press', async startedFor => {
    const accepted = await startFromPluginPage({}, startedFor === 'a Session' ? 'session-1' : undefined);
    expect({ webhook: asks(accepted, 'webhook'), document: asks(accepted, 'pluginSavesDocument'), question: asks(accepted, 'pluginQuestion') })
        .toEqual({ webhook: true, document: true, question: true });
});

it.each([
    { childAction: WORKFLOW_TRIGGER_UPDATE_ACTION_ID, decision: 'approve' },
    { childAction: WORKFLOW_TRIGGER_UPDATE_ACTION_ID, decision: 'reject' },
    { childAction: WORKFLOW_TRIGGER_UPDATE_ACTION_ID, decision: null },
    { childAction: 'machines.roles.set', decision: 'reject' },
    { childAction: 'machines.roles.set', decision: null },
] as const)('uses the saved Ask ($decision) for $childAction on a confirmed mounted page press', async ({ childAction, decision }) => {
    const ask = decision !== null;
    const isPost = childAction === WORKFLOW_TRIGGER_UPDATE_ACTION_ID;
    const pluginId = isPost ? SOCIAL_PLUGIN_ID : 'acme.machine-roles';
    const target = { kind: 'machine' as const, machineId: 'machine-local' };
    const previousSlot = Date.UTC(2035, 0, 1, 14, 40);
    const nextSlot = Date.UTC(2035, 0, 1, 15, 40);
    const account = { service: { pluginId: SOCIAL_PLUGIN_ID, localId: 'x' }, accountId: 'alice' };
    const postInput = { scheduledPostId: 'post', expectedRevision: 1, scheduledAt: nextSlot, account };
    const press = { action: { pluginId, localId: isPost ? SOCIAL_ACTIONS.scheduledUpdate : 'edit' }, input: isPost ? postInput : {} };
    const rawSettings = { actionsSettingsV1: { v: 1, actions: ask ? { [childAction]: { approvalRequiredSurfaces: ['plugin'] } } : {} } };
    const context: ActionExecutorContext = {
        surface: 'ui', authority: 'account_automation', mountedHostedUiAction: true,
        actionCaller: { kind: 'plugin', pluginId, contributionLocalId: isPost ? SOCIAL_POSTS_PAGE : 'roles', startedBy: 'user',
            sourceCustody: { kind: 'development', registeredRootId: 'panel' } },
        serverId: 'server-external', serverIdentityId: 'srv_home', runtimeAccountId: owner,
        executionRunTargetMachineId: target.machineId, externalActionTarget: target, actionRequestId: 'page-press',
        signExternalActionApprovalInput: () => 'a'.repeat(86),
    };
    const { presentUserConfirmation } = bindPresentUserActionConfirmationV1('action.invoke', press, {
        ...context, actionCaller: { kind: 'host' }, authority: 'present_user',
    });
    expect(presentUserConfirmation).toBeDefined();
    const signed: ActionExecutorContext = { ...context, presentUserConfirmation,
        externalActionExecutionAuthorization: { v: 1, token: 'home-receipt', binding: {
            actionId: 'action.invoke', requestId: 'page-press', accountId: owner, custodianAccountId: owner,
            authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: 'srv_home',
            machineId: target.machineId, installationId: 'installed', accountEncryptionMode: 'plain',
            admittedMachineRole: 'manage', requestEnvelopeDigest: 'a'.repeat(43), target,
        } },
    };

    const { collection } = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: SOCIAL_PLUGIN_ID });
    await collection.put({ id: postInput.scheduledPostId, account, parts: [{ text: 'A scheduled post' }],
        scheduledAt: previousSlot, automationId: 'automation_social', outcome: null }, { expectedRevision: 'absent' });
    let triggerSlot = previousSlot;
    let roleApplied = false;
    const approvalActions: string[] = [];
    const waiting = createDeferred();
    const coordinator = createBlockingApprovalCoordinator();
    const retirement = new AbortController();
    let stored: ApprovalRequest | null = null;
    let onArtifactChange: (() => void) | undefined;
    const writeArtifact: NonNullable<ActionExecutorDeps['approvalsUpdate']> = async ({ request }) => {
        if (stored) {
            const transition = decideApprovalRequestTransition(stored, request);
            if (!transition.ok) return transition;
        }
        stored = StoredApprovalRequestSchema.parse(request);
        onArtifactChange?.();
        return { ok: true };
    };
    const actionDeps: ActionExecutorDeps = {
        ...createUnavailableActionTransportDeps(),
        actionAutomations: createEmptyActionAutomationPort(owner),
        approvalsCreate: async ({ request }) => {
            if ('actionId' in request) approvalActions.push(request.actionId);
            stored = StoredApprovalRequestSchema.parse(request);
            return { artifactId: 'step-approval' };
        },
        approvalsGet: async () => stored,
        approvalsUpdate: writeArtifact,
        approvalsResolveBlockingDecision: args => coordinator.resolveBlockingDecision(args),
        approvalsWaitForDecision: args => {
            const pending = coordinator.waitForDecision({ ...args, readRequest: async () => stored,
                subscribeChanges: onChange => {
                    onArtifactChange = onChange;
                    return { dispose() { onArtifactChange = undefined; } };
                },
            });
            waiting.resolve();
            return pending;
        },
        workflowAction: async request => {
            const set = { automationId: 'automation_social', revision: 1, enabled: true, health: 'available' as const,
                project: { machineId: target.machineId, directory: '/repo' },
                triggers: [{ id: 'trigger_social', revision: 1, enabled: true, kind: 'schedule' as const,
                    createdAt: 1, updatedAt: 1, triggerDefinitionEnvelope: null, schedule: { kind: 'once' as const, scheduledAt: triggerSlot }, nextRunAt: triggerSlot }],
            };
            if (request.actionId === WORKFLOW_TRIGGER_LIST_ACTION_ID) return { sets: [set] };
            if (request.actionId !== WORKFLOW_TRIGGER_UPDATE_ACTION_ID
                || request.input.patch.trigger?.kind !== 'schedule'
                || request.input.patch.trigger.schedule.kind !== 'once') throw new Error('Expected the reschedule');
            triggerSlot = request.input.patch.trigger.schedule.scheduledAt;
            return { set: { ...set, revision: 2, triggers: set.triggers.map(trigger => ({
                ...trigger, revision: 2, schedule: { kind: 'once', scheduledAt: triggerSlot }, nextRunAt: triggerSlot,
            })) }, triggerId: 'trigger_social', triggerRevision: 2 };
        },
        machineRolesAction: async () => {
            roleApplied = true;
            return { status: 'applied', policy: { active: ['sessions', 'intake'] }, metadataVersion: 2 };
        },
    };
    const daemonActions = createActionExecutor(actionDeps);
    const services = createProductionPluginInvocationServiceOwners({
        invokeContributedAction: async () => { throw new Error('Unexpected contributed child'); },
        actionExecutor: { ...daemonActions, bindInvocation: (_signal, hostActionApprovalLifetime) =>
            createActionExecutor({ ...actionDeps, hostActionApprovalLifetime }) },
    });
    const runtime = createExternalActionRuntime('global', pluginId, undefined, undefined, undefined, undefined, {
        ...services,
        createServices: (seed, binding) => {
            const bound = services.createServices(seed, binding);
            return {
                ...bound,
                storage: { ...bound.storage, account: {
                    kv: {
                        get: async () => null,
                        set: async () => { throw new Error('Unexpected KV write'); },
                        delete: async () => { throw new Error('Unexpected KV delete'); },
                        list: async () => { throw new Error('Unexpected KV list'); },
                        transaction: async () => { throw new Error('Unexpected KV transaction'); },
                    },
                    // This storage fixture hosts only Social's scheduled post collection.
                    collection: (() => collection) as PluginAccountStorageScope['collection'],
                } },
                connectedAccounts: { ...bound.connectedAccounts, getBinding: async () => ({
                    purpose: SOCIAL_PURPOSE, service: account.service, account, target: { kind: 'account', displayName: 'Alice' },
                }) },
            };
        },
    }, 'writesRemote', undefined, {
        localId: press.action.localId, surfaces: ['ui', 'plugin'], placementBindings: [],
        ...(isPost ? { inputSchema: updateInput.jsonSchema } : {}),
        run: async (input, ctx) => {
            if (isPost) return await updateScheduled(updateInput.parse(input), ctx);
            return await ctx.services.actions.execute(childAction, { machineId: target.machineId,
                expectedPolicy: { active: ['sessions'] }, expectedMetadataVersion: 1, policy: { active: ['sessions', 'intake'] } });
        },
    });
    const executor = createActionExecutor({
        invokeContributedAction: createDaemonExternalActionContributedInvoker({
            acquireRuntimeRegistryLease: async () => ({ registry: runtime, source: 'ephemeral', durableRevision: -1, release: async () => {} }),
        }),
    });
    const person: ActionExecutorContext = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: signed.serverId, serverIdentityId: signed.serverIdentityId, runtimeAccountId: owner };
    const inbox = createActionExecutor({
        ...createUnavailableActionTransportDeps(),
        approvalsGet: async () => stored,
        approvalsUpdate: writeArtifact,
        approvalRequestApprovedReplay: async ({ artifactId, decision }) =>
            daemonActions.execute('approval.request.decide', { artifactId, decision }, { ...person, surface: 'rpc' }),
    });
    setActiveAccountSettingsSnapshot({ source: 'network', scopeKey: 'mounted-press', settingsVersion: 7, loadedAtMs: 1,
        rawSettings, settings: accountSettingsParse(rawSettings), settingsSecretsReadKeys: [] });
    const execution = executor.execute('action.invoke', press, { ...signed, signal: retirement.signal });
    try {
        if (ask) {
            const first = await Promise.race([waiting.promise.then(() => 'waiting'), execution]);
            expect(first).toBe('waiting');
            expect(approvalActions).toEqual([childAction]);
            expect(triggerSlot).toBe(previousSlot);
            expect(roleApplied).toBe(false);
            expect((await collection.get(postInput.scheduledPostId))?.value.scheduledAt).toBe(previousSlot);
            expect(stored).toMatchObject({ status: 'open', actionId: childAction, approval: { flow: 'blocking' } });
            const approval = await inbox.execute('approval.request.decide', { artifactId: 'step-approval', decision }, person);
            expect(approval).toMatchObject({ ok: true });
        }
        const result = await execution;
        const applies = decision !== 'reject';
        expect(result).toMatchObject(applies ? { ok: true } : { ok: false, errorCode: 'approval_rejected' });
        expect({ triggerSlot, roleApplied, approvalActions }).toEqual({
            triggerSlot: isPost && applies ? nextSlot : previousSlot, roleApplied: !isPost && applies,
            approvalActions: ask ? [childAction] : [],
        });
        expect((await collection.get(postInput.scheduledPostId))?.value.scheduledAt).toBe(isPost && applies ? nextSlot : previousSlot);
    } finally {
        retirement.abort();
        coordinator.dispose();
        await execution;
        resetActiveAccountSettingsSnapshotForTests();
        await runtime.dispose();
        await services.dispose();
    }
});

import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { expect, it, onTestFinished } from 'vitest';

import { computeExternalActionRequestEnvelopeDigestV1, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { createBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { createTargetActionApprovalDecision } from '@happier-dev/protocol/actions/targetActionApprovalDecision';
import {
    WORKFLOW_TRIGGER_ADD_ACTION_ID, WORKFLOW_TRIGGER_REMOVE_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID,
} from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { admitTargetActionApprovalTransition } from '@happier-dev/protocol/approvals/targetActionApprovalRequestTransition';
import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { enrollMissingSiteTriggers } from '../../../../../../../packages/plugins/seo/src/siteTriggerEnrollment';
import { sites, type SiteTriggers } from '../../../../../../../packages/plugins/seo/src/sites';
import { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID } from '../../../../../../../packages/plugins/social/src/actionIds';
import { scheduleInput } from '../../../../../../../packages/plugins/social/src/scheduleInputs';
import { socialAccountActions } from '../../../../../../../packages/plugins/social/src/socialAccountActions';
import { schedule } from '../../../../../../../packages/plugins/social/src/scheduled';
import { account as socialAccount, harness as createSocialFixture, project as socialProject } from '../../../../../../../packages/plugins/social/src/scheduled.test-support';

import { executeExternalAction } from '@/daemon/externalActions/executeExternalAction';
import { createExternalActionRuntime } from '@/daemon/externalActions/externalActionRuntime.testkit';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createProductionPluginInvocationServiceOwners } from '../services/production';
import { executeContributedAction } from './executeContributedAction';

const accountId = 'owner';
const serverId = 'home';
const approvalId = '22222222-2222-4222-8222-222222222222';
const automationId = 'automation-a';
const triggerId = 'timer-a';
const add = WORKFLOW_TRIGGER_ADD_ACTION_ID;
const update = WORKFLOW_TRIGGER_UPDATE_ACTION_ID;
const remove = WORKFLOW_TRIGGER_REMOVE_ACTION_ID;
const operands = {
    [add]: {
        workflow: '11111111-1111-4111-8111-111111111111',
        project: { machineId: 'machine-a', directory: '/workspace' },
        trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: 1_800_000_000_000 } },
    },
    [update]: { automationId, triggerId, expectedRevision: 1, patch: { enabled: false } },
    [remove]: { automationId, triggerId },
} as const;
const recurring = {
    ...operands[add],
    trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'interval', scheduleExpr: null, everyMs: 86_400_000, timezone: null } },
} as const;
const edit = { ...operands[update], patch: {
    enabled: true,
    trigger: { kind: 'schedule', schedule: { kind: 'once', scheduledAt: 1_800_000_001_000 }, advanceRevision: true },
} } as const;

it.each([
    { name: 'mounted Schedule', effect: add, caller: 'ui', writes: true },
    { name: 'mounted Schedule daily sync', effect: add, caller: 'ui', writes: true, input: recurring },
    { name: 'mounted Edit schedule', effect: update, caller: 'ui', writes: true, input: edit },
    { name: 'mounted Edit schedule with display', effect: update, caller: 'ui', writes: true, input: {
        ...edit, patch: { ...edit.patch, display: { name: 'Publish scheduled social post', description: 'Edited' } },
    } },
    { name: 'mounted Withdraw', effect: update, caller: 'ui', writes: true },
    { name: 'mounted Delete whole set', effect: remove, caller: 'ui', input: { automationId } },
    { name: 'mounted Social Schedule with its plugin timer policy set to Ask', effect: add, caller: 'ui', ask: 'plugin', social: true },
    { name: 'mounted Social Schedule with its UI timer policy set to Ask', effect: add, caller: 'ui', ask: 'ui', social: true },
    { name: 'first App Social Schedule with its timer set to Ask and declined', effect: add, caller: 'ui', ask: 'plugin', social: true, rejectTimer: true },
    { name: 'App Social Schedule with default timer policy', effect: add, caller: 'ui', social: true },
    { name: 'CLI Social Schedule after approving the parent with default timer policy', effect: add, caller: 'cli', social: true },
    { name: 'App Social Cancel with default timer policy', effect: update, caller: 'ui', social: true, cancel: true },
    { name: 'CLI Social Schedule after approving the parent with its timer set to Ask', effect: add, caller: 'cli', savedTimerAsk: true, social: true },
    { name: 'Agent Social Schedule after approving the parent with its timer set to Ask', effect: add, caller: 'agent', savedTimerAsk: true, social: true },
    { name: 'CLI Social Schedule after declining the parent', effect: add, caller: 'cli', rejectParent: true, social: true },
    { name: 'mounted SEO daily sync with its plugin timer policy set to Ask', effect: add, caller: 'ui', ask: 'plugin', seo: true },
    { name: 'typed CLI Schedule', effect: add, caller: 'cli', writes: true },
    { name: 'Agent after a person approves Schedule', effect: add, caller: 'agent', writes: true },
    { name: 'mounted Schedule with its timer Off', effect: add, caller: 'ui', off: true },
    { name: 'unattended plugin with root allowed', effect: add, caller: 'plugin' },
    { name: 'other person presenting the mounted receipt', effect: add, caller: 'ui', foreign: true },
] as const)('uses the admitted requester and approval for $name', async scenario => {
    const { effect, caller } = scenario;
    const input = 'input' in scenario ? scenario.input : operands[effect];
    const social = 'social' in scenario ? createSocialFixture() : undefined;
    const pluginId = social ? SOCIAL_PLUGIN_ID : 'example.scheduler';
    const localId = social ? ('cancel' in scenario ? SOCIAL_ACTIONS.scheduledCancel : SOCIAL_ACTIONS.schedule) : 'schedule';
    const occurrenceId = createPluginRuntimeOccurrenceId(pluginId);
    const qualifiedId = formatQualifiedPluginActionId({ pluginId, localId });
    const computerAction = { pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_ACTIONS.scheduleOnComputer };
    const computerQualifiedId = formatQualifiedPluginActionId(computerAction);
    const asksOnParent = caller === 'agent' || (caller === 'cli' && social !== undefined);
    const settings = normalizeActionsSettingsV1({ v: 1, actions: {
        ...(asksOnParent ? { [qualifiedId]: { approvalRequiredSurfaces: [caller] } } : {}),
        ...('off' in scenario ? { [effect]: { enabled: false } } : {}),
        ...('ask' in scenario ? { [effect]: { approvalRequiredSurfaces: [scenario.ask] } } : {}),
        ...('savedTimerAsk' in scenario ? { [effect]: { approvalRequiredSurfaces: [caller, 'plugin'] } } : {}),
    }, approvalWaivedSurfaces: {
        ...(caller === 'plugin' ? { [qualifiedId]: ['plugin'] } : {}),
        ...(social ? { [computerQualifiedId]: ['plugin'] } : {}),
    } });
    const writes: unknown[] = [];
    const approvals: string[] = [];
    let socialInput: unknown = { account: socialAccount, project: socialProject, parts: [{ text: 'Ready to ship' }], scheduledAt: 2000 };
    let cancelledPostId: string | undefined;
    let cancelledAutomationId = automationId;
    if (social && 'cancel' in scenario) {
        const scheduled = await socialAccountActions[SOCIAL_ACTIONS.schedule].run(scheduleInput.parse(socialInput), social.context(1000));
        cancelledPostId = scheduled.scheduledPostId;
        cancelledAutomationId = scheduled.automationId;
        socialInput = { scheduledPostId: cancelledPostId };
    }
    const lifetime = new AbortController();
    const nativeApprovals = createBlockingApprovalCoordinator();
    onTestFinished(() => nativeApprovals.dispose());
    let childRequest: ApprovalRequest | null = null;
    let timerSignal: AbortSignal | undefined;
    let accountSignal: AbortSignal | undefined;
    const cleanupSignals: Array<{ account: boolean | undefined; timer: boolean | undefined }> = [];
    if (social && 'rejectTimer' in scenario) {
        social.reopenCollection({ ...social.collection, delete: async (...args) => {
            cleanupSignals.push({ account: accountSignal?.aborted, timer: timerSignal?.aborted });
            accountSignal?.throwIfAborted();
            return social.store.delete(...args);
        } });
    }
    let waiting: () => void = () => {};
    const childWaiting = new Promise<void>(resolve => { waiting = resolve; });
    const hostDeps: ActionExecutorDeps = {
        ...createUnavailableActionTransportDeps(),
        actionAutomations: createEmptyActionAutomationPort(accountId),
        // Machine RPC is the boundary. Run the installed Computer handler
        // under its ordinary child invocation context.
        invokeContributedAction: async request => {
            if (!computerRuntime || request.action.pluginId !== computerAction.pluginId
                || request.action.localId !== computerAction.localId) {
                throw new Error('Unexpected contributed Action');
            }
            expect(request.context.contributedActionMachineTarget).toMatchObject({ machineId: socialProject.machineId });
            const forwarded = await executeContributedAction({
                runtimeRegistry: computerRuntime, actionId: `${pluginId}/${computerAction.localId}`, input: request.input,
                actionsSettings: settings, approvalContext: {
                    surface: 'plugin', authority: 'account_automation', runtimeAccountId: accountId, serverId, serverIdentityId: serverId,
                    actionCaller: request.context.actionCaller,
                    ...(request.signal ? { signal: request.signal } : {}),
                },
                context: { surface: 'plugin', invocationSurface: 'plugin', signal: request.signal },
            });
            if (!forwarded.matched) throw new Error('Computer Action did not reach its installed handler');
            return forwarded.result;
        },
        readActionsSettings: () => settings,
        workflowAction: async ({ actionId, input, context }) => {
            writes.push({ actionId, input, accountId: context.runtimeAccountId, caller: context.actionCaller?.kind });
            if (actionId === 'workflow.trigger.list') return { sets: [{ automationId: cancelledAutomationId, revision: 1, enabled: true,
                health: 'available', triggers: [{ id: triggerId, revision: 0, enabled: true, createdAt: 1, updatedAt: 1,
                    kind: 'schedule', schedule: { kind: 'once', scheduledAt: 2000 }, nextRunAt: 2000, triggerDefinitionEnvelope: null }] }] };
            if (actionId === 'workflow.run.list') return { runs: [], metadataByRunId: {} };
            return { set: { automationId, revision: 2, enabled: actionId === add, health: 'available', triggers: [] }, triggerId };
        },
        approvalsCreate: async ({ request }) => {
            approvals.push(request.actionId);
            childRequest = ApprovalRequestV2Schema.parse(request);
            return { artifactId: approvalId };
        },
        approvalsGet: async () => childRequest,
        approvalsUpdate: async ({ request, expectedStatus }) => {
            if (expectedStatus && childRequest?.status !== expectedStatus) {
                return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
            }
            childRequest = ApprovalRequestV2Schema.parse(request);
            return { ok: true };
        },
        // Artifact I/O and origin reachability are boundaries. Use the actual approval owner and waiter.
        isApprovalExecutionOriginCurrent: async () => true,
        approvalsResolveBlockingDecision: args => nativeApprovals.resolveBlockingDecision(args),
        approvalsWaitForDecision: async args => {
            timerSignal = args.signal;
            const decision = nativeApprovals.waitForDecision(args);
            waiting();
            return decision;
        },
        admitOpenApprovalDecision: ({ artifactId }) => nativeApprovals.getLiveWaiterCount(artifactId) > 0
            ? { kind: 'local' } : null,
    };
    const host = createActionExecutor(hostDeps);
    const actionExecutor = { ...host, bindInvocation: (_signal: AbortSignal, hostActionApprovalLifetime: ActionExecutorDeps['hostActionApprovalLifetime']) =>
        createActionExecutor({ ...hostDeps, hostActionApprovalLifetime }) };
    const owners = createProductionPluginInvocationServiceOwners({
        actionExecutor,
        invokeContributedAction: async () => { throw new Error('Expected the ordinary Action executor route'); },
    });
    const computerRuntime = social && createExternalActionRuntime('global', pluginId, undefined, undefined, undefined, undefined,
        owners, 'safe', undefined, {
            localId: computerAction.localId, surfaces: ['plugin'],
            inputSchema: scheduleInput.jsonSchema,
            readAccountScope: async () => ({ serverId, accountId }),
            run: async (input, { services, signal }) => {
                const context = social.context(1000);
                return schedule(scheduleInput.parse(input), {
                    ...context, services: { ...context.services,
                        actions: { ...context.services.actions, execute: services.actions.execute } }, signal,
                });
            },
        });
    const runtime = createExternalActionRuntime('global', pluginId, undefined, undefined, undefined, undefined,
        owners, 'writesRemote', undefined, {
            localId, occurrenceId, executionTarget: 'account', surfaces: ['ui', 'cli', 'agent', 'plugin'],
            placementBindings: ['detailsPanel'],
            confirmationWhen: social ? socialAccountActions[localId].confirmationWhen : { presentUserUi: false, cli: false },
            ...(social ? { inputSchema: socialAccountActions[localId].inputSchema.jsonSchema, confirmation: socialAccountActions[localId].confirmation } : {}),
            readAccountScope: async () => ({ serverId, accountId }),
            runAccount: async (rawInput, context) => {
                const { services, signal } = context;
                if (social) {
                    accountSignal = signal;
                    const boundary = social.context(1000);
                    return socialAccountActions[localId].run(socialAccountActions[localId].inputSchema.parse(rawInput), {
                        ...context, invokedAtMs: 1000, services: { ...services,
                            connectedAccounts: { ...services.connectedAccounts, getBinding: boundary.services.connectedAccounts.getBinding },
                            storage: { account: boundary.services.storage.account },
                        },
                    });
                }
                if ('seo' in scenario) {
                    const site = sites.schema.parse({
                        id: 'site-a', displayName: 'Fixture site', baseUrl: 'https://example.test', homeMachineId: recurring.project.machineId,
                        serverId, environmentId: null, gscProperty: 'https://example.test', gscConnectedAccountId: 'search',
                        syncGscDaily: true, workspaceTarget: recurring.project, noSitemapPageLimit: 10, createdAt: 0, updatedAt: 0,
                    });
                    const refs: SiteTriggers = {};
                    await enrollMissingSiteTriggers(site, refs, { services, signal }, 'machine',
                        async () => { throw new Error('Daily sync does not install a deploy watcher'); }, false);
                    return refs;
                }
                if (effect === add) return services.actions.execute(effect, 'input' in scenario ? scenario.input : operands[add], { signal });
                if (effect === update) return services.actions.execute(effect, 'input' in scenario ? scenario.input : operands[update], { signal });
                return services.actions.execute(effect, 'input' in scenario ? scenario.input : operands[remove], { signal });
            },
        });
    onTestFinished(async () => { lifetime.abort(); await runtime.dispose(); await computerRuntime?.dispose(); });
    const key = installationKeyPairFixture(new Uint8Array(32).fill(13));
    const envelope = { v: 1 as const, requestId: 'schedule', target: { kind: 'machine' as const, machineId: 'account-host' },
        input: { action: { pluginId, localId }, input: social ? socialInput : {} } };
    const binding = caller === 'ui' || caller === 'cli' ? ExternalActionExecutionAuthorizationV1Schema.parse({
        v: 1, token: 'home-verified-root', binding: {
            accountId, custodianAccountId: accountId, authentication: { kind: caller === 'cli' ? 'terminal' : 'account', tokenEpoch: 1 },
            serverIdentityId: serverId, machineId: envelope.target.machineId, installationId: 'installation',
            actionId: ACTION_INVOKE_ACTION_ID_V1, requestId: envelope.requestId, target: envelope.target,
            accountEncryptionMode: 'plain', admittedMachineRole: 'manage',
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        },
    }) : undefined;
    if ('foreign' in scenario) {
        expect(await executeExternalAction({
            receivingCustody: testAccountActionCustody, actionId: ACTION_INVOKE_ACTION_ID_V1, envelope,
            executionAuthorization: binding,
            principal: { accountId: 'unrelated', authentication: { kind: 'account', tokenEpoch: 1 }, authority: 'present_user' },
            currentMachineId: envelope.target.machineId, currentAccountId: accountId,
            currentInstallationId: 'installation', currentServerId: serverId,
            externalActionMachineRequestPrivateKey: key.secretKey, executor: host,
            resolveTarget: async () => { throw new Error('Unrelated Person reached target selection'); },
            verifyExecutionAuthorization: async () => { throw new Error('Unrelated Person reached Home verification'); },
        })).toMatchObject({
            kind: 'invalid_request', errorCode: 'invalid_envelope', failureCause: { nativeErrorReason: 'authorization_principal' },
        });
        expect(writes).toEqual([]);
        expect(approvals).toEqual([]);
        return;
    }
    const approvalContext: ActionExecutorContext = {
        surface: caller === 'ui' ? 'plugin' : caller, authority: 'account_automation',
        runtimeAccountId: accountId, serverId, serverIdentityId: serverId, signal: lifetime.signal,
        ...(binding ? {
            actionRequestId: envelope.requestId, externalActionTarget: envelope.target,
            externalActionExecutionAuthorization: binding,
            signExternalActionApprovalInput: ({ actionId, input, target, requesterConfirmation, sessionTargetsV1, authorization }) =>
                signExternalActionApprovalInputV1({ actionId, input, target, requesterConfirmation, sessionTargetsV1,
                    authorizationToken: authorization.token, privateKey: key.secretKey }),
        } : {}),
        ...(caller === 'ui' ? {
            mountedHostedUiAction: true,
            actionCaller: { kind: 'plugin', pluginId, occurrenceId, contributionLocalId: 'schedule-page', originSurface: 'ui' },
        } : caller === 'cli' ? {
            typedTerminalCommand: true, actionCaller: { kind: 'host' },
        } : caller === 'agent' ? {
            defaultSessionId: 'asking-session',
            actionCaller: { kind: 'session', sessionId: 'asking-session', starterDepth: 0, turnDepth: 0 },
        } : {
            actionCaller: { kind: 'plugin', pluginId, occurrenceId, contributionLocalId: 'scheduled-job' },
        }),
    };
    let request: TargetActionApprovalRequestV1 | null = null;
    let subscribed: () => void = () => {};
    const opened = new Promise<void>(resolve => { subscribed = resolve; });
    const read = async () => request;
    const updateRequest = async ({ request: next }: { request: TargetActionApprovalRequestV1 }) => {
        if (!request) throw new Error('Missing approval');
        const transition = admitTargetActionApprovalTransition(request, next);
        if (transition.ok) request = TargetActionApprovalRequestV1Schema.parse(next);
        return transition;
    };
    const requestCurrentIntent = createTargetActionCurrentIntentAdapter({
        read, update: updateRequest,
        create: async next => {
            request = next;
            approvals.push(ACTION_INVOKE_ACTION_ID_V1);
            return { artifactId: approvalId, request: next };
        },
        subscribeChanges: () => { subscribed(); return { dispose() {} }; },
    });
    const pending = executeContributedAction({
        runtimeRegistry: runtime, actionId: `${pluginId}/${localId}`, input: social ? socialInput : {}, actionsSettings: settings, approvalContext,
        context: { surface: caller, invocationSurface: caller, approvalInputCustody: 'live_only' },
        ...(asksOnParent ? { requestCurrentIntent } : {}),
    });
    if (asksOnParent) {
        await Promise.race([opened, pending.then(result => { throw new Error(JSON.stringify(result)); })]);
        expect(request).toMatchObject({ status: 'open', qualifiedActionId: qualifiedId });
        expect(writes).toEqual([]);
        expect(approvals).toEqual([ACTION_INVOKE_ACTION_ID_V1]);
        const decider = createActionExecutor({ ...createUnavailableActionTransportDeps(),
            targetActionApprovalReplay: createTargetActionApprovalDecision({ read, update: updateRequest }) });
        const decision = 'rejectParent' in scenario ? 'reject' : 'approve';
        expect(await decider.execute('approval.request.decide', { artifactId: approvalId, decision },
            { surface: 'cli', authority: 'present_user', runtimeAccountId: accountId })).toMatchObject({ ok: true });
        if (decision === 'reject') {
            expect(await pending).toMatchObject({ matched: true, result: { ok: false, errorCode: 'plugin_action_current_intent_rejected' } });
            expect(approvals).toEqual([ACTION_INVOKE_ACTION_ID_V1]);
            expect(writes).toEqual([]);
            expect(social?.collection.put).not.toHaveBeenCalled();
            return;
        }
    }
    if (social && 'cancel' in scenario) {
        const result = await Promise.race([
            pending,
            childWaiting.then(() => { throw new Error('Unexpected timer approval after admitting the Social cancellation'); }),
        ]);
        expect(approvals, JSON.stringify(result)).toEqual([]);
        expect(result, JSON.stringify(result)).toMatchObject({ matched: true, result: { ok: true,
            result: { scheduledPostId: cancelledPostId, cancelled: true } } });
        expect(writes).toEqual([
            expect.objectContaining({ actionId: 'workflow.trigger.list', accountId, caller: 'plugin' }),
            expect.objectContaining({ actionId: 'workflow.run.list', accountId, caller: 'plugin' }),
            expect.objectContaining({ actionId: update, accountId, caller: 'plugin',
                input: expect.objectContaining({ automationId: cancelledAutomationId, patch: { enabled: false } }) }),
        ]);
        expect(await social.store.get(cancelledPostId!)).toMatchObject({ value: { outcome: { status: 'cancelled' } } });
        return;
    }
    if ('ask' in scenario) {
        const beforeDecision = await Promise.race([
            childWaiting.then(() => ({ waiting: true as const })),
            pending.then(result => ({ waiting: false as const, result, approvals, writes })),
        ]);
        expect(beforeDecision.waiting, JSON.stringify(beforeDecision)).toBe(true);
        expect(childRequest).toMatchObject({ status: 'open', actionId: effect });
        expect(approvals).toEqual([effect]);
        expect(writes).toEqual([]);
        const stagedId = social?.collection.put.mock.calls[0]?.[0].id;
        const postId = typeof stagedId === 'string' ? stagedId : undefined;
        const savedBeforeDecision = postId && await social?.store.get(postId);

        const rejectTimer = 'rejectTimer' in scenario;
        const decision = await host.execute('approval.request.decide', { artifactId: approvalId, decision: rejectTimer ? 'reject' : 'approve' },
            { surface: 'ui', authority: 'present_user', runtimeAccountId: accountId, serverId, serverIdentityId: serverId });
        const result = await pending;
        const savedAfterDecision = postId && await social?.store.get(postId);
        if (rejectTimer) {
            expect(decision).toMatchObject({ ok: true });
            expect(result).toMatchObject({ matched: true, result: { ok: false, errorCode: 'approval_rejected' } });
            expect(childRequest).toMatchObject({ status: 'rejected', decision: { kind: 'reject' } });
            expect(cleanupSignals).toEqual([{ account: false, timer: false }]);
            expect(savedBeforeDecision).toBeTruthy();
            expect(savedAfterDecision).toBeNull();
            expect(writes).toEqual([]);
            expect(approvals).toEqual([effect]);
            return;
        }
        expect({
            waiting: beforeDecision.waiting,
            before: savedBeforeDecision ? 'present' : 'absent',
            after: savedAfterDecision ? 'present' : 'absent',
            parent: result.matched ? (result.result.ok ? 'finished' : result.result.errorCode) : 'unmatched',
            decision: decision.ok ? 'accepted' : decision.errorCode,
            timers: writes.length,
        }).toEqual({
            waiting: true,
            before: social ? 'present' : 'absent',
            after: social ? 'present' : 'absent',
            parent: 'finished',
            decision: 'accepted',
            timers: 1,
        });
        expect(writes).toEqual([{ actionId: effect, accountId, caller: 'plugin',
            input: expect.objectContaining(social ? { inputs: expect.objectContaining({ scheduledPostId: postId }) } : { trigger: recurring.trigger, inputs: expect.objectContaining({ siteId: 'site-a' }) }) }]);
        if (social) expect((savedAfterDecision || null)?.value).toMatchObject({ id: postId, automationId });
        expect(result).toMatchObject({ matched: true, result: { ok: true,
            result: social ? { scheduledPostId: postId, automationId } : { daily: { automationId, triggerId, placementKind: 'machine' } } } });
        expect(childRequest).toMatchObject({ status: 'executed' });
        return;
    }
    if (social) {
        const result = await Promise.race([
            pending,
            childWaiting.then(() => { throw new Error('Unexpected timer approval after admitting the Social Schedule'); }),
        ]);
        const postId = social.collection.put.mock.calls[0]?.[0].id;
        expect(approvals, JSON.stringify(result)).toEqual(asksOnParent ? [ACTION_INVOKE_ACTION_ID_V1] : []);
        expect(result, JSON.stringify(result)).toMatchObject({ matched: true, result: { ok: true, result: { scheduledPostId: postId, automationId } } });
        expect(writes).toEqual([{ actionId: add, accountId, caller: 'plugin',
            input: expect.objectContaining({ project: socialProject, inputs: expect.objectContaining({ scheduledPostId: postId }) }) }]);
        expect(await social.store.get(postId!)).toMatchObject({ value: { id: postId, automationId } });
        return;
    }
    const result = await pending;
    if ('writes' in scenario) {
        expect(approvals, JSON.stringify(result)).toEqual(caller === 'agent' ? [ACTION_INVOKE_ACTION_ID_V1] : []);
        expect(result).toMatchObject({ matched: true, result: { ok: true, result: { set: { automationId } } } });
        expect(writes).toEqual([{
            actionId: effect, input: expect.objectContaining(input), accountId, caller: 'plugin',
        }]);
    } else {
        expect(writes).toEqual([]);
        if ('off' in scenario) {
            expect(approvals).toEqual([]);
            expect(result).toMatchObject({ matched: true, result: { ok: false, errorCode: 'action_disabled' } });
        } else {
            expect(approvals).toEqual([effect]);
            expect(result).toMatchObject({ matched: true, result: { ok: true,
                result: { kind: 'approval_request_created', actionId: effect } } });
        }
    }
});

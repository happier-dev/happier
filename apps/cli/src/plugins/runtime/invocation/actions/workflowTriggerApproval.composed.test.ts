import { expect, it, onTestFinished } from 'vitest';
import tweetnacl from 'tweetnacl';

import { computeExternalActionRequestEnvelopeDigestV1, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createTargetActionApprovalDecision } from '@happier-dev/protocol/actions/targetActionApprovalDecision';
import {
    WORKFLOW_TRIGGER_ADD_ACTION_ID, WORKFLOW_TRIGGER_REMOVE_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID,
} from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { admitTargetActionApprovalTransition } from '@happier-dev/protocol/approvals/targetActionApprovalRequestTransition';
import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { executeExternalAction } from '@/daemon/externalActions/executeExternalAction';
import { createExternalActionRuntime } from '@/daemon/externalActions/externalActionRuntime.testkit';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createProductionPluginInvocationServiceOwners } from '../services/production';
import { executeContributedAction } from './executeContributedAction';

const pluginId = 'example.scheduler';
const localId = 'schedule';
const occurrenceId = createPluginRuntimeOccurrenceId(pluginId);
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
    { name: 'mounted Withdraw', effect: update, caller: 'ui', writes: true },
    { name: 'mounted Delete whole set', effect: remove, caller: 'ui', input: { automationId } },
    { name: 'mounted Schedule with its plugin timer policy set to Ask', effect: add, caller: 'ui', ask: 'plugin' },
    { name: 'mounted Schedule with its UI timer policy set to Ask', effect: add, caller: 'ui', ask: 'ui' },
    { name: 'typed CLI Schedule', effect: add, caller: 'cli', writes: true },
    { name: 'Agent after a person approves Schedule', effect: add, caller: 'agent', writes: true },
    { name: 'mounted Schedule with its timer Off', effect: add, caller: 'ui', off: true },
    { name: 'unattended plugin with root allowed', effect: add, caller: 'plugin' },
    { name: 'other person presenting the mounted receipt', effect: add, caller: 'ui', foreign: true },
] as const)('uses the admitted requester and approval for $name', async scenario => {
    const { effect, caller } = scenario;
    const input = 'input' in scenario ? scenario.input : operands[effect];
    const qualifiedId = formatQualifiedPluginActionId({ pluginId, localId });
    const settings = normalizeActionsSettingsV1({ v: 1, actions: {
        ...(caller === 'agent' ? { [qualifiedId]: { approvalRequiredSurfaces: ['agent'] } } : {}),
        ...('off' in scenario ? { [effect]: { enabled: false } } : {}),
        ...('ask' in scenario ? { [effect]: { approvalRequiredSurfaces: [scenario.ask] } } : {}),
    }, ...(caller === 'plugin' ? { approvalWaivedSurfaces: { [qualifiedId]: ['plugin'] } } : {}) });
    const writes: unknown[] = [];
    const approvals: string[] = [];
    const host = createActionExecutor({
        ...createUnavailableActionTransportDeps(),
        actionAutomations: createEmptyActionAutomationPort(accountId),
        readActionsSettings: () => settings,
        workflowAction: async ({ actionId, input, context }) => {
            writes.push({ actionId, input, accountId: context.runtimeAccountId, caller: context.actionCaller?.kind });
            return { set: { automationId, revision: 2, enabled: actionId === add, health: 'available', triggers: [] } };
        },
        approvalsCreate: async ({ request }) => {
            approvals.push(request.actionId);
            return { artifactId: approvalId };
        },
    });
    const owners = createProductionPluginInvocationServiceOwners({
        actionExecutor: host,
        invokeContributedAction: async () => { throw new Error('Expected only the built-in trigger Action'); },
    });
    const runtime = createExternalActionRuntime('global', pluginId, undefined, undefined, undefined, undefined,
        owners, 'writesRemote', undefined, {
            localId, occurrenceId, executionTarget: 'account', surfaces: ['ui', 'cli', 'agent', 'plugin'],
            placementBindings: ['detailsPanel'], confirmationWhen: { presentUserUi: false, cli: false },
            readAccountScope: async () => ({ serverId, accountId }),
            runAccount: async (_input, { services, signal }) => {
                if (effect === add) return services.actions.execute(effect, 'input' in scenario ? scenario.input : operands[add], { signal });
                if (effect === update) return services.actions.execute(effect, 'input' in scenario ? scenario.input : operands[update], { signal });
                return services.actions.execute(effect, 'input' in scenario ? scenario.input : operands[remove], { signal });
            },
        });
    const lifetime = new AbortController();
    onTestFinished(() => { lifetime.abort(); return runtime.dispose(); });
    const key = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(13));
    const envelope = { v: 1 as const, requestId: 'schedule', target: { kind: 'machine' as const, machineId: 'account-host' },
        input: { action: { pluginId, localId }, input: {} } };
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
        runtimeRegistry: runtime, actionId: `${pluginId}/${localId}`, input: {}, actionsSettings: settings, approvalContext,
        context: { surface: caller, invocationSurface: caller, approvalInputCustody: 'live_only' },
        ...(caller === 'agent' ? { requestCurrentIntent } : {}),
    });
    if (caller === 'agent') {
        await Promise.race([opened, pending.then(result => { throw new Error(JSON.stringify(result)); })]);
        expect(request).toMatchObject({ status: 'open', qualifiedActionId: qualifiedId });
        expect(writes).toEqual([]);
        expect(approvals).toEqual([ACTION_INVOKE_ACTION_ID_V1]);
        const decider = createActionExecutor({ ...createUnavailableActionTransportDeps(),
            targetActionApprovalReplay: createTargetActionApprovalDecision({ read, update: updateRequest }) });
        expect(await decider.execute('approval.request.decide', { artifactId: approvalId, decision: 'approve' },
            { surface: 'cli', authority: 'present_user', runtimeAccountId: accountId })).toMatchObject({ ok: true });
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

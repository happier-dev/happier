import { afterEach, expect, it, vi } from 'vitest';

import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { dispatchBuiltInHappierTool } from '@/agent/tools/happierTools/dispatchBuiltInHappierTool';
import { createDaemonExternalActionContributedApprovalReplay, createDaemonExternalActionContributedInvoker } from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import { createExternalActionRuntime } from '@/daemon/externalActions/externalActionRuntime.testkit';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol';
import { readApprovalExecutionFailure } from '@happier-dev/protocol/approvals/approvalExecutionFailure';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { OFFICE_ACTION_IDS, officeActions } from '../../../../../../../packages/plugins/document-previews/src/office/actions';
import { DOCUMENT_PREVIEWS_PLUGIN_ID as pluginId } from '../../../../../../../packages/plugins/document-previews/src/office/officeActionIds';
import { executeContributedAction } from './executeContributedAction';

const settings = normalizeActionsSettingsV1({ v: 1, actions: {} });
const change = { changeId: '078797ca-4088-4cf3-9c29-2c97f4d2534e' };
const typedSave = {
    source: { kind: 'workspaceFile', workspaceId: 'ws', machineId: 'machine', path: 'deck.pptx' },
    typedSave: { fromSha256: 'a'.repeat(64), toSha256: 'b'.repeat(64) },
};
const context = { runtimeAccountId: 'nora', serverId: 'home', serverIdentityId: 'home',
    actionCaller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 } } as unknown as ActionExecutorContext;
const disposals: (() => void)[] = [];
afterEach(() => { for (const dispose of disposals.splice(0)) dispose(); });

function office(localId: typeof OFFICE_ACTION_IDS.edit | typeof OFFICE_ACTION_IDS.settle) {
    const action = officeActions[localId];
    const run = vi.fn(async () => ({ kind: 'kept' }));
    const asked = vi.fn(async () => { throw new Error('The person was asked'); });
    const runtime = createExternalActionRuntime('global', pluginId, undefined, undefined, undefined, undefined, undefined, 'writesRemote', undefined, {
        localId, surfaces: action.surfaces, placementBindings: action.placementBindings, inputSchema: action.inputSchema.jsonSchema, confirmationWhen: action.confirmationWhen, confirmation: action.confirmation,
        ...('inputHints' in action ? { inputHints: action.inputHints } : {}), ...('personOnly' in action ? { personOnly: true as const } : {}), run,
    });
    disposals.push(() => runtime.dispose());
    const execute = async (surface: 'agent' | 'mcp' | 'cli' | 'plugin' | 'ui', input: object, caller: ActionExecutorContext = context) => {
        const attempt = await executeContributedAction({ runtimeRegistry: runtime, actionId: buildQualifiedPluginContributionKey({ pluginId, localId }), input,
            actionsSettings: settings, approvalContext: { ...caller, surface }, requestCurrentIntent: asked,
            context: { surface, invocationSurface: surface, defaultSessionId: 'session' } });
        if (!attempt.matched) throw new Error('Office Action missing from the fixture');
        return attempt.result;
    };
    return { execute, run, asked };
}

// A Workflow step runs as `agent`, and as `plugin` when a plugin's own step calls it.
it.each(['agent', 'mcp', 'cli', 'plugin'] as const)('refuses settlement including typed save from %s before anybody is asked', async surface => {
    const { execute, run, asked } = office(OFFICE_ACTION_IDS.settle);
    const inputs = [
        ...['keep', 'undo', 'applyAgain'].map(kind => ({ ...change, operation: { kind } })),
        typedSave,
    ];
    for (const input of inputs) {
        const answer = await execute(surface, input);
        expect(answer.ok ? 'ran' : answer.errorCode).toMatch(/^(present_user_required|plugin_action_unavailable)$/);
    }
    expect(asked).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
});

it.each(['keep', 'undo', 'applyAgain'])('tells an Agent that still sends %s to office/edit what to send, and asks nobody', async kind => {
    const { execute, run, asked } = office(OFFICE_ACTION_IDS.edit);
    const bridge = createActionToolExecutorBridge({ surface: 'agent', prepareContributedToolInputAtExecution: true, getActionsSettings: () => settings,
        executor: { execute: async (_id, input) => execute('agent', input as object) } });
    const answer = await dispatchBuiltInHappierTool({ toolName: 'action_execute', sessionId: 'session', surface: 'agent', pluginToolCatalog: [],
        getActionsSettings: () => settings,
        args: { actionId: formatQualifiedPluginActionId({ pluginId, localId: OFFICE_ACTION_IDS.edit }), input: { ...change, operation: { kind } } },
        deps: { changeTitle: async () => { throw new Error('Unexpected Session title change'); }, executeActionByToolName: bridge.executeActionByToolName } });
    expect(answer).toMatchObject({ ok: false, errorCode: 'plugin_action_input_schema_invalid' });
    expect(JSON.stringify(answer)).toContain('send the place and the value it should have');
    expect(asked).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
});

it('admits a typed save only through the present person’s settle route', async () => {
    const settle = office(OFFICE_ACTION_IDS.settle);
    const edit = office(OFFICE_ACTION_IDS.edit);
    const person = { runtimeAccountId: 'nora', serverId: 'home', serverIdentityId: 'home',
        authority: 'present_user', actionCaller: { kind: 'host' } } as const;

    await expect(settle.execute('ui', typedSave)).resolves.toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(settle.run).not.toHaveBeenCalled();
    await expect(edit.execute('ui', typedSave, person)).resolves.toMatchObject({ ok: false, errorCode: 'plugin_action_input_schema_invalid' });
    expect(edit.run).not.toHaveBeenCalled();
    await expect(settle.execute('ui', typedSave, person)).resolves.toMatchObject({ ok: true, result: { kind: 'kept' } });
    expect(settle.run).toHaveBeenCalledOnce();
    expect(edit.asked).not.toHaveBeenCalled();
    expect(settle.asked).not.toHaveBeenCalled();
});

// A Board button reaches the computer as the person's own press: nothing in the call says that an Agent made the button.
// So the App refuses it before it is sent (pluginSurfaceActionDispatch.routing.composed.test.ts).
it('runs what arrives as the present person\'s own press in the App', async () => {
    const { execute, run, asked } = office(OFFICE_ACTION_IDS.settle);
    await expect(execute('ui', { ...change, operation: { kind: 'undo' } }, { runtimeAccountId: 'nora', serverId: 'home', serverIdentityId: 'home',
        authority: 'present_user', actionCaller: { kind: 'host' } })).resolves.toMatchObject({ ok: true });
    expect(run).toHaveBeenCalledOnce();
    expect(asked).not.toHaveBeenCalled();
});

it.each([
    ['input_outdated', undefined],
    // The input still fits; what the person would be asked about can't be read. That is no update, so its own answer stays.
    ['scope_unreadable', 'healthCheck'],
] as const)('ends an approved question it can no longer run as %s, and changes nothing', async (ending, approvalScope) => {
    const run = vi.fn(async () => ({ kind: 'undone' }));
    const { inputSchema, surfaces, placementBindings, confirmationWhen, confirmation } = officeActions[OFFICE_ACTION_IDS.edit];
    const localId = OFFICE_ACTION_IDS.edit;
    const version = (schema: object, asks: typeof confirmation | Pick<typeof confirmation, 'title'>, scope?: typeof approvalScope) => createExternalActionRuntime('global', pluginId, undefined, undefined, undefined, undefined, undefined, 'writesRemote', undefined,
        { localId, surfaces, placementBindings, inputSchema: schema, confirmationWhen, confirmation: asks, run, ...(scope ? { approvalScope: scope } : {}) });
    // Until this update, office/edit also took an answer to a change by its id.
    const [before, after] = [version({ type: 'object' }, { title: confirmation.title }), approvalScope ? version({ type: 'object' }, { title: confirmation.title }, approvalScope) : version(inputSchema.jsonSchema, confirmation)];
    disposals.push(() => before.dispose(), () => after.dispose());
    let registry = before;
    let stored: TargetActionApprovalRequestV1 | null = null;
    const read = async () => stored;
    const acquireRuntimeRegistryLease = async () => ({ registry, source: 'ephemeral' as const, durableRevision: -1, release: async () => {} });
    const executor = createActionExecutor({ approvalsGet: read,
        invokeContributedAction: createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease,
            requestCurrentIntent: createTargetActionCurrentIntentAdapter({ read,
                create: async request => { stored = TargetActionApprovalRequestV1Schema.parse(request); return { artifactId: 'old-question' }; } }) }),
        targetActionApprovalReplay: createDaemonExternalActionContributedApprovalReplay({ credentials: { token: 'fixture', encryption: null }, acquireRuntimeRegistryLease,
            isApprovalExecutionOriginCurrent: async () => true,
            targetActionApprovals: { targetActionApprovalsGet: read,
                targetActionApprovalsUpdate: async ({ request }) => { stored = TargetActionApprovalRequestV1Schema.parse(request); return { ok: true }; } } }) });
    await expect(executor.execute('action.invoke', { action: { pluginId, localId }, input: { ...change, operation: { kind: 'undo' } } }, {
        surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' }, serverId: 'home', serverIdentityId: 'srv_home',
        runtimeAccountId: 'nora', executionRunTargetMachineId: 'machine' })).resolves.toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    registry = after;
    if (ending === 'scope_unreadable') {
        const own = await executor.execute('approval.request.decide', { artifactId: 'old-question', decision: 'approve' },
            { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: 'nora' });
        expect(own).toMatchObject({ ok: false, errorCode: 'plugin_action_input_schema_invalid' });
        expect(JSON.stringify([own, stored])).not.toContain('input_outdated');
        expect(run).not.toHaveBeenCalled();
        return;
    }
    const refusal = { ok: false, errorCode: 'approval_stale', details: { reason: 'input_outdated' },
        error: 'This request is from before an update, so nothing ran. Ask again.', effectAttempted: false };
    await expect(executor.execute('approval.request.decide', { artifactId: 'old-question', decision: 'approve' },
        { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: 'nora' })).resolves.toMatchObject(refusal);
    expect(stored).toMatchObject({ status: 'failed', execution: refusal });
    // The request says the same when it is opened again later.
    expect(stored && readApprovalExecutionFailure(stored)).toMatchObject(refusal);
    expect(run).not.toHaveBeenCalled();
    // An Agent's own new call in the old form hears what is wrong with it.
    await expect(executor.execute('action.invoke', { action: { pluginId, localId }, input: { ...change, operation: { kind: 'undo' } } }, {
        surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' }, serverId: 'home', serverIdentityId: 'srv_home',
        runtimeAccountId: 'nora', executionRunTargetMachineId: 'machine' })).resolves.toMatchObject({ ok: false, errorCode: 'plugin_action_input_schema_invalid' });
});

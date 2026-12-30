import { describe, expect, it, vi } from 'vitest';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import { dispatchAppPageAction as dispatchPluginSurfaceAction, prepareAppPageHostRead as preparePluginSurfaceHostRead } from '@/dev/testkit/harness/appPluginPage';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';

const action = { pluginId: 'acme.preparation', localId: 'prepare' };
const projected = PluginProjectedActionV2Schema.parse({
    id: action.localId, pluginId: action.pluginId, occurrenceId: 'preparation-1',
    title: 'Prepare', scopes: ['global'], surfaces: ['ui'],
    execution: { target: 'daemon' }, dangerLevel: 'safe', available: true,
    operation: { version: 1, visibility: 'activity', progress: 'indeterminate',
        presentation: { onStart: 'activity' } },
});

describe('plugin finite admission lifetime', () => {
    it('keeps the admitted transport alive when its requesting view detaches', async () => {
        const caller = new AbortController();
        let current = true;
        const result = await dispatchPluginSurfaceAction({
            action, actionRequestId: 'prepared-request', signal: caller.signal,
            isCurrent: () => current,
            resolveContributedAction: () => projected,
            onDaemonActionOperationAdmitted: () => { current = false; caller.abort(); },
            contributedAction: { machineId: 'machine-a',
                // Machine RPC is the system boundary. Respect its actual
                // cancellation/currentness inputs rather than mocking dispatch.
                execute: async (_machineId, options) => options?.signal?.aborted || options?.isCurrent?.() === false
                    ? { supported: false, reason: 'error' }
                    : { supported: true, result: { ok: true, result: { kind: 'prepared', repositoryPath: '/review' } } },
            },
        });
        expect(result).toEqual({ ok: true, result: { kind: 'prepared', repositoryPath: '/review' } });
    });

    it('does not issue work when the requesting view aborts before admission', async () => {
        const caller = new AbortController();
        caller.abort();
        let effects = 0;
        const result = await dispatchPluginSurfaceAction({
            action, actionRequestId: 'unadmitted-request', signal: caller.signal,
            resolveContributedAction: () => projected,
            contributedAction: { machineId: 'machine-a', execute: async () => {
                effects++;
                return { supported: true, result: { ok: true, result: null } };
            } },
        });
        expect(result.ok).toBe(false);
        expect(effects).toBe(0);
    });

    it('keeps the view cancellation attached to transient requests', async () => {
        const caller = new AbortController();
        const { operation: _operation, ...transient } = projected;
        let effects = 0;
        const result = await dispatchPluginSurfaceAction({
            action, signal: caller.signal,
            resolveContributedAction: () => transient,
            contributedAction: { machineId: 'machine-a', execute: async (_machineId, options) => {
                effects++;
                caller.abort();
                return options.signal?.aborted
                    ? { supported: false, reason: 'error' }
                    : { supported: true, result: { ok: true, result: null } };
            } },
        });
        expect(effects).toBe(1);
        expect(result.ok).toBe(false);
    });

    it('honors a view abort while Machine admission is still being verified', async () => {
        const caller = new AbortController();
        let effects = 0;
        const result = await dispatchPluginSurfaceAction({
            action, actionRequestId: 'verifying-request', signal: caller.signal,
            resolveContributedAction: () => projected,
            hostAction: { execute: async () => ({ ok: true, result: null }), context: {
                verifyMachineAdmissionCurrent: async () => { caller.abort(); return true; },
            } },
            contributedAction: { machineId: 'machine-a', execute: async () => {
                effects++;
                return { supported: true, result: { ok: true, result: null } };
            } },
        });
        expect(result.ok).toBe(false);
        expect(effects).toBe(0);
    });
});

import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { PluginError } from '@happier-dev/plugin-sdk';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';

it('retains the real host executor refusal through dispatch and presentation', async () => {
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({
        agentsBackendsList: async () => { throw new PluginError({ code: 'credential_scope_denied', message: 'Choose another credential', remediation: { kind: 'retry' }, details: { reason: 'credential_scope_denied' } }); },
    }));
    const outcome = await dispatchPluginSurfaceAction({ action: 'agents.backends.list', input: {},
        callerPluginId: 'acme.preparation', callerContributionLocalId: 'preview', actionRequestId: 'host-refusal',
        callerBinding: { pluginId: 'acme.preparation', contributionLocalId: 'preview', occurrenceId: 'preview-1',
            sourceCustody: { kind: 'development', registeredRootId: 'preview-root' } },
        hostAction: { execute: executor.execute, context: { runtimeAccountId: 'account', serverId: 'home' } },
    });
    expect(outcome).toMatchObject({ ok: false, code: 'credential_scope_denied', requestId: 'host-refusal', remediation: { kind: 'retry' } });
    if (outcome.ok) throw new Error('Expected refusal');
    const presentation = presentActionExecutionFailure({ ...outcome, errorCode: outcome.code });
    expect(presentation.technicalDetails).toEqual(expect.arrayContaining([
        expect.objectContaining({ key: 'requestId', value: 'host-refusal' }),
        expect.objectContaining({ key: 'causePhase' }),
    ]));
});

it('retains a daemon RPC refusal through dispatch and presentation', async () => {
    const refusal = { ok: false, code: 'credential_scope_denied', message: 'Choose another credential',
        requestId: 'daemon-refusal', effectAttempted: false,
        failureCause: { phase: 'execution_authorization', errorClass: 'Error', errorCode: null, httpStatus: null },
        remediation: { kind: 'retry' } } as const;
    const outcome = await dispatchPluginSurfaceAction({ action, actionRequestId: 'daemon-refusal',
        resolveContributedAction: () => projected,
        contributedAction: { machineId: 'machine-a', execute: async () => ({ supported: true, result: refusal }) },
    });
    expect(outcome).toMatchObject(refusal);
    if (outcome.ok) throw new Error('Expected refusal');
    const presentation = presentActionExecutionFailure({ ...outcome, errorCode: outcome.code });
    expect(presentation.reason).toContain(refusal.message);
    expect(presentation.technicalDetails).toEqual(expect.arrayContaining([
        expect.objectContaining({ key: 'requestId', value: refusal.requestId }),
        expect.objectContaining({ key: 'causePhase', value: refusal.failureCause.phase }),
        expect.objectContaining({ key: 'effectAttempted', value: 'false' }),
    ]));
});

it('retains the typed Action refusal during host read admission', async () => {
    const executor = createActionExecutor(createActionExecutorBoundaryFixture());
    const outcome = await preparePluginSurfaceHostRead({ action: 'usage.query', input: { queries: [{}] },
        actionRequestId: 'host-read-refusal', callerPluginId: 'acme.preparation', callerContributionLocalId: 'preview',
        callerBinding: { pluginId: 'acme.preparation', contributionLocalId: 'preview', occurrenceId: 'preview-1',
            sourceCustody: { kind: 'development', registeredRootId: 'preview-root' } },
        hostAction: { execute: Object.assign(executor.execute, { prepare: executor.prepare }),
            context: { runtimeAccountId: 'account', serverId: 'home', actionsSettings: normalizeActionsSettingsV1({ v: 1,
                actions: { 'usage.query': { enabled: false } } }) } },
    }, 'usage.query');
    expect(outcome).toMatchObject({ ok: false, requestId: 'host-read-refusal' });
    if (outcome.ok) throw new Error('Expected read admission refusal');
    expect(outcome.code).not.toBe('unavailable');
    expect(presentActionExecutionFailure({ ...outcome, errorCode: outcome.code }).technicalDetails)
        .toEqual(expect.arrayContaining([expect.objectContaining({ key: 'requestId', value: 'host-read-refusal' })]));
});

it('admits a mounted Workflow history read through the Workflow Action owner', async () => {
    const executor = createActionExecutor(createActionExecutorBoundaryFixture());
    const prepared: Array<{ actionId: string; caller: unknown }> = [];
    const prepare: typeof executor.prepare = async (actionId, input, context) => {
        prepared.push({ actionId, caller: context?.actionCaller });
        return await executor.prepare(actionId, input, context);
    };
    const read = (actionId: 'workflow.run.invocations.list' | 'workflow.run.invocations.get') => preparePluginSurfaceHostRead({
        action: actionId, input: { runId: '1283b2cc-47fb-4324-b19a-3053514b5001', includeContent: true },
        actionRequestId: `history-${actionId}`, callerPluginId: 'acme.preparation', callerContributionLocalId: 'preview',
        callerBinding: { pluginId: 'acme.preparation', contributionLocalId: 'preview', occurrenceId: 'preview-1',
            sourceCustody: { kind: 'development', registeredRootId: 'preview-root' } },
        hostAction: { execute: Object.assign(executor.execute, { prepare }),
            context: { runtimeAccountId: 'account', serverId: 'home' } },
    }, actionId);

    const history = await read('workflow.run.invocations.list');
    expect(history.ok ? null : history.reason).not.toBe('plugin_action_caller_forbidden');
    expect(prepared).toEqual([{ actionId: 'workflow.run.invocations.list', caller: expect.objectContaining({ kind: 'plugin' }) }]);

    // Only the declared history Resource borrows the Workflow read; other Workflow Actions keep the host gate.
    const detail = await read('workflow.run.invocations.get');
    expect(detail).toMatchObject({ ok: false, reason: 'plugin_action_caller_forbidden' });
    expect(prepared).toHaveLength(1);
});

describe('held Task deletion lifetime', () => {
    it('sends on a hidden tab and ignores a subsequent Close or departure', async () => {
        const { Platform } = await import('react-native');
        const { holdPluginSurfaceAction } = await import('./holdPluginSurfaceAction');
        const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
        const departure = new AbortController();
        const account = new AbortController();
        const originalPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
        vi.stubGlobal('document', document);
        try {
            const onHeld = vi.fn<Parameters<typeof holdPluginSurfaceAction>[0]['onHeld']>();
            const outcome = holdPluginSurfaceAction({ requestId: 'delete', pluginId: 'happier.triage', onHeld, departureSignals: [departure.signal],
                accountSignal: account.signal, accountIsCurrent: () => true });
            const held = onHeld.mock.calls[0]![0];
            const sent = vi.fn();
            void outcome.then(result => { if (result === 'sent') sent(); });
            document.dispatchEvent(new Event('visibilitychange'));
            await Promise.resolve();
            expect(sent).not.toHaveBeenCalled();
            document.visibilityState = 'hidden';
            document.dispatchEvent(new Event('visibilitychange'));
            await expect(outcome).resolves.toBe('sent');
            held.send();
            departure.abort();
            expect(sent).toHaveBeenCalledOnce();
        } finally {
            Object.defineProperty(Platform, 'OS', originalPlatform);
            vi.unstubAllGlobals();
        }
    });

    it('holds through native inactivity and sends on background', async () => {
        const { AppState, Platform } = await import('react-native');
        const { holdPluginSurfaceAction } = await import('./holdPluginSurfaceAction');
        const { createReactNativeAppStateEmitter } = await import('@/dev/testkit/runtime/reactNativeRuntime');
        const originalPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
        const appState = createReactNativeAppStateEmitter('inactive');
        const restoreAppState = appState.install(AppState);
        try {
            const onHeld = vi.fn<Parameters<typeof holdPluginSurfaceAction>[0]['onHeld']>();
            const outcome = holdPluginSurfaceAction({ requestId: 'delete', pluginId: 'happier.triage', onHeld, departureSignals: [],
                accountSignal: new AbortController().signal, accountIsCurrent: () => true });
            const held = onHeld.mock.calls[0]![0];
            const sent = vi.fn();
            void outcome.then(result => { if (result === 'sent') sent(); });
            appState.emit('inactive');
            await Promise.resolve();
            expect(sent).not.toHaveBeenCalled();
            appState.emit('background');
            await expect(outcome).resolves.toBe('sent');
            held.send();
            expect(sent).toHaveBeenCalledOnce();
        } finally {
            restoreAppState();
            Object.defineProperty(Platform, 'OS', originalPlatform);
        }
    });

    it('drops the deletion when its original Account retires before departure', async () => {
        const { holdPluginSurfaceAction } = await import('./holdPluginSurfaceAction');
        const account = new AbortController();
        const departure = new AbortController();
        const onHeld = vi.fn<Parameters<typeof holdPluginSurfaceAction>[0]['onHeld']>();
        const outcome = holdPluginSurfaceAction({ requestId: 'delete', pluginId: 'happier.triage', onHeld, departureSignals: [departure.signal],
            accountSignal: account.signal, accountIsCurrent: () => !account.signal.aborted });
        account.abort();
        departure.abort();
        onHeld.mock.calls[0]![0].send();
        await expect(outcome).resolves.toBe('dropped');
    });
});

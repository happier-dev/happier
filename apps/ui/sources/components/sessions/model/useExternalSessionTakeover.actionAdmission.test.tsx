import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { EXTERNAL_SESSION_TAKEOVER_START_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { LinkedExternalSessionV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import { ExternalSessionTakeoverStartInputV1Schema } from '@happier-dev/protocol/sessions/external/operationActionSchemasV1';
import { EXTERNAL_SESSION_OPERATION_TIMELINES_V1, ExternalSessionOperationProgressV1Schema } from '@happier-dev/protocol/sessions/external/operationV1';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { act, createModalModuleMock, renderHook, standardCleanup } from '@/dev/testkit';
import { createHydratedPlainMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSessionActionFixture, installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import {
    captureServerCredentialAccountScopeLifetime,
    resolveServerCredentialAccountScope,
} from '@/sync/domains/scope/serverCredentialAccountScope';
import { settingsParse } from '@/sync/domains/settings/settings';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const modal = createModalModuleMock({ confirmResult: true });
vi.mock('@/modal', () => modal.module);
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
let answerRpc: Parameters<typeof installSessionActionRpcBoundary>[0];
const requests = installSessionActionRpcBoundary((request, context) => answerRpc(request, context));
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { useExternalSessionTakeover } = await import('./useExternalSessionTakeover');

const machineId = 'takeover-machine';
const accountId = 'takeover-account';
const sessionId = 'takeover-session';
const serverUrl = 'https://takeover-actions.test';
const targetDirectory = '/selected/workspace';
const link = {
    v: 1, agentId: 'codex', machineId, remoteSessionId: 'remote-session',
    source: { kind: 'codexHome', home: 'user' }, linkedAtMs: 1_000,
    qualifiedIdentity: {
        v: 1, agent: { pluginId: 'happier.codex', localId: 'codex' },
        source: { kind: 'codexHome', contractVersion: 1 },
    },
} satisfies LinkedExternalSessionV1;
const status = {
    ok: true as const, machineOnline: true, runnerActive: false, activity: 'idle' as const,
    canTakeOverDirect: true, canTakeOverPersist: true, canForceStop: false,
};
let serverId: string;
let startRefusal: { code: 'external_process_active'; message: string } | undefined;
let awaitingRecovery = false;
const isResume = (request: Readonly<{ method: string }>) =>
    request.method === `${machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_OPERATION_RESUME}`;
const startRequests = () => requests.filter(request => !isResume(request));
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

function installActionSetting(enabled: boolean) {
    const settings = AccountSettingsSchema.parse({ actionsSettingsV1: {
        v: 1, actions: { [EXTERNAL_SESSION_TAKEOVER_START_ACTION_ID]: { enabled, approvalRequiredSurfaces: ['ui'] } },
    } });
    homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 1 } });
    storage.setState({ settings: settingsParse(settings) });
}

function installLinkedSession() {
    installSessionActionFixture({ homes, storage, serverId,
        session: { id: sessionId, active: false, metadata: { path: '/repo', host: 'tester.local', machineId, externalSessionV1: link } } });
}

function mount(options: Readonly<{
    accountLifetime?: ServerAccountScopeLifetime;
    refreshNow?: () => Promise<typeof status>;
    isOwnRun?: boolean;
    conversationDirectory?: string;
}> = {}) {
    const refreshNow = options.refreshNow ?? (async () => status);
    const runtime = { externalSessionLink: link, takeoverRequired: true, status, refreshNow, sessionServerId: serverId };
    return renderHook(() => useExternalSessionTakeover({ sessionId, hasWriteAccess: true,
        externalSessionRuntime: runtime, accountLifetime: options.accountLifetime, isOwnRun: options.isOwnRun,
        directorySuggestion: { directory: options.conversationDirectory ?? '/home/user', machineHomeDir: '/home/user',
            isConversationDirectory: options.conversationDirectory !== undefined } }));
}

async function confirmTakeover(
    hook: Awaited<ReturnType<typeof mount>>,
    action: 'direct' | 'persisted',
    options: Readonly<{ viaSend?: boolean; directory?: string }> = {},
) {
    modal.spies.show.mockImplementationOnce(config => {
        expect(config.chrome?.testID).toBe('direct-session-takeover-dialog');
        const choose = config.props?.onResolve;
        if (typeof choose !== 'function') throw new Error('Expected the mounted takeover chooser');
        choose({ action, targetDirectory: options.directory ?? targetDirectory });
        return 'takeover-dialog';
    });
    let accepted: boolean | undefined;
    await act(async () => {
        const current = hook.getCurrent();
        accepted = await (options.viaSend ? current.ensureReadyForSend() : current.requestTakeoverPreflight());
    });
    return accepted;
}

beforeEach(async () => {
    await homes.reset();
    requests.length = 0;
    startRefusal = undefined;
    awaitingRecovery = false;
    modal.spies.alert.mockClear();
    modal.spies.show.mockClear();
    modal.spies.confirm.mockReset().mockResolvedValue(true);
    serverId = await homes.addHome({ name: 'Takeover Action Home', serverUrl, accountId });
    const machine = createPlainMachineRowFixture({ id: machineId, accountId });
    homes.answer(serverId, `/v1/machines/${machineId}`, { body: { machine } });
    homes.answer(serverId, '/v1/machines', { body: [machine] });
    connection = await restoreServerAccountForTest({ serverUrl, accountId, request: homes.request });
    installHomeGovernanceBoundaries(homes);
    storage.getState().activateProfileScope({ serverId, accountId });
    storage.getState().applyMachines([createHydratedPlainMachineFixture({ id: machineId, accountId })], true, { sourceServerId: serverId });
    installLinkedSession();
    installActionSetting(true);
    answerRpc = (request, context) => {
        expect(context.serverUrl).toBe(serverUrl);
        expect(request.method).toBe(`${machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_TAKEOVER_START}`);
        if (startRefusal) return { ok: false, error: startRefusal };
        const { request: intent } = ExternalSessionTakeoverStartInputV1Schema.parse(request.params);
        expect(intent.sessionId).toBe(sessionId);
        expect(intent.source).toEqual({ machineId, remoteSessionId: link.remoteSessionId,
            qualifiedIdentity: link.qualifiedIdentity, linkGeneration: '1000' });
        return { ok: true, progress: ExternalSessionOperationProgressV1Schema.parse({
            v: 1, operationId: 'takeover-operation', revision: 1,
            request: { plan: intent.plan, targetStorageMode: intent.targetStorageMode, targetRuntimeMode: intent.targetRuntimeMode, targetDirectory },
            ...(awaitingRecovery ? { status: 'awaiting_user_resume', retryTargetPhase: 'validating' } : { status: 'running' }),
            phase: 'validating',
            timeline: intent.targetStorageMode === 'persisted'
                ? EXTERNAL_SESSION_OPERATION_TIMELINES_V1.takeover_persisted
                : EXTERNAL_SESSION_OPERATION_TIMELINES_V1.takeover_external_linked,
            updatedAtMs: 1, priorStableStorage: { state: 'machine_only' }, currentStorageState: 'machine_only',
            checkpoint: { sourcePagesRead: 0, stagedItemCount: 0, importedItemCount: 0, requiredItemFailures: {
                total: 0, record: 0, media: 0, conversion: 0, diagnosticsTruncated: false,
            } },
            fence: { kind: 'none' },
        }) };
    };
});
afterEach(async () => {
    standardCleanup();
    await connection?.dispose();
    connection = undefined;
});

it('takes the designed confirmation once, then applies the Action setting to the same persisted takeover', async () => {
    const hook = await mount();
    try {
        expect(await confirmTakeover(hook, 'persisted')).toBe(true);
        expect(startRequests()).toHaveLength(1);
        expect(ExternalSessionTakeoverStartInputV1Schema.parse(startRequests()[0]?.params).request)
            .toMatchObject({ targetStorageMode: 'persisted', targetDirectory });
        expect(modal.spies.confirm).not.toHaveBeenCalled();
        expect(homes.artifacts(serverId).list()).toHaveLength(0);
        installActionSetting(false);
        expect(await confirmTakeover(hook, 'persisted')).toBe(false);
        expect(startRequests()).toHaveLength(1);
        expect(modal.spies.alert).toHaveBeenCalled();
    } finally {
        await hook.unmount();
    }
});

it('preserves selected path bytes and keeps the originating send blocked until the takeover is done', async () => {
    const refreshNow = vi.fn(async () => status);
    const hook = await mount({ refreshNow });
    try {
        expect(await confirmTakeover(hook, 'direct', { viaSend: true, directory: '~/repo ' })).toBe(false);
        expect(startRequests()).toHaveLength(1);
        expect(ExternalSessionTakeoverStartInputV1Schema.parse(startRequests()[0]?.params).request)
            .toMatchObject({ targetStorageMode: 'external-linked', targetDirectory: '/home/user/repo ' });
        expect(refreshNow).toHaveBeenCalledOnce();
        expect(modal.spies.confirm).not.toHaveBeenCalled();
        expect(modal.spies.alert).not.toHaveBeenCalled();
    } finally {
        await hook.unmount();
    }
});

it('allows the waiting Send after takeover completes while the transcript page is still loading', async () => {
    const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
    const transcript = createDeferred<void>();
    const startedPage = vi.fn();
    const send = vi.fn();
    const controller = new AbortController();
    const respond = answerRpc;
    const hook = await mount();
    homes.answer(serverId, `GET /v1/sessions/${sessionId}/messages`, {
        select: () => {
            startedPage();
            return { respondAfter: transcript.promise, body: { messages: [], hasMore: false } };
        },
    });
    answerRpc = (request, context) => {
        const response = respond(request, context) as { ok: true; progress: unknown };
        const progress = ExternalSessionOperationProgressV1Schema.parse({
            ...ExternalSessionOperationProgressV1Schema.parse(response.progress),
            status: 'completed', phase: 'finalizing', currentStorageState: 'hosted',
        });
        installSessionActionFixture({ homes, storage, serverId, session: {
            id: sessionId, active: true, currentStorageState: 'hosted',
            metadata: { path: targetDirectory, host: 'tester.local', machineId },
        } });
        return { ok: true, progress };
    };
    modal.spies.show.mockImplementationOnce(config => {
        const choose = config.props?.onResolve;
        if (typeof choose !== 'function') throw new Error('Expected the mounted takeover chooser');
        choose({ action: 'persisted', targetDirectory });
        return 'takeover-dialog';
    });
    let pending: Promise<void> | undefined;
    try {
        await act(async () => {
            pending = hook.getCurrent().ensureReadyForSend({
                signal: controller.signal, readPresentation: () => null,
            }).then(ready => { if (ready) send(); });
        });
        await vi.waitFor(() => expect(startRequests()).toHaveLength(1));
        expect(modal.spies.alert.mock.calls).toEqual([]);
        await vi.waitFor(() => expect(startedPage).toHaveBeenCalled());
        await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
        expect(startRequests()).toHaveLength(1);
    } finally {
        controller.abort();
        transcript.resolve();
        await act(async () => { await pending; });
        await hook.unmount();
    }
});

it('refuses the chooser intent when its Account differs from the signed-in Home Account', async () => {
    const hook = await mount({ accountLifetime: {
        scope: { serverId, accountId: 'different-account' },
        isCurrent: () => true,
        onRetire: () => ({ dispose() {} }),
    } });
    try {
        expect(await confirmTakeover(hook, 'persisted')).toBe(false);
        expect(requests).toHaveLength(0);
        expect(modal.spies.alert).toHaveBeenCalled();
    } finally {
        await hook.unmount();
    }
});

it('retains the original Session Home and Account when another Home is focused', async () => {
    const resolved = await resolveServerCredentialAccountScope(serverId);
    if (resolved.kind !== 'bound') throw new Error('Expected the owning Home credential');
    const accountLifetime = captureServerCredentialAccountScopeLifetime(resolved);
    const focusedUrl = 'https://other-takeover-home.test';
    const focusedAccount = 'different-account';
    await homes.addHome({ name: 'Focused Home', serverUrl: focusedUrl, accountId: focusedAccount });
    const focused = await restoreServerAccountForTest({ serverUrl: focusedUrl, accountId: focusedAccount, request: homes.request });
    installHomeGovernanceBoundaries(homes);
    // The open Session keeps its list row while another Home is focused.
    installLinkedSession();
    const hook = await mount({ accountLifetime });
    try {
        expect(await confirmTakeover(hook, 'persisted')).toBe(true);
        expect(startRequests()).toHaveLength(1);
        expect(accountLifetime.isCurrent()).toBe(true);
        expect(modal.spies.confirm).not.toHaveBeenCalled();
    } finally {
        await hook.unmount();
        await focused.dispose();
    }
});

it('reuses an uncertain Start key only for the same takeover and renews it after a typed result', async () => {
    const hook = await mount();
    const respond = answerRpc;
    let attempt = 0;
    answerRpc = (request, context) => {
        attempt += 1;
        if (attempt === 1) throw new Error('transport outcome uncertain');
        if (attempt === 2) return { ok: false, error: { code: 'internal_error', message: 'Typed Start refusal' } };
        return respond(request, context);
    };
    try {
        expect(await confirmTakeover(hook, 'persisted')).toBe(false);
        expect(await confirmTakeover(hook, 'persisted')).toBe(false);
        expect(await confirmTakeover(hook, 'persisted')).toBe(true);
        expect(modal.spies.alert).toHaveBeenCalledWith(expect.any(String), 'Typed Start refusal');
        const keys = startRequests().map(request => ExternalSessionTakeoverStartInputV1Schema.parse(request.params).request.idempotencyKey);
        expect(keys).toHaveLength(3);
        expect(keys[0]).toBe(keys[1]);
        expect(keys[1]).not.toBe(keys[2]);
    } finally {
        await hook.unmount();
    }
});

it.each([
    'Takeover idempotency request changed.',
    'Takeover operation is already active.',
])('explains a concurrent takeover to the second device (%s)', async (message) => {
    answerRpc = (request) => {
        expect(request.method).toBe(`${machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_TAKEOVER_START}`);
        return { ok: false, error: { code: 'operation_conflict', message } };
    };
    const hook = await mount();
    try {
        expect(await confirmTakeover(hook, 'persisted')).toBe(false);
        expect(modal.spies.alert).toHaveBeenCalledWith(
            expect.any(String),
            'This conversation is already being taken over on another device.',
        );
    } finally {
        await hook.unmount();
    }
});

it.each(['persisted', 'direct'] as const)('leaves interrupted work for an explicit Resume (%s)', async (action) => {
    awaitingRecovery = true;
    const hook = await mount();
    try {
        expect(await confirmTakeover(hook, action)).toBe(true);
        expect(requests.map(isResume)).toEqual([false]);
        expect(modal.spies.alert).not.toHaveBeenCalled();
    } finally {
        await hook.unmount();
    }
});

it('says why Start was refused, once', async () => {
    startRefusal = { code: 'external_process_active', message: 'busy' };
    const hook = await mount();
    try {
        expect(await confirmTakeover(hook, 'persisted')).toBe(false);
        expect(requests.map(isResume)).toEqual([false]);
        expect(modal.spies.alert).toHaveBeenCalledOnce();
    } finally {
        await hook.unmount();
    }
});

it.each([
    { offered: 'one way for a run of ours', isOwnRun: true, conversationDirectory: targetDirectory, direct: false, importOnly: false, asks: false },
    { offered: 'one way for a run of ours from another computer', isOwnRun: true, conversationDirectory: undefined, direct: false, importOnly: false, asks: true },
    { offered: 'one way for a conversation begun elsewhere', isOwnRun: false, conversationDirectory: targetDirectory, direct: false, importOnly: false, asks: true },
    { offered: 'two ways', isOwnRun: true, conversationDirectory: targetDirectory, direct: true, importOnly: false, asks: true },
    { offered: 'the import alone as well', isOwnRun: true, conversationDirectory: targetDirectory, direct: false, importOnly: true, asks: true },
])('opens the sheet only when it has something to ask: $offered', async ({ isOwnRun, conversationDirectory, direct, importOnly, asks }) => {
    modal.spies.show.mockImplementation(config => {
        config.onRequestClose?.();
        return 'takeover-dialog';
    });
    const hook = await mount({ isOwnRun, conversationDirectory, refreshNow: async () => ({ ...status, canTakeOverDirect: direct }) });
    try {
        let accepted: boolean | undefined;
        await act(async () => {
            accepted = await hook.getCurrent().requestTakeoverPreflight(importOnly ? { importOnly: async () => undefined } : undefined);
        });
        expect(modal.spies.show.mock.calls.map(([config]) => config.props?.target))
            .toMatchObject(asks ? [{ initialDirectory: conversationDirectory ?? '/home/user' }] : []);
        expect(accepted).toBe(!asks);
        expect(startRequests().map(({ params }) => ExternalSessionTakeoverStartInputV1Schema.parse(params).request))
            .toMatchObject(asks ? [] : [{ targetStorageMode: 'persisted', targetDirectory }]);
    } finally {
        await hook.unmount();
    }
});

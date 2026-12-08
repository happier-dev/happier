import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { LinkedExternalSessionV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import { ExternalSessionMaterializeStartInputV1Schema } from '@happier-dev/protocol/sessions/external/operationActionSchemasV1';
import { ExternalSessionOperationProgressV1Schema } from '@happier-dev/protocol/sessions/external/operationV1';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { act, createDeferred, createModalModuleMock, renderHook, standardCleanup } from '@/dev/testkit';
import { createHydratedPlainMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSessionActionFixture, installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const modal = createModalModuleMock({ confirmResult: true });
vi.mock('@/modal', () => modal.module);
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
let answerRpc: Parameters<typeof installSessionActionRpcBoundary>[0];
const requests = installSessionActionRpcBoundary((request, context) => answerRpc(request, context));
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { useExternalSessionMaterialize } = await import('./useExternalSessionMaterialize');
const { t } = await import('@/text');

const actionId = 'sessions.external.materialize.start';
const machineId = 'materialize-machine';
const accountId = 'materialize-account';
const sessionId = 'materialize-session';
const serverUrl = 'https://materialize-actions.test';
const link = {
    v: 1, agentId: 'codex', machineId, remoteSessionId: 'remote-session',
    source: { kind: 'codexHome', home: 'user' }, linkedAtMs: 1_000,
} satisfies LinkedExternalSessionV1;
const progress = ExternalSessionOperationProgressV1Schema.parse({
    v: 1, operationId: 'materialize-operation', revision: 1,
    request: { plan: 'materialize', targetStorageMode: 'external-linked', targetRuntimeMode: null },
    status: 'running', phase: 'validating', timeline: ['validating', 'staging', 'importing', 'publishing'],
    updatedAtMs: 1, priorStableStorage: { state: 'machine_only' }, currentStorageState: 'machine_only',
    checkpoint: { sourcePagesRead: 0, stagedItemCount: 0, importedItemCount: 0, requiredItemFailures: {
        total: 0, record: 0, media: 0, conversion: 0, diagnosticsTruncated: false,
    } },
    fence: { kind: 'none' },
});
const onlineStatus = {
    ok: true as const, machineOnline: true, runnerActive: true, activity: 'running' as const,
    canTakeOverDirect: false, canTakeOverPersist: false, canForceStop: false,
};
let serverId: string;
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

function installActionSetting(enabled: boolean) {
    const settings = AccountSettingsSchema.parse({ actionsSettingsV1: {
        v: 1, actions: { [actionId]: { enabled } },
    } });
    homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 1 } });
    storage.setState({ settings });
}

function mount(refreshNow = vi.fn(async () => onlineStatus)) {
    const runtime = { externalSessionLink: link, status: onlineStatus, refreshNow, sessionServerId: serverId };
    return renderHook(() => useExternalSessionMaterialize({ sessionId, hasWriteAccess: true, externalSessionRuntime: runtime }));
}

beforeEach(async () => {
    await homes.reset();
    requests.length = 0;
    modal.spies.alert.mockClear();
    modal.spies.confirm.mockReset().mockResolvedValue(true);
    serverId = await homes.addHome({ name: 'Materialize Action Home', serverUrl, accountId });
    const machine = createPlainMachineRowFixture({ id: machineId, accountId });
    homes.answer(serverId, `/v1/machines/${machineId}`, { body: { machine } });
    homes.answer(serverId, '/v1/machines', { body: [machine] });
    connection = await restoreServerAccountForTest({ serverUrl, accountId, request: homes.request });
    installHomeGovernanceBoundaries(homes);
    storage.getState().activateProfileScope({ serverId, accountId });
    storage.getState().applyMachines([createHydratedPlainMachineFixture({ id: machineId, accountId })], true, { sourceServerId: serverId });
    installSessionActionFixture({ homes, storage, serverId,
        session: { id: sessionId, active: false, metadata: { path: '/repo', host: 'tester.local', machineId, externalSessionV1: link } } });
    installActionSetting(true);
    answerRpc = (request, context) => {
        expect(context.serverUrl).toBe(serverUrl);
        expect(request.method).toBe(`${machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_MATERIALIZE_START}`);
        expect(ExternalSessionMaterializeStartInputV1Schema.parse(request.params).request.sessionId).toBe(sessionId);
        return { ok: true, progress };
    };
});
afterEach(async () => {
    standardCleanup();
    await connection?.dispose();
    connection = undefined;
});

describe('footer materialization through the Action front door', () => {
    it('passes the exact Start progress to Continue and applies the Account Action setting to the same press', async () => {
        const hook = await mount();
        try {
            await act(async () => expect(await hook.getCurrent().requestMaterialize()).toEqual(progress));
            expect(requests).toHaveLength(1);
            expect(modal.spies.confirm).not.toHaveBeenCalled();

            installActionSetting(false);
            await act(async () => expect(await hook.getCurrent().requestMaterialize()).toBeNull());
            expect(requests).toHaveLength(1);
            expect(modal.spies.alert).toHaveBeenCalled();
        } finally {
            await hook.unmount();
        }
    });

    it('does not release a Continue receipt after the mounted footer retires', async () => {
        const issued = createDeferred<void>();
        const response = createDeferred<{ ok: true; progress: typeof progress }>();
        answerRpc = () => {
            issued.resolve();
            return response.promise;
        };
        const hook = await mount();
        let pending: ReturnType<ReturnType<typeof hook.getCurrent>['requestMaterialize']> | undefined;
        await act(async () => {
            pending = hook.getCurrent().requestMaterialize();
            await issued.promise;
        });
        await hook.unmount();
        response.resolve({ ok: true, progress });
        expect(await pending).toBeNull();
        expect(modal.spies.alert).not.toHaveBeenCalled();
    });

    it('lets Start settle even when a separate status refresh could not read the source', async () => {
        const refreshNow = vi.fn(async () => { throw new Error('status unavailable'); });
        const hook = await mount(refreshNow);
        try {
            await act(async () => expect(await hook.getCurrent().requestMaterialize()).toEqual(progress));
            expect(requests).toHaveLength(1);
            expect(refreshNow).not.toHaveBeenCalled();
        } finally {
            await hook.unmount();
        }
    });

    it('presents the typed Start refusal and retries the same intent', async () => {
        const success = answerRpc;
        answerRpc = () => ({ ok: false, error: { code: 'operation_conflict', message: 'daemon-private-detail' } });
        const hook = await mount();
        try {
            await act(async () => expect(await hook.getCurrent().requestMaterialize()).toBeNull());
            expect(modal.spies.alert).toHaveBeenCalledWith(t('common.error'), t('externalSessions.operationActionErrorConflict'));
            answerRpc = success;
            await act(async () => expect(await hook.getCurrent().requestMaterialize()).toEqual(progress));
            const first = ExternalSessionMaterializeStartInputV1Schema.parse(requests[0]?.params);
            expect(ExternalSessionMaterializeStartInputV1Schema.parse(requests[1]?.params)).toEqual(first);
        } finally {
            await hook.unmount();
        }
    });
});

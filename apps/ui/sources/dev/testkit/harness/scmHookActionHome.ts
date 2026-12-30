import { expect, vi } from 'vitest';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { SCM_GIT_ACTION_SPECS } from '@happier-dev/protocol/actions/scmGitActionSpecs';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture } from '../fixtures/sessionFixtures';
import { createHydratedPlainMachineFixture } from '../fixtures/machineFixtures';
import { createEmptyAccountBootstrapHttpResponse } from '../fixtures/accountBootstrapHttpBoundary';
import { installSessionOpsNetworkBoundary } from './sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from './syncSingletonLoader';

export async function installScmHookActionHome() {
    const boundary = await installSessionOpsNetworkBoundary();
    await loadSyncSingletonForTests();
    const { serveSessionActionHome } = await import('./sessionActionHome');
    const { storage } = await import('@/sync/domains/state/storage');
    const { resetScopedMachineTransportCacheForTests } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool');
    const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
    const { resetServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
    const activeHome = { key: 'scm', serverUrl: 'https://scm-hooks.example.test',
        serverIdentityId: 'srv_scm_hooks', accountId: 'scm-account' } as const;
    const otherHome = { key: 'other', serverUrl: 'https://scm-hooks-other.example.test',
        serverIdentityId: 'srv_scm_hooks_other', accountId: 'scm-other-account' } as const;
    const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
    type HomeKey = typeof activeHome.key | typeof otherHome.key;
    const machineId = 'machine-1';
    const rpc = vi.fn<(sessionId: string, method: string, request: unknown) => Promise<unknown>>();
    const otherRpc = vi.fn<typeof rpc>();
    const actionsSettingsV1 = ActionsSettingsV1Schema.parse({ v: 1, actions: {},
        approvalWaivedSurfaces: Object.fromEntries(SCM_GIT_ACTION_SPECS.map(spec => [spec.id, ['ui']])),
    });
    let home: Awaited<ReturnType<typeof serveSessionActionHome>> | undefined;
    const sessionRecords = new Map<HomeKey, ReturnType<typeof createPlainSessionCurrentProjectionRecordFixture>>();
    return {
        rpc,
        otherRpc,
        async start({ dualHome = false }: { dualHome?: boolean } = {}) {
            boundary.resetRequests();
            rpc.mockReset();
            otherRpc.mockReset();
            sessionRecords.clear();
            resetScopedMachineTransportCacheForTests();
            const scopes = dualHome ? [otherHome, activeHome] : [activeHome];
            for (const { serverUrl, accountId, serverIdentityId } of scopes) {
                await boundary.addHome(serverUrl, accountId, { serverIdentityId });
            }
            home = await serveSessionActionHome({
                homes: scopes.map(scope => ({ ...scope, currentAccount: true, settings: { actionsSettingsV1 } })),
                route: async request => {
                    const sessionRecord = sessionRecords.get(request.home === otherHome.key ? otherHome.key : activeHome.key);
                    if (request.path === '/v2/sessions' || request.path === '/v2/sessions/active') {
                        return Response.json({ sessions: sessionRecord ? [sessionRecord] : [], nextCursor: null, hasNext: false });
                    }
                    if (sessionRecord && request.path === `/v2/sessions/${sessionRecord.id}`) return Response.json({ session: sessionRecord });
                    const init = { method: request.method, headers: request.headers,
                        ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }), signal: request.signal };
                    if (request.path === '/v1/machines' || request.path.startsWith('/v1/machines/')) {
                        return await boundary.request(request.url, init);
                    }
                    return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search, init) ?? undefined;
                },
            });
            boundary.setRpcResponder(async request => {
                const isOtherHome = request.serverUrl === otherHome.serverUrl;
                const sessionRecord = sessionRecords.get(isOtherHome ? otherHome.key : activeHome.key);
                if (!sessionRecord) throw new Error('No checkout session fixture has been published for this Home');
                expect(request.targetId).toBe(machineId);
                const decoded = await socketRpcCodec.decodeRequestParams({ mode: 'plain' }, request.payload,
                    `${request.targetId}:${request.method}`);
                const result = await (isOtherHome ? otherRpc : rpc)(sessionRecord.id, request.method, decoded.params);
                return socketRpcCodec.encodeResponse({ mode: 'plain' }, result, decoded.callId);
            });
        },
        publishCheckout(sessionId: string, workspace: string, key: HomeKey = activeHome.key) {
            const scope = home?.homes[key];
            if (!scope) throw new Error('Checkout Home has not started');
            const serverId = scope.id;
            const accountId = (key === otherHome.key ? otherHome : activeHome).accountId;
            const metadata = { path: workspace, host: 'tester.local', machineId };
            sessionRecords.set(key, createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, active: true, metadata }));
            const machine = createHydratedPlainMachineFixture({ id: machineId, accountId, machine: { activeAt: Date.now() } });
            const session = createSessionFixture({ id: sessionId, serverId, active: true, metadata });
            storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
            if (key === activeHome.key) {
                storage.setState({ sessions: { [sessionId]: session } });
            } else {
                storage.getState().applyServerScopedSessionListRows(serverId, [buildSessionListRenderableFromSession(session)],
                    { source: 'ordinary', mode: 'replace' });
            }
            return serverId;
        },
        async stop() {
            await serverScopedRpcSocketPool.stopAll();
            await resetServerReachabilitySupervisors();
            await home?.dispose();
            home = undefined;
        },
        dispose: () => boundary.dispose(),
    };
}

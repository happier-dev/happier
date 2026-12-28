import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HOSTED_ANALYTICS_WATCH_EVENT_V1, HostedAnalyticsWatchV1Schema } from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';

import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';

const url = 'https://live-reads.example.test';
const header = 'x-happier-home-client-certificate-admission';
const device = vi.hoisted(() => ({ bindingId: 'original' }));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    homeClientCertificateNative: {
        prepareBinding: async (origin: string) => origin === url
            ? { status: 'ready', bindingId: device.bindingId } : { status: 'unbound' },
        startEndpoint: async (_origin: string, bindingId: string) => ({
            handle: bindingId, capability: bindingId, port: 0, direct: true,
        }),
        stopEndpoint: async () => {},
        isEndpointListening: async () => true,
        commitTrial: async () => {
            const previousBindingId = device.bindingId;
            device.bindingId = 'replacement';
            return { status: 'committed', previousBindingId };
        },
    },
}));

const boundary = await installSessionOpsNetworkBoundary();
const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
const { resetServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
const { commitVerifiedHomeClientCertificate } = await import('@/sync/runtime/homeClientCertificates/runtime');
const { createHomeCertificateAttempt } = await import('@/sync/runtime/homeClientCertificates/selection');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { createUiSessionWaitIdleActionDep } = await import('@/sync/ops/actions/sessionWaitIdleActionDeps');
const { observeHostedAnalyticsChanges } = await import('@/sync/api/deployments/observeHostedAnalyticsChanges');

let protectedHome: Awaited<ReturnType<typeof boundary.addHome>>;
let serve: (path: string, binding: string) => Response | null;

beforeEach(async () => {
    device.bindingId = 'original';
    boundary.resetRequests();
    const focused = await boundary.addHome('https://focused-reads.example.test', 'focused-account');
    protectedHome = await boundary.addHome(url, 'secondary-account');
    await setActiveServerId(focused.id);
    serve = () => null;
    boundary.setHttpResponder(async (input, init) => {
        const target = new URL(String(input));
        if (target.origin !== url) return null;
        if (target.pathname === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
        const binding = new Headers(init?.headers).get(header) ?? '';
        if (binding !== device.bindingId) return new Response('No required SSL certificate was sent', { status: 400 });
        return serve(target.pathname, binding);
    });
    boundary.setSocketConfigurator(({ socket }) => { socket.id = `socket-${boundary.socketBoundaries.length}`; });
});
afterEach(async () => {
    await serverScopedRpcSocketPool.stopAll();
    await resetServerReachabilitySupervisors();
});
afterAll(() => boundary.dispose());

async function replaceCertificate() {
    await expect(commitVerifiedHomeClientCertificate(url, createHomeCertificateAttempt(url, 'trial'))).resolves.toBeNull();
}

it('reads completion missed while the held secondary Session socket was retired', async () => {
    const sessionId = 'session-in-flight';
    const snapshots: string[] = [];
    const activityReads: string[] = [];
    serve = (path, binding) => {
        if (path === `/v2/sessions/${sessionId}`) {
            snapshots.push(binding);
            return Response.json(createPlainSessionByIdResponseFixture(createSessionFixture({
                id: sessionId, active: true, encryptionMode: 'plain',
                latestTurnStatus: binding === 'original' ? 'in_progress' : 'completed',
                latestTurnStatusObservedAt: 1, pendingCount: 0,
                pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
            })));
        }
        if (path === `/v1/sessions/${sessionId}/messages`) {
            activityReads.push(binding);
            return Response.json({
                messages: [], hasMore: false, activity: {
                    pendingCount: 0, pendingBlockedCount: 0, pendingBlockedNoEffectCount: 0,
                    pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
                    latestTurnStatus: binding === 'original' ? 'in_progress' : 'completed',
                },
            });
        }
        return null;
    };
    const controller = new AbortController();
    const account = await captureLazyActionAccountContext(protectedHome.id, controller.signal);
    const result = createUiSessionWaitIdleActionDep(account)({ sessionId, timeoutSeconds: 30, signal: controller.signal });
    void result.catch(() => undefined);
    try {
        await vi.waitFor(() => {
            expect(boundary.socketBoundaries.some(dial => dial.serverUrl === url && dial.socket.connected)).toBe(true);
            expect(activityReads).toEqual(['original']);
        });
        await replaceCertificate();
        await vi.waitFor(() => expect(snapshots.filter(value => value === 'replacement')).toEqual(['replacement']));
        await expect(result).resolves.toMatchObject({ ok: true, sessionId });
        // The Account feed's first connection may read the old state once more.
        expect([...new Set(snapshots)]).toEqual(['original', 'replacement']);
        expect([...new Set(activityReads)]).toEqual(['original', 'replacement']);
    } finally {
        controller.abort();
        await result.catch(() => undefined);
        account.dispose();
    }
});

it('catches up Hosted Analytics once when its pooled secondary Home certificate is replaced', async () => {
    const watched = vi.fn();
    boundary.setSocketAckResponder(async ({ event, payload }) => {
        if (event !== HOSTED_ANALYTICS_WATCH_EVENT_V1) return null;
        watched(HostedAnalyticsWatchV1Schema.parse(payload));
        return { ok: true };
    });
    const account = await captureLazyActionAccountContext(protectedHome.id);
    const caughtUp = vi.fn();
    const stop = observeHostedAnalyticsChanges({
        lifetime: account.accountLifetime, serverId: 'analytics-source', environmentId: 'environment',
    }, caughtUp);
    try {
        await vi.waitFor(() => {
            expect(watched).toHaveBeenCalledTimes(1);
            expect(caughtUp).toHaveBeenCalledTimes(1);
        });
        await replaceCertificate();
        await vi.waitFor(() => {
            expect(watched).toHaveBeenCalledTimes(2);
            expect(caughtUp).toHaveBeenCalledTimes(2);
        });
        expect(watched.mock.calls[1]?.[0]).toMatchObject({
            serverId: 'analytics-source', environmentId: 'environment', active: true,
        });
        expect(boundary.socketBoundaries.map(dial => dial.serverUrl)).toEqual([url, url]);
    } finally {
        stop();
        account.dispose();
    }
});

it('carries a Hosted Analytics watch refusal and retries on the same socket', async () => {
    let allowWatch = false;
    boundary.setSocketAckResponder(async ({ event, payload }) => {
        if (event !== HOSTED_ANALYTICS_WATCH_EVENT_V1) return null;
        if (!HostedAnalyticsWatchV1Schema.parse(payload).active || allowWatch) return { ok: true };
        return { ok: false, code: 'hosted_analytics_watch_unavailable' };
    });
    const account = await captureLazyActionAccountContext(protectedHome.id);
    const refresh = vi.fn();
    const watchResult = vi.fn<(code: string | null, retry: () => void) => void>();
    const stop = observeHostedAnalyticsChanges({
        lifetime: account.accountLifetime, serverId: 'analytics-source', environmentId: 'environment',
    }, refresh, watchResult);
    try {
        await vi.waitFor(() => {
            expect(refresh).toHaveBeenCalledTimes(1);
            expect(watchResult).toHaveBeenCalledWith('hosted_analytics_watch_unavailable', expect.any(Function));
        });
        allowWatch = true;
        watchResult.mock.calls[0]![1]();
        await vi.waitFor(() => {
            expect(refresh).toHaveBeenCalledTimes(2);
            expect(watchResult).toHaveBeenLastCalledWith(null, expect.any(Function));
        });
        expect(boundary.socketBoundaries.map(dial => dial.serverUrl)).toEqual([url]);
    } finally {
        stop();
        account.dispose();
    }
});

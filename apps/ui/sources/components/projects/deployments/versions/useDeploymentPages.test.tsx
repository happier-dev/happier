import * as React from 'react';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { DeploymentPlatformContentV1Schema } from '@happier-dev/protocol/deployments/deploymentReceiptContentV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import type { createDeploymentReadTransport } from '../deploymentReadTransport';
import { TelemetryCaptureTransportContext, type HostedAnalyticsQuery, type TelemetryCaptureInvoke } from '../telemetryCaptureReads';
import { useDeploymentPages } from './useDeploymentPages';

const transport = vi.hoisted(() => ({
    readEnvironment: vi.fn<ReturnType<typeof createDeploymentReadTransport>['readEnvironment']>(),
    readReceipt: vi.fn<ReturnType<typeof createDeploymentReadTransport>['readReceipt']>(),
}));

vi.mock('../deploymentReadTransport', () => ({ createDeploymentReadTransport: () => transport }));

const stagingId = 'environment-staging';
const productionId = 'environment-production';
const projectSourceId = 'source-app';
const publicAddress = 'https://staging.example.test';

function environment(id: string, placement: 'hosted' | 'machine' | 'off') {
    const detail = createDeploymentEnvironmentDetailV1();
    const runtimeTargetLink = createDeploymentTargetLinkHeaderV1({ environmentId: id });
    return createDeploymentEnvironmentDetailV1({
        environment: createDeploymentEnvironmentHeaderV1({ id, projectSourceId,
            ...(placement === 'off' ? {} : { telemetryPlacement: placement }),
            ...(placement === 'machine' ? { telemetryMachineId: 'collector' } : {}) }),
        content: { ...detail.content, telemetry: { events: placement !== 'off' } },
        targetLinks: [{ ...detail.targetLinks[0]!, targetLink: runtimeTargetLink }],
    });
}

function fixture(queryHostedAnalytics: HostedAnalyticsQuery, invoke?: TelemetryCaptureInvoke) {
    const lifetime: ServerAccountScopeLifetime = {
        scope: { serverId: 'home', accountId: 'account-owner' },
        isCurrent: () => true,
        onRetire: () => ({ dispose() {} }),
    };
    const receipt = createDeploymentReceiptDetailV1({ content: DeploymentPlatformContentV1Schema.parse({
        sourceIntent: { kind: 'repository', projectSourceId, sourceRevision: 1, sha: 'b'.repeat(40) },
        sourceMethod: 'gitIntegration', machines: [], images: [], machineResults: [], steps: [],
        platform: { targetLinkRevision: 1,
            credentialPrincipal: { kind: 'account', accountId: 'account-owner',
                purpose: { consumer: { pluginId: 'acme.deploy', localId: 'deploy' }, purpose: 'deploy' },
                target: { kind: 'account', account: { service: { pluginId: 'acme.deploy', localId: 'account' }, accountId: 'provider' } } },
            providerIdentity: { providerAccountId: 'provider', providerResourceId: 'project', providerEnvironment: 'production' },
            providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
            observation: { v: 1, state: 'succeeded', observedAtMs: 2000, urls: [publicAddress] },
        },
    }) });
    transport.readEnvironment.mockImplementation(async (_scope, id) => ({
        ok: true, value: environment(id, id === stagingId ? (invoke ? 'machine' : 'hosted') : 'off'),
    }));
    transport.readReceipt.mockImplementation(async (_scope, id) => id === stagingId
        ? { ok: true, value: receipt } : { ok: false, failure: { code: 'not_found', retryable: false } });
    const wrapper = ({ children }: React.PropsWithChildren) => (
        <TelemetryCaptureTransportContext.Provider value={{ queryHostedAnalytics, invoke }}>
            {children}
        </TelemetryCaptureTransportContext.Provider>
    );
    return renderHook((environmentId: string) => useDeploymentPages(lifetime, { projectSourceId, environmentId }),
        { wrapper, initialProps: stagingId });
}

afterEach(async () => {
    await standardCleanup();
    vi.restoreAllMocks();
    vi.resetAllMocks();
});

describe('useDeploymentPages', () => {
    it('reads the public address and every measured Analytics page in the same seven-day window', async () => {
        const now = 1_800_000_000_000;
        vi.spyOn(Date, 'now').mockReturnValue(now);
        const query = vi.fn<HostedAnalyticsQuery>();
        const first = Array.from({ length: 8 }, (_, index) => ({ key: `/page-${index}`, events: 100, uniqueActors: 12 - index }));
        query.mockResolvedValueOnce({ rows: [...first, { key: '/anonymous', events: 3, uniqueActors: null }], hasMore: true });
        query.mockResolvedValueOnce({ rows: [{ key: '/anonymous', events: 3, uniqueActors: null },
            { key: '/offer', events: 4, uniqueActors: 2 }], hasMore: false });
        const hook = await fixture(query);

        await vi.waitFor(() => expect(hook.getCurrent()).toEqual({
            status: 'ready', address: publicAddress,
            pages: [...first.map(row => ({ path: row.key, title: null, visitorsPerWeek: row.uniqueActors })),
                { path: '/offer', title: null, visitorsPerWeek: 2 }],
        }));
        const window = { environmentId: stagingId, since: now - 7 * 24 * 60 * 60 * 1000, until: now, dimension: { kind: 'path' } };
        expect(query.mock.calls.map(([request]) => request)).toEqual([
            expect.objectContaining({ operation: 'breakdown', input: expect.objectContaining(window) }),
            expect.objectContaining({ operation: 'breakdown', input: expect.objectContaining({ ...window, offset: 8 }) }),
        ]);
    });

    it('drops a pending answer when the chosen Environment switches to one without Analytics', async () => {
        const pending = createDeferred<unknown>();
        const query = vi.fn<HostedAnalyticsQuery>(() => pending.promise);
        const hook = await fixture(query);
        await vi.waitFor(() => expect(query).toHaveBeenCalled());

        await hook.rerender(productionId);
        await vi.waitFor(() => expect(hook.getCurrent()).toEqual({ address: null, status: 'notCounted', pages: [] }));
        expect(query.mock.calls[0]?.[0].signal?.aborted).toBe(true);
        await act(async () => pending.resolve({ rows: [{ key: '/staging', events: 2, uniqueActors: 1 }], hasMore: false }));
        expect(hook.getCurrent()).toEqual({ address: null, status: 'notCounted', pages: [] });
        expect(query).toHaveBeenCalledTimes(1);
    });

    it('reports an Analytics failure while preserving the address for manual entry', async () => {
        const query = vi.fn<HostedAnalyticsQuery>().mockRejectedValue(new Error('Analytics unreachable'));
        const hook = await fixture(query);
        await vi.waitFor(() => expect(hook.getCurrent()).toEqual({ address: publicAddress, status: 'failed', pages: [] }));
    });

    it('reads the chosen collector when the Environment uses Machine Analytics', async () => {
        const query = vi.fn<HostedAnalyticsQuery>();
        const invoke = vi.fn<TelemetryCaptureInvoke>().mockResolvedValue({
            rows: [{ key: '/offer', events: 3, uniqueActors: 1 }], hasMore: false,
        });
        const hook = await fixture(query, invoke);

        await vi.waitFor(() => expect(hook.getCurrent().pages).toEqual([{ path: '/offer', title: null, visitorsPerWeek: 1 }]));
        expect(invoke).toHaveBeenCalledWith(expect.objectContaining({ collectorMachineId: 'collector',
            input: expect.objectContaining({ environmentId: stagingId, dimension: { kind: 'path' } }) }));
        expect(query).not.toHaveBeenCalled();
    });
});

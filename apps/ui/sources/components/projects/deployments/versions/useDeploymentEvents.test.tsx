import * as React from 'react';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DeploymentVersionDraftV1Schema, type DeploymentVersionDraftV1 } from '@happier-dev/protocol';
import { PAGE_EVENT_MISSING_ANALYTICS_NAME_V1 } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import type { createDeploymentReadTransport } from '../deploymentReadTransport';
import type { HostedAnalyticsQuery } from '../telemetryCaptureReads';
import { projectDeploymentVersionReadRow } from './deploymentVersionReadRow';

const transport = vi.hoisted(() => ({
    readEnvironment: vi.fn<ReturnType<typeof createDeploymentReadTransport>['readEnvironment']>(),
    listVersionRows: vi.fn<NonNullable<ReturnType<typeof createDeploymentReadTransport>['listVersionRows']>>(),
}));
vi.mock('../deploymentReadTransport', () => ({ createDeploymentReadTransport: () => transport }));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { TelemetryCaptureTransportContext } = await import('../telemetryCaptureReads');
const { useDeploymentEvents } = await import('./useDeploymentEvents');

const environmentId = 'production';
const projectSourceId = 'offer-source';
const serverIdentityId = `srv_${'7'.repeat(32)}`;
const demand = { mounted: true, visible: true, focused: true };
const missingName = PAGE_EVENT_MISSING_ANALYTICS_NAME_V1;
const address = 'https://shop.example/offer';
const pageEvents = [{ versionId: 'original', ruleId: 'show-offer', name: 'offer_opened',
    meaning: 'Offer opened', address, pathIndex: 0 }];

function version(environmentId: string, key: string, draft: Partial<DeploymentVersionDraftV1>) {
    const serving = { originalVersionId: 'original', versions: [], rules: [], allowedOrigins: [], test: null };
    return projectDeploymentVersionReadRow({
        mayChange: true, environmentId, environmentName: environmentId, production: environmentId === 'production',
        key, revision: 1, serving, content: null, changedAtMs: 1, lastAskedOnDay: null,
    }, serving, DeploymentVersionDraftV1Schema.parse({ title: null, sentence: null, choices: [], ...draft }));
}

function arrival(name: string, lastArrivedAtMs: number) {
    return { name, count: 1, days: [0, 0, 0, 0, 0, 0, 1], lastArrivedAtMs };
}

function comparison(goal: string, limit: string, furtherGoals: readonly string[] = []): NonNullable<DeploymentVersionDraftV1['testReading']> {
    const measure = (id: string, event: string) => ({
        id, kind: 'frequency' as const, unit: 'count', direction: 'higher' as const, windowMs: 1000, step: { event },
    });
    return { decision: 'manual', comparison: {
        versions: [{ version: 'original', share: 5000, needed: null }, { version: 'challenger', share: 5000, needed: null }],
        goal: measure('goal', goal), furtherGoals: furtherGoals.map((event, index) => measure(`further:${index}`, event)), limits: [{ measure: measure('limit:0', limit), permittedWorsening: 0 }],
    } };
}

async function fixture(queryHostedAnalytics: HostedAnalyticsQuery) {
    const accountId = 'events-owner';
    const serverId = await homes.addHome({
        name: 'Events Home', serverUrl: 'https://deployment-events.test', serverIdentityId,
        accountId, currentAccount: true, accountEncryptionMode: 'plain',
    });
    const lifetime: ServerAccountScopeLifetime = { scope: { serverId, accountId },
        isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    transport.readEnvironment.mockResolvedValue({ ok: true, value: createDeploymentEnvironmentDetailV1({
        environment: createDeploymentEnvironmentHeaderV1({ id: environmentId, projectSourceId,
            serverId: serverIdentityId, telemetryPlacement: 'hosted', runtimeTargetLinkId: undefined }),
        targetLinks: [],
    }) });
    const value: React.ContextType<typeof TelemetryCaptureTransportContext> = {
        queryHostedAnalytics, observeHostedChanges: (_scope, invalidate) => { invalidate(); return () => {}; },
    };
    const wrapper = ({ children }: React.PropsWithChildren) => (
        <TelemetryCaptureTransportContext.Provider value={value}>{children}</TelemetryCaptureTransportContext.Provider>
    );
    return renderHook(() => useDeploymentEvents(lifetime, { projectSourceId, environmentId }, demand), { wrapper });
}

afterEach(async () => {
    await standardCleanup();
    await homes.reset();
    vi.resetAllMocks();
});

describe('Deployment Events', () => {
    it('keeps a saved page event waiting for its first arrival', async () => {
        transport.listVersionRows.mockResolvedValue({ ok: true, value: { items: [version(environmentId, 'offer', { pageEvents })] } });
        const hook = await fixture(async () => ({ events: [], hasMore: false }));
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'ready', items: [{
            name: 'offer_opened', meaning: 'Offer opened', source: 'page', place: { address, key: 'offer' },
            total: 0, lastArrivedAtMs: null, waitsForFirst: true, missing: null,
        }] }));
    });

    it('keeps saying where and when a visitor missed the part after somebody else pressed it, and hides version telemetry', async () => {
        transport.listVersionRows.mockResolvedValue({ ok: true, value: { items: [version(environmentId, 'offer', { pageEvents })] } });
        const sinceMs = Date.now() - 1000;
        let lastArrivedAtMs = sinceMs;
        const query: HostedAnalyticsQuery = async ({ input }) => (
            typeof input === 'object' && input !== null && 'pageEventObservations' in input
                ? { events: [], hasMore: false, pageEventObservations: [{ ruleId: 'show-offer', sinceMs }] }
                : { events: [arrival('offer_opened', lastArrivedAtMs), arrival(missingName, sinceMs),
                    arrival('$version_shown', sinceMs + 1), arrival('$version', sinceMs + 1)], hasMore: false, pageEventObservations: [] }
        );
        const hook = await fixture(query);
        await vi.waitFor(() => expect(hook.getCurrent().items).toMatchObject([{ name: 'offer_opened',
            lastArrivedAtMs: sinceMs, waitsForFirst: false, missing: { address, sinceMs, arrivedSince: false } }]));
        // The gap belongs to the visit that had it: a press by somebody else doesn't close it.
        lastArrivedAtMs = sinceMs + 1;
        await act(async () => hook.getCurrent().refresh());
        const expected = [{ name: 'offer_opened', total: 1, lastArrivedAtMs: sinceMs + 1, missing: { address, sinceMs, arrivedSince: true } }];
        expect(hook.getCurrent().items).toMatchObject(expected);
        await hook.unmount();
        const reopened = await fixture(query);
        await vi.waitFor(() => expect(reopened.getCurrent().items).toMatchObject(expected));
    });

    it.each([
        { noticed: 'on the first of the seven days', daysAgo: 6, pressed: true, missing: { arrivedSince: true } },
        { noticed: 'before the seven days', daysAgo: 7, pressed: true, missing: null },
        { noticed: 'before the seven days', daysAgo: 7, pressed: false, missing: { arrivedSince: false } },
    ])('a part noticed missing $noticed (pressed since: $pressed)', async ({ daysAgo, pressed, missing }) => {
        transport.listVersionRows.mockResolvedValue({ ok: true, value: { items: [version(environmentId, 'offer', { pageEvents })] } });
        const now = Date.now(), sinceMs = now - daysAgo * 86_400_000;
        const hook = await fixture(async ({ input }) => (
            typeof input === 'object' && input !== null && 'pageEventObservations' in input
                ? { events: [], hasMore: false, pageEventObservations: [{ ruleId: 'show-offer', sinceMs }] }
                : { events: [arrival('offer_opened', pressed ? now : sinceMs - 1), arrival(missingName, sinceMs)], hasMore: false, pageEventObservations: [] }
        ));
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'ready', failure: null }));
        expect(hook.getCurrent().items).toMatchObject([{ name: 'offer_opened', missing: missing && { address, sinceMs, ...missing } }]);
    });

    it.each([false, true])('uses one published declaration for the event label, place and missing notice (reversed: %s)', async (reversed) => {
        const declaration = (key: string, off: boolean, publishedAtMs: number) => {
            const row = version(environmentId, key, {
                pageEvents: pageEvents.map(event => ({ ...event, meaning: key, ruleId: key, address: address + '/' + key })),
            });
            return { ...row, environment: { ...row.environment, off, publishedAtMs } };
        };
        const items = [declaration('off', true, 300), declaration('published', false, 200), declaration('earlier', false, 100)];
        transport.listVersionRows.mockResolvedValue({ ok: true, value: { items: reversed ? items.slice().reverse() : items } });
        const hook = await fixture(async ({ input }) => (
            typeof input === 'object' && input !== null && 'pageEventObservations' in input
                ? { events: [], hasMore: false, pageEventObservations: [{ ruleId: 'off', sinceMs: 350 }, { ruleId: 'published', sinceMs: 210 }] }
                : { events: [arrival('offer_opened', 205), arrival(missingName, 350)], hasMore: false, pageEventObservations: [] }
        ));
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'ready', items: [{
            name: 'offer_opened', meaning: 'published', place: { key: 'published', address: address + '/published' },
            missing: { address: address + '/published', sinceMs: 210 },
        }] }));
    });

    it('shows every goal and limit once per test in this Environment', async () => {
        transport.listVersionRows.mockResolvedValue({ ok: true, value: { items: [
            version(environmentId, 'offer', { title: 'Offer', testReading: comparison('purchase', 'returns', ['cart', 'purchase']) }),
            version('preview', 'preview-offer', { title: 'Preview offer', testReading: comparison('preview_purchase', 'purchase') }),
        ] } });
        const hook = await fixture(async () => ({ events: [], hasMore: false }));
        await vi.waitFor(() => expect(hook.getCurrent().items.map(({ name, uses }) => ({ name, uses }))).toEqual([
            { name: 'purchase', uses: [{ kind: 'test', id: 'offer', title: 'Offer' }] },
            { name: 'cart', uses: [{ kind: 'test', id: 'offer', title: 'Offer' }] },
            { name: 'returns', uses: [{ kind: 'test', id: 'offer', title: 'Offer' }] },
        ]));
    });

    it('preserves arrivals and the typed refusal when saved versions cannot be read', async () => {
        const failure = { code: 'deployment_access_denied', retryable: false, requestId: 'versions-refused' };
        transport.listVersionRows.mockResolvedValue({ ok: false, failure });
        const hook = await fixture(async () => ({ events: [arrival('purchase', 100)], hasMore: false }));
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({
            status: 'unavailable', failure, items: [{ name: 'purchase', total: 1, lastArrivedAtMs: 100 }],
        }));
    });

    it('settles a count-only reply from an older Home with a typed unavailable result', async () => {
        transport.listVersionRows.mockResolvedValue({ ok: true, value: { items: [] } });
        const query = vi.fn<HostedAnalyticsQuery>().mockResolvedValue({ events: [{ name: 'purchase', count: 1 }], hasMore: false });
        const hook = await fixture(query);
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({
            status: 'unavailable', failure: { code: 'telemetry_arrival_history_unavailable' }, items: [],
        }));
        expect(query).toHaveBeenCalledWith(expect.objectContaining({ input: expect.objectContaining({ arrivalHistory: true }) }));
        expect(query).not.toHaveBeenCalledWith(expect.objectContaining({ input: expect.objectContaining({ pageEventObservations: true }) }));
    });
});

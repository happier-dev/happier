import { expect, it, vi } from 'vitest';
import { PluginError, type PluginServices } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { databaseActionLocalIdV1, TELEMETRY_EVENTS_RETENTION_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { DATABASE_CAPTURE_PLUGIN } from '../manifest.js';
import { localCaptureBackground } from '../background.js';
import { createCaptureSqliteFixture } from '../testing/sqlite.js';

it('serves the same admitted analytics partition to a viewer, Team member and agent', async () => {
    const fixture = createCaptureSqliteFixture();
    const seen: string[] = [];
    const historyReads: (string | undefined)[] = [];
    const privateReads: string[] = [];
    const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
    const address = { serverId: 'home', environmentId: 'shop' };
    let now = 3000;
    let previousAt = 900;
    let previous = true;
    const steps = [{ event: 'view' }, { event: 'buy' }];
    const deploymentDatabases = { admitTelemetryRead: async (input: typeof address) => {
        seen.push(input.environmentId);
        if (input.environmentId !== address.environmentId) throw new PluginError({ code: 'source_access_denied' });
        return { environment: { ...input, revision: 1 }, collectorMachineId: 'collector', capabilities: { events: true },
            readProductAnalytics: async () => {
                privateReads.push(input.environmentId);
                return { eventsEnabled: true, funnel: { revision: 1, steps } };
            } };
    } } as PluginServices['deploymentDatabases'];
    const actions = { execute: async (id: string, input: { cursor?: string; deploymentId?: string }) => {
        if (id === 'deployments.receipts.list') {
            historyReads.push(input.cursor);
            return input.cursor
            ? { ok: true, items: previous ? [{ id: 'previous', operation: 'deploy', settledAtMs: previousAt }] : [], nextCursor: null }
            : { ok: true, items: [{ id: 'repeat', operation: 'deploy', settledAtMs: 2600 },
                { id: 'latest-release', operation: 'deploy', settledAtMs: 2000 }], nextCursor: 'page-2' };
        }
        if (id === 'deployments.receipts.get') return { ok: true,
            investigation: { sourceLabel: { kind: 'repository', sha: (input.deploymentId === 'previous' ? 'b' : 'a').repeat(40) } } };
        throw new Error(`Unexpected host Action: ${id}`);
    } } as unknown as PluginServices['actions'];
    for (const migration of localCaptureBackground.analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
    const store = localCaptureBackground.analyticsStore({ signal: new AbortController().signal, services: { storage } });
    const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
        services: { deploymentDatabases, storage, actions } });
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
        await store.ingest('environment:shop', [
            { id: 'before', at: 1100, name: 'view', actorId: 'a', serviceName: 'app' },
            { id: 'after', at: 2100, name: 'view', actorId: 'a', serviceName: 'app' },
            { id: 'converted', at: 2200, name: 'buy', actorId: 'a', serviceName: 'app' },
        ]);
        const machine = { chosenMachine: { machineId: 'collector', installationId: 'installation' } };
        const selection = { ...address, since: 0, until: 3000, bucketMs: 1000 };
        for (const requesterAccount of [{ accountId: 'owner' }, { accountId: 'team-member' }]) {
            expect(await host.invokeAction('events/trend', selection, { ...machine, requesterAccount })).toMatchObject({ totalEvents: 3 });
        }
        expect(await host.invokeAction('events/trend', selection, { ...machine, requesterAccount: { accountId: 'team-member' },
            surface: 'agent', agentCaller: true, authority: 'account_automation', sessionId: 'agent' })).toMatchObject({ totalEvents: 3 });
        await expect(host.invokeAction('events/trend', { ...selection, environmentId: 'another-account' }))
            .rejects.toMatchObject({ code: 'source_access_denied' });
        expect(seen).toEqual(['shop', 'shop', 'shop', 'another-account']);
        seen.length = 0;
        const retention = databaseActionLocalIdV1(TELEMETRY_EVENTS_RETENTION_ACTION_ID_V1);
        const retentionInput = { ...address, since: 0, until: 3000, dayOffsets: [0, 1] };
        const retained = {
            cohorts: [{ at: 0, actors: 1, retention: [
                { dayOffset: 0, actors: 1, rate: 1 }, { dayOffset: 1, actors: null, rate: null },
            ] }],
            stickiness: { dau: 1, wau: 1, mau: 1, dauOverWau: 1, dauOverMau: 1, wauOverMau: 1 },
        };
        for (const surface of ['ui', 'cli', 'mcp', 'agent'] as const) {
            expect(await host.invokeAction(retention, retentionInput, { ...machine, surface,
                requesterAccount: { accountId: 'team-member' },
                ...(surface === 'agent' ? { agentCaller: true, authority: 'account_automation' as const, sessionId: 'agent' } : {}),
            })).toEqual(retained);
        }
        await expect(host.invokeAction(retention, { ...retentionInput, environmentId: 'another-account' }))
            .rejects.toMatchObject({ code: 'source_access_denied' });
        expect(seen).toEqual(['shop', 'shop', 'shop', 'shop', 'another-account']);
        seen.length = 0;
        privateReads.length = 0;
        const funnelInput = { ...address, since: 0, until: 3000 };
        expect(await host.invokeAction('funnel/read', funnelInput, { ...machine, requesterAccount: { accountId: 'team-member' },
            surface: 'agent', agentCaller: true, authority: 'account_automation', sessionId: 'agent' }))
            .toMatchObject({ definition: { revision: 1, steps }, steps: [{ actors: 1 }, { conversionFromStart: 1 }] });
        await expect(host.invokeAction('funnel/read', { ...funnelInput, environmentId: 'another-account' }))
            .rejects.toMatchObject({ code: 'source_access_denied' });
        expect(seen).toEqual(['shop', 'another-account']);
        expect(privateReads).toEqual(['shop']);
        const compare = (kind: 'events' | 'funnelConversion' | 'product') => {
            vi.setSystemTime(now);
            return host.invokeAction('capture/regressions/compare', { ...address, windowMs: 1000, serviceName: 'app', measure: { kind } });
        };
        expect(await compare('events')).toMatchObject({ status: 'comparable', change: 1, liveDeploymentId: 'repeat',
            previousDeploymentId: 'previous', before: { measurements: { window: { since: 1000, until: 2000 } } } });
        expect(await compare('funnelConversion')).toMatchObject({ status: 'comparable', change: 1 });
        seen.length = 0;
        historyReads.length = 0;
        privateReads.length = 0;
        expect(await compare('product')).toMatchObject({ status: 'comparable', change: 1,
            liveDeploymentId: 'repeat', previousDeploymentId: 'previous', funnelConversion: { status: 'comparable', change: 1 } });
        expect(seen).toEqual(['shop']);
        expect(historyReads).toEqual([undefined, 'page-2']);
        expect(privateReads).toEqual(['shop']);
        previous = false;
        expect(await compare('events')).toMatchObject({ reasons: ['previous_deployment_required'] });
        previous = true;
        previousAt = 1500;
        expect(await compare('events')).toMatchObject({ reasons: ['previous_window_incomplete'] });
        now = 2000;
        expect(await compare('events')).toMatchObject({ reasons: ['observation_window_empty'] });
    } finally { vi.useRealTimers(); await host.dispose(); fixture.close(); }
});

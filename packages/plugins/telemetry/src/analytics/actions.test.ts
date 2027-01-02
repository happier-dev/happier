import { expect, it, vi } from 'vitest';
import { PluginError, type PluginServices } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { deploymentProductAnalyticsReader } from '@happier-dev/plugin-sdk/database';
import {
    DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1,
    DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { databaseActionLocalIdV1, TELEMETRY_EVENTS_RETENTION_ACTION_ID_V1, TELEMETRY_REGRESSIONS_COMPARE_COLLECTOR_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { DATABASE_CAPTURE_PLUGIN } from '../manifest.js';
import { localCaptureBackground } from '../background.js';
import { captureMigrations } from '../store/capture.js';
import { createCaptureSqliteFixture } from '../testing/sqlite.js';

it('serves web vitals and referral channels through the authorized analytics Actions', async () => {
    const fixture = createCaptureSqliteFixture();
    const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
    const deploymentDatabases = { async admitTelemetryRead({ environmentId }) {
        if (environmentId === 'other') throw new PluginError({ code: 'source_access_denied' });
        return { collectorMachineId: 'collector', capabilities: { events: environmentId === 'shop' } };
    } } as PluginServices['deploymentDatabases'];
    const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
        services: { deploymentDatabases, storage } });
    try {
        for (const migration of localCaptureBackground.analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
        const store = localCaptureBackground.analyticsStore({ signal: new AbortController().signal, services: { storage } });
        await store.ingest('environment:shop', [
            { id: 'a', name: '$web_vital', at: 100, path: '/', properties: { metric: 'INP', value: 100, deploymentId: 'blue' } },
            { id: 'b', name: '$pageview', at: 100, referrer: 'perplexity.ai' },
        ]);
        const input = { serverId: 'home', environmentId: 'shop', since: 0, until: 1000 };
        const requester = { requesterAccount: { accountId: 'team-member' }, surface: 'agent' as const,
            agentCaller: true, authority: 'account_automation' as const, sessionId: 'agent',
            chosenMachine: { machineId: 'collector', installationId: 'installation' } };
        expect(await host.invokeAction('events/web-vitals', { ...input, bucketMs: 100 }, requester)).toEqual({
            rows: [{ at: 100, metric: 'INP', path: '/', deploymentId: 'blue', p75: 100, samples: 1 }], hasMore: false,
        });
        expect(await host.invokeAction('events/web-vitals', { ...input, bucketMs: 100, groupBy: 'page' }, requester)).toEqual({
            rows: [{ at: 100, metric: 'INP', path: '/', deploymentId: null, p75: 100, samples: 1 }], hasMore: false,
        });
        expect(await host.invokeAction('events/web-vitals', { ...input, bucketMs: 100, path: '/other-page' }, requester)).toEqual({
            rows: [], hasMore: false,
        });
        expect(await host.invokeAction('events/referral-channels', input, requester)).toEqual({
            rows: [{ channel: 'ai_referrals', entries: 1 }],
        });
        await expect(host.invokeAction('events/web-vitals', { ...input, bucketMs: 100, environmentId: 'other' }, requester))
            .rejects.toMatchObject({ code: 'source_access_denied' });
        await expect(host.invokeAction('events/referral-channels', { ...input, environmentId: 'disabled' }, requester))
            .rejects.toMatchObject({ code: 'events_disabled' });
    } finally { fixture.close(); }
});

it('reads UTC pages of bot entry spans through the authorized collector Action', async () => {
    const fixture = createCaptureSqliteFixture();
    const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
    const deploymentDatabases = { async admitTelemetryRead({ environmentId }) {
        if (environmentId !== 'shop') throw new PluginError({ code: 'source_access_denied' });
        return { collectorMachineId: 'collector', capabilities: { events: false } };
    } } as PluginServices['deploymentDatabases'];
    for (const migration of captureMigrations) await migration.up(fixture.db);
    const signal = new AbortController().signal;
    const lease = await localCaptureBackground.acquireRuntime({ signal, services: { storage } });
    const partition = 'environment:shop';
    const receiver = await lease.runtime.acquireReceiver({ port: 0, context: { partition },
        admit: request => ({ accepted: true, context: { partition: request.headers['x-fixture-partition'] === 'other'
            ? 'environment:other' : partition } }) });
    try {
        const midnight = Date.UTC(2026, 11, 27);
        const traceId = '1234567890abcdef1234567890abcdef';
        const spanId = (id: number) => id.toString(16).padStart(16, '0');
        const span = (id: number, at: number, userAgent = 'GPTBot/1.0', parent?: number, kind = 2) => ({
            traceId, spanId: spanId(id), kind, name: 'GET /',
            ...(parent === undefined ? {} : { parentSpanId: spanId(parent) }),
            startTimeUnixNano: String(BigInt(at) * 1_000_000n), endTimeUnixNano: String(BigInt(at + 1) * 1_000_000n),
            attributes: [
                { key: 'http.request.method', value: { stringValue: 'GET' } },
                { key: 'user_agent.original', value: { stringValue: userAgent } },
            ],
        });
        const post = (spans: ReturnType<typeof span>[], environment: string) => fetch(receiver.endpoint + '/v1/traces', {
            method: 'POST', headers: { 'content-type': 'application/json', 'x-fixture-partition': environment },
            body: JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans }] }] }),
        });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { deploymentDatabases, storage } });
        const input = { serverId: 'home', environmentId: 'shop', since: midnight - 2, until: midnight + 1, limit: 2 };
        const requester = { requesterAccount: { accountId: 'team-member' }, surface: 'agent' as const,
            agentCaller: true, authority: 'account_automation' as const, sessionId: 'agent',
            chosenMachine: { machineId: 'collector', installationId: 'installation' } };
        const botTraffic = () => host.invokeAction('events/bot-traffic', input, requester);
        expect(await botTraffic()).toEqual({ source: 'traces', rows: [], hasMore: false, requestTracesEnabled: true });
        expect((await post([span(1, midnight - 1)], 'shop')).status).toBe(200);
        expect(await botTraffic()).toEqual({ source: 'traces', rows: [
            { at: midnight - 86_400_000, family: 'gptbot', purpose: 'training', count: 1 },
        ], hasMore: false, requestTracesEnabled: true });
        expect((await post([
            span(2, midnight - 1, 'GPTBot/1.0', 1),
            span(3, midnight - 2, 'GPTBot/1.0', 20), span(4, midnight, 'Googlebot/1.0'),
            span(5, midnight), span(6, midnight), span(7, midnight, 'HTTPClient/1.0'),
            span(8, midnight - 3, 'HTTPClient/1.0'), span(9, midnight, 'GPTBot/1.0', 8),
            span(10, midnight, 'GPTBot/1.0', undefined, 3), span(11, midnight + 1),
            span(12, midnight, 'OAI-SearchBot/1.0'), span(13, midnight, 'GPTBot/1.0', 10),
        ], 'shop')).status).toBe(200);
        expect((await post([span(1, midnight), span(20, midnight)], 'other')).status).toBe(200);
        // Detail retention and capture truncation can each leave a server summary without classification.
        expect((await fixture.db.execute('DELETE FROM captureDetails WHERE worktree=? AND id=?',
            [partition, `span:${traceId}:${spanId(5)}`])).changes).toBe(1);
        expect((await fixture.db.execute('UPDATE captureDetails SET body=? WHERE worktree=? AND id=?',
            [JSON.stringify({ truncated: true, preview: '{"span":{"clientType":"bot"' }), partition, `span:${traceId}:${spanId(6)}`])).changes).toBe(1);
        expect(await botTraffic()).toEqual({ source: 'traces', requestTracesEnabled: true, rows: [
            { at: midnight - 86_400_000, family: 'gptbot', purpose: 'training', count: 2 },
            { at: midnight, family: 'googlebot', purpose: 'traditional_search', count: 1 },
        ], hasMore: true });
        expect(await host.invokeAction('events/bot-traffic', { ...input, offset: 2 }, requester)).toEqual({
            source: 'traces', requestTracesEnabled: true, rows: [{ at: midnight, family: 'oai-searchbot', purpose: 'ai_search', count: 1 }], hasMore: false,
        });
        await expect(host.invokeAction('events/bot-traffic', { ...input, environmentId: 'other' }, requester))
            .rejects.toMatchObject({ code: 'source_access_denied' });
    } finally {
        await receiver.release();
        await lease.release();
        fixture.close();
    }
});

it.each(['machine', 'hosted'] as const)('reads bot traffic from only the %s recorder', async placement => {
    const calls: string[] = [];
    const executeAction = async (action: unknown) => {
        if (action === DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1) {
            return { ok: true, environment: placement === 'machine' ? { telemetryMachineId: 'collector' } : { telemetryPlacement: 'hosted' } };
        }
        if (action === DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1) {
            calls.push('hosted');
            return { ok: true, result: { source: 'script', rows: [], hasMore: false } };
        }
        expect(action).toMatchObject({ localId: 'events/bot-traffic' });
        calls.push('collector');
        return { source: 'traces', rows: [], hasMore: false };
    };
    const host = { executeAction } as unknown as Parameters<typeof deploymentProductAnalyticsReader>[0];
    const address = { serverId: 'home', environmentId: 'shop' };
    const read = deploymentProductAnalyticsReader(host, address, new AbortController().signal);
    expect(await read({ operation: 'botTraffic', input: { ...address, since: 0, until: 1000 } })).toEqual({
        source: placement === 'machine' ? 'traces' : 'script', rows: [], hasMore: false,
    });
    expect(calls).toEqual([placement === 'machine' ? 'collector' : 'hosted']);
});

it('serves the same admitted analytics partition to a viewer, Team member and agent', async () => {
    const fixture = createCaptureSqliteFixture();
    const seen: string[] = [];
    const historyReads: (string | undefined)[] = [];
    const privateReads: string[] = [];
    const database = vi.fn(async () => fixture.db);
    const storage = { daemon: { database } } as unknown as PluginServices['storage'];
    const address = { serverId: 'home', environmentId: 'shop' };
    let now = 3000;
    let previousAt = 900;
    let previous = true;
    let productContentUnavailable = false;
    let holdEnvironmentRead: { entered: () => void; done: Promise<void> } | undefined;
    const steps = [{ event: 'view' }, { event: 'buy' }];
    const docsSteps = [{ event: 'docs' }, { event: 'cli' }];
    type Funnel = { revision: number; steps: typeof steps; funnels?: { id: string; name: string; steps: typeof steps }[] };
    let funnel: Funnel = { revision: 1, steps };
    const deploymentDatabases = { admitTelemetryRead: async (input: typeof address) => {
        seen.push(input.environmentId);
        if (input.environmentId !== address.environmentId) throw new PluginError({ code: 'source_access_denied' });
        return { environment: { ...input, revision: 1 }, collectorMachineId: 'collector', capabilities: { events: true },
            servingDeploymentId: 'repeat',
            readProductAnalytics: async () => {
                privateReads.push(input.environmentId);
                if (productContentUnavailable) throw new PluginError({ code: 'deployment_content_unavailable' });
                return { eventsEnabled: true, funnel };
            } };
    } } as PluginServices['deploymentDatabases'];
    const environment = { revision: 7, contentArtifactId: 'private-content', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const actions = { execute: async (id: string, input: {
        cursor?: string; deploymentId?: string; expectedRevision?: number;
        patch?: { telemetryFunnel: Omit<Funnel, 'revision'> & { expectedRevision: number } };
    }) => {
        // The native Environment Action is a host boundary. The CLI content-writer suite exercises its real CAS.
        if (id === 'deployments.environments.get') {
            holdEnvironmentRead?.entered();
            await holdEnvironmentRead?.done;
            return { ok: true, environment };
        }
        if (id === 'deployments.environments.update') {
            const { expectedRevision, ...content } = input.patch!.telemetryFunnel;
            if (input.expectedRevision !== environment.revision || expectedRevision !== funnel.revision) {
                return { ok: false, error: 'deployment_conflict' };
            }
            environment.revision += 1;
            const [primary, ...others] = funnel.funnels ?? [];
            const funnels = content.funnels ?? (primary ? [{ ...primary, steps: content.steps }, ...others] : undefined);
            funnel = { ...content, revision: expectedRevision + 1, ...(funnels ? { funnels } : {}) };
            return { ok: true };
        }
        if (id === 'deployments.receipts.list') {
            historyReads.push(input.cursor);
            return input.cursor
            ? { ok: true, items: previous ? [{ id: 'previous', operation: 'deploy', state: 'succeeded', settledAtMs: previousAt }] : [], nextCursor: null }
            : { ok: true, items: [{ id: 'repeat', operation: 'deploy', state: 'succeeded', settledAtMs: 2600 },
                { id: 'latest-release', operation: 'deploy', state: 'succeeded', settledAtMs: 2000 }], nextCursor: 'page-2' };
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
        const versionComparison = {
            ...address, testId: 'new-checkout', round: 1, allocationRevision: 1,
            enrollmentStartsAt: 0, enrollmentEndsAt: 2000, evidenceEndsAt: 4000,
            state: 'running', mode: 'concurrent',
            versions: [{ version: 'a', share: 5000, needed: 25 }, { version: 'b', share: 5000, needed: 25 }],
            goal: { id: 'buy', kind: 'rate', direction: 'higher', unit: 'rate', windowMs: 2000, step: { event: 'buy' } },
            furtherGoals: [], limits: [], gaps: [],
        };
        await store.ingest('environment:shop', [{ id: 'assigned', at: 1500, name: '$version', versionContext: [{
            kind: 'test', testId: 'new-checkout', round: 1, allocationRevision: 1,
            version: 'b', visitorId: 'shop-visitor', outcome: 'assigned',
        }] }]);
        vi.setSystemTime(2500);
        for (const surface of ['ui', 'agent'] as const) {
            expect(await host.invokeAction('version-comparison/read', versionComparison, {
                ...machine, surface, requesterAccount: { accountId: 'team-member' },
                ...(surface === 'agent' ? { agentCaller: true, authority: 'account_automation' as const, sessionId: 'agent' } : {}),
            })).toMatchObject({ testId: 'new-checkout', case: 'last-visitors', keepVersion: null,
                versions: [{ version: 'a', assigned: 0 }, { version: 'b', assigned: 1 }] });
        }
        await expect(host.invokeAction('version-comparison/read', { ...versionComparison, environmentId: 'another-account' }))
            .rejects.toMatchObject({ code: 'source_access_denied' });
        expect(seen).toEqual(['shop', 'shop', 'another-account']);
        expect(await host.invokeAction('version-comparison/read', { ...versionComparison, detail: { kind: 'way' } }, {
            ...machine, requesterAccount: { accountId: 'team-member' },
        })).toMatchObject({ kind: 'way', status: 'ready', steps: steps.map(step => ({ step })) });
        seen.length = 0;
        privateReads.length = 0;
        const funnelInput = { ...address, since: 0, until: 3000 };
        expect(await host.invokeAction('funnel/read', funnelInput, { ...machine, requesterAccount: { accountId: 'team-member' },
            surface: 'agent', agentCaller: true, authority: 'account_automation', sessionId: 'agent' }))
            .toMatchObject({ definition: { revision: 1, steps }, activeFunnelId: 'default',
                funnels: [{ id: 'default', name: 'Conversion', steps }], steps: [{ actors: 1 }, { conversionFromStart: 1 }] });
        await expect(host.invokeAction('funnel/read', { ...funnelInput, environmentId: 'another-account' }))
            .rejects.toMatchObject({ code: 'source_access_denied' });
        expect(seen).toEqual(['shop', 'another-account']);
        expect(privateReads).toEqual(['shop']);
        const compare = (kind: 'events' | 'funnelConversion' | 'product', funnelId?: string) => {
            vi.setSystemTime(now);
            return host.invokeAction(databaseActionLocalIdV1(TELEMETRY_REGRESSIONS_COMPARE_COLLECTOR_ACTION_ID_V1), { ...address, windowMs: 1000,
                serviceName: 'app', measure: { kind }, ...(funnelId ? { funnelId } : {}) }, { surface: 'plugin' });
        };
        productContentUnavailable = true;
        expect(await compare('events')).toMatchObject({ status: 'comparable', change: 1, liveDeploymentId: 'repeat',
            previousDeploymentId: 'previous', before: { measurements: { window: { since: 1000, until: 2000 } } },
            productDetails: { events: [{ key: 'buy', before: 0, after: 1, change: null }, { key: 'view', before: 1, after: 1, change: 0 }] } });
        await expect(compare('funnelConversion')).rejects.toMatchObject({ code: 'deployment_content_unavailable' });
        productContentUnavailable = false;
        expect(await compare('funnelConversion')).toMatchObject({ status: 'comparable', change: 1 });
        seen.length = 0;
        historyReads.length = 0;
        privateReads.length = 0;
        database.mockClear();
        expect(await compare('product')).toMatchObject({ status: 'comparable', change: 1,
            liveDeploymentId: 'repeat', previousDeploymentId: 'previous', funnelConversion: { status: 'comparable', change: 1 },
            productDetails: {
                events: [{ key: 'buy', before: 0, after: 1, change: null }, { key: 'view', before: 1, after: 1, change: 0 }],
                funnel: [{ before: 1, after: 1 }, { before: 0, after: 1 }],
            },
        });
        expect(database).toHaveBeenCalledTimes(1);
        expect(seen).toEqual(['shop']);
        expect(historyReads).toEqual([undefined, 'page-2']);
        expect(privateReads).toEqual(['shop']);

        await store.ingest('environment:shop', [
            { id: 'docs-before', at: 1200, name: 'docs', actorId: 'b', serviceName: 'app' },
            { id: 'cli-before', at: 1300, name: 'cli', actorId: 'b', serviceName: 'app' },
            { id: 'docs-after', at: 2300, name: 'docs', actorId: 'b', serviceName: 'app' },
        ]);
        const set = (expectedRevision: number, patch: Record<string, string | boolean | typeof steps | NonNullable<Funnel['funnels']>>,
            surface: 'ui' | 'cli' | 'agent' | 'mcp') =>
            host.invokeAction('funnel/set', { ...address, expectedRevision, ...patch }, { ...machine, surface,
                requesterAccount: { accountId: 'team-member' },
                ...(surface === 'agent' ? { agentCaller: true, authority: 'account_automation' as const, sessionId: 'agent' } : {}),
            });
        const environmentReadStarted = Promise.withResolvers<void>();
        const releaseEnvironmentRead = Promise.withResolvers<void>();
        holdEnvironmentRead = { entered: environmentReadStarted.resolve, done: releaseEnvironmentRead.promise };
        const previousAdmissions = seen.length;
        const setting = set(1, { funnelId: 'docs-cli', name: 'Docs to CLI', steps: docsSteps }, 'ui');
        let concurrentAdmissions: number;
        try {
            await Promise.race([environmentReadStarted.promise, setting]);
            concurrentAdmissions = seen.length - previousAdmissions;
        } finally {
            holdEnvironmentRead = undefined;
            releaseEnvironmentRead.resolve();
        }
        expect(await setting).toEqual({ ok: true });
        expect(concurrentAdmissions).toBe(1);
        for (const surface of ['ui', 'cli', 'mcp', 'agent'] as const) {
            const caller = { ...machine, surface, requesterAccount: { accountId: 'team-member' },
                ...(surface === 'agent' ? { agentCaller: true, authority: 'account_automation' as const, sessionId: 'agent' } : {}) };
            expect(await host.invokeAction('funnel/read', { ...funnelInput, funnelId: 'docs-cli', since: 2000 }, caller)).toMatchObject({
                activeFunnelId: 'docs-cli', definition: { revision: 2, steps },
                funnels: [{ id: 'default', steps }, { id: 'docs-cli', name: 'Docs to CLI', steps: docsSteps }],
                steps: [{ event: 'docs', actors: 1 }, { event: 'cli', conversionFromStart: 0 }],
            });
            expect(await host.invokeAction('funnel/read', { ...funnelInput, funnelId: 'default', since: 2000 }, caller)).toMatchObject({
                activeFunnelId: 'default', steps: [{ event: 'view', actors: 1 }, { event: 'buy', conversionFromStart: 1 }],
            });
        }
        expect(await compare('funnelConversion', 'docs-cli')).toMatchObject({ status: 'comparable', change: -1 });
        expect(await compare('product', 'docs-cli')).toMatchObject({ funnelConversion: { status: 'comparable', change: -1 } });
        expect(await compare('funnelConversion')).toMatchObject({ status: 'comparable', change: 1 });
        await expect(host.invokeAction('funnel/read', { ...funnelInput, funnelId: 'missing' }))
            .rejects.toMatchObject({ code: 'funnel_not_found' });
        expect(await compare('funnelConversion', 'missing')).toMatchObject({ status: 'inconclusive', reasons: ['funnel_not_found'] });
        expect(await set(2, { funnelId: 'docs-cli', name: 'CLI adoption' }, 'cli')).toEqual({ ok: true });
        const updatedSteps = [{ event: 'docs' }, { event: 'buy' }];
        expect(await set(3, { funnelId: 'docs-cli', steps: updatedSteps }, 'agent')).toEqual({ ok: true });
        expect(await host.invokeAction('funnel/read', { ...funnelInput, funnelId: 'docs-cli' })).toMatchObject({
            funnels: [{ id: 'default', steps }, { id: 'docs-cli', name: 'CLI adoption', steps: updatedSteps }],
            steps: [{ event: 'docs' }, { event: 'buy' }],
        });
        await expect(set(3, { funnelId: 'docs-cli', delete: true }, 'mcp')).rejects.toMatchObject({ code: 'deployment_conflict' });
        expect(await set(4, { funnelId: 'default', delete: true }, 'mcp')).toEqual({ ok: true });
        await expect(set(5, { funnelId: 'docs-cli', delete: true }, 'mcp')).rejects.toMatchObject({ code: 'last_funnel_required' });
        const legacySteps = [{ event: 'cli' }, { event: 'buy' }];
        expect(await set(5, { steps: legacySteps }, 'ui')).toEqual({ ok: true });
        expect(await host.invokeAction('funnel/read', funnelInput)).toMatchObject({
            activeFunnelId: 'docs-cli', definition: { revision: 6, steps: legacySteps },
            funnels: [{ id: 'docs-cli', name: 'CLI adoption', steps: legacySteps }],
        });
        const replacement = [{ id: 'purchase', name: 'Purchase', steps }, { id: 'docs-cli', name: 'Docs to CLI', steps: docsSteps }];
        await expect(set(6, { funnels: [replacement[0], replacement[0]] }, 'cli')).rejects.toMatchObject({ code: 'duplicate_funnel_id' });
        await expect(set(6, { funnelId: 'purchase', steps: [] }, 'cli')).rejects.toBeInstanceOf(Error);
        expect(await set(6, { funnels: replacement }, 'cli')).toEqual({ ok: true });
        expect(await host.invokeAction('funnel/read', funnelInput)).toMatchObject({
            activeFunnelId: 'purchase', definition: { revision: 7, steps }, funnels: replacement,
        });

        previous = false;
        expect(await compare('events')).toMatchObject({ reasons: ['previous_deployment_required'] });
        previous = true;
        previousAt = 2000;
        expect(await compare('events')).toMatchObject({ reasons: ['previous_window_incomplete'] });
        now = 2000;
        expect(await compare('events')).toMatchObject({ reasons: ['observation_window_empty'] });
    } finally { vi.useRealTimers(); await host.dispose(); fixture.close(); }
});

it('judges the active flag step once, even when a different limit has no numbers', async () => {
    const fixture = createCaptureSqliteFixture();
    const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
    const deploymentDatabases = { async admitTelemetryRead({ environmentId }) {
        if (environmentId !== 'shop') throw new PluginError({ code: 'source_access_denied' });
        return { collectorMachineId: 'collector', capabilities: { events: true } };
    } } as PluginServices['deploymentDatabases'];
    const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
        services: { deploymentDatabases, storage } });
    try {
        for (const migration of localCaptureBackground.analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
        const store = localCaptureBackground.analyticsStore({ signal: new AbortController().signal, services: { storage } });
        const at = Date.now() - 10_000;
        await store.ingest('environment:shop', ['a', 'b'].flatMap(version => Array.from({ length: 60 }, (_, i) => {
            const visitorId = version + i;
            const context = { kind: 'flag' as const, key: 'checkout', revision: 4, visitorId, version };
            const shown = { id: visitorId, name: '$version', at, versionContext: [{ ...context, outcome: 'shown' as const }] };
            return version === 'a' ? [shown, { id: visitorId + '-buy', name: 'buy', at: at + 1, versionContext: [context] }] : [shown];
        }).flat()));
        const input = {
            serverId: 'home', environmentId: 'shop',
            step: { key: 'checkout', firstRevision: 4, lastRevision: 4, publishedAtMs: at,
                baselineVersionId: 'a', challengerVersionId: 'b', gaps: [] },
            limits: [
                { measure: { kind: 'rate', id: 'buy', unit: '%', direction: 'higher', windowMs: 100, step: { event: 'buy' } }, permittedWorsening: 0.1 },
                { measure: { kind: 'latency', id: 'latency', unit: 'ms', direction: 'lower', windowMs: 100,
                    step: { event: 'load' }, valueProperty: 'ms', summary: 'mean' }, permittedWorsening: 10 },
            ],
        };
        const caller = { requesterAccount: { accountId: 'guest' }, surface: 'agent' as const, sessionId: 'agent',
            agentCaller: true, authority: 'account_automation' as const, chosenMachine: { machineId: 'collector', installationId: 'installation' } };
        const compare = (operands: typeof input) => host.invokeAction('version-comparison/read', operands, caller);
        expect(await compare(input)).toMatchObject({
            judgment: 'worse', limits: [{ judgment: 'worse' }, { judgment: 'uncertain' }],
        });
        expect(await compare({ ...input, limits: input.limits.slice(1) })).toMatchObject({ judgment: 'notEnough' });
        expect(await compare({ ...input, limits: [{ ...input.limits[0]!, permittedWorsening: 2 }] })).toMatchObject({ judgment: 'good' });
        await expect(compare({ ...input, environmentId: 'other' })).rejects.toMatchObject({ code: 'source_access_denied' });
    } finally { await host.dispose(); fixture.close(); }
});

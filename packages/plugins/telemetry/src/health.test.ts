import { databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { DATABASE_TEST_TIMEOUT_MS } from '../../../../scripts/testing/vitestDatabaseTimeout';
import { describe, expect, it, vi } from 'vitest';
import { PluginError, type PluginInvocationContext, type PluginServices } from '@happier-dev/plugin-sdk';
import { resolveDeploymentTelemetryCapabilitiesV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } from '@happier-dev/plugin-sdk/storage';
import * as database from '@happier-dev/database-protocol';
import { DATABASE_CAPTURE_PLUGIN } from './manifest.js';
import { localCaptureBackground } from './background.js';
import { captureMigrations } from './store/capture.js';
import { createCaptureSqliteFixture, createCaptureSqliteWalFixture } from './testing/sqlite.js';
import type { NormalizedMetricPoint } from './otlp/types.js';
import { readKeyFlowWindow, readKeyFlowWindows } from './health.js';
import { runTelemetryCollector } from './telemetry/runner.js';
import { readTelemetryWidgetFigure } from './ui/widgets/telemetryWidgetModel.js';

function histogram(status: number, counts: string[]): NormalizedMetricPoint {
    return { metricType: 'histogram', name: 'http.server.request.duration', unit: 's', temporality: 'delta',
        serviceName: 'checkout', serviceVersion: 'v1', serviceInstanceId: 'one',
        startTimeUnixNano: '1000000000', timeUnixNano: '2000000000', count: '1',
        bucketCounts: counts, explicitBounds: [0.01, 0.1],
        dimensions: { 'http.request.method': 'POST', 'http.route': '/checkout', 'http.response.status_code': status } };
}

describe('published selected key-flow reads', () => {
    it('reports an interrupted collector as unavailable and can reread its retained day after restart', { timeout: DATABASE_TEST_TIMEOUT_MS }, async () => {
        const fixture = await createCaptureSqliteWalFixture();
        let lease: Awaited<ReturnType<typeof localCaptureBackground.acquireRuntime>> | undefined;
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const unexpectedDatabaseOperation = async () => { throw new Error('Expected only the Telemetry read admission'); };
        const deploymentDatabases = {
            admit: unexpectedDatabaseOperation,
            listTargets: unexpectedDatabaseOperation,
            resolve: unexpectedDatabaseOperation,
            admitTelemetryRead: async () => ({
                environment: { serverId: 'home', environmentId: 'checkout', revision: 1 },
                collectorMachineId: 'collector',
                capabilities: resolveDeploymentTelemetryCapabilitiesV1({ metrics: true }),
            }),
        } satisfies NonNullable<PluginServices['deploymentDatabases']>;
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { storage, deploymentDatabases } });
        const start = () => localCaptureBackground.acquireRuntime({ signal: new AbortController().signal, services: { storage } });
        const since = 1000;
        const until = since + 24 * 60 * 60 * 1000;
        const read = () => host.invokeAction(databaseActionLocalIdV1(database.TELEMETRY_METRICS_READ_ACTION_ID_V1), {
            serverId: 'home', environmentId: 'checkout', serviceName: 'checkout', since, until,
            measure: { kind: 'route', routes: [{ method: 'POST', route: '/checkout' }], statistic: 'p95' },
        });
        try {
            for (const migration of captureMigrations) await migration.up(fixture.db);
            lease = await start();
            await lease.runtime.store.write([{ id: 'previous-request', worktree: 'environment:checkout', kind: 'span',
                source: 'otlp', at: since + 1000, serviceName: 'checkout', spanKind: 2,
                endpointMethod: 'POST', endpointRoute: '/checkout', durationMs: 42 }]);
            const settled = await read();
            expect(settled).toMatchObject({ result: { measurements: { window: { since, until } } }, trend: [{ value: 42 }] });

            await lease.release();
            await expect(read()).rejects.toMatchObject({ code: 'collector_unavailable' });

            lease = await start();
            expect(await read()).toMatchObject({ result: { measurements: { window: { since, until } } }, trend: [{ value: 42 }] });
        } finally {
            try { await host.dispose(); }
            finally {
                try { await lease?.release(); }
                finally { await fixture.dispose(); }
            }
        }
    });

    it('does not report a saved flow up on complete evidence from only one selected route', async () => {
        const fixture = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const capabilities = resolveDeploymentTelemetryCapabilitiesV1({ metrics: true, traces: true });
        const routes = [{ method: 'GET', route: '/ready' }, { method: 'POST', route: '/checkout' }];
        const healthChecks = {
            async readSource() {
                return { v: 1, subject: { kind: 'environment', environmentId: 'mixed-routes' }, checks: [{
                    checkId: 'routes', kind: database.TELEMETRY_KEY_FLOW_HEALTH_KIND_V1,
                    binding: { kind: 'healthCheck' }, periodMs: 60_000, consecutiveFailuresBeforeAlerting: 1,
                    config: { environmentId: 'mixed-routes', serviceName: 'checkout', measure: { kind: 'route', routes, statistic: 'errorRate' },
                        windowMs: 1000, threshold: { operator: 'above', value: 0.1 } },
                }] };
            },
        } satisfies Partial<PluginServices['healthChecks']>;
        const deploymentTelemetry = { async readAssignments() {
            return [{ environmentId: 'mixed-routes', tokenHash: null, capabilities }];
        } } satisfies Partial<PluginServices['deploymentTelemetry']>;
        const lease = await localCaptureBackground.acquireRuntime({ signal: new AbortController().signal, services: { storage } });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { storage, healthChecks, deploymentTelemetry } });
        let receiver: Awaited<ReturnType<typeof lease.runtime.acquireReceiver>> | undefined;
        const label = (key: string, value: string) => ({ key, value: { stringValue: value } });
        const resource = { attributes: [label('service.name', 'checkout')] };
        const routeLabels = ({ method, route }: typeof routes[number], status: string) => [
            label('http.request.method', method), label('http.route', route),
            { key: 'http.response.status_code', value: { intValue: status } },
        ];
        const send = async (signal: 'metrics' | 'traces', body: unknown) => {
            const response = await fetch(`${receiver!.endpoint}/v1/${signal}`, { method: 'POST',
                headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
            expect(response.status).toBe(200);
            expect(await response.json()).not.toHaveProperty('partialSuccess');
        };
        const sendHistogram = (route: typeof routes[number]) => send('metrics', { resourceMetrics: [{
            resource, scopeMetrics: [{ metrics: [{ name: 'http.server.request.duration', unit: 's',
                histogram: { aggregationTemporality: 1, dataPoints: [{ attributes: routeLabels(route, '200'),
                    startTimeUnixNano: '1000000000', timeUnixNano: '2000000000', count: '100', explicitBounds: [0.1],
                    bucketCounts: ['100', '0'] }] } }] }],
        }] });
        const run = () => host.invokeAction(databaseActionLocalIdV1(database.TELEMETRY_KEY_FLOW_CHECK_ACTION_ID_V1),
            { sourceInstanceId: 'health:environment:mixed-routes', checkId: 'routes' },
            { chosenMachine: { machineId: 'collector', installationId: 'installed' } });
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(2000);
        try {
            receiver = await lease.runtime.acquireReceiver({ port: 0, context: { partition: 'environment:mixed-routes', capabilities } });
            await send('traces', { resourceSpans: [{ resource, scopeSpans: [{ spans: [{
                name: 'POST /checkout', traceId: '00112233445566778899aabbccddeeff', spanId: '0011223344556677', kind: 2,
                startTimeUnixNano: '1500000000', endTimeUnixNano: '1600000000', attributes: routeLabels(routes[1]!, '500'),
            }] }] }] });
            expect(await run()).toMatchObject({ status: 'unknown',
                measurements: { basis: 'sampled_spans', completeness: 'unknown' } });
            await sendHistogram(routes[0]!);
            expect(await run()).toMatchObject({ status: 'unknown',
                measurements: { basis: 'mixed_telemetry', completeness: 'unknown', reasons: ['sampled_traffic'] } });
            await sendHistogram(routes[1]!);
            expect(await run()).toMatchObject({ status: 'up',
                measurements: { basis: 'metric_points', completeness: 'complete', requestCount: 200, value: 0 } });
        } finally {
            vi.useRealTimers();
            await receiver?.release();
            await host.dispose();
            await lease.release();
            fixture.close();
        }
    });

    it('preserves a remote Spend collector failure in the saved check response', async () => {
        const failure = { ok: false, status: 'failed', code: 'collector_unavailable',
            reason: 'collector_read_failed', cause: { source: 'transport', code: 'disconnected', message: 'Collector disconnected' } } as const;
        const healthChecks = {
            async readSource() {
                return { v: 1, subject: { kind: 'environment', environmentId: 'env' }, checks: [{
                    checkId: 'spend', kind: database.TELEMETRY_KEY_FLOW_HEALTH_KIND_V1,
                    binding: { kind: 'healthCheck' }, periodMs: 60_000, consecutiveFailuresBeforeAlerting: 1,
                    config: { environmentId: 'env', serviceName: 'checkout', measure: { kind: 'spend', costMode: 'api_equivalent' },
                        windowMs: 3_600_000, threshold: { operator: 'above', value: 10 } },
                }] };
            },
            async readCollectorTelemetry() { return { kind: 'remote', result: failure }; },
        } satisfies Partial<PluginServices['healthChecks']>;
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { healthChecks } });
        try {
            await expect(host.invokeAction(database.databaseActionLocalIdV1(database.TELEMETRY_KEY_FLOW_CHECK_ACTION_ID_V1),
                { sourceInstanceId: 'health:environment:env', checkId: 'spend' },
                { chosenMachine: { machineId: 'observer', installationId: 'installed' } }))
                .rejects.toMatchObject({ code: failure.code, details: { reason: failure.reason, cause: failure.cause } });
        } finally { await host.dispose(); }
    });

    it('chooses the first matching endpoint service inside one admitted metrics read', async () => {
        const fixture = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const admitTelemetryRead = vi.fn(async () => ({
            environment: { serverId: 'home', environmentId: 'app', revision: 1 }, collectorMachineId: 'collector',
            capabilities: resolveDeploymentTelemetryCapabilitiesV1({ metrics: true }),
        }));
        const deploymentDatabases = { admitTelemetryRead } as unknown as PluginServices['deploymentDatabases'];
        const lease = await localCaptureBackground.acquireRuntime({ signal: new AbortController().signal, services: { storage } });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { storage, deploymentDatabases } });
        try {
            const span = { worktree: 'environment:app', kind: 'span', source: 'otlp', at: 1500,
                spanKind: 2, endpointMethod: 'POST' } as const;
            await lease.runtime.store.write([
                { ...span, id: 'foreign', worktree: 'environment:neighbor', serviceName: 'a-foreign', endpointRoute: '/checkout', durationMs: 1 },
                { ...span, id: 'other', serviceName: 'b-other', endpointRoute: '/other', durationMs: 2 },
                { ...span, id: 'first', serviceName: 'c-checkout', endpointRoute: '/checkout', durationMs: 23 },
                { ...span, id: 'later', serviceName: 'd-checkout', endpointRoute: '/checkout', durationMs: 91 },
            ]);
            const action = database.databaseActionLocalIdV1(database.TELEMETRY_METRICS_READ_ACTION_ID_V1);
            const input = { serverId: 'home', environmentId: 'app', since: 1000, until: 2000 };
            const route = { method: 'POST', route: '/checkout' };
            const read = { ...input, measure: { kind: 'route', routes: [route], statistic: 'p95' } };
            const selected = await host.invokeAction(action, read);
            expect(selected).toMatchObject({ selectedServiceName: 'c-checkout', trend: [{ value: 23 }] });
            expect(admitTelemetryRead).toHaveBeenCalledExactlyOnceWith({ serverId: 'home', environmentId: 'app' });
            await expect(host.invokeAction(action, { ...read, serviceName: 'd-checkout' }))
                .resolves.toMatchObject({ trend: [{ value: 91 }] });
            await expect(host.invokeAction(action, { ...input, measure: { kind: 'http', statistic: 'p95' } }))
                .resolves.toMatchObject({ selectedServiceName: 'b-other' });
            const quiet = await host.invokeAction(action, { ...input, since: 2000, until: 3000, measure: read.measure });
            expect(quiet).not.toHaveProperty('selectedServiceName');
            expect(quiet).toMatchObject({ result: { status: 'unknown' }, routes: [], trend: [] });
        } finally { await host.dispose(); await lease.release(); fixture.close(); }
    });

    it('shows the only measured p95 interval when a gap makes the full window unknown', async () => {
        const fixture = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const deploymentDatabases = { admitTelemetryRead: async () => ({
            environment: { serverId: 'home', environmentId: 'app', revision: 1 }, collectorMachineId: 'collector',
            capabilities: resolveDeploymentTelemetryCapabilitiesV1({ metrics: true }),
        }) } as unknown as PluginServices['deploymentDatabases'];
        const lease = await localCaptureBackground.acquireRuntime({ signal: new AbortController().signal, services: { storage } });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { storage, deploymentDatabases } });
        try {
            const stored = (metric: NormalizedMetricPoint) => ({ kind: 'metric' as const, worktree: 'environment:app', metric });
            await lease.runtime.store.write([
                stored({ ...histogram(200, ['100', '0', '0']), count: '100' }),
                stored({ ...histogram(200, ['0', '0', '100']), count: '100',
                    startTimeUnixNano: '3000000000', timeUnixNano: '4000000000' }),
            ]);
            const action = databaseActionLocalIdV1(database.TELEMETRY_METRICS_READ_ACTION_ID_V1);
            const reply = database.TelemetryMetricsReadResultV1Schema.parse(await host.invokeAction(action, {
                serverId: 'home', environmentId: 'app', serviceName: 'checkout', since: 1000, until: 4000,
                measure: { kind: 'http', statistic: 'p95' },
            }));
            expect(reply.result.measurements?.reasons).toContain('gap');
            expect(reply.trend).toEqual([expect.objectContaining({ since: 1000, until: 2000, p95: expect.closeTo(9.5) })]);
            expect(readTelemetryWidgetFigure('p95', reply)).toMatchObject({
                value: expect.closeTo(9.5), series: null, latestMeasuredInterval: true,
            });
        } finally { await host.dispose(); await lease.release(); fixture.close(); }
    });

    it('discovers widget services from the requested metric, window and version', async () => {
        const fixture = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const deploymentDatabases = { admitTelemetryRead: async () => ({
            environment: { serverId: 'home', environmentId: 'app', revision: 1 }, collectorMachineId: 'collector',
            capabilities: resolveDeploymentTelemetryCapabilitiesV1({ metrics: true }),
        }) } as unknown as PluginServices['deploymentDatabases'];
        const lease = await localCaptureBackground.acquireRuntime({ signal: new AbortController().signal, services: { storage } });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { storage, deploymentDatabases } });
        try {
            const heap = { metricType: 'gauge', name: 'v8js.memory.heap.used', unit: 'By', dimensions: {},
                timeUnixNano: '1500000000', serviceName: 'worker', serviceVersion: 'v2', value: 128 } as const;
            const metric = (point: NormalizedMetricPoint) => ({ kind: 'metric' as const, worktree: 'environment:app', metric: point });
            await lease.runtime.store.write([
                metric(heap),
                metric({ ...heap, serviceName: 'a-old-version', serviceVersion: 'v1', value: 16 }),
                metric({ ...heap, serviceName: 'a-before-window', timeUnixNano: '500000000', value: 32 }),
                metric(histogram(200, ['1', '0', '0'])),
            ]);
            const action = databaseActionLocalIdV1(database.TELEMETRY_METRICS_READ_ACTION_ID_V1);
            const input = { serverId: 'home', environmentId: 'app', since: 1000, until: 2000 };
            const runtimeRead = { ...input, serviceVersion: 'v2',
                measure: { kind: 'runtime', metricName: heap.name, statistic: 'latest' } };
            const vitals = { ...input, measure: { kind: 'http', statistic: 'p95' } };
            await expect.soft(host.invokeAction(action, runtimeRead)).resolves.toMatchObject({
                selectedServiceName: 'worker', result: { measurements: { value: 128 } },
            });
            await expect.soft(host.invokeAction(action, vitals)).resolves.toMatchObject({
                selectedServiceName: 'checkout', result: { measurements: { value: expect.any(Number) } },
            });

            await lease.runtime.store.write([{ id: 'request', worktree: 'environment:app', kind: 'span', source: 'otlp',
                at: 1500, serviceName: 'a-http', spanKind: 2, endpointMethod: 'GET', endpointRoute: '/', durationMs: 42 }]);
            await expect.soft(host.invokeAction(action, runtimeRead)).resolves.toMatchObject({
                selectedServiceName: 'worker', result: { measurements: { value: 128 } },
            });
            await expect(host.invokeAction(action, { ...runtimeRead, serviceName: 'a-old-version', serviceVersion: 'v1' }))
                .resolves.toMatchObject({ result: { measurements: { value: 16 } } });
            await expect(host.invokeAction(action, vitals)).resolves.toMatchObject({ selectedServiceName: 'a-http' });
        } finally { await host.dispose(); await lease.release(); fixture.close(); }
    });

    it('uses the histogram for a saved route once its spans leave the window', async () => {
        const fixture = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const deploymentDatabases = { admitTelemetryRead: async () => ({
            environment: { serverId: 'home', environmentId: 'app', revision: 1 }, collectorMachineId: 'collector',
            capabilities: resolveDeploymentTelemetryCapabilitiesV1({ metrics: true }),
        }) } as unknown as PluginServices['deploymentDatabases'];
        const lease = await localCaptureBackground.acquireRuntime({ signal: new AbortController().signal, services: { storage } });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { storage, deploymentDatabases } });
        try {
            const worktree = 'environment:app';
            const route = { method: 'POST', route: '/checkout' };
            const span = { worktree, kind: 'span', source: 'otlp', spanKind: 2,
                endpointMethod: route.method, endpointRoute: route.route, durationMs: 23 } as const;
            const sample = histogram(200, ['1', '0', '0']);
            const metric = (serviceName: string, method: string, path: string, serviceVersion = 'v1') => ({
                worktree, kind: 'metric' as const, metric: { ...sample, serviceName, serviceVersion,
                    dimensions: { ...sample.dimensions, 'http.request.method': method, 'http.route': path } },
            });
            await lease.runtime.store.write([
                { ...span, id: 'expired', at: 900, serviceName: 'a-expired' },
                metric('b-wrong-method', 'GET', route.route),
                metric('c-wrong-route', route.method, '/refund'),
                metric('d-wrong-version', route.method, route.route, 'v0'),
                metric('z-checkout', route.method, route.route),
            ]);
            const action = databaseActionLocalIdV1(database.TELEMETRY_METRICS_READ_ACTION_ID_V1);
            const read = { serverId: 'home', environmentId: 'app', serviceVersion: 'v1', since: 1000, until: 2000,
                measure: { kind: 'route', routes: [route], statistic: 'p95' } };
            await expect.soft(host.invokeAction(action, read)).resolves.toMatchObject({
                selectedServiceName: 'z-checkout', result: { measurements: { basis: 'metric_points', value: 9.5 } },
            });

            await lease.runtime.store.write([{ ...span, id: 'current', at: 1500, serviceName: 'zz-current', serviceVersion: 'v1' }]);
            await expect(host.invokeAction(action, read)).resolves.toMatchObject({
                selectedServiceName: 'zz-current', result: { measurements: { basis: 'sampled_spans', value: 23 } },
            });
        } finally { await host.dispose(); await lease.release(); fixture.close(); }
    });

    it.each([2, 20])('reads one producer row for automatic selection with %i retained producers', async producerCount => {
        const fixture = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const deploymentDatabases = { admitTelemetryRead: async () => ({
            environment: { serverId: 'home', environmentId: 'app', revision: 1 }, collectorMachineId: 'collector',
            capabilities: resolveDeploymentTelemetryCapabilitiesV1({ metrics: true }),
        }) } as unknown as PluginServices['deploymentDatabases'];
        const lease = await localCaptureBackground.acquireRuntime({ signal: new AbortController().signal, services: { storage } });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { storage, deploymentDatabases } });
        try {
            const name = 'v8js.memory.heap.used';
            const window = { since: 1000, until: 2000 };
            const worktree = 'environment:app';
            const serviceNames = Array.from({ length: producerCount }, (_, index) => `worker-${index.toString().padStart(2, '0')}`);
            const versions = ['v1', 'v2', 'v3', 'v4', 'v5', 'v6'];
            await lease.runtime.store.write(serviceNames.flatMap(serviceName => versions.map(serviceVersion => ({
                worktree, kind: 'metric' as const, metric: {
                    metricType: 'gauge' as const, name, unit: 'By', dimensions: {}, serviceName, serviceVersion,
                    timeUnixNano: '1500000000', value: 128,
                },
            }))));
            const firstStatement = fixture.statements.length;
            const firstQuery = fixture.queryRows.length;
            const action = databaseActionLocalIdV1(database.TELEMETRY_METRICS_READ_ACTION_ID_V1);
            await expect(host.invokeAction(action, { serverId: 'home', environmentId: 'app', ...window,
                measure: { kind: 'runtime', metricName: name, statistic: 'latest' },
            })).resolves.toMatchObject({ selectedServiceName: 'worker-00' });
            const producerStatements = fixture.statements.slice(firstStatement).filter(statement =>
                /SELECT\s+serviceName[\s\S]*FROM metricPoints/.test(statement) && !statement.includes('WITH current AS'));
            expect.soft(producerStatements).toHaveLength(1);
            expect.soft(fixture.queryRows[firstQuery]).toBe(1);
            expect(await lease.runtime.store.metricServices({ ...window, worktree })).toEqual(
                serviceNames.map(serviceName => ({ serviceName, versions })),
            );
        } finally { await host.dispose(); await lease.release(); fixture.close(); }
    });

    it('opens a selected Environment metrics overview for a metrics-only service version', async () => {
        const fixture = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const admitTelemetryRead = vi.fn(async () => ({
            environment: { serverId: 'home', environmentId: 'app', revision: 1 }, collectorMachineId: 'collector',
            capabilities: resolveDeploymentTelemetryCapabilitiesV1({ metrics: true }),
        }));
        const deploymentDatabases = { admitTelemetryRead } as unknown as PluginServices['deploymentDatabases'];
        const lease = await localCaptureBackground.acquireRuntime({ signal: new AbortController().signal, services: { storage } });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { storage, deploymentDatabases } });
        const gauge = (name: string, unit: string, serviceVersion: string, value: number): NormalizedMetricPoint => ({
            metricType: 'gauge', name, unit, serviceName: 'metrics-only', serviceVersion, serviceInstanceId: 'one',
            startTimeUnixNano: '1000000000', timeUnixNano: '1500000000', temporality: 'unspecified', dimensions: {}, value,
        });
        const stored = (worktree: string, metric: NormalizedMetricPoint) => ({ worktree, metric, kind: 'metric' as const });
        try {
            await lease.runtime.store.write([
                stored('environment:app', gauge('v8js.memory.heap.used', 'By', 'v2', 128)),
                stored('environment:app', gauge('v8js.memory.heap.used', 'By', 'v1', 32)),
                stored('environment:app', gauge('http.server.active_requests', '{request}', 'v2', 4)),
                stored('environment:neighbor', gauge('v8js.memory.heap.used', 'By', 'foreign', 512)),
            ]);
            const selection = {
                view: 'overview', serverId: 'home', environmentId: 'app', serviceName: 'metrics-only', serviceVersion: 'v2',
                since: 1_000, until: 2_000,
            };
            const actionId = databaseActionLocalIdV1(database.TELEMETRY_METRICS_READ_ACTION_ID_V1);
            const readAt = fixture.queryRows.length;
            const result = await host.invokeAction(actionId, selection);
            const selectedRows = fixture.queryRows.slice(readAt);
            expect(selectedRows).toEqual([2, 2, 0, 0]); // producers, metric window, sampled HTTP fallback, cold coverage
            expect(result).toMatchObject({ view: 'overview', services: [{ serviceName: 'metrics-only', versions: ['v1', 'v2'] }],
                selected: { serviceName: 'metrics-only', serviceVersion: 'v2' }, metrics: {
                    http: { result: { status: 'unknown' } }, heap: { result: { measurements: { value: 128 } } },
                    gc: { result: { status: 'unknown' } }, activeRequests: { result: { measurements: { value: 4 } } },
                },
            });
            expect(admitTelemetryRead).toHaveBeenCalledExactlyOnceWith({ serverId: 'home', environmentId: 'app' });

            // Bring the fixture to 100 Environments and 1,000 distinct series. The new series use the same metric
            // name, so a query that loses its partition predicate reads their rows as well as the selected service.
            const otherSeries = Array.from({ length: 996 }, (_, index) => {
                const partition = `environment:neighbor-${index % 98}`;
                return stored(partition, { ...gauge('v8js.memory.heap.used', 'By', 'v2', 512),
                    serviceInstanceId: `instance-${index}` });
            });
            await lease.runtime.store.write(otherSeries);
            const scaledReadAt = fixture.queryRows.length;
            const scaled = await host.invokeAction(actionId, selection);
            expect(scaled).toMatchObject({ selected: { serviceName: 'metrics-only', serviceVersion: 'v2' },
                metrics: { heap: { result: { measurements: { value: 128 } } } } });
            expect(fixture.queryRows.slice(scaledReadAt)).toEqual(selectedRows.slice(0, -1));
        } finally { await host.dispose(); await lease.release(); fixture.close(); }
    });

    it('reads the mounted Environment batch once across every emitted service and preserves unknown and measured zero', async () => {
        const fixture = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const admitted: string[] = [];
        const deploymentDatabases = { async admitTelemetryRead(input: { environmentId: string }) {
            admitted.push(input.environmentId);
            return { environment: { serverId: 'home', environmentId: input.environmentId, revision: 1 },
                collectorMachineId: 'collector', capabilities: resolveDeploymentTelemetryCapabilitiesV1({ metrics: true }) };
        } } as unknown as PluginServices['deploymentDatabases'];
        const lease = await localCaptureBackground.acquireRuntime({ signal: new AbortController().signal, services: { storage } });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { storage, deploymentDatabases } });
        try {
            const metric = histogram(200, ['1', '0', '0']);
            await lease.runtime.store.write([
                { worktree: 'environment:app', kind: 'metric', metric },
                { worktree: 'environment:app', kind: 'metric',
                    metric: { ...metric, serviceName: 'worker', unit: 'ms', explicitBounds: [10], bucketCounts: ['2', '0'], count: '2' } },
                { worktree: 'environment:quiet', kind: 'metric',
                    metric: { ...metric, bucketCounts: ['0', '0', '0'], count: '0' } },
                { worktree: 'environment:unselected', kind: 'metric', metric },
            ]);
            const result = await host.invokeAction(databaseActionLocalIdV1(database.TELEMETRY_METRICS_READ_ACTION_ID_V1), {
                serverId: 'home', environmentIds: ['app', 'quiet', 'empty'], since: 1000, until: 2000,
                measure: { kind: 'http', statistic: 'requests' },
            });
            expect(result).toMatchObject({ items: [
                { environmentId: 'app', result: { measurements: { value: 3, requestCount: 3, unit: '{request}',
                    producers: expect.arrayContaining([{ serviceName: 'checkout', serviceVersion: 'v1', serviceInstanceId: 'one' },
                        { serviceName: 'worker', serviceVersion: 'v1', serviceInstanceId: 'one' }]),
                    window: { since: 1000, until: 2000 }, completeness: 'complete' } }, trend: [{ value: 3, count: 3 }] },
                { environmentId: 'quiet', result: { measurements: { value: 0, unit: '{request}' } }, trend: [{ value: 0 }] },
                { environmentId: 'empty', result: { status: 'unknown', measurements: { completeness: 'unknown', reasons: ['no_traffic'] } }, trend: [] },
            ] });
            expect(admitted).toEqual(['app', 'quiet', 'empty']);
            expect(JSON.stringify(result)).not.toContain('unselected');
            await lease.runtime.store.write([
                { id: 'already-measured', worktree: 'environment:app', kind: 'span', spanKind: 2, source: 'otlp',
                    serviceName: 'checkout', durationMs: 1, at: 1500 },
                { id: 'sampled-only', worktree: 'environment:app', kind: 'span', spanKind: 2, source: 'otlp',
                    serviceName: 'sampled-worker', durationMs: 1, at: 1500 },
            ]);
            const spanReadsAt = fixture.statements.length;
            const queryRowsAt = fixture.queryRows.length;
            const mixed = database.TelemetryEnvironmentMetricsReadResultV1Schema.parse(await host.invokeAction(
                databaseActionLocalIdV1(database.TELEMETRY_METRICS_READ_ACTION_ID_V1), {
                    serverId: 'home', environmentIds: ['app'], since: 1000, until: 2000,
                    measure: { kind: 'http', statistic: 'requests' },
                }));
            expect(mixed.items[0]?.result.measurements).toMatchObject({ value: 4, requestCount: 4,
                basis: 'mixed_telemetry', completeness: 'partial', reasons: ['sampled_traffic'],
                producers: expect.arrayContaining([{ serviceName: 'sampled-worker' },
                    { serviceName: 'checkout', serviceVersion: 'v1', serviceInstanceId: 'one' },
                    { serviceName: 'worker', serviceVersion: 'v1', serviceInstanceId: 'one' }]),
            });
            // The sampled event lies inside the histogram interval; their counts cannot form one comparable line.
            expect(mixed.items[0]?.trend).toEqual([]);
            const reads = fixture.statements.slice(spanReadsAt);
            expect(reads.filter(statement => statement.includes('FROM captureSummaries'))).toHaveLength(1);
            expect(fixture.queryRows.slice(queryRowsAt + reads.findIndex(statement => statement.includes('FROM captureSummaries')))).toEqual([1]);
        } finally { await host.dispose(); await lease.release(); fixture.close(); }
    });

    it('retains measured zero error intervals after cumulative failures stop', async () => {
        const fixture = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const lease = await localCaptureBackground.acquireRuntime({ signal: new AbortController().signal, services: { storage } });
        try {
            // Counts remain measurable when all durations occupy the unbounded bucket.
            const point = (status: number, count: number, at: number): NormalizedMetricPoint => ({ ...histogram(status, ['0', '0', String(count)]),
                temporality: 'cumulative', count: String(count), timeUnixNano: String(at * 1_000_000) });
            const points = [point(200, 1, 2000), point(200, 2, 3000), point(500, 1, 2000), point(500, 1, 3000)];
            await lease.runtime.store.write(points.map(metric => ({ worktree: 'environment:env', kind: 'metric' as const, metric })));
            expect(await readKeyFlowWindow(lease.runtime, { environmentId: 'env', serviceName: 'checkout', since: 2000, until: 3000,
                measure: { kind: 'route', routes: [{ method: 'POST', route: '/checkout' }], statistic: 'errorRate' } }))
                .toMatchObject({ measurements: { value: 0, errorRate: 0, requestCount: 1, completeness: 'complete' },
                    trend: [{ since: 2000, until: 3000, value: 0, errorRate: 0, count: 1, unit: '1' }] });
        } finally { await lease.release(); fixture.close(); }
    });
    it('orders sampled route trend by observation time at the retained read owner', async () => {
        const fixture = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const lease = await localCaptureBackground.acquireRuntime({ signal: new AbortController().signal, services: { storage } });
        try {
            await lease.runtime.store.write([{ id: 'newer', worktree: 'environment:env', kind: 'span', source: 'otlp', at: 1500,
                serviceName: 'checkout', spanKind: 2, endpointMethod: 'POST', endpointRoute: '/returns', durationMs: 23 },
                { id: 'earlier', worktree: 'environment:env', kind: 'span', source: 'otlp', at: 1400,
                    serviceName: 'checkout', spanKind: 2, endpointMethod: 'POST', endpointRoute: '/returns', durationMs: 11 }]);
            const input = { environmentId: 'env', serviceName: 'checkout', since: 1000, until: 2000,
                measure: { kind: 'route', routes: [{ method: 'POST', route: '/returns' }], statistic: 'p95' } } as const;
            const chart = await readKeyFlowWindow(lease.runtime, input);
            expect(chart).toMatchObject({ trend: [{ since: 1400, value: 11 }, { since: 1500, value: 23 }] });
            // This local traffic fixture cannot read host pricing, which is only used for Spend.
            const windows = await readKeyFlowWindows(lease.runtime, [input], {} as PluginInvocationContext);
            expect(windows).toEqual([{ measurements: chart.measurements, routes: [], trend: [] }]);
        } finally { await lease.release(); fixture.close(); }
    });
    it('keeps sampled trend page counts independent of unrelated capture fields', async () => {
        const fixture = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const lease = await localCaptureBackground.acquireRuntime({ signal: new AbortController().signal, services: { storage } });
        const rowLimit = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows;
        const spanCount = rowLimit * 2 + 25;
        try {
            const spans = Array.from({ length: spanCount }, (_, index) => ({
                id: `request-${index}`, kind: 'span' as const, source: 'otlp' as const,
                serviceName: 'checkout', endpointMethod: 'POST', endpointRoute: '/returns', spanKind: 2,
                at: 1000 + index, durationMs: index + 1,
                httpStatusCode: index % 5 === 0 ? 500 : 200,
            }));
            await lease.runtime.store.write(spans.map(span => ({ ...span, worktree: 'environment:compact' })));
            await lease.runtime.store.write(spans.map(span => ({ ...span, worktree: 'environment:wide', shape: 'retained span shape '.repeat(64) })));
            const read = async (environmentId: string) => {
                const queryStart = fixture.statements.length;
                const chart = await readKeyFlowWindow(lease.runtime, {
                    environmentId, serviceName: 'checkout', since: 1000, until: 2000,
                    measure: { kind: 'route', routes: [{ method: 'POST', route: '/returns' }], statistic: 'p95' },
                });
                return { chart, spanReads: fixture.statements.slice(queryStart).filter(statement => statement.includes('spanKind = ?')).length };
            };
            const { chart, spanReads } = await read('wide');
            expect(chart.measurements).toMatchObject({ basis: 'sampled_spans', requestCount: spanCount, errorRate: 0.2 });
            expect(chart.trend.map(point => [point.since, point.value, point.errorRate])).toEqual(
                Array.from({ length: spanCount }, (_, index) => [1000 + index, index + 1, Number(index % 5 === 0)]));
            const compact = await read('compact');
            expect(spanReads).toBeGreaterThanOrEqual(Math.ceil(spanCount / rowLimit));
            expect(spanReads).toBe(compact.spanReads);
            expect(chart).toEqual(compact.chart);
        } finally { await lease.release(); fixture.close(); }
    });
    it('summarizes selected server spans using a single SQL result row across capture pages', async () => {
        const fixture = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const lease = await localCaptureBackground.acquireRuntime({ signal: new AbortController().signal, services: { storage } });
        const span = { worktree: 'environment:env', kind: 'span', source: 'otlp',
            serviceName: 'checkout', serviceVersion: 'v2', spanKind: 2, endpointMethod: 'POST', endpointRoute: '/returns' } as const;
        try {
            await lease.runtime.store.write(Array.from({ length: 225 }, (_, index) => ({
                ...span, id: `selected-${index}`, at: 1000 + Math.min(index, 222), durationMs: index + 1,
                serviceName: index === 224 ? null : index === 223 ? 'api' : span.serviceName,
                httpStatusCode: index % 5 === 0 ? 500 : 200,
            })));
            await lease.runtime.store.write([
                { ...span, id: 'outside-route', endpointRoute: '/orders', at: 1550, durationMs: 2000 },
                { ...span, id: 'outside-version', serviceVersion: 'v1', at: 1550, durationMs: 2000 },
            ]);
            const start = fixture.statements.length;
            const queryStart = fixture.queryRows.length;
            const result = await readKeyFlowWindow(lease.runtime, { environmentId: 'env', serviceVersion: 'v2',
                since: 1000, until: 2000, measure: { kind: 'route', routes: [{ method: 'POST', route: '/returns' }], statistic: 'p95' } }, false);
            expect(result).toMatchObject({ measurements: { value: 214, p50Ms: 113, p95Ms: 214, errorRate: 0.2,
                requestCount: 225, basis: 'sampled_spans', producers: [{}, { serviceName: 'api' }, { serviceName: 'checkout' }] }, trend: [] });
            const rows = fixture.statements.slice(start).flatMap((statement, index) => statement.includes('spanKind = ?')
                ? [fixture.queryRows[queryStart + index]] : []);
            expect(rows).toEqual([1]);
        } finally { await lease.release(); fixture.close(); }
    });

    it('reads only sampled spans for the selected service version and routes', async () => {
        const fixture = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const lease = await localCaptureBackground.acquireRuntime({ signal: new AbortController().signal, services: { storage } });
        const span = { worktree: 'environment:env', kind: 'span', source: 'otlp', at: 1500,
            serviceName: 'checkout', serviceVersion: 'v2', spanKind: 2, endpointMethod: 'POST', endpointRoute: '/returns', durationMs: 23 } as const;
        try {
            await lease.runtime.store.write([{ ...span, id: 'selected' }]);
            const read = () => readKeyFlowWindow(lease.runtime, { environmentId: 'env', serviceName: 'checkout', serviceVersion: 'v2',
                since: 1000, until: 2000, measure: { kind: 'route', routes: [{ method: 'POST', route: '/returns' }], statistic: 'p95' } });
            const start = fixture.queryRows.length;
            const selected = await read();
            const rows = fixture.queryRows.slice(start);
            expect(selected).toMatchObject({ measurements: { basis: 'sampled_spans', requestCount: 1, value: 23 },
                routes: [{ route: '/returns', measurements: { requestCount: 1, value: 23 } }], trend: [{ since: 1500, value: 23 }] });

            await lease.runtime.store.write([{ ...span, id: 'other-version', serviceVersion: 'v1', durationMs: 99 },
                { ...span, id: 'other-method', endpointMethod: 'GET', durationMs: 85 },
                { ...span, id: 'other-route', endpointRoute: '/order', durationMs: 62 }]);
            const expanded = fixture.queryRows.length;
            expect(await read()).toEqual(selected);
            expect(fixture.queryRows.slice(expanded)).toEqual(rows.slice(0, -1));
        } finally { await lease.release(); fixture.close(); }
    });
    it('reads retained metric points through the real Action, scopes the source, and keeps error trends measured', async () => {
        const fixture = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        // The daemon database and host admission are SDK process boundaries. The
        // real plugin, runtime, SQL store, metric arithmetic and DTOs run below them.
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        let admissions = 0;
        let metricsEnabled = true;
        let sourceEnvironmentId = 'env';
        const config = { environmentId: 'env', serviceName: 'checkout', serviceVersion: 'v1', windowMs: 1000,
            measure: { kind: 'route', routes: [{ method: 'POST', route: '/checkout' }], statistic: 'p95' },
            threshold: { operator: 'above', value: 50 } };
        const readSource = vi.fn(async ({ sourceInstanceId }: { sourceInstanceId: string }) => {
            if (sourceInstanceId !== 'health:environment:env') throw new PluginError({ code: 'source_access_denied' });
            return { v: 1, subject: { kind: 'environment', environmentId: sourceEnvironmentId }, checks: [{ checkId: 'flow',
                kind: { pluginId: 'happier.telemetry', localId: 'key-flow' }, binding: { kind: 'healthCheck' },
                config, periodMs: 1000, consecutiveFailuresBeforeAlerting: 1 }] };
        });
        const healthChecks = { readSource } as unknown as PluginServices['healthChecks'];
        const capabilities = () => resolveDeploymentTelemetryCapabilitiesV1({ metrics: metricsEnabled });
        const collectorReady = Promise.withResolvers<void>();
        let refreshAssignments: (() => Promise<void>) | undefined;
        const readAssignments = vi.fn(async () => [{ environmentId: 'env', tokenHash: null, capabilities: capabilities() }]);
        const deploymentTelemetry = {
            serverId: 'home', readAssignments,
            subscribeAssignmentsChanged(refresh: () => Promise<void>) {
                refreshAssignments = refresh;
                return () => { refreshAssignments = undefined; };
            },
            exposeEndpoint() { collectorReady.resolve(); return () => {}; },
        } as unknown as PluginServices['deploymentTelemetry'];
        const deploymentDatabases = { admitTelemetryRead: async () => {
            admissions += 1;
            return { environment: { serverId: 'home', environmentId: 'env', revision: 1 }, collectorMachineId: 'collector',
                capabilities: capabilities() };
        } } as unknown as PluginServices['deploymentDatabases'];
        const lifetime = new AbortController();
        const collector = runTelemetryCollector({ signal: lifetime.signal, services: { storage, deploymentTelemetry } });
        const lease = await localCaptureBackground.acquireRuntime({ signal: lifetime.signal, services: { storage } });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { storage, deploymentDatabases, healthChecks, deploymentTelemetry } });
        try {
            await collectorReady.promise;
            const good = histogram(200, ['1', '0', '0']), error = histogram(500, ['0', '1', '0']);
            await lease.runtime.store.write([
                { worktree: 'environment:env', kind: 'metric', metric: good },
                { worktree: 'environment:env', kind: 'metric', metric: error },
                { worktree: 'environment:other', kind: 'metric', metric: good },
            ]);
            fixture.statements.length = 0;
            const result = await host.invokeAction(databaseActionLocalIdV1(database.TELEMETRY_METRICS_READ_ACTION_ID_V1), {
                serverId: 'home', environmentId: 'env', serviceName: 'checkout', serviceVersion: 'v1', since: 1000, until: 2000,
                measure: { kind: 'route', routes: [{ method: 'POST', route: '/checkout' }], statistic: 'errorRate' },
            });
            expect(result).toMatchObject({ result: { status: 'up', measurements: { value: 0.5, unit: '1',
                basis: 'metric_points', completeness: 'complete', requestCount: 2, p50Ms: 10, p95Ms: expect.closeTo(91) } },
                routes: [{ result: { measurements: { errorRate: 0.5 } } }], trend: [{ since: 1000, until: 2000, value: 0.5, unit: '1', count: 2 }] });
            expect(admissions).toBe(1);
            expect(fixture.statements.every(sql => !/^\s*(INSERT|UPDATE|DELETE)/i.test(sql))).toBe(true);
            await lease.runtime.store.write([
                { worktree: 'environment:env', kind: 'metric',
                    metric: { ...good, dimensions: { ...good.dimensions, 'http.route': '/status' } } },
                { worktree: 'environment:env', kind: 'metric',
                    metric: { ...good, serviceName: 'another-service' } },
                { worktree: 'environment:env', kind: 'metric',
                    metric: { ...good, startTimeUnixNano: '3000000000', timeUnixNano: '4000000000' } },
            ]);
            const readHttp = (statistic: 'p95' | 'errorRate' | 'requests', serviceName = 'checkout') => host.invokeAction(
                databaseActionLocalIdV1(database.TELEMETRY_METRICS_READ_ACTION_ID_V1), {
                    serverId: 'home', environmentId: 'env', serviceName, serviceVersion: 'v1', since: 1000, until: 2000,
                    measure: { kind: 'http', statistic },
                });
            expect(await readHttp('p95')).toMatchObject({ result: { measurements: { requestCount: 3,
                p50Ms: expect.closeTo(7.5), p95Ms: expect.closeTo(86.5), errorRate: expect.closeTo(1 / 3),
                window: { since: 1000, until: 2000 } } }, routes: [], trend: [{ since: 1000, until: 2000,
                    unit: 'ms', value: expect.closeTo(86.5), count: 3, errorRate: expect.closeTo(1 / 3) }] });
            expect(await readHttp('errorRate')).toMatchObject({ result: { measurements: { value: expect.closeTo(1 / 3), unit: '1' } },
                trend: [{ value: expect.closeTo(1 / 3), unit: '1', count: 3 }] });
            expect(await readHttp('requests')).toMatchObject({ result: { measurements: { value: 3, unit: '{request}' } },
                trend: [{ value: 3, unit: '{request}', count: 3 }] });
            expect(await readHttp('p95', 'quiet-service')).toMatchObject({ result: { status: 'unknown',
                measurements: { completeness: 'unknown', reasons: ['no_traffic'] } }, trend: [] });
            const source = { kind: 'environment', serverId: 'home', environmentId: 'env' };
            expect(await host.invokeAction(databaseActionLocalIdV1(database.DATABASE_CAPTURE_STATUS_ACTION_ID_V1), { source }))
                .toMatchObject({ ok: true, source, coverage: { lostObservations: 0 } });
            vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(2000);
            const check = (sourceInstanceId = 'health:environment:env') => host.invokeAction(
                databaseActionLocalIdV1(database.TELEMETRY_KEY_FLOW_CHECK_ACTION_ID_V1),
                { sourceInstanceId, checkId: 'flow' }, { chosenMachine: { machineId: 'collector', installationId: 'installed' } });
            await expect(check('')).rejects.toMatchObject({ code: 'plugin_action_input_schema_invalid' });
            expect(readSource).not.toHaveBeenCalled();
            expect(await check()).toMatchObject({ status: 'degraded', latencyMs: expect.closeTo(91),
                measurements: { basis: 'metric_points', p95Ms: expect.closeTo(91), window: { since: 1000, until: 2000 } } });
            expect(readSource).toHaveBeenCalledTimes(1);
            await expect(check('health:environment:other-account')).rejects.toMatchObject({ code: 'source_access_denied' });
            expect(readSource).toHaveBeenCalledTimes(2);
            expect(readAssignments).toHaveBeenCalledTimes(1);
            metricsEnabled = false;
            await refreshAssignments?.();
            expect(await check()).toMatchObject({ status: 'unknown', cause: { reason: 'metrics_disabled' } });
            expect(readAssignments).toHaveBeenCalledTimes(2);
            metricsEnabled = true; sourceEnvironmentId = 'other';
            expect(await check()).toMatchObject({ status: 'unknown', cause: { reason: 'health_check_subject_mismatch' } });
            const gauge: NormalizedMetricPoint = { metricType: 'gauge', name: 'process.cpu.time', unit: 's', temporality: 'unspecified',
                serviceName: 'checkout', serviceInstanceId: 'one', dimensions: {}, value: 2.5,
                startTimeUnixNano: '0', timeUnixNano: '1500250000' };
            await lease.runtime.store.write([{ worktree: 'environment:env', kind: 'metric', metric: gauge }]);
            expect(await host.invokeAction(databaseActionLocalIdV1(database.TELEMETRY_METRICS_READ_ACTION_ID_V1), {
                serverId: 'home', environmentId: 'env', serviceName: 'checkout', since: 1000, until: 2000,
                measure: { kind: 'runtime', metricName: gauge.name, statistic: 'latest' },
            })).toMatchObject({ result: { status: 'up', measurements: { value: 2.5 } }, trend: [{ since: 1500.25, until: 1500.25, value: 2.5 }] });
            await lease.runtime.store.write([{ id: 'returns', worktree: 'environment:env', kind: 'span', source: 'otlp', at: 1500,
                serviceName: 'checkout', spanKind: 2, endpointMethod: 'POST', endpointRoute: '/returns', durationMs: 23 },
                { id: 'returns-earlier', worktree: 'environment:env', kind: 'span', source: 'otlp', at: 1400,
                    serviceName: 'checkout', spanKind: 2, endpointMethod: 'POST', endpointRoute: '/returns', durationMs: 11 }]);
            const readSample = (since = 1000) => host.invokeAction(databaseActionLocalIdV1(database.TELEMETRY_METRICS_READ_ACTION_ID_V1), {
                serverId: 'home', environmentId: 'env', serviceName: 'checkout', since, until: since + 1000,
                measure: { kind: 'route', routes: [{ method: 'POST', route: '/returns' }], statistic: 'p95' },
            });
            expect(await readSample()).toMatchObject({ result: { measurements: { value: 23, completeness: 'partial', basis: 'sampled_spans' } },
                trend: [{ since: 1400, value: 11 }, { since: 1500, value: 23 }] });
            lease.runtime.recordCoverage('environment:env', 'store_busy');
            expect(await readSample()).toMatchObject({ result: { status: 'unknown', cause: { reason: 'capture_coverage_lost' } },
                routes: [{ result: { status: 'unknown', cause: { reason: 'capture_coverage_lost' } } }] });
            // Records lost once say nothing about a window that starts afterwards.
            const later = Date.now() + 1_000;
            vi.setSystemTime(later + 2_000);
            await lease.runtime.store.write([{ id: 'returns-later', worktree: 'environment:env', kind: 'span', source: 'otlp', at: later + 500,
                serviceName: 'checkout', spanKind: 2, endpointMethod: 'POST', endpointRoute: '/returns', durationMs: 31 }]);
            expect(await readSample(later)).toMatchObject({ result: { measurements: { value: 31, completeness: 'partial', reasons: ['sampled_traffic'] } } });
        } finally {
            vi.useRealTimers();
            lifetime.abort();
            try { await collector; }
            finally { await host.dispose(); await lease.release(); fixture.close(); }
        }
    });

    it('skips SQLite runtime acquisition and endpoint discovery when metrics capability is disabled', async () => {
        const databaseOpens = vi.fn(async () => { throw new Error('runtime should not be acquired when metrics are disabled'); });
        const host = await createPluginTestkit({
            manifest: DATABASE_CAPTURE_PLUGIN.manifest,
            module: DATABASE_CAPTURE_PLUGIN,
            services: {
                storage: { daemon: { database: databaseOpens } } as unknown as PluginServices['storage'],
                deploymentDatabases: {
                    admitTelemetryRead: async ({ serverId, environmentId }) => ({
                        environment: { serverId, environmentId, revision: 1 },
                        collectorMachineId: 'collector',
                        capabilities: { metrics: false, appLlmCost: false, exceptions: false, events: false },
                    }),
                } as unknown as PluginServices['deploymentDatabases'],
            },
        });
        try {
            const result = await host.invokeAction(databaseActionLocalIdV1(database.TELEMETRY_METRICS_READ_ACTION_ID_V1), {
                serverId: 'home', environmentId: 'env', since: 1000, until: 2000,
                measure: { kind: 'http', statistic: 'p95' },
            });
            expect(result).toMatchObject({
                result: { status: 'unknown', cause: { reason: 'metrics_disabled' } },
                routes: [], trend: [],
            });
            expect(databaseOpens).toHaveBeenCalledTimes(0);
        } finally {
            await host.dispose();
        }
    });
});

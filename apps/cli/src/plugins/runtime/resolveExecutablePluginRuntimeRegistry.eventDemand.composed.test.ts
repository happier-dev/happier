import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { seedCurrentLocalPathPluginFixture } from '@/plugins/store/registry/currentState.testkit';

import type { PluginDaemonDatabaseLimitsPolicy } from './context/daemonDatabase';
import { DEFAULT_PLUGIN_DAEMON_DATABASE_LIMITS_POLICY } from './context/daemonDatabaseLimitsPolicy';
import { createStablePluginEventsBroker } from './invocation/services/events';
import { createPluginReloadController } from './reload/controller';
import { resolveExecutablePluginRuntimeRegistry, type ResolvedExecutablePluginRuntimeRegistry } from './resolveExecutablePluginRuntimeRegistry';

const publisherId = 'acme.event-publisher';
const subscriberId = 'acme.event-subscriber';
const marker = globalThis as typeof globalThis & {
    __HAPPIER_EVENT_DEMAND_TRACE?: unknown[];
    __HAPPIER_EVENT_DEMAND_IMPORT_GATE?: Promise<void>;
    __HAPPIER_EVENT_DEMAND_HANDLER_GATE?: Promise<void>;
};

async function withServingEventRuntime(
    verify: (
        runtime: ResolvedExecutablePluginRuntimeRegistry,
        trace: unknown[],
        publishSuccessor: (options?: Readonly<{
            replaceSubscriber?: boolean;
            beforePublish?(prepared: ResolvedExecutablePluginRuntimeRegistry): Promise<void>;
        }>) => Promise<ResolvedExecutablePluginRuntimeRegistry>,
        listenerErrors: readonly unknown[],
    ) => Promise<void>,
    { database, databaseLimits = DEFAULT_PLUGIN_DAEMON_DATABASE_LIMITS_POLICY }: Readonly<{
        database?: 'ready' | 'invalid';
        databaseLimits?: PluginDaemonDatabaseLimitsPolicy;
    }> = {},
): Promise<void> {
    const root = await mkdtemp(join(tmpdir(), 'happier-event-demand-'));
    const happyHomeDir = join(root, 'home');
    const trace: unknown[] = [];
    marker.__HAPPIER_EVENT_DEMAND_TRACE = trace;
    const listenerErrors: unknown[] = [];
    const stableEventsBroker = createStablePluginEventsBroker({ onListenerError: error => listenerErrors.push(error) });
    const runtimeOptions = {
        happyHomeDir, stableEventsBroker,
        ...(database ? { daemonDatabaseLimits: databaseLimits } : {}),
    };
    const controller = createPluginReloadController({
        resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry(runtimeOptions),
    });
    try {
        for (const plugin of [{
            id: publisherId,
            activation: { events: [{ kind: 'startup' }] },
            events: ['changed', 'unrelated'].map(id => ({
                id, kind: 'event', title: id, payloadSchema: { type: 'number' },
            })),
            module: 'export function activate() {}',
        }, {
            id: subscriberId,
            activation: { events: [] },
            events: [{
                id: 'watch-changed',
                kind: 'subscription',
                target: { kind: 'plugin', event: { pluginId: publisherId, localId: 'changed' }, optional: true },
                filterSchema: { type: 'number', minimum: 1 },
            }],
            module: `
                globalThis.__HAPPIER_EVENT_DEMAND_TRACE.push('imported');
                if (globalThis.__HAPPIER_EVENT_DEMAND_IMPORT_GATE) {
                    await globalThis.__HAPPIER_EVENT_DEMAND_IMPORT_GATE;
                }
                ${database ? `
                    const deliveries = {
                        migrations: [{ version: 1, id: '${database === "invalid" ? "undeclared-migration" : "create-deliveries"}', async up(tx) {
                            await tx.execute('CREATE TABLE deliveries (id INTEGER PRIMARY KEY)');
                        } }],
                        incumbentQueryFixture: { id: 'deliveries-readable', async run(tx) {
                            await tx.query('SELECT id FROM deliveries');
                        } },
                    };
                    export const daemonDatabases = { deliveries };
                ` : ''}
                export function activate(api) {
                    globalThis.__HAPPIER_EVENT_DEMAND_TRACE.push('activated');
                    api.events.register('watch-changed', async (payload, context) => {
                        ${database ? `
                            const store = await context.services.storage.daemon.database('deliveries', deliveries);
                            await store.execute('INSERT INTO deliveries (id) VALUES (?)', [payload]);
                        ` : ''}
                        globalThis.__HAPPIER_EVENT_DEMAND_TRACE.push(payload);
                        if (payload === 1) await globalThis.__HAPPIER_EVENT_DEMAND_HANDLER_GATE;
                    });
                }
            `,
        }]) {
            const pluginRoot = join(root, plugin.id);
            await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
            await writeFile(join(pluginRoot, '.happier-plugin', 'plugin.json'), JSON.stringify({
                schemaVersion: 2,
                id: plugin.id,
                version: '1.0.0',
                displayName: plugin.id,
                engines: { happier: '^0.3.0' },
                runtime: { apiVersion: 1 },
                entrypoints: { daemon: './daemon.mjs' },
                hostAccess: { required: [], optional: [] },
                activation: plugin.activation,
                contributes: {
                    events: plugin.events,
                    ...(database && plugin.id === subscriberId ? { daemonDatabases: [{
                        id: 'deliveries',
                        migrations: [{ version: 1, id: 'create-deliveries' }],
                        incumbentQueryFixtureId: 'deliveries-readable',
                        retention: [],
                    }] } : {}),
                },
            }));
            await writeFile(join(pluginRoot, 'daemon.mjs'), plugin.module);
            await seedCurrentLocalPathPluginFixture({
                happyHomeDir, pluginRoot, pluginId: plugin.id, manifestVersion: '1.0.0',
            });
        }
        const lease = await controller.acquireRuntimeRegistry();
        try {
            await verify(lease.registry, trace, async ({ replaceSubscriber = false, beforePublish } = {}) => {
                const changedPluginIds = replaceSubscriber ? [subscriberId] : [];
                if (replaceSubscriber) {
                    const pluginRoot = join(root, subscriberId);
                    await writeFile(join(pluginRoot, 'daemon.mjs'), `
                        export function activate(api) {
                            api.events.register('watch-changed', payload => {
                                globalThis.__HAPPIER_EVENT_DEMAND_TRACE.push(payload);
                            });
                        }
                    `);
                    await seedCurrentLocalPathPluginFixture({
                        happyHomeDir, pluginRoot, pluginId: subscriberId, manifestVersion: '1.0.0', replaceExisting: true,
                    });
                }
                const retained = controller.retainServingSlots!(new Set(changedPluginIds));
                const registry = await resolveExecutablePluginRuntimeRegistry({
                    ...runtimeOptions,
                    retainedActivationRegistryLeases: retained.leases,
                    servingPluginOccurrences: retained.occurrencesByPluginId,
                });
                if (beforePublish) {
                    try {
                        await beforePublish(registry);
                    } catch (error) {
                        await registry.dispose();
                        throw error;
                    }
                }
                const adoption = await controller.adoptPreparedRuntimeRegistry({
                    registry, changedPluginIds, runningSessionDisposition: 'retainRunningSessions',
                });
                expect(adoption).toMatchObject({ ok: true, registry });
                return registry;
            }, listenerErrors);
        } finally {
            await lease.release();
        }
    } finally {
        await controller.shutdown();
        delete marker.__HAPPIER_EVENT_DEMAND_TRACE;
        await rm(root, { recursive: true, force: true });
    }
}

describe('daemon event subscriber activation demand', () => {
    it('does not import or activate a plugin whose only runtime registration is an event subscription at cold start', async () => {
        await withServingEventRuntime(async (runtime, trace) => {
            expect(runtime.pluginDiagnosticsByPluginId[subscriberId] ?? []).toEqual([]);
            expect(trace).toEqual([]);
            expect(runtime.activatedPluginIds.has(subscriberId)).toBe(false);
        });
    });

    it('delivers the first matching event to the dormant subscriber and keeps later delivery ordered', async () => {
        await withServingEventRuntime(async (runtime, trace) => {
            const publisher = runtime.createPluginEventsService?.({ pluginId: publisherId, pluginVersion: '1.0.0' });
            expect(publisher).toBeDefined();
            expect(publisher).not.toBeNull();
            expect(await publisher!.emit('unrelated', 0)).toMatchObject({ subscriberCount: 0 });
            expect(await publisher!.emit('changed', 0)).toMatchObject({ subscriberCount: 1 });
            trace.push('before matching event');
            expect(await publisher!.emit('changed', 1)).toMatchObject({ subscriberCount: 1 });
            expect(await publisher!.emit('changed', 2)).toMatchObject({ subscriberCount: 1 });
            await vi.waitFor(() => expect(trace).toEqual(['before matching event', 'imported', 'activated', 1, 2]));
        });
    });

    it.each(['ready', 'invalid'] as const)('settles the admitted Event queue on a cold handover with database readiness %s', async (database) => {
        await withServingEventRuntime(async (runtime, trace, publishSuccessor, listenerErrors) => {
            const occurrenceId = runtime.readPluginOccurrenceId(subscriberId);
            expect(occurrenceId).toBeTruthy();
            const publisher = runtime.createPluginEventsService!({ pluginId: publisherId, pluginVersion: '1.0.0' });
            let resumeImport!: () => void;
            marker.__HAPPIER_EVENT_DEMAND_IMPORT_GATE = new Promise(resolve => { resumeImport = resolve; });
            try {
                await expect(publisher.emit('changed', 1)).resolves.toMatchObject({ subscriberCount: 1 });
                await vi.waitFor(() => expect(trace).toEqual(['imported']));
                const successor = await publishSuccessor();
                expect(successor.readPluginOccurrenceId(subscriberId)).toBe(occurrenceId);
                const successorPublisher = successor.createPluginEventsService!({
                    pluginId: publisherId, pluginVersion: '1.0.0',
                });
                await expect(successorPublisher.emit('changed', 2)).resolves.toMatchObject({ subscriberCount: 1 });
                resumeImport();
                if (database === 'ready') {
                    // The trace records each delivery only after its real SQLite write.
                    await vi.waitFor(() => expect({ trace, listenerErrors }).toEqual({
                        trace: ['imported', 'activated', 1, 2],
                        listenerErrors: [],
                    }), { timeout: 10_000 });
                } else {
                    await vi.waitFor(() => expect(successor.pluginDiagnosticsByPluginId[subscriberId])
                        .toEqual(expect.arrayContaining([expect.objectContaining({ code: 'plugin_activation_failed' })])));
                    expect(successor.activatedPluginIds.has(subscriberId)).toBe(false);
                    await expect(successorPublisher.emit('changed', 3)).resolves.toMatchObject({ subscriberCount: 0 });
                    expect(trace).toEqual(['imported', 'activated']);
                }
            } finally {
                resumeImport();
                delete marker.__HAPPIER_EVENT_DEMAND_IMPORT_GATE;
            }
        }, { database });
    });

    it('keeps a retained subscriber unavailable when its database fails before successor publication', async () => {
        const preparing = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        const databaseLimits: PluginDaemonDatabaseLimitsPolicy = {
            ...DEFAULT_PLUGIN_DAEMON_DATABASE_LIMITS_POLICY,
            async resolvePluginLimits(pluginId, context) {
                if (pluginId === subscriberId) {
                    preparing.resolve();
                    await resume.promise;
                }
                return DEFAULT_PLUGIN_DAEMON_DATABASE_LIMITS_POLICY.resolvePluginLimits(pluginId, context);
            },
        };
        await withServingEventRuntime(async (runtime, trace, publishSuccessor) => {
            const publisher = runtime.createPluginEventsService!({ pluginId: publisherId, pluginVersion: '1.0.0' });
            const diagnostic = expect.arrayContaining([expect.objectContaining({ code: 'plugin_activation_failed' })]);
            try {
                await expect(publisher.emit('changed', 1)).resolves.toMatchObject({ subscriberCount: 1 });
                await preparing.promise;
                expect(runtime.activatedPluginIds.has(subscriberId)).toBe(true);
                const successor = await publishSuccessor({
                    async beforePublish(prepared) {
                        expect(prepared.activatedPluginIds.has(subscriberId)).toBe(true);
                        resume.resolve();
                        await vi.waitFor(() => expect(runtime.pluginDiagnosticsByPluginId[subscriberId]).toEqual(diagnostic));
                    },
                });
                expect(successor.pluginDiagnosticsByPluginId[subscriberId]).toEqual(diagnostic);
                expect(successor.activatedPluginIds.has(subscriberId)).toBe(false);
                const successorPublisher = successor.createPluginEventsService!({
                    pluginId: publisherId, pluginVersion: '1.0.0',
                });
                await expect(successorPublisher.emit('changed', 2)).resolves.toMatchObject({ subscriberCount: 0 });
                expect(trace).toEqual(['imported', 'activated']);
            } finally {
                resume.resolve();
            }
        }, { database: 'invalid', databaseLimits });
    });

    it('cancels admitted deliveries when the cold subscriber loses its source custody', async () => {
        await withServingEventRuntime(async (runtime, trace, publishSuccessor, listenerErrors) => {
            const occurrenceId = runtime.readPluginOccurrenceId(subscriberId);
            expect(occurrenceId).toBeTruthy();
            const publisher = runtime.createPluginEventsService!({ pluginId: publisherId, pluginVersion: '1.0.0' });
            let resumeImport!: () => void;
            marker.__HAPPIER_EVENT_DEMAND_IMPORT_GATE = new Promise(resolve => { resumeImport = resolve; });
            try {
                const first = await publisher.emit('changed', 1);
                expect(first.subscriberCount).toBe(1);
                await vi.waitFor(() => expect(trace).toEqual(['imported']));
                const second = await publisher.emit('changed', 2);
                expect(second.subscriberCount).toBe(1);

                const successor = await publishSuccessor({ replaceSubscriber: true });
                expect(successor.readPluginOccurrenceId(subscriberId)).toBeTruthy();
                expect(successor.readPluginOccurrenceId(subscriberId)).not.toBe(occurrenceId);
                const cancelled = (sequence: number) => expect.objectContaining({
                    publication: expect.objectContaining({ event: expect.objectContaining({ sequence }) }),
                    error: expect.objectContaining({ code: 'plugin_events_delivery_cancelled' }),
                });
                await vi.waitFor(() => expect(listenerErrors).toEqual(expect.arrayContaining([
                    cancelled(first.sequence), cancelled(second.sequence),
                ])));
                expect(listenerErrors).toHaveLength(2);
                expect(trace).toEqual(['imported']);

                const successorPublisher = successor.createPluginEventsService!({
                    pluginId: publisherId, pluginVersion: '1.0.0',
                });
                await expect(successorPublisher.emit('changed', 3)).resolves.toMatchObject({ subscriberCount: 1 });
                await vi.waitFor(() => expect(trace).toEqual(['imported', 3]));
            } finally {
                resumeImport();
                delete marker.__HAPPIER_EVENT_DEMAND_IMPORT_GATE;
            }
        });
    });

    it('keeps already-admitted work ahead of new deliveries when an active successor publishes', async () => {
        await withServingEventRuntime(async (runtime, trace, publishSuccessor) => {
            const publisher = runtime.createPluginEventsService!({ pluginId: publisherId, pluginVersion: '1.0.0' });
            let resumeHandler!: () => void;
            marker.__HAPPIER_EVENT_DEMAND_HANDLER_GATE = new Promise(resolve => { resumeHandler = resolve; });
            try {
                await expect(publisher.emit('changed', 1)).resolves.toMatchObject({ subscriberCount: 1 });
                await vi.waitFor(() => expect(trace).toEqual(['imported', 'activated', 1]));
                await expect(publisher.emit('changed', 2)).resolves.toMatchObject({ subscriberCount: 1 });
                const successor = await publishSuccessor();
                expect(successor.activatedPluginIds.has(subscriberId)).toBe(true);
                const successorPublisher = successor.createPluginEventsService!({
                    pluginId: publisherId, pluginVersion: '1.0.0',
                });
                await expect(successorPublisher.emit('changed', 3)).resolves.toMatchObject({ subscriberCount: 1 });
                resumeHandler();
                await vi.waitFor(() => expect(trace).toEqual(['imported', 'activated', 1, 2, 3]));
            } finally {
                resumeHandler();
                delete marker.__HAPPIER_EVENT_DEMAND_HANDLER_GATE;
            }
        });
    });
});

import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1 } from '@happier-dev/protocol/machines/roles/machineRolesV1';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { createDeploymentTelemetryHost } from '@/deployments/telemetry/collectorHost';
import { createTargetActionInvocationRegistry } from '../../invocation/targetActionRegistry';
import { createTargetActionHostBindingResolver } from '../../hostAccess/resolve';
import { createManagedPluginSourceCustody } from './runtimeIdentity.testkit';
import type { PluginRuntimeOccurrenceId } from '../../runtimeSlots';

import type { ParsedPluginEventContributionV1 } from '@happier-dev/protocol';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import { createPluginInvocationServiceBinding, createUnavailablePluginInvocationServiceBinding } from '../../invocation/services/factory';
import {
    createUnavailablePluginServices,
} from '../../invocation/services/unavailable';
import { createPluginInvocationPresentation } from '../../invocation/services/interactions';
import { createProductionPluginInvocationServiceOwners } from '../../invocation/services/production';
import { createPluginInvocationHostPolicyResolver } from '../../hostAccess/resolve';
import type { StablePluginAccountStorageHost } from '../../context/storage';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import { ingestCanonicalPluginManifest } from '@/plugins/manifest/ingest';
import { activatePluginRuntimeRegistry } from '../manager';
import type { TargetInvocationServiceOwner } from './targetHooks';
import { createBackgroundServiceRunnerHost, type PluginBackgroundServiceRunnerRegistration } from './backgroundServices';

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((innerResolve) => {
        resolve = innerResolve;
    });
    return { promise, resolve };
}

function registration(
    localId: string,
    runner: PluginBackgroundServiceRunnerRegistration['runner'],
) {
    return Object.freeze({
        pluginId: 'acme.indexer',
        pluginVersion: '1.0.0',
        occurrenceId: 'generation-one',
        localId,
        runner,
    });
}

describe('background service runner host', () => {
    it('reports unavailable required HostAccess as a typed non-start', async () => {
        const runner = vi.fn(async () => {});
        const diagnostics: unknown[] = [];
        const host = createBackgroundServiceRunnerHost({
            registrations: [registration('network-supervisor', runner)],
            createContext() {
                return Object.freeze({
                    unavailable: Object.freeze({
                        code: 'plugin_host_access_service_unavailable',
                        hostAccessId: 'gateway',
                        status: 'unavailable',
                    }),
                });
            },
            onDiagnostic(event) {
                diagnostics.push(event);
            },
        });

        host.start();
        await host.settle(['acme.indexer']);

        expect(runner).not.toHaveBeenCalled();
        expect(diagnostics).toEqual([{
            code: 'background_service_unavailable',
            pluginId: 'acme.indexer',
            occurrenceId: 'generation-one',
            localId: 'network-supervisor',
            reason: {
                code: 'plugin_host_access_service_unavailable',
                hostAccessId: 'gateway',
                status: 'unavailable',
            },
        }]);
        await host.dispose();
    });

    it('does not start committed work when the daemon invocation-service owner is unavailable', async () => {
        const pluginId = 'acme.missing-invocation-services';
        const ingested = ingestCanonicalPluginManifest({
            schemaVersion: 2,
            id: pluginId,
            version: '1.0.0',
            displayName: 'Missing invocation services',
            engines: { happier: '^0.3.0' },
            runtime: { apiVersion: 1 },
            entrypoints: { daemon: './daemon.mjs' },
            contributes: { backgroundServices: [{ id: 'indexer' }] },
        }, { sourceProvenance: 'registryCustodied' });
        if (!ingested.ok) {
            throw new Error(ingested.diagnostics.map((item) => item.message).join('\n'));
        }
        const contributes = {
            agents: [],
            actions: [],
            resources: [],
            activationTargets: [{
                provenance: 'first_party',
                source: { kind: 'bundled' },
                pluginId,
                manifestPath: '/virtual/happier.plugin.json',
                daemonEntryPath: '/virtual/daemon.mjs',
                sourceSpec: {
                    kind: 'package',
                    locator: '@happier-dev/plugins-missing-invocation-services',
                    trustPolicy: 'bundled_trusted',
                    installPolicy: 'copy',
                },
                activationEvents: [],
                manifest: ingested.manifest,
            }],
            catalogEntriesById: Object.freeze({}),
            agentDefinitionsById: new Map(),
            pluginDiagnosticsByPluginId: Object.freeze({}),
        } as unknown as ResolvedContributionRegistry;
        const runner = vi.fn(async () => {});
        const activated = await activatePluginRuntimeRegistry({
            contributes,
            generation: 1,
            resolveActivationSource: () => ({
                kind: 'bundled',
                moduleId: '@happier-dev/plugins-missing-invocation-services/daemon',
                load: async () => ({
                    activate(api: { backgroundServices: { register(id: string, value: typeof runner): void } }) {
                        api.backgroundServices.register('indexer', runner);
                    },
                }),
            }),
        });

        activated.startAdoptedBackgroundServices();
        await Promise.resolve();

        expect(runner).not.toHaveBeenCalled();
        expect(activated.pluginDiagnosticsByPluginId[pluginId]).toContainEqual({
            code: 'plugin_activation_failed',
            message: expect.stringMatching(/invocation-service owner is unavailable/i),
        });
        await activated.dispose();
    });

    it.each(['resolved', 'rejected'] as const)('binds an adopted daemon background runner to canonical network.client HostAccess and isolates its %s settlement', async (outcome) => {
        const pluginId = `acme.background-host-access-${outcome}`;
        const ingested = ingestCanonicalPluginManifest({
            schemaVersion: 2,
            id: pluginId,
            version: '1.0.0',
            displayName: 'Background HostAccess',
            engines: { happier: '^0.3.0' },
            runtime: { apiVersion: 1 },
            entrypoints: { daemon: './daemon.mjs' },
            hostAccess: {
                required: [{
                    id: 'gateway',
                    capability: 'network.client',
                    reason: 'Maintain the remote gateway WebSocket connection',
                    scope: {
                        targets: [{ kind: 'fixedOrigin', origin: 'https://gateway.example.test' }],
                        transports: ['websocket'],
                    },
                }],
                optional: [],
            },
            contributes: {
                backgroundServices: [{ id: 'gateway-supervisor' }],
            },
        }, { sourceProvenance: 'registryCustodied' });
        if (!ingested.ok) {
            throw new Error(ingested.diagnostics.map((item) => item.message).join('\n'));
        }
        const runner = vi.fn(async () => {
            if (outcome === 'rejected') throw new Error('Gateway observer stopped');
        });
        const policyCalls: Array<Readonly<{ target: unknown; context: unknown }>> = [];
        const policyBindings: ReturnType<typeof createUnavailablePluginInvocationServiceBinding>[] = [];
        const serviceBindings: ReturnType<typeof createUnavailablePluginInvocationServiceBinding>[] = [];
        let ordinaryBindingCalls = 0;
        const resolvePolicy = createPluginInvocationHostPolicyResolver({
            createServiceBinding(generation, id) {
                return createPluginInvocationServiceBinding(generation, id);
            },
        });
        const invocationServices = {
            createOrdinaryServiceBinding() {
                ordinaryBindingCalls += 1;
                return createUnavailablePluginInvocationServiceBinding('1', 'ordinary-background-policy');
            },
            resolveInvocationHostPolicy(target, context) {
                policyCalls.push(Object.freeze({ target, context }));
                const resolved = resolvePolicy(target, context);
                policyBindings.push(resolved.serviceBinding);
                return resolved;
            },
            createServices(_seed, binding) {
                serviceBindings.push(binding);
                return createUnavailablePluginServices();
            },
        } satisfies TargetInvocationServiceOwner;
        const contributes = {
            agents: [],
            actions: [],
            resources: [],
            activationTargets: [{
                provenance: 'first_party',
                source: { kind: 'bundled' },
                pluginId,
                manifestPath: '/virtual/happier.plugin.json',
                daemonEntryPath: '/virtual/daemon.mjs',
                sourceSpec: {
                    kind: 'package',
                    locator: '@happier-dev/plugins-background-host-access',
                    trustPolicy: 'bundled_trusted',
                    installPolicy: 'copy',
                },
                activationEvents: [],
                manifest: ingested.manifest,
            }],
            catalogEntriesById: Object.freeze({}),
            agentDefinitionsById: new Map(),
            pluginDiagnosticsByPluginId: Object.freeze({}),
        } as unknown as ResolvedContributionRegistry;
        const terminalFailure = vi.fn();
        const activated = await activatePluginRuntimeRegistry({
            contributes,
            generation: 1,
            invocationServices,
            onTerminalActivationFailure: terminalFailure,
            adoptActivationComponent: vi.fn(),
            resolveActivationSource: () => ({
                kind: 'bundled',
                moduleId: '@happier-dev/plugins-background-host-access/daemon',
                load: async () => ({
                    activate(api: { backgroundServices: { register(id: string, value: typeof runner): void } }) {
                        api.backgroundServices.register('gateway-supervisor', runner);
                    },
                }),
            }),
        });

        activated.startAdoptedBackgroundServices();
        await vi.waitFor(() => expect(runner).toHaveBeenCalledOnce());
        await new Promise<void>((resolve) => setImmediate(resolve));

        expect(policyCalls).toEqual([{
            target: {
                pluginId,
                occurrenceId: activated.readPluginOccurrenceId(pluginId),
                qualifiedId: `${pluginId}/backgroundServices/gateway-supervisor`,
            },
            context: expect.objectContaining({
                surface: 'background',
                hostAccessRequests: [
                    { request: ingested.manifest.hostAccess.required[0], required: true },
                ],
            }),
        }]);
        expect(policyCalls[0]?.context).not.toHaveProperty('executionRealm');
        expect(ordinaryBindingCalls).toBe(0);
        expect(serviceBindings).toEqual(policyBindings);
        expect(terminalFailure).not.toHaveBeenCalled();
        expect(activated.activatedPluginIds.has(pluginId)).toBe(true);
        expect(activated.failedActivationPluginIds.has(pluginId)).toBe(false);
        expect(activated.targetActivationFacts).toContainEqual(expect.objectContaining({
            pluginId,
            status: 'active',
        }));
        await activated.dispose();
    });

    it('binds an adopted daemon background runner to its canonical storage.account HostAccess policy', async () => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-background-account-storage-'));
        const pluginId = 'acme.background-account-storage';
        const ingested = ingestCanonicalPluginManifest({
            schemaVersion: 2,
            id: pluginId,
            version: '1.0.0',
            displayName: 'Background Account storage',
            engines: { happier: '^0.3.0' },
            runtime: { apiVersion: 1 },
            entrypoints: { daemon: './daemon.mjs' },
            hostAccess: {
                required: [{
                    id: 'account-state',
                    capability: 'storage.account',
                    reason: 'Maintain the declared Account state.',
                    scope: { enabled: true },
                }],
                optional: [],
            },
            contributes: {
                backgroundServices: [{ id: 'account-state-supervisor' }],
            },
        }, { sourceProvenance: 'registryCustodied' });
        if (!ingested.ok) {
            throw new Error(ingested.diagnostics.map((item) => item.message).join('\n'));
        }
        const runner = vi.fn(async () => {});
        const policyCalls: Array<Readonly<{ target: unknown; context: unknown }>> = [];
        const policyBindings: unknown[] = [];
        const serviceBindings: unknown[] = [];
        let ordinaryBindingCalls = 0;
        const account = Object.freeze({ marker: 'background_account_storage_bound' }) as unknown as PluginAccountStorageScope;
        const bind = vi.fn(() => account);
        const accountStorage: StablePluginAccountStorageHost = Object.freeze({ bind });
        const owners = createProductionPluginInvocationServiceOwners({
            loggerSink: { write() {} },
            storagePaths: resolvePluginStorePaths({ happyHomeDir }),
            accountStorage,
        });
        const invocationServices = {
            createOrdinaryServiceBinding(...args: Parameters<typeof owners.createOrdinaryServiceBinding>) {
                ordinaryBindingCalls += 1;
                return owners.createOrdinaryServiceBinding(...args);
            },
            resolveInvocationHostPolicy(target, context) {
                policyCalls.push(Object.freeze({ target, context }));
                const resolved = owners.resolveInvocationHostPolicy(target, context);
                policyBindings.push(resolved.serviceBinding);
                return resolved;
            },
            createServices(seed, binding) {
                serviceBindings.push(binding);
                return owners.createServices(seed, binding);
            },
        } satisfies TargetInvocationServiceOwner;
        const contributes = {
            agents: [],
            actions: [],
            resources: [],
            activationTargets: [{
                provenance: 'first_party',
                source: { kind: 'bundled' },
                pluginId,
                manifestPath: '/virtual/happier.plugin.json',
                daemonEntryPath: '/virtual/daemon.mjs',
                sourceSpec: {
                    kind: 'package',
                    locator: '@happier-dev/plugins-background-account-storage',
                    trustPolicy: 'bundled_trusted',
                    installPolicy: 'copy',
                },
                activationEvents: [],
                manifest: ingested.manifest,
            }],
            catalogEntriesById: Object.freeze({}),
            agentDefinitionsById: new Map(),
            pluginDiagnosticsByPluginId: Object.freeze({}),
        } as unknown as ResolvedContributionRegistry;
        let activated: Awaited<ReturnType<typeof activatePluginRuntimeRegistry>> | null = null;
        try {
            activated = await activatePluginRuntimeRegistry({
                contributes,
                generation: 1,
                invocationServices,
                resolveActivationSource: () => ({
                    kind: 'bundled',
                    moduleId: '@happier-dev/plugins-background-account-storage/daemon',
                    load: async () => ({
                        activate(api: { backgroundServices: { register(id: string, value: typeof runner): void } }) {
                            api.backgroundServices.register('account-state-supervisor', runner);
                        },
                    }),
                }),
            });

            activated.startAdoptedBackgroundServices();
            await vi.waitFor(() => expect(runner).toHaveBeenCalledOnce());

            expect(policyCalls).toEqual([{
                target: {
                    pluginId,
                    occurrenceId: activated.readPluginOccurrenceId(pluginId),
                    qualifiedId: `${pluginId}/backgroundServices/account-state-supervisor`,
                },
                context: expect.objectContaining({
                    surface: 'background',
                    hostAccessRequests: [
                        { request: ingested.manifest.hostAccess.required[0], required: true },
                    ],
                }),
            }]);
            expect(ordinaryBindingCalls).toBe(0);
            expect(serviceBindings).toEqual(policyBindings);
            expect(bind).toHaveBeenCalledOnce();
        } finally {
            await activated?.dispose();
            await owners.dispose();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });

    it('lets the service owner report unavailable operations inside an adopted runner', async () => {
        const pluginId = 'acme.background-required-host-access';
        const ingested = ingestCanonicalPluginManifest({
            schemaVersion: 2,
            id: pluginId,
            version: '1.0.0',
            displayName: 'Required background HostAccess',
            engines: { happier: '^0.3.0' },
            runtime: { apiVersion: 1 },
            entrypoints: { daemon: './daemon.mjs' },
            hostAccess: {
                required: [{
                    id: 'gateway',
                    capability: 'network',
                    reason: 'Maintain the remote gateway connection',
                    scope: {
                        targets: [{ kind: 'fixedOrigin', origin: 'https://gateway.example.test' }],
                    },
                }],
                optional: [],
            },
            contributes: { backgroundServices: [{ id: 'gateway-supervisor' }] },
        }, { sourceProvenance: 'registryCustodied' });
        if (!ingested.ok) {
            throw new Error(ingested.diagnostics.map((item) => item.message).join('\n'));
        }
        let observedCode: string | undefined;
        const runner = vi.fn(async (context: BackgroundServiceContext) => {
            try {
                await context.services.http.request({ method: 'GET', url: 'https://gateway.example.test', redirect: 'error' });
            } catch (error) {
                if (!(error instanceof PluginError)) throw error;
                observedCode = error.code;
            }
        });
        const policyBinding = createUnavailablePluginInvocationServiceBinding('1', 'required-background-policy');
        let policyCalls = 0;
        const resolvePolicy = createPluginInvocationHostPolicyResolver({
            createServiceBinding: () => policyBinding,
        });
        const invocationServices = {
            createOrdinaryServiceBinding() {
                throw new Error('Declared HostAccess must not use the ordinary binding');
            },
            resolveInvocationHostPolicy(_target, context) {
                policyCalls += 1;
                return resolvePolicy(_target, context);
            },
            createServices() {
                return createUnavailablePluginServices();
            },
        } satisfies TargetInvocationServiceOwner;
        const contributes = {
            agents: [],
            actions: [],
            resources: [],
            activationTargets: [{
                provenance: 'first_party',
                source: { kind: 'bundled' },
                pluginId,
                manifestPath: '/virtual/happier.plugin.json',
                daemonEntryPath: '/virtual/daemon.mjs',
                sourceSpec: {
                    kind: 'package',
                    locator: '@happier-dev/plugins-background-required-host-access',
                    trustPolicy: 'bundled_trusted',
                    installPolicy: 'copy',
                },
                activationEvents: [],
                manifest: ingested.manifest,
            }],
            catalogEntriesById: Object.freeze({}),
            agentDefinitionsById: new Map(),
            pluginDiagnosticsByPluginId: Object.freeze({}),
        } as unknown as ResolvedContributionRegistry;
        const activated = await activatePluginRuntimeRegistry({
            contributes,
            generation: 1,
            invocationServices,
            resolveActivationSource: () => ({
                kind: 'bundled',
                moduleId: '@happier-dev/plugins-background-required-host-access/daemon',
                load: async () => ({
                    activate(api: { backgroundServices: { register(id: string, value: typeof runner): void } }) {
                        api.backgroundServices.register('gateway-supervisor', runner);
                    },
                }),
            }),
        });

        activated.startAdoptedBackgroundServices();
        await vi.waitFor(() => expect(observedCode).toBe('plugin_service_unavailable'));
        expect(policyCalls).toBe(1);
        expect(activated.activatedPluginIds.has(pluginId)).toBe(true);
        expect(activated.failedActivationPluginIds.has(pluginId)).toBe(false);
        await activated.dispose();
    });

    it('lets a composed reload registry delegate lifecycle without re-owning retained generations', async () => {
        const contributes = {
            agents: [],
            actions: [],
            resources: [],
            activationTargets: [],
            catalogEntriesById: Object.freeze({}),
            agentDefinitionsById: new Map(),
            pluginDiagnosticsByPluginId: Object.freeze({}),
        } as unknown as ResolvedContributionRegistry;
        const componentBase = await activatePluginRuntimeRegistry({
            contributes,
            generation: 1,
            pluginIds: Object.freeze([]),
        });
        const start = vi.fn(componentBase.startAdoptedBackgroundServices);
        const retire = vi.fn(componentBase.retireBackgroundServices);
        const settle = vi.fn(componentBase.settleRetiredBackgroundServices);
        const component = {
            ...componentBase,
            startAdoptedBackgroundServices: start,
            retireBackgroundServices: retire,
            settleRetiredBackgroundServices: settle,
        };
        const composed = await activatePluginRuntimeRegistry({
            contributes,
            generation: 2,
            pluginIds: Object.freeze([]),
            retainedRegistries: Object.freeze([component]),
        });

        composed.startAdoptedBackgroundServices();
        composed.startAdoptedBackgroundServices();
        composed.retireBackgroundServices(['acme.retained']);
        await composed.settleRetiredBackgroundServices(['acme.retained']);

        expect(start).toHaveBeenCalledOnce();
        expect(retire).toHaveBeenCalledOnce();
        expect(settle).toHaveBeenCalledOnce();
        await composed.dispose();
        await componentBase.dispose();
    });

    it('starts each committed registration at most once with factual headless context', async () => {
        const stopped = deferred();
        const completed = deferred();
        const seen: Array<Readonly<{ surface: string; session: unknown; aborted: boolean }>> = [];
        const runner = vi.fn(async (context) => {
            seen.push({
                surface: context.surface,
                session: context.session,
                aborted: context.signal.aborted,
            });
            await stopped.promise;
            completed.resolve();
        });
        const host = createBackgroundServiceRunnerHost({
            registrations: [registration('memory-indexer', runner)],
            createContext(input) {
                return Object.freeze({
                    context: Object.freeze({
                        plugin: Object.freeze({ id: input.pluginId, version: input.pluginVersion }),
                        contribution: Object.freeze({
                            id: input.localId,
                            qualifiedId: `${input.pluginId}/backgroundServices/${input.localId}`,
                        }),
                        surface: 'background' as const,
                        invokedAtMs: 1,
                        signal: input.signal,
                        services: createUnavailablePluginServices(),
                        ui: createPluginInvocationPresentation({
                            currentSession: null,
                            signal: input.signal,
                            isOccurrenceCurrent: input.isOccurrenceCurrent,
                        }),
                    }),
                    complete() {},
                });
            },
        });

        expect(runner).not.toHaveBeenCalled();
        host.start();
        host.start();
        await Promise.resolve();

        expect(runner).toHaveBeenCalledOnce();
        expect(seen).toEqual([{ surface: 'background', session: undefined, aborted: false }]);
        stopped.resolve();
        await completed.promise;
        host.start();
        await Promise.resolve();
        expect(runner).toHaveBeenCalledOnce();
        await host.dispose();
    });

    it('aborts and settles cooperative services while isolating failures from siblings', async () => {
        const siblingStopped = deferred();
        const failure = new Error('index rebuild failed');
        const diagnostics: string[] = [];
        const host = createBackgroundServiceRunnerHost({
            registrations: [
                registration('broken', async () => { throw failure; }),
                registration('healthy', async (context) => {
                    await new Promise<void>((resolve) => {
                        context.signal.addEventListener('abort', () => resolve(), { once: true });
                    });
                    siblingStopped.resolve();
                }),
            ],
            createContext(input) {
                return Object.freeze({
                    context: Object.freeze({
                        plugin: Object.freeze({ id: input.pluginId, version: input.pluginVersion }),
                        contribution: Object.freeze({ id: input.localId, qualifiedId: input.localId }),
                        surface: 'background' as const,
                        invokedAtMs: 1,
                        signal: input.signal,
                        services: createUnavailablePluginServices(),
                        ui: createPluginInvocationPresentation({ currentSession: null, signal: input.signal, isOccurrenceCurrent: input.isOccurrenceCurrent }),
                    }),
                    complete() {},
                });
            },
            onDiagnostic(event) {
                diagnostics.push(`${event.code}:${event.localId}`);
            },
        });

        host.start();
        await vi.waitFor(() => {
            expect(diagnostics).toEqual(['background_service_failed:broken']);
        });

        host.retire(['acme.indexer']);
        await host.settle(['acme.indexer']);
        await siblingStopped.promise;
        expect(diagnostics).toEqual(['background_service_failed:broken']);
    });

    it.each([undefined, 25])('settles retired service work using only a caller budget (%s)', async (settlementTimeoutMs) => {
        vi.useFakeTimers();
        const diagnostics: string[] = [];
        const work = deferred();
        let retirementSignal: AbortSignal | undefined;
        const host = createBackgroundServiceRunnerHost({
            registrations: [registration('ignores-abort', async (context) => {
                retirementSignal = context.signal;
                await work.promise;
            })],
            settlementTimeoutMs,
            createContext(input) {
                return Object.freeze({
                    context: Object.freeze({
                        plugin: Object.freeze({ id: input.pluginId, version: input.pluginVersion }),
                        contribution: Object.freeze({ id: input.localId, qualifiedId: input.localId }),
                        surface: 'background' as const,
                        invokedAtMs: 1,
                        signal: input.signal,
                        services: createUnavailablePluginServices(),
                        ui: createPluginInvocationPresentation({ currentSession: null, signal: input.signal, isOccurrenceCurrent: input.isOccurrenceCurrent }),
                    }),
                    complete() {},
                });
            },
            onDiagnostic(event) {
                diagnostics.push(event.code);
            },
        });

        host.start();
        await Promise.resolve();
        host.retire(['acme.indexer']);
        let settled = false;
        const settlement = host.settle(['acme.indexer']).then(() => { settled = true; });
        try {
            expect(retirementSignal?.aborted).toBe(true);
            if (settlementTimeoutMs === undefined) {
                await vi.advanceTimersByTimeAsync(5_001);
                expect(settled).toBe(false);
                expect(diagnostics).toEqual([]);
                work.resolve();
                await settlement;
            } else {
                await vi.advanceTimersByTimeAsync(settlementTimeoutMs);
                await settlement;
                expect(diagnostics).toEqual(['background_service_settlement_timeout']);
            }
        } finally {
            work.resolve();
            await settlement;
            await host.dispose();
            vi.useRealTimers();
        }
    });

    it('does not enter a runner retired before its deferred post-adoption start', async () => {
        const runner = vi.fn(async () => {});
        const createContext = vi.fn(() => {
            throw new Error('retired work must not create invocation services');
        });
        const host = createBackgroundServiceRunnerHost({
            registrations: [registration('retired-before-entry', runner)],
            createContext,
        });

        host.start();
        host.retire(['acme.indexer']);
        await host.settle(['acme.indexer']);

        expect(runner).not.toHaveBeenCalled();
        expect(createContext).not.toHaveBeenCalled();
    });

    it('runs a useful event-to-storage reconciliation workflow through production services', async () => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-background-service-'));
        const declarations: readonly ParsedPluginEventContributionV1[] = Object.freeze([
            Object.freeze({ id: 'session-changed', kind: 'event', title: 'Session changed' }),
        ]);
        const subscriptions: readonly ParsedPluginEventContributionV1[] = Object.freeze([
            Object.freeze({
                id: 'watch-session-changed',
                kind: 'subscription',
                target: Object.freeze({
                    kind: 'plugin',
                    event: Object.freeze({ pluginId: 'acme.sessions', localId: 'session-changed' }),
                }),
            }),
        ]);
        const storagePaths = resolvePluginStorePaths({ happyHomeDir });
        const createOwners = () => createProductionPluginInvocationServiceOwners({
            loggerSink: { write() {} },
            storagePaths,
            eventDeclarationsByPluginId: new Map([
                ['acme.sessions', declarations],
                ['acme.indexer', subscriptions],
            ]),
            activePluginIds: new Set(['acme.sessions', 'acme.indexer']),
        });
        const owners = createOwners();
        const createBackgroundContext = (
            owner: typeof owners,
            input: Parameters<Parameters<typeof createBackgroundServiceRunnerHost>[0]['createContext']>[0],
        ) => {
            const seed = Object.freeze({
                plugin: Object.freeze({ id: input.pluginId, version: input.pluginVersion }),
                contribution: Object.freeze({
                    id: input.localId,
                    qualifiedId: `${input.pluginId}/backgroundServices/${input.localId}`,
                }),
                occurrenceId: input.occurrenceId,
                correlationId: 'background-indexer',
                surface: 'background' as const,
                signal: input.signal,
                isOccurrenceCurrent: input.isOccurrenceCurrent,
            });
            return Object.freeze({
                context: Object.freeze({
                    plugin: seed.plugin,
                    contribution: seed.contribution,
                    surface: 'background' as const,
                    invokedAtMs: 1,
                    signal: seed.signal,
                    services: owner.createServices(
                        seed,
                        owner.createOrdinaryServiceBinding(seed.occurrenceId, 'background-binding'),
                    ),
                    ui: createPluginInvocationPresentation({ currentSession: null, signal: seed.signal, isOccurrenceCurrent: seed.isOccurrenceCurrent }),
                }),
                complete() {},
            });
        };
        const publisherSeed = Object.freeze({
            plugin: Object.freeze({ id: 'acme.sessions', version: '1.0.0' }),
            contribution: Object.freeze({ id: 'publish', qualifiedId: 'acme.sessions/actions/publish' }),
            occurrenceId: 'generation-one',
            correlationId: 'publisher',
            surface: 'cli' as const,
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        });
        const publisher = owners.createServices(
            publisherSeed,
            owners.createOrdinaryServiceBinding('generation-one', 'publisher-binding'),
        );
        const subscribed = deferred();
        const host = createBackgroundServiceRunnerHost({
            registrations: [registration('session-indexer', async (context) => {
                const subscription = context.services.events.plugin.subscribe(
                    { pluginId: 'acme.sessions', localId: 'session-changed' },
                    async (event) => {
                        await context.services.storage.daemon.set('derived-index', event.payload);
                    },
                );
                subscribed.resolve();
                try {
                    await new Promise<void>((resolve) => {
                        context.signal.addEventListener('abort', () => resolve(), { once: true });
                    });
                } finally {
                    subscription.dispose();
                }
            })],
            createContext: (input) => createBackgroundContext(owners, input),
        });

        host.start();
        await subscribed.promise;
        await expect(publisher.events.plugin.emit('session-changed', { sessionId: 'session-1', cursor: 4 }))
            .resolves.toMatchObject({ status: 'admitted' });
        const inspectorSeed = Object.freeze({
            ...publisherSeed,
            plugin: Object.freeze({ id: 'acme.indexer', version: '1.0.0' }),
            contribution: Object.freeze({ id: 'inspect', qualifiedId: 'acme.indexer/actions/inspect' }),
            correlationId: 'inspector',
        });
        const inspector = owners.createServices(
            inspectorSeed,
            owners.createOrdinaryServiceBinding('generation-one', 'inspector-binding'),
        );
        await vi.waitFor(async () => {
            await expect(inspector.storage.daemon.get('derived-index')).resolves.toEqual({
                sessionId: 'session-1',
                cursor: 4,
            });
        });

        await host.dispose();
        await owners.dispose();

        const restartedOwners = createOwners();
        const restarted = deferred();
        let restartedState: unknown;
        const restartedHost = createBackgroundServiceRunnerHost({
            registrations: [registration('session-indexer', async (context) => {
                restartedState = await context.services.storage.daemon.get('derived-index');
                restarted.resolve();
                await new Promise<void>((resolve) => {
                    context.signal.addEventListener('abort', () => resolve(), { once: true });
                });
            })],
            createContext: (input) => createBackgroundContext(restartedOwners, input),
        });

        restartedHost.start();
        await restarted.promise;

        expect(restartedState).toEqual({ sessionId: 'session-1', cursor: 4 });
        await restartedHost.dispose();
        await restartedOwners.dispose();
    });
});


describe('deployment telemetry collector Home materialization', () => {
    const [pluginId, roleId] = DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1.split('/');
    const localId = 'fixture-collector';
    const collectorHome = 'collector-canonical-home';
    const assignment = { environmentId: 'environment-a', tokenHash: 'a'.repeat(64) };

    async function withCollector(run: (input: Readonly<{
        activation: Awaited<ReturnType<typeof activatePluginRuntimeRegistry>>;
        owners: ReturnType<typeof createProductionPluginInvocationServiceOwners>;
        observed: Promise<Readonly<{ serverId: unknown; assignments: unknown }>>;
    }>) => Promise<void>) {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-collector-home-'));
        const http = createServer((request, response) => {
            request.resume();
            response.setHeader('connection', 'close');
            if (request.method !== 'POST'
                || request.url !== '/v1/deployments/machines/collector-machine/telemetry-assignments'
                || request.headers.authorization !== 'Bearer collector-account-token') {
                response.writeHead(401).end();
                return;
            }
            response.writeHead(200, { 'content-type': 'application/json' })
                .end(JSON.stringify({ ok: true, assignments: [assignment] }));
        });
        http.listen(0, '127.0.0.1');
        await once(http, 'listening');
        const address = http.address();
        if (!address || typeof address === 'string') throw new Error('collector HTTP fixture has no address');
        const telemetry = createDeploymentTelemetryHost({
            serverBaseUrl: `http://127.0.0.1:${address.port}`,
            token: 'collector-account-token', machineId: 'collector-machine',
            createPublisherHeader: () => 'collector-installation-proof',
            subscribeMachineChanges: () => () => {},
            onRefreshError(error) { throw error; },
        });
        const owners = createProductionPluginInvocationServiceOwners({
            loggerSink: { write() {} }, storagePaths: resolvePluginStorePaths({ happyHomeDir }),
            deploymentTelemetry: telemetry,
        });
        const observed = Promise.withResolvers<Readonly<{ serverId: unknown; assignments: unknown }>>();
        void observed.promise.catch(() => {});
        let activation: Awaited<ReturnType<typeof activatePluginRuntimeRegistry>> | undefined;
        try {
            const ingested = ingestCanonicalPluginManifest({
                schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Collector fixture',
                engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 }, entrypoints: { daemon: './daemon.mjs' },
                contributes: {
                    backgroundServices: [{ id: localId, placement: 'daemon', activation: 'continuous' }],
                    machineRoles: [{ id: roleId, title: 'Collector', description: 'Receives telemetry',
                        backgroundServices: [localId] }],
                },
            }, { sourceProvenance: 'localSource', manifestAuthority: 'bundled_first_party' });
            if (!ingested.ok) throw new Error(ingested.diagnostics.map(item => item.message).join('\n'));
            const contributes = createResolvedContributionRegistry({
                activationTargets: [{
                    provenance: 'first_party', source: { kind: 'bundled' }, pluginId,
                    manifestPath: join(happyHomeDir, 'happier.plugin.json'),
                    daemonEntryPath: join(happyHomeDir, 'daemon.mjs'),
                    sourceSpec: { kind: 'package', locator: '@happier-dev/plugins-telemetry',
                        trustPolicy: 'local_trusted', installPolicy: 'copy' },
                    activationEvents: [], manifest: ingested.manifest,
                }],
            });
            const materializationOptions = { readDeploymentTelemetryAssignmentHomeId: () => collectorHome };
            activation = await activatePluginRuntimeRegistry({
                ...materializationOptions, contributes, generation: 1, invocationServices: owners,
                resolveActivationSource: () => ({
                    kind: 'bundled', moduleId: `collector-fixture:${happyHomeDir}`,
                    load: async () => ({
                        activate(api: { backgroundServices: { register(id: string, runner: (context: BackgroundServiceContext) => Promise<void>): void } }) {
                            api.backgroundServices.register(localId, async context => {
                                try {
                                    const service = context.services.deploymentTelemetry;
                                    observed.resolve({ serverId: Reflect.get(service, 'serverId'), assignments: await service.readAssignments() });
                                } catch (error) { observed.reject(error); throw error; }
                            });
                        },
                    }),
                }),
            });
            activation.startAdoptedBackgroundServices();
            await run({ activation, owners, observed: observed.promise });
        } finally {
            await activation?.dispose();
            await owners.dispose();
            await new Promise<void>((resolve, reject) => {
                http.close(error => error ? reject(error) : resolve());
                http.closeAllConnections();
            });
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    }

    it('gives the collector its authenticated Home identity alongside the assignments read on that connection', async () => {
        await withCollector(async ({ observed }) => {
            await expect(observed).resolves.toEqual({ serverId: collectorHome, assignments: [assignment] });
        });
    });

    it('omits the collector Home from a finite Action for a different admitted Account on the same daemon', async () => {
        await withCollector(async ({ owners, observed, activation }) => {
            await observed;
            const occurrenceId: PluginRuntimeOccurrenceId = activation.readPluginOccurrenceId(pluginId)!;
            const registry = createTargetActionInvocationRegistry({
                actions: [{
                    pluginId, pluginVersion: '1.0.0', occurrenceId,
                    sourceCustody: createManagedPluginSourceCustody('collector-fixture-generation'),
                    localId: 'inspect',
                    definition: {
                        id: 'inspect', scopes: ['global'], surfaces: ['cli'], dangerLevel: 'safe',
                        inputSchema: { type: 'object', additionalProperties: false },
                        resultSchema: { type: 'object', additionalProperties: false, properties: {
                            accountId: { type: 'string' }, present: { type: 'boolean' }, rowPresent: { type: 'boolean' },
                        }, required: ['accountId', 'present', 'rowPresent'] },
                    },
                    handler: async (_input, context) => ({
                        accountId: context.requesterAccount?.accountId ?? '',
                        present: Object.hasOwn(context.services.deploymentTelemetry, 'serverId'),
                        rowPresent: (await context.services.deploymentTelemetry.readAssignments()).some(row => Object.hasOwn(row, 'serverId')),
                    }),
                }],
                readCurrentPluginOccurrenceId: activation.readPluginOccurrenceId,
                resolveAuthorizationFacts: () => ({
                    generation: { targetGeneration: occurrenceId, desiredGeneration: occurrenceId, appliedGeneration: occurrenceId },
                    resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [],
                }),
                readMachineLocalDatabaseAgentLevel: async () => undefined,
                resolveHostBinding: createTargetActionHostBindingResolver(),
                createServices: owners.createServices,
            });
            try {
                await expect(registry.invoke({ pluginId, localId: 'inspect', surface: 'cli', input: {},
                    approvalContext: { surface: 'cli', authority: 'present_user', runtimeAccountId: 'other-admitted-account',
                        machineAdmission: { actorAccountId: 'other-admitted-account', custodianAccountId: 'collector-owner',
                            machineId: 'collector-machine', installationId: 'collector-installation', role: 'use', encryptionMode: 'plain' } },
                })).resolves.toMatchObject({ status: 'executed',
                    value: { accountId: 'other-admitted-account', present: false, rowPresent: false } });
            } finally { registry.dispose(); }
        });
    });
});

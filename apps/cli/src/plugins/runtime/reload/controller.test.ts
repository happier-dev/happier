import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { unexpectedProjectNativeAdapterResolution } from "@/plugins/testkit/unexpectedProjectNativeAdapterResolution";
import { unexpectedCaptureSourceResolution } from "@/plugins/testkit/unexpectedCaptureSourceResolution";
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { logger } from '@/ui/logger';

import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import type { PluginCompatibilityDiagnostic } from '@/plugins/validation/diagnostics/types';
import type { PluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import type { PluginSourceCustody } from '@/plugins/runtime/sourceAuthority';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import {
    bindDeclaredEventSubscriptions,
    createStablePluginEventsBroker,
} from '@/plugins/runtime/invocation/services/events';
import { activatePluginRuntimeRegistry } from '../lifecycle/manager';

import {
    createPluginReloadController,
    isPluginRunningSessionDispositionTarget,
} from './controller';

async function createRuntimeRegistry(
    label: string,
    params?: Readonly<{
        diagnostics?: readonly PluginCompatibilityDiagnostic[];
        dispose?: ResolvedExecutablePluginRuntimeRegistry['dispose'];
        retireConsumers?: ResolvedExecutablePluginRuntimeRegistry['retireConsumers'];
        fencePluginConsumers?: (pluginIds: readonly string[]) => void;
        retirePluginConsumers?: (pluginIds: readonly string[]) => void | Promise<void>;
        settleRetiredBackgroundServices?: (pluginIds: readonly string[]) => Promise<void>;
        startAdoptedBackgroundServices?: () => void;
        publishDeclaredEventSubscriptions?: () => void;
        retireLiveSubscriptionConsumers?: ResolvedExecutablePluginRuntimeRegistry['retireLiveSubscriptionConsumers'];
        applyResourceSessionAccessWitness?: ResolvedExecutablePluginRuntimeRegistry['applyResourceSessionAccessWitness'];
        currentGlobalExternalSessionsTarget?: ResolvedExecutablePluginRuntimeRegistry['currentGlobalExternalSessionsTarget'];
        additionalPluginDiagnostics?: Readonly<Record<string, readonly PluginCompatibilityDiagnostic[]>>;
        activatedPluginIds?: readonly string[];
        occurrenceIds?: Readonly<Record<string, PluginRuntimeOccurrenceId>>;
        sourceCustodies?: Readonly<Record<string, PluginSourceCustody>>;
        retirementControllers?: Readonly<Record<string, AbortController>>;
        durableRevision?: number;
    }>,
): Promise<ResolvedExecutablePluginRuntimeRegistry> {
    const retiredPluginIds = new Set<string>();
    const fencePluginConsumers = (pluginIds: readonly string[]): void => {
        const newlyRetiredPluginIds = [...new Set(pluginIds)].filter((pluginId) => (
            !retiredPluginIds.has(pluginId)
        ));
        if (newlyRetiredPluginIds.length === 0) return;
        for (const pluginId of newlyRetiredPluginIds) {
            retiredPluginIds.add(pluginId);
            params?.retirementControllers?.[pluginId]?.abort(
                new Error(`Plugin '${pluginId}' occurrence retired`),
            );
        }
        params?.fencePluginConsumers?.(newlyRetiredPluginIds);
    };
    return {
        ...await resolveExecutablePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({}), pluginIds: [] }),
        contributes: createResolvedContributionRegistry({}),
        hookHandlersByHookId: new Map(),
        agentRuntimesByAgentId: new Map(),
        scmHostingProvidersById: new Map(),
        pluginDiagnosticsByPluginId: Object.freeze({
            [label]: Object.freeze([...(params?.diagnostics ?? [])]),
            ...(params?.additionalPluginDiagnostics ?? {}),
        }),
        ...(params?.durableRevision === undefined
            ? {}
            : { durableRevision: params.durableRevision }),
        readPluginOccurrenceId(pluginId) {
            return params?.occurrenceIds?.[pluginId] ?? null;
        },
        isPluginOccurrenceCurrent(pluginId, occurrenceId) {
            return !retiredPluginIds.has(pluginId)
                && params?.occurrenceIds?.[pluginId] === occurrenceId;
        },
        readPluginSourceCustody(pluginId) {
            return params?.sourceCustodies?.[pluginId] ?? null;
        },
        activatedPluginIds: new Set(params?.activatedPluginIds ?? []),
        activateContributionsOnDemand: async () => [],
        resolveCaptureSource: unexpectedCaptureSourceResolution,
        resolveProjectNativeAdapter: unexpectedProjectNativeAdapterResolution,
        resolvePromptAssetBlocks: async () => [],
        retireConsumers: params?.retireConsumers ?? (() => undefined),
        fencePluginConsumers,
        retirePluginConsumers: async (pluginIds) => {
            fencePluginConsumers(pluginIds);
            await params?.retirePluginConsumers?.(pluginIds);
        },
        ...(params?.settleRetiredBackgroundServices
            ? { settleRetiredBackgroundServices: params.settleRetiredBackgroundServices }
            : {}),
        ...(params?.startAdoptedBackgroundServices
            ? { startAdoptedBackgroundServices: params.startAdoptedBackgroundServices }
            : {}),
        ...(params?.publishDeclaredEventSubscriptions
            ? { publishDeclaredEventSubscriptions: params.publishDeclaredEventSubscriptions }
            : {}),
        ...(params?.retireLiveSubscriptionConsumers
            ? { retireLiveSubscriptionConsumers: params.retireLiveSubscriptionConsumers }
            : {}),
        addRuntimeDisposable: (_pluginId, disposable) => disposable,
        createAgentInvocationServices: async () => createUnavailablePluginServices(),
        ...(params?.applyResourceSessionAccessWitness
            ? { applyResourceSessionAccessWitness: params.applyResourceSessionAccessWitness }
            : {}),
        ...(params?.currentGlobalExternalSessionsTarget
            ? {
                currentGlobalExternalSessionsTarget:
                    params.currentGlobalExternalSessionsTarget,
            }
            : {}),
        dispose: params?.dispose ?? (async () => {}),
    };
}

function createDeferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((innerResolve, innerReject) => {
        resolve = innerResolve;
        reject = innerReject;
    });
    return { promise, resolve, reject };
}

describe('createPluginReloadController', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('does not cold-resolve a runtime registry outside the daemon lifecycle owner', async () => {
        const controller = createPluginReloadController();
        const publications: ReturnType<typeof controller.getState>['lastResult'][] = [];
        controller.subscribe(result => publications.push(result));

        for (let read = 0; read < 10; read++) {
            await expect(controller.acquireRuntimeRegistry()).rejects.toThrow(
                'Plugin runtime registry is unavailable until the daemon lifecycle owner publishes it',
            );
        }
        // Re-reading the same unavailable authority cannot wake its own readers.
        expect(publications).toHaveLength(1);
        expect(controller.getState()).toMatchObject({
            generation: 0,
            activeRegistry: null,
        });
        expect(controller.getState().lastResult).toBe(publications[0]);

        const registry = await resolveExecutablePluginRuntimeRegistry({
            contributes: createResolvedContributionRegistry({}), pluginIds: [],
        });
        try {
            await controller.adoptPreparedRuntimeRegistry({ registry, changedPluginIds: [],
                runningSessionDisposition: 'retainRunningSessions' });
            expect(publications).toHaveLength(2);
            expect(publications[1]).toMatchObject({ ok: true, registry });
            const lease = await controller.acquireRuntimeRegistry();
            expect(lease.registry).toBe(registry);
            await lease.release();
        } finally { await controller.shutdown(); }
    });

    it('cancels executable startup demand without blocking declaration reads or startup settlement', async () => {
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({
                contributes: createResolvedContributionRegistry({}), pluginIds: [],
            }),
        });
        const startup = createDeferred<void>();
        try {
            const declarations = await controller.acquireRuntimeRegistry();
            await declarations.release();
            controller.setRuntimeInitialization(startup.promise);
            const cancellation = new AbortController();
            const cancelledDemand = controller.acquireExecutableRuntimeRegistry(cancellation.signal);
            cancellation.abort();
            await expect(cancelledDemand).rejects.toMatchObject({ name: 'AbortError' });
            const stillReadable = controller.tryAcquireRuntimeRegistry();
            expect(stillReadable).not.toBeNull();
            await stillReadable?.release();
            startup.resolve();
            const executable = await controller.acquireExecutableRuntimeRegistry();
            expect(executable).not.toBeNull();
            await executable?.release();
        } finally {
            startup.resolve();
            await controller.shutdown();
        }
    });

    it('settles failed executable startup as unavailable while declarations remain readable', async () => {
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({
                contributes: createResolvedContributionRegistry({}), pluginIds: [],
            }),
        });
        try {
            const declarations = await controller.acquireRuntimeRegistry();
            await declarations.release();
            controller.setRuntimeInitialization(Promise.reject(new Error('optional plugin startup failed')));
            await expect(controller.acquireExecutableRuntimeRegistry()).resolves.toBeNull();
            const stillReadable = controller.tryAcquireRuntimeRegistry();
            expect(stillReadable).not.toBeNull();
            await stillReadable?.release();
        } finally {
            await controller.shutdown();
        }
    });

    it('exposes no arbitrary reload owner and joins concurrent cold acquisitions through one resolver', async () => {
        const deferred = createDeferred<ResolvedExecutablePluginRuntimeRegistry>();
        const registry = (await createRuntimeRegistry('cold'));
        const resolveRuntimeRegistry = vi.fn(async () => await deferred.promise);
        const controller = createPluginReloadController({ resolveRuntimeRegistry });

        const firstLeasePromise = controller.acquireRuntimeRegistry();
        const secondLeasePromise = controller.acquireRuntimeRegistry();

        expect('reload' in controller).toBe(false);
        expect(resolveRuntimeRegistry).toHaveBeenCalledTimes(1);

        deferred.resolve(registry);
        const [firstLease, secondLease] = await Promise.all([firstLeasePromise, secondLeasePromise]);
        expect(firstLease.registry).toBe(registry);
        expect(secondLease.registry).toBe(registry);
        expect(controller.getState()).toMatchObject({
            generation: 1,
            activeRegistry: registry,
            lastResult: {
                ok: true,
                generation: 1,
                registryStatus: 'active',
                registry,
            },
        });

        await firstLease.release();
        await secondLease.release();
        await controller.shutdown();
    });

    it('starts background services after publication and changed-predecessor settlement', async () => {
        const calls: string[] = [];
        const initialRegistry = (await createRuntimeRegistry('initial', {
            retireLiveSubscriptionConsumers: (pluginIds) => {
                calls.push(`retire-live:${pluginIds?.join(',') ?? '*'}`);
            },
            retirePluginConsumers: async (pluginIds) => {
                calls.push(`retire:${pluginIds.join(',')}`);
            },
            settleRetiredBackgroundServices: async (pluginIds) => {
                calls.push(`settle:${pluginIds.join(',')}`);
            },
            startAdoptedBackgroundServices: () => calls.push('start:initial'),
        }));
        const replacementRegistry = (await createRuntimeRegistry('replacement', {
            startAdoptedBackgroundServices: () => calls.push('start:replacement'),
        }));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => initialRegistry,
        });

        const initialLease = await controller.acquireRuntimeRegistry();
        await initialLease.release();
        expect(calls).toEqual(['start:initial']);

        await controller.adoptPreparedRuntimeRegistry({
            registry: replacementRegistry,
            changedPluginIds: ['acme.indexer'],
            durableRevision: 1,
            runningSessionDisposition: 'retainRunningSessions',
            beforePublish: async (_registry, publish) => {
                calls.push('publish');
                publish();
            },
        });

        expect(calls).toEqual([
            'start:initial',
            'publish',
            'retire-live:acme.indexer',
            'retire:acme.indexer',
            'settle:acme.indexer',
            'start:replacement',
        ]);
    });

    it('retargets a long-lived current-global External Sessions holder at registry publication', async () => {
        const activations: string[] = [];
        const initialOwner = { label: 'G' } as unknown as
            NonNullable<ReturnType<NonNullable<
                ResolvedExecutablePluginRuntimeRegistry['currentGlobalExternalSessionsTarget']
            >['resolveCurrent']>>;
        const replacementOwner = { label: 'H' } as unknown as typeof initialOwner;
        const initialRegistry = (await createRuntimeRegistry('initial', {
            currentGlobalExternalSessionsTarget: {
                resolveCurrent: () => initialOwner,
                activateConfiguredSources: async (agentId) => {
                    activations.push(`G:${agentId ?? '*'}`);
                },
            },
        }));
        const replacementRegistry = (await createRuntimeRegistry('replacement', {
            currentGlobalExternalSessionsTarget: {
                resolveCurrent: () => replacementOwner,
                activateConfiguredSources: async (agentId) => {
                    activations.push(`H:${agentId ?? '*'}`);
                },
            },
        }));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => initialRegistry,
        });
        // An unchanged long-lived plugin context captures this once, before any
        // publication, and never captures a registry-local owner again.
        const captured = controller.currentGlobalExternalSessions;

        expect(captured.resolveCurrent()).toBeNull();
        const initialLease = await controller.acquireRuntimeRegistry();
        await initialLease.release();
        expect(captured.resolveCurrent()).toBe(initialOwner);
        await captured.activateConfiguredSources('codex');

        await controller.adoptPreparedRuntimeRegistry({
            registry: replacementRegistry,
            changedPluginIds: ['peer.agent'],
            durableRevision: 1,
            runningSessionDisposition: 'retainRunningSessions',
        });

        expect(captured.resolveCurrent()).toBe(replacementOwner);
        await captured.activateConfiguredSources('codex');
        expect(activations).toEqual(['G:codex', 'H:codex']);

        await controller.shutdown();
        expect(captured.resolveCurrent()).toBeNull();
    });

    it('cuts shared-broker declared handlers over exactly at registry publication while predecessor disposal is lease-delayed', async () => {
        const broker = createStablePluginEventsBroker();
        const delivered: string[] = [];
        const bindHandler = (
            label: string,
            readCurrent: () => boolean,
        ) => bindDeclaredEventSubscriptions({
            host: {
                broker,
                declarationsByPluginId: new Map([['acme.events', [{
                    id: 'watch-turn',
                    kind: 'subscription' as const,
                    target: {
                        kind: 'host' as const,
                        eventId: '@happier/runtime/turn-complete' as const,
                        scope: { kind: 'current-session' as const },
                    },
                }]]]),
                activePluginIds: new Set(['acme.events']),
            },
            registrations: [{
                pluginId: 'acme.events',
                pluginVersion: '1.0.0',
                occurrenceId: label,
                localId: 'watch-turn',
                handler(payload) {
                    const sequence = payload !== null && typeof payload === 'object'
                        ? Reflect.get(payload, 'sequence')
                        : undefined;
                    delivered.push(`${label}:${sequence}`);
                },
            }],
            isOccurrenceCurrent: () => true,
            isEffectCapable: readCurrent,
            createContext: () => Object.freeze({
                context: {} as never,
                complete() {},
            }),
        });
        let initialCurrent = true;
        let preparedCurrent = false;
        const initialBinding = bindHandler('G', () => initialCurrent);
        const preparedBinding = bindHandler('H', () => preparedCurrent);
        const initialRegistry = (await createRuntimeRegistry('initial', {
            publishDeclaredEventSubscriptions: () => {
                initialCurrent = true;
            },
            retireLiveSubscriptionConsumers: () => {
                initialCurrent = false;
            },
        }));
        const preparedRegistry = (await createRuntimeRegistry('prepared', {
            publishDeclaredEventSubscriptions: () => {
                preparedCurrent = true;
            },
            retireLiveSubscriptionConsumers: () => {
                preparedCurrent = false;
            },
        }));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => initialRegistry,
        });
        const predecessorLease = await controller.acquireRuntimeRegistry();
        try {
            broker.publishHostEvent({
                sequence: 1,
                sessionId: 'session-events',
                emittedAtMs: 1,
                kind: 'turn-complete',
                turnId: 'turn-before-publication',
            });
            await vi.waitFor(() => expect(delivered).toEqual(['G:1']));

            await controller.adoptPreparedRuntimeRegistry({
                registry: preparedRegistry,
                changedPluginIds: [],
                durableRevision: 1,
                runningSessionDisposition: 'retainRunningSessions',
            });
            broker.publishHostEvent({
                sequence: 2,
                sessionId: 'session-events',
                emittedAtMs: 2,
                kind: 'turn-complete',
                turnId: 'turn-after-publication',
            });
            await vi.waitFor(() => expect(delivered).toEqual([
                'G:1',
                'H:2',
            ]));
        } finally {
            await predecessorLease.release();
            await controller.shutdown();
            await initialBinding.dispose();
            await preparedBinding.dispose();
        }
    });

    it('reuses the initialized registry without resolving again', async () => {
        const registry = (await createRuntimeRegistry('cold'));
        const resolveRuntimeRegistry = vi.fn(async () => registry);
        const controller = createPluginReloadController({ resolveRuntimeRegistry });

        const first = await controller.acquireRuntimeRegistry();
        await first.release();
        const second = await controller.acquireRuntimeRegistry();

        expect(second.registry).toBe(registry);
        expect(resolveRuntimeRegistry).toHaveBeenCalledTimes(1);
        await second.release();
    });

    it('does not publish a cold registry when its pre-publication reconciliation fails', async () => {
        const failure = new Error('purpose reconciliation failed');
        const dispose = vi.fn(async () => {});
        const registry = (await createRuntimeRegistry('cold', { dispose }));
        const repeatedRegistry = await createRuntimeRegistry('cold', { dispose });
        const controller = createPluginReloadController();
        const publications: ReturnType<typeof controller.getState>['lastResult'][] = [];
        controller.subscribe(result => publications.push(result));
        const beforePublish = vi.fn(async () => {
            expect(controller.getState().activeRegistry).toBeNull();
            throw failure;
        });

        await expect(controller.acquireRuntimeRegistry({
            resolveRuntimeRegistry: async () => registry,
            beforePublish,
        })).rejects.toBe(failure);
        await expect(controller.acquireRuntimeRegistry({
            resolveRuntimeRegistry: async () => repeatedRegistry,
            beforePublish,
        })).rejects.toBe(failure);

        expect(beforePublish).toHaveBeenCalledWith(registry, expect.any(Function));
        expect(publications).toHaveLength(1);
        expect(controller.getState()).toMatchObject({
            generation: 0,
            activeRegistry: null,
        });
        expect(dispose).toHaveBeenCalledTimes(2);
    });

    it('publishes a cold candidate synchronously inside the pre-publication writer fence', async () => {
        const registry = (await createRuntimeRegistry('cold'));
        const controller = createPluginReloadController();
        const beforePublish = vi.fn(async (
            _registry: ResolvedExecutablePluginRuntimeRegistry,
            publish: () => void,
        ) => {
            expect(controller.getState().activeRegistry).toBeNull();
            publish();
            expect(controller.getState().activeRegistry).toBe(registry);
        });

        const lease = await controller.acquireRuntimeRegistry({
            resolveRuntimeRegistry: async () => registry,
            beforePublish,
        });

        expect(beforePublish).toHaveBeenCalledTimes(1);
        expect(lease.registry).toBe(registry);
        await lease.release();
    });

    it('does not publish a cold candidate after shutdown starts during pre-publication reconciliation', async () => {
        const beforePublishEntered = createDeferred<void>();
        const releaseBeforePublish = createDeferred<void>();
        const dispose = vi.fn(async () => {});
        const registry = (await createRuntimeRegistry('cold-shutdown-race', { dispose }));
        const controller = createPluginReloadController();
        const acquisition = controller.acquireRuntimeRegistry({
            resolveRuntimeRegistry: async () => registry,
            beforePublish: async (_registry, publish) => {
                beforePublishEntered.resolve();
                await releaseBeforePublish.promise;
                publish();
            },
        });
        await beforePublishEntered.promise;

        await controller.shutdown({ timeoutMs: 50 });
        releaseBeforePublish.resolve();

        await expect(acquisition).rejects.toThrow(/shut down/i);
        expect(controller.getState().activeRegistry).toBeNull();
        expect(dispose).toHaveBeenCalledOnce();
    });

    it('does not start a published cold candidate after shutdown wins its remaining startup gate', async () => {
        const published = createDeferred<void>();
        const releaseStartupGate = createDeferred<void>();
        const startAdoptedBackgroundServices = vi.fn();
        const registry = (await createRuntimeRegistry('cold-published-shutdown-race', {
            startAdoptedBackgroundServices,
        }));
        const controller = createPluginReloadController();
        const acquisition = controller.acquireRuntimeRegistry({
            resolveRuntimeRegistry: async () => registry,
            beforePublish: async (_registry, publish) => {
                publish();
                published.resolve();
                await releaseStartupGate.promise;
            },
        });
        await published.promise;

        await controller.shutdown({ timeoutMs: 50 });
        releaseStartupGate.resolve();

        await expect(acquisition).rejects.toThrow(/shut down/i);
        expect(startAdoptedBackgroundServices).not.toHaveBeenCalled();
    });

    it('isolates a cold plugin activation failure without withholding the healthy runtime registry', async () => {
        const dispose = vi.fn(async () => {});
        const registry = (await createRuntimeRegistry('acme.healthy', {
            additionalPluginDiagnostics: {
                'acme.broken': [{ code: 'plugin_activation_failed', message: 'activation failed' }],
            },
            dispose,
        }));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => registry,
        });
        const observed = vi.fn();
        controller.subscribe(observed);

        const lease = await controller.acquireRuntimeRegistry();
        expect(lease.registry).toBe(registry);
        expect(controller.getState()).toMatchObject({
            generation: 1,
            activeRegistry: registry,
            lastResult: {
                ok: true,
                registryStatus: 'active',
                diagnosticsByPluginId: registry.pluginDiagnosticsByPluginId,
            },
        });
        expect(observed).toHaveBeenCalledWith(expect.objectContaining({
            ok: true,
            registryStatus: 'active',
            diagnosticsByPluginId: registry.pluginDiagnosticsByPluginId,
        }));
        expect(dispose).not.toHaveBeenCalled();

        await lease.release();
        await controller.shutdown();
        expect(dispose).toHaveBeenCalledTimes(1);
    });

    it('allows trust-only diagnostics during cold restart initialization', async () => {
        const registry = (await createRuntimeRegistry('healthy.plugin', {
            additionalPluginDiagnostics: {
                'untrusted.plugin': [
                    { code: 'plugin_untrusted', message: 'Untrusted' },
                    { code: 'plugin_trust_approval_required', message: 'Approval required' },
                ],
            },
        }));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => registry,
        });

        const lease = await controller.acquireRuntimeRegistry();
        expect(lease.registry).toBe(registry);
        expect(controller.getState().activeRegistry).toBe(registry);
        await lease.release();
    });

    it('can retry cold initialization after the resolver rejects', async () => {
        const registry = (await createRuntimeRegistry('recovered'));
        let attempts = 0;
        const resolveRuntimeRegistry = async () => {
            attempts++;
            if (attempts <= 2) throw new Error('cold failure');
            if (attempts === 3) throw new Error('changed failure');
            return registry;
        };
        const controller = createPluginReloadController({ resolveRuntimeRegistry });
        const publications: ReturnType<typeof controller.getState>['lastResult'][] = [];
        controller.subscribe(result => publications.push(result));

        await expect(controller.acquireRuntimeRegistry()).rejects.toThrow('cold failure');
        await expect(controller.acquireRuntimeRegistry()).rejects.toThrow('cold failure');
        expect(publications).toHaveLength(1);
        await expect(controller.acquireRuntimeRegistry()).rejects.toThrow('changed failure');
        expect(publications).toHaveLength(2);
        expect(publications[1]).toMatchObject({ ok: false,
            diagnostics: [{ code: 'plugin_reload_failed', message: 'changed failure' }] });
        const lease = await controller.acquireRuntimeRegistry();

        expect(lease.registry).toBe(registry);
        expect(attempts).toBe(4);
        expect(publications).toHaveLength(3);
        expect(publications[2]).toMatchObject({ ok: true, registry });
        await lease.release();
        await controller.shutdown();
    });

    it('adopts a prepared registry without resolving it again or waiting for predecessor cleanup', async () => {
        const cleanupStarted = createDeferred<void>();
        const allowCleanup = createDeferred<void>();
        const initialRegistry = (await createRuntimeRegistry('initial', {
            dispose: async () => {
                cleanupStarted.resolve();
                await allowCleanup.promise;
            },
        }));
        const preparedRegistry = (await createRuntimeRegistry('prepared'));
        const resolveRuntimeRegistry = vi.fn(async () => initialRegistry);
        const controller = createPluginReloadController({ resolveRuntimeRegistry });
        const initialLease = await controller.acquireRuntimeRegistry();
        await initialLease.release();

        const adopted = await controller.adoptPreparedRuntimeRegistry({
            registry: preparedRegistry,
            changedPluginIds: [' acme.plugin ', 'acme.plugin'],
            durableRevision: 1,
            runningSessionDisposition: 'retainRunningSessions',
        });

        expect(adopted).toMatchObject({
            ok: true,
            generation: 2,
            activeGenerationId: '2',
            registry: preparedRegistry,
            changedPluginIds: ['acme.plugin'],
        });
        expect(controller.getState().activeRegistry).toBe(preparedRegistry);
        expect(resolveRuntimeRegistry).toHaveBeenCalledTimes(1);
        await cleanupStarted.promise;
        allowCleanup.resolve();
    });

    it('forwards one Account-change Session access witness to every live generation and a replacement', async () => {
        const applyPredecessorWitness = vi.fn();
        const applyActiveWitness = vi.fn();
        const predecessorRegistry = (await createRuntimeRegistry('predecessor', {
            applyResourceSessionAccessWitness: applyPredecessorWitness,
        }));
        const activeRegistry = (await createRuntimeRegistry('active', {
            applyResourceSessionAccessWitness: applyActiveWitness,
        }));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => predecessorRegistry,
        });
        const predecessorLease = await controller.acquireRuntimeRegistry();

        try {
            controller.applyResourceSessionAccessWitness({
                accountId: 'account-a',
                witness: {
                    v: 1,
                    throughCursor: 11,
                    entries: [{ sessionId: 'session-a', cursor: 11, status: 'unavailable' }],
                },
            });
            expect(applyPredecessorWitness).toHaveBeenCalledExactlyOnceWith({
                accountId: 'account-a',
                witness: {
                    v: 1,
                    throughCursor: 11,
                    entries: [{ sessionId: 'session-a', cursor: 11, status: 'unavailable' }],
                },
            });

            await controller.adoptPreparedRuntimeRegistry({
                registry: activeRegistry,
                changedPluginIds: [],
                durableRevision: 1,
                runningSessionDisposition: 'retainRunningSessions',
            });

            // The replacement receives the carrier's captured fact before it
            // can serve a new Resource binding, without rebuilding a held-ID
            // inventory or performing a Session detail fetch.
            expect(applyActiveWitness).toHaveBeenCalledExactlyOnceWith({
                accountId: 'account-a',
                witness: {
                    v: 1,
                    throughCursor: 11,
                    entries: [{ sessionId: 'session-a', cursor: 11, status: 'unavailable' }],
                },
            });

            controller.applyResourceSessionAccessWitness({
                accountId: 'account-a',
                witness: {
                    v: 1,
                    throughCursor: 12,
                    entries: [{ sessionId: 'session-b', cursor: 12, status: 'unavailable' }],
                },
            });
            expect(applyPredecessorWitness).toHaveBeenCalledTimes(2);
            expect(applyActiveWitness).toHaveBeenCalledTimes(2);

            await predecessorLease.release();
            controller.applyResourceSessionAccessWitness({ accountId: 'account-a' });
            expect(applyPredecessorWitness).toHaveBeenCalledTimes(2);
            expect(applyActiveWitness).toHaveBeenCalledTimes(3);
        } finally {
            await predecessorLease.release();
            await controller.shutdown();
        }
    });

    it('keeps the newest Session-access witness for a replacement when an older page settles late', async () => {
        const applyPredecessorWitness = vi.fn();
        const applyReplacementWitness = vi.fn();
        const predecessorRegistry = (await createRuntimeRegistry('predecessor', {
            applyResourceSessionAccessWitness: applyPredecessorWitness,
        }));
        const replacementRegistry = (await createRuntimeRegistry('replacement', {
            applyResourceSessionAccessWitness: applyReplacementWitness,
        }));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => predecessorRegistry,
        });
        const predecessorLease = await controller.acquireRuntimeRegistry();

        try {
            controller.applyResourceSessionAccessWitness({
                accountId: 'account-a',
                witness: {
                    v: 1,
                    throughCursor: 12,
                    entries: [{ sessionId: 'session-new', cursor: 12, status: 'unavailable' }],
                },
            });
            // The incumbent Resource owner rejects stale pages for its live
            // contexts. A replacement begins empty, so the carrier must not
            // overwrite its retained current proof with this older page.
            controller.applyResourceSessionAccessWitness({
                accountId: 'account-a',
                witness: {
                    v: 1,
                    throughCursor: 11,
                    entries: [{ sessionId: 'session-old', cursor: 11, status: 'available' }],
                },
            });

            await controller.adoptPreparedRuntimeRegistry({
                registry: replacementRegistry,
                changedPluginIds: [],
                durableRevision: 1,
                runningSessionDisposition: 'retainRunningSessions',
            });

            expect(applyReplacementWitness).toHaveBeenCalledExactlyOnceWith({
                accountId: 'account-a',
                witness: {
                    v: 1,
                    throughCursor: 12,
                    entries: [{ sessionId: 'session-new', cursor: 12, status: 'unavailable' }],
                },
            });
        } finally {
            await predecessorLease.release();
            await controller.shutdown();
        }
    });

    it('forwards a newer Session-access witness to a lease-held predecessor while its adoption hook is still settling', async () => {
        const applyPredecessorWitness = vi.fn();
        const applyPreparedWitness = vi.fn();
        const predecessorRegistry = (await createRuntimeRegistry('predecessor', {
            applyResourceSessionAccessWitness: applyPredecessorWitness,
        }));
        const preparedRegistry = (await createRuntimeRegistry('prepared', {
            applyResourceSessionAccessWitness: applyPreparedWitness,
        }));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => predecessorRegistry,
        });
        const predecessorLease = await controller.acquireRuntimeRegistry();

        try {
            const hookPublished = createDeferred<void>();
            const releaseAdoptionHook = createDeferred<void>();
            const adoption = controller.adoptPreparedRuntimeRegistry({
                registry: preparedRegistry,
                changedPluginIds: [],
                durableRevision: 1,
                runningSessionDisposition: 'retainRunningSessions',
                beforePublish: async (_registry, publish) => {
                    publish();
                    hookPublished.resolve();
                    await releaseAdoptionHook.promise;
                },
            });
            await hookPublished.promise;
            expect(controller.getState().activeRegistry).toBe(preparedRegistry);

            // The predecessor is lease-held and under shutdown custody while
            // this blocked post-publication hook settles, so a witness
            // arriving in that window must still reach its retained Resource
            // contexts alongside the newly published generation.
            controller.applyResourceSessionAccessWitness({
                accountId: 'account-a',
                witness: {
                    v: 1,
                    throughCursor: 13,
                    entries: [{ sessionId: 'session-new', cursor: 13, status: 'unavailable' }],
                },
            });
            expect(applyPredecessorWitness).toHaveBeenCalledExactlyOnceWith({
                accountId: 'account-a',
                witness: {
                    v: 1,
                    throughCursor: 13,
                    entries: [{ sessionId: 'session-new', cursor: 13, status: 'unavailable' }],
                },
            });
            expect(applyPreparedWitness).toHaveBeenCalledExactlyOnceWith({
                accountId: 'account-a',
                witness: {
                    v: 1,
                    throughCursor: 13,
                    entries: [{ sessionId: 'session-new', cursor: 13, status: 'unavailable' }],
                },
            });

            releaseAdoptionHook.resolve();
            await adoption;
        } finally {
            await predecessorLease.release();
            await controller.shutdown();
        }
    });

    it('keeps prepared registry adoption monotonic by durable desired revision', async () => {
        const revisionOne = (await createRuntimeRegistry('revision-one'));
        const revisionTwo = (await createRuntimeRegistry('revision-two'));
        const staleRevisionOne = (await createRuntimeRegistry('stale-revision-one'));
        const duplicateRevisionTwo = (await createRuntimeRegistry('duplicate-revision-two'));
        const controller = createPluginReloadController();

        await expect(controller.adoptPreparedRuntimeRegistry({
            registry: revisionOne,
            changedPluginIds: ['acme.first'],
            durableRevision: 1,
            runningSessionDisposition: 'retainRunningSessions',
        })).resolves.toMatchObject({ generation: 1, registry: revisionOne });
        await expect(controller.adoptPreparedRuntimeRegistry({
            registry: revisionTwo,
            changedPluginIds: ['acme.second'],
            durableRevision: 2,
            runningSessionDisposition: 'retainRunningSessions',
        })).resolves.toMatchObject({ generation: 2, registry: revisionTwo });

        await expect(controller.adoptPreparedRuntimeRegistry({
            registry: staleRevisionOne,
            changedPluginIds: ['acme.first'],
            durableRevision: 1,
            runningSessionDisposition: 'retainRunningSessions',
        })).rejects.toThrow(/not newer than observed revision 2/i);
        await expect(controller.adoptPreparedRuntimeRegistry({
            registry: duplicateRevisionTwo,
            changedPluginIds: ['acme.second'],
            durableRevision: 2,
            runningSessionDisposition: 'retainRunningSessions',
        })).rejects.toThrow(/not newer than observed revision 2/i);

        expect(controller.getState()).toMatchObject({
            generation: 2,
            activeRegistry: revisionTwo,
            lastResult: { generation: 2, registry: revisionTwo },
        });
        expect(controller.isRuntimeRegistryCurrent(revisionTwo)).toBe(true);
        const accountRefresh = await createRuntimeRegistry('account-refresh');
        await expect(controller.adoptPreparedRuntimeRegistry({ registry: accountRefresh,
            changedPluginIds: ['acme.second'], durableRevision: 2, admissionRefresh: true,
            runningSessionDisposition: 'retainRunningSessions',
        })).resolves.toMatchObject({ generation: 3, registry: accountRefresh });
        const staleRefresh = await createRuntimeRegistry('stale-refresh');
        await expect(controller.adoptPreparedRuntimeRegistry({ registry: staleRefresh,
            changedPluginIds: ['acme.second'], durableRevision: 1, admissionRefresh: true,
            runningSessionDisposition: 'retainRunningSessions',
        })).rejects.toThrow(/not newer than observed revision 2/i);
        expect(controller.getState().activeRegistry).toBe(accountRefresh);
    });

    it('keeps unrelated plugin admission live and publishes a higher revision while a lower revision awaits reconciliation', async () => {
        const lowerEntered = createDeferred<void>();
        const releaseLower = createDeferred<void>();
        const lowerRetired = vi.fn();
        const lowerRegistry = (await createRuntimeRegistry('revision-two'));
        const higherRegistry = (await createRuntimeRegistry('revision-three'));
        const initialRegistry = (await createRuntimeRegistry('revision-one', {
            retirePluginConsumers: lowerRetired,
        }));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => initialRegistry,
        });
        const publishHigher = vi.fn();
        const initialLease = await controller.acquireRuntimeRegistry();
        await initialLease.release();

        const lowerAdoption = controller.adoptPreparedRuntimeRegistry({
            registry: lowerRegistry,
            changedPluginIds: ['acme.lower'],
            durableRevision: 2,
            runningSessionDisposition: 'retainRunningSessions',
            beforePublish: async (_registry, publish) => {
                lowerEntered.resolve();
                await releaseLower.promise;
                publish();
            },
        });
        await lowerEntered.promise;

        const unrelatedLease = controller.tryAcquireRuntimeRegistry();
        expect(unrelatedLease?.registry).toBe(initialRegistry);
        await unrelatedLease?.release();

        const higherAdoption = controller.adoptPreparedRuntimeRegistry({
            registry: higherRegistry,
            changedPluginIds: ['acme.higher'],
            durableRevision: 3,
            runningSessionDisposition: 'retainRunningSessions',
            beforePublish: async (_registry, publish) => {
                publishHigher();
                publish();
            },
        });
        await Promise.resolve();
        await Promise.resolve();

        await expect(higherAdoption).resolves.toMatchObject({
            generation: 2,
            registry: higherRegistry,
        });
        expect(publishHigher).toHaveBeenCalledOnce();
        expect(controller.getState().activeRegistry).toBe(higherRegistry);
        expect(lowerRetired).toHaveBeenCalledWith(['acme.higher']);

        releaseLower.resolve();
        await expect(lowerAdoption).rejects.toThrow(/newer durable revision 3/i);
        expect(controller.getState()).toMatchObject({
            generation: 2,
            activeRegistry: higherRegistry,
            lastResult: { generation: 2, registry: higherRegistry },
        });
    });

    it('does not publish an older revision after a newer observed revision fails before publication', async () => {
        const lowerEntered = createDeferred<void>();
        const releaseLower = createDeferred<void>();
        const higherEntered = createDeferred<void>();
        const releaseHigher = createDeferred<void>();
        const retireInitialPluginConsumers = vi.fn();
        const disposeLower = vi.fn(async () => {});
        const disposeHigher = vi.fn(async () => {});
        const initialRegistry = (await createRuntimeRegistry('revision-one', {
            retirePluginConsumers: retireInitialPluginConsumers,
        }));
        const lowerRegistry = (await createRuntimeRegistry('revision-two', { dispose: disposeLower }));
        const higherRegistry = (await createRuntimeRegistry('revision-three', { dispose: disposeHigher }));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => initialRegistry,
        });
        const initialLease = await controller.acquireRuntimeRegistry();
        await initialLease.release();

        const lowerAdoption = controller.adoptPreparedRuntimeRegistry({
            registry: lowerRegistry,
            changedPluginIds: ['acme.lower'],
            durableRevision: 2,
            runningSessionDisposition: 'retainRunningSessions',
            beforePublish: async (_registry, publish) => {
                lowerEntered.resolve();
                await releaseLower.promise;
                publish();
            },
        });
        await lowerEntered.promise;

        const higherFailure = new Error('newer pre-publication projection failed');
        const higherAdoption = controller.adoptPreparedRuntimeRegistry({
            registry: higherRegistry,
            changedPluginIds: ['acme.higher'],
            durableRevision: 3,
            runningSessionDisposition: 'retainRunningSessions',
            beforePublish: async () => {
                higherEntered.resolve();
                await releaseHigher.promise;
                throw higherFailure;
            },
        });
        await higherEntered.promise;

        expect(retireInitialPluginConsumers).not.toHaveBeenCalled();
        const leaseWhileBothPending = controller.tryAcquireRuntimeRegistry();
        expect(leaseWhileBothPending?.registry).toBe(initialRegistry);
        await leaseWhileBothPending?.release();

        releaseHigher.resolve();
        await expect(higherAdoption).rejects.toBe(higherFailure);
        expect(controller.getState().activeRegistry).toBe(initialRegistry);

        releaseLower.resolve();
        await expect(lowerAdoption).rejects.toThrow(/newer durable revision 3/i);
        expect(controller.getState()).toMatchObject({
            generation: 1,
            activeRegistry: initialRegistry,
        });
        expect(disposeHigher).toHaveBeenCalledOnce();
        expect(disposeLower).toHaveBeenCalledOnce();
    });

    it.each(['committed', 'adopted'] as const)('does not publish a committed recovery after a successor revision is %s', async (successorState) => {
        const recoveryEntered = createDeferred<void>();
        const releaseRecovery = createDeferred<void>();
        const disposeFailed = vi.fn(async () => {});
        const initialRegistry = (await createRuntimeRegistry('revision-one', { durableRevision: 1 }));
        const failedRegistry = (await createRuntimeRegistry('revision-two', { dispose: disposeFailed }));
        const successorRegistry = (await createRuntimeRegistry('revision-three'));
        const controller = createPluginReloadController({ resolveRuntimeRegistry: async () => initialRegistry });
        const initialLease = await controller.acquireRuntimeRegistry();
        await initialLease.release();
        const failure = new Error('committed publication failed');
        let failPublication = true;
        const recoveringAdoption = controller.adoptPreparedRuntimeRegistry({
            registry: failedRegistry,
            changedPluginIds: ['acme.changed'],
            durableRevision: 2,
            runningSessionDisposition: 'retainRunningSessions',
            beforePublish: async (_registry, publish) => {
                if (failPublication) {
                    failPublication = false;
                    throw failure;
                }
                recoveryEntered.resolve();
                await releaseRecovery.promise;
                publish();
            },
        });
        const enteredRecovery = await Promise.race([
            recoveryEntered.promise.then(() => true),
            recoveringAdoption.then(() => false, () => false),
        ]);
        expect(enteredRecovery).toBe(true);
        try {
            controller.publishDurableRunningSessionDisposition({
                durableRevision: 3,
                changedPluginIds: ['acme.changed'],
                runningSessionDisposition: 'retainRunningSessions',
            });
            if (successorState === 'adopted') {
                await expect(controller.adoptPreparedRuntimeRegistry({
                    registry: successorRegistry,
                    changedPluginIds: ['acme.changed'],
                    durableRevision: 3,
                    runningSessionDisposition: 'retainRunningSessions',
                })).resolves.toMatchObject({ registry: successorRegistry });
            }
        } finally {
            releaseRecovery.resolve();
        }
        await expect(recoveringAdoption).rejects.toBe(failure);
        expect(controller.getState().activeRegistry).toBe(
            successorState === 'adopted' ? successorRegistry : initialRegistry,
        );
        expect(controller.readCurrentDurableRevision()).toBe(3);
        expect(disposeFailed).toHaveBeenCalledOnce();
        await controller.shutdown();
    });

    it('reserves a newer revision before awaiting cold initialization and fences its changed consumers', async () => {
        const lowerEntered = createDeferred<void>();
        const releaseLower = createDeferred<void>();
        const coldEntered = createDeferred<void>();
        const releaseCold = createDeferred<void>();
        const higherEntered = createDeferred<void>();
        const releaseHigher = createDeferred<void>();
        const retireColdConsumers = vi.fn();
        const retireColdPluginConsumers = vi.fn();
        const disposeLower = vi.fn(async () => {});
        const lowerRegistry = (await createRuntimeRegistry('revision-two', { dispose: disposeLower }));
        const coldRegistry = (await createRuntimeRegistry('cold', {
            retireConsumers: retireColdConsumers,
            retirePluginConsumers: retireColdPluginConsumers,
        }));
        const higherRegistry = (await createRuntimeRegistry('revision-three'));
        const controller = createPluginReloadController();

        const lowerAdoption = controller.adoptPreparedRuntimeRegistry({
            registry: lowerRegistry,
            changedPluginIds: ['acme.lower'],
            durableRevision: 2,
            runningSessionDisposition: 'retainRunningSessions',
            beforePublish: async (_registry, publish) => {
                lowerEntered.resolve();
                await releaseLower.promise;
                publish();
            },
        });
        await lowerEntered.promise;

        const coldAcquisition = controller.acquireRuntimeRegistry({
            resolveRuntimeRegistry: async () => coldRegistry,
            beforePublish: async (_registry, publish) => {
                coldEntered.resolve();
                await releaseCold.promise;
                publish();
            },
        });
        await coldEntered.promise;

        const higherAdoption = controller.adoptPreparedRuntimeRegistry({
            registry: higherRegistry,
            changedPluginIds: ['acme.higher'],
            durableRevision: 3,
            runningSessionDisposition: 'retainRunningSessions',
            beforePublish: async (_registry, publish) => {
                higherEntered.resolve();
                await releaseHigher.promise;
                publish();
            },
        });

        releaseLower.resolve();
        await expect(lowerAdoption).rejects.toThrow(/newer durable revision 3/i);
        expect(disposeLower).toHaveBeenCalledOnce();
        expect(controller.getState().activeRegistry).toBeNull();

        releaseCold.resolve();
        const coldLease = await coldAcquisition;
        await higherEntered.promise;
        expect(coldLease.registry).toBe(coldRegistry);
        expect(retireColdPluginConsumers).not.toHaveBeenCalled();
        expect(retireColdConsumers).not.toHaveBeenCalled();
        const unrelatedLease = controller.tryAcquireRuntimeRegistry();
        expect(unrelatedLease?.registry).toBe(coldRegistry);
        await unrelatedLease?.release();

        releaseHigher.resolve();
        await expect(higherAdoption).resolves.toMatchObject({
            generation: 2,
            registry: higherRegistry,
        });
        expect(retireColdPluginConsumers).toHaveBeenCalledExactlyOnceWith(['acme.higher']);
        await coldLease.release();
    });

    it.each([undefined, 2])('does not publish a prepared registry when pre-publication reconciliation keeps failing (durable revision %s)', async (durableRevision) => {
        const failure = new Error('purpose reconciliation failed');
        const retireInitialConsumers = vi.fn();
        const fenceInitialPluginConsumers = vi.fn();
        const retireInitialPluginConsumers = vi.fn();
        const incumbentRetirement = new AbortController();
        const initialRegistry = (await createRuntimeRegistry('initial', {
            retireConsumers: retireInitialConsumers,
            fencePluginConsumers: fenceInitialPluginConsumers,
            retirePluginConsumers: retireInitialPluginConsumers,
            activatedPluginIds: ['acme.plugin'],
            durableRevision: 1,
            occurrenceIds: {
                'acme.plugin': 'plugin-incumbent' as PluginRuntimeOccurrenceId,
            },
            retirementControllers: {
                'acme.plugin': incumbentRetirement,
            },
        }));
        const disposePrepared = vi.fn(async () => {});
        const preparedRegistry = (await createRuntimeRegistry('prepared', {
            dispose: disposePrepared,
        }));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => initialRegistry,
        });
        const initialLease = await controller.acquireRuntimeRegistry();
        await initialLease.release();
        const beforePublish = vi.fn(async () => {
            expect(controller.getState().activeRegistry).toBe(initialRegistry);
            throw failure;
        });

        await expect(controller.adoptPreparedRuntimeRegistry({
            registry: preparedRegistry,
            changedPluginIds: ['acme.plugin'],
            ...(durableRevision === undefined ? {} : { durableRevision }),
            runningSessionDisposition: 'retainRunningSessions',
            beforePublish,
        })).rejects.toBe(failure);

        const immediateLease = controller.tryAcquireRuntimeRegistry();
        const immediateRegistry = immediateLease?.registry ?? null;
        await immediateLease?.release();
        const acquisitionOutcome = await controller.acquireRuntimeRegistry().then(
            async (lease) => {
                await lease.release();
                return 'resolved' as const;
            },
            (error: unknown) => error,
        );

        expect(beforePublish).toHaveBeenCalledWith(preparedRegistry, expect.any(Function));
        expect(controller.getState()).toMatchObject({
            generation: 1,
            activeRegistry: initialRegistry,
        });
        expect(controller.isRuntimeRegistryCurrent(initialRegistry)).toBe(true);
        expect(immediateRegistry).toBe(initialRegistry);
        expect(acquisitionOutcome).toBe('resolved');
        expect(retireInitialConsumers).not.toHaveBeenCalled();
        if (durableRevision === undefined) expect(fenceInitialPluginConsumers).not.toHaveBeenCalled();
        else expect(fenceInitialPluginConsumers).toHaveBeenCalledWith(['acme.plugin']);
        expect(retireInitialPluginConsumers).not.toHaveBeenCalled();
        expect(incumbentRetirement.signal.aborted).toBe(durableRevision !== undefined);
        expect(initialRegistry.isPluginOccurrenceCurrent?.(
            'acme.plugin',
            'plugin-incumbent' as PluginRuntimeOccurrenceId,
        )).toBe(durableRevision === undefined);
        expect(disposePrepared).toHaveBeenCalledTimes(1);
    });

    it('publishes atomically before awaiting changed predecessor consumer retirement', async () => {
        const retirementSettled = createDeferred<void>();
        const retirementEntered = createDeferred<void>();
        const calls: string[] = [];
        const retireInitialPluginConsumers = vi.fn(() => {
            calls.push('fence');
            retirementEntered.resolve();
            return retirementSettled.promise;
        });
        const initialRegistry = (await createRuntimeRegistry('initial', {
            retirePluginConsumers: retireInitialPluginConsumers,
        }));
        const preparedRegistry = (await createRuntimeRegistry('prepared'));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => initialRegistry,
        });
        const initialLease = await controller.acquireRuntimeRegistry();
        await initialLease.release();
        const beforePublish = vi.fn(async (
            _registry: ResolvedExecutablePluginRuntimeRegistry,
            publish: () => void,
        ) => {
            calls.push('publish');
            publish();
        });

        const adoption = controller.adoptPreparedRuntimeRegistry({
            registry: preparedRegistry,
            changedPluginIds: ['acme.plugin'],
            durableRevision: 1,
            runningSessionDisposition: 'retainRunningSessions',
            beforePublish,
        });
        await retirementEntered.promise;
        expect(retireInitialPluginConsumers).toHaveBeenCalledExactlyOnceWith(['acme.plugin']);
        expect(calls).toEqual(['publish', 'fence']);
        expect(controller.getState()).toMatchObject({
            generation: 2,
            activeRegistry: preparedRegistry,
        });

        retirementSettled.resolve();
        await expect(adoption).resolves.toMatchObject({ registry: preparedRegistry });
        expect(calls).toEqual(['publish', 'fence']);
    });

    it('keeps a published candidate current when predecessor consumer retirement fails', async () => {
        const retirementFailure = new Error('database retirement failed');
        const retireInitialPluginConsumers = vi.fn(async () => {
            throw retirementFailure;
        });
        const initialRegistry = (await createRuntimeRegistry('initial', {
            retirePluginConsumers: retireInitialPluginConsumers,
        }));
        const disposePrepared = vi.fn(async () => {});
        const preparedRegistry = (await createRuntimeRegistry('prepared', {
            dispose: disposePrepared,
        }));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => initialRegistry,
        });
        const initialLease = await controller.acquireRuntimeRegistry();
        await initialLease.release();
        const beforePublish = vi.fn(async (
            _registry: ResolvedExecutablePluginRuntimeRegistry,
            publish: () => void,
        ) => publish());

        await expect(controller.adoptPreparedRuntimeRegistry({
            registry: preparedRegistry,
            changedPluginIds: ['acme.plugin'],
            durableRevision: 1,
            runningSessionDisposition: 'retainRunningSessions',
            beforePublish,
        })).resolves.toMatchObject({ registry: preparedRegistry });

        expect(retireInitialPluginConsumers).toHaveBeenCalledExactlyOnceWith(['acme.plugin']);
        expect(beforePublish).toHaveBeenCalledOnce();
        expect(disposePrepared).not.toHaveBeenCalled();
        expect(controller.getState()).toMatchObject({
            generation: 2,
            activeRegistry: preparedRegistry,
        });
        expect(controller.isRuntimeRegistryCurrent(preparedRegistry)).toBe(true);
    });

    it('retires only changed-plugin consumers when publishing a prepared candidate', async () => {
        const retireInitialConsumers = vi.fn();
        const fenceInitialPluginConsumers = vi.fn(() => {
            expect(controller.getState().activeRegistry).toBe(initialRegistry);
        });
        const retireInitialPluginConsumers = vi.fn();
        const initialRegistry = (await createRuntimeRegistry('initial', {
            retireConsumers: retireInitialConsumers,
            fencePluginConsumers: fenceInitialPluginConsumers,
            retirePluginConsumers: retireInitialPluginConsumers,
        }));
        const preparedRegistry = (await createRuntimeRegistry('prepared'));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => initialRegistry,
        });
        const initialLease = await controller.acquireRuntimeRegistry();
        await initialLease.release();
        const beforePublish = vi.fn(async (
            _registry: ResolvedExecutablePluginRuntimeRegistry,
            publish: () => void,
        ) => {
            expect(controller.getState().activeRegistry).toBe(initialRegistry);
            publish();
            expect(retireInitialConsumers).not.toHaveBeenCalled();
            expect(fenceInitialPluginConsumers).toHaveBeenCalledExactlyOnceWith(['acme.plugin']);
            expect(retireInitialPluginConsumers).not.toHaveBeenCalled();
            expect(controller.getState().activeRegistry).toBe(preparedRegistry);
        });

        await controller.adoptPreparedRuntimeRegistry({
            registry: preparedRegistry,
            changedPluginIds: ['acme.plugin'],
            runningSessionDisposition: 'retainRunningSessions',
            beforePublish,
        });

        expect(beforePublish).toHaveBeenCalledTimes(1);
        expect(fenceInitialPluginConsumers).toHaveBeenCalledTimes(1);
        expect(retireInitialPluginConsumers).toHaveBeenCalledWith(['acme.plugin']);
    });

    it('does not publish a prepared candidate after shutdown starts during pre-publication reconciliation', async () => {
        const beforePublishEntered = createDeferred<void>();
        const releaseBeforePublish = createDeferred<void>();
        const dispose = vi.fn(async () => {});
        const registry = (await createRuntimeRegistry('prepared-shutdown-race', { dispose }));
        const controller = createPluginReloadController();
        const adoption = controller.adoptPreparedRuntimeRegistry({
            registry,
            changedPluginIds: ['acme.plugin'],
            durableRevision: 1,
            runningSessionDisposition: 'retainRunningSessions',
            beforePublish: async (_registry, publish) => {
                beforePublishEntered.resolve();
                await releaseBeforePublish.promise;
                publish();
            },
        });
        await beforePublishEntered.promise;

        await controller.shutdown({ timeoutMs: 50 });
        releaseBeforePublish.resolve();

        await expect(adoption).rejects.toThrow(/shut down/i);
        expect(controller.getState().activeRegistry).toBeNull();
        expect(dispose).toHaveBeenCalledOnce();
    });

    it('does not start a published prepared candidate after shutdown wins its remaining adoption gate', async () => {
        const published = createDeferred<void>();
        const releaseAdoptionGate = createDeferred<void>();
        const startAdoptedBackgroundServices = vi.fn();
        const registry = (await createRuntimeRegistry('prepared-published-shutdown-race', {
            startAdoptedBackgroundServices,
        }));
        const controller = createPluginReloadController();
        const adoption = controller.adoptPreparedRuntimeRegistry({
            registry,
            changedPluginIds: ['acme.plugin'],
            durableRevision: 1,
            runningSessionDisposition: 'retainRunningSessions',
            beforePublish: async (_registry, publish) => {
                publish();
                published.resolve();
                await releaseAdoptionGate.promise;
            },
        });
        await published.promise;

        await controller.shutdown({ timeoutMs: 50 });
        releaseAdoptionGate.resolve();

        await expect(adoption).rejects.toThrow(/shut down/i);
        expect(startAdoptedBackgroundServices).not.toHaveBeenCalled();
    });

    it('keeps a published predecessor under shutdown custody across a blocked adoption hook', async () => {
        const disposeInitial = vi.fn(async () => {});
        const disposePrepared = vi.fn(async () => {});
        const initialRegistry = (await createRuntimeRegistry('initial', { dispose: disposeInitial }));
        const preparedRegistry = (await createRuntimeRegistry('prepared', { dispose: disposePrepared }));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => initialRegistry,
        });
        const initialLease = await controller.acquireRuntimeRegistry();
        await initialLease.release();

        const hookPublished = createDeferred<void>();
        const releaseAdoptionHook = createDeferred<void>();
        const adoption = controller.adoptPreparedRuntimeRegistry({
            registry: preparedRegistry,
            changedPluginIds: ['acme.plugin'],
            durableRevision: 1,
            runningSessionDisposition: 'retainRunningSessions',
            beforePublish: async (_registry, publish) => {
                publish();
                hookPublished.resolve();
                await releaseAdoptionHook.promise;
            },
        });
        await hookPublished.promise;
        expect(controller.getState().activeRegistry).toBe(preparedRegistry);

        await controller.shutdown({ timeoutMs: 5_000 });
        releaseAdoptionHook.resolve();

        await expect(adoption).rejects.toThrow(/shut down/i);
        expect(disposeInitial).toHaveBeenCalledTimes(1);
        expect(disposePrepared).toHaveBeenCalledTimes(1);
    });

    it('does not dispose a leased predecessor through an ordinary release while its adoption hook settles', async () => {
        const disposeInitial = vi.fn(async () => {});
        const initialRegistry = (await createRuntimeRegistry('initial', { dispose: disposeInitial }));
        const preparedRegistry = (await createRuntimeRegistry('prepared'));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => initialRegistry,
        });
        const predecessorLease = await controller.acquireRuntimeRegistry();

        const hookPublished = createDeferred<void>();
        const releaseAdoptionHook = createDeferred<void>();
        const adoption = controller.adoptPreparedRuntimeRegistry({
            registry: preparedRegistry,
            changedPluginIds: ['acme.plugin'],
            durableRevision: 1,
            runningSessionDisposition: 'retainRunningSessions',
            beforePublish: async (_registry, publish) => {
                publish();
                hookPublished.resolve();
                await releaseAdoptionHook.promise;
            },
        });
        await hookPublished.promise;

        // The published predecessor is under shutdown custody until the
        // adoption settles, so an ordinary retirement release may only drop
        // the lease count while the publication hook still owns completion.
        await predecessorLease.release();
        expect(disposeInitial).not.toHaveBeenCalled();

        releaseAdoptionHook.resolve();
        await adoption;
        await vi.waitFor(() => expect(disposeInitial).toHaveBeenCalledTimes(1));
        await controller.shutdown();
    });

    it('waits for cold initialization before adopting a prepared registry', async () => {
        const coldDeferred = createDeferred<ResolvedExecutablePluginRuntimeRegistry>();
        const coldRegistry = (await createRuntimeRegistry('cold'));
        const preparedRegistry = (await createRuntimeRegistry('prepared'));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => await coldDeferred.promise,
        });
        const coldLeasePromise = controller.acquireRuntimeRegistry();
        let adoptionSettled = false;
        const adoption = controller.adoptPreparedRuntimeRegistry({
            registry: preparedRegistry,
            changedPluginIds: ['acme.plugin'],
            durableRevision: 1,
            runningSessionDisposition: 'retainRunningSessions',
        }).then((result) => {
            adoptionSettled = true;
            return result;
        });

        await Promise.resolve();
        expect(adoptionSettled).toBe(false);
        coldDeferred.resolve(coldRegistry);

        const coldLease = await coldLeasePromise;
        await expect(adoption).resolves.toMatchObject({ generation: 2, registry: preparedRegistry });
        expect(coldLease.registry).toBe(coldRegistry);
        expect(controller.getState().activeRegistry).toBe(preparedRegistry);
        await coldLease.release();
    });

    it('does not make a prepared publication a global cold-initialization barrier', async () => {
        const preparedEntered = createDeferred<void>();
        const releasePrepared = createDeferred<void>();
        const preparedRegistry = (await createRuntimeRegistry('prepared'));
        const coldRegistry = (await createRuntimeRegistry('cold'));
        const resolveRuntimeRegistry = vi.fn(async () => coldRegistry);
        const controller = createPluginReloadController({ resolveRuntimeRegistry });
        const adoption = controller.adoptPreparedRuntimeRegistry({
            registry: preparedRegistry,
            changedPluginIds: ['acme.plugin'],
            durableRevision: 1,
            runningSessionDisposition: 'retainRunningSessions',
            beforePublish: async (_registry, publish) => {
                preparedEntered.resolve();
                await releasePrepared.promise;
                publish();
            },
        });
        await preparedEntered.promise;

        const acquisition = controller.acquireRuntimeRegistry();
        await Promise.resolve();
        await Promise.resolve();
        const resolveCallsBeforePreparedPublication = resolveRuntimeRegistry.mock.calls.length;

        const coldLease = await acquisition;
        expect(coldLease.registry).toBe(coldRegistry);
        expect(resolveCallsBeforePreparedPublication).toBe(1);

        releasePrepared.resolve();
        await expect(adoption).resolves.toMatchObject({
            generation: 2,
            registry: preparedRegistry,
        });
        expect(controller.getState().activeRegistry).toBe(preparedRegistry);
        await coldLease.release();
    });

    it('fences changed predecessor consumers while keeping the aggregate registry available before publication', async () => {
        const preparedEntered = createDeferred<void>();
        const releasePrepared = createDeferred<void>();
        const retireInitialPluginConsumers = vi.fn();
        const initialRegistry = (await createRuntimeRegistry('initial', {
            retirePluginConsumers: retireInitialPluginConsumers,
        }));
        const preparedRegistry = (await createRuntimeRegistry('prepared'));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => initialRegistry,
        });
        const initialLease = await controller.acquireRuntimeRegistry();
        await initialLease.release();

        const adoption = controller.adoptPreparedRuntimeRegistry({
            registry: preparedRegistry,
            changedPluginIds: ['acme.plugin'],
            durableRevision: 1,
            runningSessionDisposition: 'retainRunningSessions',
            beforePublish: async (_registry, publish) => {
                preparedEntered.resolve();
                await releasePrepared.promise;
                publish();
            },
        });
        await preparedEntered.promise;

        const immediateLease = controller.tryAcquireRuntimeRegistry();
        const immediateRegistry = immediateLease?.registry ?? null;
        await immediateLease?.release();
        const predecessorCurrentDuringAdoption =
            controller.isRuntimeRegistryCurrent(initialRegistry);

        const leaseDuringReconciliation = await controller.acquireRuntimeRegistry();

        expect(retireInitialPluginConsumers).not.toHaveBeenCalled();
        releasePrepared.resolve();
        await expect(adoption).resolves.toMatchObject({ registry: preparedRegistry });
        expect(retireInitialPluginConsumers).toHaveBeenCalledExactlyOnceWith(['acme.plugin']);

        expect(immediateRegistry).toBe(initialRegistry);
        expect(predecessorCurrentDuringAdoption).toBe(true);
        expect(leaseDuringReconciliation.registry).toBe(initialRegistry);
        expect(controller.isRuntimeRegistryCurrent(preparedRegistry)).toBe(true);
        await leaseDuringReconciliation.release();
    });

    it('allows an independent prepared publication to proceed while an earlier adoption fails', async () => {
        const firstEntered = createDeferred<void>();
        const releaseFirst = createDeferred<void>();
        const secondEntered = createDeferred<void>();
        const releaseSecond = createDeferred<void>();
        const firstRegistry = (await createRuntimeRegistry('first'));
        const secondRegistry = (await createRuntimeRegistry('second'));
        const coldRegistry = (await createRuntimeRegistry('cold'));
        const resolveRuntimeRegistry = vi.fn(async () => coldRegistry);
        const controller = createPluginReloadController({ resolveRuntimeRegistry });
        const firstFailure = new Error('first publication failed');
        const firstAdoption = controller.adoptPreparedRuntimeRegistry({
            registry: firstRegistry,
            changedPluginIds: ['acme.plugin'],
            durableRevision: 1,
            runningSessionDisposition: 'retainRunningSessions',
            beforePublish: async () => {
                firstEntered.resolve();
                await releaseFirst.promise;
                throw firstFailure;
            },
        });
        await firstEntered.promise;

        const acquisition = controller.acquireRuntimeRegistry();
        const secondAdoption = controller.adoptPreparedRuntimeRegistry({
            registry: secondRegistry,
            changedPluginIds: ['acme.plugin'],
            durableRevision: 2,
            runningSessionDisposition: 'retainRunningSessions',
            beforePublish: async (_registry, publish) => {
                secondEntered.resolve();
                await releaseSecond.promise;
                publish();
            },
        });
        await secondEntered.promise;

        releaseSecond.resolve();
        await expect(secondAdoption).resolves.toMatchObject({ registry: secondRegistry });
        releaseFirst.resolve();
        await expect(firstAdoption).rejects.toBe(firstFailure);
        const lease = await acquisition;
        expect(lease.registry).toBe(coldRegistry);
        expect(resolveRuntimeRegistry).toHaveBeenCalledOnce();
        expect(controller.getState().activeRegistry).toBe(secondRegistry);
        await lease.release();
    });

    it('keeps a predecessor registry alive until every outstanding lease is released', async () => {
        const disposeInitial = vi.fn(async () => {});
        const initialRegistry = (await createRuntimeRegistry('initial', { dispose: disposeInitial }));
        const preparedRegistry = (await createRuntimeRegistry('prepared'));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => initialRegistry,
        });
        const firstLease = await controller.acquireRuntimeRegistry();
        const secondLease = await controller.acquireRuntimeRegistry();

        await controller.adoptPreparedRuntimeRegistry({
            registry: preparedRegistry,
            changedPluginIds: ['acme.plugin'],
            durableRevision: 1,
            runningSessionDisposition: 'retainRunningSessions',
        });
        expect(disposeInitial).not.toHaveBeenCalled();

        await firstLease.release();
        expect(disposeInitial).not.toHaveBeenCalled();
        await secondLease.release();
        expect(disposeInitial).toHaveBeenCalledTimes(1);
    });

    it.each(['success', 'refusal'] as const)('reports predecessor cleanup once and preserves %s when the last lease closes', async (outcome) => {
        const warning = vi.spyOn(logger, 'warn');
        const dispose = vi.fn<ResolvedExecutablePluginRuntimeRegistry['dispose']>()
            .mockRejectedValueOnce(new Error('Runtime cleanup failed'))
            .mockResolvedValue(undefined);
        const initial = await createRuntimeRegistry('initial', { dispose });
        const controller = createPluginReloadController({ resolveRuntimeRegistry: async () => initial });
        const [first, last] = await Promise.all([controller.acquireRuntimeRegistry(), controller.acquireRuntimeRegistry()]);
        try {
            await controller.adoptPreparedRuntimeRegistry({
                registry: await createRuntimeRegistry('replacement'),
                changedPluginIds: ['acme.plugin'], durableRevision: 1,
                runningSessionDisposition: 'retainRunningSessions',
            });
            await first.release();
            expect(dispose).not.toHaveBeenCalled();

            const result = { ok: true, value: 'admitted result' };
            const refusal = new PluginError({ code: 'permission_denied', message: 'Action refused' });
            const effect = vi.fn(async () => {
                if (outcome === 'refusal') throw refusal;
                return result;
            });
            const invoke = async () => {
                try {
                    return await effect();
                } finally {
                    await last.release();
                }
            };
            if (outcome === 'refusal') {
                await expect(invoke()).rejects.toBe(refusal);
            } else {
                await expect(invoke()).resolves.toBe(result);
            }
            expect(effect).toHaveBeenCalledOnce();
            await last.release();
            expect(dispose).toHaveBeenCalledOnce();
            expect(warning.mock.calls.filter(([message]) => message.includes('registry cleanup failed'))).toHaveLength(1);
            await expect(controller.shutdown()).resolves.toBeUndefined();
            expect(dispose).toHaveBeenCalledTimes(2);
        } finally {
            warning.mockRestore();
            await controller.shutdown();
        }
    });

    // Coordination ruling PLUGIN-ADOPT-1108: optional activation failures isolate the plugin.
    it('adopts a prepared registry with isolated blocking diagnostics and retires its predecessor', async () => {
        const retireInitialConsumers = vi.fn();
        const retireInitialPluginConsumers = vi.fn();
        const initialRegistry = (await createRuntimeRegistry('initial', {
            retireConsumers: retireInitialConsumers,
            retirePluginConsumers: retireInitialPluginConsumers,
            activatedPluginIds: ['acme.broken'],
            occurrenceIds: {
                'acme.broken': 'broken-before' as PluginRuntimeOccurrenceId,
            },
        }));
        const dispose = vi.fn(async () => {});
        const registry = (await createRuntimeRegistry('acme.broken', {
            diagnostics: [{ code: 'plugin_daemon_module_load_failed', message: 'load failed' }],
            dispose,
        }));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => initialRegistry,
        });
        const initialLease = await controller.acquireRuntimeRegistry();
        await initialLease.release();
        await expect(controller.adoptPreparedRuntimeRegistry({
            registry,
            changedPluginIds: ['acme.broken'],
            durableRevision: 1,
            runningSessionDisposition: 'retainRunningSessions',
        })).resolves.toMatchObject({ ok: true, diagnosticsByPluginId: registry.pluginDiagnosticsByPluginId });
        const afterAdoption = await controller.acquireRuntimeRegistry();
        expect(afterAdoption.registry).toBe(registry);
        await afterAdoption.release();
        expect(controller.getState().activeRegistry).toBe(registry);
        expect(controller.isRuntimeRegistryCurrent(initialRegistry)).toBe(false);
        expect(controller.readCurrentPluginOccurrenceId!('acme.broken')).toBeNull();
        expect(retireInitialPluginConsumers).toHaveBeenCalledWith(['acme.broken']);
        expect(dispose).not.toHaveBeenCalled();
        await controller.shutdown();
    });

    it('rejects a development candidate that becomes stale before publication without retiring incumbent slots', async () => {
        const fenceInitialPluginConsumers = vi.fn();
        const retireInitialPluginConsumers = vi.fn();
        const alphaRetirement = new AbortController();
        const betaRetirement = new AbortController();
        const initialRegistry = (await createRuntimeRegistry('acme.alpha', {
            activatedPluginIds: ['acme.alpha', 'acme.beta'],
            additionalPluginDiagnostics: { 'acme.beta': Object.freeze([]) },
            occurrenceIds: {
                'acme.alpha': 'alpha-incumbent' as PluginRuntimeOccurrenceId,
                'acme.beta': 'beta-incumbent' as PluginRuntimeOccurrenceId,
            },
            retirementControllers: {
                'acme.alpha': alphaRetirement,
                'acme.beta': betaRetirement,
            },
            fencePluginConsumers: fenceInitialPluginConsumers,
            retirePluginConsumers: retireInitialPluginConsumers,
        }));
        const disposePrepared = vi.fn(async () => {});
        const preparedRegistry = (await createRuntimeRegistry('acme.alpha', {
            activatedPluginIds: ['acme.alpha', 'acme.beta'],
            additionalPluginDiagnostics: { 'acme.beta': Object.freeze([]) },
            occurrenceIds: {
                'acme.alpha': 'alpha-candidate' as PluginRuntimeOccurrenceId,
                'acme.beta': 'beta-incumbent' as PluginRuntimeOccurrenceId,
            },
            dispose: disposePrepared,
        }));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => initialRegistry,
        });
        const initialLease = await controller.acquireRuntimeRegistry();
        await initialLease.release();
        let current = true;

        await expect(controller.adoptPreparedRuntimeRegistry({
            registry: preparedRegistry,
            changedPluginIds: ['acme.alpha'],
            runningSessionDisposition: 'retainRunningSessions',
            isDevelopmentCandidateCurrent: () => current,
            beforePublish: async (_registry, publish) => {
                await Promise.resolve();
                current = false;
                publish();
            },
        })).rejects.toThrow(/superseded before publication/i);

        expect(fenceInitialPluginConsumers).not.toHaveBeenCalled();
        expect(retireInitialPluginConsumers).not.toHaveBeenCalled();
        expect(alphaRetirement.signal.aborted).toBe(false);
        expect(betaRetirement.signal.aborted).toBe(false);
        expect(disposePrepared).toHaveBeenCalledOnce();
        expect(controller.getState().activeRegistry).toBe(initialRegistry);
        expect(controller.readCurrentPluginOccurrenceId!('acme.alpha')).toBe('alpha-incumbent');
        expect(controller.readCurrentPluginOccurrenceId!('acme.beta')).toBe('beta-incumbent');
        expect(initialRegistry.isPluginOccurrenceCurrent?.(
            'acme.alpha',
            'alpha-incumbent' as PluginRuntimeOccurrenceId,
        )).toBe(true);
        expect(initialRegistry.isPluginOccurrenceCurrent?.(
            'acme.beta',
            'beta-incumbent' as PluginRuntimeOccurrenceId,
        )).toBe(true);
    });

    it('rotates only changed plugin occurrences when publishing a peer update', async () => {
        const initialRegistry = (await createRuntimeRegistry('acme.alpha', {
            activatedPluginIds: ['acme.alpha', 'acme.beta'],
            additionalPluginDiagnostics: {
                'acme.beta': Object.freeze([]),
            },
            occurrenceIds: {
                'acme.alpha': 'alpha-before' as PluginRuntimeOccurrenceId,
                'acme.beta': 'beta-stable' as PluginRuntimeOccurrenceId,
            },
            sourceCustodies: {
                'acme.alpha': {
                    kind: 'managed', immutableGenerationId: 'alpha-generation-a', installSource: 'npm',
                },
                'acme.beta': {
                    kind: 'development', registeredRootId: 'beta-root',
                },
            },
        }));
        const replacementRegistry = (await createRuntimeRegistry('acme.alpha', {
            activatedPluginIds: ['acme.alpha', 'acme.beta'],
            additionalPluginDiagnostics: {
                'acme.beta': Object.freeze([]),
            },
            occurrenceIds: {
                'acme.alpha': 'alpha-after' as PluginRuntimeOccurrenceId,
                'acme.beta': 'beta-stable' as PluginRuntimeOccurrenceId,
            },
            sourceCustodies: {
                'acme.alpha': {
                    kind: 'managed', immutableGenerationId: 'alpha-generation-b', installSource: 'npm',
                },
                'acme.beta': {
                    kind: 'development', registeredRootId: 'beta-root',
                },
            },
        }));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => initialRegistry,
        });

        const initialLease = await controller.acquireRuntimeRegistry();
        await initialLease.release();
        const alphaBefore = controller.readCurrentPluginOccurrenceId!('acme.alpha');
        const betaBefore = controller.readCurrentPluginOccurrenceId!('acme.beta');
        expect(alphaBefore).toBeTruthy();
        expect(betaBefore).toBeTruthy();

        await controller.adoptPreparedRuntimeRegistry({
            registry: replacementRegistry,
            changedPluginIds: ['acme.alpha'],
            durableRevision: 1,
            runningSessionDisposition: 'retainRunningSessions',
        });

        const alphaAfter = controller.readCurrentPluginOccurrenceId!('acme.alpha');
        const betaAfter = controller.readCurrentPluginOccurrenceId!('acme.beta');
        expect(alphaAfter).not.toBe(alphaBefore);
        expect(betaAfter).toBe(betaBefore);
        expect(controller.isPluginOccurrenceCurrent!('acme.alpha', alphaBefore!)).toBe(false);
        expect(controller.isPluginOccurrenceCurrent!('acme.alpha', alphaAfter!)).toBe(true);
        expect(controller.isPluginOccurrenceCurrent!('acme.beta', betaBefore!)).toBe(true);
        expect(controller.readCurrentPluginSourceCustody!('acme.alpha')).toEqual({
            kind: 'managed', immutableGenerationId: 'alpha-generation-b', installSource: 'npm',
        });
        expect(controller.readCurrentPluginSourceCustody!('acme.beta')).toEqual({
            kind: 'development', registeredRootId: 'beta-root',
        });
    });

    it('notifies listeners once for cold initialization and each prepared adoption', async () => {
        const coldRegistry = (await createRuntimeRegistry('cold'));
        const preparedRegistry = (await createRuntimeRegistry('prepared'));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => coldRegistry,
        });
        const observed: number[] = [];
        const unsubscribe = controller.subscribe((result) => observed.push(result.generation));

        const lease = await controller.acquireRuntimeRegistry();
        await lease.release();
        await controller.adoptPreparedRuntimeRegistry({
            registry: preparedRegistry,
            changedPluginIds: ['acme.plugin'],
            durableRevision: 1,
            runningSessionDisposition: 'retainRunningSessions',
        });
        unsubscribe();

        expect(observed).toEqual([1, 2]);
    });

    it('returns a synchronous lease only while an active registry is available', async () => {
        const registry = (await createRuntimeRegistry('active'));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => registry,
        });

        expect(controller.tryAcquireRuntimeRegistry()).toBeNull();
        const coldLease = await controller.acquireRuntimeRegistry();
        await coldLease.release();

        const activeLease = controller.tryAcquireRuntimeRegistry();
        expect(activeLease?.registry).toBe(registry);
        await activeLease?.release();
    });

    it('binds each active runtime lease to the durable revision that established it', async () => {
        const coldRegistry = (await createRuntimeRegistry('cold', { durableRevision: 0 }));
        const preparedRegistry = (await createRuntimeRegistry('prepared', { durableRevision: -1 }));
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => coldRegistry,
        });

        const coldLease = await controller.acquireRuntimeRegistry();
        expect(coldLease.durableRevision).toBe(0);
        expect(controller.readCurrentDurableRevision()).toBe(0);
        await coldLease.release();

        controller.publishDurableRunningSessionDisposition({
            durableRevision: 4,
            changedPluginIds: ['acme.plugin'],
            runningSessionDisposition: 'retainRunningSessions',
        });
        expect(controller.readCurrentDurableRevision()).toBe(4);
        const priorLease = controller.tryAcquireRuntimeRegistry();
        expect(priorLease?.durableRevision).toBe(0);
        await priorLease?.release();

        await controller.adoptPreparedRuntimeRegistry({
            registry: preparedRegistry,
            changedPluginIds: ['acme.plugin'],
            durableRevision: 4,
            runningSessionDisposition: 'retainRunningSessions',
        });

        const preparedLease = controller.tryAcquireRuntimeRegistry();
        expect(preparedLease?.durableRevision).toBe(4);
        expect(controller.readCurrentDurableRevision()).toBe(4);
        await preparedLease?.release();

        await expect(controller.adoptPreparedRuntimeRegistry({
            registry: (await createRuntimeRegistry('failed-publication', { durableRevision: -1 })),
            changedPluginIds: ['acme.plugin'],
            durableRevision: 5,
            runningSessionDisposition: 'retainRunningSessions',
            beforePublish: async () => {
                expect(controller.readCurrentDurableRevision()).toBe(5);
                const servingLease = controller.tryAcquireRuntimeRegistry();
                expect(servingLease?.durableRevision).toBe(4);
                await servingLease?.release();
                throw new Error('Publication failed after durable commit');
            },
        })).rejects.toThrow('Publication failed after durable commit');
        expect(controller.readCurrentDurableRevision()).toBe(5);
        await controller.shutdown();
    });

    it('waits for a held registry lease during shutdown before disposing its generation', async () => {
        const dispose = vi.fn(async () => {});
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => (await createRuntimeRegistry('shutdown-leased', { dispose })),
        });
        const lease = await controller.acquireRuntimeRegistry();

        const shutdown = controller.shutdown({ timeoutMs: 5_000 });
        await Promise.resolve();
        expect(dispose).not.toHaveBeenCalled();

        await lease.release();
        await shutdown;
        expect(dispose).toHaveBeenCalledTimes(1);
        expect(controller.getState().activeRegistry).toBeNull();
    });

    it('bounds shutdown disposal when the active registry hangs', async () => {
        vi.useFakeTimers();
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => (await createRuntimeRegistry('shutdown-hangs', {
                dispose: async () => await new Promise<void>(() => {}),
            })),
        });
        const lease = await controller.acquireRuntimeRegistry();
        await lease.release();

        let settled = false;
        const shutdown = controller.shutdown({ timeoutMs: 50 }).then(() => {
            settled = true;
        });
        await vi.advanceTimersByTimeAsync(49);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        await shutdown;
        expect(settled).toBe(true);
    });

    it.each(['lease', 'cleanup'])('waits beyond five seconds for %s retirement without a caller shutdown budget', async (phase) => {
        vi.useFakeTimers();
        const cleanupEntered = createDeferred<void>();
        const cleanupGate = createDeferred<void>();
        let cleanupStarted = false;
        const fixture = (await createRuntimeRegistry('slow-shutdown'));
        const activated = await activatePluginRuntimeRegistry({
            contributes: fixture.contributes,
            generation: 1,
        });
        activated.addRuntimeDisposable('slow-shutdown', async () => {
            cleanupStarted = true;
            cleanupEntered.resolve();
            await cleanupGate.promise;
        });
        const registry: ResolvedExecutablePluginRuntimeRegistry = {
            ...fixture,
            ...activated,
            dispose: (options) => activated.dispose({
                ...(options?.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
                onError: (event) => {
                    // This empty contribution fixture has no target-activation cleanup.
                    // Forward the executable registry's supported phases unchanged.
                    if (event.phase === 'target_activation') return;
                    options?.onError?.({ ...event, phase: event.phase });
                },
            }),
        };
        const controller = createPluginReloadController({ resolveRuntimeRegistry: async () => registry });
        const lease = await controller.acquireRuntimeRegistry();
        if (phase === 'cleanup') await lease.release();
        let settled = false;
        const shutdown = controller.shutdown().then(() => { settled = true; });
        try {
            await vi.advanceTimersByTimeAsync(5_001);
            expect(settled).toBe(false);
            if (phase === 'lease') {
                expect(cleanupStarted).toBe(false);
                await lease.release();
            }
            await cleanupEntered.promise;
            cleanupGate.resolve();
            await shutdown;
            expect(settled).toBe(true);
            expect(controller.getState().activeRegistry).toBeNull();
        } finally {
            cleanupGate.resolve();
            await lease.release();
            await shutdown;
        }
    });

    it('rejects an in-flight cold acquisition and disposes its registry when shutdown wins', async () => {
        const deferred = createDeferred<ResolvedExecutablePluginRuntimeRegistry>();
        const resolutionStarted = createDeferred<void>();
        const dispose = vi.fn(async () => {});
        const controller = createPluginReloadController({
            resolveRuntimeRegistry: async () => {
                resolutionStarted.resolve();
                return await deferred.promise;
            },
        });
        const leasePromise = controller.acquireRuntimeRegistry();
        await resolutionStarted.promise;

        await controller.shutdown({ timeoutMs: 50 });
        deferred.resolve((await createRuntimeRegistry('late', { dispose })));

        await expect(leasePromise).rejects.toThrow(/shut down/i);
        expect(dispose).toHaveBeenCalledTimes(1);
        await expect(controller.acquireRuntimeRegistry()).rejects.toMatchObject({
            code: 'plugin_runtime_shutdown', retryable: true,
        });
    });

    it('targets an immutable-generation disposition without widening to healthy same-plugin Agent or Provider generations', () => {
        const event = {
            durableRevision: 9,
            changedPluginIds: ['plugin.runner'],
            runningSessionDisposition: 'revokeRunningSessions',
            runningSessionRevocationScope: {
                kind: 'immutableGeneration',
                pluginId: 'plugin.runner',
                immutableGenerationId: 'generation-g1',
            },
        } as const;

        expect(isPluginRunningSessionDispositionTarget(event, {
            pluginId: 'plugin.runner',
            immutableGenerationId: 'generation-g1',
        })).toBe(true);
        expect(isPluginRunningSessionDispositionTarget(event, {
            pluginId: 'plugin.runner',
            immutableGenerationId: 'generation-g2',
        })).toBe(false);
        expect(isPluginRunningSessionDispositionTarget(event, {
            pluginId: 'plugin.runner',
            immutableGenerationId: 'generation-h',
        })).toBe(false);
        expect(isPluginRunningSessionDispositionTarget(event, {
            pluginId: 'plugin.runner',
            immutableGenerationId: 'generation-p',
        })).toBe(false);

        const controller = createPluginReloadController();
        const observed: unknown[] = [];
        const unsubscribe = controller.subscribeRunningSessionDisposition(
            (published) => observed.push(published),
        );
        controller.publishDurableRunningSessionDisposition(event);
        unsubscribe();
        expect(observed).toEqual([event]);
    });
});

import type { ApiMachineClient } from '../apiMachine';
import type { MachineMetadataFieldPortV1, MachineMetadataFieldReadV1 } from '@happier-dev/protocol';
import { createMachineServicesRuntime } from '@/daemon/local/services/launch/machineServices';
import { machineServiceAdmissionFailure } from '@/daemon/local/services/launch/machineServiceFailure';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import type { MachineServiceActionDirectTargetInvocation } from '@/session/actions/createCliActionDeps';
import type { MachineMetadataChange } from './machineMetadataPublication';
import { logger } from '@/ui/logger';
import {
    observeInstalledInfrastructureDeclarationChanges,
    readInstalledInfrastructureServices,
} from '@/daemon/local/services/launch/installedInfrastructureObservation';
import { tryAcquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { attachInfrastructureServiceHealthNotices } from '@/deployments/deploymentServiceHealthNotices';

/** One ApiMachine façade lifetime; observation custody and pending dedupe remain
 * in the incumbent semanticEntries owner, not in this lifecycle binding. */
export function createApiMachineServicesBinding(input: Readonly<{
    publishSummary?: Parameters<typeof createMachineServicesRuntime>[0]['onSummary'];
    onConnectionStateChange?: ApiMachineClient['onConnectionStateChange'];
    profileId: string;
    machineId: string;
    readMetadata(): MachineMetadataFieldReadV1;
    captureMetadataPort(): MachineMetadataFieldPortV1;
    restoreEnvironmentServices?: Parameters<typeof createMachineServicesRuntime>[0]['restoreEnvironmentServices'];
    readInstalledRuntime?: Parameters<typeof attachInfrastructureServiceHealthNotices>[0]['readInstalledRuntime'];
}>) {
    let disposed = false;
    let started = false;
    let releaseConnection: (() => void) | undefined;
    let unsubscribe: (() => void) | null = null;
    let unsubscribeInfrastructure: (() => void) | undefined;
    const lifetime = new AbortController();
    let infrastructureNoticeOwner: Parameters<typeof attachInfrastructureServiceHealthNotices>[0]['owner'] | undefined;
    let infrastructureNoticeSubscription: ReturnType<typeof attachInfrastructureServiceHealthNotices> | undefined;
    let infrastructurePending = Promise.resolve();
    let initialization: Promise<ReturnType<typeof createMachineServicesRuntime> | null> | null = null;
    async function acquire() {
        if (disposed) return null;
        if (!initialization) {
            const pending = (async () => {
                const serverId = await resolveServerProfileHomeIdentityId(input.profileId);
                return serverId ? createMachineServicesRuntime({ target: { serverId, machineId: input.machineId },
                    readMetadata: input.readMetadata, captureMetadataPort: input.captureMetadataPort,
                    onSummary: input.publishSummary,
                    restoreEnvironmentServices: input.restoreEnvironmentServices }) : null;
            })();
            initialization = pending;
            // Missing Home evidence can advance on a later event or request;
            // it never becomes a guessed profile/URL identity or a retry loop.
            void pending.then(runtime => {
                if (!runtime && initialization === pending && !disposed) initialization = null;
            });
        }
        return initialization;
    }
    async function reconcile() {
        const runtime = await acquire();
        if (!disposed) await runtime?.reconcile();
    }
    const wake = () => {
        // Push has no awaiting caller. Reporting does not settle native custody;
        // explicit Actions and disposal retain their original fallible promises.
        void reconcile().catch(() => logger.warn('[API MACHINE] Machine service observation reconciliation failed'));
    };
    const wakeInfrastructure = () => {
        infrastructurePending = infrastructurePending.catch(() => {}).then(async () => {
            if (lifetime.signal.aborted) return;
            const serverId = await resolveServerProfileHomeIdentityId(input.profileId);
            const lease = !lifetime.signal.aborted && serverId ? tryAcquireAuthoritativePluginRuntimeRegistryLease() : null;
            if (!lease || !serverId) return;
            try {
                const target = { serverId, machineId: input.machineId };
                const owner = lease.registry.projectManagedServices;
                if (input.readInstalledRuntime && infrastructureNoticeOwner !== owner) {
                    infrastructureNoticeSubscription?.dispose();
                    infrastructureNoticeOwner = owner;
                    infrastructureNoticeSubscription = attachInfrastructureServiceHealthNotices({ owner, target, signal: lifetime.signal,
                        readInstalledRuntime: input.readInstalledRuntime });
                }
                const sources = await readInstalledInfrastructureServices(input.machineId, lifetime.signal);
                if (lifetime.signal.aborted) return;
                for (const source of sources) {
                    if (lifetime.signal.aborted) return;
                    if (source.status === 'unavailable') continue;
                    await owner.reconcileInfrastructureServices(
                        { ...target, sourceId: source.sourceId },
                        source.status === 'ready' ? source.declarations : [],
                    );
                }
            } finally { await lease.release(); }
        });
        void infrastructurePending.catch(() => {
            if (!lifetime.signal.aborted) logger.warn('[API MACHINE] Infrastructure service observation reconciliation failed');
        });
    };
    function start() {
        if (disposed || started) return;
        started = true;
        unsubscribe = pluginReloadController.subscribe(() => { wake(); wakeInfrastructure(); });
        unsubscribeInfrastructure = observeInstalledInfrastructureDeclarationChanges(machineId => {
            if (machineId === input.machineId) wakeInfrastructure();
        });
        releaseConnection = input.onConnectionStateChange?.(state => {
            if (state.phase !== 'online') return;
            void acquire().then(runtime => {
                const summary = runtime?.getSummary();
                if (!disposed && summary) input.publishSummary?.(summary);
            }).catch(() => logger.warn('[API MACHINE] Machine service summary publication failed'));
        });
        wake();
        wakeInfrastructure();
    }
    return {
        start,
        notifyMetadataChanged(change: MachineMetadataChange) { if (started && !disposed && change.serviceWatchesChanged) wake(); },
        async execute(request: MachineServiceActionDirectTargetInvocation) {
            start();
            const runtime = await acquire();
            return !disposed && runtime ? runtime.execute(request)
                : machineServiceAdmissionFailure(disposed ? 'service.runtime.closed' : 'service.home_identity');
        },
        async sampleUsage() {
            const runtime = await acquire();
            return !disposed && runtime ? runtime.sampleUsage() : [];
        },
        async canReadHistory(...args: Parameters<NonNullable<Awaited<ReturnType<typeof acquire>>>['canReadHistory']>) {
            const runtime = await acquire();
            return !disposed && runtime ? runtime.canReadHistory(...args) : false;
        },
        async ensureEnvironmentServices(...args: Parameters<import('@/plugins/runtime/invocation/services/environmentServiceRecovery').EnsureEnvironmentServices>) {
            const runtime = await acquire();
            if (disposed || !runtime) throw Object.assign(new Error('admission_unavailable'), { code: 'admission_unavailable' });
            await runtime.ensureEnvironmentServices(...args);
        },
        async dispose() {
            if (disposed) return;
            disposed = true;
            lifetime.abort();
            infrastructureNoticeSubscription?.dispose();
            releaseConnection?.();
            unsubscribe?.();
            unsubscribeInfrastructure?.();
            unsubscribe = null;
            await infrastructurePending.catch(() => {});
            await (await initialization)?.dispose();
        },
    };
}

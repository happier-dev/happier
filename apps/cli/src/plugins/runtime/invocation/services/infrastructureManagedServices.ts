import { PluginError } from '@happier-dev/plugin-sdk';
import type { ManagedServiceHandle } from '@happier-dev/plugin-sdk/managed-services';
import { MachineInfrastructureServiceIdentityV1Schema, type MachineInfrastructureServiceIdentityV1 } from '@happier-dev/protocol/local/services/serviceIdentityV1';
import type { ManagedServiceUnavailableReasonV1 } from '@happier-dev/protocol/local/services/nativeLogsV1';
import type { MachineServiceNativeRuntimeFactsV1 } from '@happier-dev/protocol/local/services/nativeRuntimeFactsV1';
import { resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { MANAGED_SERVICE_NUMERIC_CONTRACT } from './managedServiceSpecNormalization';
import type { ManagedServiceProcessHealthSnapshot, ProjectBuiltinNativeLifecycle } from './managedProcessSupervisor';
import type { createMachineManagedServices } from './machineManagedServices';
import type { ManagedServiceSemanticEntry } from './managedServicesOwner';

export type InfrastructureServiceTarget = Readonly<{ serverId: string; machineId: string }>;
export type InfrastructureServiceSource = InfrastructureServiceTarget & Readonly<{ sourceId: string }>;

/** Host-only capture of an exact recipe/access declaration and its native events. */
export type InfrastructureServiceDeclaration = Readonly<{
    identity: MachineInfrastructureServiceIdentityV1;
    name: string;
    signal: AbortSignal;
    lifecycle: Pick<ProjectBuiltinNativeLifecycle, 'inspect'> & Required<Pick<ProjectBuiltinNativeLifecycle, 'observe'>>;
    readUnavailableReason?: () => ManagedServiceUnavailableReasonV1 | undefined;
}>;

export type InfrastructureManagedServiceHandle = ManagedServiceHandle & InfrastructureServiceTarget & Readonly<{
    kind: 'infrastructure';
    name: string;
    identity: MachineInfrastructureServiceIdentityV1;
    serviceId: string;
    instanceId: string;
    endpointKind: 'native';
    lifecyclePurpose: 'infrastructure';
    capabilities: Readonly<{ exec: false; start: false; stop: false; restart: false; logs: false; accounting: false }>;
    homeServerIdentityId: string | null;
    isCurrent(): boolean;
    retirementSignal: AbortSignal;
    readHealthSnapshot(): ManagedServiceProcessHealthSnapshot;
    readNativeRuntimeFacts(): MachineServiceNativeRuntimeFactsV1;
    readUnavailableReason?: () => ManagedServiceUnavailableReasonV1 | undefined;
    readLogs?: never;
    watchLogs?: never;
    readAccounting?: never;
}>;

type Entry = Extract<ManagedServiceSemanticEntry, { authority: 'infrastructure' }>;
type MachineOwnerPorts = Parameters<typeof createMachineManagedServices>[0];

function unavailable(): never {
    throw new PluginError({ code: 'plugin_managed_service_unavailable', message: 'Infrastructure observation is unavailable' });
}

export function createInfrastructureManagedServices(input: Omit<MachineOwnerPorts, 'publishServiceRow' | 'retireServiceRow' | 'resolveNativeService'> & Readonly<{
    publishServiceRow(handle: InfrastructureManagedServiceHandle): void;
    retireServiceRow(handle: InfrastructureManagedServiceHandle): void;
}>) {
    const entries = () => [...input.entries.values()].filter((entry): entry is Entry => entry.kind === 'service' && entry.authority === 'infrastructure');
    const listInfrastructureServices = () => entries().flatMap(entry => entry.infrastructure.handle && entry.scope.isOccurrenceCurrent()
        ? [entry.infrastructure.handle] : []);
    const targetMatches = (entry: InfrastructureServiceTarget, target: InfrastructureServiceTarget) =>
        entry.serverId === target.serverId && entry.machineId === target.machineId;
    async function supervise(target: InfrastructureServiceSource, declaration: InfrastructureServiceDeclaration, identity: MachineInfrastructureServiceIdentityV1) {
        const key = JSON.stringify(['infrastructure-service', target.serverId, target.machineId, identity.serviceId]);
        const lifetime = new AbortController();
        const isCurrent = () => !input.isRetired() && !lifetime.signal.aborted && !declaration.signal.aborted;
        const assertCurrent = () => { if (!isCurrent()) unavailable(); };
        if (input.entries.has(key)) return unavailable();
        const entry: Entry = {
            kind: 'service', authority: 'infrastructure', effectiveOwnerKey: key,
            lifecycle: { kind: 'machine', identity: key, retainedAcrossOrdinaryGenerationRetirement: false },
            scope: { signal: lifetime.signal, isOccurrenceCurrent: isCurrent },
            specIdentity: identity.declarationRevision, establishmentAbort: lifetime,
            infrastructure: { ...target, identity, handle: null },
            establishment: Promise.resolve(null as never), establishmentSettled: false, waiterCount: 0,
            terminal: false, processHandle: null, readProcessSnapshot: null,
            establishmentCleanup: null, credentialCleanup: null, retirement: null,
        };
        const native = declaration.lifecycle;
        let facts: MachineServiceNativeRuntimeFactsV1 = { configuration: null, observedAt: null, freshness: 'unavailable' };
        const retain = (observation: Awaited<ReturnType<typeof native.inspect>>) => {
            if (declaration.readUnavailableReason?.()) {
                facts = { configuration: null, observedAt: null, freshness: 'unavailable' };
                return { phase: 'unknown' as const, readiness: 'not_reported' as const, endpoint: null };
            }
            facts = observation.phase === 'unknown'
                ? { configuration: null, observedAt: null, freshness: 'unavailable' }
                : { configuration: null, observedAt: Date.now(), freshness: 'current',
                    ...(observation.healthSince === undefined ? {} : { healthSince: observation.healthSince }) };
            return observation;
        };
        input.entries.set(key, entry);
        const withdraw = () => { void input.retireEntry(entry).catch(() => { /* Retained cleanup remains with the semantic owner. */ }); };
        declaration.signal.addEventListener('abort', withdraw, { once: true });
        lifetime.signal.addEventListener('abort', () => declaration.signal.removeEventListener('abort', withdraw), { once: true });
        entry.establishment = (async () => {
            const homeServerIdentityId = await resolveServerProfileHomeIdentityId(target.serverId);
            assertCurrent();
            const process = await input.supervisorHost().bind({ kind: 'machine', isOccurrenceCurrent: isCurrent }).supervise({
                id: identity.serviceId,
                mode: { kind: 'native', observationOnly: true, releaseObservation: async () => {}, builtinLifecycle: {
                    inspect: async options => retain(await native.inspect(options)),
                    observe: (listener, options) => native.observe(observation => listener(retain(observation)), options),
                    stop: async () => unavailable(),
                } },
                watchdog: { intervalMs: MANAGED_SERVICE_NUMERIC_CONTRACT.healthIntervalMs.defaultValue,
                    missedIntervals: MANAGED_SERVICE_NUMERIC_CONTRACT.consecutiveFailures.defaultValue },
            }, { signal: lifetime.signal, registerEstablishmentCleanup(cleanup, observation) {
                entry.establishmentCleanup = cleanup;
                entry.readProcessSnapshot = observation.snapshot;
                entry.readAcquiredCustody = observation.hasAcquiredCustody;
                return { release() { if (entry.establishmentCleanup === cleanup) entry.establishmentCleanup = null; } };
            } });
            entry.processHandle = process;
            entry.readProcessSnapshot = () => process.snapshot();
            input.observeProcess(entry, process);
            entry.establishmentCleanup = null;
            try { assertCurrent(); } catch (error) { await process.dispose(); entry.processHandle = null; throw error; }
            const wrapped = input.wrapHandle(process, async () => {}, { status: 'detached' }, undefined,
                async () => unavailable(), lifetime.signal, () => { entry.terminal = true; }, () => {
                    lifetime.abort('Infrastructure observation detached'); input.removeEntry(entry);
                }, false, true);
            const handle = Object.freeze<InfrastructureManagedServiceHandle>({
                ...wrapped, serverId: target.serverId, machineId: target.machineId, identity, homeServerIdentityId,
                kind: 'infrastructure', lifecyclePurpose: 'infrastructure', endpointKind: 'native',
                name: declaration.name, serviceId: identity.serviceId, instanceId: process.snapshot().instanceId,
                isCurrent, retirementSignal: lifetime.signal, readHealthSnapshot: () => process.snapshot(), readNativeRuntimeFacts: () => facts,
                ...(declaration.readUnavailableReason ? { readUnavailableReason: declaration.readUnavailableReason } : {}),
                capabilities: { exec: false, start: false, stop: false, restart: false, logs: false, accounting: false },
                async stop() { return unavailable(); },
                async dispose() { lifetime.abort('Infrastructure observation detached'); await wrapped.dispose(); },
            });
            entry.infrastructure.handle = handle;
            lifetime.signal.addEventListener('abort', () => input.retireServiceRow(handle), { once: true });
            input.publishServiceRow(handle);
            entry.processHandle = null;
            return handle;
        })().finally(() => { entry.establishmentSettled = true; input.notifyActivity(); }).catch(error => {
            entry.terminal = true;
            declaration.signal.removeEventListener('abort', withdraw);
            if (!entry.processHandle && !entry.establishmentCleanup) input.removeEntry(entry);
            throw error;
        });
        input.notifyActivity();
        await input.waitForEstablishment(entry);
    }
    async function reconcileInfrastructureServices(target: InfrastructureServiceSource, declarations: readonly InfrastructureServiceDeclaration[]) {
        if (input.isRetired() || input.supervisorHost().custodyOwner !== 'daemon') return;
        const retained = new Map(declarations.map(declaration => {
            const identity = MachineInfrastructureServiceIdentityV1Schema.parse(declaration.identity);
            if (identity.machineId !== target.machineId) unavailable();
            return [identity.serviceId, { declaration, identity }] as const;
        }));
        for (const entry of entries()) {
            if (!targetMatches(entry.infrastructure, target) || entry.infrastructure.sourceId !== target.sourceId) continue;
            const current = retained.get(entry.infrastructure.identity.serviceId);
            if (!entry.terminal && entry.scope.isOccurrenceCurrent() && current && !current.declaration.signal.aborted
                && current.identity.declarationRevision === entry.specIdentity) {
                retained.delete(current.identity.serviceId);
                await input.waitForEstablishment(entry);
            } else await input.retireEntry(entry);
        }
        await Promise.all([...retained.values()].filter(({ declaration }) => !declaration.signal.aborted)
            .map(({ declaration, identity }) => supervise(target, declaration, identity)));
    }
    return { listInfrastructureServices, reconcileInfrastructureServices };
}

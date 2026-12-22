import { randomUUID } from 'node:crypto';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { MachineServiceWatchInputV1, MachineServiceWatchMutationResultV1, MachineServiceWatchResultV1,
    MachineServicesDiscoveryResultV1 } from '@happier-dev/protocol/actions/specs/machine/services';
import type { MachineMetadataFieldPortV1 } from '@happier-dev/protocol/machines/machineMetadataFieldV1';
import { getMachineServiceWatchesV1, machineServiceNativeIdentityKeyV1, MachineServiceWatchV1Schema,
    mutateMachineServiceWatchesV1, type MachineServiceWatchV1, type MachineServiceWatchesV1 } from '@happier-dev/protocol/machines/machineServiceWatchesV1';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { machineServiceAdmissionFailure } from './machineServiceFailure';

const unavailable = (reason: 'unavailable' | 'denied' | 'cancelled' = 'unavailable'): MachineServiceWatchMutationResultV1 => ({ kind: 'unavailable', reason });

function nativeInstance(candidateId: string) {
    let identity: unknown;
    try { identity = JSON.parse(candidateId); } catch { return null; }
    if (!Array.isArray(identity) || identity.length !== 3) return null;
    const adapter = MachineServiceWatchV1Schema.shape.adapter.safeParse({ pluginId: identity[0], localId: identity[1] });
    const nativeResourceId = MachineServiceWatchV1Schema.shape.nativeResourceId.safeParse(identity[2]);
    if (!adapter.success || !nativeResourceId.success) return null;
    const instance = { adapter: adapter.data, nativeResourceId: nativeResourceId.data };
    return machineServiceNativeIdentityKeyV1(instance) === candidateId ? instance : null;
}

/** Singular callers and reviewed selections share discovery, revision checks and the field-CAS writer. */
export async function watchMachineServices(input: Readonly<{
    selection: MachineServiceWatchInputV1;
    target: Readonly<{ serverId: string; machineId: string }>;
    registry: ResolvedExecutablePluginRuntimeRegistry;
    port: MachineMetadataFieldPortV1 | null;
    signal?: AbortSignal;
    revision(value: MachineServiceWatchV1 | MachineServiceWatchesV1): string;
    discover(adapters: readonly PluginContributionIdentityV1[]): Promise<Extract<MachineServicesDiscoveryResultV1, { kind: 'snapshot' }>>;
}>): Promise<MachineServiceWatchResultV1 | ActionExecuteFailure> {
    const choices = 'selection' in input.selection ? input.selection.selection : [input.selection];
    const instances = choices.map(choice => nativeInstance(choice.candidateId));
    const adapters = new Map<string, PluginContributionIdentityV1>();
    for (const instance of instances) if (instance) adapters.set(JSON.stringify(instance.adapter), instance.adapter);
    const discovered = await input.discover([...adapters.values()]);
    const candidates = new Map(discovered.candidates.map(candidate => [candidate.candidateId, candidate]));
    const preliminary = choices.map((choice, index): MachineServiceWatchMutationResultV1 | null => {
        const candidate = candidates.get(choice.candidateId);
        if (!instances[index] || !candidate) return unavailable();
        return candidate.revision !== choice.expectedRevision ? { kind: 'conflict', revision: candidate.revision } : null;
    });
    const finish = (outcomes: Array<{ candidateId: string; result: MachineServiceWatchMutationResultV1 }>): MachineServiceWatchResultV1 =>
        'selection' in input.selection ? { kind: 'selection', outcomes } : outcomes[0]!.result;
    if (preliminary.every(result => result !== null)) return finish(choices.map((choice, index) => ({
        candidateId: choice.candidateId, result: preliminary[index]!,
    })));
    if (!input.port) return machineServiceAdmissionFailure('service.metadata.port');
    const current = await getMachineServiceWatchesV1(input.port);
    if (current.status !== 'ready') return machineServiceAdmissionFailure('service.metadata.read');
    const existing = new Map(current.policy.watches.map(watch => [machineServiceNativeIdentityKeyV1(watch), watch]));
    const additions = new Map<string, MachineServiceWatchV1>();
    const outcomes = choices.map((choice, index): { candidateId: string; result: MachineServiceWatchMutationResultV1 } => {
        const instance = instances[index];
        const candidate = candidates.get(choice.candidateId);
        const outcome = (result: MachineServiceWatchMutationResultV1) => ({ candidateId: choice.candidateId, result });
        const refused = preliminary[index];
        if (refused) return outcome(refused);
        if (!instance || !candidate) throw new Error('An admitted watch selection has a native candidate');
        const incumbent = input.registry.projectManagedServices.resolveNativeService(instance, input.target);
        if (incumbent && incumbent.authority !== 'machine') return outcome(unavailable('denied'));
        const previous = existing.get(choice.candidateId);
        if (previous) return outcome({ kind: 'unchanged', revision: input.revision(previous), watch: previous });
        if (incumbent) return outcome(unavailable('denied'));
        const pending = additions.get(choice.candidateId);
        const watch = pending ?? MachineServiceWatchV1Schema.parse({ v: 1, watchId: randomUUID(), name: candidate.name,
            ...instance, lifecyclePurpose: input.selection.lifecyclePurpose });
        additions.set(choice.candidateId, watch);
        return outcome({ kind: pending ? 'unchanged' : 'applied', revision: input.revision(watch), watch });
    });
    if (additions.size) {
        const mutation = await mutateMachineServiceWatchesV1({ expectedMetadataVersion: current.metadataVersion,
            expectedWatches: current.policy, watches: { v: 1, watches: [...current.policy.watches, ...additions.values()] } },
        input.port, input.signal ? { signal: input.signal } : undefined);
        if (!('policy' in mutation) && mutation.status !== 'cancelled') return machineServiceAdmissionFailure('service.metadata.write');
        const actual = 'policy' in mutation ? new Map(mutation.policy.watches.map(watch => [machineServiceNativeIdentityKeyV1(watch), watch])) : null;
        for (const outcome of outcomes) {
            if (!additions.has(outcome.candidateId) || !('watch' in outcome.result)) continue;
            if (!('policy' in mutation)) { outcome.result = unavailable('cancelled'); continue; }
            const watch = actual?.get(outcome.candidateId);
            outcome.result = { kind: mutation.status === 'conflict' ? 'conflict' : mutation.status === 'unchanged' ? 'unchanged' : outcome.result.kind,
                revision: input.revision(watch ?? mutation.policy), ...(watch ? { watch } : {}) };
        }
    }
    return finish(outcomes);
}

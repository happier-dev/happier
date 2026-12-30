import type { ManagedMachineFullV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { MACHINE_PROVISIONER_SIZE_DIMENSIONS_V1, MachineProvisionerResizeResultV1Schema, managedMachineResizeRequiresRestartV1,
    readMachineProvisionerResizeCapabilityV1, readMachineProvisionerResizeRequirementsV1,
    type MachineProvisionerSizeV1, type MachineProvisionerContributionV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { ManagedResizeOutputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ProviderObservationV1Schema, type ProviderObservationV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { retainPendingEnrollmentPolicy, type ManagedNativeInvocation, type ManagedNativeInvocationIO } from './reconcile.js';
import { executeManagedMachinePowerIntent } from './power.js';

type ResizeOutput = ReturnType<typeof ManagedResizeOutputV1Schema.parse>;
type NativeResizeOutput = Exclude<ResizeOutput, { presetContent: unknown }>;
type NativeResizeExecution = NativeResizeOutput & Pick<Awaited<ReturnType<typeof executeManagedMachinePowerIntent>>, 'guestStartupError'>;

/** Finite admitted resize: the approved size is immutable and native observation settles it. */
export async function executeManagedMachineResize(input: Readonly<{
    machine: ManagedMachineFullV1; size: MachineProvisionerSizeV1; provisioner: Pick<MachineProvisionerContributionV1, 'actions' | 'resize'>; invoke: ManagedNativeInvocation;
    io?: ManagedNativeInvocationIO;
    guestStartup?: Parameters<typeof executeManagedMachinePowerIntent>[0]['guestStartup'];
    waitForObservation?(): Promise<unknown>;
}>): Promise<NativeResizeExecution> {
    const { machine, invoke, io } = input;
    if (!input.provisioner.actions.resize) {
        const dimension = MACHINE_PROVISIONER_SIZE_DIMENSIONS_V1.find(key => input.size[key] !== undefined)!;
        const capability = readMachineProvisionerResizeCapabilityV1(input.provisioner, dimension);
        return { result: { kind: 'unsupported', dimension, code: capability.kind === 'unsupported' ? capability.code : 'resize_unsupported' } };
    }
    if (!machine.resource) return { result: { kind: 'refused', code: 'resource_mismatch' } };
    const resource = machine.resource.value;
    const inspect = async () => retainPendingEnrollmentPolicy(machine, ProviderObservationV1Schema.parse(await invoke('inspect', { resource }, io)));
    let observation: ProviderObservationV1 | undefined;
    const power = async (intent: 'start' | 'stop' | 'suspend') => {
        const effect = await executeManagedMachinePowerIntent({ machine: { ...machine, desired: intent }, invoke, io,
            guestStartup: input.guestStartup, waitForObservation: input.waitForObservation });
        observation = effect.observation;
        const { guestStartupError } = effect;
        if (guestStartupError) return { result: { kind: 'unknown' as const, code: guestStartupError.code }, guestStartupError };
        const result = effect.result.kind !== 'confirmed' ? effect.result
            : effect.observation?.availability !== 'present' || effect.observation.power !== (intent === 'start' ? 'running' : intent === 'stop' ? 'stopped' : 'suspended')
                ? { kind: 'unknown' as const, code: 'native_intent_unconfirmed' } : effect.result;
        return { result };
    };
    const before = managedMachineResizeRequiresRestartV1(input.provisioner, input.size) ? await inspect() : undefined;
    if (before && (before.availability !== 'present' || before.storage === 'lost'
        || before.power !== 'running' && before.power !== 'stopped' && before.power !== 'suspended')) {
        return { result: { kind: 'refused', code: 'provider_unavailable' }, observation: before };
    }
    if (before?.size) {
        const requirement = readMachineProvisionerResizeRequirementsV1(input.provisioner, input.size, before.size);
        if (requirement.kind === 'unsupported') return { result: requirement, observation: before };
    }
    if (before && before.power !== 'stopped') {
        const { result: stopped } = await power('stop');
        if (stopped.kind !== 'confirmed') return { result: stopped, ...(observation ? { observation } : {}) };
    }
    io?.signal?.throwIfAborted();
    let result: ReturnType<typeof MachineProvisionerResizeResultV1Schema.parse>;
    try {
        result = MachineProvisionerResizeResultV1Schema.parse(await invoke('resize', { resource, size: input.size }, io));
    } catch (error) {
        if (!io?.signal?.aborted && before && (before.power === 'running' || before.power === 'suspended')) {
            try {
                await power('start');
                if (before.power === 'suspended') await power('suspend');
            } catch { /* Preserve the native resize failure; the guest remains recoverable through ordinary power controls. */ }
        }
        throw error;
    }
    // Restore only a guest this operation stopped; stopped guests stay stopped.
    if (before && (before.power === 'running' || before.power === 'suspended')) {
        try {
            const { result: started, guestStartupError } = await power('start');
            if (result.kind !== 'refused' && result.kind !== 'unsupported' && started.kind !== 'confirmed') {
                return { result: started, ...(observation ? { observation } : {}), ...(guestStartupError ? { guestStartupError } : {}) };
            }
            if (started.kind === 'confirmed' && before.power === 'suspended') {
                const { result: restored } = await power('suspend');
                if (result.kind !== 'refused' && result.kind !== 'unsupported' && restored.kind !== 'confirmed') {
                    return { result: restored, ...(observation ? { observation } : {}) };
                }
            }
        } catch (error) {
            if (result.kind !== 'refused' && result.kind !== 'unsupported') throw error;
        }
    }
    if (result.kind === 'refused' || result.kind === 'unsupported') return { result, ...(observation ? { observation } : {}) };
    const confirmsSize = (candidate: ProviderObservationV1) => candidate.availability === 'present' && candidate.storage !== 'lost'
        && MACHINE_PROVISIONER_SIZE_DIMENSIONS_V1.every(dimension => input.size[dimension] === undefined || candidate.size?.[dimension] === input.size[dimension]);
    if (observation && confirmsSize(observation)) return { result: { kind: 'confirmed' }, observation };
    observation = await inspect();
    const confirmed = confirmsSize(observation);
    return { result: confirmed ? { kind: 'confirmed' } : { kind: 'unknown', code: result.kind === 'unknown' ? result.code ?? 'resize_unconfirmed' : 'resize_unconfirmed',
        ...(result.kind === 'unknown' && result.nativeCause ? { nativeCause: result.nativeCause } : {}) }, observation };
}

/** Bind the native result to its admitted request, then acknowledge it through the host's Home transport. */
export async function settleManagedMachineResize(input: Parameters<typeof executeManagedMachineResize>[0] & Readonly<{
    requestId: string;
    report(body: Readonly<{ homeId: string; managedId: string; requestId: string }> & NativeResizeOutput): Promise<ResizeOutput>;
    onReportFailure?(error: unknown): void;
}>): Promise<ResizeOutput> {
    const { machine } = input;
    const { guestStartupError, ...outcome } = await executeManagedMachineResize(input);
    let reported: ResizeOutput;
    try {
        reported = await input.report({ homeId: machine.homeId, managedId: machine.id, requestId: input.requestId, ...outcome });
    } catch (error) {
        if (!guestStartupError && outcome.result.kind !== 'unsupported') throw error;
        input.onReportFailure?.(error);
        if (guestStartupError) throw guestStartupError;
        return outcome;
    }
    if (guestStartupError) throw guestStartupError;
    return ManagedResizeOutputV1Schema.parse(reported);
}

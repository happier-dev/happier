import { buildSubmittedManagedIntentCorrelation, prepareManagedMachineDeleteIntent, settleManagedMachineDeleteIntent, withManagedControlConnections, ManagedMachineControllerError } from '@happier-dev/cli-common/machines/managed';
import { ManagedAdmissionOutputV1Schema, ManagedControlAdmissionInputV1Schema, ManagedControllerCurrentnessV1Schema,
    ManagedControllerMachineOutputV1Schema, ManagedControllerSubmitOutputV1Schema,
    type ManagedMachineActionInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ManagedIntentResultSchema } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import { isManagedHomeOwnedControlV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { MANAGED_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readCurrentAccountPluginExecutionSelection } from '@/plugins/runtime/accountPluginActivationSource';
import { logger } from '@/ui/logger';
import { createCliManagedAccountNativeInvocation, resolveCliManagedAccountProvisioner, resolveManagedControlConnections } from './accountNative';
import type { executeCliManagedAccountPower } from './accountPower';
import { createManagedPresetHydrator, openManagedPresetCarrier } from './presetHydration';
import { retireManagedMachineProviderState } from './retireManagedMachineProviderState';
import { readManagedDeleteTailnetWarning } from './deleteGuestTailnet';

/** Account deletion consumes the retained control admission and reports the native cleanup owner's result. */
export async function executeCliManagedAccountDelete(input: Omit<Parameters<typeof executeCliManagedAccountPower>[0], 'body'> & Readonly<{
    body: ManagedMachineActionInputV1<'machines.managed.delete'>;
}>) {
    const requestId = input.context.actionRequestId;
    if (!requestId) throw new ManagedMachineControllerError('admission_unavailable');
    const admitted = await input.post('admit-control', ManagedControlAdmissionInputV1Schema.parse({
        action: 'machines.managed.delete', input: input.body, requestId }), ManagedAdmissionOutputV1Schema);
    const accepted = async (machine: typeof admitted.machine, warning?: Awaited<ReturnType<typeof readManagedDeleteTailnetWarning>>) => {
        await retireManagedMachineProviderState(machine, input);
        const result = ManagedIntentResultSchema.parse({ kind: 'accepted', managedId: machine.id, intentRevision: machine.intentRevision,
            ...(input.context.operationAcceptance ? { operation: { operationId: input.context.operationAcceptance.operationId } } : {}),
        });
        return { ...result, ...(warning ? { warning } : {}) };
    };
    // Home's hosted worker performs a funded row's cleanup.
    if (admitted.machine.desiredWhen !== 'now' || admitted.machine.allocation === 'confirmed-absent'
        || isManagedHomeOwnedControlV1(admitted.machine, MANAGED_DELETE_ACTION_ID_V1, input.body)) return accepted(admitted.machine);
    const hydrator = createManagedPresetHydrator(input);
    let { machine } = await openManagedPresetCarrier(admitted, hydrator, input.signal);
    if (!input.context.hostReviewedChild) throw new ManagedMachineControllerError('admission_unavailable');
    if (machine.controller) throw new ManagedMachineControllerError('controller_unavailable');
    let selected: Awaited<ReturnType<typeof readCurrentAccountPluginExecutionSelection>> | undefined;
    if (!machine.reviewedFacts?.provisioner) {
        selected = await readCurrentAccountPluginExecutionSelection({ pluginId: machine.launch.provider.pluginId,
            credentials: input.credentials, serverUrl: input.serverUrl, signal: input.signal });
        if (selected.kind !== 'available') throw new ManagedMachineControllerError(selected.code);
    }
    const provisioner = machine.reviewedFacts?.provisioner
        ?? (selected?.kind === 'available' ? resolveCliManagedAccountProvisioner(machine, selected) : undefined);
    if (!provisioner) throw new ManagedMachineControllerError('provider_unavailable');
    const correlation = (current = machine) => ManagedControllerCurrentnessV1Schema.parse({ homeId: current.homeId, managedId: current.id,
        expectedIntentRevision: current.intentRevision, requestId });
    const invoke = withManagedControlConnections(async (role, body, io) => {
        selected ??= await readCurrentAccountPluginExecutionSelection({ pluginId: machine.launch.provider.pluginId,
            credentials: input.credentials, serverUrl: input.serverUrl, signal: input.signal });
        if (selected.kind !== 'available') throw new ManagedMachineControllerError(selected.code);
        const native = createCliManagedAccountNativeInvocation({ machine, provisioner, selected,
            context: input.context, signal: input.signal, requestId });
        return native(role, body, io);
    }, () => machine, resolveManagedControlConnections(machine, input));
    machine = await prepareManagedMachineDeleteIntent({ machine, requestId, provisioner, invoke, signal: input.signal,
        home: { correlation, row: async (path, body, signal) => {
            const request = await hydrator.prepareControllerReport(path, body, signal ?? undefined);
            return hydrator.normalize((await input.post(path, request, ManagedControllerMachineOutputV1Schema, signal)).machine);
        } } });
    if (machine.allocation === 'confirmed-absent') return accepted(machine);
    const submitted = await input.post('submit-intent', correlation(), ManagedControllerSubmitOutputV1Schema);
    machine = hydrator.normalize(submitted.machine);
    const outstanding = machine.submittedNativeEffect;
    if (!submitted.submitted && outstanding?.intent !== 'delete') throw new ManagedMachineControllerError('native_intent_unconfirmed');
    const retainedCorrelation = outstanding ? buildSubmittedManagedIntentCorrelation(machine, outstanding) : correlation();
    const warning = submitted.submitted && machine.enrolledMachineId
        ? await readManagedDeleteTailnetWarning(machine.enrolledMachineId, input) : undefined;
    machine = await settleManagedMachineDeleteIntent({ machine, invoke, io: { signal: input.signal },
        report: async deletion => {
            const body = await hydrator.prepareControllerReport('report-intent', { ...retainedCorrelation, ...deletion });
            return machine = hydrator.normalize((await input.post('report-intent', body,
                ManagedControllerMachineOutputV1Schema, null)).machine);
        },
        onNativeFailureReportError: error => logger.warn('[MANAGED MACHINE] Native cleanup report failed',
            projectActionFailureCauseV1(error, 'machines.managed.delete')),
    });
    return accepted(machine, warning);
}

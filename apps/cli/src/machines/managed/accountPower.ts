import { createManagedNativeObservationWait, executeManagedMachinePowerIntent,
    assertManagedPowerIntentConfirmed, ManagedMachineControllerError, settleManagedNativeIntent } from '@happier-dev/cli-common/machines/managed';
import { ManagedAdmissionOutputV1Schema, ManagedControlAdmissionInputV1Schema, ManagedControllerCurrentnessV1Schema,
    ManagedControllerMachineOutputV1Schema, ManagedControllerSubmitOutputV1Schema,
    type ManagedMachineActionInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { isManagedHomeOwnedControlV1, type ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { MANAGED_POWER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { ManagedIntentResultSchema } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { readCurrentAccountPluginExecutionSelection } from '@/plugins/runtime/accountPluginActivationSource';
import type { StoredCredentials } from '@/persistence';
import { createCliManagedAccountNativeInvocation, resolveCliManagedAccountProvisioner } from './accountNative';
import { resolveManagedCliReleaseChannelSync } from '@happier-dev/cli-common/firstPartyRuntime';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { logger } from '@/ui/logger';
import { createManagedPresetHydrator, openManagedPresetCarrier } from './presetHydration';

/** Foreground Account execution consumes Home admission, not an invented controller identity. */
export async function executeCliManagedAccountPower(input: Readonly<{
    body: ManagedMachineActionInputV1<'machines.managed.power.set'>;
    context: ActionExecutorContext;
    credentials: StoredCredentials;
    serverUrl: string;
    signal?: AbortSignal;
    readMachine?(managedId: string): Promise<ManagedMachineV1 | null>;
    post<T>(path: string, body: unknown, schema: Readonly<{ parse(value: unknown): T }>, signal?: AbortSignal | null): Promise<T>;
}>) {
    const port = input.context.hostReviewedChild;
    const requestId = input.context.actionRequestId;
    if (!requestId) throw new ManagedMachineControllerError('admission_unavailable');
    if (input.body.when === 'now' && !port) {
        const machine = input.body.intent === 'stop' ? await input.readMachine?.(input.body.managedId) : null;
        if (!machine || !isManagedHomeOwnedControlV1(machine, MANAGED_POWER_SET_ACTION_ID_V1, input.body)) throw new ManagedMachineControllerError('admission_unavailable');
    }
    const request = ManagedControlAdmissionInputV1Schema.parse({ action: 'machines.managed.power.set', input: input.body, requestId });
    const rawAdmission = await input.post('admit-control', request, ManagedAdmissionOutputV1Schema);
    // Home retains the deferred intent; the existing controller/guest drain
    // reconciler submits its native effect when activity has settled.
    if (input.body.when === 'after-idle' || isManagedHomeOwnedControlV1(rawAdmission.machine, MANAGED_POWER_SET_ACTION_ID_V1, input.body)) return ManagedIntentResultSchema.parse({
        kind: 'accepted', managedId: rawAdmission.machine.id, intentRevision: rawAdmission.machine.intentRevision,
        ...(input.context.operationAcceptance ? { operation: { operationId: input.context.operationAcceptance.operationId } } : {}),
    });
    const hydrator = createManagedPresetHydrator(input);
    const admitted = await openManagedPresetCarrier(rawAdmission, hydrator, input.signal);
    let machine = admitted.machine;
    if (machine.controller) throw new ManagedMachineControllerError('controller_unavailable');
    if (machine.desiredWhen !== 'now') throw new ManagedMachineControllerError('native_intent_unconfirmed');
    // Capture this finite operation's declaration once; provider dispatch still
    // owns native placement and materialization at its ordinary boundary.
    const selected = await readCurrentAccountPluginExecutionSelection({ pluginId: machine.launch.provider.pluginId,
        credentials: input.credentials, serverUrl: input.serverUrl, signal: input.signal });
    if (selected.kind !== 'available') throw new ManagedMachineControllerError(selected.code);
    const provisioner = resolveCliManagedAccountProvisioner(machine, selected);
    const correlation = ManagedControllerCurrentnessV1Schema.parse({ homeId: machine.homeId, managedId: machine.id,
        expectedIntentRevision: machine.intentRevision, requestId });
    const submitted = await input.post('submit-intent', correlation, ManagedControllerSubmitOutputV1Schema);
    machine = hydrator.normalize(submitted.machine);
    if (!submitted.submitted) throw new ManagedMachineControllerError('native_intent_unconfirmed');
    const invoke = createCliManagedAccountNativeInvocation({ machine, provisioner, selected,
        context: input.context, signal: input.signal, requestId });
    const power = await settleManagedNativeIntent({
        invoke: () => executeManagedMachinePowerIntent({ machine, invoke, io: { signal: input.signal },
            guestStartup: { transport: provisioner.bootstrapTransport,
                channel: resolveManagedCliReleaseChannelSync({ argv: process.argv, invokedPath: process.argv[1], processEnv: process.env }).label },
            waitForObservation: createManagedNativeObservationWait(input.signal) }),
        report: async outcome => await input.post('report-intent',
            await hydrator.prepareControllerReport('report-intent', { ...correlation, ...outcome }, input.signal),
            ManagedControllerMachineOutputV1Schema, null),
        onReportFailure: reportError => logger.warn('[MANAGED MACHINE] Native outcome report failed',
            projectActionFailureCauseV1(reportError, 'machines.managed.power.set')),
    });
    assertManagedPowerIntentConfirmed(machine, power);
    const operationId = input.context.operationAcceptance?.operationId;
    return ManagedIntentResultSchema.parse({ kind: 'accepted', managedId: machine.id, intentRevision: machine.intentRevision,
        ...(operationId ? { operation: { operationId } } : {}) });
}

import { inspectManagedMachine, ManagedMachineControllerError,
    type ManagedNativeInvocation } from '@happier-dev/cli-common/machines/managed';
import { ManagedControllerContextOutputV1Schema, ManagedControllerMachineOutputV1Schema }
    from '@happier-dev/protocol/machines/managed/actionsV1';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import type { StoredCredentials } from '@/persistence';
import { readCurrentAccountPluginExecutionSelection } from '@/plugins/runtime/accountPluginActivationSource';
import { createCliManagedAccountNativeInvocation, resolveCliManagedAccountProvisioner } from './accountNative';
import { publishSettledManagedNativeOperation } from './managedIntentReconciler';
import { createManagedPresetHydrator, openManagedPresetCarrier } from './presetHydration';
import { retireManagedMachineProviderState } from './retireManagedMachineProviderState';

type ManagedAccountTransport = Readonly<{
    context: ActionExecutorContext;
    credentials: StoredCredentials;
    serverUrl: string;
    signal?: AbortSignal;
    post<T>(path: string, body: unknown, schema: Readonly<{ parse(value: unknown): T }>, signal?: AbortSignal | null): Promise<T>;
}>;

export async function openCliManagedAccountControllerContext(input: ManagedAccountTransport,
    target: Readonly<{ homeId: string; managedId: string; expectedIntentRevision: number }>) {
    const hydrator = createManagedPresetHydrator(input);
    const retained = await openManagedPresetCarrier(await input.post('context', target, ManagedControllerContextOutputV1Schema), hydrator, input.signal);
    return {
        retained, hydrator,
        home: {
            correlation: (row: typeof retained.machine) => ({ homeId: row.homeId, managedId: row.id, expectedIntentRevision: row.intentRevision,
                requestId: retained.requestId, ...(row.controller ? { controller: row.controller } : {}) }),
            projectEnrollmentCorrelation: hydrator.projectEnrollmentCorrelation,
            row: async (path: string, body: unknown, signal: AbortSignal | null | undefined = input.signal) => {
                const request = path === 'report' || path === 'report-intent'
                    ? await hydrator.prepareControllerReport(path, body, signal ?? undefined) : body;
                return hydrator.normalize((await input.post(path, request, ManagedControllerMachineOutputV1Schema, signal)).machine);
            },
        },
    };
}

/** Foreground Check observes Home's retained correlation through the shared recipe. */
export async function executeCliManagedAccountInspect(input: ManagedAccountTransport & Readonly<{ machine: ManagedMachineV1 }>) {
    const { retained, hydrator, home } = await openCliManagedAccountControllerContext(input, {
        homeId: input.machine.homeId, managedId: input.machine.id, expectedIntentRevision: input.machine.intentRevision,
    });
    const machine = retained.machine;
    let selected: Awaited<ReturnType<typeof readCurrentAccountPluginExecutionSelection>> | undefined;
    let provisioner = machine.reviewedFacts?.provisioner;
    let native: ManagedNativeInvocation | undefined;
    const observed = await inspectManagedMachine({ machine, requestId: retained.requestId,
        provisioner, signal: input.signal,
        resolveProvisioner: async () => {
            selected = await readCurrentAccountPluginExecutionSelection({ pluginId: machine.launch.provider.pluginId,
                credentials: input.credentials, serverUrl: input.serverUrl, signal: input.signal });
            if (selected.kind !== 'available') throw new ManagedMachineControllerError(selected.code);
            return provisioner = resolveCliManagedAccountProvisioner(machine, selected);
        },
        home,
        invoke: async (role, body, io) => {
            if (!native) {
                if (!provisioner) throw new ManagedMachineControllerError('provider_unavailable');
                selected ??= await readCurrentAccountPluginExecutionSelection({ pluginId: machine.launch.provider.pluginId,
                    credentials: input.credentials, serverUrl: input.serverUrl, signal: input.signal });
                if (selected.kind !== 'available') throw new ManagedMachineControllerError(selected.code);
                native = createCliManagedAccountNativeInvocation({ ...input, machine, provisioner, selected, requestId: retained.requestId });
            }
            return await native(role, body, io);
        },
    });
    if (machine.submittedNativeEffect?.intent === 'delete') await retireManagedMachineProviderState(observed, input);
    if (machine.submittedNativeEffect) publishSettledManagedNativeOperation(input.context, machine, observed, machine.submittedNativeEffect);
    return { machine: hydrator.structural(observed) };
}

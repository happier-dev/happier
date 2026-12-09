import type { JsonValue } from '@happier-dev/protocol';
import {
    ManagedMachineFullV1Schema,
    type ManagedMachineFullV1,
} from '@happier-dev/protocol/machines/managed/managedMachineV1';
import {
    ManagedControllerReportV1Schema,
    projectManagedEnrollmentCorrelationV1,
} from '@happier-dev/protocol/machines/managed/actionsV1';
import type { MachineProvisionerContributionV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import type { AcquireResultV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import {
    reconcileManagedMachine,
    type ManagedBootstrapRegistration,
    type ManagedNativeInvocation,
    type ManagedReconciliationEnrollment,
} from '@happier-dev/cli-common/machines/managed/reconcile';
import { createManagedNativeObservationWait } from '@happier-dev/cli-common/machines/managed/nativeObservationWait';

export type HostedManagedReconciliationEnrollResult = Readonly<{
    machine: ManagedMachineFullV1;
    installationPublicKey: Uint8Array;
    metadata?: Readonly<Record<string, unknown>>;
}>;

/**
 * Reconciles a hosted preset `ManagedMachine` through the shared
 * `reconcileManagedMachine` lifecycle and `ManagedReconciliationTransport.enroll`
 * for both native and SSH carriers. Any scoped `ManagedBootstrapRegistration`
 * is delivered exclusively to `enroll` and never placed into Home reports or
 * diagnostics.
 */
export async function reconcileHostedManagedMachine(input: Readonly<{
    machine: ManagedMachineFullV1;
    requestId: string;
    provisioner: MachineProvisionerContributionV1;
    signal: AbortSignal;
    bootstrapRegistration?: ManagedBootstrapRegistration;
    invoke: ManagedNativeInvocation;
    submit?: (machine: ManagedMachineFullV1) => Promise<Readonly<{ submitted: boolean; machine: ManagedMachineFullV1 }>>;
    reportAcquireFact?: (
        machine: ManagedMachineFullV1,
        result: Extract<AcquireResultV1, { kind: 'bound' | 'pending' }>,
    ) => Promise<ManagedMachineFullV1>;
    reportRow?: (path: string, body: unknown, signal?: AbortSignal | null) => Promise<ManagedMachineFullV1>;
    readCredential?: (machine: ManagedMachineFullV1, revision?: number) => Promise<Readonly<{
        publicKey?: string;
        guestHostPublicKey?: string;
        revision?: number;
    }>>;
    enroll: (
        enrollment: ManagedReconciliationEnrollment,
        registration?: ManagedBootstrapRegistration,
    ) => Promise<HostedManagedReconciliationEnrollResult>;
}>): Promise<HostedManagedReconciliationEnrollResult> {
    let retained = input.machine;
    let enrollmentResult: HostedManagedReconciliationEnrollResult | undefined;
    const waitForObservation = createManagedNativeObservationWait(input.signal);
    const machine = await reconcileManagedMachine({
        machine: retained,
        action: 'machines.managed.acquire',
        requestId: input.requestId,
        signal: input.signal,
        provisioner: input.provisioner,
        bootstrapRegistration: input.bootstrapRegistration,
        waitForObservation,
        home: {
            correlation: row => ({
                homeId: row.homeId,
                managedId: row.id,
                expectedIntentRevision: row.intentRevision,
                requestId: input.requestId,
            }),
            projectEnrollmentCorrelation: projectManagedEnrollmentCorrelationV1,
            row: async (path, body, signal) => {
                if (input.reportRow) {
                    retained = await input.reportRow(path, body, signal);
                    return retained;
                }
                if (path === 'report') {
                    const report = ManagedControllerReportV1Schema.parse(body);
                    retained = ManagedMachineFullV1Schema.parse({
                        ...retained,
                        ...(report.observation ? { observation: report.observation } : {}),
                        ...(report.bootstrapInstalled ? { bootstrapInstalled: true } : {}),
                    });
                }
                return retained;
            },
            ...(input.submit ? { submit: async row => {
                const outcome = await input.submit!(row);
                retained = outcome.machine;
                return outcome;
            } } : {}),
            ...(input.reportAcquireFact ? {
                reportIssuedAcquireFact: async (row, result) => {
                    retained = await input.reportAcquireFact!(row, result);
                    return retained;
                },
                preparePendingAcquireBoundReport: async () => async result => {
                    retained = await input.reportAcquireFact!(retained, result);
                    return retained;
                },
            } : {
                preparePendingAcquireBoundReport: async () => async result => {
                    retained = ManagedMachineFullV1Schema.parse({
                        ...retained,
                        allocation: 'bound',
                        resource: result.resource,
                    });
                    return retained;
                },
            }),
        },
        createNative: () => ({
            ...(input.provisioner.bootstrapTransport ? {} : { bootstrapCredentialKind: 'ssh' as const }),
            prepareRoles: async () => {},
            invoke: async (role, body, io): Promise<JsonValue | null> => {
                return await input.invoke(role, body, { ...io, signal: io?.signal ?? input.signal });
            },
        }),
        bootstrap: {
            preflight: async () => {},
            readCredential: input.readCredential ?? (async () => ({})),
            enroll: async (enrollment, registration) => {
                const enrolled = await input.enroll(enrollment, registration);
                enrollmentResult = enrolled;
                retained = enrolled.machine;
                return enrolled.machine;
            },
        },
    });
    if (!enrollmentResult) {
        throw new Error('Hosted reconciliation settled without enrollment result');
    }
    return {
        ...enrollmentResult,
        machine,
    };
}

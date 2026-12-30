import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/homeConnectionDescriptorV1';
import { resolveDescriptorApplicationOrigin } from '@happier-dev/cli-common/homeEnrollment';
import { createEnrollMachineFlowExecutorFromHappierJsonExecutor } from '@happier-dev/cli-common/systemTasks';
import { resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
import { ManagedMachineNativeRefusal } from '@happier-dev/cli-common/machines/managed/controllerErrors';
import type { ManagedEnrollmentCorrelationV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { ManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';

import { readServerGuestCliIdentity } from '@/app/runtime/serverRelease';
import { BROKER_SSH_CUSTODY_UNVERIFIED } from '@/app/workers/hostedServerSshKeys';

import { deriveBrokerSshKey } from './privateBrokerSshKey';
import { openPrivateProvisionBoundGuest } from './privateProvisionBrokerEffect';
import type { BrokerRentalRow } from './privateBrokerRentalStore';
import type { BrokerRentalSettings, openRentalProvider } from './privateBrokerRentals';

export function describeBrokerRentalGuest(
    settings: BrokerRentalSettings,
    provider: NonNullable<Awaited<ReturnType<typeof openRentalProvider>>>,
    input: Readonly<{
        preset: ManagedMachinePresetContentV1;
        descriptor: HomeConnectionDescriptorV1;
        applicationUrl: string;
        accountId: string;
        correlation: ManagedEnrollmentCorrelationV1;
        installed?: true;
    }>,
) {
    const { preset, descriptor, applicationUrl, correlation, installed } = input;
    const guest = { preset, guestCli: readServerGuestCliIdentity(), readHomeUrl: async () => applicationUrl, installed };
    if (provider.transport !== 'ssh') return guest;
    const scope = { homeId: correlation.homeId, accountId: input.accountId, machineId: correlation.managedId };
    const login = deriveBrokerSshKey(settings, scope, 'rental-login');
    const host = deriveBrokerSshKey(settings, scope, 'rental-host');
    if (!login || !host) throw new ManagedMachineNativeRefusal(BROKER_SSH_CUSTODY_UNVERIFIED);
    return {
        ...guest,
        server: {
            keys: { active: { login, host }, previous: [] },
            credentialRef: provider.credentialRef,
            correlation,
            homeTarget: { ...resolveHomeTargetFromDescriptor({ descriptor, authority: 'trusted_enrollment' }), applicationUrl },
        },
    };
}

/** Repair uses the bound installation and the existing, fixed daemon-service restart command. */
export async function restartBrokerRentalGuest(
    settings: BrokerRentalSettings,
    provider: NonNullable<Awaited<ReturnType<typeof openRentalProvider>>>,
    rental: BrokerRentalRow,
    signal: AbortSignal,
) {
    const { home_descriptor: descriptor, installation, retention, native_result: retainedResult,
        managed_id: managedId, press_operation_id: requestId } = rental;
    if (provider.transport !== 'ssh' || !descriptor || !installation || !requestId || retainedResult?.kind !== 'bound') {
        throw new ManagedMachineNativeRefusal(BROKER_SSH_CUSTODY_UNVERIFIED);
    }
    const applicationUrl = resolveDescriptorApplicationOrigin(descriptor, 'remote');
    if (!applicationUrl) throw new ManagedMachineNativeRefusal('target_unavailable');
    const provisioned = await openPrivateProvisionBoundGuest({
        ...provider, choices: rental.choices, managedId, requestId: rental.start_operation_id, installation, retainedResult, signal,
        fetch: settings.fetchProvider ?? globalThis.fetch,
        retention: retention.kind === 'run' ? { kind: 'deadline', at: retention.endsAt, effect: 'stop' } : { kind: 'until-delete' },
        guest: describeBrokerRentalGuest(settings, provider, {
            preset: { v: 1, name: rental.provider.localId, funding: rental.funding },
            descriptor, applicationUrl, accountId: rental.account_id, installed: true,
            correlation: { homeId: rental.home_id, managedId, expectedIntentRevision: 1, requestId },
        }),
    });
    if (!provisioned) throw new ManagedMachineNativeRefusal('machine_identity_mismatch');
    try {
        signal.throwIfAborted();
        const flow = createEnrollMachineFlowExecutorFromHappierJsonExecutor({ executor: provisioned.nativeExecutor });
        await flow.restartDaemonService!();
        return { outcome: 'service_active' as const };
    } finally {
        await provisioned.close?.().catch(() => { /* An already-issued command keeps its outcome. */ });
    }
}

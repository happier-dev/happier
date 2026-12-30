import { resolveDescriptorApplicationOrigin } from '@happier-dev/cli-common/homeEnrollment';
import { resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
import { ManagedMachineNativeRefusal } from '@happier-dev/cli-common/machines/managed/controllerErrors';
import type { ManagedEnrollmentCorrelationV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { reportManagedComputerCondition } from '@/app/activity/managedComputerNoticeEpisodes';
import { createHomeConnectionDescriptorContinuityStoreForServer } from '@/app/features/homeConnectionDescriptorContinuity';
import { HomeConnectionDescriptorPublicationUnavailableError, readRequiredAuthenticatedHomeConnectionDescriptor } from '@/app/features/homeConnectionDescriptorPublication';
import { readHomeConfigEnv } from '@/app/home/settings/homeSettings';
import type { HostedCredentialRef } from '@/app/machines/managed/managedMachineProjection';
import { ManagedMachineError } from '@/app/machines/managed/managedRows';
import { resolveConfiguredCanonicalServerUrl } from '@/app/serverUrls/effectiveServerUrls';
import { deriveHostedServerSshKeys } from './hostedServerSshKeys';

/** The Home identity and its published transports for a hosted computer. */
export async function readHostedHomeConnectionDescriptor(env: NodeJS.ProcessEnv) {
    const continuityStore = createHomeConnectionDescriptorContinuityStoreForServer(env);
    if (!continuityStore) throw new HomeConnectionDescriptorPublicationUnavailableError();
    const homeEnv = await readHomeConfigEnv(env);
    const descriptor = await readRequiredAuthenticatedHomeConnectionDescriptor({ env: homeEnv, continuityStore });
    if (descriptor) return descriptor;
    if (!resolveConfiguredCanonicalServerUrl(homeEnv)) throw new ManagedMachineNativeRefusal('home_sign_in_address_missing');
    throw new ManagedMachineNativeRefusal('target_unavailable');
}

/** The HTTPS entry point for hosted computers that need an application URL. */
export async function readHostedHomeAddress(env: NodeJS.ProcessEnv) {
    const descriptor = await readHostedHomeConnectionDescriptor(env);
    const applicationUrl = resolveDescriptorApplicationOrigin(descriptor, 'remote');
    if (!applicationUrl) throw new ManagedMachineNativeRefusal('target_unavailable');
    return { descriptor, applicationUrl };
}

/** What the Home needs to reach a rented server: the keys it was made with, and the person's saved SSH key. */
export async function openHostedServerGuest(input: Readonly<{ env: NodeJS.ProcessEnv; managedId: string; credentialRef: HostedCredentialRef | undefined;
    correlation: ManagedEnrollmentCorrelationV1; enrolledMachineId?: string | null }>) {
    // Before anything is rented: a Home without an address or a secret of its own could not finish the server.
    const home = await readHostedHomeAddress(input.env);
    const { credentialRef: ref, enrolledMachineId } = input;
    // A provider reached over SSH signs in with the person's own saved key.
    if (ref?.kind !== 'saved_secret') throw new ManagedMachineError('provider_unavailable');
    return { keys: deriveHostedServerSshKeys(input.env, input.managedId),
        credentialRef: { kind: 'shared_resource' as const, resourceId: ref.resourceId, resourceRevision: ref.resourceRevision },
        reportHostKeyCondition: (phase: 'open' | 'recovered') =>
            reportManagedComputerCondition({ managedMachineId: input.managedId, cause: 'ssh_host_key_changed', phase }),
        correlation: input.correlation, ...(enrolledMachineId ? { enrolledMachineId } : {}),
        homeTarget: { ...resolveHomeTargetFromDescriptor({ descriptor: home.descriptor, authority: 'trusted_enrollment' as const }),
            applicationUrl: home.applicationUrl } };
}

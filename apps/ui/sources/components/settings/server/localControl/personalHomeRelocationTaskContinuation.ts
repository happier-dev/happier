import type { AccountDirectoryCapabilities } from '@happier-dev/protocol/features/payload/capabilities/accountDirectoryCapabilities';
import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { withAccountServiceContactTransport } from '@/auth/accountDirectory/accountServiceContactTransport';
import { createHomeIdentityMismatchFailure } from '@/auth/flows/authenticationFailure';
import { ServerScopedTransportUnavailableError } from '@/sync/runtime/homeCarrier';
import { HomeClientCertificateTransportError } from '@/sync/runtime/homeClientCertificates/types';
import { accountDirectoryCredentialStorage } from '@/auth/accountDirectory/accountDirectoryCredentialStorage';
import { probeServerFeaturesAtUrl } from '@/sync/api/capabilities/serverFeaturesClient';
import { createAccountDirectorySession, parseAccountDirectoryCapability } from '@/sync/domains/accountDirectory/accountDirectorySession';
import { getAccountServiceEndpointSnapshot, type AccountServiceEndpointV1, type ServerProfile } from '@/sync/domains/server/serverProfiles';
import type { SystemTaskPromptContinuation } from '@/components/systemTasks/types';
import { createPersonalHomeRelocationProfilePublication, createPersonalHomeRelocationPromptResponder,
    createPersonalHomeRelocationPromptResponderWithPublication } from './personalHomeRelocationPromptResponder';

export type RelocationDirectoryPublication = Readonly<{
    endpoint: string;
    serverIdentityId: string;
    capability: AccountDirectoryCapabilities;
}>;

export async function resolveRelocationDirectoryPublication(
    endpoint: AccountServiceEndpointV1 | null,
): Promise<RelocationDirectoryPublication | null> {
    if (!endpoint?.url.trim()) return null;
    const observed = await withAccountServiceContactTransport(endpoint.url, { serverIdentityId: endpoint.serverIdentityId }, transport => probeServerFeaturesAtUrl({
        endpointUrl: endpoint.url,
        ...transport,
        force: true,
    })).catch((error: unknown) => {
        if (error instanceof HomeClientCertificateTransportError || error instanceof ServerScopedTransportUnavailableError) return error;
        throw error;
    });
    const transportRefusal = observed instanceof HomeClientCertificateTransportError || observed instanceof ServerScopedTransportUnavailableError;
    const ready = !transportRefusal && observed.status === 'ready' ? observed : null;
    const observedIdentity = ready?.serverIdentityId?.trim();
    const serverIdentityId = endpoint.serverIdentityId ?? observedIdentity;
    if (!serverIdentityId) return null;
    const credential = await accountDirectoryCredentialStorage.read({ endpoint: endpoint.url, serverIdentityId });
    if (credential.kind !== 'valid') return null;
    if (transportRefusal) throw observed;
    if (!ready) throw new ServerScopedTransportUnavailableError();
    if (observedIdentity !== serverIdentityId) throw createHomeIdentityMismatchFailure();
    const capability = parseAccountDirectoryCapability(ready.features.capabilities.accountDirectory);
    return capability?.homeDirectory === true ? { endpoint: endpoint.url, serverIdentityId, capability } : null;
}

export async function createPersonalHomeRelocationTaskContinuation(input: Readonly<{
    operationId: string;
    profile: ServerProfile;
    directoryPublication?: RelocationDirectoryPublication | null;
}>): Promise<SystemTaskPromptContinuation> {
    if (!input.profile.serverIdentityId) throw new Error('personal_home_identity_unavailable');
    const publication = input.directoryPublication === undefined
        ? await resolveRelocationDirectoryPublication(getAccountServiceEndpointSnapshot()) : input.directoryPublication;
    const respond = publication
        ? createPersonalHomeRelocationPromptResponder({
            operationId: input.operationId, homeServerIdentityId: input.profile.serverIdentityId, homeLabel: resolveHomeDisplayLabel(input.profile, input.profile.id),
            session: createAccountDirectorySession({ endpoint: publication.endpoint, serverIdentityId: publication.serverIdentityId },
                { capability: publication.capability }),
        })
        : createPersonalHomeRelocationPromptResponderWithPublication({
            operationId: input.operationId, homeServerIdentityId: input.profile.serverIdentityId, homeLabel: resolveHomeDisplayLabel(input.profile, input.profile.id),
            publication: createPersonalHomeRelocationProfilePublication(input.profile),
        });
    return bindPersonalHomeRelocationTaskContinuation(respond);
}

export function bindPersonalHomeRelocationTaskContinuation(
    respond: SystemTaskPromptContinuation,
    fallback?: SystemTaskPromptContinuation,
): SystemTaskPromptContinuation {
    return async prompt => {
        if (prompt.kind !== 'personal_home.publish_relocation_descriptor.v1'
            && prompt.kind !== 'personal_home.read_relocation_descriptor.v1') return fallback?.(prompt);
        try {
            return await respond(prompt);
        } catch {
            // Preserve ambiguity for the native relocation authority reconciler.
            return { descriptor: null };
        }
    };
}

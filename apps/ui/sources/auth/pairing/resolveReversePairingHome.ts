import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';

import { getCachedServerFeaturesSnapshot, type ServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { buildHomeConnectionDescriptorForProfile, resolveLinkOnlyHomeDescriptor, type ServerProfile } from '@/sync/domains/server/serverProfiles';
import { createServerUrlComparableKey } from '@/sync/domains/server/url/serverUrlCanonical';

export type ReversePairingHomeFailure = Exclude<
    Extract<ServerFeaturesSnapshot, { status: 'error' }>['reason'],
    'response_status'
> | 'address_mismatch';

export function resolveReversePairingHome(profile: ServerProfile, publicDiscovery?: Readonly<{
    serverIdentityId: string | null;
    descriptor?: HomeConnectionDescriptorV1;
}>): Readonly<{ descriptor: HomeConnectionDescriptorV1; requiresAuthenticatedObservation: boolean }>
    | Readonly<{ reason: 'identity_conflict' | 'address_mismatch' }>
    | null {
    const stored = buildHomeConnectionDescriptorForProfile(profile);
    if (stored && profile.serverIdentityId === stored.homeServerIdentityId) {
        return { descriptor: stored, requiresAuthenticatedObservation: false };
    }
    if (!publicDiscovery?.serverIdentityId) return null;
    const { descriptor, serverIdentityId } = publicDiscovery;
    if ((profile.serverIdentityId && profile.serverIdentityId !== serverIdentityId)
        || (descriptor && descriptor.homeServerIdentityId !== serverIdentityId)) {
        return { reason: 'identity_conflict' };
    }
    if (!descriptor) return null;

    // Fresh devices have a redacted public observation. It can start the credentialless
    // request on the exact HTTPS Home reached by Welcome. Only authenticated features
    // can establish the stored descriptor after approval.
    const contactedHome = createServerUrlComparableKey(profile.serverUrl);
    if (!contactedHome) return null;
    // An address the person kept is stored with the Home and never gets here. This one was not, for example
    // because an organization policy pins it, so nothing vouches that both addresses are the same Home.
    if (createServerUrlComparableKey(descriptor.canonicalServerUrl) !== contactedHome) return { reason: 'address_mismatch' };
    // A Home known only from a link stays on the way the link leads, where it just answered.
    const link = resolveLinkOnlyHomeDescriptor(profile);
    if (link) return { descriptor: { ...descriptor, endpoints: link.endpoints }, requiresAuthenticatedObservation: true };
    if (!descriptor.endpoints.some((endpoint) => endpoint.kind === 'https'
        && createServerUrlComparableKey(endpoint.url) === contactedHome)) return null;
    return {
        descriptor: { ...descriptor, endpoints: [{ kind: 'https', url: descriptor.canonicalServerUrl }] },
        requiresAuthenticatedObservation: true,
    };
}

/** The same answer from what this device last heard from the Home, with the reason when it refuses. */
export function observeReversePairingHome(profile: ServerProfile) {
    const observation = getCachedServerFeaturesSnapshot({ serverId: profile.id });
    return resolveReversePairingHome(profile, observation?.status === 'ready' ? {
        serverIdentityId: observation.serverIdentityId ?? null,
        descriptor: observation.features.homeConnectionDescriptor,
    } : undefined);
}

export function resolveObservedReversePairingHome(profile: ServerProfile) {
    const admission = observeReversePairingHome(profile);
    return admission && 'descriptor' in admission ? admission : null;
}

import {
    assertResolvedHomeTargetIdentity, HomeTargetResolutionError, resolveHomeCertificateTarget,
    type HomeCertificateTarget, type HomeTargetInput,
} from '@happier-dev/cli-common/homeTarget';
import { resolveDescriptorApplicationOrigin } from '@happier-dev/cli-common/homeEnrollment';
import {
    canonicalizeKeyChallengeV2AudienceOrigin,
    type KeyChallengeV2Audience,
} from '@happier-dev/protocol/auth/keyChallenge';
import { readHomeAddressSelection } from '@/sync/domains/server/homeAddressSelection';

import {
    buildHomeConnectionDescriptorForProfile,
    getSavedHomeConnectionAddress,
    getServerProfileById,
    isServerProfilePersonalHomeBootstrapCompleted,
} from '@/sync/domains/server/serverProfiles';

export type ResolvedHomeAuthenticationTarget = Readonly<{
    endpointUrl: string;
    certificateTarget: HomeCertificateTarget;
    canonicalServerUrl: string;
    /**
     * The address fact this flow did not receive from the endpoint it is about to
     * contact, used to judge a first-contact key-challenge audience. A scanned or
     * pasted descriptor carries its own canonical URL out of band; a saved profile
     * only vouches for the address the person selected, because its
     * `canonicalServerUrl` may itself have been adopted from that endpoint's
     * feature response.
     */
    addressAnchorUrl: string;
    serverId: string;
    serverIdentityId: string;
}>;

export function resolveHomeAuthenticationTarget(target: HomeTargetInput): ResolvedHomeAuthenticationTarget | null {
    if (target.kind === 'saved_profile') {
        const profile = getServerProfileById(target.profileRef);
        const serverIdentityId = String(profile?.serverIdentityId ?? '').trim();
        const addressAnchorUrl = String(profile?.serverUrl ?? '').trim();
        const canonicalServerUrl = String(profile?.canonicalServerUrl ?? addressAnchorUrl).trim();
        if (!profile || !serverIdentityId || !addressAnchorUrl || !canonicalServerUrl) return null;
        const endpointUrl = getSavedHomeConnectionAddress({ serverIdentityId, canonicalServerUrl });
        const descriptor = buildHomeConnectionDescriptorForProfile(profile);
        return {
            endpointUrl,
            certificateTarget: resolveHomeCertificateTarget({
                ...(profile.descriptorProvenance === 'advisory-only' ? {} : {
                    selectedApplicationUrl: readHomeAddressSelection(profile) || endpointUrl !== addressAnchorUrl
                        ? endpointUrl : null,
                    savedApplicationUrl: endpointUrl,
                    descriptor,
                }),
            }),
            canonicalServerUrl,
            addressAnchorUrl,
            serverId: profile.id,
            serverIdentityId,
        };
    }
    if (target.kind === 'descriptor') {
        const endpointUrl = resolveDescriptorApplicationOrigin(target.descriptor)
            ?? target.descriptor.canonicalServerUrl;
        return {
            endpointUrl,
            certificateTarget: resolveHomeCertificateTarget({ descriptor: target.descriptor }),
            canonicalServerUrl: target.descriptor.canonicalServerUrl,
            addressAnchorUrl: target.descriptor.canonicalServerUrl,
            serverId: target.descriptor.homeServerIdentityId,
            serverIdentityId: target.descriptor.homeServerIdentityId,
        };
    }
    return null;
}

/** Verify the exact approved HTTPS endpoint before lending credentials to a certificate operation. */
export async function resolveVerifiedHomeCertificateTarget(input: Readonly<{
    serverId: string;
    expectedServerUrl?: string;
    signal?: AbortSignal;
}>): Promise<
    | Readonly<{ status: 'ready'; applicationUrl: string; serverIdentityId: string }>
    | Readonly<{ status: 'unavailable'; reason: 'setup' | 'connection' }>
> {
    const target = resolveHomeAuthenticationTarget({ kind: 'saved_profile', profileRef: input.serverId });
    const application = target?.certificateTarget;
    if (!target || application?.status !== 'ready'
        || (input.expectedServerUrl && ![target.canonicalServerUrl, target.endpointUrl, target.addressAnchorUrl]
            .includes(input.expectedServerUrl))) {
        return { status: 'unavailable', reason: 'setup' };
    }
    const { probeServerFeaturesAtUrl } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const endpointUrl = application.applicationUrl;
    const observation = await probeServerFeaturesAtUrl({
        endpointUrl,
        serverId: target.serverIdentityId,
        redirect: 'error',
        ...(input.signal ? { signal: input.signal } : {}),
    });
    if (observation.status !== 'ready') return { status: 'unavailable', reason: 'connection' };
    try {
        const serverIdentityId = assertResolvedHomeTargetIdentity(
            { homeServerIdentityId: target.serverIdentityId },
            observation.features.capabilities.serverIdentity.serverIdentityId,
        );
        return { status: 'ready', applicationUrl: endpointUrl, serverIdentityId };
    } catch (error) {
        if (error instanceof HomeTargetResolutionError) return { status: 'unavailable', reason: 'setup' };
        throw error;
    }
}

/**
 * Personal Home presentation must follow the identity-bound bootstrap receipt.
 * Descriptors and URLs deliberately do not imply purpose from their address or name.
 */
export function isPersonalHomeAuthenticationTarget(target: HomeTargetInput): boolean {
    return target.kind === 'saved_profile'
        && isServerProfilePersonalHomeBootstrapCompleted(getServerProfileById(target.profileRef));
}

/**
 * Resolves the exact stable Home audience used by Key Challenge proofs. Runtime
 * endpoints and device-local profile ids are routing facts and are never
 * promoted into the signed audience.
 */
export function resolveHomeKeyChallengeExpectedAudience(
    target: HomeTargetInput,
): Required<KeyChallengeV2Audience> | null {
    const resolved = resolveHomeAuthenticationTarget(target);
    const origin = resolved
        ? canonicalizeKeyChallengeV2AudienceOrigin(resolved.canonicalServerUrl)
        : null;
    if (!resolved || !origin) return null;
    return { origin, serverIdentityId: resolved.serverIdentityId };
}

import {
    assertResolvedHomeTargetIdentity, HomeTargetResolutionError, resolveHomeCertificateTarget,
    type HomeCertificateTarget, type HomeTargetInput,
} from '@happier-dev/cli-common/homeTarget';
import { resolveDescriptorApplicationOrigin } from '@happier-dev/cli-common/homeEnrollment';
import {
    canonicalizeKeyChallengeV2AudienceOrigin,
    type KeyChallengeV2Audience,
} from '@happier-dev/protocol/auth/keyChallenge';
import { resolveIndependentHttpsServerOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { readHomeAddressSelection } from '@/sync/domains/server/homeAddressSelection';
import type { PreparedHomeCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';

import {
    buildHomeConnectionDescriptorForProfile,
    getSavedHomeConnectionAddress,
    getServerProfileById,
    isServerProfilePersonalHomeBootstrapCompleted,
    readActiveHomeTransport,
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

type VerifyHomeCertificateTargetInput = Readonly<{
    serverId: string;
    expectedServerUrl?: string;
    reuseVerifiedHttps?: boolean;
    signal?: AbortSignal;
}>;
type VerifiedHomeCertificateTarget = Readonly<{ status: 'ready'; applicationUrl: string; serverIdentityId: string }>;
type SavedHomeCertificateTarget = ResolvedHomeAuthenticationTarget & Readonly<{
    certificateTarget: Extract<HomeCertificateTarget, { status: 'ready' }>;
}>;

export function resolveSavedHomeCertificateTarget(
    input: Pick<VerifyHomeCertificateTargetInput, 'serverId' | 'expectedServerUrl'>,
): SavedHomeCertificateTarget | null {
    const target = resolveHomeAuthenticationTarget({ kind: 'saved_profile', profileRef: input.serverId });
    const application = target?.certificateTarget;
    if (!target || application?.status !== 'ready'
        || (input.expectedServerUrl && ![target.canonicalServerUrl, target.endpointUrl, target.addressAnchorUrl]
            .includes(input.expectedServerUrl))) {
        return null;
    }
    return { ...target, certificateTarget: application };
}
type UnavailableHomeCertificateTarget = Readonly<{ status: 'unavailable'; reason: 'setup' | 'connection' }>;

/** Verify the exact approved HTTPS endpoint before lending it Home credentials. */
export async function resolveVerifiedHomeCertificateTarget(
    input: VerifyHomeCertificateTargetInput,
): Promise<VerifiedHomeCertificateTarget | UnavailableHomeCertificateTarget> {
    return await withVerifiedHomeCertificateTarget(input, async target => target);
}

/** Keep the same native certificate transport through the probe and the scoped operation. */
export async function withVerifiedHomeCertificateTarget<Result>(
    input: VerifyHomeCertificateTargetInput,
    use: (target: VerifiedHomeCertificateTarget, certificateEndpoint: PreparedHomeCertificateEndpoint | null) => Promise<Result>,
): Promise<Result | UnavailableHomeCertificateTarget> {
    const target = resolveSavedHomeCertificateTarget(input);
    if (!target) return { status: 'unavailable', reason: 'setup' };
    const { applicationUrl } = target.certificateTarget;
    const { prepareHomeClientCertificateEndpoint } = await import('@/sync/runtime/homeClientCertificates/runtime');
    const certificateEndpoint = await prepareHomeClientCertificateEndpoint(applicationUrl, null, input.signal);
    try {
        throwIfAborted(input.signal);
        const published = input.reuseVerifiedHttps ? readActiveHomeTransport(target) : null;
        if (published?.carrier === 'https' && published.runtimeOrigin
            && published.verifiedHttpsBindingId === (certificateEndpoint?.bindingId ?? null)
            && resolveIndependentHttpsServerOrigin(published.runtimeOrigin) === applicationUrl) {
            return await use({ status: 'ready', applicationUrl, serverIdentityId: target.serverIdentityId }, certificateEndpoint);
        }
        const { probeServerFeaturesAtUrl } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const observation = await probeServerFeaturesAtUrl({
            endpointUrl: applicationUrl,
            serverId: target.serverIdentityId,
            redirect: 'error',
            ...(certificateEndpoint ? { certificateEndpoint } : {}),
            ...(input.signal ? { signal: input.signal } : {}),
        });
        if (observation.status !== 'ready') return { status: 'unavailable', reason: 'connection' };
        let serverIdentityId: string;
        try {
            serverIdentityId = assertResolvedHomeTargetIdentity(
                { homeServerIdentityId: target.serverIdentityId },
                observation.features.capabilities.serverIdentity.serverIdentityId,
            );
        } catch (error) {
            if (error instanceof HomeTargetResolutionError) return { status: 'unavailable', reason: 'setup' };
            throw error;
        }
        return await use({ status: 'ready', applicationUrl, serverIdentityId }, certificateEndpoint);
    } finally {
        await certificateEndpoint?.endpoint.release();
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

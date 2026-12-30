import {
    resolveHomeCertificateTarget,
    type HomeCertificateTarget, type HomeTargetInput,
} from '@happier-dev/cli-common/homeTarget';
import { resolveDescriptorApplicationOrigin } from '@happier-dev/cli-common/homeEnrollment';
import {
    canonicalizeKeyChallengeV2AudienceOrigin,
    type KeyChallengeV2Audience,
} from '@happier-dev/protocol/auth/keyChallenge';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import type { PreparedHomeCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import { resolveCurrentVerifiedServerFeaturesSnapshotForTarget, type VerifiedHomeServerFeaturesObservation } from '@/sync/api/capabilities/serverFeaturesClient';
import { homeTransportFields } from '@/sync/runtime/homeCarrier';

import {
    getServerProfileById,
    isServerProfilePersonalHomeBootstrapCompleted,
    resolveSavedHomeAuthenticationAddresses,
} from '@/sync/domains/server/serverProfiles';

export type ResolvedHomeAuthenticationTarget = Readonly<{
    endpointUrl: string;
    certificateTarget: HomeCertificateTarget;
    certificateTargetFromObservation?: true;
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

export type HomeAuthenticationTargetObservation = Readonly<{
    transport?: Parameters<typeof homeTransportFields>[0];
    verifiedServerFeatures?: VerifiedHomeServerFeaturesObservation;
}>;

export function resolveHomeAuthenticationTarget(
    target: HomeTargetInput,
    observation?: HomeAuthenticationTargetObservation,
): ResolvedHomeAuthenticationTarget | null {
    if (target.kind === 'saved_profile') {
        const profile = getServerProfileById(target.profileRef);
        const serverIdentityId = String(profile?.serverIdentityId ?? '').trim();
        const addressAnchorUrl = String(profile?.serverUrl ?? '').trim();
        const canonicalServerUrl = String(profile?.canonicalServerUrl ?? addressAnchorUrl).trim();
        if (!profile || !serverIdentityId || !addressAnchorUrl || !canonicalServerUrl) return null;
        return {
            ...resolveSavedHomeAuthenticationAddresses(profile, observation?.verifiedServerFeatures && (endpointUrl =>
                resolveCurrentVerifiedServerFeaturesSnapshotForTarget({
                    verified: observation.verifiedServerFeatures, ...homeTransportFields(observation.transport),
                    endpointUrl, serverId: profile.id, serverIdentityId,
                })?.features.homeConnectionDescriptor)),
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

export function resolveSavedHomeForCertificate(
    input: Pick<VerifyHomeCertificateTargetInput, 'serverId' | 'expectedServerUrl'>,
): ResolvedHomeAuthenticationTarget | null {
    const target = resolveHomeAuthenticationTarget({ kind: 'saved_profile', profileRef: input.serverId });
    if (target && input.expectedServerUrl
        && ![target.canonicalServerUrl, target.endpointUrl, target.addressAnchorUrl].includes(input.expectedServerUrl)) return null;
    return target;
}

export function resolveSavedHomeCertificateTarget(
    input: Pick<VerifyHomeCertificateTargetInput, 'serverId' | 'expectedServerUrl'>,
): SavedHomeCertificateTarget | null {
    const target = resolveSavedHomeForCertificate(input);
    const certificateTarget = target?.certificateTarget;
    return target && certificateTarget?.status === 'ready' ? { ...target, certificateTarget } : null;
}
type UnavailableHomeCertificateTarget =
    | Readonly<{ status: 'unavailable'; reason: 'setup'; gatewayUrl?: string }>
    | Readonly<{ status: 'unavailable'; reason: 'connection' }>;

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
    const target = resolveSavedHomeForCertificate(input);
    const certificateTarget = target?.certificateTarget;
    if (!target || certificateTarget?.status !== 'ready') {
        return {
            status: 'unavailable', reason: 'setup',
            ...(certificateTarget?.status === 'confirmation_required' ? { gatewayUrl: certificateTarget.applicationUrl } : {}),
        };
    }
    const { applicationUrl } = certificateTarget;
    const { prepareHomeClientCertificateEndpoint } = await import('@/sync/runtime/homeClientCertificates/runtime');
    const certificateEndpoint = await prepareHomeClientCertificateEndpoint(applicationUrl, null, input.signal);
    try {
        throwIfAborted(input.signal);
        const { verifyHomeEndpointIdentity } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const identity = await verifyHomeEndpointIdentity({
            canonicalServerUrl: target.canonicalServerUrl,
            runtimeOrigin: applicationUrl,
            serverIdentityId: target.serverIdentityId,
            redirect: 'error',
            reuseVerifiedHttps: input.reuseVerifiedHttps,
            force: input.reuseVerifiedHttps,
            certificateEndpoint: certificateEndpoint ?? undefined,
            signal: input.signal,
        });
        if (identity.kind !== 'verified') {
            return { status: 'unavailable', reason: identity.kind === 'identity_mismatch' ? 'setup' : 'connection' };
        }
        return await use({ status: 'ready', applicationUrl, serverIdentityId: target.serverIdentityId }, certificateEndpoint);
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

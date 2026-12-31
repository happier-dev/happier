import { isPrivateHttpHomeApplicationUrl } from '@happier-dev/protocol/auth/homeApplicationOriginV1';
import {
    canonicalizeKeyChallengeV2AudienceOrigin,
    KEY_CHALLENGE_REQUESTED_AUDIENCE_ORIGIN_QUERY_PARAM,
    type KeyChallengeV2Audience,
} from '@happier-dev/protocol/auth/keyChallenge';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { Modal } from '@/modal';
import { readHttpConditionalTransportScope } from '@/sync/api/httpConditionalCache';
import { isSelectedHomeConnectionAddress } from '@/sync/domains/server/homeAddressSelection';
import { getServerProfileById, resolveLinkOnlyHomeDescriptor, type ServerProfile } from '@/sync/domains/server/serverProfiles';
import { isLoopbackServerUrl } from '@/sync/domains/server/url/serverUrlClassification';
import type { ServerFetch } from '@/sync/http/client';
import type { HomeCarrier } from '@/sync/runtime/homeCarrier';
import { t } from '@/text';

/**
 * A Home whose stable identity this device has already proven itself to, by
 * completing an authentication against it. Stored credentials for that identity
 * are that record: the pre-authentication feature probe learns an identity
 * through the very endpoint being judged, so its pin alone establishes nothing.
 */
async function hasCompletedAuthenticationWithHome(serverIdentityId: string): Promise<boolean> {
    const profile = getServerProfileById(serverIdentityId);
    if (!profile || profile.serverIdentityId !== serverIdentityId) return false;
    const credentials = await TokenStorage.getCredentialsForServerUrl(
        profile.canonicalServerUrl ?? profile.serverUrl,
        { serverId: serverIdentityId },
    );
    return credentials !== null;
}

/** The direct application origin captured by the challenge request before the Home answered. */
export function readContactedHomeAddress(request: ServerFetch, homeCarrier?: HomeCarrier): string | null {
    if (homeCarrier) return null;
    const transport = readHttpConditionalTransportScope(request);
    if (!transport?.runtimeOrigin) return null;
    const reached = canonicalizeKeyChallengeV2AudienceOrigin(transport.runtimeOrigin);
    if (!reached) return null;
    // A native Iroh tunnel substitutes a device-local HTTP loopback origin for the selected address.
    if (reached.startsWith('http:') && isLoopbackServerUrl(reached)
        && reached !== canonicalizeKeyChallengeV2AudienceOrigin(transport.endpointUrl)) return null;
    return reached;
}

export function requestChallengeAtContactedHome(
    path: string,
    contactedAddress: string | null | undefined,
    anchorAddress: string,
    reportedCanonicalAddress?: string | null,
): string {
    if (!contactedAddress) return path;
    const anchor = canonicalizeKeyChallengeV2AudienceOrigin(anchorAddress);
    const reported = canonicalizeKeyChallengeV2AudienceOrigin(reportedCanonicalAddress);
    if ((!anchor || anchor === contactedAddress) && (!reported || reported === contactedAddress)) return path;
    return path + '?' + new URLSearchParams({
        [KEY_CHALLENGE_REQUESTED_AUDIENCE_ORIGIN_QUERY_PARAM]: contactedAddress,
    }).toString();
}

/** A continuation can issue before it has read features. An unavailable observation leaves the legacy path available. */
export async function prepareHomeChallengePath(
    path: string,
    contactedAddress: string | null | undefined,
    anchorAddress: string,
    readReportedAddress: () => Promise<string | null | undefined>,
): Promise<string> {
    const reported = contactedAddress && contactedAddress === canonicalizeKeyChallengeV2AudienceOrigin(anchorAddress)
        ? await readReportedAddress().catch(() => undefined)
        : undefined;
    return requestChallengeAtContactedHome(path, contactedAddress, anchorAddress, reported);
}

/**
 * A forwarder can repeat the Home identity learned from an endpoint. Bind a first-contact
 * proof to the directly contacted address or the independently trusted link anchor, because
 * the signed address prevents a forwarder elsewhere from redeeming that proof.
 */
export async function confirmAlternateIssuedHomeAddress(params: Readonly<{
    /** The address the Home named in its challenge. A Home without a configured address names none, so there is nothing to confirm. */
    issued: Readonly<{ origin: string | null }>;
    /** The out-of-band address anchor and the identity this device expects. */
    expected: Required<KeyChallengeV2Audience>;
    contactedAddress?: string | null;
    confirm?: false;
}>): Promise<boolean> {
    if (params.issued.origin === null) return false;
    if (params.issued.origin === params.contactedAddress) return true;
    if (params.confirm === false) return false;
    if (await hasCompletedAuthenticationWithHome(params.expected.serverIdentityId)) return true;
    return await Modal.confirm(
        t('errors.homeAddressMismatchTitle'),
        // Only a Home met for the first time gets here, so nothing is said to have changed.
        t('errors.homeFirstContactAddressBody', {
            claimed: params.issued.origin,
            reached: params.contactedAddress ?? params.expected.origin,
        }),
        { confirmText: t('common.continue'), cancelText: t('common.cancel') },
    );
}

/**
 * Before a link leads a saved Home, and the sign-in kept for it, to a plain HTTP address this device doesn't use for it.
 * A Home known only from an earlier link follows the new one without a question while no sign-in is kept for it.
 * The question itself says the address is not encrypted; a page says it only when nobody was asked.
 */
export async function confirmLinkedHomeHttpAddress(profile: ServerProfile, address: string, signal?: AbortSignal): Promise<'not_asked' | 'accepted' | 'declined'> {
    signal?.throwIfAborted();
    if (!isPrivateHttpHomeApplicationUrl(address) || isSelectedHomeConnectionAddress(profile, address)) return 'not_asked';
    if (resolveLinkOnlyHomeDescriptor(profile) && !await TokenStorage.getCredentialsForServerUrl(profile.serverUrl, {
        serverId: profile.serverIdentityId ?? profile.id, storageReadFailure: 'surface',
    })) return 'not_asked';
    const accepted = await Modal.confirm(
        t('errors.homeAddressMismatchTitle'),
        `${address}\n\n${t('errors.privateHomeHttpNotice')}`,
        { confirmText: t('common.continue'), cancelText: t('common.cancel'), signal },
    );
    signal?.throwIfAborted();
    return accepted ? 'accepted' : 'declined';
}

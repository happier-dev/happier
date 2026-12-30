import { isPrivateHttpHomeApplicationUrl } from '@happier-dev/protocol/auth/homeApplicationOriginV1';
import type { KeyChallengeV2Audience } from '@happier-dev/protocol/auth/keyChallenge';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { Modal } from '@/modal';
import { isSelectedHomeConnectionAddress } from '@/sync/domains/server/homeAddressSelection';
import { getServerProfileById, resolveLinkOnlyHomeDescriptor, type ServerProfile } from '@/sync/domains/server/serverProfiles';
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

/**
 * Decides whether a v2 challenge may be signed when the Home names an address
 * other than the one this device selected.
 *
 * An established Home is identity-bound: it legitimately answers on several
 * addresses (LAN, Tailscale, tunnels, port forwards, dev targets), and this
 * device already holds a credential proving which Home that identity is.
 *
 * First contact is address-bound instead against an anchor the contacted
 * endpoint could not have supplied in band — the selected address, or a
 * canonical URL that arrived with a scanned or pasted descriptor. The identity
 * itself is learned through that endpoint: one that proxies the real Home's
 * feature probe and challenge would otherwise collect a signed proof and redeem
 * it there. The address the person selected is the one fact that endpoint
 * cannot choose, so the only way past it is an explicit decision that names
 * both addresses. Refusing outright would instead lock out every Home reached
 * on a second address before its first sign-in.
 */
export async function confirmAlternateIssuedHomeAddress(params: Readonly<{
    /** The address the Home named in its challenge. A Home without a configured address names none, so there is nothing to confirm. */
    issued: Readonly<{ origin: string | null }>;
    /** The address this device selected, plus the identity it expects. */
    expected: Required<KeyChallengeV2Audience>;
}>): Promise<boolean> {
    if (params.issued.origin === null) return false;
    if (await hasCompletedAuthenticationWithHome(params.expected.serverIdentityId)) return true;
    return await Modal.confirm(
        t('errors.homeAddressMismatchTitle'),
        // Only a Home met for the first time gets here, so nothing is said to have changed.
        t('errors.homeFirstContactAddressBody', {
            claimed: params.issued.origin,
            reached: params.expected.origin,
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

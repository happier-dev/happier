import { observeReversePairingHome, resolveObservedReversePairingHome } from '@/auth/pairing/resolveReversePairingHome';
import { getCachedServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { getActiveServerId, getServerProfileById, listServerProfiles } from '@/sync/domains/server/serverProfiles';
import { useViewportClass } from '@/utils/platform/useViewportClass';

/**
 * The requester-displayed direction needs one unambiguous saved Home to display a
 * QR for. A focused Welcome supplies its exact profile, which counts until the Home answers without a usable
 * address: the requester session reads a Home not heard from yet and says itself what is wrong. Targetless
 * restore offers this direction only when one profile has a usable observed address.
 */
export function resolveReverseQrTargetProfileId(selectedProfileId?: string): string | null {
    if (selectedProfileId) {
        const profile = getServerProfileById(selectedProfileId);
        if (!profile) return null;
        const answered = getCachedServerFeaturesSnapshot({ serverId: profile.id })?.status === 'ready';
        return !answered || resolveObservedReversePairingHome(profile) ? profile.id : null;
    }
    const eligible = listServerProfiles().filter(resolveObservedReversePairingHome);
    return eligible.length === 1 ? eligible[0].id : null;
}

/**
 * The Approve step the person asked for (`/restore/show-qr` without a Home, the wizard's code way) is for
 * the active Home. Offering the way needs an observed Home; showing it does not: the requester session
 * admits the Home itself, reading its public discovery when this device has not observed it yet.
 */
export function resolveRequestedQrTargetProfileId(): string | null {
    return getServerProfileById(getActiveServerId())?.id ?? null;
}

/** Whether the active Home can't show a code because it names another address than the one opened here. */
export function activeHomeNamesAnotherAddress(): boolean {
    const profile = getServerProfileById(getActiveServerId());
    const admission = profile && observeReversePairingHome(profile);
    return !!admission && 'reason' in admission && admission.reason === 'address_mismatch';
}

/**
 * Which way Login leads with on this device: a phone with the pairing link and its camera, a computer
 * with the recovery key it can paste. The Login screen orders its ways by this and the Welcome door that
 * opens it promises the same order, so the two never disagree.
 */
export function useLoginLeadsWithLink(): boolean {
    return useViewportClass() === 'compact';
}

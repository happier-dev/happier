import { useStorage } from '@/sync/domains/state/storage';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import type { StorageState } from '@/sync/store/types';

const EMPTY_SUPPORTER_RING_SCOPE: StorageSubscriptionScope = Object.freeze({});
const SUPPORTER_RING_SCOPE: StorageSubscriptionScope = Object.freeze({
    profile: Object.freeze(['supporterRingVisible']),
});
const selectSupporterRingVisible = (state: StorageState) => state.profile.supporterRingVisible === true;
const selectSupporterRingDisabled = () => false;

/** Follows the effective ring from the signed Account Profile. */
export function useAccountSupporterRingVisible(enabled = true): boolean {
    return useStorage(
        enabled ? selectSupporterRingVisible : selectSupporterRingDisabled,
        enabled ? SUPPORTER_RING_SCOPE : EMPTY_SUPPORTER_RING_SCOPE,
    );
}

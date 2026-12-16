import * as React from 'react';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import {
    areServerAccountScopesEqual,
    type ServerAccountScope,
} from '@/sync/domains/scope/serverAccountScope';
import { useStorage } from '@/sync/domains/state/storageStore';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import type { StorageState } from '@/sync/store/types';

const EMPTY_SYNCED_ACCOUNT_NAME_SCOPE: StorageSubscriptionScope = Object.freeze({});
const SYNCED_ACCOUNT_NAME_SCOPE: StorageSubscriptionScope = Object.freeze({
    profileScope: true,
    profile: Object.freeze(['id', 'name']),
});
const SYNCED_ACCOUNT_USERNAME_SCOPE: StorageSubscriptionScope = Object.freeze({
    profileScope: true,
    profile: Object.freeze(['id', 'username']),
});

function readSyncedAccountProfileField(
    state: StorageState,
    scope: ServerAccountScope | null | undefined,
    key: 'name' | 'username',
): string | undefined {
    const target = scope === undefined ? state.profileScope : scope;
    return target
        && target.accountId
        && areServerAccountScopesEqual(state.profileScope, target)
        && state.profile.id === target.accountId
        ? (state.profile[key] ?? '')
        : undefined;
}

/**
 * The synced name of exactly this Home's Account (`''` when it has none), or `null` while that
 * Account's profile is not the one in sync. Without a scope it reads the Account in sync now.
 * `label` is how the app names that Account on screen (its name, else its username), or `null`.
 */
export function useSyncedAccountName(
    scope?: ServerAccountScope | null,
): Readonly<{ name: string; label: string | null }> | null {
    const canMatch = scope === undefined || Boolean(scope && scope.accountId);
    const selectName = React.useCallback(
        (state: StorageState) => (canMatch ? readSyncedAccountProfileField(state, scope, 'name') : undefined),
        [canMatch, scope],
    );
    const selectUsername = React.useCallback(
        (state: StorageState) => (canMatch ? readSyncedAccountProfileField(state, scope, 'username') : undefined),
        [canMatch, scope],
    );
    // Primitive selectors: a profile change that touches neither field never wakes or rerenders the caller.
    const name = useStorage(selectName, canMatch ? SYNCED_ACCOUNT_NAME_SCOPE : EMPTY_SYNCED_ACCOUNT_NAME_SCOPE);
    const username = useStorage(selectUsername, canMatch ? SYNCED_ACCOUNT_USERNAME_SCOPE : EMPTY_SYNCED_ACCOUNT_NAME_SCOPE);
    return name === undefined
        ? null
        : { name, label: formatAccountDisplayName({ name, username }) };
}

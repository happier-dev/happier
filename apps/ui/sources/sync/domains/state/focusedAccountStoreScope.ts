import { areAccountSettingsScopesEqual, type AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';

import { storage } from './storageStore';

/**
 * Whether what was read for `scope` may join the focused Account's store: only the focused Account's own reads
 * do. A background Home or another Account keeps its rows in its own scoped owner.
 */
export function isFocusedAccountStoreScope(scope: AccountSettingsScope): boolean {
    return areAccountSettingsScopesEqual(storage.getState().settingsScope, scope);
}

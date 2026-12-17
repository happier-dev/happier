import { areAccountSettingsJsonValuesEqual } from './accountSettingsStructuralEquality';
import { projectRuntimeAccountSettings, type Settings } from './settings';
import { reconcileActionsSettingsV1References } from '@happier-dev/protocol/actions/actionSettings';
import { retainDeep } from '../state/structuralSharing';
import { markChangedStorageKeys } from '../state/storageSubscriptions';

/**
 * Returns a settings projection whose content is exactly `next`, but which reuses `previous`
 * references for every key and nested entry whose value is structurally unchanged.
 *
 * Settings arriving from the server are re-parsed from scratch (`settingsParse` + secret
 * sealing), so every object/array-valued key is a fresh reference even when the account settings
 * did not actually change. Store subscribers compare settings shallowly (`useSettings`) or
 * per key (`useSetting`), so those fresh references re-render the app on every settings echo.
 *
 * Content always wins: a key is only reused when the incoming value is structurally equal, and
 * the returned key set always mirrors `next`. Comparison is structural rather than semantic, so
 * a re-sealed secret (fresh ciphertext for the same plaintext) is treated as changed and lands.
 */
export function reconcileSettingsReferences(previous: Settings | null | undefined, next: Settings): Settings {
    if (!previous || previous === next) return next;

    const previousRecord = previous as unknown as Record<string, unknown>;
    const nextRecord = next as unknown as Record<string, unknown>;
    const nextKeys = Object.keys(nextRecord);
    const previousKeys = Object.keys(previousRecord);

    const changedKeys: string[] = [];
    const reconciled: Record<string, unknown> = {};

    for (let i = 0; i < nextKeys.length; i += 1) {
        const key = nextKeys[i]!;
        const nextValue = key === 'actionsSettingsV1'
            ? reconcileActionsSettingsV1References(previous.actionsSettingsV1, next.actionsSettingsV1)
            : nextRecord[key];
        const hasPrev = Object.prototype.hasOwnProperty.call(previousRecord, key);
        if (
            hasPrev
            && (Object.is(previousRecord[key], nextValue) || areAccountSettingsJsonValuesEqual(previousRecord[key], nextValue))
        ) {
            reconciled[key] = previousRecord[key];
            continue;
        }
        reconciled[key] = retainDeep(previousRecord[key], nextValue);
        changedKeys.push(key);
    }

    if (previousKeys.length !== nextKeys.length || changedKeys.length > 0) {
        for (let i = 0; i < previousKeys.length; i += 1) {
            const prevKey = previousKeys[i]!;
            if (!Object.prototype.hasOwnProperty.call(nextRecord, prevKey)) {
                changedKeys.push(prevKey);
            }
        }
    }

    if (changedKeys.length === 0) return previous;

    const projected = projectRuntimeAccountSettings(reconciled as Settings, previous);
    // Enumerable Settings keys cover persistence. Publish changes to the runtime-only view as well.
    if (projected.currentFavoriteModelSelectionsV1 !== previous.currentFavoriteModelSelectionsV1) {
        changedKeys.push('currentFavoriteModelSelectionsV1');
    }
    if (projected.currentSessionProviderUsageGaugeWindows !== previous.currentSessionProviderUsageGaugeWindows) {
        changedKeys.push('currentSessionProviderUsageGaugeWindows');
    }
    return markChangedStorageKeys(projected, previous, changedKeys);
}

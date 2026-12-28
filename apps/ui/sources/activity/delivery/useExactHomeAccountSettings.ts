import * as React from 'react';

import { ACTIVITY_SURFACE_HIDDEN_KIND_KEYS, accountSettingsParse, type AccountSettings } from '@happier-dev/protocol/account/settings/accountSettings';

import {
    serverAccountScopeKeySuffix,
    serverAccountScopeListKey,
    type ServerAccountScope,
} from '@/sync/domains/scope/serverAccountScope';
import {
    loadAccountSettings,
    readAccountSettingsPersistenceMutationToken,
    subscribeAccountSettingsPersistenceMutations,
} from '@/sync/domains/state/accountSettingsPersistence';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import type { Settings } from '@/sync/domains/settings/settings';

const DELIVERY_SETTING_KEYS = ['attentionDeliveryPolicyV1'] as const;
export const DESKTOP_ACTIVITY_DELIVERY_SETTING_KEYS = [...DELIVERY_SETTING_KEYS, ACTIVITY_SURFACE_HIDDEN_KIND_KEYS.desktop_overlay] as const;
export const HOME_WIDGET_ACTIVITY_DELIVERY_SETTING_KEYS = [...DELIVERY_SETTING_KEYS, ACTIVITY_SURFACE_HIDDEN_KIND_KEYS.home_widget] as const;
export const IOS_ACTIVITY_DELIVERY_SETTING_KEYS = [...HOME_WIDGET_ACTIVITY_DELIVERY_SETTING_KEYS,
    ACTIVITY_SURFACE_HIDDEN_KIND_KEYS.live_activity] as const;

/**
 * Persisted Account settings bytes for one Home. Mirrors the canonical delivery
 * plan owner's input type so a caller can hand through either the parsed Account
 * settings or a settings-shaped record.
 */
export type ExactHomeAccountSettings = Partial<AccountSettings> | Readonly<Record<string, unknown>>;

/**
 * Persisted Account settings for one exact `serverId` + `accountId` scope.
 *
 * `null` means this device cannot currently name the Account that owns that Home,
 * so every Activity channel fails closed for it. The active Home's Account policy
 * is never a substitute: switching Homes must not retarget another Home's
 * delivery, privacy, or enrollment behavior.
 */
export type ExactHomeAccountSettingsResolver =
    (serverId: string | null | undefined) => Partial<AccountSettings> | null;

/**
 * The one exact-Home Account settings read behind every delivery decision.
 *
 * `null` fails closed: an unnamed Account, an unwritten scope, or persistence
 * that has never held a synchronized version must never fall back to another
 * Home's policy. Routed (non-React) consumers — the Expo foreground handler —
 * call this directly with a scope resolved by the credential-scope owner.
 */
export function readExactHomeAccountSettings(
    scope: ServerAccountScope | null | undefined,
): Partial<AccountSettings> | null {
    if (!scope || readAccountSettingsPersistenceMutationToken(scope) === null) return null;
    const persisted = loadAccountSettings(scope);
    if (persisted.version === null) return null;
    return accountSettingsParse(persisted.settings);
}

/**
 * The single exact-Home Account settings subscription shared by local
 * notifications, the iOS Activity surfaces, Live Activity remote enrollment and
 * badge composition. Device/platform overrides stay device-global and are
 * composed separately by the canonical delivery-plan owner.
 */
export function useExactHomeAccountSettings(
    audienceScopes: ReadonlyMap<string, ServerAccountScope> | undefined,
    consumedKeys: readonly (keyof Settings)[] = DELIVERY_SETTING_KEYS,
): ExactHomeAccountSettingsResolver {
    const scopes = React.useMemo(() => {
        const unique = new Map<string, ServerAccountScope>();
        for (const scope of audienceScopes?.values() ?? []) {
            unique.set(serverAccountScopeKeySuffix(scope), scope);
        }
        return [...unique.values()].sort((left, right) => (
            left.serverId.localeCompare(right.serverId) || left.accountId.localeCompare(right.accountId)
        ));
    }, [audienceScopes]);
    const scopesKey = serverAccountScopeListKey(scopes);
    const keysKey = JSON.stringify(consumedKeys);
    const subscribe = React.useCallback((listener: () => void) => {
        const releases = scopes.map(scope => subscribeAccountSettingsPersistenceMutations(listener, {
            scope, keys: consumedKeys,
        }));
        return () => releases.forEach(release => release());
    }, [scopesKey, keysKey]);
    const [previousSettings] = React.useState(() => ({ current: new Map<string, {
        token: string | null;
        keysKey: string;
        settings: Partial<AccountSettings> | null;
    }>() }));
    const readSnapshot = React.useCallback(() => {
        const next: typeof previousSettings.current = new Map();
        for (const scope of scopes) {
            const key = serverAccountScopeKeySuffix(scope);
            const token = readAccountSettingsPersistenceMutationToken(scope);
            const previous = previousSettings.current.get(key);
            if (previous?.token === token && previous.keysKey === keysKey) {
                next.set(key, previous);
            } else {
                const parsed = readExactHomeAccountSettings(scope);
                const selected: Partial<AccountSettings> | null = parsed === null ? null
                    : Object.fromEntries(consumedKeys.map(setting => [setting, parsed[setting]]));
                next.set(key, { token, keysKey, settings: retainDeep(previous?.settings, selected) });
            }
        }
        previousSettings.current = next;
        // Snapshot only consumed facts, so an unrelated parent render also
        // preserves the selected policy after an unrelated envelope write.
        return JSON.stringify([...next].map(([key, entry]) => [key, entry.settings]));
    }, [scopesKey, keysKey]);
    const persistenceSnapshot = React.useSyncExternalStore(subscribe, readSnapshot, readSnapshot);
    const settingsByScope = React.useMemo(() => new Map([...previousSettings.current].map(
        ([key, entry]) => [key, entry.settings],
    )), [persistenceSnapshot]);

    return React.useCallback((serverId: string | null | undefined) => {
        const normalizedServerId = typeof serverId === 'string' ? serverId.trim() : '';
        if (!normalizedServerId) return null;
        const scope = audienceScopes?.get(normalizedServerId);
        return scope ? settingsByScope.get(serverAccountScopeKeySuffix(scope)) ?? null : null;
    }, [audienceScopes, settingsByScope]);
}

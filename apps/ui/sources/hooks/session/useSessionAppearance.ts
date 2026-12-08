import * as React from 'react';
import { getStorage, useStorage } from '@/sync/domains/state/storageStore';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import { ALWAYS_ACTIVE, useActiveGatedExternalStore, type ActiveSignal } from '@/utils/react/activeGatedExternalStore';
import type { SessionAppearanceColor } from '@/sync/domains/session/organization/appearanceColor';
import { buildSessionOrganizationLabelKey, buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';
import { createCustomSessionAppearanceColorsSelector, selectSessionAppearanceColor, selectEffectiveSessionAppearanceColor, selectSessionAppearancesSupported, type SessionAppearanceSelectorState } from '@/sync/store/selectors/sessionAppearance';

type SessionAppearanceHookOptions = Readonly<{ enabled?: boolean }>;
const NO_CUSTOM_COLORS: readonly `#${string}`[] = Object.freeze([]);
function useEnabledStorageSelection<T>(enabled: boolean, select: (state: SessionAppearanceSelectorState) => T, inert: T): T {
    return useStorage(React.useCallback(state => enabled ? select(state) : inert, [enabled, inert, select]));
}

export function useSessionAppearancesSupported(serverId: string | null | undefined, options?: SessionAppearanceHookOptions): boolean {
    const select = React.useCallback((state: SessionAppearanceSelectorState) => selectSessionAppearancesSupported(state, serverId), [serverId]);
    return useEnabledStorageSelection(options?.enabled !== false, select, false);
}

export function useSessionOwnAppearanceColor(serverId: string | null | undefined, sessionId: string, options?: SessionAppearanceHookOptions): SessionAppearanceColor | null {
    const select = React.useCallback((state: SessionAppearanceSelectorState) => serverId ? selectSessionAppearanceColor(state, { serverId, sessionId }) : null, [serverId, sessionId]);
    return useEnabledStorageSelection(options?.enabled !== false, select, null);
}

/** A list row's colour: while its surface's data demand is off it keeps the colour it last showed. */
export function useEffectiveSessionAppearanceColor(serverId: string | null | undefined, sessionId: string, workspaceKey?: string | null, gate: ActiveSignal = ALWAYS_ACTIVE): SessionAppearanceColor | null {
    const store = getStorage();
    const scope = React.useMemo<StorageSubscriptionScope | null>(() => {
        if (!serverId) return null;
        const sessionKey = buildSessionOrganizationSessionKey(serverId, sessionId);
        if (!workspaceKey) {
            return { sessionOrganizationAppearancesBySessionKey: [sessionKey] };
        }
        const labelKey = buildSessionOrganizationLabelKey({ serverId, labelKind: 'workspace', scopeKey: workspaceKey });
        return {
            sessionOrganizationAppearancesBySessionKey: [sessionKey],
            sessionOrganizationLabelsByLabelKey: [labelKey],
        };
    }, [serverId, sessionId, workspaceKey]);
    const subscribe = React.useCallback(
        (listener: () => void) => (scope ? store.subscribe(listener, scope) : () => {}),
        [scope, store],
    );
    const getSnapshot = React.useCallback(
        () => (serverId ? selectEffectiveSessionAppearanceColor(store.getState(), { serverId, sessionId, workspaceKey }) : null),
        [serverId, sessionId, store, workspaceKey],
    );
    return useActiveGatedExternalStore(gate, subscribe, getSnapshot);
}

export function useCustomSessionAppearanceColors(serverId?: string | null, options?: SessionAppearanceHookOptions): readonly `#${string}`[] {
    const selector = React.useMemo(() => createCustomSessionAppearanceColorsSelector(serverId), [serverId]);
    return useEnabledStorageSelection(options?.enabled !== false, selector, NO_CUSTOM_COLORS);
}

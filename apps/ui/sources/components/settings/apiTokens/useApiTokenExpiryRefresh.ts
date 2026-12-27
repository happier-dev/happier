import type { Dispatch, SetStateAction } from 'react';

import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { fireAndForget } from '@/utils/system/fireAndForget';

import type { ApiTokenSettingsController, ApiTokenSettingsToken } from './apiTokenSettingsController';
import { useApiTokenSettingsClock } from './useApiTokenSettingsClock';

/** Reconcile deadlines crossed while viewed or before the surface becomes active again. */
export function useApiTokenExpiryRefresh(
    tokens: readonly ApiTokenSettingsToken[],
    active: boolean,
    controller: ApiTokenSettingsController,
    setPendingExpiry?: Dispatch<SetStateAction<string | null>>,
): number {
    const onTick = useEventCallback((previousNowMs: number, nowMs: number) => {
        const expiresAt = tokens.find(token => {
            if (token.expiresAt === null) return false;
            const expiryMs = Date.parse(token.expiresAt);
            return previousNowMs < expiryMs && expiryMs <= nowMs;
        })?.expiresAt;
        if (!expiresAt) return;

        setPendingExpiry?.(expiresAt);
        const refresh = controller.refreshAfterChange();
        fireAndForget(setPendingExpiry
            ? refresh.finally(() => setPendingExpiry(pending => pending === expiresAt ? null : pending))
            : refresh, { tag: 'ApiTokenExpiryRefresh' });
    });

    return useApiTokenSettingsClock(tokens, active, onTick);
}

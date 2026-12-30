import * as React from 'react';

import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { fireAndForget } from '@/utils/system/fireAndForget';

import type { ApiTokenSettingsController, ApiTokenSettingsToken } from './apiTokenSettingsController';
import { useApiTokenSettingsClock } from './useApiTokenSettingsClock';

/** Reconcile deadlines crossed while viewed or before the surface becomes active again. */
export function useApiTokenExpiryRefresh(
    tokens: readonly ApiTokenSettingsToken[],
    active: boolean,
    controller: ApiTokenSettingsController,
): number {
    const [pendingNowMs, setPendingNowMs] = React.useState<number | null>(null);
    const onTick = useEventCallback((previousNowMs: number, nowMs: number) => {
        const crossedExpiry = tokens.some(token => {
            if (token.expiresAt === null) return false;
            const expiryMs = Date.parse(token.expiresAt);
            return previousNowMs < expiryMs && expiryMs <= nowMs;
        });
        if (!crossedExpiry) return;

        setPendingNowMs(previousNowMs);
        fireAndForget(controller.refreshAfterChange().finally(() => {
            setPendingNowMs(pending => pending === previousNowMs ? null : pending);
        }), { tag: 'ApiTokenExpiryRefresh' });
    });

    const nowMs = useApiTokenSettingsClock(tokens, active, onTick);
    return pendingNowMs ?? nowMs;
}

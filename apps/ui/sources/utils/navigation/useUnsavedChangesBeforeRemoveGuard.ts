import { usePreventRemove } from 'expo-router/build/react-navigation/native/index';
import * as React from 'react';
import { useDestinationFocus, useDestinationInstanceKey } from '@/components/appShell/workspace/DestinationInstanceHost';
import { installPageUnloadGuard } from './pageUnloadGuard';
import { useActiveUnsavedChangesGuard } from './useActiveUnsavedChangesGuard';

import {
    type ActiveUnsavedChangesGuard,
    runUnsavedChangesGuard,
    isBackwardRouteRemovalAction,
    isRouteRemovalSpentOnPage,
} from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';
import type { UnsavedChangesDecision } from '@/utils/ui/promptUnsavedChangesAlert';
import { useDetailsTabNavigationKey } from '@/components/appShell/panes/details/workspace/detailsTabLifetime';

export type { UnsavedChangesDecision };

export function useUnsavedChangesBeforeRemoveGuard(params: Readonly<{
    enabled?: boolean;
    focused?: boolean;
    ignoreRef?: React.MutableRefObject<boolean>;
    isDirty: boolean;
    isDirtyRef: React.MutableRefObject<boolean>;
    requestDecision: () => Promise<UnsavedChangesDecision>;
    onDiscard?: () => void | Promise<void>;
    onSave?: () => boolean | Promise<boolean>;
    continueOnSave?: boolean;
    onHistoryLeave?: () => void | Promise<void>;
    canLeaveHistoryWithoutDiscard?: () => boolean;
    /** Flush an editor-owned pending value before the dirty decision is read. */
    prepareGuard?: () => void | Promise<void>;
    /** Read pending editor state synchronously when the browser is about to leave. */
    readDirtyOnUnload?: () => boolean;
    /** Install the remove interceptor even before React draft state is dirty. */
    interceptWhenClean?: boolean;
    onContinue: (action: unknown) => void;
    tag: string;
}>) {
    const {
        enabled: enabledParam,
        ignoreRef,
        isDirty,
        isDirtyRef,
        requestDecision,
        onDiscard,
        onSave,
        continueOnSave,
        onHistoryLeave,
        canLeaveHistoryWithoutDiscard,
        prepareGuard,
        readDirtyOnUnload,
        interceptWhenClean,
        onContinue,
        tag,
    } = params;
    const enabled = enabledParam ?? true;
    const tabId = useDestinationInstanceKey();
    const mountedTabId = useDetailsTabNavigationKey(tabId ?? '');
    const hosted = mountedTabId !== '';
    const destinationFocused = useDestinationFocus();
    const [pendingContinuation, setPendingContinuation] = React.useState<Readonly<{
        action: unknown;
        resolve: () => void;
        reject: (error: unknown) => void;
    }> | null>(null);
    const guard = React.useMemo<ActiveUnsavedChangesGuard>(() => ({
        isDirtyRef,
        ignoreRef,
        requestDecision,
        prepareGuard,
        onDiscard,
        onSave,
        continueOnSave,
        onHistoryLeave,
        canLeaveHistoryWithoutDiscard,
        tabId,
        tag,
    }), [
        continueOnSave,
        onHistoryLeave,
        canLeaveHistoryWithoutDiscard,
        ignoreRef,
        isDirtyRef,
        onDiscard,
        onSave,
        prepareGuard,
        requestDecision,
        tabId,
        tag,
    ]);

    const handlePreventedRemove = React.useCallback((event: Readonly<{
        data: Readonly<{ action: unknown }>;
    }>) => {
        const action = event.data.action;
        fireAndForget(Promise.resolve(runUnsavedChangesGuard(
            { ...guard, requestDecision: async () => isRouteRemovalSpentOnPage(action) ? 'keepEditing' : guard.requestDecision() },
            () => new Promise<void>((resolve, reject) => {
                setPendingContinuation({ action, resolve, reject });
            }),
            guard.canLeaveHistoryWithoutDiscard && isBackwardRouteRemovalAction(action) ? 'history' : undefined,
        )), { tag });
    }, [
        guard,
        tag,
    ]);

    useActiveUnsavedChangesGuard({
        navigation: null,
        guard,
        enabled,
        focused: destinationFocused && params.focused !== false,
        tabId: mountedTabId || null,
    });

    // Ownership is fixed for a mounted body; hosted views are outside the native Stack.
    // eslint-disable-next-line react-hooks/rules-of-hooks
    if (!hosted) usePreventRemove(
        enabled
            && pendingContinuation === null
            && !ignoreRef?.current
            && (isDirty || interceptWhenClean === true),
        handlePreventedRemove,
    );

    const continuedRef = React.useRef<typeof pendingContinuation>(null);
    React.useEffect(() => {
        // A render while the guard is still released must not dispatch the same action twice.
        if (!pendingContinuation || continuedRef.current === pendingContinuation) return;
        continuedRef.current = pendingContinuation;

        // This effect must stay after usePreventRemove so React Navigation commits
        // its disabled removal guard before the action it blocked is redispatched.
        try {
            onContinue(pendingContinuation.action);
            pendingContinuation.resolve();
        } catch (error) {
            pendingContinuation.reject(error);
        }
        // Expo Router queues the action and decides in a later render whether the page may go. A guard that is back by
        // then blocks it while the draft still reads dirty, and the page stays. A transition renders after the queued
        // action, or together with it, so only a page that stayed is guarded again.
        React.startTransition(() => setPendingContinuation(null));
    }, [onContinue, pendingContinuation]);

    React.useEffect(() => {
        if (!enabled || ignoreRef?.current || (!isDirty && !readDirtyOnUnload)) return;
        return installPageUnloadGuard(() => !ignoreRef?.current && (readDirtyOnUnload?.() ?? isDirtyRef.current));
    }, [enabled, ignoreRef, isDirty, isDirtyRef, readDirtyOnUnload]);

    return React.useCallback((continueExit: () => void = () => {}) => runUnsavedChangesGuard(guard, continueExit), [guard]);
}

import * as React from 'react';

import { Modal } from '@/modal';
import { t } from '@/text';
import { sync } from '@/sync/sync';
import {
    claimPendingNotificationQuickPrompt,
    completePendingNotificationQuickPrompt,
    peekPendingNotificationQuickPrompt,
    releasePendingNotificationQuickPrompt,
    subscribePendingNotificationQuickPrompt,
    type PendingNotificationQuickPrompt,
} from '@/sync/domains/pending/pendingNotificationQuickPrompt';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { getActiveServerUrl } from '@/sync/domains/server/serverProfiles';
import { createServerUrlComparableKey } from '@/sync/domains/server/url/serverUrlCanonical';

/**
 * A quick prompt belongs to the Home and Account that delivered its
 * notification. Consuming it after a later Home switch would send the text to
 * an identically named session elsewhere, so the intent stays untouched until
 * the target scope is the active one.
 */
function isTargetScopeActive(intent: PendingNotificationQuickPrompt): boolean {
    if (!intent.serverUrl) return true;
    const activeServerUrl = getActiveServerUrl();
    if (!activeServerUrl) return false;
    if (createServerUrlComparableKey(activeServerUrl) !== createServerUrlComparableKey(intent.serverUrl)) {
        return false;
    }
    if (intent.accountId && getActiveServerAccountScope()?.accountId !== intent.accountId) {
        return false;
    }
    return true;
}

export function usePendingNotificationQuickPromptAutoSend(params: Readonly<{
    sessionId: string;
    sessionPresent: boolean;
    isDataReady: boolean;
}>): void {
    const pending = React.useSyncExternalStore(
        subscribePendingNotificationQuickPrompt,
        peekPendingNotificationQuickPrompt,
        peekPendingNotificationQuickPrompt,
    );
    const inFlightRef = React.useRef(false);
    const mountedRef = React.useRef(true);

    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const send = React.useCallback((intent: PendingNotificationQuickPrompt) => {
        inFlightRef.current = true;
        void (async () => {
            try {
                // sendMessage owns hydration and session-encryption readiness and
                // uses localId as the idempotency key for every retry of this gesture.
                await sync.sendMessage(intent.sessionId, intent.prompt, undefined, undefined, {
                    localId: intent.localId,
                });
                completePendingNotificationQuickPrompt(intent.localId);
            } catch {
                releasePendingNotificationQuickPrompt(intent.localId);
                if (!mountedRef.current) return;
                Modal.alert(t('common.error'), t('notifications.quickPromptSendFailed'), [
                    { text: t('common.cancel'), style: 'cancel' },
                    {
                        text: t('common.retry'),
                        onPress: () => {
                            if (inFlightRef.current) return;
                            const retried = claimPendingNotificationQuickPrompt({ sessionId: intent.sessionId });
                            if (!retried) return;
                            send(retried);
                        },
                    },
                ]);
            } finally {
                inFlightRef.current = false;
            }
        })();
    }, []);

    React.useEffect(() => {
        if (inFlightRef.current) return;
        if (!params.isDataReady || !params.sessionPresent) return;
        if (!pending || pending.sessionId !== params.sessionId) return;
        if (!isTargetScopeActive(pending)) return;
        const claimed = claimPendingNotificationQuickPrompt({ sessionId: params.sessionId });
        if (!claimed) return;
        send(claimed);
    }, [params.isDataReady, params.sessionId, params.sessionPresent, pending, send]);
}

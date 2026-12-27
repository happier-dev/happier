import * as React from 'react';
import { useActivityFollowRulesByServerId } from '@/activity/source/activityPersonalSessionMembership';
import { readActivityPersonalRuleSnapshot } from '@/activity/source/readActivitySessionRulePolicies';
import { beginSessionReminderViewing } from '@/sync/ops/sessionOrganization/sessionReminderViewing';

import {
    beginSessionViewingActivation,
    clearManualUnreadHold,
    endSessionViewingActivation,
    shouldSuppressAutomaticMarkViewed,
} from '@/sync/domains/session/readState/sessionManualUnreadHold';
import { sync } from '@/sync/sync';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { isAppAttended, subscribeToRuntimeActiveChange } from '@/utils/runtime/isRuntimeActive';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { runAfterInteractionsWithFallback } from '@/utils/timing/runAfterInteractionsWithFallback';
import { normalizeSessionAddress, type SessionAddress } from '@/sync/domains/session/sessionAddress';

const SESSION_VIEWED_SEQ_CHANGE_MARK_DELAY_MS = 250;

export type UseSessionViewedLifecycleInput = Readonly<{
    address: SessionAddress;
    visibleReadSeq: number | null;
    surfaceFocused: boolean;
    /** An unseen answer of a conversation the Agent keeps: it moves no position the read cursor could follow. */
    unseenProgress?: string | null;
}>;

function normalizeVisibleReadSeq(value: number | null): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    return Math.max(0, Math.trunc(value));
}

export function useSessionViewedLifecycle(input: UseSessionViewedLifecycleInput): void {
    const address = normalizeSessionAddress(input.address.serverId, input.address.sessionId);
    const serverId = address?.serverId ?? '';
    const sessionId = address?.sessionId ?? '';
    const personalFollowRulesByServerId = useActivityFollowRulesByServerId();
    const ruleSnapshot = readActivityPersonalRuleSnapshot({ personalFollowRulesByServerId }, serverId);
    const readyRuleSnapshot = ruleSnapshot?.status === 'ready' ? ruleSnapshot : undefined;
    // The snapshot also changes with every accepted event, which must not end this viewing.
    const readyRuleSnapshotRef = React.useRef(readyRuleSnapshot);
    readyRuleSnapshotRef.current = readyRuleSnapshot;
    const rulesReady = readyRuleSnapshot !== undefined;
    const openedWithRulesRef = React.useRef(false);
    const markViewedTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const lastMarkedRef = React.useRef<{ sessionSeq: number } | null>(null);
    const pendingMarkRef = React.useRef<{ sessionSeq: number } | null>(null);
    const activationIdRef = React.useRef<number | null>(null);
    const visibleReadSeqRef = React.useRef<number | null>(null);
    const activeViewingSeqRef = React.useRef<{
        serverId: string;
        sessionId: string;
        activationId: number;
        visibleReadSeq: number | null;
    } | null>(null);
    const currentVisibleReadSeq = normalizeVisibleReadSeq(input.visibleReadSeq);
    visibleReadSeqRef.current = currentVisibleReadSeq;
    const unseenProgress = input.unseenProgress ?? null;
    const unseenProgressRef = React.useRef(unseenProgress);
    unseenProgressRef.current = unseenProgress;
    const openedWithProgressRef = React.useRef<string | null>(null);

    const clearDelayedMark = React.useCallback(() => {
        if (markViewedTimeoutRef.current) {
            clearTimeout(markViewedTimeoutRef.current);
            markViewedTimeoutRef.current = null;
        }
        pendingMarkRef.current = null;
    }, []);

    const markSessionViewed = React.useCallback((opts: { sessionSeq: number; activationId: number | null }) => {
        const sessionSeq = normalizeVisibleReadSeq(opts.sessionSeq);
        // What arrives behind another window is still unread; returning to this one marks it.
        if (sessionSeq === null || !isAppAttended()) return;
        if (shouldSuppressAutomaticMarkViewed({
            sessionId,
            sessionSeq,
            activationId: opts.activationId,
        })) {
            return;
        }
        const rules = readyRuleSnapshotRef.current;
        fireAndForget(
            sync.markSessionViewed({ serverId, sessionId }, {
                sessionSeq,
                ...(rules ? { personalFollowRulesByServerId: { [serverId]: rules } } : {}),
            }).then(acknowledged => {
                if (acknowledged) clearManualUnreadHold({ sessionId, activationId: opts.activationId });
            }),
            { tag: 'SessionView.markSessionViewed' },
        );
    }, [serverId, sessionId]);

    React.useLayoutEffect(() => {
        const active = activeViewingSeqRef.current;
        if (active?.serverId === serverId && active.sessionId === sessionId) {
            active.visibleReadSeq = currentVisibleReadSeq;
        }
    }, [currentVisibleReadSeq, serverId, sessionId]);

    React.useEffect(() => {
        if (!input.surfaceFocused) return;

        if (!serverId || !sessionId) return;
        const activationId = beginSessionViewingActivation(sessionId);
        activationIdRef.current = activationId;
        const initialVisibleSeq = visibleReadSeqRef.current;
        activeViewingSeqRef.current = {
            serverId,
            sessionId,
            activationId,
            visibleReadSeq: initialVisibleSeq,
        };
        lastMarkedRef.current = initialVisibleSeq === null ? null : { sessionSeq: initialVisibleSeq };
        // Opening marks what is there already; only a later answer needs its own mark.
        openedWithProgressRef.current = initialVisibleSeq === null ? null : unseenProgressRef.current;
        openedWithRulesRef.current = readyRuleSnapshotRef.current !== undefined;
        const cancelMarkViewed = initialVisibleSeq === null
            ? () => {}
            : runAfterInteractionsWithFallback(() => {
                markSessionViewed({ sessionSeq: initialVisibleSeq, activationId });
            });

        return () => {
            const activeViewingSeq = activeViewingSeqRef.current;
            const activeViewingSeqMatches = activeViewingSeq?.serverId === serverId
                && activeViewingSeq.sessionId === sessionId
                && activeViewingSeq.activationId === activationId;
            const sessionSeqAtBlur = activeViewingSeqMatches ? activeViewingSeq.visibleReadSeq : initialVisibleSeq;
            if (activeViewingSeqMatches) {
                activeViewingSeqRef.current = null;
            }
            cancelMarkViewed();
            clearDelayedMark();
            if (sessionSeqAtBlur !== null && !shouldSuppressAutomaticMarkViewed({
                sessionId,
                sessionSeq: sessionSeqAtBlur,
                activationId,
            })) {
                runAfterInteractionsWithFallback(() => {
                    markSessionViewed({ sessionSeq: sessionSeqAtBlur, activationId });
                });
            }
            endSessionViewingActivation(sessionId, activationId);
            if (activationIdRef.current === activationId) {
                activationIdRef.current = null;
            }
        };
    }, [clearDelayedMark, input.surfaceFocused, markSessionViewed, serverId, sessionId]);

    React.useEffect(() => {
        if (!input.surfaceFocused) {
            clearDelayedMark();
            return;
        }

        const sessionSeq = normalizeVisibleReadSeq(input.visibleReadSeq);
        if (sessionSeq === null) return;
        const last = lastMarkedRef.current;
        if (last && last.sessionSeq >= sessionSeq) return;
        const pending = pendingMarkRef.current;
        if (pending && pending.sessionSeq >= sessionSeq) return;

        if (shouldSuppressAutomaticMarkViewed({
            sessionId,
            sessionSeq,
            activationId: activationIdRef.current,
        })) {
            return;
        }

        clearDelayedMark();
        pendingMarkRef.current = { sessionSeq };
        const activationId = activationIdRef.current;
        markViewedTimeoutRef.current = setTimeout(() => {
            markViewedTimeoutRef.current = null;
            pendingMarkRef.current = null;
            lastMarkedRef.current = { sessionSeq };
            markSessionViewed({ sessionSeq, activationId });
        }, SESSION_VIEWED_SEQ_CHANGE_MARK_DELAY_MS);

        return clearDelayedMark;
    }, [clearDelayedMark, input.visibleReadSeq, input.surfaceFocused, markSessionViewed, sessionId]);

    React.useEffect(() => {
        if (!input.surfaceFocused || unseenProgress === null || openedWithProgressRef.current === unseenProgress) return;
        markSessionViewed({ sessionSeq: visibleReadSeqRef.current ?? 0, activationId: activationIdRef.current });
    }, [input.surfaceFocused, markSessionViewed, unseenProgress]);

    React.useEffect(() => {
        // Rules that load after the opening can be what makes this Session tracked.
        if (!input.surfaceFocused || !rulesReady || openedWithRulesRef.current || visibleReadSeqRef.current === null) return;
        openedWithRulesRef.current = true;
        markSessionViewed({ sessionSeq: visibleReadSeqRef.current, activationId: activationIdRef.current });
    }, [input.surfaceFocused, markSessionViewed, rulesReady]);

    React.useEffect(() => {
        if (!input.surfaceFocused || !serverId || !sessionId) return;
        return subscribeHomeAccountChange(event => {
            if (event.source !== 'connected' || event.firstConnect || visibleReadSeqRef.current === null) return;
            markSessionViewed({ sessionSeq: visibleReadSeqRef.current, activationId: activationIdRef.current });
        }, { serverIds: [serverId], reconnect: 'refresh' });
    }, [input.surfaceFocused, markSessionViewed, serverId, sessionId]);

    React.useEffect(() => {
        if (!input.surfaceFocused || !serverId || !sessionId) return;
        const address = { serverId, sessionId };
        let endReminderViewing = isAppAttended() ? beginSessionReminderViewing(address) : undefined;
        const stopWatching = subscribeToRuntimeActiveChange(() => {
            if (!isAppAttended()) {
                endReminderViewing?.();
                endReminderViewing = undefined;
                return;
            }
            if (endReminderViewing) return;
            endReminderViewing = beginSessionReminderViewing(address);
            if (visibleReadSeqRef.current === null && unseenProgressRef.current === null) return;
            // Nothing is sent when the Home already has this position.
            markSessionViewed({ sessionSeq: visibleReadSeqRef.current ?? 0, activationId: activationIdRef.current });
        }, { includeWindowFocus: true });
        return () => {
            stopWatching();
            endReminderViewing?.();
        };
    }, [input.surfaceFocused, markSessionViewed, serverId, sessionId]);
}

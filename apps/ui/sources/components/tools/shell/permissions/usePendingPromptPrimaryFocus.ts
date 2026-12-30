import * as React from 'react';
import { matchesPendingRequestOccurrence, type PendingRequestOccurrenceFacts } from '@happier-dev/session-core/pending';
import { restoreFocusToBestTarget, type FocusReturnTarget } from '@/keyboard/focusReturn';
import { useOptionalSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { usePendingNavigationLanding, markSessionPendingAnswer, moveOnFromSessionAnswer, type PendingNavigationLanding } from '@/activity/source/pendingNavigationRuntime';
import type { SessionTranscriptSource } from '@/components/sessions/transcript/source/types';

/** Match the canonical landing to the mounted prompt placement, not a duplicate answer surface. */
export function usePendingPromptLanding(requestId: string | null, messageId?: string, facts?: PendingRequestOccurrenceFacts, allowSettledTranscript = false): PendingNavigationLanding | null {
    const source = useOptionalSessionTranscriptSource();
    const address = normalizeSessionAddress(source?.serverId, source?.sessionId);
    const landing = usePendingNavigationLanding(requestId === null ? null : address, requestId ?? undefined);
    const placement = messageId ? 'transcript' : 'prompt';
    if (!landing || landing.focusTarget !== placement) return null;
    const exact = landing.matchTranscript === 'exact';
    if (landing.state !== 'pending' && !(exact && messageId && allowSettledTranscript)) return null;
    if (!facts && exact) return null;
    if (facts && (exact || !allowSettledTranscript) && !matchesPendingRequestOccurrence(landing.occurrence,
        { ...landing.address, requestId: landing.requestId, ...facts })) return null;
    return landing;
}

/** Focus the real answer control after it mounts; focusing never chooses or submits an answer. */
export function usePendingPromptPrimaryFocus(requestId: string | null, enabled: boolean, messageId?: string, facts?: PendingRequestOccurrenceFacts) {
    const landing = usePendingPromptLanding(requestId, messageId, facts);
    const presented = useLayoutPresentationActive();
    const nodeRef = React.useRef<unknown>(null);
    const focusedToken = React.useRef<number | null>(null);
    // Retained destinations receive their landing before they are revealed.
    // A hidden host cannot take focus, so leave that intent unconsumed until presentation.
    const token = enabled && presented && landing?.state === 'pending' ? landing.token : null;
    const focus = React.useCallback(() => {
        const node = nodeRef.current;
        if (token === null || token === focusedToken.current || !node || typeof node !== 'object') return;
        const didRequestFocus = restoreFocusToBestTarget({ current: node as FocusReturnTarget });
        if (didRequestFocus) focusedToken.current = token;
    }, [token]);
    const ref = React.useCallback((node: unknown) => {
        // Suspense/hydration can detach a retained answer and reattach it for
        // the same landing. Its previous focus belongs to the detached host.
        if (node !== nodeRef.current) focusedToken.current = null;
        nodeRef.current = node;
        focus();
    }, [focus]);
    React.useEffect(focus, [focus]);
    return ref;
}

/** Successful responses reach the one app-shell Next owner with the surface they were given on. */
export function markTranscriptPromptAnswered(source: SessionTranscriptSource, requestId: string,
    options?: PendingRequestOccurrenceFacts & Readonly<{ moveOn?: boolean }>): void {
    const address = normalizeSessionAddress(source.serverId, source.sessionId);
    if (!address) return;
    markSessionPendingAnswer(address, requestId, source.answerSurface, options);
}

/** A set's answers held their move; its Send moves on once, after every answer in it settled. */
export function moveOnFromTranscriptAnswers(source: SessionTranscriptSource): void {
    const address = normalizeSessionAddress(source.serverId, source.sessionId);
    if (address) moveOnFromSessionAnswer(address, source.answerSurface);
}

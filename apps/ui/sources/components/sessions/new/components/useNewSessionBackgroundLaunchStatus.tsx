import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import type { SessionInstrumentStripConnectionStatus } from '@/components/sessions/agentInput/instrumentStrip/SessionInstrumentStrip';
import { newSessionBackgroundLaunches, readRouteSessionId, useNewSessionBackgroundLaunches } from '@/components/sessions/new/modules/newSessionBackgroundLaunches';
import { isRetryableNewSessionFirstTurn } from '@/components/sessions/pending/pendingMessageVisualState';
import { resolveSessionStartFailureNotice } from '@/components/sessions/startFailure/sessionStartFailureNotice';
import { readSessionRouteServerId } from '@/hooks/session/sessionRouteServerScope';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { createSessionListPresentationSource, readSessionListPresentationPendingFlags } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { useStorage } from '@/sync/domains/state/storage';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';
import { readSessionDisplayTitleField } from '@/sync/state/selectors';
import { useActiveServerAccountScope, useSession, useSessionListRowSelector, useSessionOpenApproval } from '@/sync/store/hooks';
import { t } from '@/text';

const EMPTY_PENDING: readonly PendingMessage[] = [];
const EMPTY_STORAGE_SCOPE = Object.freeze({});

function readListRowWaiting(row: SessionListRenderableSession | null): boolean {
    if (!row) return false;
    const pending = readSessionListPresentationPendingFlags(createSessionListPresentationSource(row));
    return pending.hasPendingPermissionRequests || pending.hasPendingUserActionRequests;
}

export function useNewSessionLaunchWaitingStatus(
    serverId: string | null | undefined,
    sessionId: string,
    href: string | null,
    openSession: ((href: string) => void) | undefined,
): SessionInstrumentStripConnectionStatus | undefined {
    const { theme } = useUnistyles();
    const listRowWaiting = useSessionListRowSelector(serverId, sessionId, readListRowWaiting);
    const openApproval = useSessionOpenApproval(serverId, sessionId);
    const waiting = listRowWaiting || openApproval !== null;
    return React.useMemo(() => {
        if (!waiting || !href || !openSession) return undefined;
        return {
            text: t('approvals.waitingForYou'),
            color: theme.colors.text.primary,
            dotColor: theme.colors.state.attention.foreground,
            transitionKey: `waiting:${href}`,
            action: {
                label: t('common.open'),
                onPress: () => openSession(href),
                testID: 'new-session-docked-open',
            },
        };
    }, [href, openSession, theme, waiting]);
}

/**
 * The composer's line about launches that left it behind: starting, one that waits for its person, the
 * Session just started with its title once it has one and Open, or why one failed and the way back to its draft.
 */
export function useNewSessionBackgroundLaunchStatus(actions: Readonly<{
    openSession: (href: string) => void;
    openDraft: (draftId: string) => void;
}>): SessionInstrumentStripConnectionStatus | undefined {
    const { theme } = useUnistyles();
    const { starting, latest } = useNewSessionBackgroundLaunches();
    const href = latest?.kind === 'started' ? latest.href : null;
    const receiptServerId = React.useMemo(() => href ? readSessionRouteServerId({
        serverId: new URL(href, 'https://internal.invalid').searchParams.get('serverId'),
    }) : null, [href]);
    const serverId = useActiveServerAccountScope(undefined, receiptServerId === null)?.serverId;
    const launchServerId = receiptServerId ?? serverId;
    const sessionId = (href && readRouteSessionId(href)) || '';
    const session = useSession(sessionId, launchServerId);
    const waitingStatus = useNewSessionLaunchWaitingStatus(launchServerId, sessionId, href, actions.openSession);
    const title = session ? readSessionDisplayTitleField(session).value : null;
    // The launch settles its first message failed with the typed reason: then the Session did not start,
    // and the row says why instead of a success it never had (R75), with the way back to its kept draft.
    const sessionPendingScope = React.useMemo(
        () => (sessionId ? { sessionPending: [sessionId] as const } : EMPTY_STORAGE_SCOPE),
        [sessionId],
    );
    const unsettledFirstTurn = useStorage(
        (state) => (sessionId
            ? (state.sessionPending[sessionId]?.messages ?? EMPTY_PENDING)
                .find((message) => message.pendingLaunch?.state === 'failed' || isRetryableNewSessionFirstTurn(message))
            : undefined),
        sessionPendingScope,
    ) ?? null;
    const launchFailure = unsettledFirstTurn?.pendingLaunch ?? null;
    // The Session started without its first message: the line says so, and the Session keeps the text, the reason and Send again.
    const firstTurnNotice = unsettledFirstTurn && isRetryableNewSessionFirstTurn(unsettledFirstTurn)
        ? t(unsettledFirstTurn.pendingLaunch.state === 'failed'
            ? 'newSession.initialInputRejectedTitle' : 'newSession.initialInputNotConfirmedTitle') : null;
    // The Session's start-failure banner is the one voice for why it did not start; the receipt repeats its words.
    const startFailure = session
        ? resolveSessionStartFailureNotice({ issue: session.lastRuntimeIssue, sessionActive: session.active === true, session }) : null;
    const failureText = startFailure?.message ?? firstTurnNotice ?? (launchFailure?.state === 'failed' ? launchFailure.message : null);
    const { openSession, openDraft } = actions;
    return React.useMemo(() => {
        const failure = latest?.kind === 'failed' ? latest
            : latest?.kind === 'started' && launchFailure?.state === 'failed' && launchFailure.draftId
                ? { message: failureText ?? launchFailure.message, draftId: launchFailure.draftId } : null;
        if (failure) {
            const { draftId } = failure;
            const openUnusedSession = 'recovery' in failure && failure.recovery
                ? { ...failure.recovery, testID: 'new-session-start-failure-open-session' } : undefined;
            return {
                text: failure.message,
                wrapText: true,
                color: theme.colors.text.primary,
                dotColor: theme.colors.state.danger.foreground,
                transitionKey: `failed:${failure.message}`,
                action: draftId ? {
                    label: t('sessionDrafts.continueEditing'),
                    onPress: () => { newSessionBackgroundLaunches.dismiss(); openDraft(draftId); },
                    testID: 'new-session-started-open-draft',
                } : openUnusedSession,
                secondaryAction: draftId ? openUnusedSession : undefined,
            };
        }
        if (waitingStatus) return waitingStatus;
        if (starting > 0) {
            return {
                text: t('sessionDrafts.startingInBackground'),
                color: theme.colors.text.secondary,
                dotColor: theme.colors.text.secondary,
                isPulsing: true,
                transitionKey: 'starting',
            };
        }
        if (latest?.kind === 'started') {
            return {
                // The receipt keeps saying it started once the title arrives; Open is the one way to watch it.
                text: failureText ?? (title ? t('sessionDrafts.startedTitled', { title }) : t('session.transcriptNavigation.sessionStarted')),
                color: theme.colors.text.primary,
                // An unconfirmed first message needs a look; only a known failure is red.
                dotColor: failureText === null ? theme.colors.state.success.foreground
                    : !startFailure && unsettledFirstTurn?.pendingLaunch?.state === 'unresolved'
                        ? theme.colors.state.attention.foreground : theme.colors.state.danger.foreground,
                transitionKey: latest.href,
                action: {
                    label: t('common.open'),
                    onPress: () => openSession(latest.href),
                    testID: 'new-session-docked-open',
                },
            };
        }
        return undefined;
    }, [failureText, latest, launchFailure, openDraft, openSession, startFailure, starting, theme, title, unsettledFirstTurn, waitingStatus]);
}

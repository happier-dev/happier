import * as React from 'react';

import { DEFAULT_PENDING_REQUESTED_ACTION_V1, type PendingMessageRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { resolveSessionBusySendBehavior, type SessionBusySendBehavior } from '@happier-dev/protocol/actions/settings/accountSettingBindings';
import { SessionDraftRecipientValueV1Schema, SessionDraftSessionMessagingValueV1Schema, type SessionDraftRecipientValueV1, type SessionDraftSessionMessagingValueV1 } from '@happier-dev/protocol/drafts/sessionDrafts';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import type { ParticipantRecipientV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';

import type { SessionParticipantTarget } from '@/sync/domains/session/participants/participantTargets';
import {
    isParticipantRecipientAvailable,
    participantRecipientsMatch,
} from '@/sync/domains/input/participants/resolveParticipantRoutedSend';
import {
    type ServerAccountScopeLifetime,
} from '@/sync/domains/scope/serverAccountScope';
import {
    getSessionDraftSnapshot,
    SESSION_MESSAGING_DRAFT_FIELD_PATH,
    subscribeSessionDraft,
    writeExistingSessionDraft,
} from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { getSessionDraftDocumentField } from '@/sync/ops/sessionDrafts/sessionDraftDocumentFields';
import { readExecutionRunRequestedAction } from '@/sync/domains/input/participants/executionRunRequestedAction';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { useSetting } from '@/sync/domains/state/storage';

const RUN_SEND_DEFAULT = {
    add_to_turn: { v: 1, kind: 'steer_if_active' },
    wait_for_turn: { v: 1, kind: 'enqueue' },
    interrupt: { v: 1, kind: 'send_now' },
} as const satisfies Record<SessionBusySendBehavior, PendingMessageRequestedActionV1>;

type PersistedRoutingSnapshot = Readonly<{
    enabled: boolean;
    rawRecipient: unknown;
    rawDelivery: unknown;
    rawSessionMessage: unknown;
    parsedRouting: SessionDraftRecipientValueV1 | null;
    requestedAction: PendingMessageRequestedActionV1;
    parsedSessionMessage: SessionDraftSessionMessagingValueV1 | null;
}>;

const DISABLED_ROUTING_SNAPSHOT: PersistedRoutingSnapshot = Object.freeze({
    enabled: false,
    rawRecipient: null,
    rawDelivery: null,
    rawSessionMessage: null,
    parsedRouting: null,
    requestedAction: DEFAULT_PENDING_REQUESTED_ACTION_V1,
    parsedSessionMessage: null,
});

export type SessionRecipientDraftPersistence = Readonly<{
    sessionId: string | null | undefined;
    surface: 'mainComposer';
}>;

export function useSessionRecipientState(params: Readonly<{
    targets: readonly SessionParticipantTarget[];
    /** Recipients that are gone for good; the others that aren't in `targets` may come back. */
    endedRecipients?: readonly ParticipantRecipientV1[];
    autoRecipient: ParticipantRecipientV1 | null;
    accountLifetime?: ServerAccountScopeLifetime | null;
    draftPersistence?: SessionRecipientDraftPersistence;
}>): Readonly<{
    recipient: ParticipantRecipientV1 | null;
    /** The recipient is still the person's choice, but nothing sent to it now would reach it. */
    recipientUnreachable: boolean;
    /** Unreachable for good: waiting doesn't help. */
    recipientEnded: boolean;
    didManualOverride: boolean;
    setManualRecipient: (next: ParticipantRecipientV1 | null) => void;
    clearPersistedManualRecipient: () => void;
    executionRunRequestedAction: PendingMessageRequestedActionV1;
    setExecutionRunRequestedAction: (next: PendingMessageRequestedActionV1) => void;
    /** A choice counts for the one message it was sent with; a choice made since then stays. */
    clearSentExecutionRunRequestedAction: (sent: PendingMessageRequestedActionV1) => void;
    restoreSentExecutionRunRequestedAction: (sent: PendingMessageRequestedActionV1) => void;
    sessionMessage: SessionDraftSessionMessagingValueV1 | null;
    setSessionMessage: (next: SessionDraftSessionMessagingValueV1 | null) => void;
    clearPersistedSessionMessage: () => void;
    scmDiffSummaryDiscussion: Extract<NonNullable<SessionDraftRecipientValueV1>, { mode: 'scm_diff_summary' }>['target'] | null;
    /** Removes the stop a walkthrough question is about; the question still goes to the walkthrough. */
    clearScmDiffSummaryStops: () => void;
}> {
    const scope = params.accountLifetime?.isCurrent() === true
        ? params.accountLifetime.scope
        : null;
    const scopeIsCurrent = React.useCallback(() => (
        params.accountLifetime?.isCurrent() === true
    ), [params.accountLifetime]);
    const persistedSessionId = normalizeSessionId(params.draftPersistence?.sessionId);
    const persistenceEnabled = params.draftPersistence?.surface === 'mainComposer' && persistedSessionId !== null;
    const subscribeToRouting = React.useCallback((listener: () => void) => {
        if (!scope || !scopeIsCurrent() || !persistenceEnabled || !persistedSessionId) return () => undefined;
        return subscribeSessionDraft(scope, { kind: 'session', sessionId: persistedSessionId }, listener);
    }, [persistedSessionId, persistenceEnabled, scope, scopeIsCurrent]);
    const snapshotCacheRef = React.useRef<PersistedRoutingSnapshot>(DISABLED_ROUTING_SNAPSHOT);
    const readRoutingSnapshot = React.useCallback((): PersistedRoutingSnapshot => {
        if (!scope || !scopeIsCurrent() || !persistenceEnabled || !persistedSessionId) {
            snapshotCacheRef.current = DISABLED_ROUTING_SNAPSHOT;
            return DISABLED_ROUTING_SNAPSHOT;
        }
        const snapshot = getSessionDraftSnapshot(scope, { kind: 'session', sessionId: persistedSessionId });
        const routing = snapshot?.document.target.kind === 'session' ? snapshot.document.target.routing : null;
        const rawRecipient = routing?.recipient.value ?? null;
        const rawDelivery = routing?.executionRunDelivery.value ?? null;
        const rawSessionMessage = getSessionDraftDocumentField(
            snapshot?.document ?? null,
            SESSION_MESSAGING_DRAFT_FIELD_PATH,
        )?.value ?? null;

        const prev = snapshotCacheRef.current;
        if (
            prev.enabled
            && Object.is(prev.rawRecipient, rawRecipient)
            && Object.is(prev.rawDelivery, rawDelivery)
            && Object.is(prev.rawSessionMessage, rawSessionMessage)
        ) {
            return prev;
        }

        const nextRawRecipient = prev.enabled ? retainDeep(prev.rawRecipient, rawRecipient) : rawRecipient;
        const nextRawDelivery = prev.enabled ? retainDeep(prev.rawDelivery, rawDelivery) : rawDelivery;
        const nextRawSessionMessage = prev.enabled ? retainDeep(prev.rawSessionMessage, rawSessionMessage) : rawSessionMessage;

        if (
            prev.enabled
            && Object.is(prev.rawRecipient, nextRawRecipient)
            && Object.is(prev.rawDelivery, nextRawDelivery)
            && Object.is(prev.rawSessionMessage, nextRawSessionMessage)
        ) {
            return prev;
        }

        const parsedRouting = prev.enabled && Object.is(prev.rawRecipient, nextRawRecipient)
            ? prev.parsedRouting
            : (() => {
                const parsed = SessionDraftRecipientValueV1Schema.safeParse(nextRawRecipient);
                return parsed.success ? parsed.data : null;
            })();
        const requestedAction = prev.enabled && Object.is(prev.rawDelivery, nextRawDelivery)
            ? prev.requestedAction
            : readExecutionRunRequestedAction(nextRawDelivery);
        const parsedSessionMessage = prev.enabled && Object.is(prev.rawSessionMessage, nextRawSessionMessage)
            ? prev.parsedSessionMessage
            : (() => {
                const parsed = SessionDraftSessionMessagingValueV1Schema.safeParse(nextRawSessionMessage);
                return parsed.success ? parsed.data : null;
            })();

        const next: PersistedRoutingSnapshot = {
            enabled: true,
            rawRecipient: nextRawRecipient,
            rawDelivery: nextRawDelivery,
            rawSessionMessage: nextRawSessionMessage,
            parsedRouting,
            requestedAction,
            parsedSessionMessage,
        };
        snapshotCacheRef.current = next;
        return next;
    }, [persistedSessionId, persistenceEnabled, scope, scopeIsCurrent]);
    const routingSnapshot = React.useSyncExternalStore(
        subscribeToRouting,
        readRoutingSnapshot,
        readRoutingSnapshot,
    );
    const persistedRouting = routingSnapshot.parsedRouting;
    const persistedSessionMessage = routingSnapshot.parsedSessionMessage;
    const [ephemeralSessionMessage, setEphemeralSessionMessage] = React.useState<Readonly<{
        lifetime: ServerAccountScopeLifetime | null | undefined;
        sessionId: string | null;
        value: SessionDraftSessionMessagingValueV1 | null;
    }> | null>(null);
    const sessionMessage = persistenceEnabled
        ? persistedSessionMessage
        : params.accountLifetime && !scopeIsCurrent()
            ? null
            : ephemeralSessionMessage && ephemeralSessionMessage.lifetime === params.accountLifetime && ephemeralSessionMessage.sessionId === persistedSessionId
                ? ephemeralSessionMessage.value
                : null;
    const scmDiffSummaryDiscussion = persistedRouting?.mode === 'scm_diff_summary' ? persistedRouting.target : null;
    const [manualRecipient, setManualRecipientState] = React.useState<ParticipantRecipientV1 | null>(null);
    const [didManualOverride, setDidManualOverride] = React.useState(false);
    const messageSendMode = useSetting('sessionMessageSendMode');
    const busySteerSendPolicy = useSetting('sessionBusySteerSendPolicy');
    const busySendBehavior = resolveSessionBusySendBehavior({ messageSendMode, busySteerSendPolicy });
    const [executionRunRequestedAction, setExecutionRunRequestedAction] = React.useState<PendingMessageRequestedActionV1 | null>(null);
    const applyHydratedRecipient = React.useCallback((
        next: ParticipantRecipientV1 | null,
        nextDidManualOverride: boolean,
    ) => {
        setManualRecipientState((current) => {
            if (current === null || next === null) return current === next ? current : next;
            return participantRecipientsMatch(current, next) ? current : next;
        });
        setDidManualOverride((current) => (
            current === nextDidManualOverride ? current : nextDidManualOverride
        ));
    }, []);

    React.useEffect(() => {
        if (!routingSnapshot.enabled) return;

        const persistedRecipient = routingSnapshot.parsedRouting;
        const nextRequestedAction = routingSnapshot.rawDelivery === null ? null : routingSnapshot.requestedAction;
        setExecutionRunRequestedAction((current) => (
            current?.kind === nextRequestedAction?.kind ? current : nextRequestedAction
        ));

        if (persistedRecipient === null) {
            applyHydratedRecipient(null, false);
            return;
        }

        applyHydratedRecipient(persistedRecipient.recipient, true);
    }, [applyHydratedRecipient, persistedSessionId, persistenceEnabled, routingSnapshot, scope]);

    const effectiveRecipient = React.useMemo(() => {
        if (persistedRouting?.mode === 'scm_diff_summary') return persistedRouting.recipient;
        if (persistedRouting?.recipient?.kind === 'execution_run') return persistedRouting.recipient;
        if (manualRecipient) return manualRecipient;
        if (didManualOverride) return null;
        const auto = params.autoRecipient;
        if (!auto) return null;
        if (!isParticipantRecipientAvailable({ targets: params.targets, recipient: auto })) return null;
        return auto;
    }, [didManualOverride, manualRecipient, params.autoRecipient, params.targets, persistedRouting]);

    // The roster says who may be chosen now; it never undoes a choice, or the message would go to the parent Agent.
    // Pending decides whether a Run can take one.
    const recipientUnreachable = effectiveRecipient !== null && effectiveRecipient.kind !== 'execution_run'
        && !isParticipantRecipientAvailable({ targets: params.targets, recipient: effectiveRecipient });

    const recipientEnded = recipientUnreachable
        && (params.endedRecipients ?? []).some(ended => participantRecipientsMatch(ended, effectiveRecipient));

    const setManualRecipient = React.useCallback((next: ParticipantRecipientV1 | null) => {
        setDidManualOverride(true);
        setManualRecipientState(next);
        if (persistenceEnabled && persistedSessionId && scope && scopeIsCurrent()) {
            writeExistingSessionDraft({
                scope,
                sessionId: persistedSessionId,
                patch: {
                    routing: {
                        recipient: StrictJsonValueSchema.parse({ mode: 'manual', recipient: next }),
                    },
                },
            });
        }
    }, [persistedSessionId, persistenceEnabled, scope, scopeIsCurrent]);

    const clearPersistedManualRecipient = React.useCallback(() => {
        setDidManualOverride(false);
        setManualRecipientState(null);
        if (persistenceEnabled && persistedSessionId && scope && scopeIsCurrent()) {
            writeExistingSessionDraft({
                scope,
                sessionId: persistedSessionId,
                patch: { routing: { recipient: null } },
            });
        }
    }, [persistedSessionId, persistenceEnabled, scope, scopeIsCurrent]);

    const clearScmDiffSummaryStops = React.useCallback(() => {
        if (persistedRouting?.mode !== 'scm_diff_summary' || !persistedRouting.target.stopIds) return;
        if (!persistenceEnabled || !persistedSessionId || !scope || !scopeIsCurrent()) return;
        const { stopIds: _stopIds, ...target } = persistedRouting.target;
        writeExistingSessionDraft({
            scope,
            sessionId: persistedSessionId,
            patch: { routing: { recipient: StrictJsonValueSchema.parse({ ...persistedRouting, target }) } },
        });
    }, [persistedRouting, persistedSessionId, persistenceEnabled, scope, scopeIsCurrent]);

    const setPersistedExecutionRunRequestedAction = React.useCallback((next: PendingMessageRequestedActionV1) => {
        setExecutionRunRequestedAction(next);
        if (persistenceEnabled && persistedSessionId && scope && scopeIsCurrent()) {
            writeExistingSessionDraft({
                scope,
                sessionId: persistedSessionId,
                patch: { routing: { executionRunRequestedAction: StrictJsonValueSchema.parse(next) } },
            });
        }
    }, [persistedSessionId, persistenceEnabled, scope, scopeIsCurrent]);

    const clearSentExecutionRunRequestedAction = React.useCallback((sent: PendingMessageRequestedActionV1) => {
        setExecutionRunRequestedAction((current) => current === sent ? null : current);
    }, []);

    const restoreSentExecutionRunRequestedAction = React.useCallback((sent: PendingMessageRequestedActionV1) => {
        setExecutionRunRequestedAction(current => current ?? sent);
    }, []);

    const setSessionMessage = React.useCallback((next: SessionDraftSessionMessagingValueV1 | null) => {
        if (params.accountLifetime && !scopeIsCurrent()) return;
        const value = next === null ? null : SessionDraftSessionMessagingValueV1Schema.parse(next);
        if (persistenceEnabled) {
            if (!persistedSessionId || !scope || !scopeIsCurrent()) return;
            writeExistingSessionDraft({ scope, sessionId: persistedSessionId, patch: { sessionMessaging: value } });
            return;
        }
        setEphemeralSessionMessage({ lifetime: params.accountLifetime, sessionId: persistedSessionId, value });
    }, [params.accountLifetime, persistedSessionId, persistenceEnabled, scope, scopeIsCurrent]);
    const clearPersistedSessionMessage = React.useCallback(() => setSessionMessage(null), [setSessionMessage]);

    return {
        recipient: effectiveRecipient,
        recipientUnreachable,
        recipientEnded,
        didManualOverride: scmDiffSummaryDiscussion !== null || didManualOverride,
        scmDiffSummaryDiscussion,
        clearScmDiffSummaryStops,
        setManualRecipient,
        clearPersistedManualRecipient,
        executionRunRequestedAction: executionRunRequestedAction ?? RUN_SEND_DEFAULT[busySendBehavior],
        setExecutionRunRequestedAction: setPersistedExecutionRunRequestedAction,
        clearSentExecutionRunRequestedAction,
        restoreSentExecutionRunRequestedAction,
        sessionMessage,
        setSessionMessage,
        clearPersistedSessionMessage,
    };
}

function normalizeSessionId(sessionId: string | null | undefined): string | null {
    if (typeof sessionId !== 'string') return null;
    const trimmed = sessionId.trim();
    return trimmed.length > 0 ? trimmed : null;
}

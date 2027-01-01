import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { isActionOutcomeUnknownErrorCodeV1, projectUnexpectedActionFailureV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { hasTerminalPrimaryTurnStatusV1 } from '@happier-dev/protocol/sessions/awareness/runtime';
import { readSessionManagerSessionIdV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { readSessionComposerMessageAdmission } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { SessionQuestionContextV1, SessionQuestionHandlerV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';

import { useHydrateSession } from '@/hooks/session/useHydrateSessionForRoute';
import { randomUUID } from '@/platform/randomUUID';
import { buildComposerSessionReferenceSelection } from '@/sync/domains/input/composerReferenceSelection';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import type { Session } from '@/sync/domains/state/storageTypes';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { useSessionListRowSelector, useSessionSelector } from '@/sync/store/hooks';
import { useObservedWorkerDirectionReport } from '@/sync/store/useObservedWorkerDirectionReport';
import { t } from '@/text';
import { deriveTranscriptInteractionFromSession } from '@/utils/sessions/deriveTranscriptInteraction';
import { getSessionName } from '@/utils/sessions/sessionUtils';

import { useQuestionForm, type QuestionFormRequest, type QuestionPresentation, type TellLeadDraft } from './useQuestionForm';

export type TellLeadOfferInput = Readonly<{
    home: ServerAccountScope | null;
    workerSessionId: string;
    request: QuestionFormRequest;
    context?: SessionQuestionContextV1;
    /** Supply only the committed occurrence's shareable answer in words. */
    answer: Readonly<{
        question: string;
        answer: string;
        choiceValue?: string;
        decisions?: readonly Readonly<{ answer: string; choiceValue?: string }>[];
    }> | null;
    /** The matched completed request's completedAt. Separate from its occurrence key. */
    answerCommittedAt?: number | null;
    answeredBy?: SessionQuestionHandlerV1;
    /** The App acknowledged this occurrence here. Covers unknown author or turn facts. */
    answeredHere?: boolean;
    initialText?: string;
    presentation?: QuestionPresentation;
}>;

export function changesWorkerDirection(context: Pick<SessionQuestionContextV1, 'type' | 'assumption' | 'recommendation'> | undefined, answer: string, choiceValue?: string): boolean {
    const words = answer.trim();
    if (!words || context?.type === 'blocked') return false;
    const choice = choiceValue?.trim();
    return ![context?.assumption, context?.recommendation].some(fact => {
        const baseline = fact?.trim();
        return Boolean(baseline && (baseline === words || baseline === choice));
    });
}

export type TellLeadOffer = Readonly<{
    leadSessionId: string;
    leadName: string;
    suggestedNote: Readonly<{ question: string; answer: string }>;
    opened: boolean;
    status: Exclude<TellLeadDraft['status'], 'closed'>;
    text: string;
    failureReason?: string;
    open(): void;
    setText(text: string): void;
    send(): Promise<void>;
    dismiss(): void;
}>;

/** Use the worker Turn only to decide how long an unopened offer is relevant. */
function isTellLeadOfferTimely(
    session: Pick<Session, 'latestTurnId' | 'latestTurnStatus' | 'latestTurnStatusObservedAt' | 'sessionTurns'>,
    requestTurnId: string | undefined,
    committedAt: number | null | undefined,
): boolean | null {
    const latestTurnId = session.latestTurnId ?? session.sessionTurns?.latestTurnId;
    const turns = session.sessionTurns?.turns;
    const latestTurn = turns?.find(turn => turn.turnId === latestTurnId);
    const latestStatus = session.latestTurnStatus ?? latestTurn?.status;
    if (requestTurnId && requestTurnId === latestTurnId
        && (latestStatus === 'in_progress' || latestStatus === 'waiting')) return true;

    if (committedAt == null) return null;
    const latestEnd = hasTerminalPrimaryTurnStatusV1(latestStatus)
        ? latestTurn?.terminalAt ?? session.latestTurnStatusObservedAt : null;
    // Prefer the worker's own terminal time over the Home's status observation.
    if (latestEnd != null && latestEnd > committedAt) return false;
    if (turns?.some(turn => turn.terminalAt != null && turn.terminalAt > committedAt)) return false;
    return latestEnd != null ? true : null;
}

function canEditDraft(draft: TellLeadDraft | undefined): boolean {
    return !draft || draft.status === 'idle' || draft.status === 'failed';
}

async function sendTellLeadNote(home: ServerAccountScope, leadSessionId: string, worker: Readonly<{ id: string; title: string }>, text: string): Promise<TellLeadDraft> {
    const failure = (status: 'failed' | 'unconfirmed', reason: unknown): TellLeadDraft => ({
        status, text, failureReason: resolveActionExecutionErrorMessage(reason, t('common.requestFailed')),
    });
    try {
        const localId = randomUUID();
        const { token, payload } = buildComposerSessionReferenceSelection(worker);
        const execute = createFrontDoorActionExecute();
        const result = await execute(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
            sessionId: leadSessionId, message: `${text}\n\n${token}`, localId, reply: 'none',
            requestedAction: { v: 1, kind: 'send_now' },
            structuredInput: { v: 1, mentions: [{ ...payload, token }] },
        }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: home.serverId, expectedAccountId: home.accountId });
        if (!result.ok) return failure(isActionOutcomeUnknownErrorCodeV1(result.errorCode) ? 'unconfirmed' : 'failed', result);
        if (ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success) {
            return { status: 'unconfirmed', text };
        }
        const admission = readSessionComposerMessageAdmission(result.result);
        if (admission.kind === 'accepted') {
            return admission.receipt.status === 'held' ? failure('unconfirmed', admission.receipt) : { status: 'sent' };
        }
        return admission.receipt?.status === 'rejected' ? failure('failed', admission.receipt)
            : failure('unconfirmed', admission.receipt ?? projectUnexpectedActionFailureV1(null));
    } catch (error) {
        return failure('unconfirmed', error);
    }
}

export function useTellLeadOffer(input: TellLeadOfferInput): TellLeadOffer | null {
    const { home, workerSessionId, request, context, answer, answerCommittedAt, answeredBy, answeredHere,
        presentation = 'transcript' } = input;
    const serverId = home?.serverId;
    const answeredByViewer = answeredBy?.kind === 'person' && answeredBy.accountId
        ? answeredBy.accountId === home?.accountId
        : (!answeredBy || answeredBy.kind === 'person') && answeredHere === true;
    const candidate = Boolean(home && answer && answeredByViewer
        && (answer.decisions ?? [answer]).some(decision => changesWorkerDirection(context, decision.answer, decision.choiceValue)));
    const worker = useSessionSelector(candidate ? workerSessionId : '', candidate ? serverId : null, useShallow(session => {
        const managerId = readSessionManagerSessionIdV1(session);
        if (!session || !managerId) return null;
        return { id: session.id, managerId, timely: isTellLeadOfferTimely(session, request.turnId, answerCommittedAt),
            title: getSessionName(session, serverId, { snapshotOnly: true }) };
    }));
    const report = useObservedWorkerDirectionReport({
        workerAddress: worker ? normalizeSessionAddress(serverId, worker.id) : null,
        leadSessionId: worker?.managerId ?? '',
        occurrence: request.createdAt === null ? null : {
            kind: 'question_answer', requestId: request.id, turnId: request.turnId, createdAt: request.createdAt,
        },
    });
    const { state, update, tellLeadReady, rememberTellLeadDisposition } = useQuestionForm(
        home, workerSessionId, request, Boolean(worker?.managerId), presentation, 'tellLead',
    );
    const draft = state.tellLead;
    const draftForLead = draft?.leadSessionId == null || draft.leadSessionId === worker?.managerId ? draft : undefined;
    React.useLayoutEffect(() => {
        if (!worker || !draft || draftForLead || !canEditDraft(draft)) return;
        update(current => current.tellLead === draft ? { ...current, tellLead: undefined } : current);
    }, [worker, draft, draftForLead, update]);

    const timely = worker?.timely === true || (worker?.timely === null && answeredHere);
    const mayShow = draftForLead?.opened === true || (timely && report === null);
    const leadSessionId = tellLeadReady && mayShow && draft?.status !== 'closed' && (draftForLead || canEditDraft(draft))
        ? worker?.managerId ?? '' : '';
    const detail = useSessionSelector(leadSessionId, leadSessionId ? serverId : null, useShallow(session => session && {
        canWrite: deriveTranscriptInteractionFromSession(session).canSendMessages,
        name: getSessionName(session, serverId),
    }));
    const row = useSessionListRowSelector(leadSessionId ? serverId : null, leadSessionId, useShallow(session => session?.access && {
        canWrite: deriveTranscriptInteractionFromSession(session).canSendMessages,
        name: getSessionName(session, serverId),
    }));
    const lead = row ?? detail;
    useHydrateSession(lead ? '' : leadSessionId, 'question-card.tell-lead', {
        serverId, hydrateMessages: false, includeTurnsProjection: false,
    });
    const canWrite = lead?.canWrite === true;
    const token = React.useMemo(() => (canWrite && leadSessionId ? {} : null), [canWrite, leadSessionId, update]);
    const activeToken = React.useRef(token);
    const submittingToken = React.useRef<typeof token>(null);
    React.useLayoutEffect(() => {
        activeToken.current = token;
        return () => { activeToken.current = null; };
    }, [token]);

    const status = draftForLead?.status ?? 'idle';
    if (!token || !home || !answer || !worker || !lead || status === 'closed'
        || (status === 'sent' && submittingToken.current !== token)) return null;
    const initialText = input.initialText ?? '';
    const opened = draftForLead?.opened === true;

    return {
        leadSessionId,
        leadName: lead.name,
        suggestedNote: { question: answer.question, answer: answer.answer },
        status,
        opened,
        failureReason: draftForLead?.failureReason,
        text: draftForLead?.text ?? initialText,
        open() {
            if (activeToken.current !== token) return;
            update(current => canEditDraft(current.tellLead) && !current.tellLead?.opened
                ? { ...current, tellLead: { status: 'idle', ...current.tellLead, leadSessionId, opened: true } }
                : current);
        },
        setText(text) {
            if (activeToken.current !== token) return;
            update(current => canEditDraft(current.tellLead)
                ? { ...current, tellLead: { status: 'idle', leadSessionId, opened: true, text } } : current);
        },
        async send() {
            if (activeToken.current !== token) return;
            let submitted: (TellLeadDraft & { text: string }) | undefined;
            update(current => {
                const text = current.tellLead?.text ?? initialText;
                if (!canEditDraft(current.tellLead) || !text.trim()) return current;
                submitted = { status: 'sending', leadSessionId, opened: true, text };
                submittingToken.current = token;
                return { ...current, tellLead: submitted };
            });
            if (!submitted) return;
            const outcome = await sendTellLeadNote(home, leadSessionId, worker, submitted.text);
            update(current => current.tellLead === submitted
                ? { ...current, tellLead: { ...outcome, leadSessionId, opened: true } } : current);
            if (outcome.status !== 'failed') rememberTellLeadDisposition();
        },
        dismiss() {
            if (activeToken.current !== token) return;
            update(current => canEditDraft(current.tellLead) ? { ...current, tellLead: { status: 'closed' } } : current);
        },
    };
}

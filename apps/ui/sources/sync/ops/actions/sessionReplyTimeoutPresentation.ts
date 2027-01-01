import {
    readSessionReplyTimeoutFailureDetailsV1,
    type SessionMessageSendResultV1,
} from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { resolveResumeFailurePresentation } from '@/sync/domains/session/resume/resolveResumeFailurePresentation';
import { t } from '@/text';

export function readSessionReplyTimeoutDisposition(failure: unknown) {
    const timeout = readSessionReplyTimeoutFailureDetailsV1(failure);
    if (!timeout) return;
    const kind = timeout.inputMessageRef ? 'received' : timeout.waitingBehindBlockedMessage ? 'blocked' : 'queued';
    return { kind, admission: timeout.admission };
}

export function describeSessionReplyTimeout(
    timeout: NonNullable<ReturnType<typeof readSessionReplyTimeoutDisposition>>,
    title?: string,
): string {
    const noAnswer = t('session.askRecord.noAnswerYet');
    if (timeout.kind === 'received') {
        return `${title ? `${t('session.askRecord.sentTo')} ${title}` : t('session.askRecord.sent')}. ${noAnswer}`;
    }
    return describeQueuedSessionSend(timeout.admission, title, timeout.kind === 'blocked', noAnswer);
}

export function describeQueuedSessionSend(
    message: Extract<SessionMessageSendResultV1, { status: 'accepted' | 'alreadyAccepted' }>,
    title: string | undefined,
    blocked: boolean,
    afterAdmission?: string,
): string {
    const queued = message.status === 'accepted'
        ? t('voiceSurface.sessionSendQueued', { title })
        : t('voiceSurface.sessionSendAlreadyQueued', { title });
    const reason = blocked ? t('voiceSurface.sessionSendBehindBlockedMessage') : undefined;
    const startFailure = 'startFailure' in message ? describeSessionSendResumeFailure(message.startFailure) : undefined;
    if (!reason && !startFailure && !afterAdmission) return queued;
    return [(!reason || title || afterAdmission) && `${queued}.`, reason, startFailure, afterAdmission].filter(Boolean).join(' ');
}

export function describeSessionSendResumeFailure(errorDetail: unknown): string {
    const fallback = t('session.resumeFailed');
    const failure = resolveResumeFailurePresentation({ errorCode: 'resume_failed', errorDetail }, fallback);
    return 'message' in failure ? failure.message : fallback;
}

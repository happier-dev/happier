import type { SessionPendingRequest } from '@happier-dev/session-core/pending';
import { readSessionManagerSessionIdV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';

import { isInboxSessionStatusOnly, readInboxSessionTitle } from '@/components/inbox/sessionAttention/inboxSessionPrivacy';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { readSessionPresentationInputDisplay, readSessionPresentationInputRelations, type SessionRelationRecord } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { isQuestionForPerson, summarizeQuestion, type QuestionSummary } from './questionSummary';

export type HomeQuestionFacts = Readonly<{
    address: SessionAddress;
    sessionTitle: string;
    summary: QuestionSummary;
    request: SessionPendingRequest;
    route: ReturnType<typeof buildScopedSessionRouteHref>;
    leadId: string | null;
}>;

export function buildHomeQuestionFacts(address: SessionAddress, accountId: string, session: SessionRelationRecord,
    request: SessionPendingRequest): HomeQuestionFacts | null {
    if (!isQuestionForPerson(request, accountId)) return null;
    const display = readSessionPresentationInputDisplay(session);
    if (isInboxSessionStatusOnly(display, address.serverId)) return null;
    const summary = summarizeQuestion(request);
    if (!summary.questionCount) return null;
    return { address, sessionTitle: readInboxSessionTitle(display, address.serverId), summary, request,
        route: buildScopedSessionRouteHref(address),
        leadId: readSessionManagerSessionIdV1(readSessionPresentationInputRelations(session)) };
}

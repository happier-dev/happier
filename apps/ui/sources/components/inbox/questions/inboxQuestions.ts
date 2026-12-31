import * as React from 'react';
import { pendingRequestOccurrenceFacts, pendingRequestOccurrenceKey } from '@happier-dev/session-core/pending';

import { isRequestHeldByPerson } from '@/activity/presentation/questionSummary';
import { rankPendingRequest } from '@/activity/presentation/rankPendingOccurrences';
import { questionSetExclusion, type QuestionSetMember } from '@/components/tools/renderers/workflow/questionSet';
import type { InboxModel } from '@/hooks/inbox/useInboxModel';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import {
    readSessionListPresentationDisplay,
    readSessionPresentationControl,
    readSessionPresentationInputDisplay,
} from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { compareInboxNeedsYouRanks, inboxNeedsYouGroupOf, inboxNeedsYouSections } from '../inboxItemSelection';
import type { InboxItem } from '../inboxItems';
import { isInboxSessionStatusOnly, readInboxSessionTitle } from '../sessionAttention/inboxSessionPrivacy';

export type InboxQuestion = Readonly<{
    itemKey: string;
    member: QuestionSetMember;
    /** Somebody else, such as the lead, answers it now. Only the person's own pick of its row takes it along. */
    heldElsewhere?: true;
}>;
export type InboxQuestionModel = Pick<InboxModel, 'sessionCandidates' | 'sessionPresentation' | 'order'>;

type InboxQuestionEntry = InboxQuestionModel['sessionPresentation']['sessionsNeedingAttention'][number];

function displayFor(entry: InboxQuestionEntry) {
    const source = entry.candidate.presentationSource;
    return entry.requestSession
        ?? (source ? readSessionListPresentationDisplay(source) : readSessionPresentationInputDisplay(entry.candidate.session));
}

/** The questions one Session row asks that a person may answer or pass on from the Inbox. */
export function readInboxEntryQuestions(entry: InboxQuestionEntry, address: QuestionSetMember['address']): readonly QuestionSetMember[] {
    const accountId = readCurrentServerCredentialAccountScopeLifetime(address.serverId)?.scope.accountId;
    if (!accountId) return [];
    const display = displayFor(entry);
    if (isInboxSessionStatusOnly(display, address.serverId)) return [];
    const sessionTitle = readInboxSessionTitle(display, address.serverId);
    const requests = entry.pendingUserActions.filter(request => !questionSetExclusion(request));
    if (requests.length === 0) return [];
    const session = entry.requestSession ?? readSessionPresentationControl({
        record: entry.candidate.session, serverId: address.serverId, baseSession: entry.candidate.presentationSource?.baseSession,
    });
    return requests.map(request => ({
        key: pendingRequestOccurrenceKey({ ...address, accountId, requestId: request.id, ...pendingRequestOccurrenceFacts(request) }),
        address, request, sessionTitle, session,
    }));
}

/** Every question in the order the Inbox asks for them: the most urgent first, also between two Sessions with several each. */
export function projectInboxQuestions(items: readonly InboxItem[], model: InboxQuestionModel): readonly InboxQuestion[] {
    const entries = new Map(model.sessionPresentation.sessionsNeedingAttention.flatMap(entry => {
        const { candidate } = entry;
        const serverId = candidate.address?.serverId ?? candidate.serverId;
        return serverId ? [[sessionAddressKey({ serverId, sessionId: candidate.sessionId }), entry] as const] : [];
    }));
    const ranked: Readonly<{ question: InboxQuestion; rank: Parameters<typeof compareInboxNeedsYouRanks>[0] }>[] = [];
    const seen = new Set<string>();
    for (const section of inboxNeedsYouSections(items, model.order)) {
        for (const item of section.items) {
            if (item.focus.kind !== 'session' || item.source.kind !== 'session' || !item.focus.serverId) continue;
            const address = { serverId: item.focus.serverId, sessionId: item.focus.id };
            const entry = entries.get(sessionAddressKey(address));
            if (!entry?.pendingUserActions.length) continue;
            const accountId = readCurrentServerCredentialAccountScopeLifetime(address.serverId)?.scope.accountId ?? '';
            for (const member of readInboxEntryQuestions(entry, address)) {
                const { key, request } = member;
                if (seen.has(key)) continue;
                seen.add(key);
                ranked.push({
                    question: { itemKey: item.key, member, ...(isRequestHeldByPerson(request, accountId) ? {} : { heldElsewhere: true as const }) },
                    rank: { ...rankPendingRequest(request), ...address,
                        group: inboxNeedsYouGroupOf({ ...item, type: request.questionV1?.type ?? 'decision' }) },
                });
            }
        }
    }
    return ranked.sort((left, right) => compareInboxNeedsYouRanks(left.rank, right.rank, model.order)).map(({ question }) => question);
}

export function useInboxQuestions(items: readonly InboxItem[], model: InboxQuestionModel): readonly InboxQuestion[] {
    const { order, sessionPresentation, sessionCandidates } = model;
    const recordingVisibility = useSessionRecordingVisibility();
    return React.useMemo(() => projectInboxQuestions(items, { order, sessionPresentation, sessionCandidates })
        .filter(({ member }) => recordingVisibility(member.address)),
    [items, order, sessionPresentation, sessionCandidates, recordingVisibility]);
}

export function filterInboxQuestionsToFirstHome(questions: readonly InboxQuestion[]): readonly InboxQuestion[] {
    const serverId = questions[0]?.member.address.serverId;
    return serverId ? questions.filter(({ member }) => areServerProfileIdentifiersEquivalent(member.address.serverId, serverId)) : questions;
}

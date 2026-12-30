import * as React from 'react';

import { questionSet } from '@/components/tools/renderers/workflow/questionSet';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import type { InboxItem } from '../inboxItems';
import { useInboxQuestions, type InboxQuestionModel } from './inboxQuestions';

/** Mount once with the open window, independently of whether the Inbox itself is visible. */
export function useSyncOpenInboxQuestions(items: readonly InboxItem[], model: InboxQuestionModel, ready: boolean): void {
    const questions = useInboxQuestions(items, model);
    const { pendingRequestHydrationTargets, sessionsNeedingAttention } = model.sessionPresentation;
    const recordingVisibility = useSessionRecordingVisibility();
    React.useEffect(() => {
        if (!ready) return;
        const hydrated = new Set(sessionsNeedingAttention.flatMap(({ candidate, requestSession }) =>
            candidate.address && requestSession ? [sessionAddressKey(candidate.address)] : []));
        const unresolved = new Set(pendingRequestHydrationTargets.map(sessionAddressKey).filter(key => !hydrated.has(key)));
        // An unhydrated or hidden row does not establish that the request has gone away.
        if (questionSet.readState().entries.some(({ member }) =>
            unresolved.has(sessionAddressKey(member.address)) || !recordingVisibility(member.address))) return;
        questionSet.syncOpen(questions.map(({ member }) => member));
    }, [pendingRequestHydrationTargets, questions, ready, recordingVisibility, sessionsNeedingAttention]);
}

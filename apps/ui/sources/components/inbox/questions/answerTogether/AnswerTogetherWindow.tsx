import * as React from 'react';

import { createActivitySurfaceSessionRoute } from '@/activity/actions/activitySurfaceTargets';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { questionSet, useQuestionSet, type QuestionSetEntry } from '@/components/tools/renderers/workflow/questionSet';
import { InboxModelBoundary, useInboxModel } from '@/hooks/inbox/useInboxModel';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';

import { askAboutQuestions } from '../askAboutQuestions';
import { useSyncOpenInboxQuestions } from '../useSyncOpenInboxQuestions';
import { AnswerTogetherSheet, type AnswerTogetherView } from './AnswerTogetherSheet';
import { QuestionSetCard } from './QuestionSetCard';
import { askableEntries, readSetScope, SetAdvice, useSetConsultationIds } from './SetAdvice';

function SyncOpenInboxQuestions() {
    const model = useInboxModel();
    useSyncOpenInboxQuestions(model.items, model, model.source.isDataReady);
    return null;
}

/** The person's running set. Closing keeps it, so nothing typed is lost; once every answer is settled it is put away. */
export function AnswerTogetherWindow(props: CustomModalInjectedProps & Readonly<{ view: AnswerTogetherView }>) {
    const set = useQuestionSet();
    const router = useRouter();
    const { onClose } = props;
    React.useEffect(() => () => {
        const { arrivals, entries } = questionSet.readState();
        if (arrivals.length === 0 && entries.length > 0 && entries.every(entry => entry.outcome === 'sent')) questionSet.close();
    }, []);
    const openAsker = React.useCallback((entry: QuestionSetEntry) => {
        const { sessionId, serverId } = entry.member.address;
        onClose();
        router.push(createActivitySurfaceSessionRoute(sessionId, serverId));
    }, [onClose, router]);
    const { entries } = set;
    const scope = React.useMemo(() => readSetScope(entries), [entries]);
    const consultationIds = useSetConsultationIds(scope, entries);
    const askable = askableEntries(scope, entries);
    const say = (words: string) => askAboutQuestions(askable.map(entry => entry.member), t('answerTogether.sayLine', { words }));
    return <>
        <InboxModelBoundary><SyncOpenInboxQuestions /></InboxModelBoundary>
        <AnswerTogetherSheet {...props} set={set} initialView={props.view} onOpenAsker={openAsker}
            renderQuestion={entry => <QuestionSetCard member={entry.member} />}
            onSay={askable.length > 1 ? say : undefined}
            renderHelp={view => scope ? consultationIds.map(id => <SetAdvice key={id} scope={scope} id={id} entries={entries} shown={view === 'check'} />) : null} />
    </>;
}

import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';

import { buildHomeQuestionFacts, type HomeQuestionFacts } from '@/activity/presentation/homeQuestionFacts';
import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { QuestionQuickAnswer } from '@/components/inbox/questions/QuestionQuickAnswer';
import { useSessionMachineAway } from '@/components/sessions/model/useSessionMachineAway';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { Text } from '@/components/ui/text/Text';
import { useSessionPendingPrompts } from '@/components/voice/presence/VoiceNeedsYouPrompts';
import { useQuickQuestionAnswer } from '@/hooks/inbox/useQuickQuestionAnswer';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';
import { isTranscriptPendingRequestAnswerable } from '@/utils/sessions/deriveTranscriptInteraction';

type LinkedSession = NonNullable<ReturnType<typeof useSessionPendingPrompts>['session']>;

/** What a linked Session asks this person, under its Task's row and answered by the Session itself. A question of somebody else isn't drawn and takes no space. */
export const DiscussionLinkedQuestions = React.memo(function DiscussionLinkedQuestions({ address, accountId, namesSession }: Readonly<{
    address: SessionAddress;
    accountId: string;
    /** Several Sessions ask under one row, so each question says whose it is. */
    namesSession: boolean;
}>) {
    const addresses = React.useMemo(() => [address], [address]);
    useSessionContentDemand(addresses, { tag: 'discussion.work.question', hydrate: 'viewport', active: true });
    const { session, prompts } = useSessionPendingPrompts(address);
    const { machineAway } = useSessionMachineAway(address.sessionId, address.serverId, session);
    const questions = React.useMemo(() => session ? (prompts?.userActions ?? []).flatMap(request => {
        if (!isTranscriptPendingRequestAnswerable(session, request, machineAway ? 'unreachable' : undefined)) return [];
        const facts = buildHomeQuestionFacts(address, accountId, session, request);
        return facts ? [facts] : [];
    }) : [], [accountId, address, machineAway, prompts, session]);
    return session ? <>{questions.map(question => <DiscussionLinkedQuestion key={question.request.id} question={question} session={session} namesSession={namesSession} />)}</> : null;
});

function DiscussionLinkedQuestion({ question, session, namesSession }: Readonly<{ question: HomeQuestionFacts; session: LinkedSession; namesSession: boolean }>) {
    const router = useRouter();
    const { address, request, summary } = question;
    const { answer, answersHeld, phase, retry, check, waitsForResume } = useQuickQuestionAnswer({ ...address, session, request });
    const testID = `discussion-details-question-${request.id}`;
    const open = () => router.push(question.route as Href);
    return <SectionContentRow continuesRow inset="text" showDivider={false}><QuestionQuickAnswer testID={testID} summary={summary} phase={phase} disabled={answersHeld} waitsForResume={waitsForResume}
        onOpen={open} byline={namesSession ? <Text variant="meta" numberOfLines={1} style={styles.byline}>{question.sessionTitle}</Text> : undefined}
        action={summary.quickChoices || phase !== 'idle' ? null
            : <RoundButton testID={`${testID}.answer`} size="small" display="secondary" title={t('inbox.work.question.answer')} onPress={open} />}
        onAnswer={index => { void answer(index); }} onRetry={() => { void retry(); }} onCheck={() => { void check(); }} /></SectionContentRow>;
}

const styles = StyleSheet.create((theme) => ({
    byline: { color: theme.colors.text.secondary },
}));

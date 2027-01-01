import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';
import type { ToolCall } from '@happier-dev/session-core/messages';
import type { SessionPendingRequest } from '@happier-dev/session-core/pending';

import { createAppSessionTranscriptActions } from '@/components/sessions/transcript/source/appSessionTranscriptActions';
import { describeRecordedAnswers, normalizeAskUserQuestionInput, readAskUserQuestionResult, type Question } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { areAllQuestionsAnswered, buildQuestionFormAnswers, describeQuestionDraft, editFreeformAnswer, toggleQuestionOption } from '@/components/tools/renderers/workflow/questionAnswers';
import { sendQuestionAnswer, sessionQuestionAnswerKey } from '@/components/tools/renderers/workflow/sendQuestionAnswer';
import { useQuestionForm, type QuestionFormRequest } from '@/components/tools/renderers/workflow/useQuestionForm';
import { clearPermissionAnswerUnconfirmed } from '@/components/tools/shell/permissions/permissionActionFailure';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import type { SessionQuestionHandoverRoute } from '@/hooks/session/sessionRouteServerScope';
import { Text } from '@/components/ui/text/Text';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readPublishedQuestionAnswer, readPublishedQuestionForAnswer, readPublishedQuestionOccurrences, subscribePublishedQuestionOccurrences } from '@/sync/domains/session/pending/publishedQuestionOccurrences';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import type { DiscussionRepository } from '@/sync/ops/discussions/discussionRepository';
import { sync } from '@/sync/sync';
import { isOwnDiscussionPost, readGiverAnswer } from '@/sync/domains/discussions/discussionAskedRequests';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { QuestionProjectKeyChoice } from '@/components/tools/renderers/workflow/QuestionProjectKeyRow';
import { AskedQuestionCard } from './AskedQuestionCard';
import { AskedFoot } from './AskedFoot';
import { readAskedAnswerEntry, sendAskedAnswer, sendGivenAnswer, subscribeToAskedAnswers, type AskedQuestionRef } from './askedAnswers';
import type { AskedRequest } from './askedRequest';

/** The question itself, given to this person: it is answered in its Session, and the answer counts. */
export function GivenRequestForm(props: React.PropsWithChildren<Readonly<{
    target: Omit<AskedQuestionRef, 'index'>;
    request: AskedRequest;
    route: SessionQuestionHandoverRoute;
    name: string;
    lifetime: ServerAccountScopeLifetime | null;
    repository: DiscussionRepository | null;
}>>) {
    const { request, route, name, lifetime, repository } = props;
    const { serverId, accountId, discussionId, messageId } = props.target;
    const ref = React.useMemo<AskedQuestionRef>(() => ({ serverId, accountId, discussionId, messageId, index: 0 }), [serverId, accountId, discussionId, messageId]);
    const readEntry = React.useCallback(() => readAskedAnswerEntry(ref), [ref]);
    const entry = React.useSyncExternalStore(subscribeToAskedAnswers, readEntry, readEntry);
    const phase = entry?.phase ?? 'writing';

    const waiting = useGivenQuestion(lifetime, route);
    const input = React.useMemo(() => waiting.question ? normalizeAskUserQuestionInput(waiting.question.arguments) : null, [waiting.question]);
    const questions: readonly Question[] = input?.questions ?? NO_QUESTIONS;
    const formRequest = React.useMemo<QuestionFormRequest>(() => ({ id: route.requestId, ...(route.turnId ? { turnId: route.turnId } : {}),
        createdAt: route.requestCreatedAt, handoverLocalId: route.handoverLocalId }), [route]);
    const open = questions.length > 0;
    const { state, update, isEditor } = useQuestionForm(lifetime?.scope ?? null, route.sessionId, formRequest, open, 'surface');
    // A question that this device can read and no longer finds waiting was answered or taken back.
    const gone = phase === 'gone' || (waiting.known && !waiting.question && phase !== 'sent' && phase !== 'sending');
    // Another answer came first: this person reads it here, as far as the chat they can open holds it.
    const answered = gone ? waiting.answered : null;
    const answer = React.useMemo(() => answered && readSettledAnswer(answered), [answered]);
    // Whoever gave it says in the thread of the two what they answered themself.
    const own = useGiverAnswer(gone ? repository : null, discussionId, messageId);
    const closed = !open || gone || phase === 'sending' || phase === 'unsure' || phase === 'sent';
    const ready = open && !gone && areAllQuestionsAnswered(questions, state);

    const send = () => {
        if (!lifetime?.isCurrent() || !repository || !isEditor()) return;
        const requestKey = sessionQuestionAnswerKey({ serverId, sessionId: route.sessionId }, accountId, formRequest);
        clearPermissionAnswerUnconfirmed(requestKey);
        void sendGivenAnswer({ ref, request, to: name, repository, words: describeQuestionDraft(questions, state).words, answer: async () => {
            let refusal: unknown = null;
            const result = await sendQuestionAnswer({
                answer: createAppSessionTranscriptActions(route.sessionId, serverId, { expectedAccountId: accountId }).answerUserAction,
                request: formRequest, payload: buildQuestionFormAnswers(questions, state), requestKey,
                onAccepted: () => update(current => ({ ...current, outcome: 'answered' })),
                reportFailure: error => { refusal = error; },
            });
            return readActionErrorCodeV1(refusal) === 'question_handover_taken_back' ? 'replaced' : result;
        } });
    };
    const submit = () => {
        if (!ready || closed) return false;
        send();
        return true;
    };
    const cannotSay = () => {
        // It is said to who asked; the question stays where it is.
        if (repository) void sendAskedAnswer({ ref, request: { ...request, questions: request.questions.slice(0, 1) }, to: name, repository, cannotSay: t('askSomebody.you.cannotSayWords') });
    };
    const putAway = () => {
        const thread = repository?.getSnapshot();
        const seq = thread?.attention.discussions.find(row => row.discussion.id === discussionId)?.occurrences.find(({ message }) => message.id === messageId)?.message.seq
            ?? thread?.threads[discussionId]?.messages.find(message => message.id === messageId)?.seq;
        if (repository && seq !== undefined) void repository.setReadState(discussionId, Math.max(seq, own?.seq ?? 0), undefined, 'explicit').catch(() => {});
    };
    const testID = `asked-request.${messageId}`;
    // Its words stand as they were sent until the question itself is here, so nothing moves when it can be answered.
    const shown = answer ? answer.questions : open ? questions : request.questions.map(({ question, description, options }) => ({ question, description, options, multiSelect: false, freeform: undefined, allowNote: false, isSecret: false }));
    return <>
        {shown.map((question, index) => {
            const last = index === shown.length - 1;
            const settled = answer?.words[index] || (last ? own?.words : undefined);
            const chosen = state.selections.get(index) ?? NOTHING;
            const notes = chosen.size > 0 && question.allowNote;
            const takesWords = open && !answer && (Boolean(question.freeform) || notes);
            // Whoever a question was given to can't put a key into somebody else's Project.
            const keyIndex = input?.projectSecret ? question.options.findIndex(option => 'answerValue' in option && option.answerValue === input.projectSecret?.choiceId) : -1;
            const keyChoice = question.options[keyIndex];
            return <AskedQuestionCard key={index} testID={`${testID}.${index}`} messageId={messageId} index={index} from={request.sources[0]?.title}
                question={question.question} description={question.description} choices={answer || own ? [] : question.options.map(({ label, description }) => ({ label, description: description ?? '' }))}
                ownRow={keyChoice ? { choiceIndex: keyIndex, row: <QuestionProjectKeyChoice choiceIndex={keyIndex} messageId={messageId}
                    choice={{ label: keyChoice.label, description: keyChoice.description ?? '' }} note={t('tools.askUserQuestion.projectKey.ownerAdds')} /> } : null}
                multiSelect={question.multiSelect} selected={chosen} closed={closed} onSubmit={submit}
                onToggle={option => update(current => toggleQuestionOption(current, index, option, question.multiSelect))}
                words={takesWords ? {
                    value: (notes ? state.notes : state.freeformAnswers).get(index) ?? '', label: t(question.options.length > 0 ? 'askSomebody.you.more' : 'askSomebody.you.answer'),
                    placeholder: t(question.options.length === 0 ? 'askSomebody.you.answer' : notes ? 'askSomebody.you.why' : 'askSomebody.you.orWrite'),
                    onChange: text => update(current => notes ? { ...current, notes: new Map(current.notes).set(index, text) } : editFreeformAnswer(current, questions[index]!, index, text)),
                } : undefined}>
                {settled ? <Text testID={`${testID}.${index}.answer`} variant="body" emphasis="semiBold">{settled}</Text> : null}
                {last ? <>
                    {props.children}
                    <AskedFoot testID={`${testID}.0`} leads phase={gone ? 'gone' : phase}
                        trouble={own ? t('workflows.run.answeredBy', { name }) : answer ? t('tools.askUserQuestion.anotherAnswerFirst') : gone ? t('askSomebody.you.settled')
                            : phase === 'unsure' ? t('askSomebody.help.notConfirmed', { name }) : phase === 'failed' ? entry?.failure ?? null
                                : waiting.unavailable ? t('askSomebody.you.openToAnswer') : null}
                        sendTitle={t('askSomebody.you.sendAnswer')} canSend={ready && repository !== null} canSay={!gone && repository !== null}
                        onCannotSay={cannotSay} onSend={send} />
                    {gone ? <View style={styles.putAway}><RoundButton testID={`${testID}.put-away`} size="normal" display="secondary" title={t('common.ok')} onPress={putAway} /></View> : null}
                </> : null}
            </AskedQuestionCard>;
        })}
    </>;
}

const styles = StyleSheet.create(() => ({ putAway: { alignSelf: 'flex-end' } }));
const NOTHING: ReadonlySet<number> = new Set();
const NO_QUESTIONS: readonly Question[] = [];
const noopSubscribe = () => () => {};

/** The accepted answer to each question in its own words; a secret only says that it was given. */
function readSettledAnswer(tool: ToolCall) {
    const input = normalizeAskUserQuestionInput(tool.input);
    const words = input && describeRecordedAnswers(input.questions, readAskUserQuestionResult(tool.result));
    return input && { questions: input.questions, words: input.questions.map(question =>
        question.isSecret ? t('tools.askUserQuestion.secretGiven') : words?.[question.answerKey] ?? '') };
}

/** The giver's own answer, from the private thread; null while it isn't there. */
function useGiverAnswer(repository: DiscussionRepository | null, discussionId: string, messageId: string) {
    React.useEffect(() => {
        if (!repository) return;
        const abort = new AbortController();
        const unmount = repository.mount({ discussionId });
        void repository.refreshDiscussion(discussionId, abort.signal).catch(() => {});
        return () => { abort.abort(); unmount(); };
    }, [repository, discussionId]);
    const read = React.useCallback(() => repository?.getSnapshot().threads[discussionId]?.messages ?? null, [repository, discussionId]);
    const messages = React.useSyncExternalStore(repository?.subscribe ?? noopSubscribe, read, read);
    return React.useMemo(() => {
        const giver = messages?.find(message => message.id === messageId)?.authorAccountId;
        if (!messages || !giver) return null;
        for (const message of messages) {
            if (message.replyTarget?.kind !== 'message' || message.replyTarget.messageId !== messageId || !isOwnDiscussionPost(message, giver)) continue;
            const words = readGiverAnswer(message);
            if (words !== null) return { seq: message.seq, words };
        }
        return null;
    }, [messages, messageId]);
}

type Given = Readonly<{ question: SessionPendingRequest | null; /** The answer that counted, where it is already here. */ answered: ToolCall | null; /** This device can read what waits in that Session. */ known: boolean }>;
const NOT_YET: Given = { question: null, answered: null, known: false };

/** The waiting question as its Session shows it to this person. Opening the Session's content is what makes it answerable here. */
function useGivenQuestion(lifetime: ServerAccountScopeLifetime | null, route: SessionQuestionHandoverRoute): Given & Readonly<{ unavailable: boolean }> {
    const { sessionId, requestId, turnId, requestCreatedAt } = route;
    const serverId = lifetime?.scope.serverId;
    const [settled, setSettled] = React.useState(false);
    const [given, setGiven] = React.useState<Given>(NOT_YET);
    useSessionContentDemand(React.useMemo(() => serverId ? [{ sessionId, serverId }] : [], [serverId, sessionId]),
        { tag: 'askSomebody.given', hydrate: 'unsettled' });
    React.useEffect(() => {
        if (!serverId) return;
        let current = true;
        // The question stands in the chat's messages, which can only be read once the Session itself is here.
        fireAndForget(sync.ensureSessionVisibleForMessageRoute(sessionId, { serverId, awaitMessageHydration: true })
            .finally(() => { if (current) setSettled(true); }), { tag: 'askSomebody.given.open' });
        return () => { current = false; };
    }, [serverId, sessionId]);
    React.useEffect(() => {
        if (!lifetime) return;
        const read = () => {
            const question = readPublishedQuestionForAnswer(lifetime, sessionId, { requestId, turnId, requestCreatedAt }) ?? null;
            const known = question !== null || readPublishedQuestionOccurrences(lifetime.scope, sessionId) !== null;
            const answered = question ? null : readPublishedQuestionAnswer(lifetime, sessionId, { requestId, turnId, requestCreatedAt });
            setGiven(current => current.known === known && current.answered === answered && current.question?.id === question?.id && current.question?.arguments === question?.arguments ? current : { question, answered, known });
        };
        read();
        return subscribePublishedQuestionOccurrences(lifetime.scope, sessionId, read);
    }, [lifetime, requestCreatedAt, requestId, sessionId, turnId]);
    return { ...given, unavailable: settled && !given.known };
}

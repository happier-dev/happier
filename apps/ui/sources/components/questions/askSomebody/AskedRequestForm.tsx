import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';

import { discussionFailureLabel } from '@/components/discussions/discussionFailureLabel';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { createDiscussionClient } from '@/sync/api/discussions/discussionActions';
import { answeredAskedQuestions } from '@/sync/domains/discussions/discussionAskedRequests';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getDiscussionRepository } from '@/sync/ops/discussions/discussionRepositoryRegistry';
import type { DiscussionRepository } from '@/sync/ops/discussions/discussionRepository';
import { t } from '@/text';

import { changeAskedAnswer, readAskedAnswerEntry, sendAskedAnswer, subscribeToAskedAnswers, type AskedQuestionRef } from './askedAnswers';
import type { AskedQuestion, AskedRequest, AskedSource } from './askedRequest';
import { AskedFoot } from './AskedFoot';
import { AskedQuestionCard } from './AskedQuestionCard';
import { GivenRequestForm } from './GivenRequestForm';
import { SessionFace } from './AdviserMark';

const NO_MESSAGES: readonly DiscussionOpenedMessageV1[] = [];
const NONE_ANSWERED: ReadonlySet<number> = new Set();
const noopSubscribe = () => () => {};

/** What somebody asks this person, to answer where it stands: each question with its choices, own words, or "I can't say". */
export function AskedRequestForm(props: Readonly<{
    serverId: string;
    accountId: string;
    discussionId: string;
    messageId: string;
    request: AskedRequest;
    /** Who asked. */
    name: string;
}>) {
    const { theme } = useUnistyles();
    const { request, name, serverId, discussionId, messageId } = props;
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const lifetime = binding?.isCurrent() && binding.scope.accountId === props.accountId ? binding : null;
    const repository = React.useMemo(() => lifetime ? getDiscussionRepository({
        scope: lifetime.scope, address: { serverId: lifetime.scope.serverId }, accountLifetime: lifetime,
        client: createDiscussionClient({ scope: lifetime.scope, availability: 'available' }),
    }) : null, [lifetime]);
    const answered = useAnsweredQuestions(request.questions.length > 1 && !request.given ? repository : null, discussionId, messageId, props.accountId);
    const open = request.questions.flatMap((asked, index) => answered?.has(index) ? [] : [{ asked, index }]);
    const links = (chats: readonly AskedSource[]) => chats.map(chat => <OpenChat key={chat.sessionId} serverId={serverId} chat={chat} given={request.given} />);
    const chatOf = (index: number) => request.sources.length === 1 ? request.sources[0] : request.sources.find(chat => chat.questions?.includes(index));
    // A message of an older App doesn't say which chat asked what: those chats stand together below the last question.
    const unplaced = request.sources.length === 1 ? [] : request.sources.filter(chat => !chat.questions?.length);
    return <View testID={`asked-request.${messageId}`}>
        {request.picked.map((passage, index) => <View key={index} style={[styles.passage, index === 0 && styles.firstPassage]}>
            <Icon name="quotes" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
            <Text selectable variant="body" style={[styles.grow, styles.quiet]}>{passage}</Text>
        </View>)}
        {request.given ? <GivenRequestForm target={{ serverId, accountId: props.accountId, discussionId, messageId }} request={request} route={request.given}
            name={name} lifetime={lifetime} repository={repository}>{links(request.sources)}</GivenRequestForm> : open.map(({ asked, index }, at) => {
            const chat = chatOf(index);
            return <Question key={index} asked={asked} request={request} name={name} repository={repository} leads={at === 0}
                target={{ serverId, accountId: props.accountId, discussionId, messageId, index }} from={chat?.title}>
                {links([...chat ? [chat] : [], ...at === open.length - 1 ? unplaced : []])}
            </Question>;
        })}
        <View style={styles.sees}>
            <Icon name="eye" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
            <Text variant="body" style={[styles.grow, styles.quiet]}>{request.sources.length === 0 ? t('askSomebody.you.sees', { name, count: request.questions.length })
                : t('askSomebody.you.seesOpen', { count: request.questions.length, chats: request.sources.length })}</Text>
        </View>
    </View>;
}

/** The questions this person answered already, also on another device; null when one reply answered all of them. */
function useAnsweredQuestions(repository: DiscussionRepository | null, discussionId: string, messageId: string, accountId: string): ReadonlySet<number> | null {
    React.useEffect(() => {
        if (!repository) return;
        const abort = new AbortController();
        const unmount = repository.mount({ discussionId });
        void repository.refreshDiscussion(discussionId, abort.signal).catch(() => {});
        return () => { abort.abort(); unmount(); };
    }, [repository, discussionId]);
    const read = React.useCallback(() => repository?.getSnapshot().threads[discussionId]?.messages ?? NO_MESSAGES, [repository, discussionId]);
    const messages = React.useSyncExternalStore(repository?.subscribe ?? noopSubscribe, read, read);
    return React.useMemo(() => repository ? answeredAskedQuestions(messages, { id: messageId }, accountId) : NONE_ANSWERED,
        [accountId, messageId, messages, repository]);
}

function Question(props: React.PropsWithChildren<Readonly<{
    asked: AskedQuestion;
    request: AskedRequest;
    name: string;
    from?: string;
    target: AskedQuestionRef;
    leads: boolean;
    repository: DiscussionRepository | null;
}>>) {
    const { asked, request, name, repository } = props;
    const { serverId, accountId, discussionId, messageId, index } = props.target;
    const ref = React.useMemo<AskedQuestionRef>(() => ({ serverId, accountId, discussionId, messageId, index }), [serverId, accountId, discussionId, messageId, index]);
    const read = React.useCallback(() => readAskedAnswerEntry(ref), [ref]);
    const entry = React.useSyncExternalStore(subscribeToAskedAnswers, read, read);
    const phase = entry?.phase ?? 'writing';
    const choice = entry?.choice ?? null;
    const selected = React.useMemo(() => new Set(choice === null ? [] : [choice]), [choice]);
    const choices = React.useMemo(() => asked.options.map(({ label, description }) => ({ label, description: description ?? '' })), [asked.options]);
    const closed = phase === 'sending' || phase === 'unsure' || phase === 'sent';
    const ready = choice !== null || Boolean(entry?.text.trim());
    const send = (cannotSay?: string) => { if (repository) void sendAskedAnswer({ ref, request, to: name, repository, cannotSay }); };
    const testID = `asked-request.${messageId}.${index}`;
    const trouble = phase === 'unsure' ? t('askSomebody.help.notConfirmed', { name }) : phase === 'failed' ? discussionFailureLabel(entry?.errorCode) : null;
    return <AskedQuestionCard testID={testID} messageId={messageId} index={index} from={props.from} question={asked.question} description={asked.description}
        choices={choices} multiSelect={false} selected={selected} closed={closed}
        onToggle={pressed => changeAskedAnswer(ref, { choice: pressed === choice ? null : pressed })}
        onSubmit={() => { if (!ready || closed) return false; send(); return true; }}
        words={{ value: entry?.text ?? '', label: t(choices.length > 0 ? 'askSomebody.you.more' : 'askSomebody.you.answer'),
            placeholder: t(choices.length === 0 ? 'askSomebody.you.answer' : choice === null ? 'askSomebody.you.orWrite' : 'askSomebody.you.why'),
            onChange: text => changeAskedAnswer(ref, { text }) }}>
        {props.children}
        <AskedFoot testID={testID} leads={props.leads} phase={phase} trouble={trouble} sendTitle={t('askSomebody.you.send', { name })}
            canSend={ready && repository !== null} canSay={repository !== null}
            onCannotSay={() => send(t('askSomebody.you.cannotSayWords'))} onSend={() => send()} />
    </AskedQuestionCard>;
}

/** The way to the chat behind it, only where it was opened to this person. */
function OpenChat({ serverId, chat, given }: Readonly<{ serverId: string; chat: AskedSource; given?: AskedRequest['given'] }>) {
    const navigate = useNavigateToSession();
    return <View style={styles.open}>
        <SessionFace serverId={serverId} sessionId={chat.sessionId} size={ICON_SIZE.sm} />
        <TextLinkButton testID={`asked-request.open.${chat.sessionId}`} presentation="inline" size="body" tone="strong" label={t('askSomebody.you.openChat', { title: chat.title })}
            // A question that was given opens with its giving, so that an answer there counts for it too.
            onPress={() => { void navigate(chat.sessionId, { serverId, ...(given ? { query: { requestId: given.requestId, turnId: given.turnId,
                requestCreatedAt: given.requestCreatedAt, handoverLocalId: given.handoverLocalId } } : {}) }); }} />
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    grow: { flex: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary },
    passage: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8, paddingBottom: theme.space.s10 },
    firstPassage: { paddingTop: theme.space.s12 },
    open: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minHeight: 24 },
    sees: { flexDirection: 'row', alignItems: 'flex-start', gap: 7, paddingTop: theme.space.s12, borderTopWidth: 1, borderTopColor: theme.colors.border.default },
}));

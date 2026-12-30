import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierFieldBoxHeightScope } from '@happier-dev/plugin-ui/presentation';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';

import { discussionFailureLabel } from '@/components/discussions/discussionFailureLabel';
import { AskUserQuestionChoices } from '@/components/tools/renderers/workflow/AskUserQuestionChoices';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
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
    const answered = useAnsweredQuestions(request.questions.length > 1 ? repository : null, discussionId, messageId, props.accountId);
    const open = request.questions.flatMap((asked, index) => answered?.has(index) ? [] : [{ asked, index }]);
    const [source, ...others] = request.sources;
    const links = request.sources.map(chat => <OpenChat key={chat.sessionId} serverId={serverId} chat={chat} />);
    return <View testID={`asked-request.${messageId}`}>
        {request.picked.map((passage, index) => <View key={index} style={[styles.passage, index === 0 && styles.firstPassage]}>
            <Icon name="quotes" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
            <Text selectable variant="body" style={[styles.grow, styles.quiet]}>{passage}</Text>
        </View>)}
        {open.map(({ asked, index }, at) => <Question key={index} asked={asked} request={request} name={name} repository={repository} leads={at === 0}
            target={{ serverId, accountId: props.accountId, discussionId, messageId, index }}
            // One chat stands over its question; with several, which is whose isn't known.
            from={source && others.length === 0 ? source.title : undefined}>
            {others.length === 0 || at === open.length - 1 ? links : null}
        </Question>)}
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
    return <View testID={testID} style={styles.question}>
        <View>
            {props.from ? <Text variant="body" style={styles.quiet}>{props.from}</Text> : null}
            <Text role="heading" aria-level={3} variant="heading">{asked.question}</Text>
            {asked.description ? <Text variant="body" style={styles.quiet}>{asked.description}</Text> : null}
        </View>
        {choices.length > 0 ? <AskUserQuestionChoices paired questionIndex={index} questionLabel={asked.question} choices={choices} multiSelect={false}
            selected={selected} recommendedIndex={null} canInteract={!closed} inTray={false} messageId={messageId}
            onToggle={pressed => changeAskedAnswer(ref, { choice: pressed === choice ? null : pressed })}
            onSubmitKey={() => { if (!ready || closed) return false; send(); return true; }} /> : null}
        <HappierFieldBoxHeightScope heightPx={42}><FieldTextInput testID={`${testID}.words`} value={entry?.text ?? ''} editable={!closed} accessibilityLabel={t(choices.length > 0 ? 'askSomebody.you.more' : 'askSomebody.you.answer')}
            placeholder={t(choices.length === 0 ? 'askSomebody.you.answer' : choice === null ? 'askSomebody.you.orWrite' : 'askSomebody.you.why')}
            onChangeText={text => changeAskedAnswer(ref, { text })} onSubmitEditing={() => { if (ready && !closed) send(); }} /></HappierFieldBoxHeightScope>
        {props.children}
        {trouble ? <Text testID={`${testID}.trouble`} accessibilityLiveRegion="polite" variant="body" style={phase === 'failed' ? styles.failed : styles.quiet}>{trouble}</Text> : null}
        <View style={styles.foot}>
            <View style={styles.cannot}><RoundButton testID={`${testID}.cannot-say`} size="normal" display="ghost" disabled={closed || !repository} title={t('askSomebody.you.cannotSay')} onPress={() => send(t('askSomebody.you.cannotSayWords'))} /></View>
            {phase === 'unsure' ? <RoundButton testID={`${testID}.check`} size="normal" display="secondary" title={t('askSomebody.help.checkAgain')} onPress={() => send()} />
                : <RoundButton testID={`${testID}.send`} size="normal" display={props.leads ? 'default' : 'secondary'} loading={phase === 'sending'} disabled={!ready || closed || !repository}
                    title={t('askSomebody.you.send', { name })} onPress={() => send()} />}
        </View>
    </View>;
}

/** The way to the chat behind it, only where it was opened to this person. */
function OpenChat({ serverId, chat }: Readonly<{ serverId: string; chat: AskedSource }>) {
    const navigate = useNavigateToSession();
    return <View style={styles.open}>
        <SessionFace serverId={serverId} sessionId={chat.sessionId} size={ICON_SIZE.sm} />
        <TextLinkButton testID={`asked-request.open.${chat.sessionId}`} presentation="inline" size="body" tone="strong" label={t('askSomebody.you.openChat', { title: chat.title })}
            onPress={() => { void navigate(chat.sessionId, { serverId }); }} />
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    grow: { flex: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary },
    failed: { color: theme.colors.state.danger.textForeground },
    passage: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8, paddingBottom: theme.space.s10 },
    firstPassage: { paddingTop: theme.space.s12 },
    question: { gap: theme.space.s10, paddingTop: 14, paddingBottom: theme.space.s10, borderTopWidth: 1, borderTopColor: theme.colors.border.default },
    foot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.space.s8 },
    // The quiet button's words stand on the form's edge.
    cannot: { marginLeft: -14 },
    open: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minHeight: 24 },
    sees: { flexDirection: 'row', alignItems: 'flex-start', gap: 7, paddingTop: theme.space.s12, borderTopWidth: 1, borderTopColor: theme.colors.border.default },
}));

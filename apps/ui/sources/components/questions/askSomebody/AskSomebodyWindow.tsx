import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';
import type { AuthoredExecutableParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import { executableParticipantOptionId } from '@/components/discussions/useExecutableParticipantSections';
import { ContextualStartComposerBody, useContextualStartComposer, useContextualStartParticipantSource, type ContextualStartAdmissibleSet,
    type WhoChoiceFacts } from '@/components/sessions/authoring/ContextualStartComposer';
import { useExecutableParticipantLabel } from '@/components/sessions/authoring/useExecutableParticipantLabel';
import { SHARE_SHEET_HOST } from '@/components/sharing/shareSheetHost';
import type { SharePrincipalPresentation } from '@/components/sharing/shareSheetTypes';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import type { SelectionListOption } from '@/components/ui/selectionList';
import { Text } from '@/components/ui/text/Text';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { inspectSessionAccessCandidates } from '@/sync/api/session/sessionAccessApi';
import { useStorage } from '@/sync/domains/state/storageStore';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { useServerCredentialAccountScopeDisplayBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useSessionSelector } from '@/sync/store/hooks';
import { t } from '@/text';
import { useSessionDisplayTitles } from '@/utils/sessions/sessionDisplayTitle';
import { showSessionShareSheet } from '@/components/sessions/collaboration/showSessionShareSheet';
import { readQuestionHandoverAvailability } from '@/sync/ops/questions/questionHandover';
import { SharePrincipalVisual } from '@happier-dev/plugin-ui/components';

import { AskPassagesForm } from './AskPassagesForm';
import { AskSomebodyForm, type AskCard, type AskPick, type AskSomebodyValue, type SourceAccess } from './AskSomebodyForm';
import { consultationFailureLabel, consultationFailureWithSharing } from './consultationFailureLabel';
import { showLeftOutQuestions } from './showLeftOutQuestions';
import { consultationOccurrenceKey, type ConsultationDraft } from './consultationState';
import { useQuestionContextPassages } from './useQuestionContextPassages';
import { createConsultationActions } from './consultationActions';
import { createGiveIds, giveFailureLabel, giveItem, ownsAskingSession, readGivable, readGiveRecipient, readWhyItStays } from './giveQuestions';
import type { OpenAskSomebodyInput } from './openAskSomebody';
import type { AskSomebodyItem, Consultation, ConsultationAdviser, ConsultationRecipient } from './askSomebodyTypes';

const WHO: ContextualStartAdmissibleSet = {
    who: ['role', 'preset', 'newAgent', 'session', 'bot', 'person'], machine: 'select', folder: 'select',
};
const START_AS = { kinds: ['role', 'preset'], answersOnly: true } as const;
const ASKER = 'asker';
/** One ready pick of each kind stands in the window; everybody else is one press away. */
const PICKS = 5;

type Chosen =
    | Readonly<{ kind: 'asker' }>
    | Readonly<{ kind: 'participant'; selection: AuthoredExecutableParticipantSelectionV1; bot: boolean }>
    | Readonly<{ kind: 'person'; principal: SharePrincipalPresentation; accountId: string }>;

type WindowProps = OpenAskSomebodyInput & CustomModalInjectedProps & Readonly<{ repeat?: ConsultationDraft }>;

export function AskSomebodyWindow(props: WindowProps) {
    const { binding, displayBinding } = useServerCredentialAccountScopeDisplayBinding(props.scope.serverId);
    const { setChrome, onClose } = props;
    const count = props.repeat
        ? props.repeat.questions.reduce((sum, item) => sum + item.lines.length, 0)
        : props.items.reduce((sum, item) => sum + item.questions.length, 0);
    const bound = displayBinding?.scope.accountId === props.scope.accountId;
    React.useEffect(() => {
        if (!bound) setChrome?.({ kind: 'card', header: 'question', screenKey: 'ask', title: t('askSomebody.title', { count }),
            footer: <ModalCardFooterActions cancel={{ onPress: onClose }} note={null} /> });
    }, [bound, count, onClose, setChrome]);
    if (!displayBinding || !bound) return <SurfaceStateCard size="line" kind="unavailable" title={t('session.collaboration.discussion.bindingUnavailable')} />;
    return <BoundWindow {...props} count={count} binding={displayBinding} passageLifetime={binding} />;
}

function BoundWindow(props: WindowProps & Readonly<{
    count: number;
    binding: ServerAccountScopeLifetime;
    passageLifetime: ServerAccountScopeLifetime | null;
}>) {
    const { binding, passageLifetime, items, count, setChrome, onClose, again, repeat } = props;
    const { scope } = binding;
    const { serverId } = scope;
    const { theme } = useUnistyles();
    const gutter = useFlowSheetGutterPx();
    const [screen, setScreen] = React.useState<'ask' | 'who' | 'passages'>('ask');
    const [chosen, setChosen] = React.useState<Chosen | null>(() => readChosenAgain(again));
    const hasChosen = React.useRef(chosen !== null);
    const [value, setValue] = React.useState<Omit<AskSomebodyValue, 'pick'>>({ mayAnswer: false, line: repeat?.line ?? props.line ?? '',
        picked: repeat?.picked ?? props.picked ?? [], share: false });
    const [pending, setPending] = React.useState(false);
    const [failure, setFailure] = React.useState<string | null>(null);
    const retryId = React.useRef<string | null>(null);
    const giveIds = React.useRef(createGiveIds());
    /** What went out already, when another one of the same press didn't. */
    const [gone, setGone] = React.useState<ReadonlySet<string>>(NOTHING_GONE);

    // Who asked: only a question of one Session has one asker to ask back.
    const occurrences = React.useMemo(() => again?.occurrences ?? items.map(item => item.occurrence), [again?.occurrences, items]);
    const sessionIds = React.useMemo(() => [...new Set(occurrences.flatMap(occurrence => 'sessionId' in occurrence ? [occurrence.sessionId] : []))], [occurrences]);
    const askerSessionId = sessionIds.length === 1 && occurrences.every(occurrence => 'sessionId' in occurrence) ? sessionIds[0]! : null;
    const askerMetadata = useSessionSelector(askerSessionId ?? '', serverId, session => session?.metadata ?? null);
    const askerAgentId = resolveAgentIdFromSessionMetadata(askerMetadata);
    const askerName = askerAgentId ? resolveAgentCatalogTitle(askerAgentId) : null;
    const titles = useSessionDisplayTitles(React.useMemo(() => sessionIds.map(sessionId => ({ sessionId, serverId })), [serverId, sessionIds]));

    const choose = React.useCallback((next: Chosen) => {
        hasChosen.current = true;
        retryId.current = null;
        giveIds.current = createGiveIds();
        setChosen(next);
        setFailure(null);
        // Opening the chat is off again for everybody else who is asked.
        setValue(current => ({ ...current, share: false }));
        setScreen('ask');
    }, []);
    const onChoose = React.useCallback((selection: AuthoredExecutableParticipantSelectionV1, facts?: Readonly<{ bot: boolean }>) => {
        choose({ kind: 'participant', selection, bot: facts?.bot === true });
    }, [choose]);
    const people = React.useMemo(() => ({ includeModels: true, title: t('session.collaboration.discussion.participants.peopleGroup'),
        onChoose: (participant: Readonly<{ kind: 'account'; accountId: string }>, principal: SharePrincipalPresentation) =>
            choose({ kind: 'person', principal, accountId: participant.accountId }),
        chosen: chosen?.kind === 'person' ? [chosen.principal] : [] }), [choose, chosen]);
    const source = useContextualStartParticipantSource({ accountLifetime: binding, enabled: true, busy: pending,
        sessionsContext: t('session.collaboration.discussion.secondOpinion.yourSession'),
        excludeSessionId: askerSessionId ?? undefined, consumerSessionId: askerSessionId ?? undefined,
        onChoose, onReplace: React.useCallback((_previous: unknown, next: AuthoredExecutableParticipantSelectionV1) => onChoose(next), [onChoose]),
        people, startAs: START_AS, selected: React.useMemo(() => chosen?.kind === 'participant' ? [chosen.selection] : [], [chosen]),
        question: '', onQuestionChange: noop, showWhere: false, onProject: noop });
    const composer = useContextualStartComposer(source, WHO);
    const firstPeople = useFirstPeople(source.sections);
    const peopleOptions = firstPeople ?? NO_PEOPLE;
    const loading = firstPeople === null || source.sections.some(({ section }) => section.kind === 'static' && section.options.some(option => option.id === 'sessions:loading'));

    const chosenLabel = useExecutableParticipantLabel(chosen?.kind === 'participant' ? chosen.selection : null, serverId, chosen?.kind === 'participant');
    const chosenId = chosen === null ? null : chosen.kind === 'asker' ? ASKER : chosen.kind === 'person' ? chosen.principal.key
        : executableParticipantOptionId(chosen.selection) ?? 'added';

    /** The chosen Session or Bot belongs to somebody else. */
    const borrowed = React.useMemo(() => chosenId !== null && source.sections.some(({ section }) => section.kind === 'static'
        && section.options.some((option: SelectionListOption & WhoChoiceFacts) => option.id === chosenId && option.borrowed === true)), [chosenId, source.sections]);
    const offered = React.useMemo(() => {
        const ready = (kinds: readonly string[]) => source.sections.filter(entry => kinds.includes(entry.category))
            .flatMap(({ section }) => section.kind === 'static' ? section.options : [])
            .find((option: SelectionListOption & WhoChoiceFacts) => option.command !== true && option.pick !== false && !option.disabled && option.onSelect);
        const row = (option: (SelectionListOption & WhoChoiceFacts) | undefined, kind: AskPick['kind'], line: string) => option ? [{ option, pick: {
            id: option.id, name: option.label, kind, line: joinHappierFacts(line, option.borrowed ? t('askSomebody.otherAccount') : null), mark: typeof option.icon === 'function' ? option.icon() : option.icon,
            tag: tagOf(kind, option.borrowed === true),
        } satisfies AskPick }] : [];
        const others = [
            ...row(ready(['preset']) ?? ready(['role', 'newAgent']), 'agent', t('askSomebody.reads.agent', { count, folder: null })),
            ...(askerSessionId && askerName ? [{ option: null, pick: { id: ASKER, name: askerName, kind: 'asker' as const, tag: tagOf('asker', false),
                line: t('askSomebody.reads.asker', { count }),
                mark: <SessionAgentCatalogIdentityIcon agentId={askerAgentId ?? ''} machineId={null} serverId={serverId} size={ICON_SIZE.md} /> } }] : []),
            ...row(ready(['session']), 'session', t('askSomebody.reads.session', { count })),
            ...row(ready(['bot']), 'bot', t('askSomebody.reads.bot', { count })),
        ];
        const shown = peopleOptions.slice(0, PICKS - others.length);
        return [...others, ...shown.flatMap(option => row(option, 'person', t('askSomebody.reads.person', { count })).map(entry =>
            // Two people of one name are told apart by their handles.
            option.subtitle && shown.some(other => other !== option && other.label === option.label) ? { ...entry, pick: { ...entry.pick, tag: option.subtitle } } : entry))];
    }, [askerAgentId, askerName, askerSessionId, count, peopleOptions, serverId, source.sections]);

    const adviser = React.useMemo<ConsultationAdviser | null>(() => {
        if (!chosen) return null;
        if (chosen.kind === 'asker') return askerSessionId && askerName ? { kind: 'asker', sessionId: askerSessionId, name: askerName } : null;
        if (chosen.kind === 'person') return { kind: 'person', accountId: chosen.accountId, name: chosen.principal.displayName };
        const { selection } = chosen;
        const name = offered.find(entry => entry.pick.id === chosenId)?.pick.name ?? chosenLabel ?? again?.adviser.name ?? t('askSomebody.kinds.agent');
        return selection.kind === 'session' ? { kind: chosen.bot ? 'bot' : 'session', selection, name } : { kind: 'agent', selection, name };
    }, [again, askerName, askerSessionId, chosen, chosenId, chosenLabel, offered]);

    const picks = React.useMemo<AskPick[]>(() => {
        // Somebody chosen in the whole list joins the few that stand here.
        const all = offered.map(entry => entry.pick);
        if (!chosen || !adviser || !chosenId || all.some(pick => pick.id === chosenId)) return all;
        return [...all, {
            id: chosenId, name: adviser.name, kind: adviser.kind,
            line: joinHappierFacts(t(`askSomebody.reads.${adviser.kind}`, { count, folder: null }), borrowed ? t('askSomebody.otherAccount') : null),
            mark: chosen.kind === 'person' ? <SharePrincipalVisual host={SHARE_SHEET_HOST} principal={chosen.principal} testID="ask-somebody.person" />
                : <Icon name="sparkle" size={ICON_SIZE.md} color={theme.colors.text.secondary} />,
            tag: tagOf(adviser.kind, borrowed),
        }];
    }, [adviser, borrowed, chosen, chosenId, count, offered, theme.colors.text.secondary]);

    const pressPick = React.useCallback((id: string) => {
        if (id === ASKER) choose({ kind: 'asker' });
        else offered.find(entry => entry.pick.id === id)?.option?.onSelect?.();
    }, [choose, offered]);
    // The first ready one stands chosen, once, and never a person: nothing goes out before the press on Ask.
    React.useEffect(() => {
        const first = offered.find(entry => entry.pick.kind !== 'person');
        if (hasChosen.current || !first) return;
        pressPick(first.pick.id);
    }, [offered, pressPick]);

    const recipient = React.useMemo(() => readGiveRecipient(scope, adviser), [adviser, scope]);
    const availability = useGiveAvailability(scope, items, again === undefined);
    const stays = React.useMemo<ReadonlyMap<string, string | null>>(() => {
        const person = adviser?.kind === 'person';
        return new Map(items.map(item => {
            const known = availability.get(item);
            return [consultationOccurrenceKey(scope, item.occurrence), known === 'no' || !readGivable(scope, item) ? t('askSomebody.stays.notYours')
                : known === 'notKnown' ? t('askSomebody.stays.notKnown') : readWhyItStays(item.request!, { person, borrowed, name: adviser?.name ?? '',
                    asksItself: recipient?.kind === 'session' && 'sessionId' in item.occurrence && item.occurrence.sessionId === recipient.sessionId })];
        }));
    }, [adviser, availability, borrowed, items, recipient, scope]);
    const cards = React.useMemo<AskCard[]>(() => {
        // A kept question carries its choices below its first line.
        const entries = repeat ? repeat.questions.map(({ key, lines }) => ({ key, lines: lines.map(line => line.split('\n', 1)[0]!) })) : items.map(item => ({
            key: consultationOccurrenceKey(scope, item.occurrence),
            lines: item.questions.map(question => question.question),
        }));
        const from = new Map(occurrences.flatMap(occurrence =>
            'sessionId' in occurrence ? [[consultationOccurrenceKey(scope, occurrence), titles[sessionIds.indexOf(occurrence.sessionId)]]] as const : []));
        return entries.filter(({ key }) => !gone.has(key)).flatMap(({ key, lines }) => lines.map((question, index) => {
            const title = from.get(key);
            const why = stays.get(key);
            return { key: `${key}:${index}`, question, ...(why ? { stays: why } : {}), ...(sessionIds.length > 1 && title ? { from: title } : {}) };
        }));
    }, [gone, items, occurrences, repeat, scope, sessionIds, stays, titles]);
    // The choice stands from the start where the question is the person's own; its Home then says whether that still holds.
    const own = useStorage(store => items.some(item => { const asking = readGivable(scope, item); return asking !== null && ownsAskingSession(store, scope, asking.sessionId); }),
        { sessions: sessionIds, sessionLocalStateScope: true });
    const give = recipient && again === undefined && (own || [...availability.values()].includes('yes'))
        ? { closed: cards.every(card => card.stays) ? cards[0]?.stays ?? null : null } : null;
    const giving = value.mayAnswer && give !== null && give.closed === null;

    const shareCandidateId = adviser?.kind === 'person' && occurrences.every(occurrence => 'sessionId' in occurrence)
        ? adviser.accountId : null;
    const { access, rights, recheck } = useSourceAccess(passageLifetime, shareCandidateId, sessionIds);
    // Answering in a Session takes the right to edit it; only the person's own press in the Share sheet gives it.
    const missing = giving && adviser?.kind === 'person' ? sessionIds.filter(sessionId => rights?.get(sessionId)?.answer === false
        && items.some(({ occurrence }) => 'sessionId' in occurrence && occurrence.sessionId === sessionId
            && !stays.get(consultationOccurrenceKey(scope, occurrence)) && !gone.has(consultationOccurrenceKey(scope, occurrence)))) : [];
    const shareFirst = missing[0] && adviser ? { count: missing.length,
        line: t(missing.some(sessionId => rights?.get(sessionId)?.read === false) ? 'askSomebody.shareFirstLine' : 'askSomebody.shareEditLine', { name: adviser.name, level: t('session.access.edit') }),
        onShare: () => { showSessionShareSheet({ target: { sessionId: missing[0]!, serverId }, focusTarget: 'access', onDismiss: recheck }); } } : null;
    const ask = React.useCallback(async () => {
        if (!adviser) return;
        setPending(true);
        setFailure(null);
        try {
            const actions = createConsultationActions(scope);
            let asked = items.filter(item => !gone.has(consultationOccurrenceKey(scope, item.occurrence)));
            let refused: string | null = null;
            if (giving && recipient) {
                const mine = asked.filter(item => stays.get(consultationOccurrenceKey(scope, item.occurrence)));
                const went = new Set(gone);
                let given = 0;
                const settled: string[] = [];
                for (const item of asked) {
                    const itemKey = consultationOccurrenceKey(scope, item.occurrence);
                    const asking = readGivable(scope, item);
                    if (mine.includes(item) || !asking) continue;
                    const outcome = await giveItem({ asking, to: recipient, item, itemKey, name: adviser.name, line: value.line.trim(), picked: value.picked,
                        chat: titles[sessionIds.indexOf(asking.sessionId)] ?? '', title: cards[0]!.question, ids: giveIds.current });
                    if (outcome.state === 'refused' || outcome.state === 'returned') {
                        // One that came back needs a message of its own the next time.
                        if (outcome.state === 'returned') giveIds.current.messages.delete(itemKey);
                        if (outcome.failure.errorCode === 'permission_request_not_found') {
                            settled.push(...item.questions.map(({ question }) => question));
                            went.add(itemKey);
                        } else refused ??= giveFailureLabel(outcome.failure, adviser.name);
                    } else {
                        went.add(itemKey);
                        given += 1;
                    }
                }
                if (readCurrentServerCredentialAccountScopeLifetime(serverId)?.scope.accountId !== scope.accountId) return;
                setGone(went);
                if (settled.length) showLeftOutQuestions(settled, given > 0 ? adviser.name : null);
                if (refused) {
                    setFailure(refused);
                    recheck();
                    return;
                }
                if (mine.length === 0) {
                    onClose();
                    return;
                }
                // What stays is looked at as before: they say what they think, the person sends it.
                asked = mine;
            }
            const who: ConsultationRecipient = adviser.kind === 'person' ? { adviser, share: access === 'offer' && value.share } : { adviser, share: false };
            const opened = adviser.kind === 'person' && (access === 'open' || who.share === true);
            const content = { ...who, line: value.line.trim(), picked: value.picked,
                sources: opened ? sessionIds.map((sessionId, index) => ({ sessionId, title: titles[index] ?? '' })) : [] };
            const result = retryId.current ? await actions.retry(retryId.current)
                : again ? await actions.askAgain(again.id, content) : await actions.ask({
                items: asked, ...content, title: cards[0]!.question,
            });
            // Another Account took over meanwhile: these questions aren't theirs to see.
            if (readCurrentServerCredentialAccountScopeLifetime(serverId)?.scope.accountId !== scope.accountId) return;
            // Once it is on its way the question itself shows how it goes, also when that isn't sure yet.
            const done = result.ok || (result.consultation?.state === 'notConfirmed' && result.consultation.occurrences.length > 0)
                || result.failure.errorCode === 'consultation_questions_settled';
            if (done) onClose();
            showLeftOutQuestions(result.leftOut ?? [], result.ok ? adviser.name : null);
            if (!done) {
                retryId.current = result.consultation?.state === 'failed' && result.consultation.occurrences.length
                    ? result.consultation.id : null;
                setFailure(consultationFailureWithSharing(
                    consultationFailureLabel(result.failure), adviser.name, result.consultation?.sourceSharing,
                    result.consultation?.state === 'failed',
                ));
            }
        } catch {
            setFailure(t('askSomebody.failed'));
        } finally {
            setPending(false);
        }
    }, [access, adviser, again, cards, giving, gone, items, onClose, recheck, recipient, scope, serverId, sessionIds, stays, titles, value]);

    // The chosen person's line follows whether the chat is open to them.
    const shownPicks = React.useMemo(() => picks.map(pick => pick.kind === 'person' && pick.id === chosenId && (access === 'open' || (access === 'offer' && value.share))
        ? { ...pick, line: t('askSomebody.reads.personOpen', { count, chats: sessionIds.length }) } : pick), [access, chosenId, count, picks, sessionIds.length, value.share]);

    const subtitle = count === 1 ? repeat?.title ?? cards[0]?.question : null;
    const togglePassage = (text: string) => {
        retryId.current = null;
        setValue(current => ({
            ...current, picked: current.picked.includes(text) ? current.picked.filter(picked => picked !== text) : [...current.picked, text],
        }));
    };
    React.useEffect(() => {
        if (screen === 'who') {
            setChrome?.({ kind: 'card', header: 'question', screenKey: 'who', title: t('askSomebody.somebodyElseTitle'), subtitle: null,
                back: { onPress: () => setScreen('ask'), testID: 'ask-somebody.back' }, footer: <ModalCardFooterActions note={null} /> });
            return;
        }
        if (screen === 'passages' && adviser) {
            setChrome?.({ kind: 'card', header: 'question', screenKey: 'passages', title: t('askSomebody.passagesTitle', { name: adviser.name }),
                subtitle: t('askSomebody.passagesSubtitle'),
                back: { onPress: () => setScreen('ask'), testID: 'ask-somebody.back' }, footer: <ModalCardFooterActions note={null} /> });
            return;
        }
        setChrome?.({ kind: 'card', header: 'question', screenKey: 'ask', title: t('askSomebody.title', { count }), subtitle, back: undefined,
            footer: <ModalCardFooterActions cancel={{ onPress: onClose, disabled: pending }} status={failure} statusTestID="ask-somebody.failure"
                lead={!adviser || failure ? null : <FooterNote person={adviser.kind === 'person'} name={adviser.name} />}>
                <RoundButton testID="ask-somebody.ask" title={adviser ? t('askSomebody.ask', { name: adviser.name }) : t('sideQuestion.ask')}
                    disabled={!adviser || pending || shareFirst !== null} loading={pending} action={ask} />
            </ModalCardFooterActions> });
    }, [adviser, ask, count, failure, onClose, pending, screen, setChrome, shareFirst !== null, subtitle]);

    return <View style={{ paddingHorizontal: gutter }}>
        {screen === 'who' ? <ContextualStartComposerBody model={composer} choice="single" whoLabel={t('askSomebody.who')}
            // What to say is written on the first screen.
            question={<></>} />
            : screen === 'passages' ? <QuestionContextPassages lifetime={passageLifetime} occurrences={occurrences} picked={value.picked} onToggle={togglePassage} />
            : <AskSomebodyForm picks={shownPicks} loading={loading} cards={cards} sources={titles}
                value={{ ...value, pick: chosenId }} give={give} shareFirst={shareFirst} access={access} approvalsStay={props.approvalsStay} disabled={pending}
                onChange={({ pick, ...change }) => {
                    if (pick) pressPick(pick);
                    if (Object.keys(change).length > 0) {
                        retryId.current = null;
                        setValue(current => ({ ...current, ...change }));
                    }
                }}
                onSomebodyElse={() => setScreen('who')} onAddPassage={askerSessionId ? () => setScreen('passages') : undefined} />}
    </View>;
}

function tagOf(kind: AskPick['kind'], borrowed: boolean): string {
    if (!borrowed && kind === 'session') return t('askSomebody.kinds.yourSession');
    if (!borrowed && kind === 'bot') return t('askSomebody.kinds.yourBot');
    return t(`askSomebody.kinds.${kind}`);
}

function FooterNote({ person, name }: Readonly<{ person: boolean; name: string }>) {
    const { theme } = useUnistyles();
    return <View testID="ask-somebody.note" style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 }}>
        <Icon name={person ? 'bell' : 'user-circle'} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
        <Text variant="meta" style={{ color: theme.colors.text.secondary, flexShrink: 1 }}>{person ? t('askSomebody.notePerson', { name }) : t('askSomebody.noteTurn')}</Text>
    </View>;
}

type SourcePreview = Readonly<{
    access: SourceAccess | 'refused' | 'unknown';
    /** What they may do in that chat now; absent where the Home doesn't say. */
    read?: boolean; answer?: boolean;
}>;

/** Whether each question can be given away at all: only by who owns its Session. */
function useGiveAvailability(scope: ServerAccountScopeLifetime['scope'], items: readonly AskSomebodyItem[], enabled: boolean) {
    const [known, setKnown] = React.useState<ReadonlyMap<AskSomebodyItem, 'yes' | 'no' | 'notKnown'>>(new Map());
    React.useEffect(() => {
        if (!enabled) return;
        let active = true;
        void Promise.all(items.map(async item => {
            const asking = readGivable(scope, item);
            return [item, asking ? await readQuestionHandoverAvailability(asking).catch(() => 'notKnown' as const) : 'no'] as const;
        })).then(entries => { if (active) setKnown(new Map(entries)); });
        return () => { active = false; };
    }, [enabled, items, scope]);
    return known;
}

function useSourceAccess(binding: ServerAccountScopeLifetime | null, accountId: string | null, sessionIds: readonly string[]) {
    const [check, recheck] = React.useReducer((value: number) => value + 1, 0);
    const requests = React.useMemo(() => new Map<string, Promise<SourcePreview>>(), [binding, check]);
    const selection = React.useMemo(() => ({ requests, accountId, sessionIds }), [requests, accountId, sessionIds]);
    const [known, setKnown] = React.useState<Readonly<{ accountId: string; sessionIds: readonly string[]; access: SourceAccess | null; rights: ReadonlyMap<string, SourcePreview> }> | null>(null);
    React.useEffect(() => {
        if (!binding || !accountId) return;
        let active = true;
        const previews = sessionIds.map(sessionId => {
            const key = JSON.stringify([accountId, sessionId]);
            let preview = requests.get(key);
            if (!preview) {
                preview = inspectSessionAccessCandidates({
                    scope: binding.scope, isCurrent: binding.isCurrent, sessionId,
                    subjects: [{ kind: 'account', accountId }], includeRecipientReadAccess: true,
                }).then((result): SourcePreview => {
                    const candidate = result.candidates.find(({ subject }) => subject.kind === 'account' && subject.accountId === accountId);
                    const rights = { read: candidate?.canReadSession, answer: candidate?.canAnswerQuestion };
                    if (candidate?.canReadSession === true) return { access: 'open', ...rights };
                    if (candidate?.canReadSession !== false) return { access: candidate?.reason ? 'refused' : 'unknown', ...rights };
                    return { access: candidate.reason === null ? 'offer' : 'stays', ...rights };
                }, (): SourcePreview => ({ access: 'unknown' }));
                requests.set(key, preview);
            }
            return preview;
        });
        void Promise.all(previews).then(found => {
            if (!active || !binding.isCurrent() || found.length === 0) return;
            const results = found.map(preview => preview.access);
            // One that can't be opened to them keeps the switch away; one that isn't known says nothing about the others.
            const access = results.every(result => result === 'open') ? 'open' : results.includes('stays') ? 'stays'
                : results.includes('offer') && !results.includes('refused') ? 'offer' : null;
            setKnown({ accountId, sessionIds, access, rights: new Map(sessionIds.map((sessionId, index) => [sessionId, found[index]!])) });
        });
        return () => { active = false; };
    }, [accountId, binding, requests, selection, sessionIds]);
    // What was known stands while it is read again, so nothing jumps after the Share sheet closes.
    const current = known?.accountId === accountId && known.sessionIds === sessionIds ? known : null;
    return { access: current?.access ?? null, rights: current?.rights ?? null, recheck };
}

function QuestionContextPassages(props: Readonly<{
    lifetime: Parameters<typeof useQuestionContextPassages>[0];
    occurrences: Parameters<typeof useQuestionContextPassages>[1];
    picked: readonly string[];
    onToggle: (text: string) => void;
}>) {
    const state = useQuestionContextPassages(props.lifetime, props.occurrences);
    return <AskPassagesForm state={state} picked={props.picked} onToggle={props.onToggle} />;
}

const NO_PEOPLE: readonly SelectionListOption[] = [];
const NOTHING_GONE: ReadonlySet<string> = new Set();

function noop() {}

function readChosenAgain(again: Consultation | undefined): Chosen | null {
    const adviser = again?.adviser;
    if (!adviser) return null;
    if (adviser.kind === 'asker') return { kind: 'asker' };
    if (adviser.kind === 'person') return { kind: 'person', accountId: adviser.accountId, principal: { ref: { kind: 'account', accountId: adviser.accountId },
        key: `account:${adviser.accountId}`, displayName: adviser.name, avatar: { id: adviser.accountId }, accessibilityLabel: adviser.name } };
    return { kind: 'participant', selection: adviser.selection, bot: adviser.kind === 'bot' };
}

/** The people the shared directory lists first, read once while the window stands. */
function useFirstPeople(sections: ReturnType<typeof useContextualStartParticipantSource>['sections']): readonly SelectionListOption[] | null {
    const section = sections.find(entry => entry.category === 'person')?.section;
    const [people, setPeople] = React.useState<readonly SelectionListOption[] | null>(null);
    const directory = section?.kind === 'dynamic' ? section : null;
    const resolveRef = React.useRef(directory?.resolve);
    React.useLayoutEffect(() => { resolveRef.current = directory?.resolve; });
    const resolverKey = directory?.resolverKey ?? null;
    React.useEffect(() => {
        const resolve = resolveRef.current;
        if (resolverKey === null || !resolve) return;
        const controller = new AbortController();
        // A directory that can't be read leaves its people to the whole list, which says why.
        Promise.resolve(resolve('', controller.signal)).then(result => { if (!controller.signal.aborted) setPeople(result.options); },
            () => { if (!controller.signal.aborted) setPeople(NO_PEOPLE); });
        return () => controller.abort();
    }, [resolverKey]);
    return directory ? people : NO_PEOPLE;
}

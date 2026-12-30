import * as React from 'react';
import { View, type ScrollView } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { WizardStepDots } from '@/components/onboarding/ui/WizardStepDots';
import {
    REVIEW_FINDING_DECISIONS,
    reviewFindingDecisionLabel,
    type ReviewFindingDecision,
} from '@/components/sessions/reviews/findings/ReviewFindingRow';
import { formatReviewFindingLocation, reviewSeverityLabel } from '@/components/sessions/reviews/findings/reviewFindingPresentation';
import type { ReviewFindingReviewer } from '@/components/reviews/finding/ReviewFindingBody';
import { GlassSurface } from '@/components/ui/glass/GlassSurface';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton, RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import { KeyboardShortcutHint } from '@/components/ui/keyboard/KeyHint';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { OneByOne, OneByOneArrivals } from '@/components/ui/oneByOne/OneByOne';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { resolveWorkspaceDisplayNameFromPath } from '@/sync/domains/workspaces/resolveWorkspaceDisplayNameFromPath';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { groupReviewWalk, isUndecidedReviewFinding, reviewWalkRowIds, reviewWalkSteps, type ReviewWalkFinding } from './reviewWalk';

export type ReviewWalkRow = ReviewWalkFinding & Readonly<{ reviewers: readonly ReviewFindingReviewer[] }>;

/** The one message the chosen findings go out in, as its owner prepared it. */
export type ReviewWalkMessage = Readonly<{
    text: string;
    /** The findings travel as cards beside the text, so the text itself names none of them. */
    findingsApart: boolean;
    /** Where the fixes are made; `null` when no computer here has the reviewed folder. */
    folder: string | null;
    start: (text: string) => Promise<void>;
}>;

type Props = Readonly<{
    title: string;
    round?: string;
    /** Every finding of the Review; the walk takes the undecided ones it finds when it opens. */
    rows: readonly ReviewWalkRow[];
    /** The shared finding body; `asking` opens the conversation with its reviewer. */
    renderFinding: (rowId: string, asking: boolean) => React.ReactNode;
    /** The finding's standing words from their owners. */
    findingFacts: (rowId: string) => readonly string[];
    /** `null` while it isn't known yet whether somebody can be asked. */
    askable: (rowId: string) => boolean | null;
    /** Its conversation has already begun, so it stands open. */
    talking: (rowId: string) => boolean;
    onShow: (rowId: string | null) => void;
    onDecide: (rowId: string, decision: ReviewFindingDecision) => void;
    onDecideMany: (rowIds: readonly string[], decision: ReviewFindingDecision) => Promise<Readonly<{ failed: readonly string[] }>>;
    onUndo: (rowId: string, revision: number) => Promise<boolean>;
    onOpenFinding: (rowId: string) => void;
    onDone: () => void;
    /** The accepted findings that aren't fixed yet, in or outside this walk: what one message takes along. */
    acceptedRowIds: readonly string[];
    /** A decision is still being saved, or a message is on its way. */
    sendBlocked: boolean;
    sending: boolean;
    prepare: (rowIds: readonly string[]) => Promise<ReviewWalkMessage | null>;
    /** The existing choice of where the fixes go (a running Session, a new one, one per folder). */
    onElsewhere: () => void;
    notice?: React.ReactNode;
    /** Why the last choice or message didn't get through. */
    failure?: React.ReactNode;
}>;

/**
 * A Review's findings one at a time: every blocker on a card, a stop that says what is left, the rest to fix, the small
 * remarks together, and at the end the one message that has the chosen ones fixed. A choice is stored when it is made,
 * so leaving in the middle loses nothing and the next walk starts at the first undecided one.
 */
export function ReviewOneByOne(props: Props): React.ReactElement {
    const { rows, onShow, acceptedRowIds } = props;
    const [walk, setWalk] = React.useState<ReadonlySet<string>>(() => new Set(reviewWalkRowIds(rows)));
    // A finding put off before counts as open again until it gets its answer in this walk.
    const [answered, setAnswered] = React.useState<ReadonlySet<string>>(NONE);
    const [history, setHistory] = React.useState<readonly string[]>([]);
    const groups = React.useMemo(() => groupReviewWalk(rows, walk), [rows, walk]);
    const steps = React.useMemo(() => reviewWalkSteps(groups), [groups]);
    const cards = React.useMemo(() => [...groups.blockers, ...groups.should], [groups]);
    const byId = React.useMemo(() => new Map(rows.map(row => [row.rowId, row])), [rows]);
    const open = (row: ReviewWalkRow | undefined, except?: string) => row !== undefined && row.rowId !== except
        && (isUndecidedReviewFinding(row) || (row.decision === 'defer' && !row.fixed && !answered.has(row.rowId)));

    const waiting = (step: (typeof steps)[number], except?: string) => step.kind === 'finding' ? open(byId.get(step.rowId), except)
        : step.kind === 'stop' ? [...groups.should, ...groups.small].some(row => open(row, except))
            : step.kind === 'small' ? groups.small.some(row => open(row, except)) : true;
    const [stepKey, setStepKey] = React.useState(() => steps.find(step => step.kind !== 'stop' && waiting(step))!.key);
    const at = Math.max(0, steps.findIndex(step => step.key === stepKey));
    const step = steps[at]!;
    const shown = step.kind === 'finding' ? byId.get(step.rowId) : undefined;

    const [asking, setAsking] = React.useState<string | null>(null);
    const [busy, setBusy] = React.useState(false);
    const scroller = React.useRef<ScrollView>(null);
    React.useEffect(() => { scroller.current?.scrollTo?.({ y: 0, animated: false }); }, [step.key]);
    const shownId = shown?.rowId ?? null;
    React.useEffect(() => { onShow(shownId); }, [onShow, shownId]);
    React.useEffect(() => () => onShow(null), [onShow]);

    const goOn = (except?: string) => setStepKey(steps.slice(at + 1).find(next => waiting(next, except))?.key ?? 'send');
    const next = () => { if (at < steps.length - 1) setStepKey(steps[at + 1]!.key); };
    const previous = at > 0 ? () => setStepKey(steps[at - 1]!.key) : undefined;
    const settle = (rowIds: readonly string[]) => {
        setAnswered(current => new Set([...current, ...rowIds]));
        setHistory(current => [...current.filter(id => !rowIds.includes(id)), ...rowIds]);
    };
    const decide = (rowId: string, decision: ReviewFindingDecision) => {
        props.onDecide(rowId, decision);
        settle([rowId]);
        goOn(rowId);
    };
    const decideMany = async (chosen: readonly ReviewWalkRow[], decision: ReviewFindingDecision, then: string) => {
        const rowIds = chosen.filter(row => open(row)).map(row => row.rowId);
        setBusy(true);
        const { failed } = await props.onDecideMany(rowIds, decision).finally(() => setBusy(false));
        settle(rowIds.filter(id => !failed.includes(id)));
        // What couldn't be saved stays here, with the reason above it.
        if (failed.length === 0) setStepKey(then);
    };

    const last = history.at(-1);
    const undoRevision = last === undefined ? null : byId.get(last)?.undoDecisionRevision ?? null;
    const undo = async () => {
        if (last === undefined || undoRevision === null) return;
        setBusy(true);
        const undone = await props.onUndo(last, undoRevision).finally(() => setBusy(false));
        if (!undone) return;
        setHistory(current => current.filter(id => id !== last));
        setAnswered(current => new Set([...current].filter(id => id !== last)));
        setStepKey(steps.some(item => item.key === `finding:${last}`) ? `finding:${last}` : groups.small.some(row => row.rowId === last) ? 'small' : stepKey);
    };

    const arrivals = rows.filter(row => !walk.has(row.rowId) && isUndecidedReviewFinding(row));
    const addArrivals = () => {
        const joined = new Set([...walk, ...arrivals.map(row => row.rowId)]);
        setWalk(joined);
        const added = groupReviewWalk(rows, new Set(arrivals.map(row => row.rowId)));
        const first = added.blockers[0] ?? added.should[0];
        // On a card the walk goes on from there; from the end it leads to what just joined.
        if (step.kind === 'send') setStepKey(first ? `finding:${first.rowId}` : 'small');
    };

    const stillOpen = [...cards, ...groups.small].filter(row => open(row));
    const firstOpen = steps.find(item => item.kind !== 'stop' && item.kind !== 'send' && waiting(item));
    const cardAt = shown ? cards.findIndex(row => row.rowId === shown.rowId) : -1;
    const position = shown ? t('reviewOneByOne.position', { current: cardAt + 1, total: cards.length })
        : step.kind === 'stop' ? t('reviewOneByOne.blockersDone')
            // The heading below already counts them; the line keeps its height.
            : step.kind === 'small' ? '\u00a0'
                : stillOpen.length > 0 ? t('reviewOneByOne.stillOpen', { count: stillOpen.length }) : t('reviewOneByOne.allDecided');

    const message = useWalkMessage(props, step.kind === 'send');
    const askable = shown ? props.askable(shown.rowId) : null;
    const talking = shown ? asking === shown.rowId || props.talking(shown.rowId) : false;
    const ask = (rowId: string) => {
        setAsking(rowId);
        scroller.current?.scrollToEnd?.({ animated: true });
    };
    // The place to write appears below the finding: it stays in sight while it takes its size, until something was asked.
    const keepComposerInSight = shown && asking === shown.rowId && !props.talking(shown.rowId)
        ? () => scroller.current?.scrollToEnd?.({ animated: true }) : undefined;
    const answer = (id: string, label: string, onPress: () => unknown, more?: Partial<WalkAnswer>): WalkAnswer => ({ id, label, onPress, disabled: busy, ...more });
    const onward = answer('go-on', t('reviewOneByOne.goOn'), () => goOn(), { primary: true });
    const answers = ((): readonly WalkAnswer[] => {
        if (shown) {
            const askAnswer = answer('ask', t('reviewOneByOne.ask'), () => ask(shown.rowId), { disabled: askable !== true && !talking });
            if (shown.fixed) return [askAnswer, onward];
            const decided = shown.decision !== 'undecided' && !open(shown);
            const one = (decision: ReviewFindingDecision) => answer(decision, reviewFindingDecisionLabel(decision), () => decide(shown.rowId, decision), {
                ...(decided ? { selected: shown.decision === decision } : { primary: decision === 'accept' }),
                disabled: busy || !shown.decidable || shown.decisionEditable === false });
            return [...DECISIONS_BEFORE_ASK.map(one), askAnswer, one('accept')];
        }
        if (step.kind === 'stop') {
            const count = groups.should.filter(row => open(row)).length;
            return [
                // Later leaves the rest undecided: the next walk starts there.
                answer('later', reviewFindingDecisionLabel('defer'), () => setStepKey('send')),
                ...(count > 0 ? [answer('accept', t('reviewOneByOne.fixAll', { count }), () => decideMany(groups.should, 'accept', groups.small.length > 0 ? 'small' : 'send'))] : []),
                onward,
            ];
        }
        if (step.kind === 'small') {
            const count = groups.small.filter(row => open(row)).length;
            return count === 0 ? [onward] : [
                answer('reject', count === 1 ? reviewFindingDecisionLabel('reject') : t('reviewOneByOne.leaveAll', { count }), () => decideMany(groups.small, 'reject', 'send')),
                answer('defer', reviewFindingDecisionLabel('defer'), () => decideMany(groups.small, 'defer', 'send')),
                answer('accept', count === 1 ? reviewFindingDecisionLabel('accept') : t('reviewOneByOne.fixAll', { count }), () => decideMany(groups.small, 'accept', 'send')),
            ];
        }
        return acceptedRowIds.length > 0 ? [answer('send', t('reviewOneByOne.send', { count: acceptedRowIds.length }), message.start, { primary: true,
            disabled: !message.ready || message.text.trim() === '' || props.sendBlocked, busy: props.sending || message.starting })]
            : [answer('done', t('common.done'), props.onDone, { primary: true })];
    })();
    // Only one finding's own answers have letters: what decides several at once is pressed.
    const pressLetter = useEventCallback((id: string) => { const pressed = shown ? answers.find(item => item.id === id) : undefined; if (pressed && !pressed.disabled) pressed.onPress(); });
    const keys = React.useMemo(() => Object.fromEntries(Object.entries(LETTERS).map(([id, letter]) => [letter, () => pressLetter(id)])), [pressLetter]);

    return (
        <View style={styles.page} testID="review-one">
            <ItemList ref={scroller} testID="review-one:page" keyboardAware>
                {props.notice}
                <PageHeader title={props.title} alwaysShowBack testID="review-one:header"
                    meta={props.round ? [{ key: 'round', text: props.round }] : undefined}
                    navigationTrailing={last === undefined ? null : <IconButton testID="review-one:undo" iconName="arrow-counter-clockwise" variant="plain"
                        accessibilityLabel={t('reviewOneByOne.undo')} tooltip={t('reviewOneByOne.undo')} disabled={busy || undoRevision === null} onPress={undo} />} />
                <ItemGroup surface="none" header="none"><BareSectionContent><View style={styles.above}><View style={styles.progress}>
                    <Text variant="meta" testID="review-one:position" style={styles.quiet}>{position}</Text>
                    <WizardStepDots kind="flow" currentStepIndex={at} stepCount={steps.length} complete={step.kind === 'send' && stillOpen.length === 0} />
                </View>
                {arrivals.length > 0 ? <OneByOneArrivals line={t('reviewOneByOne.arrived', { count: arrivals.length })} action={t('reviewOneByOne.addArrived')} onAdd={addArrivals} /> : null}
                </View></BareSectionContent></ItemGroup>
                {props.failure}
                <OneByOne itemKey={step.key} position={at} keys={keys} onNext={next} onPrevious={previous}>
                    {shown ? (
                        <WalkCard testID={`review-one:card:${shown.rowId}`}>
                            <View style={styles.cardHead}>
                                <Text variant="title" accessibilityRole="header" selectable>{shown.finding.title}</Text>
                                <FindingFacts row={shown} facts={props.findingFacts(shown.rowId)} />
                            </View>
                            <View onLayout={keepComposerInSight}>{props.renderFinding(shown.rowId, talking)}</View>
                        </WalkCard>
                    ) : step.kind === 'stop' ? (
                        <StopCard blockers={groups.blockers} should={groups.should.filter(row => open(row))} small={groups.small.filter(row => open(row)).length}
                            stillOpen={groups.blockers.filter(row => open(row)).length} onGo={setStepKey} />
                    ) : step.kind === 'small' ? (
                        <ItemGroup testID="review-one:small" title={t('reviewOneByOne.smallTitle', { count: groups.small.length })} description={groups.small.length > 1 ? t('reviewOneByOne.smallHint') : undefined}>
                            {groups.small.map(row => <Item key={row.rowId} testID={`review-one:small:${row.rowId}`} title={row.finding.title} titleLines={1}
                                detail={open(row) || row.decision === null ? undefined : reviewFindingDecisionLabel(row.decision)}
                                onPress={() => props.onOpenFinding(row.rowId)} />)}
                        </ItemGroup>
                    ) : (
                        <SendCard rows={acceptedRowIds.flatMap(id => byId.get(id) ?? [])} message={message} left={rows.filter(row => walk.has(row.rowId) && row.decision === 'reject').length}
                            later={rows.filter(row => walk.has(row.rowId) && row.decision === 'defer' && !open(row)).length} stillOpen={stillOpen.length}
                            onGoThrough={firstOpen ? () => setStepKey(firstOpen.key) : undefined} onElsewhere={props.onElsewhere} elsewhereDisabled={props.sendBlocked}
                            onOpen={rowId => cards.some(row => row.rowId === rowId) ? setStepKey(`finding:${rowId}`) : props.onOpenFinding(rowId)} />
                    )}
                </OneByOne>
            </ItemList>
            <PagePinnedBar testID="review-one:answers"><WalkAnswers answers={answers} letters={shown !== undefined} /></PagePinnedBar>
        </View>
    );
}

type WalkAnswer = Readonly<{ id: string; label: string; onPress: () => unknown; primary?: boolean; selected?: boolean; disabled?: boolean; busy?: boolean }>;

/** The answers side by side and each always in sight; one that doesn't fit takes the next line, never a menu. */
function WalkAnswers(props: Readonly<{ answers: readonly WalkAnswer[]; letters: boolean }>) {
    const phone = useDeviceType() === 'phone';
    return <RoundButtonSizeScope size={phone ? 'sheet' : 'normal'} presentation="uniform"><View style={styles.answers}>{props.answers.map(answer => {
        const filled = answer.primary === true || answer.selected === true;
        const letter = props.letters ? LETTERS[answer.id as keyof typeof LETTERS] : undefined;
        return <View key={answer.id} style={phone ? styles.phoneAnswer : null}>
            <RoundButton testID={`review-one:${answer.id}`} display={filled ? 'default' : 'secondary'} title={answer.label}
                selected={answer.selected} disabled={answer.disabled} loading={answer.busy} onPress={() => { void answer.onPress(); }}
                trailing={letter ? <KeyboardShortcutHint label={letter.toUpperCase()} tone={filled ? 'onFill' : 'menu'} /> : undefined} />
        </View>;
    })}</View></RoundButtonSizeScope>;
}

/** The one thing in front of the person: a finding, the stop after the blockers, or the message. */
function WalkCard(props: React.PropsWithChildren<Readonly<{ testID: string }>>) {
    return <ItemGroup surface="none" header="none"><BareSectionContent>
        <GlassSurface surfaceGroup="card" nested finishRole="card" style={styles.card}><View testID={props.testID} style={styles.cardBody}>{props.children}</View></GlassSurface>
    </BareSectionContent></ItemGroup>;
}

function CardHero(props: Readonly<{ title: string; line?: string }>) {
    return <View style={styles.hero}>
        <Text variant="title" accessibilityRole="header" style={styles.centered}>{props.title}</Text>
        {props.line ? <Text variant="body" style={[styles.centered, styles.quiet]}>{props.line}</Text> : null}
    </View>;
}

/** Findings by their names alone; a press goes to the finding. */
function FindingNames(props: Readonly<{ names: readonly Readonly<{ key: string; title: string; testID: string; onPress: () => void }>[] }>) {
    return <View style={styles.names}>{props.names.map(name => <View key={name.key} style={styles.name}><RoundButton testID={name.testID} size="small" display="secondary" title={name.title} titleNumberOfLines={2} onPress={name.onPress} /></View>)}</View>;
}

/** Severity and who found it, then what its owners say about it ("On lines these changes didn’t touch"). The place is the one
 * long fact, so it has its own line: joined to the others it broke before and after itself on a phone. */
function FindingFacts(props: Readonly<{ row: ReviewWalkRow; facts: readonly string[] }>) {
    const { row } = props;
    const found = row.reviewers.map((reviewer, index) => t(index === 0 ? 'runPage.review.foundIt' : 'runPage.review.agrees', { reviewer: reviewer.label }));
    const location = formatReviewFindingLocation(row.finding);
    return <>
        <Text variant="meta" selectable style={styles.quiet}>{joinHappierFacts(reviewSeverityLabel(row.finding.severity), ...found, ...props.facts)}</Text>
        {location ? <Text variant="meta" selectable style={styles.quiet}>{location}</Text> : null}
    </>;
}

/** After the blockers: what was decided, and every title that is left, so the person can stop here with a clear picture. */
function StopCard(props: Readonly<{ blockers: readonly ReviewWalkRow[]; should: readonly ReviewWalkRow[]; small: number; stillOpen: number; onGo: (key: string) => void }>) {
    return (
        <WalkCard testID="review-one:stop">
            <CardHero title={t('reviewOneByOne.blockersDecided', { decided: props.blockers.length - props.stillOpen, total: props.blockers.length })}
                line={t('reviewOneByOne.left', { should: props.should.length, small: props.small })} />
            <FindingNames names={[...props.should.map(row => ({ key: row.rowId, title: row.finding.title, testID: `review-one:left:${row.rowId}`, onPress: () => props.onGo(`finding:${row.rowId}`) })),
                ...(props.small > 0 ? [{ key: 'small', title: t('reviewOneByOne.smallTitle', { count: props.small }), testID: 'review-one:left:small', onPress: () => props.onGo('small') }] : [])]} />
        </WalkCard>
    );
}

function SendCard(props: Readonly<{
    rows: readonly ReviewWalkRow[]; message: ReturnType<typeof useWalkMessage>;
    left: number; later: number; stillOpen: number; onGoThrough?: () => void;
    onElsewhere: () => void; elsewhereDisabled: boolean; onOpen: (rowId: string) => void;
}>) {
    const { message, rows } = props;
    const rest = joinHappierFacts(props.left > 0 ? t('reviewOneByOne.stays', { count: props.left }) : null,
        props.later > 0 ? t('reviewOneByOne.later', { count: props.later }) : null,
        props.stillOpen > 0 ? t('reviewOneByOne.stillOpen', { count: props.stillOpen }) : null);
    return (
        <WalkCard testID="review-one:last">
            <CardHero title={rows.length > 0 ? t('reviewOneByOne.sendTitle', { count: rows.length }) : t('reviewOneByOne.nothing')} />
            {rows.length > 0 ? <>
                <FindingNames names={rows.map(row => ({ key: row.rowId, title: row.finding.title, testID: `review-one:chosen:${row.rowId}`, onPress: () => props.onOpen(row.rowId) }))} />
                {message.failed ? <SurfaceStateCard testID="review-one:message-failed" kind="error" size="line" title={t('reviewOneByOne.messageFailed')}
                    action={{ label: t('common.retry'), testID: 'review-one:message-retry', onPress: message.retry }} />
                    : message.ready ? <FieldTextInput testID="review-one:message" multiline growWithText value={message.text} onChangeText={message.edit}
                        accessibilityLabel={t('reviewOneByOne.message')} />
                        : <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} />}
                <View testID="review-one:folder" style={styles.folder}>
                    <Icon name="folder" />
                    <View style={styles.folderWords}>
                        <Text variant="label">{message.folder ? t('reviewOneByOne.fixesIn', { folder: resolveWorkspaceDisplayNameFromPath(message.folder) }) : t('reviewOneByOne.fixesAnywhere')}</Text>
                        {message.folder ? <Text variant="meta" numberOfLines={1} style={styles.quiet}>{message.folder}</Text> : null}
                    </View>
                    {/* An existing Session takes the findings as they are, so a changed message keeps to a new one. */}
                    {message.edited ? null : <View><TextLinkButton testID="review-one:elsewhere" size="meta" label={t('reviewOneByOne.elsewhere')}
                        disabled={props.elsewhereDisabled} onPress={props.onElsewhere} /></View>}
                </View>
            </> : null}
            {rest ? <View style={styles.rest}>
                <Text variant="meta" testID="review-one:rest" style={styles.quiet}>{rest}</Text>
                {props.onGoThrough ? <View><TextLinkButton testID="review-one:go-through" size="meta" label={t('reviewOneByOne.goThrough')} onPress={props.onGoThrough} /></View> : null}
            </View> : null}
        </WalkCard>
    );
}

/** The message for exactly the chosen findings: prepared once per set, and the person's own words kept with it. */
function useWalkMessage(props: Pick<Props, 'acceptedRowIds' | 'sendBlocked' | 'prepare'>, wanted: boolean) {
    const key = props.acceptedRowIds.join('\n');
    const asked = React.useRef<string | null>(null);
    const [prepared, setPrepared] = React.useState<Readonly<{ key: string; message: ReviewWalkMessage | null }> | null>(null);
    const [edit, setEdit] = React.useState<Readonly<{ key: string; text: string }> | null>(null);
    const [starting, setStarting] = React.useState(false);
    const { acceptedRowIds, prepare, sendBlocked } = props;
    React.useEffect(() => {
        // Preparing itself blocks sending for a moment, so one set asks once and its answer is never dropped for that.
        if (!wanted || key === '' || sendBlocked || asked.current === key) return;
        asked.current = key;
        void prepare(acceptedRowIds).then(message => { if (asked.current === key) setPrepared({ key, message }); });
    }, [acceptedRowIds, key, prepare, prepared, sendBlocked, wanted]);
    const current = prepared?.key === key ? prepared : null;
    const message = current?.message ?? null;
    // Words that name no finding fit every set; a text that lists them belongs to its own.
    const editKey = message?.findingsApart ? '' : key;
    const own = edit?.key === editKey ? edit.text : null;
    return {
        ready: message !== null, failed: current !== null && message === null, folder: message?.folder ?? null,
        text: own ?? message?.text ?? '', edited: own !== null && own !== message?.text, starting,
        edit: (text: string) => setEdit({ key: editKey, text }),
        retry: () => { asked.current = null; setPrepared(null); },
        start: async () => {
            if (!message) return;
            setStarting(true);
            await message.start(own ?? message.text).finally(() => setStarting(false));
        },
    };
}

const NONE: ReadonlySet<string> = new Set();
const LETTERS = { reject: 'i', defer: 'd', ask: 'a', accept: 'f' } as const;
/** Leave it, Later, Ask, Fix it: the answer that does something stands last, under the thumb. */
const DECISIONS_BEFORE_ASK = REVIEW_FINDING_DECISIONS.filter(decision => decision !== 'accept');

const styles = StyleSheet.create((theme) => ({
    page: { flex: 1 },
    above: { gap: theme.space.s8, paddingBottom: theme.space.s8 },
    progress: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.space.s12 },
    answers: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: theme.space.s8 },
    phoneAnswer: { flexGrow: 1 },
    card: { borderRadius: theme.borderRadius.xl, overflow: 'hidden', borderWidth: 1, borderColor: theme.colors.border.default },
    cardBody: { gap: theme.space.s20, padding: theme.space.s20 },
    cardHead: { gap: theme.space.s6 },
    hero: { alignItems: 'center', gap: theme.space.s6, paddingTop: theme.space.s12 },
    centered: { textAlign: 'center' },
    names: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: theme.space.s8 },
    name: { maxWidth: '100%' },
    folder: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    folderWords: { flex: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary },
    rest: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: theme.space.s12 },
}));

import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import {
    REVIEW_FINDING_DECISIONS,
    reviewFindingDecisionLabel,
    type ReviewFindingDecision,
} from '@/components/sessions/reviews/findings/ReviewFindingRow';
import type { ReviewApplyPreview } from '@/components/reviews/finding/useReviewFindingsModel';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { ReviewFindingParts, ReviewFindingReviewer } from '@/components/reviews/finding/ReviewFindingBody';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { StoryDeckKeyboardShortcuts } from '@/components/ui/storyDeck/StoryDeckKeyboardShortcuts';
import { useNativeBackLayerBackHandler } from '@/components/ui/overlays/NativeBackLayerBoundary';
import { OneByOneArrivals } from '@/components/ui/oneByOne/OneByOne';
import { Text } from '@/components/ui/text/Text';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { ESCAPE_LAYER_PRIORITIES, useEscapeLayer } from '@/keyboard/escape';
import { shadowLevelStyle } from '@/shadowElevation';
import { t } from '@/text';

import type { ReviewLeaveKindParts } from './ReviewLeaveKind';
import { ReviewWalkSendCard, ReviewWalkSmallCard, ReviewWalkStopCard } from './ReviewWalkCards';
import type { ReviewWalkWay } from './ReviewWalkDeck';
import { ReviewWalkFindingCard, ReviewWalkFrame, type ReviewWalkAnswer, type ReviewWalkBar } from './ReviewWalkFrame';
import { groupReviewWalk, isUndecidedReviewFinding, reviewWalkRowIds, reviewWalkSteps, type ReviewWalkFinding } from './reviewWalk';
import { readRetainedWalkMessage, useWalkMessage } from './useWalkMessage';

export type ReviewWalkRow = ReviewWalkFinding & Readonly<{ reviewers: readonly ReviewFindingReviewer[] }>;

/** The one message the chosen findings go out in, as its owner prepared it. */
export type ReviewWalkMessage = Readonly<{
    text: string;
    /** Where the fixes are made; `null` when no computer here has the reviewed folder. */
    folder: string | null;
    preview?: ReviewApplyPreview;
}>;

/** Comments that live elsewhere go through the same walk: they are answered there, and nothing here is stored. */
export type ReviewWalkComments = Readonly<{
    /** Where they are ("GitHub"), and how it names the item they are on ("#48"). */
    source: string;
    subject: string;
    recipient?: Readonly<{ label: string; agentId?: string }>;
    author: (rowId: string) => string;
    /** Answered over there, which can't be taken back from here. */
    replied: ReadonlySet<string>;
    /** Somebody can be asked to fix them. */
    fixable: boolean;
    /** Whether an answer can be written there now. */
    replyable: (rowId: string) => boolean;
}>;

/** A round that settled after the one this walk goes through. */
export type ReviewWalkNewerRound = Readonly<{ from: number; round: number; onLook: () => void }>;

type Props = Readonly<{
    title: string;
    comments?: ReviewWalkComments;
    round?: string;
    /** Every finding of the Review; the walk takes the undecided ones it finds when it opens. */
    rows: readonly ReviewWalkRow[];
    /** The shared finding body; `asking` opens the conversation with its reviewer. */
    renderFinding: (rowId: string, asking: boolean, arrange: (parts: ReviewFindingParts & Readonly<{
        /** Its words have no first line of their own to lead the card. */
        untitled?: boolean }>) => React.ReactNode) => React.ReactNode;
    /** The field for the next question to its reviewer; `null` while nobody can be asked. */
    renderAsk: (rowId: string, onAnswered: () => void) => React.ReactNode;
    /** The finding's own lines, small enough for the last card. */
    renderSmall: (rowId: string) => React.ReactNode;
    /** Offers on the last card to leave this kind in the next Review too; left out where nothing can keep it. */
    withLeaveKind?: (left: readonly ReviewWalkRow[], card: (parts?: ReviewLeaveKindParts) => React.ReactNode) => React.ReactNode;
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
    send: (destination: 'start' | 'elsewhere', rowIds: readonly string[], text: string, preview?: ReviewApplyPreview) => Promise<boolean>;
    draftLifetime?: ServerAccountScopeLifetime | null;
    draftKey?: string;
    /** The walk stays with its own round and offers this one. */
    newer?: ReviewWalkNewerRound;
    /** Its Home doesn't answer: the card stays readable, and nothing it would have to save or ask can be pressed. */
    offline?: boolean;
    /** Why nothing can be saved now. */
    notice?: React.ReactNode;
    /** Why the last choice or message didn't get through. */
    failure?: React.ReactNode;
}>;

/**
 * A Review's findings one at a time: every blocker on a card, a stop that says what is left, the rest to fix, several small
 * remarks together, and at the end the one message that has the chosen ones fixed. A choice is stored when it is made,
 * so leaving in the middle loses nothing and the next walk starts at the first undecided one.
 */
export function ReviewOneByOne(props: Props): React.ReactElement {
    const { rows, onShow, acceptedRowIds, comments } = props;
    const [draft] = React.useState(() => readRetainedWalkMessage(props.draftLifetime, props.draftKey));
    const [walk, setWalk] = React.useState<ReadonlySet<string>>(() => new Set(
        // Comments keep their place in the row of bars, so the walk opened again shows what was answered.
        comments ? rows.map(row => row.rowId) : reviewWalkRowIds(rows)));
    // A finding put off before counts as open again until it gets its answer in this walk.
    const [answered, setAnswered] = React.useState<ReadonlySet<string>>(NONE);
    const [history, setHistory] = React.useState<readonly string[]>([]);
    const groups = React.useMemo(() => groupReviewWalk(rows, walk), [rows, walk]);
    const steps = React.useMemo(() => reviewWalkSteps(groups), [groups]);
    const byId = React.useMemo(() => new Map(rows.map(row => [row.rowId, row])), [rows]);
    const open = (row: ReviewWalkRow | undefined, except?: string) => row !== undefined && row.rowId !== except
        && (isUndecidedReviewFinding(row) || (row.decision === 'defer' && !row.fixed && !answered.has(row.rowId)));

    const waiting = (step: (typeof steps)[number], except?: string) => step.kind === 'finding' ? open(byId.get(step.rowId), except)
        : step.kind === 'stop' ? [...groups.should, ...groups.small].some(row => open(row, except))
            : step.kind === 'small' ? groups.small.some(row => open(row, except)) : true;
    // Where it stands, and how the card before went away: a decided one leaves, moving between them only turns the page.
    const [{ stepKey, wentBy }, setPlace] = React.useState<Readonly<{ stepKey: string; wentBy: ReviewWalkWay | null }>>(() => ({
        stepKey: draft ? 'send' : steps.find(step => step.kind !== 'stop' && waiting(step))!.key, wentBy: null }));
    const setStepKey = (key: string, went: ReviewWalkWay | null = null) => { setPlace({ stepKey: key, wentBy: went }); setAsking(null); };
    const at = Math.max(0, steps.findIndex(step => step.key === stepKey));
    const step = steps[at]!;
    /** The card a finding stands on by itself. */
    const cardOf = (rowId: string) => steps.find(item => item.kind === 'finding' && item.rowId === rowId)?.key;
    const shown = step.kind === 'finding' ? byId.get(step.rowId) : undefined;

    const [asking, setAsking] = React.useState<string | null>(null);
    const [busy, setBusy] = React.useState(false);
    const shownId = shown?.rowId ?? null;
    React.useEffect(() => { onShow(shownId); }, [onShow, shownId]);
    React.useEffect(() => () => onShow(null), [onShow]);

    /** Its answer is written over there: the walk goes on, and there is nothing to take back. */
    const onAnswered = (rowId: string) => { setHistory(current => current.filter(id => id !== rowId)); goOn(rowId, 'down'); };
    const goOn = (except?: string, went: ReviewWalkWay | null = null) => setStepKey(steps.slice(at + 1).find(next => waiting(next, except))?.key ?? 'send', went);
    const settle = (rowIds: readonly string[]) => {
        setAnswered(current => new Set([...current, ...rowIds]));
        setHistory(current => [...current.filter(id => !rowIds.includes(id)), ...rowIds]);
    };
    const decide = (rowId: string, decision: ReviewFindingDecision) => {
        props.onDecide(rowId, decision);
        settle([rowId]);
        goOn(rowId, WAY_OF[decision]);
    };
    const decideMany = async (chosen: readonly ReviewWalkRow[], decision: ReviewFindingDecision, then: string) => {
        const rowIds = chosen.filter(row => open(row)).map(row => row.rowId);
        setBusy(true);
        const { failed } = await props.onDecideMany(rowIds, decision).finally(() => setBusy(false));
        settle(rowIds.filter(id => !failed.includes(id)));
        // What couldn't be saved stays here, with the reason above it.
        if (failed.length === 0) setStepKey(then, WAY_OF[decision]);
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
        setStepKey(cardOf(last) ?? (groups.small.some(row => row.rowId === last) ? 'small' : stepKey));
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

    const firstOpen = steps.find(item => item.kind !== 'stop' && item.kind !== 'send' && waiting(item));
    // One bar for every finding, as the line beside them counts: the stop and the message are no findings of their own.
    const findings = [...groups.blockers, ...groups.should, ...groups.small];
    const stillOpen = findings.filter(row => open(row));
    // The walk goes past what is put off, but that still needs a person: it is for later, not decided.
    const later = rows.filter(row => row.decision === 'defer' && !row.fixed && !(walk.has(row.rowId) && open(row)));
    const bars = findings.map((row): ReviewWalkBar => ({ key: row.rowId, label: joinHappierFacts(row.finding.title, row.decision === null || row.decision === 'undecided' ? null : reviewFindingDecisionLabel(row.decision)),
        ...(row !== shown && !open(row) ? { onPress: () => setStepKey(cardOf(row.rowId) ?? 'small') } : {}),
        state: row === shown || (step.kind === 'small' && groups.small.includes(row) && open(row)) ? 'current' : open(row) ? 'open' : row.decision === 'accept' || row.fixed ? 'decided' : 'aside' }));
    const line = shown ? joinHappierFacts(t('reviewOneByOne.position', { current: findings.indexOf(shown) + 1, total: findings.length }), props.round,
        comments ? t('reviewOneByOne.comments.by', { author: comments.author(shown.rowId), source: comments.source }) : shown.reviewers.length > 0 ? t('reviewOneByOne.foundBy', { reviewers: shown.reviewers.map(reviewer => reviewer.label).join(', ') }) : null)
        : step.kind === 'stop' ? t('reviewOneByOne.blockersDone')
            : stillOpen.length > 0 ? t('reviewOneByOne.stillOpen', { count: stillOpen.length })
                : later.length > 0 ? t('reviewOneByOne.later', { count: later.length }) : t(comments ? 'reviewOneByOne.comments.lookedAt' : 'reviewOneByOne.allDecided');

    const left = rows.filter(row => walk.has(row.rowId) && row.decision === 'reject');
    const message = useWalkMessage({ ...props, sendBlocked: props.sendBlocked || props.offline === true }, step.kind === 'send', draft);
    const sendRows = message.rows ?? acceptedRowIds.flatMap(id => byId.get(id) ?? []);
    const askable = shown ? props.askable(shown.rowId) : null;
    const talking = shown ? asking === shown.rowId || props.talking(shown.rowId) : false;
    const field = shown && asking === shown.rowId && !props.offline ? props.renderAsk(shown.rowId, () => onAnswered(shown.rowId)) : null;
    const letters = comments ? COMMENT_LETTERS : LETTERS;
    const held = busy || props.offline === true;
    const answer = (id: string, label: string, onPress: () => unknown, more?: Partial<ReviewWalkAnswer>): ReviewWalkAnswer => ({ id, label, onPress, disabled: held,
        ...(shown ? { letter: letters[id] } : {}), ...more });
    const onward = answer('go-on', t('reviewOneByOne.goOn'), () => goOn(), { primary: true, disabled: busy });
    const answers = ((): readonly ReviewWalkAnswer[] => {
        if (shown) {
            const askAnswer = answer('ask', t('reviewOneByOne.ask'), () => setAsking(shown.rowId), { disabled: props.offline || (askable !== true && !talking) });
            if (shown.fixed) return [askAnswer, onward];
            const decided = shown.decision !== 'undecided' && !open(shown);
            const one = (decision: ReviewFindingDecision) => answer(decision, reviewFindingDecisionLabel(decision), () => decide(shown.rowId, decision), {
                ...(decided ? { selected: shown.decision === decision } : { primary: decision === 'accept' }),
                disabled: held || !shown.decidable || shown.decisionEditable === false || (decision === 'accept' && comments?.fixable === false) });
            if (comments) return [one('reject'), answer('reply', t('reviewOneByOne.comments.reply'), () => setAsking(shown.rowId), { disabled: held || !comments.replyable(shown.rowId) }), one('accept')];
            return [...DECISIONS_BEFORE_ASK.map(one), askAnswer, one('accept')];
        }
        if (step.kind === 'stop') {
            const count = groups.should.filter(row => open(row)).length;
            return [
                // Later leaves the rest undecided: the next walk starts there.
                answer('later', reviewFindingDecisionLabel('defer'), () => setStepKey('send'), { disabled: busy }),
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
        const { newer } = props;
        const look = newer ? answer('look-newer', t('reviewOneByOne.lookAtRound', { round: newer.round }), newer.onLook, { primary: sendRows.length === 0, disabled: busy }) : null;
        return sendRows.length > 0 ? [...(look ? [look] : []), answer('send', t(look ? 'reviewOneByOne.sendAllTheSame' : 'reviewOneByOne.send', { count: sendRows.length }), message.start, { primary: true,
            disabled: message.disabled, busy: props.sending || message.starting })]
            : [look ?? answer('done', t(comments ? 'reviewOneByOne.comments.back' : 'common.done'), props.onDone, { primary: true, disabled: busy })];
    })();
    // On the last card the same offer is one of its answers.
    const newerNote = props.newer && step.kind !== 'send' ? <OneByOneArrivals testID="review-one:newer" actionTestID="review-one:newer-look" line={t('reviewOneByOne.newerRound', { round: props.newer.round })}
        hint={t('reviewOneByOne.newerHint', { round: props.newer.from })} action={t('reviewOneByOne.lookAtIt')} onAdd={props.newer.onLook} /> : null;
    // Only one finding's own answers have keys: what decides several at once is pressed.
    const pressAnswer = useEventCallback((id: string) => { const pressed = shown && !field ? answers.find(item => item.id === id) : undefined; if (pressed && !pressed.disabled) pressed.onPress(); });
    const takeBack = useEventCallback(() => { if (last !== undefined && undoRevision !== null && !held) void undo(); });
    const leave = useEventCallback(() => { if (field) setAsking(null); else props.onDone(); });
    // Escape and Back while writing close the field, not the page or window the walk stands in.
    useEscapeLayer({ enabled: field !== null, priority: ESCAPE_LAYER_PRIORITIES.inputEditing, allowEditableTarget: true, onEscape: () => setAsking(null), onBrowserBack: () => setAsking(null) });
    useNativeBackLayerBackHandler(field !== null, () => { setAsking(null); return true; });
    const keys = React.useMemo(() => ({ ...Object.fromEntries(Object.entries(letters).map(([id, letter]) => [letter, () => pressAnswer(id)])),
        ArrowRight: () => pressAnswer('accept'), ArrowLeft: () => pressAnswer('reject'), z: takeBack }), [letters, pressAnswer, takeBack]);
    const swipable = shown && !field && answers.some(item => item.id === 'accept' && !item.disabled);

    const sendCard = (leaveKind?: ReviewLeaveKindParts) => <ReviewWalkSendCard rows={sendRows} message={message} left={left} comments={comments} leaveKind={leaveKind} newer={props.newer}
        later={later} stillOpen={stillOpen.length} renderSmall={props.renderSmall}
        onGoThrough={firstOpen ? () => setStepKey(firstOpen.key) : undefined}
        onOpen={rowId => { const card = cardOf(rowId); if (card) setStepKey(card); else props.onOpenFinding(rowId); }} />;
    return (
        <ReviewWalkFrame title={props.title} line={line} onBack={props.onDone} undo={last === undefined ? null : { disabled: held || undoRevision === null, onPress: () => { void undo(); } }}
            bars={bars} cardKey={step.key} wentBy={wentBy} more={at < steps.length - 1} answers={answers}
            swipe={swipable ? { right: { label: reviewFindingDecisionLabel('accept'), onPress: () => pressAnswer('accept') }, left: { label: reviewFindingDecisionLabel('reject'), onPress: () => pressAnswer('reject') } } : null}
            question={field ? <View style={styles.ask}>
                <IconButton testID="review-one:ask-close" iconName="arrow-left" variant="plain" accessibilityLabel={t('common.back')} onPress={() => setAsking(null)} />
                <View style={styles.askField}>{field}</View>
            </View> : undefined}
            above={props.notice || props.failure || arrivals.length > 0 || newerNote ? <>
                {props.notice}
                {newerNote}
                {arrivals.length > 0 ? <OneByOneArrivals line={t('reviewOneByOne.arrived', { count: arrivals.length })} hint={t('reviewOneByOne.arrivedHint')} action={t('reviewOneByOne.addArrived')} onAdd={addArrivals} /> : null}
                {props.failure}
            </> : null}>
            <StoryDeckKeyboardShortcuts onAdvance={noAdvance} onDismiss={leave} keys={keys} />
            {shown ? props.renderFinding(shown.rowId, talking, parts => (
                <ReviewWalkFindingCard testID={`review-one:card:${shown.rowId}`} title={parts.untitled ? null : shown.finding.title} facts={props.findingFacts(shown.rowId)}
                    picture={parts.picture} code={parts.code} why={parts.why} beside={parts.verified || parts.picture || parts.fix || parts.notice || parts.more ? <FindingBeside parts={parts} /> : null} />
            )) : step.kind === 'stop' ? <ReviewWalkStopCard blockers={groups.blockers.length} stillOpen={groups.blockers.filter(row => open(row)).length}
                should={groups.should.filter(row => open(row))} small={groups.small.filter(row => open(row)).length} onGo={setStepKey} />
                : step.kind === 'small' ? <ReviewWalkSmallCard rows={groups.small} onOpen={props.onOpenFinding}
                    answerOf={row => open(row) || row.decision === null ? null : reviewFindingDecisionLabel(row.decision)} /> : props.withLeaveKind ? props.withLeaveKind(left, sendCard) : sendCard()}
        </ReviewWalkFrame>
    );
}

/** How a finding is known, what to do about it in words, and what was said about it. */
function FindingBeside({ parts }: Readonly<{ parts: ReviewFindingParts }>) {
    const { theme } = useUnistyles();
    return <>
        {parts.verified}
        {parts.picture && parts.code ? <View style={styles.code}>{parts.code}</View> : null}
        {parts.fix ? <View style={styles.how}>
            <Icon name="wrench" size={ICON_SIZE.md} color={theme.colors.text.primary} />
            <View style={styles.howWords}>
                <Text variant="body" emphasis="medium">{t('reviewWalkthrough.detail.suggestedFix')}</Text>
                {parts.fix}
            </View>
        </View> : null}
        {parts.notice}
        {parts.more}
    </>;
}

const NONE: ReadonlySet<string> = new Set();
/** Fixed goes to the right, as it is to the left, later down and out of sight. */
const WAY_OF: Readonly<Record<ReviewFindingDecision, ReviewWalkWay>> = { accept: 'right', reject: 'left', defer: 'down' };
/** Enter presses what has the focus; it decides nothing by itself. */
const noAdvance = () => {};
const LETTERS: Readonly<Record<string, string>> = { reject: 'i', defer: 'd', ask: 'a', accept: 'f' };
/** Leave it, Reply, Fix it. */
const COMMENT_LETTERS: Readonly<Record<string, string>> = { reject: 'l', reply: 'r', accept: 'f' };
/** Leave it, Later, Ask, Fix it: the answer that does something stands last, under the thumb. */
const DECISIONS_BEFORE_ASK = REVIEW_FINDING_DECISIONS.filter(decision => decision !== 'accept');

const styles = StyleSheet.create((theme) => ({
    // The picture has the lines' place on the card, so they stand on their own ground here.
    code: { borderRadius: 12, overflow: 'hidden', backgroundColor: theme.colors.surface.inset },
    how: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10 },
    howWords: { flex: 1, minWidth: 0 },
    // The answers' place becomes one field, its way back inside it.
    ask: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, minHeight: 52, paddingLeft: theme.space.s6, borderRadius: 16, borderWidth: 1, borderColor: theme.colors.edge.default,
        backgroundColor: theme.colors.edge.cardFill, ...shadowLevelStyle(theme.colors.shadowLevels[1]) },
    askField: { flex: 1, minWidth: 0 },
}));

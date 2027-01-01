import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { ReviewRoundBindingV1 } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import type { WorkflowGoalMeasurementSourceV1 } from '@happier-dev/protocol/workflows/workflowGoalConditionsV1';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SentenceChoice } from '@/components/workflows/sentence/SentenceChoice';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import { GoalConditionFields, GoalConditionLine, type GoalConditionLineState } from './GoalConditionLines';
import { describeGoalComparison, describeGoalSourceName, describeGoalUnit, GOAL_COMPARATORS, readGoalTargetNumber, writeGoalAmount, type GoalComparator } from './sessionGoalConditionViews';

export type SessionGoalConditionView = Readonly<{
    id: string;
    name: string;
    target: string;
    state: GoalConditionLineState;
    /** It counts fixed cases: taking it out needs a reason, which stays in the history. */
    needsReason?: true;
    /** Opens the evidence that answered this condition. */
    onOpen?: () => void;
    /** Only for a condition a person answers: what they last said, null before the first answer. */
    personAnswer?: GoalPersonAnswer | null;
    /**
     * Why the Goal isn't there yet on this line. `checkedAgain`: the line still shows what the last check said, from
     * before another condition was changed, and only the next check settles it.
     */
    open?: 'missing' | 'checkedAgain';
    /** Nothing has been said about it, now or before. */
    unanswered?: true;
    /** It was looked at and nobody could say: the person may leave it out. */
    stuck?: true;
}>;

export type GoalPersonAnswer = 'yes' | 'no';

export type SessionGoalPastAnswerView = Readonly<{
    id: string;
    name: string;
    target: string;
    /** Absent for a condition that was taken out before anything had answered it. */
    state?: GoalConditionLineState;
    /** When it stopped counting, in the words people read elsewhere. */
    changed: string;
    /** It isn't a condition of this Goal any more. */
    leftOut?: true;
    /** Why it was changed, where somebody said so. */
    reason?: string;
    onOpen?: () => void;
}>;

export type SessionGoalConditionDraft = Readonly<{
    id: string;
    name: string;
    /** Words, or only the number where `source` reads one. */
    target: string;
    /** Who says whether it holds. */
    proof: 'self' | 'independent' | 'person';
    /** Where the number comes from. */
    source?: Readonly<{
        from: WorkflowGoalMeasurementSourceV1;
        comparator: GoalComparator;
        unit: string;
        /** What the source said it measures; null where it wasn't read before it was saved. */
        measures: Readonly<{ measure: string; subject: string }> | null;
        /** Chosen in this edit: only then does a reading say what is measured. */
        chosen?: true;
        /** What the person knows the chosen number by. The Goal keeps only what it reads. */
        called?: string;
    }>;
    /** The round of a Review that answers it, in words. */
    review?: ReviewRoundBindingV1;
}>;

export type SessionGoalReadingMeaning = Readonly<{ measure: string; subject: string; unit: string }>;
export type SessionGoalScriptSource = Extract<WorkflowGoalMeasurementSourceV1, { kind: 'project_script' }>;
export type SessionGoalCatalogSource = Extract<WorkflowGoalMeasurementSourceV1, { kind: 'reading' }>;
export type SessionGoalReview = Readonly<{
    id: string;
    title: string;
    /** Oldest first. */
    rounds: readonly Readonly<{ ordinal: number; state: string }>[];
}>;
export type SessionGoalSavedNumber = Readonly<{ title: string; binding: SessionGoalCatalogSource['binding'] }>;

const SCRIPT_ITEM = 'script:';
const SAVED_NUMBER_ITEM = 'saved-number';
const REVIEW_ITEM = 'review:';

const SOURCE_WORDS = {
    command: 'goalControl.conditions.commandSays', reading: 'goalControl.conditions.serviceSays', project_script: 'goalControl.conditions.scriptSays',
} as const;

function describeSource(source: WorkflowGoalMeasurementSourceV1, called?: string): string {
    return t(SOURCE_WORDS[source.kind], { name: called ?? describeGoalSourceName(source) });
}

const PROOF_WORDS = {
    self: 'goalControl.conditions.agentChecks', independent: 'goalControl.conditions.secondAgentChecks', person: 'goalControl.conditions.personSays',
} as const;

function isProof(id: string): id is SessionGoalConditionDraft['proof'] {
    return id in PROOF_WORDS;
}

/** A Goal's own "How we'll know it worked": one line per condition, and what earlier wording was told. */
export function SessionGoalConditions(props: Readonly<{
    id?: 'plan-goal';
    conditions: readonly SessionGoalConditionView[];
    past: readonly SessionGoalPastAnswerView[];
    /** Opens the editor at this line. Null for somebody who can only read this Goal, and for a Goal that is done. */
    onEdit?: ((conditionId: string) => void) | null;
    /** Takes one condition out of the Goal, once the person has read what that means. */
    onLeaveOut?: ((conditionId: string, reason?: string) => void) | null;
    onAnswer?: ((conditionId: string, answer: GoalPersonAnswer) => void) | null;
    disabled?: boolean;
    /** Before the plan's work starts, a line nobody has answered only says what will be looked at. */
    notStarted?: boolean;
    /** At the end of the conversation: marks first, the ways beside them, no heading and no history. */
    card?: Readonly<{ working: boolean }>;
}>) {
    const { card, onAnswer, onEdit, onLeaveOut } = props;
    // Both can be on screen at once.
    const id = props.id ?? (card ? 'transcript-goal' : 'session-goal');
    const plan = id === 'plan-goal';
    const ruled = plan ? null : styles.ruled;
    const agreedOnly = (condition: SessionGoalConditionView) => props.notStarted === true && condition.unanswered === true;
    const [pastOpen, setPastOpen] = React.useState(false);
    const [asked, setAsked] = React.useState<string | null>(null);
    // Kept while the question is closed: a refused change doesn't cost the person their words.
    const [reason, setReason] = React.useState({ conditionId: '', words: '' });
    const reasonFor = (condition: SessionGoalConditionView) => reason.conditionId === condition.id ? reason.words : '';
    if (props.conditions.length === 0 && props.past.length === 0) return null;
    // What was taken out stays in sight, so the Goal never looks fuller than it is.
    const leftOut = props.past.filter(answer => answer.leftOut);
    const past = props.past.filter(answer => !answer.leftOut);
    const ways = (condition: SessionGoalConditionView) => !((onAnswer && condition.personAnswer !== undefined) || (onLeaveOut && condition.stuck)) ? null : (
        <View style={card ? styles.cardWays : styles.ways}>
            {!onAnswer || condition.personAnswer === undefined ? null : condition.personAnswer === 'yes' ? (
                // A press too many can be taken back.
                <RoundButton
                    testID={`${id}-condition-${condition.id}-not-yet`}
                    size="small" display="ghost" disabled={props.disabled}
                    title={t('goalControl.conditions.notYet')}
                    onPress={() => onAnswer(condition.id, 'no')}
                />
            ) : (
                <RoundButton
                    testID={`${id}-condition-${condition.id}-looked`}
                    size="small" display="secondary" disabled={props.disabled}
                    title={t('goalControl.conditions.iLooked')}
                    onPress={() => onAnswer(condition.id, 'yes')}
                />
            )}
            {onLeaveOut && condition.stuck ? (
                <RoundButton
                    testID={`${id}-condition-${condition.id}-leave-out`}
                    size="small" display="ghost" disabled={props.disabled}
                    title={t('goalControl.conditions.leaveOut')}
                    onPress={() => setAsked(condition.id)}
                />
            ) : null}
        </View>
    );
    const question = (condition: SessionGoalConditionView) => (
        <View testID={`${id}-condition-${condition.id}-leave-out-ask`} style={[styles.ask, card ? styles.cardAsk : null]}>
            <View style={card ? styles.cardAskWords : null}>
                <Text style={styles.askTitle}>{t('goalControl.conditions.saysLess')}</Text>
                <Text style={styles.askBody}>{props.conditions.length > 1
                    ? t('goalControl.conditions.saysLessKeeps', { names: props.conditions.filter(item => item.id !== condition.id).map(item => item.name).join(', ') })
                    : t('goalControl.conditions.saysLessNothing')}</Text>
            </View>
            {condition.needsReason ? (
                <View style={styles.askReason}>
                    <GoalReasonField testID={`${id}-condition-${condition.id}-leave-out-reason`} value={reasonFor(condition)} onChange={words => setReason({ conditionId: condition.id, words })} disabled={props.disabled} />
                </View>
            ) : null}
            <View style={styles.askWays}>
                <RoundButton
                    testID={`${id}-condition-${condition.id}-leave-out-yes`}
                    size="small" disabled={props.disabled || (condition.needsReason && !reasonFor(condition).trim())}
                    title={t('goalControl.conditions.leaveOut')}
                    onPress={() => { setAsked(null); onLeaveOut?.(condition.id, condition.needsReason ? reasonFor(condition).trim() : undefined); }}
                />
                <RoundButton
                    testID={`${id}-condition-${condition.id}-leave-out-no`}
                    size="small" display="ghost"
                    title={t('goalControl.conditions.keepIn')}
                    onPress={() => setAsked(null)}
                />
            </View>
        </View>
    );
    return (
        <View testID={`${id}-conditions`} style={styles.root}>
            {card ? null : <Heading plan={plan} />}
            <View style={card ? null : plan ? styles.planLines : styles.lines}>
                {props.conditions.map((condition, index) => (
                    <View key={condition.id} style={[card ? styles.cardRow : null, index > 0 ? ruled : null]}>
                        <GoalConditionLine
                            testID={`${id}-condition-${condition.id}`}
                            name={condition.name}
                            target={condition.target}
                            state={agreedOnly(condition) ? undefined : condition.state}
                            card={card !== undefined}
                            working={card?.working}
                            onEdit={onEdit ? () => onEdit(condition.id) : undefined}
                            onOpen={condition.onOpen}
                        />
                        {asked === condition.id || agreedOnly(condition) ? null : ways(condition)}
                        {onLeaveOut && asked === condition.id ? question(condition) : null}
                    </View>
                ))}
                {leftOut.map((answer, index) => (
                    <View key={answer.id} style={[card ? styles.cardRow : null, index > 0 || props.conditions.length > 0 ? ruled : null]}>
                        <GoalConditionLine
                            testID={`${id}-left-out-${answer.id}`}
                            leftOut
                            card={card !== undefined}
                            name={answer.name}
                            target={answer.target}
                            state={{ kind: 'notKnown', label: [answer.changed, answer.state?.label].filter(Boolean).join('. ') }}
                            onOpen={answer.onOpen}
                        />
                        {answer.reason ? <Text testID={`${id}-left-out-${answer.id}-reason`} style={[styles.quiet, card ? styles.cardReason : null]}>{answer.reason}</Text> : null}
                    </View>
                ))}
            </View>
            {!card && past.length > 0 ? (
                <View style={styles.link}>
                    <TextLinkButton
                        testID={`${id}-conditions-past`}
                        size="meta"
                        label={pastOpen ? t('goalControl.conditions.hidePast') : t('goalControl.conditions.showPast', { count: past.length })}
                        onPress={() => setPastOpen(open => !open)}
                    />
                </View>
            ) : null}
            {pastOpen ? past.map(answer => (
                <View key={answer.id} style={plan ? styles.planLines : styles.lines}>
                    <GoalConditionLine
                        testID={`${id}-past-${answer.id}`}
                        name={answer.name}
                        target={answer.target}
                        state={answer.state}
                        onOpen={answer.onOpen}
                    />
                    <Text style={styles.quiet}>{answer.changed}</Text>
                    {answer.reason ? <Text testID={`${id}-past-${answer.id}-reason`} style={styles.quiet}>{answer.reason}</Text> : null}
                </View>
            )) : null}
        </View>
    );
}

/** Why something no longer counts. It stays beside what was taken out. */
function GoalReasonField(props: Readonly<{ value: string; onChange: (value: string) => void; disabled?: boolean; testID: string }>) {
    return (
        <FieldTextInput
            testID={props.testID}
            multiline growWithText minLines={1}
            editable={props.disabled !== true}
            value={props.value}
            onChangeText={props.onChange}
            accessibilityLabel={t('goalControl.conditions.sayWhy')}
            placeholder={t('goalControl.conditions.sayWhy')}
        />
    );
}

/** The same list while the goal is edited. Nothing is asked for until the person wants a first line. */
export function SessionGoalConditionsEditor(props: Readonly<{
    drafts: readonly SessionGoalConditionDraft[];
    onChange: (drafts: readonly SessionGoalConditionDraft[]) => void;
    /** The line the person pressed to get here. */
    focusId?: string | null;
    disabled?: boolean;
    /** What this edit takes out of the Goal's fixed cases, and why; null while it takes out none. */
    reason?: Readonly<{ names: readonly string[]; value: string; onChange: (value: string) => void }> | null;
    /** In the plan card: only what is looked at and what it should be. Who says so is chosen where the Goal is. */
    plain?: boolean;
    /** Scripts of this Session's project that report a number. */
    scripts?: readonly SessionGoalScriptSource[];
    /** Reviews started from this Session. */
    reviews?: readonly SessionGoalReview[];
    /** Opens the person's saved numbers; the chosen one comes back. */
    pickSavedNumber?: (onPick: (number: SessionGoalSavedNumber) => void) => void;
    /** The source's last number and the way to read it; what a script measures goes to the condition. */
    renderReading?: (request: Readonly<{
        conditionId: string;
        source: SessionGoalScriptSource | SessionGoalCatalogSource;
        unit: string;
        measures: Readonly<{ measure: string; subject: string }> | null;
        chosen: boolean;
        onReading: (reading: SessionGoalReadingMeaning) => void;
        disabled: boolean;
    }>) => React.ReactNode;
}>) {
    const { drafts, onChange } = props;
    const [addedId, setAddedId] = React.useState<string | null>(null);
    const change = (id: string, patch: Partial<SessionGoalConditionDraft>) =>
        onChange(drafts.map(item => item.id === id ? { ...item, ...patch } : item));
    const add = () => {
        const taken = new Set(drafts.map(draft => draft.id));
        let next = drafts.length + 1;
        while (taken.has(`condition-${next}`)) next += 1;
        setAddedId(`condition-${next}`);
        onChange([...drafts, { id: `condition-${next}`, name: '', target: '', proof: 'self' }]);
    };
    return (
        <View testID="session-goal-conditions-editor" style={styles.root}>
            {drafts.length > 0 ? <Heading plan={props.plain === true} /> : null}
            {drafts.length > 0 ? <View style={props.plain ? styles.planDrafts : styles.drafts}>
                {drafts.map(draft => (
                    <ConditionDraft
                        key={draft.id}
                        draft={draft}
                        autoFocus={props.focusId === draft.id}
                        autoFocusName={addedId === draft.id}
                        disabled={props.disabled === true}
                        plain={props.plain === true}
                        scripts={props.scripts ?? []}
                        reviews={props.reviews ?? []}
                        pickSavedNumber={props.pickSavedNumber}
                        renderReading={props.renderReading}
                        onChange={patch => change(draft.id, patch)}
                        onRemove={() => onChange(drafts.filter(item => item.id !== draft.id))}
                    />
                ))}
            </View> : null}
            {props.reason ? (
                <View style={styles.reason}>
                    <Text style={styles.quiet}>{t('goalControl.conditions.takesOut', { names: props.reason.names.join(', ') })}</Text>
                    <GoalReasonField testID="session-goal-condition-reason" value={props.reason.value} onChange={props.reason.onChange} disabled={props.disabled} />
                </View>
            ) : null}
            <View style={styles.link}>
                <TextLinkButton
                    testID="session-goal-condition-add"
                    size="meta"
                    icon="plus"
                    label={t(drafts.length > 0 ? 'session.planOutput.addCheck' : 'goalControl.conditions.addFirst')}
                    disabled={props.disabled}
                    onPress={add}
                />
            </View>
        </View>
    );
}

function ConditionDraft({ draft, autoFocus, autoFocusName, disabled, plain, scripts, reviews, pickSavedNumber, renderReading, onChange, onRemove }: Readonly<{
    draft: SessionGoalConditionDraft;
    autoFocus: boolean;
    autoFocusName: boolean;
    disabled: boolean;
    plain: boolean;
    scripts: readonly SessionGoalScriptSource[];
    reviews: readonly SessionGoalReview[];
    pickSavedNumber: React.ComponentProps<typeof SessionGoalConditionsEditor>['pickSavedNumber'];
    renderReading: React.ComponentProps<typeof SessionGoalConditionsEditor>['renderReading'];
    onChange: (patch: Partial<SessionGoalConditionDraft>) => void;
    onRemove: () => void;
}>) {
    const { source } = draft;
    const review = draft.review && reviews.find(({ id }) => id === draft.review!.reviewId);
    const round = (ordinal: number) => t('reviewWalkthrough.detail.round', { round: ordinal });
    const testID = `session-goal-condition-edit-${draft.id}`;
    const chosen = draft.review ? t('goalControl.conditions.reviewSays', { name: review?.title ?? round(draft.review.roundOrdinal) })
        : source ? describeSource(source.from, source.called) : t(PROOF_WORDS[draft.proof]);
    const chosenId = draft.review ? `${REVIEW_ITEM}${draft.review.reviewId}` : !source ? draft.proof : source.from.kind === 'project_script' ? `${SCRIPT_ITEM}${describeGoalSourceName(source.from)}` : 'source';
    const items: DropdownMenuItem[] = [
        // A second agent is chosen where Keep going is; a condition that already asks for one keeps it.
        ...(['self', ...(draft.proof === 'independent' && !draft.review ? ['independent'] as const : []), 'person'] as const)
            .map(id => ({ id, title: t(PROOF_WORDS[id]), testID: `${testID}-${id}` })),
        ...scripts.map(script => ({ id: `${SCRIPT_ITEM}${describeGoalSourceName(script)}`, title: describeSource(script) })),
        ...reviews.map(({ id, title }) => ({ id: `${REVIEW_ITEM}${id}`, title: t('goalControl.conditions.reviewSays', { name: title }), testID: `${testID}-review-${id}` })),
    ];
    // What an agent chose, or a script the project no longer has, stays until somebody chooses another.
    if (!items.some(item => item.id === chosenId)) items.push({ id: chosenId, title: chosen });
    if (pickSavedNumber) items.push({ id: SAVED_NUMBER_ITEM, title: t('goalControl.conditions.savedNumber'), testID: `${testID}-saved-number` });
    const takeSavedNumber = ({ title, binding }: SessionGoalSavedNumber) => onChange({
        proof: 'self', review: undefined,
        source: { from: { kind: 'reading', binding }, comparator: source?.comparator ?? 'gte', unit: binding.unit,
            measures: { measure: binding.measure, subject: binding.subject }, chosen: true, called: title },
        // A number in another unit isn't the same number.
        target: source && source.unit !== binding.unit ? '' : readGoalTargetNumber(draft.target) ?? '',
        ...(draft.name.trim() ? {} : { name: title }),
    });
    const choose = (id: string) => {
        if (id === SAVED_NUMBER_ITEM) return pickSavedNumber?.(takeSavedNumber);
        if (id === chosenId) return;
        const script = scripts.find(candidate => `${SCRIPT_ITEM}${describeGoalSourceName(candidate)}` === id);
        if (script) return onChange({ proof: 'self', review: undefined, source: { from: script, comparator: source?.comparator ?? 'lte', unit: source?.from.kind === 'reading' ? '' : source?.unit ?? '', measures: null, chosen: true },
            ...(source ? source.from.kind === 'reading' ? { target: '' } : {} : { target: readGoalTargetNumber(draft.target) ?? '' }) });
        const picked = reviews.find(candidate => `${REVIEW_ITEM}${candidate.id}` === id);
        const newest = picked?.rounds.at(-1);
        if (!isProof(id) && !(picked && newest)) return;
        const number = source && readGoalTargetNumber(draft.target);
        onChange({ ...(isProof(id) ? { proof: id, review: undefined } : { proof: 'independent', review: { reviewId: picked!.id, roundOrdinal: newest!.ordinal },
            // Everybody in the Session reads the name, and not everybody can see this Review.
            ...(draft.name.trim() ? {} : { name: t('detailsSurface.review.title') }) }), ...(source ? { source: undefined,
            target: number ? describeGoalComparison(source.comparator, source.from.kind === 'reading' ? writeGoalAmount(number, source.unit)
                : [number, source.unit.trim()].filter(Boolean).join(' ')) : '' } : {}) });
    };
    return (
        <View style={styles.draft}>
            <GoalConditionFields testID={testID} name={draft.name} target={source ? null : draft.target} autoFocus={autoFocus} autoFocusName={autoFocusName} disabled={disabled} onChange={onChange} onRemove={onRemove} />
            {source ? (
                <View style={styles.comparison}>
                    <SentenceChoice
                        testID={`${testID}-comparator`}
                        title={t('goalControl.conditions.howCompared')}
                        label={describeGoalComparison(source.comparator)}
                        items={GOAL_COMPARATORS.map(id => ({ id, title: describeGoalComparison(id) }))}
                        selectedId={source.comparator}
                        disabled={disabled}
                        onSelect={id => {
                            const comparator = GOAL_COMPARATORS.find(candidate => candidate === id);
                            if (comparator) onChange({ source: { ...source, comparator } });
                        }}
                    />
                    <FieldTextInput
                        testID={`${testID}-number`}
                        style={styles.number}
                        keyboardType="numbers-and-punctuation"
                        value={draft.target}
                        autoFocus={autoFocus}
                        selectTextOnFocus={autoFocus}
                        onChangeText={target => onChange({ target })}
                        accessibilityLabel={t('goalControl.conditions.number')}
                        placeholder={t('goalControl.conditions.number')}
                    />
                    {source.from.kind === 'project_script' ? (
                        <FieldTextInput
                            testID={`${testID}-unit`}
                            style={styles.unit}
                            autoCapitalize="none"
                            value={source.unit}
                            onChangeText={unit => onChange({ source: { ...source, unit } })}
                            accessibilityLabel={t('goalControl.conditions.unit')}
                            placeholder={t('goalControl.conditions.unit')}
                        />
                    ) : <Text style={styles.quiet}>{describeGoalUnit(source.unit)}</Text>}
                </View>
            ) : null}
            {plain ? null : <View style={styles.source}>
                <SentenceChoice
                    testID={`${testID}-proof`}
                    title={t('goalControl.conditions.whoSays')}
                    label={source && !draft.review && draft.proof !== 'self' ? `${chosen}, ${t(PROOF_WORDS[draft.proof])}` : chosen}
                    items={items}
                    selectedId={chosenId}
                    disabled={disabled}
                    onSelect={choose}
                />
                {draft.review && review && review.rounds.length > 1 ? (
                    <SentenceChoice
                        testID={`${testID}-round`}
                        title={t('goalControl.conditions.whichRound')}
                        label={round(draft.review.roundOrdinal)}
                        items={review.rounds.map(({ ordinal, state }) => ({ id: String(ordinal), title: round(ordinal), subtitle: state, testID: `${testID}-round-${ordinal}` }))}
                        selectedId={String(draft.review.roundOrdinal)}
                        disabled={disabled}
                        onSelect={ordinal => onChange({ review: { reviewId: review.id, roundOrdinal: Number(ordinal) } })}
                    />
                ) : null}
            </View>}
            {!plain && source && source.from.kind !== 'command'
                ? renderReading?.({ conditionId: draft.id, source: source.from, unit: source.unit.trim(), measures: source.measures, chosen: source.chosen === true, disabled,
                    onReading: ({ unit, ...measures }) => onChange({ source: { ...source, measures, unit: source.unit.trim() || unit }, ...(draft.name.trim() ? {} : { name: measures.measure }) }) }) : null}
            {source && (readGoalTargetNumber(draft.target) === null || !source.unit.trim())
                ? <Text testID={`${testID}-number-needed`} style={styles.quiet}>{t(source.from.kind === 'project_script' ? 'goalControl.conditions.numberNeeded' : 'goalControl.conditions.numberMissing')}</Text> : null}
        </View>
    );
}

function Heading({ plan }: Readonly<{ plan: boolean }>) {
    const { theme } = useUnistyles();
    return (
        <View style={[styles.heading, plan ? styles.planHeading : null]}>
            <Icon name="target" size={plan ? 16 : 14} color={theme.colors.text.secondary} />
            <Text accessibilityRole="header" style={styles.quiet}>{t('session.planOutput.howWeKnow')}</Text>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s6, minWidth: 0 },
    heading: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    // On the edge the heading's and the goal's words stand on.
    lines: { paddingLeft: 14 + theme.space.s8 },
    // The plan card's own column of marks.
    planHeading: { gap: theme.space.s10 },
    planLines: { paddingLeft: 16 + theme.space.s10 },
    planDrafts: { gap: theme.space.s6 },
    ways: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8, paddingBottom: theme.space.s8 },
    ask: { marginHorizontal: -theme.space.s8, marginBottom: theme.space.s8, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 11, backgroundColor: theme.colors.surface.inset, gap: 2 },
    askTitle: { ...Typography.variant('body', 'semiBold'), color: theme.colors.text.primary },
    askBody: { ...Typography.variant('body'), color: theme.colors.text.secondary },
    askReason: { flexBasis: '100%', paddingTop: theme.space.s8 },
    reason: { gap: theme.space.s4 },
    askWays: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8, paddingTop: theme.space.s8 },
    cardRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 11, rowGap: 10, paddingVertical: 10 },
    // Below the words it belongs to, not below their mark.
    cardReason: { flexBasis: '100%', marginTop: -10, paddingLeft: 16 + 11 },
    cardWays: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
    cardAsk: { flexGrow: 1, flexBasis: '100%', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 11, marginBottom: 0 },
    cardAskWords: { flexGrow: 1, flexShrink: 1, flexBasis: 280, gap: 2 },
    quiet: { ...Typography.variant('meta'), color: theme.colors.text.secondary, flexShrink: 1 },
    ruled: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    link: { alignSelf: 'flex-start' },
    drafts: { gap: theme.space.s16 },
    source: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s6, minWidth: 0 },
    draft: { gap: theme.space.s4, alignItems: 'stretch' },
    comparison: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: theme.space.s6 },
    number: { width: 104 },
    unit: { width: 88 },
}));

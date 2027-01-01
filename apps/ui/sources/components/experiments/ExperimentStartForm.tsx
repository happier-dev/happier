import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierDisclosureToggle } from '@happier-dev/plugin-ui/presentation';

import { FieldItem } from '@/components/ui/forms/FieldItem';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { SelectionTiles } from '@/components/ui/forms/SelectionTiles';
import { StringListField } from '@/components/ui/forms/StringListField';
import { MultiSelectField } from '@/components/ui/forms/dropdown/MultiSelectField';
import { renderValueFieldTrigger, ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { useCoreDisclosureToggleBinding } from '@/components/ui/lists/DisclosureCaret';
import { usePopoverScrollSourceRef } from '@/components/ui/popover/PopoverScrollSource';
import { revealInScrollSource } from '@/components/ui/popover/revealInScrollSource';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { ExperimentBoldnessPicture } from './ExperimentBoldnessPicture';
import { initialExperimentVisitorDraft, type ExperimentVisitorDraft } from './experimentVisitorDraft';
import { ExperimentAnswerFields, ExperimentVisitorOptions } from './ExperimentVisitorFields';
import { testDayWords } from '@/components/projects/deployments/versions/testNow';
import { CopyValueField } from '@/components/ui/copy/CopyValueField';
import { describeExperimentAimTimes, describeExperimentEndsAt, describeExperimentLimits, describeExperimentTime, writeExperimentReadingLine } from './experimentCopy';
import {
    answerExperimentFrom, EXPERIMENT_HOURS, isLowerBetter, listExperimentAims, listExperimentComparisonVersions, listExperimentEnds, readExperimentAim, readExperimentAimTimes, readExperimentNumber, readExperimentStartProblem,
    type ExperimentAfterRound, type ExperimentAim, type ExperimentBoldness, type ExperimentComparator, type ExperimentStartDraft, type ExperimentStartSubject, type ExperimentWay, type ExperimentWhen, type ExperimentWhenEnough,
} from './experimentStartDraft';

const BOLDNESS: readonly ExperimentBoldness[] = ['careful', 'big_steps', 'from_scratch'];
const WAYS: readonly ExperimentWay[] = ['keep_trying', 'compare', 'try_one_change'];
const DIRECTIONS: readonly ExperimentComparator[] = ['lt', 'gte'];
const STRICT_DIRECTIONS: readonly ExperimentComparator[] = ['lt', 'gt'];
const WHEN_ENOUGH: readonly ExperimentWhenEnough[] = ['stop', 'go_on'];
const AFTER_ROUND: readonly ExperimentAfterRound[] = ['continue', 'ask_me'];
const WHEN: readonly ExperimentWhen[] = ['now', 'schedule'];
type MeasuredBy = 'agent' | 'script';
const MEASURED_BY: readonly MeasuredBy[] = ['agent', 'script'];
const NUMBER_FIELD_WIDTH_PX = 80;

/** How to try: when it is good enough, what to think about, how bold. The rest is folded and already has an answer. */
export function ExperimentStartForm(props: Readonly<{
    subject: ExperimentStartSubject;
    draft: ExperimentStartDraft;
    onChange: (patch: Partial<ExperimentStartDraft>) => void;
    initialOptionsOpen?: boolean;
    directionUnchosen?: boolean;
    strictComparators?: boolean;
    place?: React.ReactNode;
    /** Which agent does each part and what counts while they work, as fields of the start's owner. */
    agents?: React.ReactNode;
    /** It can also be saved with days on which it starts. */
    canSchedule?: boolean;
}>) {
    const { subject, draft, onChange } = props;
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const [optionsOpen, setOptionsOpen] = React.useState(props.initialOptionsOpen === true);
    const disclosure = useCoreDisclosureToggleBinding();
    const optionsRef = React.useRef<View>(null);
    const scrollSource = usePopoverScrollSourceRef();
    const reducedMotion = useReducedMotionPreference();
    const optionsWereOpen = React.useRef(optionsOpen);
    // They open below the edge of the window: bring them in, so pressing Options visibly does something.
    React.useEffect(() => {
        if (optionsOpen && !optionsWereOpen.current) revealInScrollSource(optionsRef.current, scrollSource, { reducedMotion, nearest: true });
        optionsWereOpen.current = optionsOpen;
    }, [optionsOpen, reducedMotion, scrollSource]);
    const directions = props.strictComparators ? STRICT_DIRECTIONS : DIRECTIONS;
    const measuredBy: MeasuredBy = draft.measurement === null ? 'agent' : 'script';
    const open = subject.heading === null;
    // The days are counted from when the window was opened.
    const [nowMs] = React.useState(Date.now);
    const byVisitors = draft.answerFrom === 'visitors';
    const visitorDraft = React.useMemo(() => draft.visitors ?? initialExperimentVisitorDraft(nowMs), [draft.visitors, nowMs]);
    const visitorFields = { draft: visitorDraft, nowMs, onChange: (patch: Partial<ExperimentVisitorDraft>) => onChange({ visitors: { ...visitorDraft, ...patch } }) };
    const unit = draft.unit.trim();
    const problem = readExperimentStartProblem(subject, draft);
    // The first of them is what the others are measured against.
    const compared = listExperimentComparisonVersions(subject, draft);
    const enoughProblem = problem === 'good_enough_already' ? t('experiments.startAlready', { value: `${subject.now} ${unit}` }) : null;
    const aims = React.useMemo(() => listExperimentAims(subject, draft), [draft, subject]);
    const aim = aims.includes(draft.aim) ? draft.aim : 'enough';
    const aimValue = readExperimentAim(subject, draft, aim);
    const aimTimes = readExperimentAimTimes(aim);
    const aimLabels: Readonly<Record<ExperimentAim, string>> = {
        enough: t('experiments.aimEnough'), '2': describeExperimentAimTimes(2), '5': describeExperimentAimTimes(5), '10': describeExperimentAimTimes(10), '100': describeExperimentAimTimes(100), own: t('experiments.aimOwn'),
    };
    // A time that was agreed on elsewhere stays on offer beside the usual ones.
    const hourChoices = EXPERIMENT_HOURS.some((hours) => hours === draft.hours) ? EXPERIMENT_HOURS : [...EXPERIMENT_HOURS, draft.hours].sort((left, right) => left - right);
    const ways = WAYS.filter((way) => way !== 'compare' || subject.versions.length > 1 || draft.way === 'compare');
    const { today } = subject;
    const elsewhere = subject.comparesIn === undefined ? undefined : t('experiments.compareElsewhere', { folder: subject.comparesIn });
    const isChosen = (id: string) => draft.versions.includes(id);
    // Many on offer are looked through in their own list, and only what was picked stands here.
    const listed = today === undefined ? subject.versions : draft.versions.flatMap((id) => subject.versions.find((version) => version.id === id) ?? []);
    const measuredBefore = subject.versions.some((version) => version.invocations !== undefined);
    return (
        <View style={styles.root}>
            {open ? (
                <>
                    <FieldItem label={t('experiments.objectiveTitle')} supportingText={subject.stated === undefined ? undefined : t('experiments.headlineSame', { value: subject.stated })}>
                        <FieldTextInput value={draft.objective} onChangeText={(objective) => onChange({ objective })} accessibilityLabel={t('experiments.objectiveTitle')} multiline growWithText minLines={1}
                            autoFocus={!phone} placeholder={t('experiments.objectivePlaceholder')} testID="experiment-start-objective" />
                    </FieldItem>
                    <FieldItem label={t('experiments.enoughTitle')} supportingText={draft.way === 'keep_trying' ? t('experiments.enoughFieldLine') : undefined}>
                        <View style={styles.enoughFields}>
                            <View style={styles.direction}>
                                <ValueFieldSelect testID="experiment-start-direction" label={t('experiments.enoughTitle')} fill selectedId={props.directionUnchosen ? null : isLowerBetter(draft.comparator) ? 'lt' : directions[1]!}
                                    items={directions.map((id) => ({ id, title: t(`experiments.comparators.${id}`) }))}
                                    onSelect={(id) => { const next = directions.find((item) => item === id); if (next) onChange({ comparator: next }); }} />
                            </View>
                            <View style={styles.enoughNumber}>
                                <FieldTextInput value={draft.goodEnough} onChangeText={(goodEnough) => onChange({ goodEnough })} accessibilityLabel={t('experiments.startEnoughLabel')}
                                    inputMode="decimal" placeholder="2" testID="experiment-start-enough" />
                            </View>
                            <View style={styles.unit}>
                                <FieldTextInput value={draft.unit} editable={!byVisitors} onChangeText={(next) => onChange({ unit: next })} accessibilityLabel={t('experiments.unitLabel')}
                                    placeholder={t('experiments.unitPlaceholder')} testID="experiment-start-unit" />
                            </View>
                        </View>
                    </FieldItem>
                    {byVisitors ? null : <FieldItem label={t('experiments.measuredTitle')}>
                        <View style={styles.group}>
                            <SelectionTiles minimumColumns={phone ? 1 : 2} maximumColumns={phone ? 1 : 2} density="compact" tileGap="tight" selectionMark="outline"
                                accessibilityLabel={t('experiments.measuredTitle')} testIdPrefix="experiment-start-measured" value={measuredBy}
                                options={MEASURED_BY.map((id) => ({ id, title: t(`experiments.measuredBy.${id}.title`), subtitle: t(`experiments.measuredBy.${id}.line`) }))}
                                onChange={(next) => { if (next && next !== measuredBy) onChange({ measurement: next === 'agent' ? null : '' }); }} />
                            {draft.measurement !== null ? (<>
                                <FieldTextInput value={draft.measurement} onChangeText={(measurement) => onChange({ measurement })} accessibilityLabel={t('experiments.scriptLabel')} monospace
                                    placeholder="npm run bench -- --json" testID="experiment-start-script" />
                                <FieldItem label={t('experiments.scriptPrints')} supportingText={t('experiments.scriptPrintsLine')}>
                                    <CopyValueField value={writeExperimentReadingLine({ measure: draft.objective.trim(), subject: draft.objective.trim(), unit })}
                                        accessibilityLabel={t('experiments.scriptPrints')} testID="experiment-start-script-prints" />
                                </FieldItem>
                            </>) : null}
                        </View>
                    </FieldItem>}
                </>
            ) : (
                <View style={[styles.enough, phone ? styles.enoughNear : null]}>
                    <View style={styles.sentence}>
                        <Text variant="display">{t(`experiments.comparators.${draft.comparator}`)}</Text>
                        <View style={styles.number}>
                            <FieldTextInput value={draft.goodEnough} onChangeText={(goodEnough) => onChange({ goodEnough })} accessibilityLabel={t('experiments.startEnoughLabel')} presentation="headline"
                                textAlign="center" inputMode="decimal" selectTextOnFocus invalid={problem === 'good_enough_missing' || enoughProblem !== null} testID="experiment-start-enough" />
                        </View>
                        <Text variant="display">{unit}</Text>
                    </View>
                    <Text variant="body" accessibilityLiveRegion="polite" style={[styles.centered, { color: enoughProblem ? theme.colors.state.danger.textForeground : theme.colors.text.secondary }]}>
                        {enoughProblem ?? (draft.way === 'keep_trying' ? t('experiments.startEnoughLine') : t('experiments.startEnoughOnly'))}
                    </Text>
                </View>
            )}

            {draft.way === 'keep_trying' ? (
                <>
                    <FieldItem label={t('experiments.aimTitle')} labelStyle={styles.centered} supportingTextStyle={styles.aimLine} supportingText={aim === 'enough' ? t('experiments.aimEnoughLine') : aim === 'own' ? t('experiments.aimOwnLine')
                        : draft.boldness === 'careful' ? t('experiments.aimCarefulLine') : aimValue === null ? t('experiments.aimTimesLine', { count: aimTimes ?? 1 }) : t('experiments.aimLine', { value: `${aimValue} ${unit}` })}>
                        <View style={styles.group}>
                            <View style={styles.pills}>
                                <SegmentedTabBar role="radiogroup" presentation="pills" pillLook="filled" trackAlign="center" accessibilityLabel={t('experiments.aimTitle')} testIDPrefix="experiment-start-aim" activeTabId={aim}
                                    onSelectTab={(next) => onChange({ aim: next })} tabs={aims.map((id) => ({ id, label: aimLabels[id], testID: `experiment-start-aim:${id}` }))} />
                            </View>
                            {aim === 'own' ? (
                                <View style={styles.own}>
                                    <View style={styles.ownAim}>
                                        <FieldTextInput value={draft.ownAim} onChangeText={(ownAim) => onChange({ ownAim })} accessibilityLabel={t('experiments.aimOwnLabel')}
                                            autoFocus placeholder={t('experiments.aimOwnPlaceholder')} invalid={problem === 'aim_not_further' && draft.ownAim !== ''} testID="experiment-start-own-aim" />
                                    </View>
                                    {readExperimentNumber(draft.ownAim) === null ? null : <Text variant="label">{unit}</Text>}
                                </View>
                            ) : null}
                        </View>
                    </FieldItem>
                    <FieldItem label={t('experiments.boldTitle')} labelStyle={styles.centered}>
                        <SelectionTiles variant="card" selectionMark="outline" previewAspectRatio={1.66}
                            descriptionPlacement="below" contentAlign="center" minimumColumns={3} minimumTileWidth={96} maximumColumns={3} subtitleLines={6} tileGap={phone ? 'tight' : 'regular'}
                            accessibilityLabel={t('experiments.boldTitle')} testIdPrefix="experiment-start-bold" value={draft.boldness}
                            options={BOLDNESS.map((id) => ({ id, title: t(`experiments.bold.${id}.title`), subtitle: t(`experiments.bold.${id}.line`), preview: <ExperimentBoldnessPicture boldness={id} /> }))}
                            onChange={(next) => { if (next) onChange({ boldness: next }); }} />
                    </FieldItem>
                </>
            ) : draft.way === 'compare' ? (
                <>
                <FieldItem label={t('experiments.compareTitle')} supportingText={elsewhere ? elsewhere : problem === 'versions_missing' ? t('experiments.compareMissing') : t('experiments.compareLine')}>
                    <View style={styles.group}>
                    <SelectionTiles selectionMode="multiple" selectionMark="check" tileGap="tight" maximumColumns={1}
                        accessibilityLabel={t('experiments.compareTitle')} testIdPrefix="experiment-start-version" value={draft.versions}
                        options={listed.map((version) => ({ id: version.id, title: version.title ?? version.name, subtitle: version.detail }))} onChange={(versions) => onChange({ versions })} />
                    {today === undefined ? null : (
                        <MultiSelectField testID="experiment-start-add-version" optionTestIDPrefix="experiment-start-add-version" searchable menuChrome matchTriggerWidth
                            title={t('experiments.compareTitle')} subtitle={() => t('experiments.compareLine')} emptySubtitle={t('experiments.compareLine')} searchPlaceholder={t('experiments.compareSearch')}
                            candidates={subject.versions.map((version) => ({ id: version.id, title: version.title ?? version.name, subtitle: version.detail,
                                ...(measuredBefore ? { category: version.invocations ? t('experiments.compareMeasured') : t('experiments.compareCommits') } : {}) }))}
                            selectedIds={draft.versions} onCommit={(versions) => onChange({ versions })}
                            renderTrigger={({ toggle, open }) => renderValueFieldTrigger(theme, { testID: 'experiment-start-add-version', label: t('experiments.compareTitle'), title: t('experiments.compareAdd'), open, onPress: toggle, fieldSpan: 'row' })} />
                    )}
                    </View>
                </FieldItem>
                {compared.length > 1 ? (
                    <FieldItem label={t('experiments.compareWith')}>
                        <ValueFieldSelect testID="experiment-start-baseline" label={t('experiments.compareWith')} fill selectedId={compared[0]!}
                            items={subject.versions.filter(({ id }) => compared.includes(id)).map(({ id, name, title, detail }) => ({ id, title: title ?? name, subtitle: detail }))}
                            onSelect={(baselineVersion) => onChange({ baselineVersion })} />
                    </FieldItem>
                ) : null}
                </>
            ) : (
                <Text variant="reading" style={styles.centered}>{t('experiments.oneLine')}</Text>
            )}

            {subject.visitors ? (
                <ExperimentAnswerFields {...visitorFields} source={draft.answerFrom} away={subject.visitors.away}
                    onSource={(answerFrom) => onChange(answerExperimentFrom(answerFrom, subject, visitorDraft))} />
            ) : null}

            <FieldItem label={t('experiments.mustStay')} supportingText={t('experiments.mustStayLine')}>
                <StringListField testID="experiment-start-stays" values={draft.mustStay} onChange={(mustStay) => onChange({ mustStay })}
                    itemLabel={(position) => t('experiments.mustStayItem', { count: position })} removeLabel={(position) => t('experiments.mustStayRemove', { count: position })}
                    addLabel={t('experiments.mustStayAdd')} itemPlaceholder={t('experiments.mustStayPlaceholder')} />
            </FieldItem>

            {props.place}

            <View ref={optionsRef}>
                <HappierDisclosureToggle testID="experiment-start-options" size="body" labelEmphasis="strong" label={t('experiments.options')} open={optionsOpen} onPress={() => setOptionsOpen((current) => !current)}
                    summary={byVisitors ? optionsOpen ? undefined : t('experimentVisitors.start.summary', { rounds: visitorDraft.maxRounds, date: testDayWords(visitorDraft.endsAtMs) }) : optionsOpen ? undefined : describeExperimentLimits(draft, nowMs) ?? t(`experiments.ways.${draft.way}.title`)}
                    caret={disclosure.renderCaret(optionsOpen)} focusColor={disclosure.focusColor} />
                {optionsOpen ? (
                <View style={styles.options}>
                    {byVisitors ? <ExperimentVisitorOptions {...visitorFields} place={subject.visitors?.place} /> : <>
                    <FieldItem label={t('experiments.wayTitle')} supportingText={draft.way === 'compare' ? undefined : elsewhere}>
                        <ValueFieldSelect testID="experiment-start-way" label={t('experiments.wayTitle')} fill selectedId={draft.way}
                            items={ways.map((id) => ({ id, title: t(`experiments.ways.${id}.title`), subtitle: t(`experiments.ways.${id}.line`) }))}
                            onSelect={(id) => {
                                const next = ways.find((way) => way === id);
                                if (next) onChange({ way: next, ...(next === 'compare' && today !== undefined && draft.versions.length === 0 ? { versions: [today], baselineVersion: today } : {}) });
                            }} />
                    </FieldItem>
                    {draft.way === 'keep_trying' ? <>
                        <View style={styles.pair}>
                            <FieldItem label={t('experiments.triesLabel')} style={styles.half}>
                                <FieldTextInput value={draft.maxTries} onChangeText={(maxTries) => onChange({ maxTries })} accessibilityLabel={t('experiments.triesTitle')}
                                    inputMode="numeric" error={problem === 'tries_missing' ? t('experiments.triesMissing') : null} testID="experiment-start-tries" />
                            </FieldItem>
                            {draft.when === 'now' && draft.endsAtMs !== undefined ? <FieldItem label={t('experiments.endsByTitle')} style={styles.half}>
                                <ValueFieldSelect testID="experiment-start-ends" label={t('experiments.endsByTitle')} fill selectedId={String(draft.endsAtMs)}
                                    items={listExperimentEnds(draft.endsAtMs, problem === 'time_over' ? Date.now() : nowMs).map((atMs) => ({ id: String(atMs), title: describeExperimentEndsAt(atMs, nowMs) }))}
                                    onSelect={(id) => onChange({ endsAtMs: Number(id) })} />
                            </FieldItem> : <FieldItem label={t('experiments.timeTitle')} style={styles.half}>
                                <ValueFieldSelect testID="experiment-start-time" label={t('experiments.timeTitle')} fill selectedId={String(draft.hours)}
                                    items={hourChoices.map((hours) => ({ id: String(hours), title: describeExperimentTime(hours) }))}
                                    onSelect={(id) => onChange({ hours: Number(id) })} />
                            </FieldItem>}
                        </View>
                        <FieldItem label={t('experiments.whenEnoughTitle')}>
                            <ValueFieldSelect testID="experiment-start-when-enough" label={t('experiments.whenEnoughTitle')} fill selectedId={draft.whenEnough}
                                items={WHEN_ENOUGH.map((id) => ({ id, title: t(`experiments.whenEnough.${id}.title`), subtitle: t(`experiments.whenEnough.${id}.line`) }))}
                                onSelect={(id) => { const next = WHEN_ENOUGH.find((item) => item === id); if (next) onChange({ whenEnough: next }); }} />
                        </FieldItem>
                        <FieldItem label={t('experiments.rounds.afterTitle')}>
                            <ValueFieldSelect testID="experiment-start-after" label={t('experiments.rounds.afterTitle')} fill selectedId={draft.afterRound}
                                items={AFTER_ROUND.map((id) => ({ id, title: t(`experiments.rounds.after.${id}.title`), subtitle: t(`experiments.rounds.after.${id}.line`) }))}
                                onSelect={(id) => { const next = AFTER_ROUND.find((item) => item === id); if (next) onChange({ afterRound: next }); }} />
                        </FieldItem>
                    </> : null}
                    {props.canSchedule && draft.measurement !== null ? (
                        <FieldItem label={t('experiments.rounds.whenTitle')}>
                            <ValueFieldSelect testID="experiment-start-when" label={t('experiments.rounds.whenTitle')} fill selectedId={draft.when}
                                items={WHEN.map((id) => ({ id, title: t(`experiments.rounds.when.${id}.title`), subtitle: t(`experiments.rounds.when.${id}.line`) }))}
                                onSelect={(id) => { const next = WHEN.find((item) => item === id); if (next) onChange({ when: next }); }} />
                        </FieldItem>
                    ) : null}
                    </>}
                    {!open && !byVisitors && draft.measurement ? (
                        <FieldItem label={t('experiments.scriptLabel')}>
                            <Text variant="body" selectable style={styles.script}>{draft.measurement}</Text>
                        </FieldItem>
                    ) : null}
                    {props.agents}
                    <FieldItem label={t('experiments.noteTitle')}>
                        <FieldTextInput value={draft.note} onChangeText={(note) => onChange({ note })} accessibilityLabel={t('experiments.noteTitle')} multiline growWithText
                            minLines={2} placeholder={t('experiments.notePlaceholder')} testID="experiment-start-note" />
                    </FieldItem>
                </View>
                ) : null}
            </View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s24 },
    enough: { alignItems: 'center', gap: theme.space.s8 },
    // The number belongs to the sentence of the head, which scrolls with it on a phone. A window keeps its head, and would cut it.
    enoughNear: { marginTop: -theme.space.s12 },
    pills: { alignItems: 'center' },
    aimLine: { ...Typography.variant('body'), color: theme.colors.text.secondary, textAlign: 'center', alignSelf: 'center', maxWidth: 320, marginTop: theme.space.s12 },
    sentence: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: theme.space.s8 },
    number: { width: NUMBER_FIELD_WIDTH_PX },
    enoughFields: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
    direction: { flexGrow: 1, flexBasis: 112 },
    enoughNumber: { flexGrow: 1, flexBasis: 72 },
    unit: { flexGrow: 2, flexBasis: 112 },
    own: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: theme.space.s12 },
    ownAim: { width: 224, maxWidth: '100%' },
    group: { gap: theme.space.s12 },
    script: { ...Typography.mono(), color: theme.colors.text.secondary },
    centered: { textAlign: 'center' },
    options: { gap: theme.space.s16, paddingTop: theme.space.s12 },
    pair: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s16 },
    half: { flexGrow: 1, flexBasis: 160 },
}));

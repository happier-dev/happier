import * as React from 'react';
import { Platform, View, useWindowDimensions, type TextProps } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { TranscriptStickyFoot } from '@/components/sessions/keyboardAvoidance/TranscriptStickyFoot';
import { useOptionalSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { useSessionGoalPlanSection, type SessionGoalPlanSection } from '@/components/sessions/workState/SessionGoalInConversation';

import { MarkdownView } from '@/components/markdown/MarkdownView';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { SURFACE_CARD_PADDING_PX, SURFACE_CARD_RADIUS_PX } from '@/components/ui/cards/surfaceCardMetrics';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { SkeletonTitle } from '@/components/ui/lists/SkeletonRows';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { joinList } from '@/utils/text/joinList';
import { PlanStepAssignmentRow } from './PlanStepAssignmentRow';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { t } from '@/text';
import { PlanCardFlow } from './PlanCardFlow';
import { isPlanStepOutstanding, readPlanStepAgent } from './planStepPresentation';
import { PlanPartsList, PlanPartsToggle } from './PlanStepParts';
import { PlanCardEdge, PlanCardRule } from './PlanCardRule';
import { PlanTrackerLine, PlanTrackerNotice, planTrackerSentence } from './PlanTrackerCopy';
import { PlanSavedJobCard } from './PlanSavedJobCard';
import { PlanSharedSteps } from './PlanSharedSteps';
import type { PlanCardCheck, PlanCardContent, PlanCardModel, PlanCardOption, PlanCardStep, PlanSavedJob } from './planCardModel';

/** Below this window width the footer states where the plan stands and Edit moves into the head. */
const PHONE_WIDTH_PX = 600;
const MARK_PX = 16;
const CARD_PADDING_PX = SURFACE_CARD_PADDING_PX.md.horizontal;
// Only the sides are cut, so a control's focus ring and press area keep their height on the web.
const CUT_BESIDE = Platform.OS === 'web' ? { overflowX: 'clip' as 'hidden' } : { overflow: 'hidden' as const };
/** Rows the person adds have no id from the source yet. */
const ADDED_ROW = 'added-';

const OPTION_ICON: Readonly<Record<PlanCardOption['id'], IconName>> = {
    agents: 'users',
    where: 'hard-drives',
    approvals: 'shield-check',
    limit: 'hourglass',
};

function optionLabel(id: PlanCardOption['id']): string {
    switch (id) {
        case 'agents': return t('session.planOutput.optionAgents');
        case 'where': return t('session.planOutput.optionWhere');
        case 'approvals': return t('session.planOutput.optionApprovals');
        case 'limit': return t('session.planOutput.optionLimit');
    }
}

type PlanFieldRenderer = (id: string, text: string, textProps: TextProps) => React.ReactNode;

export type PlanCardProps = Readonly<{
    model: PlanCardModel;
    /** The owning Session when the plan is opened outside its transcript. */
    goalSession?: Readonly<{ sessionId: string; serverId: string | null }>;
    /** The Tasks part (preview, terms, save states). Its owner supplies it whole. */
    tasks?: React.ReactNode;
    /** The Tasks are saved: while the plan waits, its last row says so beside Start. */
    saved?: Readonly<{ count: number; open: React.ReactNode }>;
    /** What came of a started plan: a card of its own under this one, in place of the Tasks part. */
    savedJob?: PlanSavedJob;
    /** Finds and highlights inside the plan's own words, as the transcript does. */
    renderText?: (text: string) => React.ReactNode;
    renderField?: PlanFieldRenderer;
    findActive?: boolean;
    hideHeading?: boolean;
    /** Source details that are outside the plan itself, such as a delivery notice. */
    supplement?: React.ReactNode;
    settlementNotice?: React.ReactNode;
    /** The Run page keeps the card's actions below its scroll view. */
    renderFrame?: (body: React.ReactNode, footer?: React.ReactNode, headerAction?: React.ReactNode) => React.ReactNode;
    /** The frame around it already names the plan and its Agent, and draws the card. */
    framed?: boolean;
    /** The transcript row around it says how the plan stands: closed, the card is one line with the plan's opening words. */
    folded?: boolean;
    /** What the person answered. Closed, the card is one line that says so, and no row stands around it. */
    answered?: Readonly<{ started: boolean; words: React.ReactNode }>;
    primaryControlRef?: React.ComponentProps<typeof RoundButton>['controlRef'];
    testID?: string;
}>;

/** The one card for a plan, wherever the plan comes from. */
export function PlanCard(props: PlanCardProps) {
    const source = useOptionalSessionTranscriptSource();
    if (source?.kind === 'readOnly') return <PlanCardBody {...props} />;
    const session = source ?? props.goalSession;
    return session ? <SessionPlanCard {...props} session={session} /> : <PlanCardBody {...props} />;
}

function SessionPlanCard({ session, ...props }: PlanCardProps & Readonly<{ session: NonNullable<PlanCardProps['goalSession']> }>) {
    return <PlanCardBody {...props} goal={useSessionGoalPlanSection({ sessionId: session.sessionId, serverId: session.serverId })} />;
}

function PlanCardBody(props: PlanCardProps & Readonly<{
    /** The Session's Goal says how we'll know it worked; the plan's own checks stand only where there is none. */
    goal?: SessionGoalPlanSection | null;
}>) {
    const { model, goal } = props;
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const phone = useWindowDimensions().width < PHONE_WIDTH_PX;
    const [draft, setDraft] = React.useState<PlanCardContent | null>(null);
    const [shown, setShown] = React.useState(false);
    const [stepView, setStepView] = React.useState<'list' | 'flow'>('list');
    const testID = props.testID ?? 'plan-card';
    const open = model.state.kind === 'waiting' || model.state.kind === 'continuing' || model.state.kind === 'notSent';
    const settled = model.state.kind === 'started';
    // Frames provide their own place for the Tasks.
    const job = settled && !props.framed && !props.renderFrame ? props.savedJob : undefined;
    const tasks = job ? null : props.tasks;
    const withJob = (body: React.ReactNode) => job
        ? <View style={styles.withJob}>{body}<PlanSavedJobCard job={job} testID={`${testID}-job`} /></View>
        : body;
    const content = open && draft ? draft : model.content;
    const editing = open && draft !== null;
    const saved = model.state.kind === 'waiting' ? props.saved : undefined;
    // Another version of a saved plan comes from the Agent, so its Tasks are compared before they change.
    const editingContent = model.editContent ?? model.content;
    const startEditing = open && !saved && model.onEdit ? (conditionId?: string) => {
        goal?.reset(conditionId);
        setDraft(editingContent);
    } : undefined;

    const closable = settled || props.folded || props.answered !== undefined;

    if (closable && !shown) {
        const started = props.answered?.started ?? settled;
        const outstanding = started ? model.content.steps.filter(isPlanStepOutstanding) : [];
        const body = (
            <SurfaceCard testID={testID} padding="sm">
                <HappierPressable accessibilityRole="button" expanded={false} onPress={() => setShown(true)} style={styles.closedRow}>
                    {outstanding.length ? <Icon name="warning-circle" size={MARK_PX} color={theme.colors.text.secondary} />
                        : started ? <Icon name="check-circle" size={MARK_PX} color={theme.colors.state.success.textForeground} /> : null}
                    <Text style={styles.title}>{t('session.planOutput.title')}</Text>
                    <View style={styles.grow}>
                        {props.answered?.words ?? <Text style={styles.quiet} numberOfLines={1}>{footerNote(model) ?? (model.state.kind === 'started' ? model.state.words : undefined) ?? t('session.planOutput.youStarted')}</Text>}
                    </View>
                    <Text style={styles.quiet}>{t('tools.fullView.show')}</Text>
                    <Icon name="caret-down" size={12} color={theme.colors.text.secondary} />
                </HappierPressable>
                {model.sharedWorkflow?.onOpenRun ? <RoundButton testID={`${testID}-shared-open-run`} size="small"
                    display="secondary" title={t('runs.openRun')} onPress={model.sharedWorkflow.onOpenRun} /> : null}
                {outstanding.length ? <View accessibilityRole="list" style={styles.outstanding}>{outstanding.map(step => (
                    <View key={step.id} style={styles.markRow}>
                        <View style={styles.mark}>{readPlanStepAgent(step).mark}</View>
                        <View style={[styles.grow, styles.stepWords]}>
                            <Text selectable style={styles.stepTitle}>{step.title}</Text>
                            <PlanStepAssignmentRow step={step} />
                        </View>
                    </View>
                ))}</View> : null}
                {model.taskSaveNews ? tasks : null}
                {props.supplement}
                {props.settlementNotice}
            </SurfaceCard>
        );
        return props.renderFrame ? props.renderFrame(body) : withJob(body);
    }

    const field = props.renderField ?? ((_id, value, textProps) => <Text {...textProps}>{value}</Text>);
    const text = (value: string) => props.renderText ? props.renderText(value) : <MarkdownView markdown={value} profile="document" />;

    const tasksWithStart = props.framed && model.taskSaveNews && !saved;
    const people = [...new Map(content.steps.flatMap(({ who }) => who?.kind === 'person' ? [[who.id, who] as const] : [])).values()];
    // A step for a person becomes a Task of theirs, so starting saves too.
    const savesToo = people.length > 0 && model.onSave && !model.startLabel;
    const planFooter = (
        <PlanFooter
            model={savesToo ? { ...model, startLabel: t('session.planOutput.saveAndStart') } : model}
            phone={phone}
            testID={testID}
            saved={saved}
            primaryControlRef={props.primaryControlRef}
            onEdit={startEditing && (() => startEditing())}
            editing={editing && draft ? {
                onCancel: () => {
                    setDraft(null);
                    model.onCancelEdit?.();
                },
                ready: goal?.ready !== false,
                onDone: async () => {
                    if (goal && !await goal.save()) return;
                    const next = withoutEmptyRows(draft);
                    // A version that didn't get there stays open, with the person's words.
                    if (samePlan(next, editingContent) || await model.onEdit?.(next) !== false) setDraft(null);
                },
            } : null}
            onHide={closable ? () => setShown(false) : undefined}
        />
    );
    const footer = tasksWithStart && !editing ? <View style={styles.footerBlock}>{!saved ? tasks : null}{planFooter}</View> : planFooter;
    // A long plan scrolls behind its answers, so they stay in reach while any of it is in view.
    const answersInView = open && !props.framed && !props.renderFrame;
    // On a phone the row below belongs to the two answers and what stands beside them.
    const phoneHead = phone && !editing && (startEditing || declinable(model)) ? <>
        <DeclinePlan model={model} testID={testID} />
        {startEditing ? <IconButton testID={`${testID}-edit`} iconName="pencil-simple" variant="plain" accessibilityLabel={t('common.edit')} onPress={() => startEditing()} /> : null}
    </> : null;
    // Every step this chat doesn't do itself gets an Agent of its own.
    const assignmentsPending = content.steps.some(step => step.who?.kind === 'loading');
    const helpers = model.lead?.helpers ?? content.steps.filter(({ who }) => who && who.kind !== 'lead' && who.kind !== 'person').length;
    const canShowFlow = !props.findActive && content.steps.some(step => step.blockedBy?.length);
    const flowShown = canShowFlow && stepView === 'flow';
    const renderAgentPicker = open ? model.renderStepAgentPicker : undefined;
    const viewSwitch = canShowFlow && !editing ? <SegmentedTabBar
        testIDPrefix={`${testID}-view`}
        accessibilityLabel={t('sessionWork.view.a11y')}
        segmentSizing="content"
        tabs={[
            { id: 'list', testID: `${testID}-view-list`, label: t('sessionWork.view.list') },
            { id: 'flow', testID: `${testID}-view-flow`, label: t('sessionWork.view.flow') },
        ]}
        activeTabId={stepView}
        onSelectTab={setStepView}
    /> : null;
    const steps = content.steps.length === 0 ? null : <View style={styles.section}>
        {props.framed && viewSwitch ? <View style={styles.framedSwitch}>{viewSwitch}</View> : null}
        {flowShown ? <PlanCardFlow steps={content.steps} leadMark={model.lead?.mark}
            renderAgentPicker={renderAgentPicker} testID={`${testID}-steps`} />
            : <PlanSteps steps={content.steps} leadMark={model.lead?.mark} numbered
                renderField={props.renderField} renderAgentPicker={renderAgentPicker} />}
    </View>;
    const contents = (
        <>
            {props.framed ? null : <View style={styles.head}>
                <View style={styles.titleRow}>
                    {props.hideHeading ? null : field('header', t('session.planOutput.title'), { accessibilityRole: 'header', style: styles.title })}
                    {model.version !== undefined && model.version > 1 ? <Text style={styles.quiet}>{t('session.planOutput.version', { version: model.version })}</Text> : null}
                    <View style={styles.grow} />
                    {viewSwitch}
                    {phoneHead}
                </View>
                {model.lead ? (
                    <View style={styles.markRow}>
                        <View style={styles.mark}>{model.lead.mark}</View>
                        {assignmentsPending ? <View style={styles.grow}><PlanAssignmentSkeleton /></View> : <Text style={[styles.quiet, styles.grow]}>
                            {!helpers && people.length === 1 && people[0]?.self
                                ? t('session.planOutput.leadsWithYou', { name: model.lead.name })
                                : people.length ? t('session.planOutput.leadsWithPeople', {
                                    name: model.lead.name, count: helpers + people.length,
                                    helpers: joinList([
                                        ...(helpers ? [t('session.planOutput.helperAgents', { count: helpers })] : []),
                                        ...people.map(who => who.self ? t('session.planOutput.youInSummary') : who.name),
                                    ]),
                                }) : helpers
                                    ? t('session.planOutput.leadsWithHelpers', { name: model.lead.name, count: helpers })
                                    : t('session.planOutput.leads', { name: model.lead.name })}
                        </Text>}
                    </View>
                ) : null}
            </View>}

            {editing && draft ? (
                <PlanCardEditor draft={draft} onChange={update => setDraft(current => current && update(current))} testID={testID} goalEditor={goal ? goal.editor ?? goal.renderLines(null, open) : null} />
            ) : (
                <>
                    {content.text ? text(content.text) : null}
                    {model.tracker && open && !saved ? <PlanTrackerLine copy={model.tracker} testID={`${testID}-tracker`} /> : null}
                    {model.tracker && saved ? model.tracker.news?.map((news, index) => (
                        <PlanTrackerNotice key={`${news.kind}:${index}`} copy={model.tracker!} news={news} testID={`${testID}-tracker-${news.kind}`} />
                    )) : null}
                    {content.text && content.steps.length > 0 && !flowShown ? <PlanCardRule>{steps}</PlanCardRule> : steps}
                    {model.sharedWorkflow ? <PlanSharedSteps model={model.sharedWorkflow} testID={`${testID}-shared`} phone={phone} viewerStarts={open && model.onStart !== undefined} /> : null}
                    {content.groups.map(group => (
                        <View key={group.id} style={styles.section}>
                            {field(group.id, group.title, { accessibilityRole: 'header', style: styles.sectionTitle })}
                            <PlanSteps steps={group.items} leadMark={model.lead?.mark} renderField={props.renderField} />
                        </View>
                    ))}
                    {content.watchOut.map((line, index) => (
                        <View key={index} style={styles.markRow}>
                            <View style={styles.mark}><Icon name="warning-circle" size={MARK_PX} color={theme.colors.text.secondary} /></View>
                            <View style={styles.grow}>{field(`risk:${index}`, line, { selectable: true, style: styles.quiet })}</View>
                        </View>
                    ))}
                    {goal ? <PlanCardRule style={styles.section}>{goal.renderLines(startEditing ? id => startEditing(id) : null, open)}</PlanCardRule>
                        : content.checks.length > 0 ? <PlanChecks checks={content.checks} renderField={field} /> : null}
                </>
            )}

            {!editing && model.options.length > 0 ? <PlanOptions options={model.options} testID={testID} fixed={!open} phone={phone} /> : null}
            {!editing && !tasksWithStart && !saved ? tasks : null}

            {props.supplement}
            {props.settlementNotice}
            {props.renderFrame ? null : answersInView ? <TranscriptStickyFoot style={[styles.answers, phone ? styles.answersPhone : null]}>{footer}</TranscriptStickyFoot> : footer}
        </>
    );
    const body = props.framed
        ? <View testID={testID} style={styles.card}>{contents}</View>
        : <PlanCardEdge.Provider value={CARD_PADDING_PX}><SurfaceCard testID={testID} padding="md" style={styles.card}>{contents}</SurfaceCard></PlanCardEdge.Provider>;
    return props.renderFrame ? props.renderFrame(body, footer, phoneHead) : withJob(body);
}

// Marks are drawn, never edited; only the words decide whether the plan changed.
const editedWords = (content: PlanCardContent) => JSON.stringify(content, (key, value: unknown) => key === 'who' ? undefined : value);
const samePlan = (a: PlanCardContent, b: PlanCardContent) => editedWords(a) === editedWords(b);

function writtenSteps(steps: readonly PlanCardStep[]): PlanCardStep[] {
    return steps.filter(step => step.title.trim() || step.detail?.trim()).map(step => {
        const { detail, ...rest } = step;
        // A line written only as details is still a step of its own.
        if (!step.title.trim()) return { ...rest, title: detail ?? '' };
        return detail?.trim() ? step : rest;
    });
}

function withoutEmptyRows(content: PlanCardContent): PlanCardContent {
    return {
        ...content,
        steps: writtenSteps(content.steps),
        groups: content.groups.map(group => ({ ...group, items: writtenSteps(group.items) })).filter(group => group.items.length > 0),
        watchOut: content.watchOut.filter(line => line.trim().length > 0),
        checks: content.checks.filter(check => check.name.trim().length > 0),
    };
}

export function PlanSteps(props: Readonly<{
    steps: readonly PlanCardStep[]; leadMark?: React.ReactNode; numbered?: boolean; renderField?: PlanFieldRenderer;
    renderAgentPicker?: PlanCardModel['renderStepAgentPicker'];
}>) {
    const styles = stylesheet;
    // One column for every step, so titles keep one edge also when only some steps name their agent.
    const marked = props.steps.some(step => step.who !== undefined);
    return (
        <View accessibilityRole="list" style={styles.steps}>
            {props.steps.map((step, index) => <PlanStepRow key={step.id} {...props} step={step} number={props.numbered ? index + 1 : undefined} marked={marked} />)}
        </View>
    );
}

function PlanStepRow({ step, number, marked, leadMark, renderField, renderAgentPicker }: Pick<React.ComponentProps<typeof PlanSteps>, 'leadMark' | 'renderField' | 'renderAgentPicker'>
    & Readonly<{ step: PlanCardStep; number?: number; marked: boolean }>) {
    const styles = stylesheet;
    const [open, setOpen] = React.useState(false);
    const { label: name, mark } = readPlanStepAgent(step, leadMark);
    const picker = name ? renderAgentPicker?.(step.id, name) : null;
    const loading = step.who?.kind === 'loading';
    const test = step.howTested ? `${t('session.planOutput.howTested')}: ${step.howTested}` : null;
    const field: PlanFieldRenderer = renderField ?? ((_id, value, textProps) => <Text {...textProps}>{value}</Text>);
    const quiet = { selectable: true, style: styles.quiet };
    const parts = step.parts?.length ? step.parts : null;
    const toggle = parts ? <PlanPartsToggle stepId={step.id} count={parts.length} open={open} onPress={() => setOpen(current => !current)} /> : null;
    return (
        <View style={styles.markRow}>
            {number === undefined ? null : <Text style={[styles.quiet, styles.number]}>{number}</Text>}
            {marked ? <View style={styles.mark}>{mark}</View> : null}
            <View style={[styles.grow, styles.stepWords]}>
                {field(step.id, step.title, { selectable: true, style: styles.stepTitle })}
                {loading || renderField || picker || toggle ? (
                    <StepFacts who={loading ? <View style={styles.assignmentSkeleton}><PlanAssignmentSkeleton /></View>
                        : picker ?? (name ? <Text selectable style={styles.quiet}>{name}</Text> : null)}
                        detail={step.detail ? field(`${step.id}:details`, step.detail, quiet) : null} parts={toggle} />
                ) : name || step.detail ? <Text selectable style={styles.quiet}>{[name, step.detail].filter(Boolean).join(' · ')}</Text> : null}
                <PlanStepAssignmentRow step={step} />
                {parts && open ? <PlanPartsList parts={parts} {...(renderField ? { renderPart: (index, part, textProps) => renderField(`${step.id}:part:${index}`, part, textProps) } : {})} /> : null}
                {test ? field(`${step.id}:howTested`, test, quiet) : null}
            </View>
        </View>
    );
}

function PlanAssignmentSkeleton() {
    return <SkeletonTitle line="meta" lineHeight={Typography.variant('body').lineHeight} />;
}

/** Who does the step, what comes out of it and how many parts it has: one line while they fit, otherwise each takes the line below. */
function StepFacts({ who, detail, parts }: Readonly<{ who: React.ReactNode; detail: React.ReactNode; parts?: React.ReactNode }>) {
    const styles = stylesheet;
    const facts = [who, detail, parts].filter(Boolean);
    if (facts.length < 2) return facts[0] ?? null;
    return (
        <View style={styles.facts}>
            {facts.map((fact, index) => index === 0 ? <React.Fragment key={index}>{fact}</React.Fragment> : (
                <View key={index} style={[styles.factsDetail, parts ? null : styles.factsRest]}>
                    <Text style={[styles.quiet, styles.factsDot]} accessible={false} aria-hidden>·</Text>
                    {fact}
                </View>
            ))}
        </View>
    );
}

function PlanChecks(props: Readonly<{ checks: readonly PlanCardCheck[]; renderField: PlanFieldRenderer }>) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    return (
        <PlanCardRule style={styles.section}>
            <View style={styles.markRow}>
                <View style={styles.mark}><Icon name="crosshair" size={MARK_PX} color={theme.colors.text.secondary} /></View>
                {props.renderField('checks:label', t('session.planOutput.howWeKnow'), { accessibilityRole: 'header', style: styles.quiet })}
            </View>
            {props.checks.map(check => (
                <View key={check.id} style={[styles.markRow, styles.indented]}>
                    {props.renderField(check.id, check.name, { selectable: true, style: [styles.body, styles.grow] })}
                    {check.measure ? props.renderField(`${check.id}:measure`, check.measure, { selectable: true, style: styles.value }) : null}
                </View>
            ))}
        </PlanCardRule>
    );
}

function PlanOptions(props: Readonly<{ options: readonly PlanCardOption[]; testID: string; fixed: boolean; phone: boolean }>) {
    const { phone } = props;
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    // A setting that needs attention can't hide behind the closed row.
    const expanded = open || props.options.some(option => option.attention !== undefined);
    const brief = (
        <View style={[styles.brief, phone ? styles.briefPhone : styles.grow]}>
            {props.options.map(option => (
                <View key={option.id} style={styles.briefItem}>
                    {option.mark ?? <Icon name={OPTION_ICON[option.id]} size={MARK_PX} color={theme.colors.text.secondary} />}
                    <Text numberOfLines={1} style={[styles.quiet, styles.briefText]}>{option.brief ?? option.value}</Text>
                </View>
            ))}
        </View>
    );
    return (
        <PlanCardRule style={styles.section}>
            <HappierPressable
                testID={`${props.testID}-options`}
                accessibilityRole="button"
                expanded={expanded}
                accessibilityLabel={t('session.planOutput.options')}
                onPress={() => setOpen(value => !value)}
                style={[styles.optionRow, phone ? styles.wrap : null]}
            >
                <View style={styles.mark}><Icon name="sliders-horizontal" size={MARK_PX} color={theme.colors.text.secondary} /></View>
                <Text style={styles.sectionTitle}>{t('session.planOutput.options')}</Text>
                {expanded || phone ? <View style={styles.grow} /> : brief}
                <Icon name={expanded ? 'caret-down' : 'caret-right'} size={12} color={theme.colors.text.secondary} />
                {!expanded && phone ? brief : null}
            </HappierPressable>
            {expanded ? props.options.map(option => {
                const row = (
                    <>
                        <View style={styles.mark}><Icon name={OPTION_ICON[option.id]} size={MARK_PX} color={theme.colors.text.secondary} /></View>
                        <Text style={[styles.quiet, styles.optionLabel]}>{optionLabel(option.id)}</Text>
                        {option.mark ?? null}
                        <View style={styles.grow}>
                            <Text style={styles.value}>{option.value}</Text>
                            {option.attention ? <Text style={styles.attention}>{option.attention}</Text> : null}
                        </View>
                    </>
                );
                return option.onPress && !props.fixed ? (
                    <HappierPressable key={option.id} testID={`${props.testID}-option-${option.id}`} accessibilityRole="button"
                        accessibilityLabel={`${optionLabel(option.id)}, ${option.value}`} onPress={option.onPress} style={styles.optionRow}>
                        {row}
                        <Icon name="caret-down" size={12} color={theme.colors.text.secondary} />
                    </HappierPressable>
                ) : <View key={option.id} style={styles.optionRow}>{row}</View>;
            }) : null}
        </PlanCardRule>
    );
}

function PlanStepFields(props: Readonly<{
    steps: readonly PlanCardStep[];
    onChange: (update: (steps: readonly PlanCardStep[]) => readonly PlanCardStep[]) => void;
    testID: string;
    numbered?: boolean;
}>) {
    const styles = stylesheet;
    const set = (id: string, change: Partial<PlanCardStep>) => props.onChange(steps => steps.map(step => step.id === id ? { ...step, ...change } : step));
    return props.steps.map((step, index) => (
        <View key={step.id} style={styles.editStep}>
            {props.numbered ? <Text style={[styles.quiet, styles.number, styles.editNumber]}>{index + 1}</Text> : null}
            <View style={[styles.grow, styles.editWords]}>
                <FieldTextInput testID={`${props.testID}-${step.id}`} multiline growWithText minLines={1} value={step.title}
                    autoFocus={step.id.startsWith(ADDED_ROW) && !step.title}
                    onChangeText={title => set(step.id, { title })} accessibilityLabel={t('session.planOutput.step', { number: index + 1 })} />
                {step.detail !== undefined ? (
                    <FieldTextInput testID={`${props.testID}-${step.id}-detail`} multiline growWithText minLines={1} value={step.detail}
                        placeholder={t('session.planOutput.stepDetails')} onChangeText={detail => set(step.id, { detail })}
                        accessibilityLabel={`${t('session.planOutput.step', { number: index + 1 })}, ${t('session.planOutput.stepDetails')}`} />
                ) : null}
                {step.howTested !== undefined ? (
                    <FieldTextInput testID={`${props.testID}-${step.id}-howTested`} multiline growWithText minLines={1} value={step.howTested}
                        placeholder={t('session.planOutput.howTested')} onChangeText={howTested => set(step.id, { howTested })}
                        accessibilityLabel={`${t('session.planOutput.step', { number: index + 1 })}, ${t('session.planOutput.howTested')}`} />
                ) : null}
            </View>
            <IconButton iconName="x" variant="plain" accessibilityLabel={t('session.planOutput.remove', { name: step.title })}
                onPress={() => props.onChange(steps => steps.filter(item => item.id !== step.id))} />
        </View>
    ));
}

/** Everything the plan says can be changed here, so an edit never drops a line the person couldn't see. */
function PlanCardEditor(props: Readonly<{ draft: PlanCardContent; goalEditor: React.ReactNode; onChange: (update: (current: PlanCardContent) => PlanCardContent) => void; testID: string }>) {
    const { draft, onChange } = props;
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const addedRows = React.useRef(0);
    const nextId = () => `${ADDED_ROW}${addedRows.current++}`;
    const setCheck = (id: string, change: Partial<PlanCardCheck>) => onChange(current => ({ ...current, checks: current.checks.map(check => check.id === id ? { ...check, ...change } : check) }));
    const setGroupItems = (id: string, update: (items: readonly PlanCardStep[]) => readonly PlanCardStep[]) =>
        onChange(current => ({ ...current, groups: current.groups.map(group => group.id === id ? { ...group, items: update(group.items) } : group) }));
    return (
        <>
            {draft.text ? (
                <FieldTextInput testID={`${props.testID}-edit-text`} value={draft.text} multiline growWithText minLines={1}
                    onChangeText={value => onChange(current => ({ ...current, text: value }))} accessibilityLabel={t('session.planOutput.title')} />
            ) : null}
            {draft.steps.length > 0 ? (
                <View style={styles.editSteps}>
                    <PlanStepFields numbered steps={draft.steps} testID={`${props.testID}-edit-step`} onChange={update => onChange(current => ({ ...current, steps: update(current.steps) }))} />
                    <View style={styles.addRow}>
                        <RoundButton testID={`${props.testID}-add-step`} size="small" display="inverted" title={t('session.planOutput.addStep')}
                            onPress={() => {
                                const step = {
                                    id: nextId(),
                                    title: '',
                                    detail: '',
                                    howTested: draft.steps.some(item => item.howTested !== undefined) ? '' : undefined,
                                };
                                onChange(current => ({ ...current, steps: [...current.steps, step] }));
                            }} />
                    </View>
                </View>
            ) : null}
            {draft.groups.map(group => (
                <View key={group.id} style={styles.editSteps}>
                    <Text accessibilityRole="header" style={styles.sectionTitle}>{group.title}</Text>
                    <PlanStepFields steps={group.items} testID={`${props.testID}-edit-group-${group.id}`} onChange={update => setGroupItems(group.id, update)} />
                </View>
            ))}
            {draft.watchOut.map((line, index) => (
                <View key={index} style={styles.editRow}>
                    <View style={styles.mark}><Icon name="warning-circle" size={MARK_PX} color={theme.colors.text.secondary} /></View>
                    <FieldTextInput testID={`${props.testID}-edit-risk-${index}`} style={styles.grow} multiline growWithText minLines={1} value={line}
                        onChangeText={value => onChange(current => ({ ...current, watchOut: current.watchOut.map((item, at) => at === index ? value : item) }))}
                        accessibilityLabel={t('session.planOutput.risks')} />
                    <IconButton iconName="x" variant="plain" accessibilityLabel={t('session.planOutput.remove', { name: line })}
                        onPress={() => onChange(current => ({ ...current, watchOut: current.watchOut.filter((_, at) => at !== index) }))} />
                </View>
            ))}
            {props.goalEditor ? <PlanCardRule style={styles.section}>{props.goalEditor}</PlanCardRule> : <PlanCardRule style={styles.section}>
                <View style={styles.markRow}>
                    <View style={styles.mark}><Icon name="crosshair" size={MARK_PX} color={theme.colors.text.secondary} /></View>
                    <Text style={styles.quiet}>{t('session.planOutput.howWeKnow')}</Text>
                </View>
                {draft.checks.map(check => (
                    <View key={check.id} style={styles.editRow}>
                        <FieldTextInput style={styles.grow} multiline growWithText minLines={1} value={check.name} onChangeText={name => setCheck(check.id, { name })} accessibilityLabel={t('session.planOutput.checkName')} />
                        {check.measure !== undefined ? (
                            <FieldTextInput style={styles.grow} value={check.measure} onChangeText={measure => setCheck(check.id, { measure })} accessibilityLabel={t('session.planOutput.checkMeasure')} />
                        ) : null}
                        <IconButton iconName="x" variant="plain" accessibilityLabel={t('session.planOutput.remove', { name: check.name })}
                            onPress={() => onChange(current => ({ ...current, checks: current.checks.filter(item => item.id !== check.id) }))} />
                    </View>
                ))}
                <View style={styles.addRow}>
                    <RoundButton size="small" display="inverted" title={t('session.planOutput.addCheck')}
                        onPress={() => {
                            const check = { id: nextId(), name: '' };
                            onChange(current => ({ ...current, checks: [...current.checks, check] }));
                        }} />
                </View>
            </PlanCardRule>}
        </>
    );
}

function footerNote(model: PlanCardModel): string | null {
    switch (model.state.kind) {
        // The plan's own block lists what has begun.
        case 'continuing': return null;
        case 'waiting': return model.state.note ?? t('session.planOutput.nothingStarted');
        case 'sending': return t(model.state.starts ? 'session.planOutput.starting' : 'session.planOutput.sending');
        case 'queued': return model.state.note ?? t('session.planOutput.startQueued');
        case 'delivered': return t('session.askRecord.sent');
        case 'started': return null;
        case 'changed': return model.state.note ?? t('session.planOutput.changed');
        case 'closed': return t('session.planOutput.closed');
        case 'overtaken': return t('session.planOutput.overtaken');
        case 'notSent': return model.state.reason;
        case 'readOnly': return model.state.reason ?? t('session.planOutput.nothingStarted');
    }
}

function PlanFooter(props: Readonly<{
    model: PlanCardModel;
    phone: boolean;
    testID: string;
    saved?: PlanCardProps['saved'];
    onEdit?: () => void;
    editing: Readonly<{ onCancel: () => void; onDone: () => void | Promise<void>; ready: boolean }> | null;
    onHide?: () => void;
    primaryControlRef?: React.ComponentProps<typeof RoundButton>['controlRef'];
}>) {
    const { model, phone, testID, saved } = props;
    const styles = stylesheet;
    // What went wrong and its way out stand together, also while the person's words are still open.
    const stateNote = (note: string | null) => note || model.onRetry ? (
        <View style={styles.noteRow}>
            {note ? <Text testID={`${testID}-state`} accessibilityLiveRegion="polite" style={[styles.noteWords, model.state.kind === 'notSent' ? styles.attention : styles.quiet]}>{note}</Text> : null}
            {model.onRetry ? <RoundButton testID={`${testID}-retry`} size="small" display="secondary" title={t('common.retry')} onPress={model.onRetry} /> : null}
        </View>
    ) : null;
    if (props.editing) {
        const footer = (
            <View style={styles.footer}>
                <View style={styles.grow} />
                <RoundButton testID={`${testID}-edit-cancel`} size="small" display="ghost" title={t('common.cancel')} onPress={props.editing.onCancel} />
                <RoundButton testID={`${testID}-edit-done`} size="small" title={t('common.done')} disabled={!props.editing.ready || !model.onEdit} action={async () => props.editing?.onDone()} />
            </View>
        );
        const note = model.state.kind === 'notSent' ? stateNote(model.state.reason) : null;
        return note ? <View style={styles.footerBlock}>{note}{footer}</View> : footer;
    }
    const state = model.state;
    const decidable = state.kind === 'waiting' || state.kind === 'continuing' || state.kind === 'notSent' || state.kind === 'sending';
    const sending = state.kind === 'sending';
    const saveLeads = model.primary === 'save' && model.onSave !== undefined;
    const start = decidable && model.onStart ? (
        <RoundButton key="start" controlRef={saveLeads ? undefined : props.primaryControlRef} testID={`${testID}-start`} size="small" display={saveLeads ? 'secondary' : 'default'} loading={state.kind === 'sending' && state.starts} disabled={sending || model.startHeld || model.answersHeld}
            title={model.startLabel ?? t((model.outsideEntry || model.tracker) && model.onSave ? 'session.planOutput.saveAndStart' : 'session.planOutput.startWork')} action={async () => model.onStart?.()} />
    ) : null;
    const save = (decidable || state.kind === 'changed') && model.onSave ? (
        <RoundButton key="save" controlRef={saveLeads ? props.primaryControlRef : undefined} testID={`${testID}-save`} size="small" display={saveLeads ? 'default' : 'secondary'} disabled={sending || model.answersHeld}
            title={t('session.planOutput.saveTasks')} onPress={model.onSave} />
    ) : null;
    // While the plan waits a computer's buttons say it; on a phone the line stands beside them.
    const waiting = state.kind === 'waiting';
    const note = waiting ? null : footerNote(model);
    const words = saved ? (
        <Text testID={`${testID}-state`} accessibilityLiveRegion="polite" style={[styles.quiet, styles.footerWords]}>
            <Text style={styles.value}>{(model.tracker && planTrackerSentence(model.tracker)) ?? t('session.planOutput.tasksSavedSentence', { count: saved.count })}</Text>{`${phone ? '\n' : ' '}${t('session.planOutput.nothingStartedSentence')}`}
        </Text>
    ) : phone && waiting ? <Text testID={`${testID}-state`} accessibilityLiveRegion="polite" style={[styles.phoneState, styles.footerWords]}>{footerNote(model)}</Text> : null;
    const decline = phone ? null : <DeclinePlan model={model} testID={testID} />;
    const edit = !phone && props.onEdit ? <RoundButton testID={`${testID}-edit`} size="small" display="ghost" title={t('common.edit')} disabled={model.answersHeld} onPress={props.onEdit} /> : null;
    const openCurrent = state.kind === 'overtaken' && state.onOpenCurrent ? (
        <RoundButton testID={`${testID}-open-current`} size="small" title={t('session.planOutput.openCurrent')} onPress={state.onOpenCurrent} />
    ) : null;
    const hide = props.onHide ? <RoundButton size="small" display="ghost" title={t('session.planOutput.hide')} onPress={props.onHide} /> : null;
    const wait = decidable && model.onWait ? <RoundButton testID={`${testID}-wait`} size="small" display={start || save ? 'ghost' : 'secondary'}
        title={t('session.planOutput.waitForMe')} disabled={sending || model.answersHeld} action={async () => model.onWait?.()} /> : null;
    const hasActions = Boolean(start || save || wait || edit || openCurrent || hide || (!phone && declinable(model)));
    return (
        <View style={styles.footerBlock}>
            {stateNote(note)}
            {hasActions ? (
                <View style={[styles.footer, phone ? styles.footerPhone : null, edit ? styles.footerFromWords : null]}>
                    {edit}
                    {words}
                    {words ? null : decline}
                    {/* The words take a line of their own where they don't fit beside the answers. */}
                    <View style={[styles.footer, styles.footerAnswers, phone ? styles.footerPhone : null]}>
                        {words ? decline : null}
                        {/* Once it waits, "Don't do this" stands on the left: never where this was just pressed. */}
                        {wait}
                        {saved?.open}
                        {saveLeads ? [start, save] : [save, start]}
                        {openCurrent}
                        {hide}
                    </View>
                </View>
            ) : null}
        </View>
    );
}

function declinable({ state, onDecline }: PlanCardModel): boolean {
    return onDecline !== undefined && (state.kind === 'waiting' || state.kind === 'notSent' || state.kind === 'sending' || state.kind === 'changed');
}

function DeclinePlan({ model, testID }: Readonly<{ model: PlanCardModel; testID: string }>) {
    return declinable(model) ? <RoundButton testID={`${testID}-decline`} size="small" display="ghost" disabled={model.state.kind === 'sending' || model.answersHeld}
        title={t('session.planOutput.decline')} action={async () => model.onDecline?.()} /> : null;
}

const stylesheet = StyleSheet.create((theme) => ({
    withJob: { gap: theme.space.s12 },
    card: { gap: theme.space.s12 },
    head: { gap: theme.space.s6 },
    titleRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minHeight: 28 },
    closedRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minHeight: 28 },
    outstanding: { gap: theme.space.s10, paddingTop: theme.space.s6, paddingBottom: theme.space.s12 },
    grow: { flex: 1, minWidth: 0 },
    title: { color: theme.colors.text.primary, ...Typography.variant('heading') },
    sectionTitle: { color: theme.colors.text.primary, ...Typography.variant('label', 'semiBold') },
    quiet: { color: theme.colors.text.secondary, ...Typography.variant('body') },
    body: { color: theme.colors.text.primary, ...Typography.variant('body') },
    value: { color: theme.colors.text.primary, ...Typography.variant('body', 'semiBold') },
    attention: { color: theme.colors.state.danger.textForeground, ...Typography.variant('body') },
    markRow: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s10 },
    // One column for marks and numbers, one for words, from top to bottom of the card.
    mark: { width: MARK_PX, minHeight: 20, alignItems: 'center', justifyContent: 'center' },
    // Centred on the marks' column, with room for three digits.
    number: { width: MARK_PX + 12, marginHorizontal: -6, textAlign: 'center', fontVariant: ['tabular-nums'] },
    indented: { paddingLeft: MARK_PX + theme.space.s10 },
    steps: { gap: theme.space.s10 },
    stepWords: { gap: theme.space.s2 },
    assignmentSkeleton: { width: '30%' },
    stepTitle: { color: theme.colors.text.primary, ...Typography.variant('label') },
    // The dot stands in the gap before the details. Once they wrap it lies outside the row, which cuts it off.
    facts: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, marginHorizontal: -4, paddingHorizontal: 4, ...CUT_BESIDE },
    factsDetail: { flexShrink: 1, minWidth: 0 },
    factsRest: { flexGrow: 1 },
    factsDot: { position: 'absolute', left: -10, width: 5, textAlign: 'center' },
    framedSwitch: { flexDirection: 'row', justifyContent: 'flex-end' },
    section: { gap: theme.space.s8 },
    optionRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, minHeight: 28 },
    optionLabel: { width: 150 },
    wrap: { flexWrap: 'wrap' },
    brief: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', columnGap: theme.space.s16, rowGap: theme.space.s2 },
    briefPhone: { width: '100%', justifyContent: 'flex-start', paddingLeft: MARK_PX + theme.space.s10 },
    briefItem: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, maxWidth: '100%' },
    briefText: { flexShrink: 1 },
    // Reaches the card's edges, so nothing of the plan shows around it.
    answers: {
        marginHorizontal: -CARD_PADDING_PX, marginBottom: -CARD_PADDING_PX, paddingHorizontal: CARD_PADDING_PX,
        marginTop: -theme.space.s8, paddingTop: theme.space.s8, paddingBottom: CARD_PADDING_PX, backgroundColor: theme.colors.edge.cardFill,
        borderBottomLeftRadius: SURFACE_CARD_RADIUS_PX, borderBottomRightRadius: SURFACE_CARD_RADIUS_PX,
    },
    answersPhone: { paddingBottom: theme.space.s10 },
    footerPhone: { columnGap: theme.space.s4 },
    phoneState: { color: theme.colors.text.secondary, ...Typography.variant('meta') },
    editRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    editSteps: { gap: theme.space.s12 },
    editStep: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8 },
    // The number stands beside the first line of the title's field.
    editNumber: { paddingTop: theme.space.s6 },
    editWords: { gap: theme.space.s6 },
    addRow: { flexDirection: 'row' },
    footerBlock: { gap: theme.space.s8 },
    noteRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
    noteWords: { flexShrink: 1 },
    // A button without a face starts with its words at the card's text edge.
    footerFromWords: { marginLeft: -theme.space.s10 },
    footerWords: { flexGrow: 1, flexShrink: 1, maxWidth: '100%' },
    footerAnswers: { marginLeft: 'auto', flexShrink: 1, justifyContent: 'flex-end' },
    footer: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
}));

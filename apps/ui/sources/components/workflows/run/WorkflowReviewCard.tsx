import { readWorkflowReturnedResultTextV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import * as React from 'react';
import { ScrollView, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { classifyWorkflowHoldV1, WorkflowAuthoredInputV1Schema, type WorkflowAuthoredInputV1, type WorkflowInvocationLifecycleV1, type WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { stripMarkdown } from '@happier-dev/protocol/messages/markdownPlainText';
import { sameStrictJsonValue, StrictJsonValueSchema, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { workflowInputTitle, type WorkflowResultContract } from '@happier-dev/protocol/workflows/workflowV1';
import { projectWorkflowResultFields } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import type { PluginUiOpenResourceIntentV1 } from '@happier-dev/protocol/plugins/contributions/ui/resourceLinks';
import { decodeExecutionRunResultObservation } from '@happier-dev/protocol/execution/runs/resultContract';
import { WorkflowWaitCard, projectWorkflowWaitV1, resolveHappierChoiceControl, resolveHappierStateAnnouncement } from '@happier-dev/plugin-ui/presentation';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { Typography } from '@/constants/Typography';
import { usePaneHeaderScrollSink } from '@/components/appShell/panes/paneHeaderScroll';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { namesReturnedFile, readReturnedLines } from '@/components/results/returnedLines';
import { LabelledWords } from '@/components/ui/text/LabelledWords';
import { ReturnedTextFiles } from '@/components/results/ReturnedTextFiles';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { StringListField } from '@/components/ui/forms/StringListField';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { VirtualizedList, type VirtualizedListProps } from '@/components/ui/lists/virtualized';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { WorkStartNotice } from '@/components/settings/levels/WorkStartNotice';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { Text } from '@/components/ui/text/Text';
import { AskUserQuestionChoices } from '@/components/tools/renderers/workflow/AskUserQuestionChoices';
import { QuestionKeptPicture } from '@/components/tools/renderers/workflow/QuestionAnswerMedia';
import { ScrollEdgeFades } from '@/components/ui/scroll/ScrollEdgeFades';
import { useScrollEdgeFades } from '@/components/ui/scroll/useScrollEdgeFades';
import { AgentInputDocumentPreviewText } from '@/components/sessions/agentInput/components/AgentInputDocumentPreviewText';
import { projectWorkflowRunInputFields } from '@/sync/domains/workflows/workflowAuthoring';
import { formatWorkflowInputValue, parseWorkflowInputTextDraft } from '@/sync/domains/workflows/workflowInputText';
import { readWorkflowPlanResult } from '@/sync/domains/workflows/workflowPlanReview';
import { formatWorkflowWaitTime } from '@/sync/domains/workflows/workflowWaitDate';
import { t } from '@/text';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import type { WorkflowProblemPresentation } from '../presentation/workflowProblemPresentation';
import { useWorkflowCardModal } from './useWorkflowCardModal';
import { WorkflowAnswerRounds, readWorkflowAnswerRounds } from './WorkflowRoundAnswers';
import { readWorkflowReceivedInput } from '../presentation/workflowReceivedInput';
import { formatWorkflowValueReference, type WorkflowValuePresentationContext } from '../presentation/workflowValuePresentation';
import { isEmptyWorkflowSessionContext, readWorkflowSessionContext, type WorkflowSessionContextReading } from '../presentation/workflowSessionContextReading';
import { readWorkflowResultRows, readWorkflowResultTechnicalLines, readWorkflowValueText, type WorkflowResultReadingRow } from '../presentation/workflowResultReading';
import { TechnicalDetailsDisclosure, type TechnicalDetailsLine } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { describeWorkflowInvocationLifecycle } from '../presentation/workflowLifecyclePresentation';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';

import type { WorkflowReviewDraft, WorkflowReviewReading } from '@/sync/store/domains/workflowRuns';
export type { WorkflowReviewDraft, WorkflowReviewReading } from '@/sync/store/domains/workflowRuns';
export type WorkflowReviewChoice = Readonly<{ expectedContentRevision: string }> & (
    | Readonly<{ mode: 'use_result'; value?: JsonValue; note?: string }>
    | Readonly<{ mode: 'generate' }>
    | Readonly<{ mode: 'withdraw' }>
);
export type WorkflowReviewCardProps = Readonly<{
    progress: WorkflowProgressEnvelopeV1;
    contract: WorkflowResultContract | undefined;
    waitForYou: boolean;
    previousAttemptResult?: JsonValue;
    invocationId?: string;
    /** The Home the pictures of a Wait's choices are read from. */
    serverId?: string;
    onOpenWaitResource?: (intent: PluginUiOpenResourceIntentV1) => Promise<boolean>;
    /** The exact frozen Wait's authored question and selected occurrence identity. */
    waitIdentity?: Readonly<{
        allowWithdraw?: boolean;
        /** Omit identity title/subtitle when existing pane/modal chrome already owns them. */
        title?: string;
        subtitle?: string | null;
        prompt: string;
        /** What goes in with the answer, besides the answer itself. */
        alongside?: string;
        waitingLabel?: string;
        primaryLabel?: string;
        consequence?: string;
        onStop?: () => Promise<void>;
        stopConsequence?: string;
        stopLabel?: string;
        previousResult?: Readonly<{ value: JsonValue; contract: WorkflowResultContract | undefined }>;
    }>;
    /** The selected attempt's producer supplies this only while generation is running. */
    generation?: Readonly<{ attempt: string; onStop?: () => Promise<void> }>;
    contentRevision: string;
    draft: WorkflowReviewDraft | undefined;
    onChangeDraft: (draft: WorkflowReviewDraft | undefined) => void;
    reading?: WorkflowReviewReading;
    onChangeReading?: (reading: WorkflowReviewReading) => void;
    onComplete: (choice: WorkflowReviewChoice) => Promise<void>;
    onDiscuss?: () => void;
    onComparePlan?: (event: unknown) => Promise<void>;
    onEditPlan?: (value: JsonValue, expectedContentRevision: string) => Promise<void>;
    onRunPlan?: (value: JsonValue, expectedContentRevision: string) => Promise<void>;
    startedPlanRunId?: string | null;
    earlierPlanRunId?: string | null;
    onOpenPlanRun?: (runId: string) => void;
    planProposalValid?: boolean;
    planProposalPreview?: React.ReactNode;
    lifecycle?: WorkflowInvocationLifecycleV1;
    isCurrent?: boolean;
    pending?: boolean;
    problem?: WorkflowProblemPresentation | null;
    canGenerate?: boolean;
    canEditResult?: boolean;
    readOnly?: boolean;
    /** Edit authority remains, but the exact evidence is not confirmed yet. */
    disabled?: boolean;
    parentPaused?: boolean;
    machineReachable?: boolean;
    machineName?: string | null;
    resultSourceLabel?: string;
    primaryActionPlacement?: 'inline' | 'footer';
    /** A sheet's height is its owner's: the card fills it rather than sizing to its content. */
    fillHeight?: boolean;
    /** The step's other facts, scrolled with the value above the pinned decision. */
    belowResult?: React.ReactNode;
    testIDPrefix?: string;
    /**
     * `card`: a Wait's question with its answers inside a step's own card (lab workflow-canvas-v2 `edge-waiting`). The
     * card already says the step's name and that it waits; a plain choice is a button and pressing it answers.
     */
    presentation?: 'card';
}>;

const styles = StyleSheet.create((theme) => ({
    root: { minWidth: 0 },
    workStartNotice: { marginTop: theme.space.s8 },
    filled: { flex: 1, minHeight: 0 },
    /** Sized to its content inside a bounded region, and the first thing to give way when the region is short. */
    fitted: { flexGrow: 0, flexShrink: 1, minHeight: 0 },
    /** The value at its own height where the card does not scroll it (the sheet scrolls the card). */
    unscrolled: { flexGrow: 0, flexShrink: 0 },
    actions: { gap: theme.space.s8, alignItems: 'stretch' },
    /** The decision: the primary, its one consequence, then the quiet choices. */
    decision: { gap: theme.space.s8, paddingTop: theme.space.s12, alignItems: 'stretch' },
    decisionPair: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    decisionPairPrimary: { flexGrow: 1, flexShrink: 1 },
    quietActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', columnGap: theme.space.s4 },
    head: { gap: theme.space.s4 },
    /** The Wait's ask reads at the body role, under the pane's title rather than above it in size. */
    prompt: { ...Typography.variant('body'), color: theme.colors.text.primary },
    /** The one place that says this needs the person: amber on the word and the hand, nothing else. */
    stateLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s6, paddingBottom: theme.space.s12 },
    stateWord: { color: theme.colors.state.warning.textForeground },
    /** Where the value came from, with its Copy and Expand, directly above it. */
    valueHead: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minHeight: theme.space.s24 },
    valueSource: { flex: 1, minWidth: 0, color: theme.colors.text.secondary },
    headerActions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    secondary: { color: theme.colors.text.secondary },
    /** Primary ink in both themes: values read back and the card's announcements. Text paints no colour of its own. */
    primary: { color: theme.colors.text.primary },
    error: { color: theme.colors.text.destructive },
    /** The primary's consequence and its one blocked reason sit centred under it (lab H1). */
    footnote: { textAlign: 'center' },
    preview: { minHeight: 0, overflow: 'hidden' },
    // A presentation viewport, not a value cutoff: about twelve body lines keeps the decision nearby.
    previewScroll: { maxHeight: 240 },
    card: { gap: theme.space.s8, minWidth: 0 },
    cardPrompt: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
    cardActions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s6 },
    cardNewer: { gap: theme.space.s8 },
    /** The start of a long value; its expand button reads the rest. */
    cardValue: { maxHeight: 120, overflow: 'hidden' },
}));

function WorkflowWaitPresentation({ serverId, choiceButtons, ...props }: Omit<React.ComponentProps<typeof WorkflowWaitCard>, 'theme' | 'noteLabel' | 'choiceList'>
    & Pick<WorkflowReviewCardProps, 'serverId'> & Readonly<{ choiceButtons?: React.ReactElement }>): React.ReactElement {
    const { theme } = useUnistyles();
    const { choices, settlement } = props.wait;
    const selected = choices.findIndex(({ id }) => id === props.selectedId);
    // Choices with pictures are compared as in a question; an answer shows them again, a withdrawn one has none to show.
    const pictured = choices.some(({ picture }) => picture) && (!settlement || selected >= 0);
    return <WorkflowWaitCard {...props} theme={usePluginUiTheme(theme)} noteLabel={t('workflows.review.requiredWaitNote')}
        choiceList={choiceButtons ?? (pictured ? <AskUserQuestionChoices questionIndex={0} questionLabel={props.wait.title} multiSelect={false} prominent
            choices={choices.map(({ label, description, picture }) => ({ label, description: description ?? '', picture }))}
            selected={new Set(selected < 0 ? [] : [selected])} recommendedIndex={null} recorded={settlement !== undefined}
            canInteract={!settlement && !props.disabled && props.onSelect !== undefined}
            renderPicture={(index) => {
                const picture = choices[index]?.picture;
                return picture ? <QuestionKeptPicture serverId={serverId} picture={picture} role="choice" testID={`ask-user-question.picture:0:${index}`} /> : null;
            }}
            onToggle={(index) => { const choice = choices[index]; if (choice) props.onSelect?.(choice.id); }}
            onSubmitKey={() => false} /> : undefined)} />;
}

/** The touch key of a value edited as one field (the whole result, or a decision). */
const VALUE_FIELD = '$value';

function objectValue(value: JsonValue | undefined): Readonly<Record<string, JsonValue>> | null {
    return isObjectValue(value) ? value : null;
}
function isObjectValue(value: JsonValue | undefined): value is Readonly<Record<string, JsonValue>> {
    return value !== undefined && value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function decodeWorkflowReviewDraft(text: string, contract: WorkflowResultContract | undefined): JsonValue | undefined {
    if (!contract || contract.kind === 'text') return text;
    try {
        const parsed = StrictJsonValueSchema.safeParse(JSON.parse(text));
        return parsed.success ? parsed.data : undefined;
    } catch { return undefined; }
}
export function serializeWorkflowReviewValue(value: JsonValue | undefined, contract: WorkflowResultContract | undefined): string {
    return value === undefined ? contract?.kind === 'json' ? '{}' : ''
        : !contract || contract.kind === 'text' ? typeof value === 'string' ? value : JSON.stringify(value, null, 2)
            : JSON.stringify(value, null, 2);
}
/** A string field is long text when its schema allows a paragraph or its current value already is one. */
function isLongTextField(schema: PluginJsonSchemaV2, value: unknown): boolean {
    return (schema.maxLength ?? 0) > 200 || (typeof value === 'string' && (value.includes('\n') || value.length > 80));
}

type ReviewValueProps = Readonly<{ value: JsonValue; contract: WorkflowResultContract | undefined; blockKind?: WorkflowProgressEnvelopeV1['blockKind']; definition?: WorkflowValuePresentationContext | null; testIDPrefix: string; scrollProps?: Pick<VirtualizedListProps<never>, 'testID' | 'style' | 'onLayout' | 'onContentSizeChange' | 'onScroll' | 'scrollEventThrottle'> }>;

/**
 * What a step was given, drawn by the composer's own picture. Before it is handed over: the authored words with
 * their chips. Afterwards a short value reads where its chip stood; longer text, a record or list, an empty value,
 * and a value the words never mention read under their name. The rules and result contract sent around them are never shown.
 */
function WorkflowAuthoredInputReading({ authored, definition, testIDPrefix: prefix }: Readonly<{ authored: WorkflowAuthoredInputV1; definition: WorkflowValuePresentationContext | null | undefined; testIDPrefix: string }>): React.ReactElement {
    const received = React.useMemo(() => readWorkflowReceivedInput(authored), [authored]);
    return <>
        <SectionContentRow><View testID={`${prefix}-value`}>
            <AgentInputDocumentPreviewText value={received.text} references={received.references} placeholder="" fieldInset={false} />
            {authored.workStartPreferencesV1?.notices ? <View style={styles.workStartNotice}>
                <WorkStartNotice testID={`${prefix}-work-start`} notices={authored.workStartPreferencesV1.notices} />
            </View> : null}
        </View></SectionContentRow>
        {received.values.map(({ key, label, reference, value }, index) => {
            const name = label ?? (definition ? formatWorkflowValueReference(definition, reference) : null);
            return <React.Fragment key={key}>
                {name === null ? null : <SectionContentRow showDivider={false}><Text style={styles.secondary}>{name}</Text></SectionContentRow>}
                <WorkflowReviewValue value={value} contract={undefined} testIDPrefix={`${prefix}-received-${index}`} />
            </React.Fragment>;
        })}
    </>;
}

/** The Session a step was told about: its goal, what was said as it reads in the conversation, then one quiet line. */
function WorkflowSessionContextValue({ context: { goal, turns, note }, testIDPrefix: prefix }: Readonly<{ context: WorkflowSessionContextReading; testIDPrefix: string }>): React.ReactElement {
    return <View testID={`${prefix}-session-context`}>
        {goal === null ? null : <SectionContentRow showDivider={false}><LabelledWords label={t('session.workState.goal.title')} words={goal} /></SectionContentRow>}
        {turns.map((turn, index) => <SectionContentRow key={index} showDivider={index < turns.length - 1}><MarkdownView markdown={turn} /></SectionContentRow>)}
        {note === null ? null : <SectionContentRow showDivider={false}><Text style={styles.secondary}>{note}</Text></SectionContentRow>}
    </View>;
}

/**
 * Both the bounded reading and full inspection render the same exact value with the established viewers;
 * a settled or stopped attempt's detail reads its answer through the same rows (DESIGN-16 D5).
 */
const workflowResultRowKey = (row: Readonly<{ key: string }>) => row.key;
const EMPTY_WORKFLOW_TECHNICAL_LINES: readonly TechnicalDetailsLine[] = Object.freeze([]);

/** The rows a structured value reads as, each at its own height in the page or sheet that scrolls it. */
export function WorkflowResultRows({ rows, technical, testIDPrefix: prefix, scrollProps }: Readonly<{ rows: readonly WorkflowResultReadingRow[]; technical?: React.ReactElement | null }>
    & Pick<ReviewValueProps, 'testIDPrefix' | 'scrollProps'>): React.ReactElement {
    const renderResultRow = React.useCallback(
        ({ item: { href, key, label, text } }: Readonly<{ item: WorkflowResultReadingRow }>) => (
            <Item key={key} title={label} showChevron={false} accessoryLayout="stacked"
                rightElement={href
                    ? <TextLinkButton label={text} presentation="inline" testID={`${prefix}-value-${key}`}
                        onPress={() => { void requestOpenExternalUrl(href); }} />
                    : <Text selectable variant="reading" style={styles.primary} testID={`${prefix}-value-${key}`}>{text}</Text>} />
        ),
        [prefix],
    );
    return <VirtualizedList data={rows} keyExtractor={workflowResultRowKey} {...scrollProps}
        {...(technical ? { ListFooterComponent: technical } : {})}
        renderItem={renderResultRow} />;
}

export function WorkflowReviewValue({ value, contract, blockKind, definition, testIDPrefix: prefix, scrollProps }: ReviewValueProps): React.ReactElement {
    // A step's authored input reads as the words it was given, never as its wire envelope (DESIGN-17 R1).
    const authored = React.useMemo(
        () => (contract === undefined ? WorkflowAuthoredInputV1Schema.safeParse(value) : null),
        [contract, value],
    );
    const plan = React.useMemo(
        () => (!authored?.success && contract?.kind === 'json' ? readWorkflowPlanResult(value) : null),
        [authored, contract, value],
    );
    const answerRounds = React.useMemo(
        () => (contract === undefined && !authored?.success ? readWorkflowAnswerRounds(value) : null),
        [authored, contract, value],
    );
    const sessionContext = React.useMemo(() => (contract === undefined ? readWorkflowSessionContext(value) : null), [contract, value]);
    const isPlainMarkdown = !authored?.success && !plan && typeof value === 'string' && (contract === undefined || contract.kind === 'text');
    const titles = React.useMemo(
        () => (contract?.kind === 'json'
            ? Object.fromEntries(Object.entries(contract.schema.properties ?? {}).map(([name, schema]) => [name, schema.title]))
            : undefined),
        [contract],
    );
    // A structured result reads as label/value rows (lab run-A_completed): fields by their human names, a list
    // one row per item. Raw serialization is only ever behind Copy. Values carry the reading role so they grow
    // with the text size beside their labels; an inherited size does not scale on web.
    const rows = React.useMemo(
        () => (authored?.success || plan || answerRounds || isPlainMarkdown ? null : readWorkflowResultRows(value, titles, blockKind)),
        [authored, blockKind, isPlainMarkdown, plan, answerRounds, titles, value],
    );
    // A producer's nested records (ids, hashes, timestamps) wait behind Technical details, one exact value per line,
    // never joined into the page as one paragraph (DESIGN-REVIEW-DEPLOY-2 Move receipt).
    const technicalLines = React.useMemo(
        () => (rows ? readWorkflowResultTechnicalLines(value, titles) : EMPTY_WORKFLOW_TECHNICAL_LINES),
        [rows, titles, value],
    );
    const technical = React.useMemo(
        () => (technicalLines.length === 0 ? null : (
            <TechnicalDetailsDisclosure testID={`${prefix}-technical`} title={t('workflows.run.technicalDetails')} lines={technicalLines} />
        )),
        [prefix, technicalLines],
    );

    const reading = (content: React.ReactElement) => scrollProps
        ? <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" {...scrollProps}>{content}</ScrollView> : content;
    if (authored?.success) {
        return reading(<WorkflowAuthoredInputReading authored={authored.data} definition={definition} testIDPrefix={prefix} />);
    }
    if (sessionContext !== null && !isEmptyWorkflowSessionContext(sessionContext)) {
        return reading(<WorkflowSessionContextValue context={sessionContext} testIDPrefix={prefix} />);
    }
    if (plan) return reading(<SectionContentRow><MarkdownView testID={`${prefix}-plan-document`} markdown={plan.document} /></SectionContentRow>);
    if (answerRounds) return reading(<WorkflowAnswerRounds rounds={answerRounds} testIDPrefix={prefix} />);
    // A plain answer is the agent's Markdown: it reads here as it reads in the conversation below it.
    if (isPlainMarkdown) {
        return reading(<SectionContentRow><MarkdownView testID={`${prefix}-value`} markdown={value} /></SectionContentRow>);
    }
    // Rows sit at their own height in the page or sheet that scrolls them (lab run-A_completed); only a caller
    // that bounds the reading (the review card's pane, with its edge fades) passes a viewport style.
    if (rows && rows.length === 0 && technical !== null) return technical;
    return rows ? <WorkflowResultRows rows={rows} technical={technical} testIDPrefix={prefix} scrollProps={scrollProps} />
        // Without rows (a scalar, an empty list or page) it reads as its one line: an empty list says "None".
        : reading(<SectionContentRow><Text selectable variant="reading" style={styles.primary} testID={`${prefix}-value`}>{readWorkflowValueText(value)}</Text></SectionContentRow>);
}

function WorkflowReviewFullValue(props: ReviewValueProps): React.ReactElement {
    return <View testID={`${props.testIDPrefix}-value`}><ListPresentationProvider value="page"><ItemGroup>
        <WorkflowReviewValue {...props} />
        <Item testID={`${props.testIDPrefix}-copy`} title={t('common.copy')} copy={serializeWorkflowReviewValue(props.value, props.contract)} showChevron={false} />
    </ItemGroup></ListPresentationProvider></View>;
}

/** Exact-result presentation. The caller owns drafts, Actions, authority and Plan admission. */
export function WorkflowReviewCard(props: WorkflowReviewCardProps): React.ReactElement {
    const paneHeaderScroll = usePaneHeaderScrollSink();
    const prefix = props.testIDPrefix ?? 'workflow-review';
    const { theme } = useUnistyles();
    // Reading a publication does not silently swap the value under the person's next decision.
    const [localReading, setLocalReading] = React.useState<WorkflowReviewReading>(() => ({ value: props.progress.result, revision: props.contentRevision }));
    const reading = props.reading ?? localReading;
    const setReading = props.onChangeReading ?? setLocalReading;
    const [openField, setOpenField] = React.useState<string | null>(null);
    const [fullValue, setFullValue] = React.useState<ReviewValueProps | null>(null);
    const [cardHeight, setCardHeight] = React.useState(0);
    const [footerHeight, setFooterHeight] = React.useState(0);
    const onCardLayout = React.useCallback((event: LayoutChangeEvent) => {
        const next = Math.round(event.nativeEvent.layout.height);
        setCardHeight((current) => (current === next ? current : next));
    }, []);
    const onFooterLayout = React.useCallback((event: LayoutChangeEvent) => {
        const next = Math.round(event.nativeEvent.layout.height);
        setFooterHeight((current) => (current === next ? current : next));
    }, []);
    const writeClipboard = useClipboardWrite();
    const closeFullValue = React.useCallback(() => setFullValue(null), []);
    const fullPlan = fullValue?.contract?.kind === 'json' ? readWorkflowPlanResult(fullValue.value) : null;
    useWorkflowCardModal({ open: fullValue !== null, component: WorkflowReviewFullValue, props: fullValue,
        title: t(fullPlan ? 'workflows.review.planTitle' : 'workflows.review.title'),
        testID: `${prefix}-full`, onRequestClose: closeFullValue });
    const previewFades = useScrollEdgeFades({ enabledEdges: { top: true, bottom: true } });
    const supplied = props.draft !== undefined;
    /**
     * Untouched fields never speak (07 §3 "One validity readout"): a field says
     * what is wrong only after the person changed it. A draft that already
     * exists when the card mounts was written by the person, so it speaks.
     */
    const [touched, setTouched] = React.useState<ReadonlySet<string>>(() => new Set());
    const [draftAtMount] = React.useState(supplied);
    const isTouched = (name: string) => draftAtMount || touched.has(name);
    const touch = (name: string) => setTouched((current) => current.has(name) ? current : new Set([...current, name]));
    // An unchanged read can use the live token; human edits never silently rebase.
    const unchangedRead = !supplied && sameStrictJsonValue(reading.value, props.progress.result);
    const revision = props.draft?.contentRevision ?? (unchangedRead ? props.contentRevision : reading.revision);
    const shown = props.draft ? decodeWorkflowReviewDraft(props.draft.text, props.contract) : reading.value;
    const reportText = readWorkflowReturnedResultTextV1(shown);
    const settledReport = props.lifecycle === 'completed' && !supplied && typeof shown !== 'string' && reportText !== null;
    const validation = shown === undefined || settledReport ? null : decodeExecutionRunResultObservation({ encoding: 'typed', value: shown }, props.contract);
    const valid = settledReport || validation?.ok === true;
    const wait = props.waitForYou ? projectWorkflowWaitV1({ index: { id: props.invocationId ?? props.progress.invocationPath.blockId,
        lifecycle: props.lifecycle ?? 'waiting_for_review', contentRevision: props.contentRevision }, progress: props.progress }) : null;
    const waitEndsAt = props.waitForYou ? props.progress.wait?.waitEndsAt : undefined;
    const waitBody = waitEndsAt === undefined
        ? props.waitIdentity?.waitingLabel ?? (props.readOnly ? undefined : t('workflows.review.waitBody'))
        : props.machineReachable === false ? t('workflows.review.waitBodyUntilOffline', { time: formatWorkflowWaitTime(waitEndsAt),
            machine: props.machineName ?? t('workflows.run.technical.machine') })
            : t('workflows.review.waitBodyUntil', { time: formatWorkflowWaitTime(waitEndsAt) });
    const hasChoices = wait !== null && wait.choices.length > 0;
    const projection = projectWorkflowResultFields(props.contract);
    const emptyWaitFields = props.waitForYou && projection.kind === 'fields' && projection.fields.length === 0;
    const emptyClosedAnswer = emptyWaitFields && projection.closed && !hasChoices;
    const selectedChoice = hasChoices ? wait.choices.find(({ id }) => id === shown) : undefined;
    const note = props.draft?.note ?? '';
    const noValueNeeded = props.waitForYou && props.contract === undefined && !hasChoices;
    const canUse = hasChoices ? selectedChoice !== undefined && (!selectedChoice.requireNote || note.trim().length > 0)
        && (props.contract === undefined || valid) : valid || noValueNeeded || emptyClosedAnswer;
    const blocked = props.pending === true || props.readOnly === true || props.disabled === true || props.generation !== undefined;
    const stopDisabled = props.pending === true || props.readOnly === true || props.disabled === true;
    const waitStop = props.waitForYou && props.waitIdentity?.onStop !== undefined;
    const generatePrimary = !props.waitForYou && !valid && props.draft === undefined && props.canGenerate !== false;
    const readiness = classifyWorkflowHoldV1({ lifecycle: props.lifecycle ?? 'waiting_for_review',
        isCurrent: props.isCurrent ?? true, progress: props.progress });
    const held = readiness !== 'resolved';
    const fields = projection.kind === 'fields' && props.contract?.kind === 'json' && !(emptyWaitFields && !projection.closed)
        ? props.contract.schema.properties ?? {} : null;
    // A hold that asks for one value speaks of one (DESIGN-17 R10); a decision or plain value is one too.
    const singleField = fields === null || Object.keys(fields).length === 1;
    // A step's files stand in its text with the ids later steps read them by. A person reads names; Edit keeps the text.
    const readingContract = reportText !== null && typeof shown !== 'string' ? undefined : props.contract;
    const readableValue = reportText === null ? shown : readReturnedLines(reportText);
    const editing = !emptyClosedAnswer && (supplied || (props.waitForYou && !noValueNeeded && held && !props.readOnly));
    const namedFiles = !editing && !props.waitForYou && reportText !== null && namesReturnedFile(reportText) ? reportText : null;
    const changed = props.contentRevision !== revision;
    // Opening Edit is not an edit: provenance speaks only once the draft differs from what it was seeded with.
    const draftEdited = props.draft !== undefined && (shown === undefined || !sameStrictJsonValue(shown, reading.value));
    const plan = !props.waitForYou && readingContract?.kind === 'json' && shown !== undefined ? readWorkflowPlanResult(shown) : null;
    const planValue = plan !== null && valid ? shown : undefined;
    const issues = validation && !validation.ok ? validation.issues ?? [] : [];
    // A held result whose source is known is headed by that source (lab 1105 R1); without one it reads under the
    // settled result's own header, its Copy beside "Result", so there is one result anatomy (FIN-DESIGN-ACCEPT-4 B).
    const sourceHeadsValue = held && !props.waitForYou && !editing && Boolean(props.resultSourceLabel);
    const title = props.waitForYou ? props.waitIdentity ? props.waitIdentity.title : t('workflows.review.waitTitle') : editing ? t('workflows.review.editsTitle')
        : plan ? t('workflows.review.planTitle') : !valid ? t('workflows.review.noValue') : sourceHeadsValue ? undefined : t('workflows.review.title');
    const updateText = (text: string, rawTextValues?: Readonly<Record<string, string>>) => {
        if (props.draft?.text === text && rawTextValues === props.draft?.rawTextValues) return;
        props.onChangeDraft({ text, contentRevision: revision, editedAt: Date.now(), ...(rawTextValues ? { rawTextValues } : {}) });
    };
    const showNewer = () => {
        if (props.pending === true) return;
        setReading({ value: props.progress.result, revision: props.contentRevision });
        if (supplied) props.onChangeDraft(undefined);
    };
    const use = async () => {
        if (blocked || !held || !canUse) return;
        await props.onComplete({ mode: 'use_result', expectedContentRevision: revision,
            ...(selectedChoice ? { value: selectedChoice.id, ...(note.trim() ? { note: note.trim() } : {}) }
                : emptyClosedAnswer ? { value: {} }
                : supplied && shown !== undefined && !noValueNeeded ? { value: shown } : {}) });
    };
    /** A pressed choice is the answer. One that wants a note first is only chosen, which opens its note. */
    const answerWith = async (value: string, requireNote?: boolean) => {
        if (blocked || !held) return;
        if (value !== shown) { touch(VALUE_FIELD); updateText(serializeWorkflowReviewValue(value, props.contract)); }
        if (!requireNote) await props.onComplete({ mode: 'use_result', expectedContentRevision: revision, value });
    };
    const withdraw = async () => {
        if (blocked || !held || !props.waitForYou) return;
        await props.onComplete({ mode: 'withdraw', expectedContentRevision: revision });
    };
    const generate = async () => {
        if (blocked || !held || props.waitForYou || props.canGenerate === false) return;
        await props.onComplete({ mode: 'generate', expectedContentRevision: revision });
    };
    const seedEdit = () => { if (!blocked) updateText(serializeWorkflowReviewValue(reading.value, props.contract)); };
    const valueObject = objectValue(shown) ?? {};
    const definitions = projection.kind !== 'fields' ? [] : projection.fields.map((field) => ({ name: field.name,
        valueType: field.type === 'list' ? 'json' as const : field.type === 'text' || field.type === 'choice' ? 'string' as const : field.type,
        required: field.required,
        ...(field.description ? { description: field.description } : {}) }));
    const projected = projectWorkflowRunInputFields({ inputs: definitions, values: valueObject });
    const changeField = (name: string, value: JsonValue | undefined, rawText?: string) => {
        if (blocked) return;
        touch(name);
        const next = { ...valueObject };
        if (value === undefined) delete next[name]; else next[name] = value;
        const rawTextValues = { ...props.draft?.rawTextValues };
        if (rawText === undefined) delete rawTextValues[name]; else rawTextValues[name] = rawText;
        updateText(JSON.stringify(next, null, 2), rawTextValues);
    };
    // The result contract supplies choices; structured decisions retain their full JSON/reason editor.
    const decisionChoices = props.contract?.kind === 'decision' && (shown === undefined || typeof shown === 'string')
        ? props.contract.decisions : null;
    const selectDecision = (value: string) => { if (!blocked) { touch(VALUE_FIELD); updateText(JSON.stringify(value)); } };
    const fieldForm = decisionChoices === null && fields !== null && (shown === undefined || objectValue(shown) !== null);
    const fieldErrorOf = (field: (typeof projected)[number]): string | null => {
        if (!isTouched(field.definition.name)) return null;
        const pointer = `/${field.definition.name.replace(/~/g, '~0').replace(/\//g, '~1')}`;
        if (field.blocking) return t(`workflows.issue.${field.errorCode ?? 'invalid_input'}`);
        return issues.some((issue) => issue.pointer === pointer) ? t('workflows.issue.invalid_input') : null;
    };
    const valueError = !fieldForm && isTouched(VALUE_FIELD) && !valid
        ? t(shown === undefined || shown === '' ? 'workflows.issue.missing_required_input' : 'workflows.issue.invalid_input') : null;
    // One message per state: the field names its own problem; the primary says only why it is blocked.
    const hasFieldError = fieldForm ? projected.some((field) => fieldErrorOf(field) !== null) : valueError !== null;
    const validationReadout = editing && !valid && !noValueNeeded && !hasChoices
        ? hasFieldError ? t('workflows.review.invalid') : props.waitForYou ? t(singleField ? 'workflows.review.enterValue' : 'workflows.review.enterValues') : null
        : null;
    const decisionEditor = decisionChoices === null ? null : decisionChoices.length >= 2 && decisionChoices.length <= 4
        ? <SegmentedChoiceItem title={t('workflows.input.result')} subtitle={valueError ?? undefined} disabled={blocked}
            value={typeof shown === 'string' ? shown : ''} testIDPrefix={`${prefix}-decision`}
            options={decisionChoices.map((value) => ({ id: value, label: value }))} onChange={selectDecision} />
        : <DropdownMenu testID={`${prefix}-decision`} open={openField === 'decision'}
            onOpenChange={(open) => { if (!blocked) setOpenField(open ? 'decision' : null); }}
            itemTrigger={{ title: t('workflows.input.result'), subtitle: valueError ?? undefined, itemProps: { disabled: blocked } }}
            items={decisionChoices.map((value) => ({ id: value, title: value }))}
            selectedId={typeof shown === 'string' ? shown : null} onSelect={selectDecision} />;
    // The label says what happens, so the choice needs no paragraph; its accessible hint keeps the detail.
    const quietActions = !props.readOnly && props.canEditResult !== false && held && !props.waitForYou && !props.generation ? <View testID={`${prefix}-quiet-actions`} style={styles.quietActions}>
        {editing ? null : <RoundButton testID={`${prefix}-edit`} size="small" display="inverted"
            title={t('common.edit')} accessibilityLabel={t('workflows.review.editResult')} disabled={blocked} onPress={seedEdit} />}
        {!editing && props.previousAttemptResult !== undefined ? <RoundButton testID={`${prefix}-previous-attempt`} size="small" display="inverted"
            title={t('workflows.review.previousAttempt')} disabled={blocked}
            onPress={() => {
                if (!blocked) updateText(serializeWorkflowReviewValue(props.previousAttemptResult, props.contract));
            }} /> : null}
        {editing ? <RoundButton testID={`${prefix}-cancel`} size="small" display="inverted"
            title={t('common.cancel')} disabled={blocked} onPress={() => { if (!blocked) props.onChangeDraft(undefined); }} /> : null}
        {props.onDiscuss ? <RoundButton testID={`${prefix}-discuss`} size="small" display="inverted"
            title={t('workflows.review.discuss')} accessibilityHint={t('workflows.review.discussBody')}
            disabled={props.pending} onPress={props.onDiscuss} /> : null}
    </View> : null;
    // Generate commits and continues without asking again: unlike the quiet words it states its consequence (lab H1).
    const generateRow = !props.readOnly && held && !editing && !props.waitForYou && !props.generation && props.canGenerate !== false && !generatePrimary
        ? <Item title={t('workflows.review.generate')} subtitle={props.parentPaused ? t('workflows.review.startsResume') : t('workflows.review.generateBody')}
            // Its button moves under the words on a narrow row, as the plan rows' do, rather than squeeze them a letter per line.
            showChevron={false} accessoryLayout="adaptive" rightElement={<RoundButton testID={`${prefix}-generate`} size="small" display="secondary"
                title={t('workflows.review.generateShort')} accessibilityLabel={t('workflows.review.generate')}
                disabled={blocked} onPress={generate} />} /> : null;
    const useTitle = generatePrimary ? t('workflows.review.generate') : hasChoices ? t('tools.askUserQuestion.submit') : props.waitForYou ? props.waitIdentity?.primaryLabel
        ?? (noValueNeeded ? t('workflows.review.continue') : t(singleField ? 'workflows.review.useValue' : 'workflows.review.useValues'))
        : plan ? t('workflows.review.usePlan') : t('workflows.review.useResult');
    const stopWait = async () => { if (!stopDisabled) await props.waitIdentity?.onStop?.(); };
    const primaryAction = props.generation && !props.readOnly ? <View testID={`${prefix}-primary`} style={styles.decision}>
        {props.generation.onStop ? <RoundButton testID={`${prefix}-stop-generation`} size="normal" display="secondary"
            title={t('common.stop')} disabled={stopDisabled} loading={props.pending}
            onPress={async () => { if (!stopDisabled) await props.generation?.onStop?.(); }} /> : null}
    </View> : held && !props.readOnly ? <View testID={`${prefix}-primary`} style={styles.decision}>
        {/* A Wait's two decisions sit side by side, the lab's Approve beside Deny (U8 R4 A2): go on, or stop the run. */}
        <View style={waitStop ? styles.decisionPair : null}>
            <RoundButton testID={`${prefix}-${generatePrimary ? 'generate' : 'use'}`} size="normal"
                // Pending is busy, not unavailable: the primary keeps its look with the spinner in it.
                disabled={props.pending !== true && (blocked || (!generatePrimary && !canUse))} loading={props.pending} titleNumberOfLines="complete"
                title={useTitle}
                onPress={generatePrimary ? generate : use}
                {...(waitStop ? { style: styles.decisionPairPrimary } : {})} />
            {waitStop ? <RoundButton testID={`${prefix}-stop-wait`} size="normal" display="secondary" title={props.waitIdentity?.stopLabel ?? t('common.stop')}
                disabled={stopDisabled} onPress={stopWait} /> : null}
        </View>
            {validationReadout ? <Text testID={`${prefix}-validation`} style={[hasFieldError ? styles.error : styles.secondary, styles.footnote]}
                accessibilityRole={hasFieldError ? 'alert' : undefined}>{validationReadout}</Text> : null}
            {props.waitForYou && props.waitIdentity?.consequence ? <Text style={[styles.secondary, styles.footnote]}>{props.waitIdentity.consequence}</Text>
                : !noValueNeeded ? <Text style={[styles.secondary, styles.footnote]}>{generatePrimary ? props.parentPaused ? t('workflows.review.startsResume')
                : t('workflows.review.generateBody') : plan ? t('workflows.review.usePlanBody') : t(namedFiles === null ? 'workflows.review.useBody' : 'workflows.review.useFilesBody')}</Text> : null}
            {props.waitForYou && props.waitIdentity?.allowWithdraw !== false ? <View style={styles.quietActions}>
                <RoundButton testID={`${prefix}-wait-withdraw`} size="small" display="inverted" title={t('workflows.review.withdrawWait')}
                    disabled={blocked} onPress={withdraw} />
            </View> : null}
            {quietActions}
            {generateRow ? <ListPresentationProvider value="page" pageInsets="contained">{generateRow}</ListPresentationProvider> : null}
            {waitStop && props.waitIdentity?.stopConsequence
                ? <Text style={[styles.secondary, styles.footnote]}>{props.waitIdentity.stopConsequence}</Text> : null}
    </View> : null;
    // The state line says it needs the person; the sheet stays neutral so the result reads as content
    // (lab round 1105 R1). Copy and the full reading sit on the value's own line.
    const headerActions = shown === undefined || editing ? null : <View style={styles.headerActions}>
        <IconButton testID={`${prefix}-copy`} variant="plain" iconName="copy" accessibilityLabel={t('common.copy')} tooltip={t('common.copy')}
            onPress={() => { void writeClipboard(serializeWorkflowReviewValue(readableValue, readingContract)); }} />
        {/* A sheet reads the whole value already (its header offers the step itself): no second expand glyph there. */}
        {props.fillHeight === true ? null : <IconButton testID={`${prefix}-show-full`} variant="plain" iconName="arrows-out"
            accessibilityLabel={t(plan ? 'workflows.review.showFullPlan' : 'workflows.review.showFullResult')}
            tooltip={t(plan ? 'workflows.review.showFullPlan' : 'workflows.review.showFullResult')}
            onPress={() => setFullValue({ value: readableValue!, blockKind: props.progress.blockKind, contract: readingContract, testIDPrefix: `${prefix}-full` })} />}
    </View>;
    const heldReading = held && !props.waitForYou && !editing;
    const stateLine = heldReading ? <View testID={`${prefix}-state`} style={styles.stateLine}>
        <Icon name="hand" size={ICON_SIZE.sm} color={theme.colors.state.warning.foreground} />
        <Text variant="body" emphasis="semiBold" style={styles.stateWord}>{describeWorkflowInvocationLifecycle('waiting_for_review').label}</Text>
        <Text variant="body" style={styles.secondary}>{t('workflows.review.heldConsequence')}</Text>
    </View> : null;
    // The value's own head row (lab 1105 R1): where it came from, with Copy and Expand, inside the sheet it heads.
    const valueHead = sourceHeadsValue ? <SectionContentRow testID={`${prefix}-value-head`}>
        <View style={styles.valueHead}>
            <Text testID={`${prefix}-source`} variant="meta" numberOfLines={1} style={styles.valueSource}>{props.resultSourceLabel}</Text>
            {headerActions}
        </View>
    </SectionContentRow> : null;
    const fieldEditors = editing && !noValueNeeded && fields && fieldForm ? projected.map((field) => {
                const schema = fields[field.definition.name]!;
                const label = schema.title || workflowInputTitle(field.definition);
                const id = `${prefix}-field-${field.definition.name}`;
                const fieldError = fieldErrorOf(field);
                const contractField = projection.kind === 'fields' ? projection.fields.find(entry => entry.name === field.definition.name) : undefined;
                const listValue = valueObject[field.definition.name];
                if (contractField?.itemType === 'text' && (listValue === undefined
                    || (Array.isArray(listValue) && listValue.every((value): value is string => typeof value === 'string')))) {
                    return <Item key={field.definition.name} title={label} subtitle={fieldError ?? schema.description} showChevron={false}
                        accessoryLayout="stacked" rightElement={<StringListField testID={id}
                            values={listValue ?? []}
                            onChange={values => changeField(field.definition.name, values)}
                            itemLabel={position => `${label} ${position}`}
                            addLabel={t('common.add')}
                            removeLabel={position => `${t('common.remove')} · ${label} ${position}`}
                            disabled={blocked}
                            reorder={{
                                upLabel: t('workflows.editor.moveUp'),
                                downLabel: t('workflows.editor.moveDown'),
                                positionLabel: (position, total) => t('workflows.run.stepIo.position', { position, total }),
                            }} />} />;
                }
                if (field.definition.valueType === 'boolean') return <SegmentedChoiceItem key={field.definition.name}
                    title={label} subtitle={fieldError ?? schema.description} disabled={blocked}
                    value={typeof field.value === 'boolean' ? String(field.value) : 'unset'} testIDPrefix={id}
                    options={[{ id: 'true', label: t('common.yes') }, { id: 'false', label: t('common.no') },
                        ...(field.definition.required ? [] : [{ id: 'unset', label: t('workflows.start.optional') }])]}
                    onChange={(value) => changeField(field.definition.name, value === 'unset' ? undefined : value === 'true')} />;
                if (schema.enum && schema.enum.every((value) => typeof value === 'string')) {
                    const choices = schema.enum.filter((value): value is string => typeof value === 'string');
                    if (resolveHappierChoiceControl({ kind: 'select', value: field.value, multiple: false }, choices.map((value) => ({ label: value }))) === 'segmented') return <SegmentedChoiceItem key={field.definition.name}
                        title={label} subtitle={fieldError ?? schema.description} disabled={blocked}
                        value={typeof field.value === 'string' ? field.value : ''} testIDPrefix={id}
                        options={choices.map((value) => ({ id: value, label: value }))}
                        onChange={(value) => changeField(field.definition.name, value)} />;
                    return <DropdownMenu key={field.definition.name} testID={id}
                        open={openField === field.definition.name} onOpenChange={(open) => {
                            if (!blocked) setOpenField(open ? field.definition.name : null);
                        }}
                        itemTrigger={{ title: label, subtitle: fieldError ?? schema.description, itemProps: { disabled: blocked } }}
                        items={choices.map((value) => ({ id: value, title: value }))}
                        selectedId={typeof field.value === 'string' ? field.value : null}
                        onSelect={(value) => { if (!blocked) changeField(field.definition.name, value); }} />;
                }
                return <Item key={field.definition.name} title={label} subtitle={schema.description} showChevron={false}
                    accessoryLayout="stacked" rightElement={<FieldTextInput testID={id}
                        value={props.draft?.rawTextValues?.[field.definition.name] ?? formatWorkflowInputValue(valueObject[field.definition.name])}
                        accessibilityLabel={label} error={fieldError} editable={!blocked}
                        // Sized to its content: a one-line value is one line; only long text asks for room.
                        multiline={field.definition.valueType === 'json' || (field.definition.valueType === 'string' && isLongTextField(schema, valueObject[field.definition.name]))}
                        monospace={field.definition.valueType === 'json'}
                        growWithText
                        keyboardType={field.definition.valueType === 'number' ? 'numeric' : undefined}
                        onChangeText={(text) => {
                            const parsed = parseWorkflowInputTextDraft(field.definition, text);
                            changeField(field.definition.name, parsed.invalid ? text : field.definition.valueType === 'string' ? text : parsed.value, text);
                        }} />} />;
            }) : null;
    const valueEditor = <FieldTextInput testID={`${prefix}-editor`} value={props.draft?.text ?? serializeWorkflowReviewValue(reading.value, props.contract)}
                    onChangeText={(text) => { if (!blocked) { touch(VALUE_FIELD); updateText(text); } }} accessibilityLabel={t('workflows.input.result')}
                    error={valueError} editable={!blocked} multiline growWithText monospace={props.contract !== undefined && props.contract.kind !== 'text'} />;
    const waitCard = (shownWait: NonNullable<typeof wait>, choiceButtons?: React.ReactElement) => (
        <WorkflowWaitPresentation wait={shownWait} choiceButtons={choiceButtons} serverId={props.serverId} testIDPrefix={`${prefix}-wait`} note={note} disabled={blocked}
                    selectedId={selectedChoice?.id} onOpenResource={props.onOpenWaitResource}
                    onSelect={held && !props.readOnly ? (id) => {
                        if (!blocked && id !== selectedChoice?.id) updateText(serializeWorkflowReviewValue(id, props.contract));
                    } : undefined}
                    onNoteChange={(value) => {
                        if (!blocked && props.draft) props.onChangeDraft({ ...props.draft, note: value, editedAt: Date.now() });
                    }}
                    settlementLabel={shownWait.settlement ? [shownWait.settlement.kind === 'withdrawn' ? t('workflows.review.withdrawnWait')
                        : props.resultSourceLabel ?? t('tools.askUserQuestion.answered'), shownWait.settlement.finishedAt
                            ? formatAsOfTime(Date.parse(shownWait.settlement.finishedAt)) : null].filter(Boolean).join(' · ') : undefined} />
    );
    const newerNotice = <>
                <Text accessibilityLiveRegion="polite" style={styles.primary}>{t('workflows.review.newer')}</Text>
                <View style={styles.actions}>{supplied ? <>
                    <RoundButton testID={`${prefix}-keep-edits`} title={t('workflows.review.keepMyEdits')} size="small"
                        display="secondary" disabled={props.pending === true} onPress={() => {
                            // Keep explicitly acknowledges this publication without replacing the person's bytes.
                            if (props.pending !== true && props.draft) props.onChangeDraft({ ...props.draft, contentRevision: props.contentRevision });
                        }} />
                    <RoundButton testID={`${prefix}-use-newer`} title={t('workflows.review.useNewer')} size="small"
                        display="inverted" disabled={props.pending === true} onPress={showNewer} />
                </> : <RoundButton testID={`${prefix}-show-newer`} title={t('workflows.review.showNewer')} size="small"
                    display="secondary" disabled={props.pending === true} onPress={showNewer} />}</View>
    </>;
    const problemText = props.problem ? <Text testID={`${prefix}-action-error`} style={styles.error}
        {...resolveHappierStateAnnouncement(props.problem.accessibilitySemantics)}>{props.problem.message}</Text> : null;
    const alongside = props.waitIdentity?.alongside && held ? <Text testID={`${prefix}-alongside`} style={styles.secondary}>{props.waitIdentity.alongside}</Text> : null;
    if (props.presentation === 'card') {
        const offered = wait?.choices ?? [];
        // Choices that explain themselves or carry pictures are compared in their list; plain ones are the buttons.
        const compared = offered.some(({ description, picture }) => description || picture);
        const answers = hasChoices ? compared ? [] : offered : (decisionChoices ?? []).map((value) => ({ id: value, label: value, requireNote: undefined }));
        const notedChoice = !compared && !props.readOnly && selectedChoice?.requireNote ? selectedChoice : undefined;
        const answerButtons = answers.length === 0 || notedChoice ? <></> : <View testID={`${prefix}-answers`} role="group"
            accessibilityLabel={props.waitIdentity?.prompt ? stripMarkdown(props.waitIdentity.prompt) : undefined} style={styles.cardActions}>
            {answers.map(({ id, label, requireNote }, index) => <RoundButton key={id} testID={`${prefix}-wait-choice-${id}`} size="small"
                display={index === 0 && !props.readOnly ? 'default' : 'secondary'} title={label} titleNumberOfLines="complete"
                loading={props.pending === true && shown === id} disabled={blocked && !(props.pending === true && shown === id)}
                onPress={() => answerWith(id, requireNote)} />)}
        </View>;
        const readsValue = !hasChoices && !editing && shown !== undefined;
        return <View testID={prefix} style={styles.card}>
            {props.waitIdentity?.prompt ? <MarkdownView testID={`${prefix}-wait-prompt`} markdown={props.waitIdentity.prompt} textStyle={styles.cardPrompt} /> : null}
            {alongside}
            {waitEndsAt === undefined ? null : <Text style={styles.cardPrompt}>{waitBody}</Text>}
            {readsValue ? <View>
                <View testID={`${prefix}-preview`} style={styles.cardValue}><ListPresentationProvider value="page" pageInsets="contained"><ItemGroup header="none" constrainToContentWidth={false}>
                    <WorkflowReviewValue value={readableValue!} blockKind={props.progress.blockKind} contract={readingContract} testIDPrefix={prefix} />
                </ItemGroup></ListPresentationProvider></View>
                {headerActions}
            </View> : null}
            {/* What kind of answer it is stands on the step's own line above; the question and its answers follow (lab `edge-waiting`). */}
            {wait && (wait.links.length > 0 || hasChoices) ? waitCard({ ...wait, waitKind: undefined }, compared ? undefined : answerButtons) : hasChoices ? null : answerButtons}
            {changed ? <View testID={`${prefix}-newer`} style={styles.cardNewer}>{newerNotice}</View> : null}
            {hasChoices || decisionChoices || !editing || noValueNeeded ? null : fieldEditors
                ? <ListPresentationProvider value="page" pageInsets="contained"><ItemGroup header="none" constrainToContentWidth={false}>{fieldEditors}</ItemGroup></ListPresentationProvider>
                : valueEditor}
            {problemText}
            {props.readOnly || !held || (answers.length > 0 && !notedChoice) ? null : <View testID={`${prefix}-primary`} style={styles.cardActions}>
                <RoundButton testID={`${prefix}-use`} size="small" title={notedChoice?.label ?? useTitle} titleNumberOfLines="complete"
                    disabled={props.pending !== true && (blocked || !canUse)} loading={props.pending} onPress={use} />
                {notedChoice ? <RoundButton testID={`${prefix}-cancel`} size="small" display="secondary" title={t('common.cancel')}
                    disabled={blocked} onPress={() => { if (!blocked) props.onChangeDraft(undefined); }} />
                    : waitStop && !hasChoices ? <RoundButton testID={`${prefix}-stop-wait`} size="small" display="secondary"
                        title={props.waitIdentity?.stopLabel ?? t('common.stop')} disabled={stopDisabled} onPress={stopWait} /> : null}
            </View>}
        </View>;
    }
    // Contained: the sheet shares its edges with the state line and the decision above and below it.
    const body = <ListPresentationProvider value="page" pageInsets="contained">{stateLine}<ItemGroup constrainToContentWidth={false} {...(title === undefined ? { header: 'none' as const } : { title })}
            {...(sourceHeadsValue ? {} : { action: headerActions })} description={props.waitForYou
            ? props.waitIdentity ? props.waitIdentity.title === undefined ? undefined
                : props.waitIdentity.waitingLabel ?? [props.waitIdentity.subtitle, t('workflows.review.waitTitle')].filter(Boolean).join(' · ') : waitBody
            : editing ? t('workflows.review.editsBody') : undefined}>
            {valueHead}
            {props.waitForYou && props.waitIdentity ? <SectionContentRow>
                {/* The card's head, as the lab's hold header reads: what is asked first, then what waiting means. */}
                <View style={styles.head}>
                    {props.waitIdentity.prompt ? <MarkdownView testID={`${prefix}-wait-prompt`} markdown={props.waitIdentity.prompt} textStyle={styles.prompt} /> : null}
                    {alongside}
                    {waitBody !== undefined && !wait?.settlement
                        && (waitEndsAt !== undefined || !props.waitIdentity.waitingLabel || props.waitIdentity.title === undefined)
                        ? <Text style={styles.secondary}>{waitBody}</Text> : null}
                </View>
            </SectionContentRow> : null}
            {props.waitForYou && props.waitIdentity?.previousResult
                ? <WorkflowReviewValue {...props.waitIdentity.previousResult} testIDPrefix={`${prefix}-previous-result`} /> : null}
            {wait && (wait.waitKind || wait.links.length > 0 || hasChoices || wait.settlement) ? <SectionContentRow>
                {waitCard(wait)}
            </SectionContentRow> : null}
            {changed ? <SectionContentRow testID={`${prefix}-newer`}>
                {newerNotice}
            </SectionContentRow> : null}
            {props.generation ? <SectionContentRow testID={`${prefix}-generation-running`}>
                <Text accessibilityLiveRegion="polite" style={styles.primary}>{t('workflows.review.generatingAttempt', { attempt: props.generation.attempt })}</Text>
            </SectionContentRow> : readiness === 'generate' ? <SectionContentRow testID={`${prefix}-generation-requested`}>
                <Text accessibilityLiveRegion="polite" style={styles.primary}>{t('workflows.review.generationRequested')}</Text>
                <Text style={styles.secondary}>{props.parentPaused ? t('workflows.review.startsResume')
                    : props.machineReachable === false ? t('workflows.review.waitingMachine', { machine: props.machineName ?? t('workflows.run.technical.machine') })
                        : t('workflows.review.generateBody')}</Text>
            </SectionContentRow> : null}
            {hasChoices ? null : editing && !noValueNeeded ? decisionEditor ?? (fieldEditors ?? <Item title={t('workflows.input.result')} showChevron={false} accessoryLayout="stacked" rightElement={valueEditor} />)
                : shown !== undefined ? <>
                    <View testID={`${prefix}-preview`} style={styles.preview}>
                        <WorkflowReviewValue value={readableValue!} blockKind={props.progress.blockKind} contract={readingContract} testIDPrefix={prefix}
                            scrollProps={{ testID: `${prefix}-preview-scroll`, style: props.primaryActionPlacement === 'footer' ? undefined : styles.previewScroll,
                                onLayout: previewFades.onViewportLayout, onContentSizeChange: previewFades.onContentSizeChange,
                                onScroll: previewFades.onScroll, scrollEventThrottle: 16 }} />
                        {/* The fades are the sheet's own fill: the sheet stays neutral while held (lab 1105 R1). */}
                        <ScrollEdgeFades color={theme.colors.edge.cardFill}
                            edges={previewFades.visibility} />
                    </View>
                    {namedFiles === null ? null : <SectionContentRow showDivider={false} continuesRow>
                        <ReturnedTextFiles words={namedFiles} serverId={props.serverId} testID={`${prefix}-files`} />
                    </SectionContentRow>}
                </> : null}
            {!hasChoices && draftEdited && props.draft ? <SectionContentRow testID={`${prefix}-draft-provenance`}>
                <Text variant="meta" style={styles.secondary}>{[t('workflows.review.editedNotUsed'),
                    props.draft.editedAt === undefined ? null : formatAsOfTime(props.draft.editedAt)].filter(Boolean).join(' · ')}</Text>
                {props.progress.result !== undefined ? <RoundButton testID={`${prefix}-show-agent-version`} size="small" display="inverted"
                    title={t('workflows.review.showAgentVersion')}
                    onPress={() => {
                        const value = props.progress.result;
                        if (value === undefined) return;
                        const text = readWorkflowReturnedResultTextV1(value);
                        setFullValue({ value: text === null ? value : readReturnedLines(text),
                            contract: text !== null && typeof value !== 'string' ? undefined : props.contract, testIDPrefix: `${prefix}-full` });
                    }} /> : null}
            </SectionContentRow> : null}
            {shown !== undefined && !editing && !heldReading && !wait?.settlement && props.resultSourceLabel ? <SectionContentRow testID={`${prefix}-source`}>
                <Text style={styles.secondary}>{props.resultSourceLabel}</Text>
            </SectionContentRow> : null}
            {plan?.proposal !== undefined && props.planProposalPreview ? <SectionContentRow>
                <Text style={styles.primary}>{t('workflows.review.proposal')}</Text>
                {props.planProposalPreview}
                {!props.readOnly && props.onComparePlan ? <RoundButton testID={`${prefix}-plan-compare`}
                    title={t('workflows.save.compare')} size="small" display="secondary" disabled={blocked}
                    onPress={(event) => { if (!blocked) return props.onComparePlan?.(event); }} /> : null}
            </SectionContentRow> : null}
            {props.startedPlanRunId ? <Item title={t('workflows.review.planStarted')} showChevron={false}
                rightElement={props.onOpenPlanRun ? <RoundButton testID={`${prefix}-open-plan-run`} size="small" display="secondary"
                    title={t('workflows.run.open')} onPress={() => { if (props.startedPlanRunId) props.onOpenPlanRun?.(props.startedPlanRunId); }} /> : undefined} /> : null}
            {props.earlierPlanRunId ? <Item testID={`${prefix}-earlier-plan-run`} title={t('workflows.review.earlierPlanStarted')}
                showChevron={false} accessoryLayout="adaptive" rightElement={props.onOpenPlanRun ? <RoundButton
                    testID={`${prefix}-open-plan-run`} size="small" display="secondary" titleNumberOfLines="complete"
                    title={t('workflows.review.openEarlierPlanRun')}
                    onPress={() => { if (props.earlierPlanRunId) props.onOpenPlanRun?.(props.earlierPlanRunId); }} /> : undefined} /> : null}
            {problemText ? <SectionContentRow>
                {problemText}
            </SectionContentRow> : null}
            {props.primaryActionPlacement !== 'footer' && primaryAction !== null ? <SectionContentRow showDivider={false}>{primaryAction}</SectionContentRow> : null}
            {!props.readOnly && planValue !== undefined && props.onRunPlan && props.planProposalValid === true && !props.startedPlanRunId ? <Item
                title={t(props.earlierPlanRunId ? 'workflows.review.runNewProposal' : 'workflows.review.runPlan')} subtitle={t('workflows.review.runPlanBody')} showChevron={false} accessoryLayout="adaptive"
                rightElement={<RoundButton testID={`${prefix}-plan-run`} title={t(props.earlierPlanRunId ? 'workflows.review.runNewProposal' : 'workflows.review.runPlan')} titleNumberOfLines="complete" size="small" display="secondary" disabled={blocked}
                    onPress={async () => { if (!blocked) await props.onRunPlan?.(planValue, revision); }} />} /> : null}
            {!props.readOnly && planValue !== undefined && props.onEditPlan ? <Item title={t('workflows.review.editPlan')}
                subtitle={props.planProposalValid ? t('workflows.review.editPlanBody') : t('workflows.review.editPlanFallback')} showChevron={false} accessoryLayout="adaptive"
                rightElement={<RoundButton testID={`${prefix}-plan-edit`} title={t('common.edit')} size="small" display="secondary" disabled={blocked}
                    onPress={async () => { if (!blocked) await props.onEditPlan?.(planValue, revision); }} />} /> : null}
        </ItemGroup></ListPresentationProvider>;
    // A sheet sizes a Wait to its content and scrolls it as a whole; a pane pins every decision.
    const scrolls = props.primaryActionPlacement === 'footer' && (!props.waitForYou || props.fillHeight !== true);
    // Pinned decisions never take more of the card than they leave the result they decide on: past that (a
    // phone at a large text size) they scroll after it, so the result and every choice stay reachable.
    const footerCrowds = scrolls && cardHeight > 0 && footerHeight * 2 > cardHeight;
    const fill = props.fillHeight === true ? styles.filled : styles.fitted;
    const footer = props.primaryActionPlacement === 'footer' && primaryAction !== null
        ? <View onLayout={scrolls ? onFooterLayout : undefined}>{primaryAction}</View> : null;
    return <View testID={prefix} style={[styles.root, scrolls ? fill : null]} onLayout={scrolls ? onCardLayout : undefined}>
        {/* One parent for the value whether it scrolls or sits in its sheet at its own height: a width change that
            moves the card between a pane and a phone sheet keeps the field being edited, its selection and focus. */}
        <ScrollView testID={scrolls ? `${prefix}-scroll` : undefined} style={scrolls ? fill : styles.unscrolled} scrollEnabled={scrolls}
            // The body under a pane's header: its scroll drives that header's shade.
            onScroll={scrolls && paneHeaderScroll ? (event) => paneHeaderScroll.reportTopDistance(event.nativeEvent.contentOffset.y) : undefined}
            scrollEventThrottle={16} keyboardShouldPersistTaps="handled">{body}{props.belowResult}{footerCrowds ? footer : null}</ScrollView>
        {footerCrowds ? null : footer}
    </View>;
}

import { PROJECT_SCRIPT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { ProjectScriptRunInputV1Schema } from '@happier-dev/protocol/actions/projectScriptRunInputV1';
import { WorkflowTriggerRunNowRequestV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { AnalyticsViewRevisionV1Schema, type AnalyticsViewSeriesInputV1 } from '@happier-dev/database-protocol/v1';
import { ACTION_INVOKE_ACTION_ID_V1, WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '@happier-dev/protocol/actions/actionIds';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';
import { DISCUSSION_READ_ACTION_ID_V1 } from '@happier-dev/protocol/discussions/actionIds';
import { DiscussionReadInputV1Schema, type DiscussionAskedRequestFieldV1 } from '@happier-dev/protocol/discussions/actions';
import { HOSTED_DATA_VIEW_MIN_INTERVAL_MS } from '@happier-dev/protocol/automations/automationSchedule';
import type { AutomationTriggerDefinitionInput } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { sameStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/invocation';
import { PluginContributionIdentityV1Schema } from '@happier-dev/protocol/plugins/contributionIdentity';
import { MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { renderWorkflowActionTextV1, type WorkflowActionTextBindingV1 } from '@happier-dev/protocol/workflows/workflowActionTextV1';
import type { WorkflowAnomalyBacktestInputV1 } from '@happier-dev/protocol/workflows/workflowAnomalyBacktestV1';
import { isWorkflowMetricSevereThresholdStricter, readWorkflowMetricAlertSeries } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import type { WorkflowMetricSeriesV1 } from '@happier-dev/protocol/workflows/workflowMetricSeriesV1';
import type { WorkflowActionFieldBindingV1, WorkflowActionLeafV1, WorkflowBlock, WorkflowHomeMetricThresholdV1, WorkflowNestedLeafV1, WorkflowStep } from '@happier-dev/protocol/workflows';
import type { WorkflowResolvedInputsV1, WorkflowCondition, WorkflowListChangeConditionV1, WorkflowSeriesCondition } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import type { WorkflowDefinitionV1, WorkflowMetricCrossingInputsV1, WorkflowMetricReactionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowReadingBindingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import { WORKFLOW_READING_RESULT_FIELD_V1 } from '@happier-dev/protocol/workflows/workflowReportDeclarationV1';
import { WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1, WorkflowProjectTargetV1Schema, type WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { normalizeWorkflowIngress } from '@happier-dev/protocol/workflows/workflowValidationV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import type { HomeCheckImprove } from './homeCheckLook';
import type { HostedDataViewAutomationDelivery } from '@/sync/domains/workflows/hostedDataViewDeliveryBroker';

import { bindWorkflowValueToken } from '../editor/workflowPromptSuggestions';
import { buildTriggerDefinition, createDefaultWhen, readNotificationSendTo, readTriggerWhen, writeNotificationSendTo,
    type NotificationSendTo, type TriggerWhenValue } from '../triggers/sessionTriggerForm';
import { TRIGGER_INTERVAL_UNIT_MS } from '../triggers/triggerSchedule';

/**
 * A check of a saved Data View: "Tell me when the number is below 50". It is an ordinary Account trigger set, so it lists,
 * pauses and keeps its history where every other one does. Discussion list checks share the trigger and notification writer.
 */
export type CheckSide = 'above' | 'below';
/** What a reading is called: "2 days in a row". A length of its own has no name. */
export type CheckUnit = 'hour' | 'day' | 'week' | 'reading';
export function readCheckUnit(granularity: CheckGranularity): CheckUnit {
    return granularity === 'hour' || granularity === 'day' || granularity === 'week' ? granularity : 'reading';
}
/** Typed seam for the screen. The start form owns the remaining fields and writes the final inputs. */
export type HomeCheckImproveSetup = Readonly<{
    objective: string;
    unit: string;
    goodEnough: string;
    comparator: 'lt' | 'gt' | null;
    mustStay: readonly string[];
    note: string;
}>;

export function readHomeCheckImproveSetup(params: Readonly<{
    name: string; side: CheckSide | 'either'; limit: number | null; unit?: string;
    mustStay?: readonly string[]; note?: string;
}>): HomeCheckImproveSetup {
    return {
        objective: params.name.trim(), unit: params.unit ?? '',
        goodEnough: params.limit === null ? '' : String(params.limit),
        comparator: params.side === 'above' ? 'lt' : params.side === 'below' ? 'gt' : null,
        mustStay: [...(params.mustStay ?? [])], note: params.note ?? '',
    };
}

export type CheckSchedule = Extract<TriggerWhenValue, Readonly<{ kind: 'schedule' }>>;
type SeriesGranularity = Extract<WorkflowAnomalyBacktestInputV1, Readonly<{ granularity: unknown }>>['granularity'];
/** `reading`: one number each time it looks, of no fixed length. */
export type CheckGranularity = SeriesGranularity | 'reading';
export type ViewCheckSource = Readonly<{
    viewRef: AnalyticsViewSeriesInputV1['viewRef'];
    granularity: SeriesGranularity;
    unit?: string;
}>;
/** A number that isn't a saved View's: its own module writes the check, in the same window. */
export type WrittenCheckSource = Readonly<{
    granularity: CheckGranularity;
    unit?: string;
    write: (value: ViewCheckValue, machineId: string | null, cooldownMs?: number) => ViewCheckWrite;
}>;
/** An unsaved selection carries its Action and operands, even if its producer is currently unavailable. */
export type QualifiedCheckSource = Readonly<{
    kind: 'qualified';
    binding: WorkflowReadingBindingV1;
    machineId?: string;
}>;
export type NumericCheckSource = ViewCheckSource | QualifiedCheckSource;
export type CheckSource = NumericCheckSource | WrittenCheckSource;

/** What a new check begins with, where the opening place knows it. */
export type CheckStart = Readonly<{
    /** With a unit it only fits a number in the same one; without, the opening place names the very number. */
    rule?: Readonly<{ side: CheckSide; limit: number; unit?: string }>;
    when?: CheckSchedule;
    /** The experiment that begins when the limit is crossed. */
    improve?: HomeCheckImprove;
}>;

export function readCheckSourceUnit(source: CheckSource): string | undefined {
    return 'kind' in source ? source.binding.unit : source.unit;
}

export function readCheckGranularity(source: CheckSource): CheckGranularity {
    return 'kind' in source ? source.binding.granularity : source.granularity;
}

export type DiscussionListCheckSource = Readonly<{
    kind: 'discussion_list';
    discussionId: string;
    askedRequestFields: readonly DiscussionAskedRequestFieldV1[];
    change: WorkflowListChangeConditionV1['change'];
}>;

/** How sure the check is before it tells: readings in a row, the least count behind a reading, and a further limit that tells right away. */
export type CheckCare = Readonly<{ readings: number; atLeast: number | null; secondLimit: number | null }>;
export const AT_ONCE: CheckCare = { readings: 1, atLeast: null, secondLimit: null };
/** The Agent's own step in a check, and in the Workflow that looks into one of the Home. */
export const CHECK_LOOK_STEP_ID = 'investigate';
export function splitCheckLookStep(block: WorkflowStep) {
    const { metricReaction, onlyWhen, runWhen, inputMode, ...step } = block;
    return { step, checkFields: { metricReaction, onlyWhen, runWhen, inputMode } };
}
export type CheckLookStep = ReturnType<typeof splitCheckLookStep>['step'];
export function writeCheckWorkflowInputs(choice: CheckWorkflowInputs): Pick<WorkflowNestedLeafV1, 'workflowRef' | 'input'> {
    return { workflowRef: choice.workflowRef, input: Object.fromEntries(Object.entries(choice.inputs)
        .map(([key, value]) => [key, { kind: 'literal', value }])) };
}

type CheckWorkflowInputs = Readonly<{ workflowRef: string; inputs: WorkflowResolvedInputsV1 }>;
export type CheckOwnWorkflow = CheckWorkflowInputs & Readonly<{ crossingInputs: WorkflowMetricCrossingInputsV1 }>;
/** Input declarations for the saved Automation's Workflow, in authored order. */
export type CheckAutomationInputSource = Readonly<{ automationId: string; inputs: WorkflowDefinitionV1['inputs'] }>;
export type CheckSavedAutomationResponse = Readonly<{
    kind: 'automation';
    automationId: string;
    crossingInputs?: WorkflowMetricCrossingInputsV1;
}>;
export type CheckSavedResponse =
    | Readonly<{ kind: 'prompt'; promptArtifactId: string; step: CheckLookStep; crossingInputs: WorkflowMetricCrossingInputsV1 }>
    | Readonly<{ kind: 'script'; workspace: WorkspaceAddressV1; scriptName: string; crossingInputs: WorkflowMetricCrossingInputsV1 }>
    | CheckSavedAutomationResponse;

export function writeCheckSavedResponse(choice: CheckSavedResponse, reaction: WorkflowMetricReactionV1): WorkflowStep | WorkflowActionLeafV1 {
    const guard = { id: CHECK_LOOK_STEP_ID, metricReaction: { ...reaction,
        ...('crossingInputs' in choice ? { crossingInputs: choice.crossingInputs } : {}) },
    ...('notifyBlockId' in reaction ? { runWhen: 'always' as const } : {}) };
    if (choice.kind === 'prompt') return { ...choice.step, ...guard, promptArtifactId: choice.promptArtifactId };
    return choice.kind === 'script'
        ? { ...guard, kind: 'action', actionId: PROJECT_SCRIPT_RUN_ACTION_ID_V1, input: {
            workspace: { kind: 'literal', value: choice.workspace },
            selection: { kind: 'literal', value: { kind: 'named', name: choice.scriptName } },
        } }
        : { ...guard, kind: 'action', actionId: WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID, input: {
            automationId: { kind: 'literal', value: choice.automationId },
        } };
}

export function readCheckSavedResponse(block: WorkflowStep | WorkflowActionLeafV1): CheckSavedResponse | undefined {
    const reaction = block.metricReaction;
    if (!reaction || block.id !== CHECK_LOOK_STEP_ID) return undefined;
    if (block.kind === 'step') {
        if (!block.promptArtifactId || !reaction.crossingInputs) return undefined;
        const { promptArtifactId, ...agent } = block;
        return { kind: 'prompt', promptArtifactId, step: splitCheckLookStep(agent).step, crossingInputs: reaction.crossingInputs };
    }
    const input = Object.fromEntries(Object.entries(block.input).flatMap(([key, binding]) =>
        binding.kind === 'literal' ? [[key, binding.value]] : []));
    if (block.actionId === PROJECT_SCRIPT_RUN_ACTION_ID_V1 && reaction.crossingInputs) {
        const script = ProjectScriptRunInputV1Schema.safeParse(input);
        if (script.success && script.data.selection.kind === 'named') {
            return { kind: 'script', workspace: script.data.workspace, scriptName: script.data.selection.name, crossingInputs: reaction.crossingInputs };
        }
    } else if (block.actionId === WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID) {
        const automation = WorkflowTriggerRunNowRequestV1Schema.safeParse(input);
        if (automation.success) return { kind: 'automation', automationId: automation.data.automationId,
            ...(reaction.crossingInputs ? { crossingInputs: reaction.crossingInputs } : {}) };
    }
    return undefined;
}

type CheckExperimentWorkflow = CheckWorkflowInputs & Readonly<{ project?: WorkflowProjectTargetV1; crossingInputs?: undefined }>;
export type ViewCheckInvestigation = Readonly<{ name: string }>
    & (Readonly<{ step: CheckLookStep }> | CheckExperimentWorkflow | CheckOwnWorkflow | Readonly<{ savedResponse: CheckSavedResponse }>);
export function readCheckImproveInvestigation(look: ViewCheckInvestigation | undefined): Extract<ViewCheckInvestigation, CheckExperimentWorkflow> | undefined {
    return look && 'workflowRef' in look && !look.crossingInputs ? look : undefined;
}

export type CheckDraftValue = Readonly<{
    title: string;
    message: WorkflowActionTextBindingV1;
    sendTo: readonly NotificationSendTo[];
    when: CheckSchedule;
}>;
export type ViewCheckValue = CheckDraftValue & Readonly<{
    side: CheckSide;
    /** Null while nothing or no number is typed. */
    limit: number | null;
    care: CheckCare;
    notifyOnMissingUpdates?: boolean;
    investigation?: ViewCheckInvestigation;
}>;
type SetTriggerId = WorkflowTriggerSetV1['triggers'][number]['id'];
export type HomeCheckTelegramDelivery = Pick<Extract<HostedDataViewAutomationDelivery, { kind: 'alert'; destination: object }>, 'destination' | 'credential'>;
export type HomeCheckValue = Pick<ViewCheckValue, 'side' | 'limit' | 'when' | 'care' | 'notifyOnMissingUpdates'> & {
    cooldownMs?: number;
    telegram?: HomeCheckTelegramDelivery;
};
export type ViewCheckRecord =
    | Readonly<{ kind: 'window'; looker: 'computer'; set: WorkflowTriggerSetV1; triggerId: string; value: ViewCheckValue; machineId: string }>
    | Readonly<{ kind: 'window'; looker: 'home'; set: WorkflowTriggerSetV1; triggerId: SetTriggerId; value: HomeCheckValue; rearm?: Readonly<{ name?: string }> }>
    /** A check of the Home whose review must be opened before it can be edited. */
    | Readonly<{ kind: 'sealed'; set: WorkflowTriggerSetV1; triggerId: SetTriggerId }>
    /** Written or changed elsewhere: it opens in the trigger's own window. */
    | Readonly<{ kind: 'other'; set: WorkflowTriggerSetV1; triggerId: string | null }>;

const SERIES_ACTION_ID = formatQualifiedPluginActionId(WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1);
const SERIES_STEP_ID = 'numbers';
const DISCUSSION_LIST_STEP_ID = 'requests';
const NOTICE_STEP_ID = 'notify';
const HOME_CHANNEL_DELIVERY_STEP_ID = 'send-to-channels';
const PREVIEW_DAYS = 30;
/** Tells once per breach: only a normal reading starts it again. */
const ONCE_PER_BREACH_MS = Number.MAX_SAFE_INTEGER;
const DAY_MS = 86_400_000;

const seriesResult = (path: readonly (string | number)[]) => ({ kind: 'result' as const,
    producer: { blockId: SERIES_STEP_ID, scope: { kind: 'current' as const } }, path: [...path] });

export function buildViewCheckCondition(side: CheckSide, limit: number, care = AT_ONCE, cooldownMs = ONCE_PER_BREACH_MS, notifyOnMissingUpdates = false): Extract<WorkflowSeriesCondition, { kind: 'threshold' }> {
    return { kind: 'threshold', direction: side, threshold: limit, seasonality: 'none', cooldownMs, series: seriesResult([]),
        // Written for one reading too: without it the rule looks at the latest period only and can miss one between two looks.
        consecutiveReadings: care.readings, ...(notifyOnMissingUpdates ? { notifyOnMissingUpdates } : {}),
        ...(care.atLeast === null ? {} : { minimumSampleCount: care.atLeast }),
        ...(care.secondLimit === null ? {} : { severeThreshold: care.secondLimit }) };
}

export function readCare(condition: Extract<WorkflowSeriesCondition, { kind: 'threshold' }>): CheckCare {
    return { readings: condition.consecutiveReadings ?? 1, atLeast: condition.minimumSampleCount ?? null, secondLimit: condition.severeThreshold ?? null };
}

/** A second limit lies further out than the first, or it would tell before it. */
export function isSecondLimitFurther(side: CheckSide, limit: number, secondLimit: number): boolean {
    return isWorkflowMetricSevereThresholdStricter({ kind: 'threshold', direction: side, threshold: limit, severeThreshold: secondLimit });
}

export function readCheckNumberPath(source?: CheckSource | null): readonly string[] {
    return source && !('viewRef' in source) ? [WORKFLOW_READING_RESULT_FIELD_V1, 'value'] : ['periods', 'last', 'value'];
}

/** The message's words around the number the check read; `write` puts the number's token where its language wants it. */
export function buildCheckMessage(write: (value: string) => string, valueLabel: string,
    valuePath: readonly (string | number)[] = readCheckNumberPath()) {
    const value = seriesResult(valuePath);
    const { ref, token } = bindWorkflowValueToken([], value, valueLabel);
    return { kind: 'text', document: { text: write(token), references: [{ kind: MENTION_KIND_V1.workflowInput, ref, label: valueLabel, token }] },
        input: [value] } satisfies WorkflowActionTextBindingV1;
}

/** The words exactly as the notice step writes them for one reading. */
export function renderCheckMessage(message: WorkflowActionTextBindingV1, value: JsonValue): string {
    const rendered = renderWorkflowActionTextV1(message.document, 'plain', () => value);
    return rendered.ok && typeof rendered.value === 'string' ? rendered.value : '';
}

/** A finished day is read once a day, an hour every hour, a week every week, and a number of no fixed length every hour. */
export function defaultCheckSchedule(granularity: CheckGranularity): CheckSchedule {
    const daily = createDefaultWhen('schedule') as CheckSchedule;
    const hourly = granularity === 'hour' || granularity === 'reading' || (typeof granularity === 'number' && granularity < DAY_MS);
    return hourly ? { kind: 'schedule', schedule: null, expression: '', timezone: daily.timezone,
        everyMs: TRIGGER_INTERVAL_UNIT_MS.hours, intervalUnit: 'hours' } : daily;
}

/** The Home keeps its times in UTC. An interval has no clock time to keep. */
export function homeCheckSchedule(when: CheckSchedule): CheckSchedule {
    return when.everyMs === undefined ? { ...when, timezone: 'UTC' } : when;
}

const HOME_SERIES = { kind: 'result' as const, producer: { blockId: 'data-view', scope: { kind: 'current' as const } }, path: [] };
function buildHomeCheckCondition(side: CheckSide, limit: number, care: CheckCare, cooldownMs?: number, notifyOnMissingUpdates?: boolean) {
    return { ...buildViewCheckCondition(side, limit, care, cooldownMs, notifyOnMissingUpdates), series: HOME_SERIES };
}

/** What the Home has to be asked for, or what it still needs. */
export function buildHomeCheckWrite(value: HomeCheckValue, viewRef: AnalyticsViewSeriesInputV1['viewRef']) {
    const missing = missingLimit(value);
    if (missing || value.limit === null) return { ready: false, missing: missing ?? 'limit' } as const;
    const trigger: AutomationTriggerDefinitionInput | null = buildTriggerDefinition({ when: homeCheckSchedule(value.when), enabled: true, sessionId: null });
    if (trigger?.kind !== 'schedule' || trigger.schedule.kind === 'once') return { ready: false, missing: 'schedule' } as const;
    if (trigger.schedule.kind === 'interval' && trigger.schedule.everyMs < HOSTED_DATA_VIEW_MIN_INTERVAL_MS) return { ready: false, missing: 'too_often' } as const;
    const condition = buildHomeCheckCondition(value.side, value.limit, value.care, value.cooldownMs, value.notifyOnMissingUpdates);
    const delivery: HostedDataViewAutomationDelivery = value.telegram === undefined
        ? { kind: 'alert', condition } : { kind: 'alert', condition, ...value.telegram };
    return { ready: true, delivery, trigger: { ...trigger, schedule: trigger.schedule, chartRef: viewRef } } as const;
}

/** A check of the Home with what it sends, or null for one this window would change by saving it. */
export function openHomeCheck(set: WorkflowTriggerSetV1, delivery: HostedDataViewAutomationDelivery): Extract<ViewCheckRecord, { looker: 'home' }> | null {
    const trigger = set.triggers.length === 1 ? set.triggers[0] : undefined;
    const when = trigger && readTriggerWhen(trigger);
    if (!trigger || when?.kind !== 'schedule' || when.once !== undefined || delivery.kind !== 'alert' || delivery.condition.kind !== 'threshold') return null;
    const { condition } = delivery;
    const { direction: side, threshold: limit, notifyOnMissingUpdates = false } = condition;
    const care = readCare(condition);
    return sameStrictJsonValue(buildHomeCheckCondition(side, limit, care, condition.cooldownMs, notifyOnMissingUpdates), normalizeCheckCondition(condition, care))
        ? { kind: 'window', looker: 'home', set, triggerId: trigger.id, value: { side, limit, when, care, notifyOnMissingUpdates,
            ...(delivery.destination && { telegram: { destination: delivery.destination, credential: delivery.credential } }),
            ...(condition.cooldownMs === ONCE_PER_BREACH_MS ? {} : { cooldownMs: condition.cooldownMs }) } } : null;
}

function normalizeCheckCondition(condition: Extract<WorkflowSeriesCondition, { kind: 'threshold' }>, care: CheckCare) {
    const { notifyOnMissingUpdates, ...rest } = condition;
    return { ...rest, consecutiveReadings: care.readings, ...(notifyOnMissingUpdates ? { notifyOnMissingUpdates } : {}) };
}

export type ViewCheckMissing = 'limit' | 'second_limit' | 'machine' | 'schedule' | 'too_often';

export function missingLimit({ side, limit, care }: Pick<ViewCheckValue, 'side' | 'limit' | 'care'>): 'limit' | 'second_limit' | null {
    if (limit === null) return 'limit';
    return care.secondLimit === null || isSecondLimitFurther(side, limit, care.secondLimit) ? null : 'second_limit';
}

function buildCheckOpenBinding(source: ViewCheckSource) {
    const { artifactId, revision } = source.viewRef;
    return { kind: 'literal', value: { kind: 'data_view', artifactId, revision: revision.bodyVersion } } as const;
}

function writeCheckNoticeDestinations(sendTo: readonly NotificationSendTo[]) {
    return Object.fromEntries(Object.entries(writeNotificationSendTo(sendTo)).map(([key, value]) => [key, { kind: 'literal' as const, value }]));
}

function readCheckNoticeDestinations(input: WorkflowActionLeafV1['input']) {
    return readNotificationSendTo(Object.fromEntries(Object.entries(input)
        .flatMap(([key, binding]) => binding.kind === 'literal' ? [[key, binding.value]] : [])));
}

export function readHomeCheckChannelDelivery(block: WorkflowBlock) {
    return block.id === HOME_CHANNEL_DELIVERY_STEP_ID && block.kind === 'action'
        && block.actionId === NOTIFICATION_NOTIFY_ME_ACTION_ID && block.metricReaction && 'homeThreshold' in block.metricReaction
        ? { sendTo: readCheckNoticeDestinations(block.input), homeThreshold: block.metricReaction.homeThreshold }
        : undefined;
}

export function writeHomeCheckChannelDelivery(
    name: string, sendTo: readonly NotificationSendTo[], homeThreshold: WorkflowHomeMetricThresholdV1, hasOtherBlocks: boolean,
): WorkflowActionLeafV1 {
    return { kind: 'action', id: HOME_CHANNEL_DELIVERY_STEP_ID, actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID,
        metricReaction: { name, homeThreshold },
        ...(hasOtherBlocks ? { onFailure: { then: 'continue' as const } } : {}),
        input: { title: { kind: 'literal', value: name }, message: { kind: 'literal', value: name }, ...writeCheckNoticeDestinations(sendTo) } };
}

function buildNoticeStep(value: CheckDraftValue, onlyWhen: WorkflowCondition, open?: ReturnType<typeof buildCheckOpenBinding>) {
    return { kind: 'action', id: NOTICE_STEP_ID, actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID, input: {
        title: { kind: 'literal', value: value.title }, message: value.message,
        ...(open && { open }),
        ...writeCheckNoticeDestinations(value.sendTo),
    }, onlyWhen };
}

function buildMachineCheckWrite(when: CheckSchedule, machineId: string | null, blocks: readonly unknown[]) {
    if (machineId === null) return { ready: false, missing: 'machine' } as const;
    const trigger = buildTriggerDefinition({ when, enabled: true, sessionId: null });
    const parsed = normalizeWorkflowIngress({ version: 1, blocks });
    if (trigger?.kind !== 'schedule' || parsed.kind !== 'parsed') return { ready: false, missing: 'schedule' } as const;
    return { ready: true, write: {
        target: { kind: 'inline' as const, definition: parsed.definition },
        project: { machineId, directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 },
        trigger, executionTarget: { kind: 'session' as const }, inputs: {},
    } } as const;
}

function buildSeriesCheckWrite(source: NumericCheckSource, value: ViewCheckValue, machineId: string | null, cooldownMs?: number) {
    const missing = missingLimit(value);
    if (missing || value.limit === null) return { ready: false, missing: missing ?? 'limit' } as const;
    const condition = buildViewCheckCondition(value.side, value.limit, value.care, cooldownMs, value.notifyOnMissingUpdates);
    const range = { kind: 'metric_series_range', granularity: 'kind' in source ? source.binding.granularity : source.granularity,
        seasonality: 'none', previewDays: PREVIEW_DAYS } as const;
    if ('kind' in source) return buildComputerNumberCheckWrite(value, machineId,
        { kind: 'action', id: SERIES_STEP_ID, actionId: ACTION_INVOKE_ACTION_ID_V1,
            report: { kind: 'reading', ...('previousSampleInput' in source.binding ? { previousSampleInput: source.binding.previousSampleInput } : {}) },
            input: {
                action: { kind: 'literal', value: source.binding.action },
                requiredReadOnly: { kind: 'literal', value: true },
                input: { kind: 'object', fields: {
                    ...Object.fromEntries(Object.entries(source.binding.inputs).map(([field, operand]) =>
                        [field, { kind: 'literal', value: operand } satisfies WorkflowActionFieldBindingV1])),
                    ...('rangeInput' in source.binding ? { [source.binding.rangeInput]: range } : {}),
                } },
            },
        },
        { ...condition, series: seriesResult([WORKFLOW_READING_RESULT_FIELD_V1]) });
    return buildComputerNumberCheckWrite(value, machineId, {
        kind: 'action', id: SERIES_STEP_ID, actionId: SERIES_ACTION_ID, input: {
            viewRef: { kind: 'literal', value: source.viewRef }, range,
        },
    }, condition, source);
}

export function buildComputerNumberCheckWrite(
    value: ViewCheckValue,
    machineId: string | null,
    reader: WorkflowActionLeafV1,
    condition: WorkflowSeriesCondition,
    source?: ViewCheckSource,
) {
    const investigation = value.investigation
        ? 'savedResponse' in value.investigation
            ? writeCheckSavedResponse(value.investigation.savedResponse, { name: value.investigation.name, notifyBlockId: NOTICE_STEP_ID })
            : 'step' in value.investigation
            ? { ...value.investigation.step, runWhen: 'always' as const, metricReaction: { name: value.investigation.name, notifyBlockId: NOTICE_STEP_ID } }
            : { kind: 'workflow' as const, id: CHECK_LOOK_STEP_ID, name: value.investigation.name, runWhen: 'always' as const,
                ...writeCheckWorkflowInputs(value.investigation),
                metricReaction: { name: value.investigation.name, notifyBlockId: NOTICE_STEP_ID,
                    ...(value.investigation.crossingInputs ? { crossingInputs: value.investigation.crossingInputs } : {}) } }
        : null;
    const built = buildMachineCheckWrite(value.when, machineId, [
        reader,
        buildNoticeStep(value, condition, source ? buildCheckOpenBinding(source) : undefined),
        ...(investigation ? [investigation] : []),
    ]);
    if (!built.ready) return built;
    const trigger = source ? { ...built.write.trigger, chartRef: source.viewRef } : built.write.trigger;
    const project = value.investigation && 'project' in value.investigation ? value.investigation.project : undefined;
    return { ...built, write: { ...built.write, trigger, project: project ?? built.write.project } };
}

export type ViewCheckWrite = ReturnType<typeof buildSeriesCheckWrite>;

/** The one write behind Start checking and Save, or what it still needs. */
export function buildViewCheckWrite(source: CheckSource, value: ViewCheckValue, machineId: string | null, cooldownMs?: number): ViewCheckWrite {
    return 'write' in source ? source.write(value, machineId, cooldownMs) : buildSeriesCheckWrite(source, value, machineId, cooldownMs);
}

export function buildDiscussionListCheckWrite(source: DiscussionListCheckSource, value: CheckDraftValue, machineId: string | null) {
    const read = DiscussionReadInputV1Schema.safeParse({ discussionId: source.discussionId, askedRequestFields: source.askedRequestFields });
    if (!read.success) return { ready: false, missing: 'source' } as const;
    const condition: WorkflowListChangeConditionV1 = { kind: 'list_changed',
        producer: { blockId: DISCUSSION_LIST_STEP_ID, scope: { kind: 'current' } }, change: source.change };
    return buildMachineCheckWrite(value.when, machineId, [
        { kind: 'action', id: DISCUSSION_LIST_STEP_ID, actionId: DISCUSSION_READ_ACTION_ID_V1, input: {
            discussionId: { kind: 'literal', value: read.data.discussionId },
            askedRequestFields: { kind: 'literal', value: read.data.askedRequestFields },
        } },
        buildNoticeStep(value, condition),
    ]);
}

export const isCheckOn = (set: WorkflowTriggerSetV1) => set.enabled && set.triggers.some(trigger => trigger.enabled);

/** The day a schedule goes on, while it is paused until one; null while it isn't. */
export function readPausedUntil(trigger: WorkflowTriggerSetV1['triggers'][number], now = Date.now()): number | null {
    const until = trigger.kind === 'schedule' ? trigger.pausedUntil : undefined;
    return until !== undefined && until > now ? until : null;
}

/** Whether it looks now. One that is paused until a day stays switched on, so what it saves doesn't ask this. */
export const isCheckLooking = (set: WorkflowTriggerSetV1) => set.enabled && set.triggers.some(trigger => trigger.enabled && readPausedUntil(trigger) === null);

function readSource(set: WorkflowTriggerSetV1, artifactId: string): ViewCheckSource | 'other' | null {
    if (set.target?.kind !== 'inline') return null;
    for (const block of set.target.definition.blocks) {
        if (block.kind !== 'action' || block.actionId !== SERIES_ACTION_ID) continue;
        const { viewRef, range } = block.input;
        if (viewRef?.kind !== 'literal' || range?.kind !== 'metric_series_range') continue;
        const view = viewRef.value;
        if (view !== null && typeof view === 'object' && 'artifactId' in view && view.artifactId === artifactId) {
            const revision = 'revision' in view ? AnalyticsViewRevisionV1Schema.safeParse(view.revision) : null;
            if (!revision?.success) return 'other';
            return { viewRef: { ...view, artifactId, revision: revision.data }, granularity: range.granularity };
        }
    }
    return null;
}

/** Where a check reads its numbers: from the computer workflow or the saved Home schedule. */
export function readCheckSource(set: WorkflowTriggerSetV1, artifactId: string): ViewCheckSource | null {
    const source = readSource(set, artifactId);
    if (source !== null) return source === 'other' ? null : source;
    if (set.hostedDataViewArtifactId !== artifactId) return null;
    const chartRef = set.triggers.find((trigger): trigger is Extract<WorkflowTriggerSetV1['triggers'][number], { kind: 'schedule' }> =>
        trigger.kind === 'schedule')?.chartRef;
    return chartRef?.artifactId === artifactId ? { viewRef: chartRef, granularity: 'day' } : null;
}

/** The saved View a check reads, whoever looks; null for one that reads something else. */
export function readCheckedViewId(set: WorkflowTriggerSetV1): string | null {
    if (set.hostedDataViewArtifactId) return set.hostedDataViewArtifactId;
    if (set.target?.kind !== 'inline') return null;
    for (const block of set.target.definition.blocks) {
        if (block.kind !== 'action' || block.actionId !== SERIES_ACTION_ID) continue;
        const { viewRef } = block.input;
        const view = viewRef?.kind === 'literal' ? viewRef.value : null;
        if (view !== null && typeof view === 'object' && 'artifactId' in view && typeof view.artifactId === 'string') return view.artifactId;
    }
    return null;
}

function readViewCheckInvestigation(agent: WorkflowStep): ViewCheckInvestigation | undefined {
    const { step, checkFields: { metricReaction } } = splitCheckLookStep(agent);
    return metricReaction && { name: metricReaction.name, step };
}

export function readCheckWorkflowInputs(workflow: WorkflowNestedLeafV1): CheckWorkflowInputs | undefined {
    const inputs = Object.fromEntries(Object.entries(workflow.input).flatMap(([key, binding]) =>
        binding.kind === 'literal' ? [[key, binding.value]] : []));
    if (Object.keys(inputs).length !== Object.keys(workflow.input).length) return undefined;
    return { workflowRef: workflow.workflowRef, inputs };
}

function readViewCheckWorkflowInvestigation(workflow: WorkflowNestedLeafV1, noticeId: string, project: WorkflowTriggerSetV1['project']): ViewCheckInvestigation | undefined {
    const reaction = workflow.metricReaction;
    if (!reaction || !('notifyBlockId' in reaction) || reaction.notifyBlockId !== noticeId) return undefined;
    const saved = readCheckWorkflowInputs(workflow);
    if (!saved) return undefined;
    const authored = { name: reaction.name, ...saved };
    if (reaction.crossingInputs) return { ...authored, crossingInputs: reaction.crossingInputs };
    const target = WorkflowProjectTargetV1Schema.safeParse(project);
    return { ...authored, ...(target.success && target.data.directory !== WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 ? { project: target.data } : {}) };
}

export function readCheckInvestigation(
    followup: WorkflowBlock | undefined,
    noticeId: string,
    project: WorkflowTriggerSetV1['project'],
): ViewCheckInvestigation | undefined {
    if (followup?.kind === 'workflow') return readViewCheckWorkflowInvestigation(followup, noticeId, project);
    if (followup?.kind !== 'step' && followup?.kind !== 'action') return undefined;
    const { metricReaction } = followup;
    if (!metricReaction || !('notifyBlockId' in metricReaction) || metricReaction.notifyBlockId !== noticeId) return undefined;
    const savedResponse = readCheckSavedResponse(followup);
    return savedResponse ? { name: metricReaction.name, savedResponse }
        : followup.kind === 'step' ? readViewCheckInvestigation(followup) : undefined;
}

/** The saved Action and operands, before its installed declaration supplies the reading's basis. */
export function readQualifiedCheckOperands(set: WorkflowTriggerSetV1) {
    const reader = set.target?.kind === 'inline' ? set.target.definition.blocks[0] : undefined;
    if (reader?.kind !== 'action' || reader.id !== SERIES_STEP_ID || reader.actionId !== ACTION_INVOKE_ACTION_ID_V1
        || reader.report?.kind !== 'reading' || reader.input.action?.kind !== 'literal' || reader.input.input?.kind !== 'object') return undefined;
    const action = PluginContributionIdentityV1Schema.safeParse(reader.input.action.value);
    return action.success ? { action: action.data, inputs: Object.fromEntries(Object.entries(reader.input.input.fields)
        .flatMap(([key, binding]) => binding.kind === 'literal' ? [[key, binding.value]] : [])) } : undefined;
}

/** What a computer's check of a number says about itself, whichever chart, plugin or script the number comes from. */
export function readComputerCheck(set: WorkflowTriggerSetV1): Extract<ViewCheckRecord, { looker: 'computer' }> | null {
    const trigger = set.triggers.length === 1 ? set.triggers[0] : undefined;
    const [, notice, followup] = set.target?.kind === 'inline' ? set.target.definition.blocks : [];
    const machineId = set.project?.machineId;
    if (!trigger || !machineId || notice?.kind !== 'action' || notice.onlyWhen?.kind !== 'threshold') return null;
    const when = readTriggerWhen(trigger);
    const { title, message } = notice.input;
    if (when?.kind !== 'schedule' || title?.kind !== 'literal' || typeof title.value !== 'string' || message?.kind !== 'text') return null;
    const { direction, threshold, notifyOnMissingUpdates = false } = notice.onlyWhen;
    const investigation = readCheckInvestigation(followup, notice.id, set.project);
    const value: ViewCheckValue = { side: direction, limit: threshold, title: title.value, message, when, care: readCare(notice.onlyWhen), notifyOnMissingUpdates,
        ...(investigation ? { investigation } : {}),
        sendTo: readCheckNoticeDestinations(notice.input) };
    return { kind: 'window', looker: 'computer', set, triggerId: trigger.id, value, machineId };
}

function readWindowRecord(set: WorkflowTriggerSetV1, source: NumericCheckSource): ReturnType<typeof readComputerCheck> {
    const record = readComputerCheck(set);
    const notice = set.target?.kind === 'inline' ? set.target.definition.blocks[1] : undefined;
    if (!record || notice?.kind !== 'action' || notice.onlyWhen?.kind !== 'threshold') return null;
    const condition = notice.onlyWhen;
    // Anything this window can't show would be lost by its Save, so only an exact round trip opens here.
    // One saved before it could wait has no count of readings; that means one, and its Save writes it.
    const rebuilt = buildViewCheckWrite(source, record.value, record.machineId, condition.cooldownMs);
    const target = set.target?.kind === 'inline' ? { ...set.target,
        definition: { ...set.target.definition, blocks: set.target.definition.blocks.map(block => block === notice
            ? { ...notice, onlyWhen: normalizeCheckCondition(condition, record.value.care) } : block) } } : set.target;
    return rebuilt.ready && target && sameStrictJsonValue(rebuilt.write.target, target) ? record : null;
}

/**
 * Checks of the saved Data View or of the exact selected chart. `readDelivery` opens Home checks of the Data View.
 */
export function readViewChecks(sets: readonly WorkflowTriggerSetV1[], selection: string | QualifiedCheckSource,
    readDelivery?: (review: string | undefined) => HostedDataViewAutomationDelivery | null): readonly ViewCheckRecord[] {
    return sets.flatMap((set): ViewCheckRecord[] => {
        if (typeof selection !== 'string') {
            const record = readWindowRecord(set, selection);
            return record ? [record] : [];
        }
        const artifactId = selection;
        const other = { kind: 'other' as const, set, triggerId: set.triggers[0]?.id ?? null };
        if (set.hostedDataViewArtifactId === artifactId && set.observationOnly) {
            const { hostedDataViewAlert, brokerDelivery, brokerDeliveryReview } = set.observationOnly;
            const [trigger] = set.triggers;
            if (hostedDataViewAlert) return [other];
            if (!brokerDelivery || !trigger) return [];
            const delivery = readDelivery?.(brokerDeliveryReview) ?? null;
            // A digest compares nothing. An encrypted Account's list can't tell the two apart yet.
            if (delivery?.kind === 'digest') return [];
            if (delivery === null || brokerDelivery.input === undefined) return [{ kind: 'sealed', set, triggerId: trigger.id }];
            return [openHomeCheck(set, delivery) ?? other];
        }
        const source = readSource(set, artifactId);
        return source === null ? [] : [source === 'other' ? other : readWindowRecord(set, source) ?? other];
    });
}

export function readViewCheckLimits(sets: readonly WorkflowTriggerSetV1[], artifactId: string, readDelivery?: Parameters<typeof readViewChecks>[2]) {
    return readViewChecks(sets, artifactId, readDelivery).flatMap(record => {
        const { set } = record;
        const hosted = set.hostedDataViewArtifactId === artifactId
            ? set.observationOnly?.hostedDataViewAlert?.condition : undefined;
        const value = record.kind === 'window' ? record.value
            : hosted?.kind === 'threshold' ? { side: hosted.direction, limit: hosted.threshold } : null;
        return value?.limit != null
            ? [{ automationId: set.automationId, enabled: isCheckOn(set), side: value.side, limit: value.limit }]
            : [];
    });
}

export type CheckPeriod = WorkflowMetricSeriesV1['periods'][number];
export type CheckPreview = Readonly<{
    series: WorkflowMetricSeriesV1;
    previewRange: Readonly<{ from: number; to: number }>;
}>;

export type CheckDays = Readonly<{
    /** The periods it would have told you about. */
    told: readonly CheckPeriod[];
    /** Past the limit, but not often enough in a row yet. */
    waiting: readonly CheckPeriod[];
    /** Too little was counted behind these to judge them. */
    uncounted: readonly CheckPeriod[];
}>;
export const NO_CHECK_DAYS: CheckDays = { told: [], waiting: [], uncounted: [] };

/** What the rule makes of each period, as the rule's own owner reads them. */
export function readCheckDays({ series, previewRange }: CheckPreview, side: CheckSide, limit: number, care = AT_ONCE): CheckDays {
    // A second limit still being put right can't be saved, so it tells nothing here either.
    const usable = care.secondLimit === null || isSecondLimitFurther(side, limit, care.secondLimit) ? care : { ...care, secondLimit: null };
    const days = { told: [] as CheckPeriod[], waiting: [] as CheckPeriod[], uncounted: [] as CheckPeriod[] };
    for (const { period, value, evaluation, decision } of readWorkflowMetricAlertSeries({ series, previewRange, prior: null, now: previewRange.to,
        condition: buildViewCheckCondition(side, limit, usable) })) {
        if (decision.kind === 'deliver') days.told.push({ period, value });
        else if (evaluation.kind === 'insufficient_samples') days.uncounted.push({ period, value });
        else if (evaluation.kind === 'anomaly' && decision.kind === 'cooldown' && decision.state.signal !== 'active') days.waiting.push({ period, value });
    }
    return days;
}

/** The periods without a number, or with too little behind it, between the ones that together told. */
export function readCheckGaps({ series }: CheckPreview, days: CheckDays, care: CheckCare): readonly CheckPeriod['period'][] {
    const last = days.told.at(-1);
    if (!last || care.readings < 2) return [];
    const uncounted = new Set(days.uncounted.map(({ period }) => period.from));
    const all = [...series.periods.map(({ period }) => ({ period, counts: !uncounted.has(period.from) })),
        ...(series.missingPeriods ?? []).map(period => ({ period, counts: false }))]
        .filter(({ period }) => period.from <= last.period.from).sort((a, b) => b.period.from - a.period.from);
    const gaps: CheckPeriod['period'][] = [];
    let counted = 0;
    for (const { period, counts } of all) {
        if (counts && ++counted === care.readings) break;
        if (!counts) gaps.unshift(period);
    }
    return gaps;
}

/** A round number just past the ordinary range: a starting point to pull, never saved unseen. */
export function suggestCheckLimit(periods: readonly CheckPeriod[], side: CheckSide): number | null {
    if (periods.length === 0) return null;
    const sorted = periods.map(({ value }) => value).sort((a, b) => a - b);
    const edge = sorted[side === 'below' ? Math.floor(sorted.length * 0.1) : Math.ceil(sorted.length * 0.9) - 1]!;
    const step = checkLimitStep(sorted[0]!, sorted.at(-1)!);
    return roundToStep(side === 'below' ? Math.ceil(edge / step) * step : Math.floor(edge / step) * step, step);
}

/** Which side a new check starts on: below, unless the numbers rest on zero, which nothing could go below. */
export function suggestCheckSide(periods: readonly CheckPeriod[]): CheckSide {
    return suggestCheckLimit(periods, 'below') === 0 && periods.every(({ value }) => value >= 0) ? 'above' : 'below';
}

/** Where a second limit starts: a fifth of the chart further out than the first, for the person to pull. */
export function suggestSecondLimit(periods: readonly CheckPeriod[], side: CheckSide, limit: number): number {
    const { min, max } = checkDomain(periods, limit);
    const step = checkLimitStep(min, max);
    const further = roundToStep(side === 'below' ? limit - step * 10 : limit + step * 10, step);
    return side === 'below' && limit > min ? Math.max(min, further) : further;
}

/** One step of pulling or of an arrow key: about a fiftieth of what the chart shows, in 1, 2 or 5. */
export function checkLimitStep(low: number, high: number): number {
    const raw = (high > low ? high - low : Math.abs(high) || 1) / 50;
    const magnitude = 10 ** Math.floor(Math.log10(raw));
    return [1, 2, 5, 10].map(factor => factor * magnitude).find(step => step >= raw * 0.999) ?? 10 * magnitude;
}

export function roundToStep(value: number, step: number): number {
    const decimals = Math.max(0, -Math.floor(Math.log10(step)));
    return Number((Math.round(value / step) * step).toFixed(Math.min(decimals, 12)));
}

/**
 * The values the chart shows. It starts at zero unless every number stands far above it, where a zero would flatten
 * the very change a limit is about. Off zero, the lowest line has room beneath it: the side "below" is drawn there.
 */
export function checkDomain(periods: readonly CheckPeriod[], ...limits: readonly (number | null)[]): Readonly<{ min: number; max: number; ticks: readonly number[] }> {
    const values = [...periods.map(({ value }) => value), ...limits.filter(limit => limit !== null)];
    const low = values.length ? Math.min(...values) : 0;
    const high = values.length ? Math.max(...values) : 1;
    const from = low >= 0 && low <= high * 2 / 3 ? 0 : low;
    const to = high <= 0 && high >= low * 2 / 3 ? 0 : high;
    // About four steps of 1, 2 or 5, with the line's peak kept clear of the top.
    const step = checkLimitStep(from, from + (to - from || Math.abs(to) || 1) * 12.5);
    const min = from === 0 ? 0 : Math.floor((from - step * 0.15) / step) * step;
    const max = Math.max(min + step, Math.ceil((to + step * 0.15) / step) * step);
    const ticks = Array.from({ length: Math.round((max - min) / step) + 1 }, (_, index) => roundToStep(min + index * step, step));
    return { min: ticks[0]!, max: ticks.at(-1)!, ticks };
}

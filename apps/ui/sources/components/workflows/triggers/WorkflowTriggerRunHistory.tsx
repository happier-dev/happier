import { useWindowWidth } from '@/utils/platform/useWindowWidth';
import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { MACHINE_RESTRICTED_TRIGGER_REASON_V1, type AutomationTriggerDispositionEntryV1 } from '@happier-dev/protocol/automations/automationTriggerDispositionV1';
import type { AutomationEventAdmitUnresolvedStatusV1 } from '@happier-dev/protocol/automations/automationEventAdmitStatusV1';
import { AUTOMATION_SOURCE_STATUS_CHANGE_ENTITY_ID } from '@happier-dev/protocol/changes';
import { findWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SurfaceFreshnessLine, type SurfaceFreshnessAction } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useWorkflowRunWindow, type WorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { AutomationDefinition } from '@/sync/domains/automations/automationTypes';
import { t } from '@/text';
import { WorkflowRunWindowRow } from '../library/WorkflowRunWindowRow';
import { Item } from '@/components/ui/lists/Item';
import { ListPresentationProvider, useListPresentation } from '@/components/ui/lists/listPresentation';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { formatNextScheduledRun, formatNextScheduledRunAccessibilityLabel, formatNextScheduledRunTime, readNextScheduledRunRefreshAtMs } from './formatTriggerSummary';
import { isSpentOnceSchedule, presentSpentOnceSchedule, type OnceScheduleSource } from './triggerSchedule';

import { useReportTriggerHistoryRuns } from './SessionTriggerHistoryScope';
import { AutomationHistoryGapRecoveryAction } from '@/components/automations/screens/AutomationHistoryGapRecoveryAction';
import { useActiveServerAccountScope, useAutomation, useMachineDisplayNamesById } from '@/sync/domains/state/storage';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { sync } from '@/sync/sync';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import {
    PluginEventAutomationHistoryGapResetActionInputV1Schema,
    type PluginEventAutomationHistoryGapResetActionInputV1,
} from '@happier-dev/protocol/automations/event-history-gap-reset-action';
import { useAsyncCommand } from '@/hooks/ui/useAsyncCommand';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { formatMoment } from '@/utils/datetime/formatMoment';
import { formatAutomationSourceStatusCode, formatAutomationTriggerObservationWarning } from '@/components/automations/list/automationListFormatting';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { MCP_EVENT_SOURCE_UNAVAILABLE, SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { readMcpTriggerDeclaration } from './mcpTriggerDeclaration';
import { MCP_COLLECTION_ROUTE, mcpServerRoute } from '@/components/settings/mcpServers/collection/mcpServerCollectionModel';
import { useSkillsDestination } from '@/components/settings/skills/skillsCollectionModel';
import { useMcpServerCatalogForServer, useOtherMcpHomeId } from '@/components/settings/mcpServers/useMcpServersSettings';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { createWorkflowFailedStepEditRoute, createWorkflowRunAgainRoute, createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { presentScheduleHold, type ScheduleHold } from './scheduleHoldPresentation';
import { describeKnownWorkflowRunFailure, describeWorkflowSavedContentAuthorshipProblem, describeWorkflowStepEnding, formatWorkflowRunMissedCause, resolveWorkflowProblemPresentation, type WorkflowProblemPresentation } from '../presentation/workflowProblemPresentation';
import { WorkflowSkippedReasonV1Schema, type WorkflowInvocationDetailV1, type WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { formatQuietSkippedRunRowSubtitle, formatWorkflowRunStateLabel } from '../run/workflowRunDetailPresentation';
import { workflowRunEndShowsFailedSteps } from '@/components/work/status/workflowWorkStatusFacts';
import { useWorkflowInlineRunInvocations } from '../run/useWorkflowInlineRunControls';
import { describeWorkflowInvocationLifecycle, resolveWorkflowRunReuseAvailability } from '../presentation/workflowLifecyclePresentation';
import { useOpenedWorkflowRunDetail } from '../run/useOpenedWorkflowRunDetail';
import { workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import { formatWorkflowInputValue } from '@/sync/domains/workflows/workflowInputText';
import { TriggerEventDiagnostic } from './TriggerEventDiagnostic';
import { MissedIssueLine } from './MissedIssueLine';
import { isFolderFileArrivedEventRefV1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';
import { useOptionalPluginUiScrollActivityTracker } from '@happier-dev/plugin-ui/advanced';
import { useMeasuredNearViewport } from '@/components/widgets/nearViewport';
import { useWorkflowRetainedEvent } from '../events/useWorkflowFolderArrival';

type DispositionFilterKey = 'all' | 'ran' | 'skipped' | 'failed' | 'gaps';

const WIDE_DISPOSITION_ROW_MIN_WIDTH = 560;

export const NO_COMPUTER_REASON = 'noEnabledAssignment' satisfies Extract<AutomationEventAdmitUnresolvedStatusV1, { kind: 'blocked' }>['reason'];

/** The folder source reported that it could no longer watch its folder. */
const WATCHER_ERROR_REASON = 'watcher_error';
/** The Team's shared key left the person who set the trigger up; the Home turned the trigger off. */
const SHARED_KEY_LOST_REASON = 'broker_credential_withdrawn';
const DEPLOY_ACCESS_LOST_REASON = 'deployment_access_denied';

/** Rows of a page section wherever they stand; one that already is a page section keeps its own row edge. */
function HistoryRunRows(props: React.PropsWithChildren) {
    return useListPresentation() === 'page' ? <>{props.children}</> : <ListPresentationProvider value="page">{props.children}</ListPresentationProvider>;
}

/** Two sentences of one note, the cause first. */
function joinSentences(...sentences: readonly (string | null)[]): string {
    return sentences.filter((sentence): sentence is string => Boolean(sentence)).join(' ');
}

function WebhookHistoryGapNotice({ notice, input, accountLifetime, rereadAutomationStatus }: Readonly<{
    notice: React.ComponentProps<typeof SurfaceFreshnessLine>;
    input: PluginEventAutomationHistoryGapResetActionInputV1;
    accountLifetime: ServerAccountScopeLifetime;
    rereadAutomationStatus: (signal: AbortSignal) => Promise<void>;
}>) {
    const pending = React.useRef<AbortController | null>(null);
    const [failed, setFailed] = React.useState(false);
    React.useEffect(() => () => pending.current?.abort(), [accountLifetime]);
    const [busy, dismiss] = useAsyncCommand(async () => {
        if (!accountLifetime.isCurrent()) return;
        const operation = new AbortController();
        pending.current = operation;
        const isCurrent = () => !operation.signal.aborted && accountLifetime.isCurrent();
        setFailed(false);
        try {
            const result = await sync.resetHomeAutomationHistoryGap(input, accountLifetime, operation.signal);
            if (!isCurrent()) return;
            await rereadAutomationStatus(operation.signal);
            if (isCurrent()) setFailed(result.kind === 'stale');
        } catch {
            if (isCurrent()) setFailed(true);
        } finally {
            pending.current = null;
        }
    });
    const recovery: SurfaceFreshnessAction = {
        label: t(failed ? 'common.retry' : 'common.done'),
        onPress: dismiss,
        testID: 'automation-history-gap-recovery-run',
        look: 'button',
        busy,
        disabled: busy,
    };
    return <SurfaceFreshnessLine {...notice}
        reason={failed ? joinSentences(notice.reason, t('settingsPlugins.eventAutomationComposer.historyGapRecoveryFailureBody')) : notice.reason}
        actions={notice.action ? [recovery, notice.action] : [recovery]} />;
}

/** A linked Run that ended although a step failed says so in the Run lists' own words; how its event was admitted stays as it is. */
function formatFailedStepsOutcome(entry: AutomationTriggerDispositionEntryV1, run: WorkflowRunSummaryV1 | undefined): string | undefined {
    return (entry.disposition === 'admitted_ran' || (entry.disposition === 'no_matching_event' && entry.reasonCode !== 'bot_paused'))
        && run?.hasFailedSteps && workflowRunEndShowsFailedSteps(run.state) ? formatWorkflowRunStateLabel(run) : undefined;
}

function formatQuietDisposition(entry: AutomationTriggerDispositionEntryV1, run: WorkflowRunSummaryV1 | undefined, machineLabel?: string): string | undefined {
    if (entry.disposition !== 'no_matching_event') return undefined;
    // A paused Bot's event matched; its reason belongs to the Run, not to a Workflow's own skip outcomes.
    if (entry.reasonCode === 'bot_paused') return formatQuietSkippedRunRowSubtitle({ skippedReason: entry.reasonCode });
    const reason = WorkflowSkippedReasonV1Schema.safeParse(entry.reasonCode);
    // An event that met an open Run starts none, so it has no Run to name.
    if (reason.success && (entry.runId || reason.data === 'overlap_coalesced')) return formatQuietSkippedRunRowSubtitle({ skippedReason: reason.data,
        skippedSummary: run?.skippedSummary, observedAgentTurns: run?.observedAgentTurns,
        stepProgress: run?.stepProgress, stepProgressCurrentness: run?.stepProgressCurrentness,
        sessionPlacement: run?.where?.sessionPlacement, machineLabel });
}

/** One concise outcome per disposition, read down a fixed column (lab events-history). */
export function formatTriggerDispositionTitle(entry: AutomationTriggerDispositionEntryV1): string {
    switch (entry.disposition) {
        case 'source_unavailable':
            if (entry.reasonCode === 'concurrentRunLimitReached') return t('workflows.triggers.activity.history.runLimit', { retry: false });
            if (entry.reasonCode === 'database_finding_trigger_changed') return t('workflows.problem.databaseFindingTriggerChanged');
            if (entry.reasonCode === NO_COMPUTER_REASON) return t('workflows.triggers.activity.history.noComputer');
            if (entry.reasonCode === WATCHER_ERROR_REASON) return t('workflows.triggers.activity.history.watcherError');
            if (entry.reasonCode === SHARED_KEY_LOST_REASON) return t('workflows.triggers.activity.history.sharedKeyLost');
            if (entry.reasonCode === DEPLOY_ACCESS_LOST_REASON) return t('workflows.triggers.activity.history.deployAccessLost');
            return t(entry.reasonCode === 'observation_gap' ? 'workflows.triggers.activity.history.observationGap'
                : entry.reasonCode === MACHINE_RESTRICTED_TRIGGER_REASON_V1 ? 'workflows.triggers.activity.history.accessRestricted'
                    : 'workflows.triggers.activity.history.sourceUnavailable');
        case 'filter_rejected':
            return t('workflows.triggers.activity.history.filterRejected');
        case 'no_matching_event':
            return t(entry.reasonCode === 'observationOnly'
                ? 'workflows.triggers.activity.history.observed' : 'workflows.triggers.activity.history.noMatch');
        case 'admitted_ran':
            return t('workflows.triggers.activity.history.admittedRan');
        case 'cancelled':
            return t('workflows.runState.cancelled');
        case 'failed':
            return t('workflows.triggers.activity.history.failed');
    }
}

type DispositionChainStepState = 'done' | 'stopped' | 'gap' | 'failed' | 'notReached';
type DispositionChainStep = Readonly<{
    key: 'source' | 'match' | 'decision' | 'effect';
    label: string;
    note: string;
    state: DispositionChainStepState;
}>;

/**
 * Where a trigger arrival went: Source → Match → Decision → Effect, from the disposition the admission owner
 * recorded. The step it stopped at says why; the steps after it were never reached.
 */
function buildDispositionChain(
    entry: AutomationTriggerDispositionEntryV1, retriesObservation: boolean, quietOutcome?: string, failedSteps?: string,
): readonly DispositionChainStep[] {
    const copy = (key: 'observed' | 'unavailable' | 'matched' | 'filteredOut' | 'noMatch' | 'tooOld' | 'admitted' | 'ran' | 'failed' | 'notReached' | 'noComputerReason' | 'watcherErrorReason' | 'sharedKeyLostReason' | 'deployAccessLostReason') =>
        t(`workflows.triggers.activity.history.${key}`);
    const step = (key: DispositionChainStep['key'], note: string, state: DispositionChainStepState): DispositionChainStep => ({
        key, label: t(CHAIN_STEP_LABEL_KEYS[key]), note, state,
    });
    const notReached = (key: DispositionChainStep['key']) => step(key, copy('notReached'), 'notReached');
    if (failedSteps) return [step('source', copy('observed'), 'done'), step('match', copy('matched'), 'done'),
        step('decision', copy('admitted'), 'done'), step('effect', failedSteps, 'failed')];
    switch (entry.disposition) {
        case 'source_unavailable': {
            // These gaps stopped the Workflow after the event arrived and matched.
            let decisionNote: string | undefined;
            switch (entry.reasonCode) {
                case 'concurrentRunLimitReached': decisionNote = t('workflows.triggers.activity.history.runLimit', { retry: retriesObservation }); break;
                case NO_COMPUTER_REASON: decisionNote = copy('noComputerReason'); break;
                case SHARED_KEY_LOST_REASON: decisionNote = copy('sharedKeyLostReason'); break;
                case DEPLOY_ACCESS_LOST_REASON: decisionNote = copy('deployAccessLostReason'); break;
            }
            if (decisionNote !== undefined) {
                return [step('source', copy('observed'), 'done'), step('match', copy('matched'), 'done'),
                    step('decision', decisionNote, 'gap'), notReached('effect')];
            }
            return [step('source', copy(entry.reasonCode === WATCHER_ERROR_REASON ? 'watcherErrorReason' : 'unavailable'), 'gap'), notReached('match'), notReached('decision'), notReached('effect')];
        }
        case 'no_matching_event':
            if (entry.reasonCode === 'observationOnly') return [step('source', copy('observed'), 'done'), step('match', copy('matched'), 'done'),
                step('decision', copy('observed'), 'stopped'), notReached('effect')];
            if (quietOutcome && !entry.runId) return [step('source', copy('observed'), 'done'), step('match', copy('matched'), 'done'),
                step('decision', quietOutcome, 'stopped'), notReached('effect')];
            if (quietOutcome) return [step('source', copy('observed'), 'done'), step('match', copy('matched'), 'done'),
                step('decision', copy('admitted'), 'done'), step('effect', quietOutcome, 'stopped')];
            return [step('source', copy('observed'), 'done'),
                step('match', entry.reasonCode === 'outsideFreshness' ? copy('tooOld') : copy('noMatch'), 'stopped'),
                notReached('decision'), notReached('effect')];
        case 'filter_rejected':
            return [step('source', copy('observed'), 'done'), step('match', entry.filterRuleIndex === undefined
                ? copy('filteredOut')
                : t('workflows.triggers.activity.history.filteredOutByRule', { rule: entry.filterRuleIndex + 1 }), 'stopped'),
                notReached('decision'), notReached('effect')];
        case 'admitted_ran':
            return [step('source', copy('observed'), 'done'), step('match', copy('matched'), 'done'),
                step('decision', copy('admitted'), 'done'), step('effect', copy('ran'), 'done')];
        case 'cancelled':
            return [step('source', copy('observed'), 'done'), step('match', copy('matched'), 'done'),
                step('decision', copy('admitted'), 'done'), step('effect', formatTriggerDispositionTitle(entry), 'stopped')];
        case 'failed': {
            const problem = entry.reasonCode ? describeKnownWorkflowRunFailure(entry.reasonCode) : null;
            return [step('source', copy('observed'), 'done'), step('match', copy('matched'), 'done'),
                step('decision', copy('admitted'), 'done'), step('effect', problem?.message ?? copy('failed'), 'failed')];
        }
    }
}

const CHAIN_STEP_LABEL_KEYS = {
    source: 'workflows.triggers.activity.history.stepSource',
    match: 'workflows.triggers.activity.history.stepMatch',
    decision: 'workflows.triggers.activity.history.stepDecision',
    effect: 'workflows.triggers.activity.history.stepEffect',
} as const satisfies Record<DispositionChainStep['key'], string>;

const CHAIN_STEP_ICON: Readonly<Record<DispositionChainStepState, IconName>> = {
    done: 'check-circle',
    stopped: 'minus-circle',
    gap: 'cloud-slash',
    failed: 'x-circle',
    notReached: 'minus-circle',
};

function getDispositionIcon(disposition: AutomationTriggerDispositionEntryV1['disposition']): IconName {
    switch (disposition) {
        case 'admitted_ran':
            return 'check-circle';
        case 'filter_rejected':
            return 'funnel-simple';
        case 'no_matching_event':
        case 'cancelled':
            return 'minus-circle';
        case 'source_unavailable':
            return 'cloud-slash';
        case 'failed':
            return 'x-circle';
    }
}

function matchesDispositionFilter(
    entry: AutomationTriggerDispositionEntryV1,
    filter: DispositionFilterKey,
): boolean {
    switch (filter) {
        case 'all':
            return true;
        case 'ran':
            return entry.disposition === 'admitted_ran';
        case 'skipped':
            return entry.disposition === 'filter_rejected' || entry.disposition === 'no_matching_event';
        case 'failed':
            return entry.disposition === 'failed';
        case 'gaps':
            return entry.disposition === 'source_unavailable';
    }
}

function splitDispositionExcerpt(entry: AutomationTriggerDispositionEntryV1): Readonly<{
    subject: string | null;
    detail: string | null;
}> {
    // The retained Event opener decides whether this device can read encrypted content.
    const raw = entry.contentLocked ? undefined : entry.payloadExcerpt?.trim();
    if (!raw) {
        return { subject: null, detail: null };
    }
    const sep = raw.indexOf(' · ');
    if (sep > 0) {
        return {
            subject: raw.slice(0, sep),
            detail: raw.slice(sep + 3),
        };
    }
    return { subject: raw, detail: null };
}

const DISPOSITION_FILTERS = [
    { key: 'all', labelKey: 'workflows.triggers.activity.filters.all' },
    { key: 'ran', labelKey: 'workflows.triggers.activity.filters.ran' },
    { key: 'skipped', labelKey: 'workflows.triggers.activity.filters.skipped' },
    { key: 'failed', labelKey: 'workflows.triggers.activity.filters.failed' },
    { key: 'gaps', labelKey: 'workflows.triggers.activity.filters.gaps' },
] as const;

const DISPOSITION_GLYPH_SIZE = 18;
const DISPOSITION_OUTCOME_WIDTH = 156;

const dispositionStyles = StyleSheet.create((theme) => ({
    section: {
        gap: theme.space.s10,
    },
    chipsRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: theme.space.s6,
    },
    chip: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
        paddingHorizontal: theme.space.s10,
        paddingVertical: theme.space.s4,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: theme.colors.border.subtle,
        backgroundColor: theme.colors.surface.elevated,
    },
    chipActive: {
        backgroundColor: theme.colors.text.primary,
        borderColor: theme.colors.text.primary,
    },
    chipLabel: {
        ...Typography.variant('meta', 'semiBold'),
        color: theme.colors.text.secondary,
    },
    chipLabelActive: {
        color: theme.colors.surface.base,
    },
    chipCount: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
        fontVariant: ['tabular-nums'],
    },
    chipCountActive: {
        color: theme.colors.surface.base,
        opacity: 0.78,
    },
    listSheet: {
        borderRadius: theme.borderRadius.lg,
        borderWidth: 1,
        borderColor: theme.colors.border.subtle,
        backgroundColor: theme.colors.surface.elevated,
        overflow: 'hidden',
    },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s12,
        minHeight: 56,
        paddingHorizontal: theme.space.s16,
        paddingVertical: theme.space.s10,
    },
    rowNarrow: {
        alignItems: 'flex-start',
    },
    rowDivider: {
        borderTopWidth: 1,
        borderTopColor: theme.colors.border.divider,
    },
    iconWrap: {
        width: DISPOSITION_GLYPH_SIZE,
        height: DISPOSITION_GLYPH_SIZE,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
    lockedSubject: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
    },
    outcomeColumn: {
        width: DISPOSITION_OUTCOME_WIDTH,
        flexShrink: 0,
    },
    outcomeText: {
        ...Typography.variant('meta', 'semiBold'),
        color: theme.colors.text.primary,
    },
    outcomeMuted: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    outcomeWarning: {
        ...Typography.variant('meta', 'semiBold'),
        color: theme.colors.state.warning.textForeground,
    },
    outcomeDanger: {
        ...Typography.variant('meta', 'semiBold'),
        color: theme.colors.state.danger.textForeground,
    },
    bodyColumn: {
        flex: 1,
        minWidth: 0,
        gap: theme.space.s2,
    },
    invocationOutcomes: {
        gap: theme.space.s10,
    },
    invocationOutcome: {
        gap: theme.space.s2,
    },
    subjectText: {
        ...Typography.variant('body', 'semiBold'),
        color: theme.colors.text.primary,
    },
    detailText: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    timeText: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
        fontVariant: ['tabular-nums'],
        flexShrink: 0,
    },
    trailing: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
        flexShrink: 0,
    },
    why: {
        gap: theme.space.s10,
        paddingHorizontal: theme.space.s16,
        paddingBottom: theme.space.s12,
    },
    whyWide: {
        // The chain sits under the subject column: glyph + outcome column + their gaps.
        paddingLeft: theme.space.s16 + DISPOSITION_GLYPH_SIZE + theme.space.s12 + DISPOSITION_OUTCOME_WIDTH + theme.space.s12,
    },
    chain: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: theme.space.s6,
    },
    chainStep: {
        flexGrow: 1,
        flexBasis: 120,
        minWidth: 0,
        gap: theme.space.s2,
        paddingHorizontal: theme.space.s10,
        paddingVertical: theme.space.s8,
        borderRadius: theme.borderRadius.md,
        backgroundColor: theme.colors.surface.inset,
    },
    chainStepNotReached: {
        backgroundColor: 'transparent',
        borderWidth: 1,
        borderColor: theme.colors.border.subtle,
    },
    chainStepFailed: {
        backgroundColor: theme.colors.state.danger.background,
    },
    chainStepGap: {
        backgroundColor: theme.colors.state.warning.background,
    },
    chainStepHead: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
    },
    chainStepLabel: {
        ...Typography.variant('meta', 'semiBold'),
        color: theme.colors.text.primary,
    },
    chainStepNote: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    recovery: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-end',
        flexWrap: 'wrap',
        gap: theme.space.s8,
    },
}));

function chainStepInk(theme: ReturnType<typeof useUnistyles>['theme'], state: DispositionChainStepState): string {
    switch (state) {
        case 'failed': return theme.colors.state.danger.textForeground;
        case 'gap': return theme.colors.state.warning.textForeground;
        case 'notReached': return theme.colors.text.tertiary;
        default: return theme.colors.text.secondary;
    }
}

/** The Source → Match → Decision → Effect chain of one opened disposition row. */
function DispositionChain(props: Readonly<{
    entry: AutomationTriggerDispositionEntryV1; testID: string; retriesObservation: boolean; quietOutcome?: string; failedSteps?: string;
}>) {
    const { theme } = useUnistyles();
    const steps = React.useMemo(() => buildDispositionChain(props.entry, props.retriesObservation, props.quietOutcome, props.failedSteps),
        [props.entry, props.retriesObservation, props.quietOutcome, props.failedSteps]);
    return (
        <View style={dispositionStyles.chain} testID={props.testID}>
            {steps.map((step) => (
                <View
                    key={step.key}
                    style={[
                        dispositionStyles.chainStep,
                        step.state === 'notReached' ? dispositionStyles.chainStepNotReached : null,
                        step.state === 'failed' ? dispositionStyles.chainStepFailed : null,
                        step.state === 'gap' ? dispositionStyles.chainStepGap : null,
                    ]}
                >
                    <View style={dispositionStyles.chainStepHead}>
                        <Icon name={CHAIN_STEP_ICON[step.state]} size={13} color={chainStepInk(theme, step.state)} />
                        <Text style={[dispositionStyles.chainStepLabel,
                            step.state === 'failed' || step.state === 'gap' ? { color: chainStepInk(theme, step.state) } : null]}>
                            {step.label}
                        </Text>
                    </View>
                    <Text style={dispositionStyles.chainStepNote}>{step.note}</Text>
                </View>
            ))}
        </View>
    );
}

/** Retained evidence is opened near the viewport and shared with the Events list. */
function DispositionEventContent(props: Readonly<{
    automationId: string;
    runId: string;
    accountLifetime: ServerAccountScopeLifetime | null;
    folderArrival: boolean;
}>) {
    const { theme } = useUnistyles();
    const tracker = useOptionalPluginUiScrollActivityTracker();
    const node = React.useRef<View>(null);
    const { near, measure } = useMeasuredNearViewport(tracker, node, true, props.runId);
    const event = useWorkflowRetainedEvent(props, props.accountLifetime, near);
    const facts = event?.kind === 'opened' ? event.facts : [];
    return <View ref={node} collapsable={false} onLayout={measure}>
        {event?.kind === 'locked' ? (
            <View style={dispositionStyles.lockedSubject}>
                <Icon name="lock" size={13} color={theme.colors.text.secondary} />
                <Text style={dispositionStyles.detailText}>{t('workflows.events.contentLocked')}</Text>
            </View>
        ) : props.folderArrival ? (
            facts.filter(({ key }) => key === 'file').map(({ key, value }) =>
                <Text key={key} style={dispositionStyles.subjectText} numberOfLines={2}>{value}</Text>)
        ) : facts.map(({ key, label, value }) =>
            <Text key={key} style={dispositionStyles.detailText} numberOfLines={2}>{label}: {value}</Text>)}
    </View>;
}

/**
 * A failed arrival's recovery, through the Run's own owners: Edit step opens the Run's failed step, and
 * Retry opens the failed Run’s reuse review.
 */
function DispositionFailedRecovery(props: Readonly<{
    automationId: string;
    detail: WorkflowRunGetResultV1;
    accountLifetime: ServerAccountScopeLifetime;
    serverId: string | null;
    testID: string;
}>) {
    const router = useRouter();
    const { run, callerAccess, acceptedContext, testStep } = props.detail;
    const reachability = useMachinePresenceSummary(props.accountLifetime.scope.serverId, run.machineId, props.accountLifetime,
        (left, right) => left.reachability === right.reachability).reachability;
    const canEdit = props.accountLifetime.isCurrent() && callerAccess.canEdit;
    const { canOpenReuse } = resolveWorkflowRunReuseAvailability({
        run, canEdit, hasAcceptedContext: acceptedContext != null, source: acceptedContext?.source, ...(testStep ? { testStep } : {}),
        repeatExactly: acceptedContext?.repeatSettings?.repeatExactly,
        ...(reachability === 'unknown' ? {} : { machineReachable: reachability === 'reachable' }),
    });
    const editHref = !canEdit || !run.sourceArtifactId || props.serverId === null ? null : createWorkflowFailedStepEditRoute({
        kind: 'occurrence', automationId: props.automationId, runId: run.id,
    }, props.serverId);
    const editStep = useEventCallback(() => {
        if (editHref !== null) router.push(editHref as never);
    });
    const reviewAgain = useEventCallback(() => {
        if (props.accountLifetime.isCurrent()) {
            router.push(createWorkflowRunAgainRoute(run.id, props.accountLifetime.scope.serverId) as never);
        }
    });
    return editHref !== null || canOpenReuse ? (
        <View style={dispositionStyles.recovery}>
            {editHref !== null ? (
                <ToolbarButton testID={`${props.testID}-edit-step`} label={t('workflows.triggers.activity.history.editStep')}
                    onPress={editStep} />
            ) : null}
            {canOpenReuse ? (
                <ToolbarButton testID={`${props.testID}-retry`} label={t('workflows.triggers.activity.history.retry')}
                    onPress={reviewAgain} />
            ) : null}
        </View>
    ) : null;
}


function DispositionInvocationOutcome({ invocation, definition }: Readonly<{
    invocation: WorkflowInvocationDetailV1;
    definition: WorkflowDefinitionV1;
}>) {
    const { index, progress } = invocation;
    const { blockId } = progress.invocationPath;
    const block = progress.blockKind === 'root' ? null : findWorkflowBlock(definition, blockId);
    const label = progress.blockKind === 'root' ? t('tools.structuredResult.result')
        : block === null ? blockId : workflowBlockReferenceLabel(block);
    const lifecycle = describeWorkflowInvocationLifecycle(index.lifecycle, { blockKind: progress.blockKind });
    const branch = progress.container?.kind === 'if' ? progress.container.selected : null;
    const note = progress.reason
        ? describeWorkflowStepEnding(progress)
            ?? describeWorkflowSavedContentAuthorshipProblem(progress.reason.code, progress.reason.failureCause,
                progress.blockKind === 'root' ? 'run' : 'step')?.message
            ?? describeKnownWorkflowRunFailure(progress.reason.code, progress.reason.message)?.message ?? progress.reason.message : null;
    return <View style={dispositionStyles.invocationOutcome}>
        <Text style={dispositionStyles.subjectText}>
            {label}
        </Text>
        <Text style={dispositionStyles.detailText}>
            {[lifecycle.label, branch === null ? null : t(`workflows.sentence.${branch}`)].filter(Boolean).join(' · ')}
        </Text>
        {note ? <Text style={dispositionStyles.detailText}>{note}</Text> : null}
        {progress.result !== undefined ? <Text style={dispositionStyles.detailText}>
            {formatWorkflowInputValue(progress.result)}
        </Text> : null}
    </View>;
}

function DispositionRunDetails({ runId, automationId, failed, accountLifetime, testID, serverId, openRun }: Readonly<{
    runId: string;
    automationId: string;
    failed: boolean;
    accountLifetime: ServerAccountScopeLifetime;
    testID: string;
    serverId: string | null;
    openRun: React.ReactNode;
}>) {
    const tracker = useOptionalPluginUiScrollActivityTracker();
    const node = React.useRef<View>(null);
    const { near, measure } = useMeasuredNearViewport(tracker, node, true, runId);
    const [attempt, setAttempt] = React.useState(0);
    const [detailError, setDetailError] = React.useState<WorkflowProblemPresentation | null>(null);
    const reportFailure = React.useCallback((error: unknown) => {
        setDetailError(resolveWorkflowProblemPresentation(error, 'run'));
    }, []);
    const detail = useOpenedWorkflowRunDetail(runId, accountLifetime, { attempt, reportFailure, enabled: near });
    const read = useWorkflowInlineRunInvocations({ runIds: [runId], accountLifetime, enabled: near });
    const definition = detail?.definition;
    const invocations = read.byRunId.get(runId);
    const error = definition === undefined ? detailError : read.errors[runId];
    const retry = () => {
        if (definition !== undefined) {
            read.retry(runId);
            return;
        }
        setDetailError(null);
        setAttempt(value => value + 1);
    };
    return <>
        <View ref={node} collapsable={false} onLayout={measure} style={dispositionStyles.invocationOutcomes}>
            {error ? <SurfaceFreshnessLine testID={`${testID}-outcomes`} tone="warning" reason={error.message}
                action={{ label: t('workflows.retry'), onPress: retry }} /> : null}
            {definition && invocations?.filter(item => item.progress.blockKind !== 'root').map(invocation =>
                <DispositionInvocationOutcome key={invocation.index.id} invocation={invocation} definition={definition} />)}
            {definition && invocations?.filter(item => item.progress.blockKind === 'root'
                && (item.progress.result !== undefined || item.progress.reason !== undefined)).map(invocation =>
                <DispositionInvocationOutcome key={invocation.index.id} invocation={invocation} definition={definition} />)}
        </View>
        {openRun}
        {failed && detail ? (
            <DispositionFailedRecovery automationId={automationId} detail={detail} accountLifetime={accountLifetime}
                serverId={serverId} testID={testID} />
        ) : null}
    </>;
}

const EMPTY_OPEN_OVERRIDES: ReadonlyMap<string, boolean> = new Map();

type WorkflowTriggerRunHistoryProps = Readonly<{
    automationId: string;
    triggerId: string;
    accountLifetime?: ServerAccountScopeLifetime | null;
    /** The trigger's name: it names a Run whose own title cannot be read. */
    triggerName?: string;
    /** Exact saved scheduler occurrence for this trigger, absent on older summaries. */
    nextRunAt?: number | null;
    /** The saved trigger: a spent one-time schedule heads its History with its occurrence outcome. */
    trigger?: OnceScheduleSource;
    /** The server's reason this recurring schedule waits, from the same trigger set read. */
    hold?: ScheduleHold;
    /** What its host says of a schedule that rests until its limit's next month, with the way to go on. */
    pause?: React.ReactNode;
}>;

/** Mounted only for the expanded trigger; the shared Run window owns reads and pagination. */
export const WorkflowTriggerRunHistory = React.memo(function WorkflowTriggerRunHistory(props: WorkflowTriggerRunHistoryProps) {
    const read = useWorkflowRunWindow(`trigger:${props.triggerId}`, { accountLifetime: props.accountLifetime });
    return <WorkflowTriggerRunHistoryContent {...props} read={read} />;
});

/** The History layout also renders a static Run window in the development showcase. */
export const WorkflowTriggerRunHistoryContent = React.memo(function WorkflowTriggerRunHistoryContent(props: WorkflowTriggerRunHistoryProps & Readonly<{
    read: WorkflowRunWindow;
}>) {
    const { read } = props;
    const runSummariesById = React.useMemo(() => new Map(read.rows.map(row => [row.id, row.summary])), [read.rows]);
    const { theme } = useUnistyles();
    // History also stands in a narrow pane of a wide window: its own width decides, the window's until it is laid out.
    const windowWidth = useWindowWidth();
    const [ownWidth, setOwnWidth] = React.useState<number | null>(null);
    const isWide = (ownWidth ?? windowWidth) >= WIDE_DISPOSITION_ROW_MIN_WIDTH;
    const [dispositionFilter, setDispositionFilter] = React.useState<DispositionFilterKey>('all');
    // A failed arrival opens on its chain; any row's override is the person's own toggle.
    const [openOverrides, setOpenOverrides] = React.useState<ReadonlyMap<string, boolean>>(EMPTY_OPEN_OVERRIDES);
    const toggleDisposition = useEventCallback((entry: AutomationTriggerDispositionEntryV1) => {
        setOpenOverrides((current) => {
            const next = new Map(current);
            next.set(entry.id, !(current.get(entry.id) ?? entry.disposition === 'failed'));
            return next;
        });
    });

    const accountLifetime = read.accountLifetime ?? props.accountLifetime;
    const sourceScope = accountLifetime?.scope;
    const sourceHomeId = sourceScope?.serverId;
    const { available: mcpSettingsAvailable } = useSkillsDestination(sourceScope);
    const activeAutomation = useAutomation(props.automationId, { serverId: sourceHomeId });
    const activeScope = useActiveServerAccountScope(sourceHomeId);
    const addressedLifetime = accountLifetime && !areServerAccountScopesEqual(sourceScope, activeScope)
        ? accountLifetime : null;
    const addressedEventLifetime = props.trigger === undefined || props.trigger.kind === 'pluginEvent'
        ? addressedLifetime : null;
    const [addressedDefinition, setAddressedDefinition] = React.useState<Readonly<{
        lifetime: ServerAccountScopeLifetime;
        definition: AutomationDefinition;
    }> | null>(null);
    const readAddressedDefinition = React.useCallback(async (lifetime: ServerAccountScopeLifetime, signal?: AbortSignal) => {
        const definition = await sync.refreshAutomationDefinitionDetail(props.automationId, { accountLifetime: lifetime, signal });
        if (definition && !signal?.aborted && lifetime.isCurrent()) setAddressedDefinition({ lifetime, definition });
    }, [props.automationId]);
    React.useEffect(() => {
        if (!addressedEventLifetime?.isCurrent()) return;
        let controller: AbortController | undefined;
        const refresh = () => {
            if (!addressedEventLifetime.isCurrent()) return;
            controller?.abort();
            controller = new AbortController();
            void readAddressedDefinition(addressedEventLifetime, controller.signal).catch(() => {
                // The addressed History can still show its Runs if the definition cannot be read.
            });
        };
        const release = subscribeHomeAccountChange(event => {
            if (event.changeKinds?.includes('automation') === false) return;
            if (event.entityIds?.length && !event.entityIds.some(id =>
                id === props.automationId || id === AUTOMATION_SOURCE_STATUS_CHANGE_ENTITY_ID)) return;
            refresh();
        }, { serverIds: [addressedEventLifetime.scope.serverId] });
        const stop = () => {
            release();
            controller?.abort();
        };
        const retirement = addressedEventLifetime.onRetire(stop);
        refresh();
        return () => {
            retirement.dispose();
            stop();
        };
    }, [addressedEventLifetime, props.automationId, readAddressedDefinition]);
    // The one definition this History speaks about: its warning, its sample check and Catch up all read it.
    const automation = addressedLifetime
        ? (addressedDefinition && addressedDefinition.lifetime === addressedEventLifetime && addressedDefinition.definition.id === props.automationId
            ? addressedDefinition.definition : null)
        : activeAutomation;
    const savedTrigger = automation?.triggers.find(trigger => trigger.id === props.triggerId);
    const eventTrigger = savedTrigger?.kind === 'pluginEvent' ? savedTrigger : undefined;
    const observation = eventTrigger?.observation;
    const retriesObservation = observation?.kind === 'checkpointedPull' && eventTrigger?.enabled === true && automation?.enabled === true;
    const renewalMachineId = eventTrigger?.webhookRenewalWarning && observation?.kind === 'durablePush'
        ? observation.endpointMaterializationRef?.machineId
        : undefined;
    const machineIds = React.useMemo(() => {
        const ids = new Set(read.rows.flatMap(row => row.summary?.where?.machineId ? [row.summary.where.machineId] : []));
        if (renewalMachineId) ids.add(renewalMachineId);
        return [...ids];
    }, [read.rows, renewalMachineId]);
    const machineNames = useMachineDisplayNamesById(machineIds, { serverId: sourceHomeId });
    // Another Home's settings open under its own name; the same Home under another Account has no page to open.
    const otherMcpHomeId = useOtherMcpHomeId(sourceHomeId);
    const observingMachineId = observation?.kind === 'checkpointedPull' || observation?.kind === 'socket'
        ? observation.watcher?.machineId
        : undefined;
    const sourceMachineId = renewalMachineId ?? observingMachineId;
    const isMcpEvent = eventTrigger?.eventRef.pluginId === SEP3415_MCP_EVENTS_PLUGIN_ID_V1;
    const observingMachine = useMachinePresenceSummary(sourceHomeId,
        eventTrigger?.enabled && automation?.enabled ? observingMachineId : null, read.accountLifetime ?? props.accountLifetime);
    const mcpCatalog = useMcpServerCatalogForServer(sourceHomeId, isMcpEvent, sourceScope);
    const { source: mcpSource, unavailable: mcpEventUnavailable } = readMcpTriggerDeclaration(mcpCatalog, isMcpEvent ? eventTrigger : undefined);
    // A computer that may no longer watch the event has nothing left to report it with, so the server's own row says it.
    const webhookWarning = eventTrigger?.webhookRenewalWarning || eventTrigger?.webhookDeliveryAttention;
    const watchingPaused = observingMachine.presenceOnline === false && !mcpEventUnavailable;
    // Settings help an offline watcher only where the event can also arrive by webhook.
    const offersMcpSettings = !watchingPaused || mcpSource?.supportsWebhook === true;
    const reportedObservationWarning = formatAutomationTriggerObservationWarning(
        savedTrigger, automation?.enabled, renewalMachineId ? machineNames[renewalMachineId] : undefined,
    );
    const observationWarning = watchingPaused
        ? joinSentences(t('workflows.triggers.activity.history.mcpWatcherOffline', {
            machine: observingMachine.sentenceName ?? t('machine.thisMachineInSentence'),
        }), mcpSource?.supportsWebhook === true ? t('workflows.triggers.activity.history.mcpWatcherWebhook') : null,
        reportedObservationWarning)
        : !webhookWarning && mcpEventUnavailable && eventTrigger?.enabled && automation?.enabled
            ? [t('settingsPlugins.eventAutomationComposer.sourceStatusState.attention'),
                formatAutomationSourceStatusCode(MCP_EVENT_SOURCE_UNAVAILABLE)].join(' · ')
            : reportedObservationWarning;
    const isCurrentRoute = useEventCallback(() => accountLifetime?.isCurrent() === true);
    const rereadAutomationStatus = React.useCallback(async (signal: AbortSignal) => {
        if (addressedEventLifetime) {
            await readAddressedDefinition(addressedEventLifetime, signal);
        } else {
            await sync.refreshAutomationDefinitionDetail(props.automationId, { afterTriggerMutation: true });
        }
    }, [addressedEventLifetime, props.automationId, readAddressedDefinition]);
    const serverId = read.serverId;
    const nextRunAt = props.nextRunAt ?? null;
    const readNextRefresh = React.useCallback((nowMs: number) => readNextScheduledRunRefreshAtMs(nextRunAt, nowMs), [nextRunAt]);
    const nowMs = useSessionListRuntimeDeadlineNowMs(readNextRefresh, nextRunAt !== null);
    const trigger = props.trigger;
    const spentTrigger = trigger && isSpentOnceSchedule(trigger) ? trigger : null;
    const latest = read.rows[0]?.summary;
    const occurrence = spentTrigger === null ? undefined : read.rows.find(({ summary }) => {
        const cause = summary?.origin.kind === 'automation' ? summary.origin.cause : undefined;
        return cause?.kind === 'trigger' && cause.triggerKind === 'schedule' && cause.triggerId === props.triggerId
            && (spentTrigger.revision === undefined || cause.triggerRevision === spentTrigger.revision)
            && cause.evidence.scheduledFor === spentTrigger.schedule?.scheduledAt;
    })?.summary ?? (latest?.origin.kind === 'automation' && latest.origin.cause === undefined ? latest : undefined);
    const spent = spentTrigger ? presentSpentOnceSchedule(spentTrigger, occurrence?.state) : null;
    const matchingDispositions = read.triggerDispositions?.length ? read.triggerDispositions : null;
    const linkedRunIds = React.useMemo(() => new Set(matchingDispositions?.flatMap(entry => entry.runId ? [entry.runId] : [])),
        [matchingDispositions]);
    const listedRunIds = React.useMemo(() => [...new Set([...read.runIds, ...linkedRunIds])], [read.runIds, linkedRunIds]);
    useReportTriggerHistoryRuns(props.automationId, listedRunIds);
    const filteredDispositions = React.useMemo(() => {
        if (!matchingDispositions) return null;
        return matchingDispositions.filter(entry => matchesDispositionFilter(entry, dispositionFilter));
    }, [dispositionFilter, matchingDispositions]);
    const empty = read.rows.length === 0 && matchingDispositions === null && read.status !== 'failed';
    // Use the same admitted Run as the history row when it has loaded since the trigger snapshot.
    const heldRunId = props.hold && 'runId' in props.hold ? props.hold.runId : undefined;
    const holdingRun = heldRunId === undefined ? undefined : runSummariesById.get(heldRunId);
    const held = presentScheduleHold(props.hold, nextRunAt, nowMs, holdingRun);
    // An empty History with a future occurrence says both in one sentence (07 S4), so the next run isn't said twice.
    const emptyWithNext = empty && read.status !== 'loading' && nextRunAt !== null && nextRunAt > nowMs && held === null;
    // A time that has come is the listed Run that waits to start: "Next run pending" would say it once more.
    const dueRunListed = nextRunAt !== null && nextRunAt <= nowMs && read.rows.some(row => row.summary?.state === 'queued');
    const router = useRouter();
    const holdingRunId = held?.runId ?? null;
    const openHoldingRun = useEventCallback(() => {
        if (holdingRunId !== null) router.push(createWorkflowRunRoute({ kind: 'occurrence', automationId: props.automationId,
            runId: holdingRunId }, serverId) as never);
    });
    const webhookGap =
        automation?.enabled && eventTrigger?.enabled && observation?.kind === 'durablePush'
            && eventTrigger.webhookDeliveryAttention === 'historyGap' && !eventTrigger.sourceSetupRequired
            ? PluginEventAutomationHistoryGapResetActionInputV1Schema.safeParse({
                automationId: automation.id, triggerId: eventTrigger.id, triggerRevision: eventTrigger.revision,
                sourceSelectorId: eventTrigger.sourceSelectorId,
            })
            : null;
    const observationNotice: React.ComponentProps<typeof SurfaceFreshnessLine> | null = observationWarning ? {
        testID: `session-work-trigger-history:${props.automationId}-observation`,
        tone: 'warning',
        reason: observationWarning,
        action: offersMcpSettings && mcpSource && otherMcpHomeId ? {
                label: t('capabilities.notice.openMcp'),
                onPress: () => { if (isCurrentRoute()) router.push(mcpServerRoute(mcpSource.serverId, { homeId: otherMcpHomeId }) as never); },
            } : offersMcpSettings && mcpSettingsAvailable && mcpSource !== undefined && (mcpSource !== null || !renewalMachineId) ? {
                label: t('capabilities.notice.openMcp'),
                onPress: () => { if (isCurrentRoute()) router.push((mcpSource ? mcpServerRoute(mcpSource.serverId) : MCP_COLLECTION_ROUTE) as never); },
            } : sourceMachineId && sourceHomeId ? {
                label: t('workflows.triggers.activity.history.openSourceMachine'),
                onPress: () => {
                    if (isCurrentRoute()) router.push(machinePageHref({ door: 'rail',
                        target: { machineId: sourceMachineId, serverId: sourceHomeId } }) as never);
                },
            } : undefined,
    } : null;
    return <View testID={`session-work-trigger-history:${props.automationId}`}
        onLayout={event => { if (event.nativeEvent.layout.width > 0) setOwnWidth(event.nativeEvent.layout.width); }}>
        {automation && accountLifetime ? <AutomationHistoryGapRecoveryAction
            automation={automation} triggerId={props.triggerId} accountLifetime={accountLifetime}
            addressed={addressedLifetime !== null} isCurrentRoute={isCurrentRoute} rereadAutomationStatus={rereadAutomationStatus} /> : null}
        {observationNotice ? webhookGap?.success && accountLifetime
            ? <WebhookHistoryGapNotice key={JSON.stringify(webhookGap.data)} notice={observationNotice} input={webhookGap.data}
                accountLifetime={accountLifetime} rereadAutomationStatus={rereadAutomationStatus} />
            : <SurfaceFreshnessLine {...observationNotice} /> : null}
        {props.pause}
        {/* The hold says why in full: it wraps, and Open run moves beneath it when the row is narrow (R11 M8). */}
        {held ? <Item testID={`session-work-trigger-history:${props.automationId}-held`} title={held.text} mode="info"
            titleLines={0} accessoryLayout="adaptive"
            rightElement={holdingRunId === null ? undefined : <ToolbarButton testID={`session-work-trigger-history:${props.automationId}-open-run`}
                label={t('workflows.events.openRun')} onPress={openHoldingRun} />} />
            : nextRunAt !== null && !emptyWithNext && !dueRunListed ? <Item title={formatNextScheduledRun(nextRunAt, true, nowMs)} mode="info"
                accessibilityLabel={formatNextScheduledRunAccessibilityLabel(nextRunAt, true, nowMs)} /> : null}
        {/* A spent one-time trigger states how it ended once, then the one way on (R12 M12). */}
        {spent ? <Item testID={`session-work-trigger-history:${props.automationId}-once`} mode="info"
            title={spent.line} titleLines={0} subtitle={joinSentences(
                spent.state === 'missed' && occurrence ? formatWorkflowRunMissedCause(occurrence) : null,
                t('workflows.triggers.once.runAgain'))} subtitleLines={0} /> : null}
        {read.status === 'failed' ? <SurfaceFreshnessLine
            tone="warning" reason={t('workflows.destination.history.loadFailedTitle')}
            action={{ label: t('workflows.retry'), onPress: read.retry }} /> : null}
        {empty ? <SurfaceStateCard
            size="line" kind={read.status === 'loading' ? 'loading' : 'empty'}
            title={read.status === 'loading' ? t('common.loading') : emptyWithNext
                ? t('workflows.destination.history.triggerEmpty', { when: formatNextScheduledRunTime(nextRunAt, true, nowMs) })
                : t('workflows.empty.runsTitle')} /> : null}
        {listedRunIds.length === 0 && read.status === 'loaded' && savedTrigger?.kind === 'pluginEvent' && read.accountLifetime
            ? <TriggerEventDiagnostic kind="savedSample" testID={`session-work-trigger-history:${props.automationId}-test-sample`}
                serverId={sourceHomeId ?? null} accountLifetime={read.accountLifetime}
                automationId={props.automationId} triggerId={savedTrigger.id} triggerRevision={savedTrigger.revision} /> : null}
        {/* History's Runs are rows of its page section wherever the section is hosted (the editor's When card,
            a Session's or the Account's triggers): flat on the section's edge, and on a narrow row their name and
            progress wrap rather than clip (QA-LAYOUT H1). */}
        {serverId !== null ? <HistoryRunRows>{read.rows.filter(row => !linkedRunIds.has(row.id)).map(row => <WorkflowRunWindowRow
            key={row.id} row={row} serverId={serverId} accountLifetime={read.accountLifetime}
            fallbackName={props.triggerName} inTriggerHistory
            // The heading states a missed or stopped time whole; "Ran" leaves how it went to the row.
            outcomeStated={(spent?.state === 'missed' || spent?.state === 'stopped') && row.id === occurrence?.id} testID={`session-work-trigger-history-row:${row.id}`} />)}</HistoryRunRows> : null}
        {matchingDispositions !== null && filteredDispositions !== null ? (
            <View style={dispositionStyles.section}>
                <View style={dispositionStyles.chipsRow}>
                    {DISPOSITION_FILTERS.map((filter) => {
                        const count = matchingDispositions.filter((entry) =>
                            matchesDispositionFilter(entry, filter.key),
                        ).length;
                        if (filter.key !== 'all' && count === 0 && dispositionFilter !== filter.key) return null;
                        const active = dispositionFilter === filter.key;
                        return (
                            <Pressable
                                key={filter.key}
                                accessibilityRole="button"
                                accessibilityState={{ selected: active }}
                                testID={`session-work-trigger-history:${props.automationId}-disposition-filter:${filter.key}`}
                                onPress={() => setDispositionFilter(filter.key)}
                                style={[
                                    dispositionStyles.chip,
                                    active ? dispositionStyles.chipActive : null,
                                ]}
                            >
                                <Text
                                    style={[
                                        dispositionStyles.chipLabel,
                                        active ? dispositionStyles.chipLabelActive : null,
                                    ]}
                                >
                                    {t(filter.labelKey)}
                                </Text>
                                <Text
                                    style={[
                                        dispositionStyles.chipCount,
                                        active ? dispositionStyles.chipCountActive : null,
                                    ]}
                                >
                                    {String(count)}
                                </Text>
                            </Pressable>
                        );
                    })}
                </View>

                <View style={dispositionStyles.listSheet}>
                    {filteredDispositions.map((entry, index) => {
                        const linkedSummary = entry.runId ? runSummariesById.get(entry.runId) ?? undefined : undefined;
                        const failedSteps = formatFailedStepsOutcome(entry, linkedSummary);
                        const quietOutcome = failedSteps ? undefined : formatQuietDisposition(entry, linkedSummary, linkedSummary?.where?.machineId ? machineNames[linkedSummary.where.machineId] : undefined);
                        const cause = linkedSummary?.origin.kind === 'automation' ? linkedSummary.origin.cause : undefined;
                        const eventRef = cause?.kind === 'trigger' && cause.triggerKind === 'pluginEvent'
                            ? cause.evidence.eventRef : eventTrigger?.eventRef;
                        const outcomeTitle = failedSteps ?? quietOutcome ?? formatTriggerDispositionTitle(entry);
                        const excerpt = splitDispositionExcerpt(entry);
                        const timeLabel = entry.observedAt > 0 ? formatMoment(entry.observedAt, nowMs) : null;
                        const iconColor = entry.disposition === 'failed' || failedSteps
                            ? theme.colors.state.danger.textForeground
                            : entry.disposition === 'source_unavailable'
                                ? theme.colors.state.warning.textForeground
                                : entry.disposition === 'admitted_ran'
                                    ? theme.colors.text.secondary
                                    : theme.colors.text.tertiary;
                        const outcomeStyle = entry.disposition === 'failed' || failedSteps
                            ? dispositionStyles.outcomeDanger
                            : entry.disposition === 'source_unavailable'
                                ? dispositionStyles.outcomeWarning
                                : entry.disposition === 'admitted_ran'
                                    ? dispositionStyles.outcomeText
                                    : dispositionStyles.outcomeMuted;

                        const rowTestId = `session-work-trigger-history:${props.automationId}-disposition:${entry.id}`;
                        const linkedRunId = entry.runId;
                        const open = openOverrides.get(entry.id) ?? entry.disposition === 'failed';
                        const folderArrival = Boolean(eventRef && isFolderFileArrivedEventRefV1(eventRef));
                        const openRun = linkedRunId && serverId !== null ? <ToolbarButton
                            testID={`${rowTestId}-open-run`} label={t('workflows.events.openRun')}
                            onPress={() => router.push(createWorkflowRunRoute({ kind: 'occurrence',
                                automationId: entry.automationId, runId: linkedRunId }, serverId) as never)} /> : null;

                        return (
                            <View
                                key={entry.id}
                                testID={rowTestId}
                                style={index > 0 ? dispositionStyles.rowDivider : null}
                            >
                                <Pressable
                                    testID={`${rowTestId}-toggle`}
                                    accessibilityRole="button"
                                    accessibilityState={{ expanded: open }}
                                    accessibilityHint={t('workflows.triggers.activity.history.showWhy')}
                                    onPress={() => toggleDisposition(entry)}
                                    style={[dispositionStyles.row, !isWide ? dispositionStyles.rowNarrow : null]}
                                >
                                    <View style={dispositionStyles.iconWrap}>
                                        <Icon
                                            name={failedSteps ? 'warning-circle' : getDispositionIcon(entry.disposition)}
                                            size={16}
                                            color={iconColor}
                                        />
                                    </View>

                                    {isWide ? (
                                        <View style={dispositionStyles.outcomeColumn}>
                                            <Text style={outcomeStyle} numberOfLines={failedSteps ? 2 : 1}>
                                                {outcomeTitle}
                                            </Text>
                                        </View>
                                    ) : null}

                                    <View style={dispositionStyles.bodyColumn}>
                                        {!isWide ? (
                                            <Text style={outcomeStyle} numberOfLines={failedSteps ? 2 : 1}>
                                                {outcomeTitle}
                                            </Text>
                                        ) : null}
                                        {excerpt.subject ? (
                                            <Text style={dispositionStyles.subjectText} numberOfLines={2}>
                                                {excerpt.subject}
                                            </Text>
                                        ) : null}
                                        {open && linkedRunId && folderArrival ? (
                                            <DispositionEventContent automationId={entry.automationId} runId={linkedRunId}
                                                accountLifetime={read.accountLifetime} folderArrival />
                                        ) : null}
                                        {excerpt.detail && !quietOutcome ? (
                                            <Text style={dispositionStyles.detailText} numberOfLines={2}>
                                                {excerpt.detail}
                                            </Text>
                                        ) : null}
                                    </View>

                                    <View style={dispositionStyles.trailing}>
                                        {timeLabel ? (
                                            <Text style={dispositionStyles.timeText}>{timeLabel}</Text>
                                        ) : null}
                                        <Icon
                                            name={open ? 'caret-down' : 'caret-right'}
                                            size={12}
                                            color={theme.colors.text.tertiary}
                                        />
                                    </View>
                                </Pressable>
                                {open ? (
                                    <View style={[dispositionStyles.why, isWide ? dispositionStyles.whyWide : null]}>
                                        <DispositionChain entry={entry} quietOutcome={quietOutcome} failedSteps={failedSteps} retriesObservation={retriesObservation}
                                            testID={`${rowTestId}-chain`} />
                                        {entry.disposition === 'source_unavailable' && entry.reasonCode === NO_COMPUTER_REASON && read.accountLifetime ? (
                                            <MissedIssueLine automationId={entry.automationId} dispositionId={entry.id}
                                                accountLifetime={read.accountLifetime} testID={`${rowTestId}-issue`} />
                                        ) : null}
                                        {linkedRunId && eventRef && entry.contentLocked && !folderArrival ? (
                                            <DispositionEventContent automationId={entry.automationId} runId={linkedRunId}
                                                accountLifetime={read.accountLifetime} folderArrival={false} />
                                        ) : null}
                                        {linkedRunId && read.accountLifetime ? <DispositionRunDetails
                                            key={linkedRunId} runId={linkedRunId} automationId={entry.automationId} failed={entry.disposition === 'failed'}
                                            accountLifetime={read.accountLifetime}
                                            testID={rowTestId} serverId={serverId} openRun={openRun} /> : openRun}
                                    </View>
                                ) : null}
                            </View>
                        );
                    })}
                </View>
            </View>
        ) : null}
        {read.hasMore ? <ToolbarButton testID={`session-work-trigger-history:${props.automationId}-loadMore`}
            label={t(read.loadMoreFailed ? 'workflows.retry' : 'workflows.destination.history.loadMore')}
            busy={read.loadingMore} disabled={read.loadingMore} onPress={read.loadMore} /> : null}
    </View>;
});

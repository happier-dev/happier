import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import * as React from 'react';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { sameStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { ActionIdSchema, REPORTS_BOARD_DIGEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isHappierCloudHomeOrigin } from '@happier-dev/cli-common/happierCloud';
import { isAgentInitiatedApprovalRequiredByDefault } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { isRecord } from '@happier-dev/protocol/common/records';
import { HappierFieldRow, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { AutomationScheduleTriggerInput } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import type { TriggerTargetV1} from '@happier-dev/protocol/workflows/triggers/triggerTargetV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows';
import { resolveEffectiveActionInputFields } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import type { AutomationRunPluginEventTriggerEvidenceV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import type { PluginEventAutomationSetupSeed } from '@/components/automations/editor/pluginEventAutomationSetup';
import type { PluginEventAutomationEditSeed } from '@/sync/domains/automations/pluginEventAutomationEditSeed';

import { RoundButton, RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { DropdownMenu, STATED_FIELD_MENU_MIN_WIDTH_PX, type DropdownMenuFooterNote, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { FieldValueItem } from '@/components/ui/forms/FieldValueItem';
import { FIELD_BOX_METRICS } from '@/components/ui/forms/fieldBox';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Item } from '@/components/ui/lists/Item';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover } from '@/components/ui/popover';
import { Tooltip } from '@/components/ui/overlays/Tooltip';
import { PhoneSheetPushContext, usePhoneSheetPush, type PhoneSheetPushStack } from '@/components/ui/popover/phoneSheetPush';
import { Text } from '@/components/ui/text/Text';
import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { useMachinePreset } from '@/components/settings/machines/managed/useMachinePresets';
import { resolveWorkflowProblemPresentation, type WorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { useActiveServerAccountScope, useSessionReferenceTarget } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import { ActionInputFields } from '@/components/sessions/actions/ActionInputFields';
import { BoardDigestInputFields, isBoardDigestCallerInput } from '@/components/boards/digest/BoardDigestInputs';
import { MissingRegistryAgentNotice } from '@/components/settings/agents/add/MissingRegistryAgentNotice';
import { SessionAuthoringControls } from '@/components/sessions/authoring/controls/SessionAuthoringControls';
import { useModelCatalogMachineId } from '@/components/sessions/modelPicker/useModelCatalogMachineId';
import { useSessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/useSessionAuthoringControlFacts';
import { readWorkflowEngineChoiceV1, resolveWorkflowStepSelectionV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { withWorkflowAuthoringEngineFields } from '@/sync/domains/workflows/workflowAuthoringEngineSelection';
import { useActionFieldOptionsForMachine } from '@/components/sessions/actions/useSessionActionFieldOptions';
import { findWorkflowActionSpec } from '@/components/workflows/presentation/workflowActionCatalog';
import { useWorkflowActionCatalog } from '@/components/workflows/presentation/useWorkflowActionCatalog';
import { useWorkflowExistingSessionOptions } from '@/components/workflows/screens/useWorkflowExistingSessionOptions';
import { resolveWorkflowSessionChoice, WORKFLOW_SESSION_RETRY_ITEM_ID, workflowSessionMenuState, workflowSessionOptionState } from '@/components/workflows/presentation/workflowSessionChoice';
import { workflowSessionOptionRow } from '@/components/workflows/presentation/workflowSessionOptionRow';
import { useSessionDisplayNameSource } from '@/sync/store/hooks';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { type WorkflowRunInputFieldState } from '@/sync/domains/workflows/workflowAuthoring';

const LazyWorkflowRunInputs = retryableLazy(async () => ({
    default: (await import('@/components/workflows/run/WorkflowRunComposer')).WorkflowRunInputs,
}));

import { SessionLifecycleFilterFields } from './SessionLifecycleFilterFields';
import { presentScheduleHold, type ScheduleHold } from './scheduleHoldPresentation';
import { describeTriggerSteps } from './sessionTriggerGroups';
import { formatWorkflowConditionSentence } from '../presentation/workflowConditionPresentation';
import { formatNextScheduledRunTime, readNextScheduledRunRefreshAtMs, formatTriggerSummary } from './formatTriggerSummary';
import {
    NOTIFY_ME_ACTION_ID,
    TRIGGER_THEN_KINDS,
    buildTriggerDefinition,
    buildInitialTriggerDefinition,
    buildTriggerTarget,
    readTriggerThen,
    readScheduleWhen,
    projectSessionTriggerWorkflowInputFields,
    buildSessionTriggerWorkflowInputs,
    createDefaultThen,
    createDefaultWhen,
    carryPullRequestApprovalProfile,
    isSessionLifecycleWhen,
    type SessionTriggerWhenKind,
    type ExecutableTriggerFormValue,
    readNotificationSendTo,
    writeNotificationSendTo,
    type NotificationSendTo,
    type TriggerFormValue,
    type TriggerRunsIn,
    type TriggerThenKind,
    type TriggerThenValue,
    type TriggerWhenValue,
} from './sessionTriggerForm';
import { createWorkflowTriggerStartWhen, readWorkflowTriggerStartId } from './workflowTriggerStarts';
import { formatOnceScheduleInstant, formatScheduleTimeInput, readOnceDateTimeBound, resolveOnceSchedule } from './triggerSchedule';
import { LocalDateTimeEditor } from '@/components/ui/dateTime/LocalDateTimeEditor';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useTriggerScheduleCommands } from './useTriggerScheduleCommands';
import { ScheduleTimeZoneField } from './ScheduleTimeZoneField';
import { useProposedScheduleOccurrence } from './useProposedScheduleOccurrence';
import { useScheduleNextDates } from './useScheduleNextDates';
import { formatNotificationSendTo, useNotificationSendToChoice } from './useNotificationSendToChoice';
import { useNotifyMeChannelOptions, useTriggerWorkflowDefinition, type SendToOption } from './useTriggerThenOptions';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { SessionTriggerPullRequestPicker } from './SessionTriggerPullRequestPicker';
import { WorkflowExamplesSection } from '../library/WorkflowExamplesSection';
import type { WorkflowReferenceOption } from '../presentation/workflowReferenceOptions';
import { TriggerPluginEventRows } from './TriggerPluginEventRows';
import { EventSourceApprovalProfile } from '@/components/automations/editor/EventSourceApprovalProfile';
import { TriggerApprovalHostContext, type TriggerApprovalHost } from './triggerApprovalHost';
import { WorkflowRequesterDisclosure } from '../presentation/WorkflowRequesterDisclosure';

/** A choice the popover lists but cannot offer here, with the reason it says instead. */
export type TriggerKindAvailability = Readonly<Partial<Record<SessionTriggerWhenKind, string>>>;

export type TriggerWorkflowOption = WorkflowReferenceOption;

type ActionApproval = 'ask' | 'automatic';
type ScheduledActionOperands = Readonly<{
    then: Extract<TriggerThenValue, { kind: 'doAction' }>;
    project: WorkflowRunsOnTargetV1 | null;
}>;

type TriggerPopoverBaseProps = Readonly<{
    /** Lends this editor's controls to the currently mounted page. */
    currentUiContextCommandScope?: string;
    anchorRef: React.RefObject<View | React.ComponentRef<typeof View> | null>;
    onRequestClose: () => void;
    testID: string;
    /** A rail editor stays within its scroll viewport. */
    boundaryRef?: React.ComponentProps<typeof Popover>['boundaryRef'];
    /** The kinds **When** offers, in order; an entry in `unavailableKinds` is listed with its reason. */
    whenKinds: readonly SessionTriggerWhenKind[];
    changeWhen?: (next: SessionTriggerWhenKind, previous: TriggerWhenValue) => TriggerWhenValue | undefined;
    /** Keep authored inputs when only another part of a saved trigger changes. */
    preserveUneditedWorkflowInputs?: boolean;
    unavailableKinds?: TriggerKindAvailability;
    /** The contextual Session a new lifecycle kind listens to; placement can remain Account-scoped. */
    sessionId: string | null;
    /** The trigger set's placement, independent of its lifecycle source Session. Defaults to the context. */
    scope?: 'session' | 'account';
    pullRequestLinks?: readonly Readonly<{ repository: string; number: number }>[];
    /** `null` adds a new trigger. */
    initial: TriggerFormValue | Readonly<{ when: Extract<TriggerWhenValue, { kind: 'schedule' }>; enabled: boolean; then?: never }> | null;
    workflowOptions: readonly TriggerWorkflowOption[];
    /** The Workflow already committed by this open Activity form. */
    fixedWorkflow?: Pick<TriggerWorkflowOption, 'ref' | 'title'>;
    /** False when this Account's library cannot supply the trigger's target Home. Built-ins stay local. */
    libraryWorkflowsAvailable?: boolean;
    /**
     * Whether **Then** is offered. A workflow's own trigger always runs that workflow, so its popover
     * has none (07 S4) and its write carries no target.
     */
    showThen?: boolean;
    scheduledActionApproval?: Readonly<{
        project: WorkflowRunsOnTargetV1 | null;
        askByDefault?: boolean;
        saved?: ScheduledActionOperands & Readonly<{ approval: ActionApproval; askOnEdit: boolean }>;
    }>;
    /** A placement with a fixed zone for recurring schedules shows the same zone it submits. */
    recurringScheduleTimezone?: string;
    recurringOnly?: boolean;
    /** The title of a new trigger's popover; defaults to "New trigger". */
    newTitle?: string;
    /** What a new trigger is about (the Data View it was opened from), before the line under the title. */
    subject?: string;
    /** The line under the title (a saved trigger's next occurrence), when its owner knows it. */
    subtitle?: string;
    /** A saved occurrence from the scheduler. Hidden as soon as this schedule draft differs. */
    savedNextRunAt?: number | null;
    /** Why that saved occurrence waits for an earlier run, from the same trigger set read. */
    savedScheduleHold?: ScheduleHold;
    /** A retained Automation that cannot be edited remains visible with its owner's refusal. */
    submitRefusal?: string;
    /** The last occurrence's recorded refusal leaves the schedule editable. */
    savedScheduleProblem?: WorkflowProblemPresentation | null;
    /** Opens the file that refusal is about. */
    onOpenFile?: () => void;
    /**
     * The owning editor controls this saved schedule; this surface still presents its placement.
     * `canTurnOn`: it is only off, so its Turn on stays.
     */
    readOnly?: Readonly<{ notice: string; canTurnOn?: true }>;
    /** What is already saved beside a new trigger: a section of its own above the form, which keeps its title. */
    savedSection?: Readonly<{ title: string; content: React.ReactNode }>;
    /** Whose words a refused save uses: a Data View schedule's own. */
    problemScope?: 'schedule';
    /**
     * The Home already saved this new schedule but it isn't running yet. The form gives way to the saved
     * schedule, and submitting retries that one instead of saving another.
     */
    committedSchedule?: Readonly<{
        schedule: AutomationScheduleTriggerInput['schedule'];
        startsAt: number;
        retry: () => Promise<void | false>;
    }>;
    /** What is being created is read once, at submit: an edit made while it saves would be lost, so the form is locked. */
    lockWhileSubmitting?: boolean;
    /** A pushed host editor shares this shell and preserves the trigger draft underneath it. */
    pushedPage?: TriggerPopoverPushedPage;
    /** Reviewed legacy edit: opening never writes; the disclosure stays above the rows. */
    submitNotice?: string;
    /** Explicit consent uses Save rather than the usual Done; a new one that creates a Workflow says Create. */
    submitLabel?: string;
    /** A retained manual Automation has no firing definition; saving must not invent one, and Delete removes the whole set. */
    manual?: boolean;
    onRunNow?: () => Promise<void>;
    /**
     * Turn a saved trigger on or off from its settings, where a Workflow's other settings live (Q7: a
     * Library row carries no switch). The owner writes it and closes the popover.
     */
    onToggleEnabled?: Readonly<{ enabled: boolean; onPress: () => void }>;
    onHistory?: () => void;
    /** A new trigger's starting When (the "When this turn finishes…" entry binds it to that turn). */
    initialWhen?: TriggerWhenValue;
    /** Contextual Action targets prefill the existing Action fields without creating a trigger. */
    initialActionTargets?: readonly TriggerTargetV1[];
    actionChoices?: ActionChoices;
    /** A new trigger's starting Then ("Add to a workflow…" starts on Run a workflow); defaults to Send a prompt. */
    initialThenKind?: TriggerThenKind;
    /** A new trigger's starting prompt, for a Then that starts on Send a prompt. */
    initialPrompt?: string;
    initialEventSeed?: PluginEventAutomationSetupSeed;
    /** Whether opening with `initialEventSeed` jumps straight into the pushed Event editor. Defaults to `Boolean(initialEventSeed)`. */
    autoOpenEventEditor?: boolean;
    initialEventEditSeed?: PluginEventAutomationEditSeed;
    onEditSeedApplied?: React.ComponentProps<typeof TriggerPluginEventRows>['onEditSeedApplied'];
    /**
     * The Machine whose options an Action's fields and "A session…" read: the session's own Machine,
     * or the trigger set's Runs on Machine.
     */
    machineId?: string | null;
    /** Where the chosen project's Runs start, when that isn't its own computer. */
    sessionPlacement?: WorkflowRunsOnTargetV1['sessionPlacement'];
    directory?: string | null;
    serverId?: string | null;
    accountLifetime?: ServerAccountScopeLifetime | null;
    /** The saved set this trigger belongs to: a profile chosen for all of its triggers wins over this one's. */
    triggerSet?: TriggerApprovalHost['triggerSet'];
    /** The exact saved row, whose private source configuration is read only when editing it. */
    eventEdit?: Readonly<{ automationId: string; triggerId: string }>;
    /** Route-local retained observation for a non-executing draft test. Never re-admitted. */
    activityEvent?: AutomationRunPluginEventTriggerEvidenceV1;
    /** Host rows under When (the set's Runs on), and after Then (a workflow's Inputs and Roles). */
    setRows?: React.ReactNode | ((when: TriggerWhenValue, onChange: (next: TriggerWhenValue) => void) => React.ReactNode);
    afterRows?: React.ReactNode | ((when: TriggerWhenValue) => React.ReactNode);
    /** False while a host row the write needs (Runs on) is unresolved. */
    hostComplete?: boolean;
    /**
     * Save as workflow (F1; 07 S16b): opens these steps as a new workflow to review. Offered for a
     * saved trigger whose Then holds its own steps; nothing changes until that workflow is saved.
     */
    onSaveAsWorkflow?: (target: TriggerTargetV1) => void;
    /** Writes the trigger through its owner; a rejection keeps the popover and its edits. */
    onDelete?: () => Promise<void | false>;
    /**
     * The popover frame the editor opens in. Defaults to a popover hanging from the launching row;
     * a host with its own popover owner (the composer's chip pickers) passes that owner's shell.
     */
    shell?: React.ComponentType<TriggerPopoverShellProps>;
}>;

export type TriggerPopoverShellProps = Readonly<{
    anchorRef: React.RefObject<View | React.ComponentRef<typeof View> | null>;
    boundaryRef?: React.ComponentProps<typeof Popover>['boundaryRef'];
    onRequestClose: () => void;
    open: true;
    autoFocusOnOpen: true;
    phonePresentation: 'sheet';
    sheetHeaderAction?: React.ReactNode;
    sheetSubtitle?: string;
    accessibilityLabel?: string;
    maxWidthCap: number;
    maxHeightCap: number;
    /** `placement` is reported only by a shell whose side can vary; it points the surface's arrow. */
    children: (args: Readonly<{
        maxHeight: number;
        placement?: 'top' | 'bottom' | 'left' | 'right';
        presentation: 'popover' | 'sheet';
    }>) => React.ReactNode;
}>;

export function TriggerAnchoredPopoverShell(props: TriggerPopoverShellProps): React.ReactElement {
    return (
        <Popover
            {...props}
            placement="bottom"
            // Keep both steps on the launching row's edge. Side-auto placement put the event
            // step over the document when the settings pane had no room to its right.
            portal={{ web: { target: 'body' }, native: true, matchAnchorWidth: false, anchorAlign: 'end' }}
            // The Rail bounds its editor. Other T1 editors keep their designed width over the page.
            boundaryRef={props.boundaryRef ?? null}
            flip={props.boundaryRef ? false : undefined}
            // A designed panel keeps its size and stays inside the window (the shared `shift` fit): hung
            // above its row it never starts above the window's top, so its title and Done stay reachable (R13).
            fit={props.boundaryRef ? 'shift-to-top' : 'shift'}
        >
            {({ maxHeight, placement, presentation }) => props.children({
                maxHeight,
                placement,
                presentation: presentation === 'sheet' ? 'sheet' : 'popover',
            })}
        </Popover>
    );
}

type TriggerPopoverWrite<Trigger> = Readonly<{
    trigger: Trigger;
    target: ReturnType<typeof buildTriggerTarget>;
    inputs: Readonly<Record<string, JsonValue>>;
    observationOnly?: Readonly<{ kind: 'observationOnly' }>;
    actionApproval?: ActionApproval;
}>;

export type TriggerPopoverProps = TriggerPopoverBaseProps & (
    | Readonly<{ creatingSession?: false;
        onSubmit: (value: ExecutableTriggerFormValue, write: TriggerPopoverWrite<ReturnType<typeof buildTriggerDefinition>>, context?: ActionExecutorContext) => Promise<void | false> }>
    | Readonly<{ creatingSession: true; sessionId: null;
        onSubmit: (value: ExecutableTriggerFormValue, write: TriggerPopoverWrite<ReturnType<typeof buildInitialTriggerDefinition>>, context?: ActionExecutorContext) => Promise<void | false> }>
);

/** The popover is exactly as wide as its content, so no empty band sits beside the rows (lab T1). */
// T1's content width plus the canonical page-row insets, rather than charging the insets to its controls.
const EMPTY_SEND_TO_OPTIONS: readonly SendToOption[] = Object.freeze([]);
export const TRIGGER_POPOVER_WIDTH = 380 + 2 * PAGE_LIST_METRICS.rowPaddingHorizontalPx;
// A form taller than the popover scrolls under its foot; the fades and the shared edge chevron say there is more.
const TRIGGER_POPOVER_EDGE_FADES = { top: true, bottom: true, size: 18 } as const;
const CLOCK_FIELD_STYLE = { minWidth: 0, width: FIELD_BOX_METRICS.triggerMinWidthPx } as const;

const styles = StyleSheet.create((theme) => ({
    // One text edge for the title, the rows and the foot (lab T1): the popover owns its inset, so its
    // rows add no second page margin and their titles start on the line its title and History start on.
    surface: {
        width: TRIGGER_POPOVER_WIDTH,
        maxWidth: '100%',
        // The foot's own inset (s16 below), so title, rows and foot share one edge.
        paddingHorizontal: theme.space.s16,
    },
    foot: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: theme.space.s8,
        // On the rows' text edge, under one hairline (lab T1): a form taller than the popover scrolls
        // above this line, so a row it cuts reads as more to scroll rather than a clipped field.
        marginHorizontal: theme.space.s16,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.default,
        paddingTop: theme.space.s12,
        paddingBottom: theme.space.s16,
    },
    footEnd: {
        marginLeft: 'auto',
        flexDirection: 'row',
        gap: theme.space.s8,
    },
    deleteLabel: { color: theme.colors.state.danger.textForeground },
    failure: {
        color: theme.colors.state.danger.textForeground,
        width: '100%',
    },
    // The pushed page's Back keeps its own width at the page's leading edge, never a full-width bar.
    back: { paddingTop: theme.space.s12, alignItems: 'flex-start' },
}));



// The form is narrow even on desktop. Its layout follows the window, not the list's page breakpoint.
/**
 * A phone stacks every field beneath its label. Elsewhere a field stays beside its label while the
 * row's own adaptive rule says it fits, and moves beneath it when it does not (a select sized to its
 * longest choice is wider than the half of this popover's row that an inline control is held to).
 */
function useTriggerFieldLayout() {
    return useViewportClass() === 'compact' ? 'stacked' as const : 'adaptive' as const;
}

function whenDescription(kind: TriggerWhenValue['kind'], sessionScoped: boolean): string | undefined {
    switch (kind) {
        case 'turnEnds':
        case 'needsYou':
        case 'sessionArchived':
        case 'sessionStarts':
        case 'contextNearLimit':
        case 'usageLimitOrAuthFailed':
        case 'sessionIdle':
        case 'costThresholdReached':
        case 'sessionPrUpdated':
        case 'turnCommitted':
        case 'turnTestsFailed':
        case 'planProposed':
        case 'prComment':
        case 'pluginEvent':
            return t(`workflows.triggers.kindDescription.${kind}`);
        // "Continues this session on a schedule" is a session trigger's; a workflow or Account
        // schedule runs its own target, which its rows already say.
        case 'schedule':
            return sessionScoped ? t(`workflows.triggers.kindDescription.${kind}`) : undefined;
        case 'ciFailed':
        case 'runLifecycle':
        case 'action':
            return undefined;
    }
}

/** A field select row: the canonical `DropdownMenu` item trigger, opened from its own row. */
export function FieldSelect(props: Readonly<{
    currentUiContextCommandScope?: string;
    testID: string;
    title: string;
    subtitle?: string;
    /** A long list (the Actions catalog) filters as you type. */
    search?: boolean;
    items: readonly DropdownMenuItem[];
    selectedId: string | null;
    /** The stored value's name when no choice stands for it (a Then this form does not write). */
    selectedLabel?: string;
    onSelect: (id: string) => void;
    onOpenChange?: (open: boolean) => void;
    stackField?: boolean;
    /** The menu's line when it has no rows. Null hides it while a footer explains the state. */
    emptyLabel?: string | null;
    footerNote?: DropdownMenuFooterNote;
    footer?: React.ReactNode;
    /** An option that acts in place (a retry) and leaves the menu open on its result. */
    keepsOpen?: (id: string) => boolean;
    /** The stored value no longer resolves: the field wears the invalid border instead of looking chosen. */
    invalid?: boolean;
    /** The choices are longer than their narrow field (names somebody gave, a month's days): the menu opens at a readable width. */
    listsNames?: boolean;
}>) {
    const [open, setOpen] = React.useState(false);
    const scope = props.currentUiContextCommandScope;
    const select = (id: string) => { if (!props.keepsOpen?.(id)) setOpen(false); props.onSelect(id); };
    const commands = useCurrentUiContextLocalCommands(scope === undefined ? [] : [
        { key: 'open', title: props.title, description: `${scope}.open`, invoke: () => setOpen(true) },
        { key: 'close', title: t('common.close'), description: `${scope}.close`, invoke: () => setOpen(false) },
        { key: 'select', title: props.title, description: JSON.stringify({ control: `${scope}.select`,
            selectedId: props.selectedId, input: { id: 'option id' }, options: props.items.map(({ id, title, disabled }) => ({ id, title, disabled: disabled === true })) }),
            invoke: input => {
                if (!isRecord(input) || typeof input.id !== 'string') return false;
                const item = props.items.find(candidate => candidate.id === input.id);
                if (!item || item.disabled) return false;
                select(item.id);
            } },
    ], { foregroundOverlay: true, contextKey: scope });
    React.useEffect(() => {
        if (!props.onOpenChange) return;
        props.onOpenChange(open);
        return () => props.onOpenChange?.(false);
    }, [open, props.onOpenChange]);
    const accessoryLayout = useTriggerFieldLayout();
    return (
        <DropdownMenu
            testID={props.testID}
            open={open}
            onOpenChange={scope === undefined ? setOpen : next => { void commands.invoke(next ? 'open' : 'close'); }}
            items={props.items}
            selectedId={props.selectedId}
            {...(props.keepsOpen === undefined ? {} : { closeOnSelect: false })}
            {...(props.emptyLabel === undefined ? {} : { emptyLabel: props.emptyLabel })}
            {...(props.footerNote === undefined ? {} : { footerNote: props.footerNote })}
            footer={props.footer}
            onSelect={scope === undefined ? select : id => { void commands.invoke('select', { id }); }}
            // A description wraps; a truncated consequence is no consequence.
            itemTrigger={{
                title: props.title,
                ...(props.subtitle === undefined ? {} : { subtitle: props.subtitle }),
                ...(props.selectedLabel === undefined ? {} : { detailFormatter: selected => selected?.title ?? props.selectedLabel ?? null }),
                ...(props.invalid ? { field: { invalid: true } } : {}),
                itemProps: { subtitleLines: 0, accessoryLayout: props.stackField ? 'stacked' : accessoryLayout },
            }}
            {...(props.search ? { search: true } : {})}
            {...(props.listsNames ? { matchTriggerWidth: false, maxWidthCap: STATED_FIELD_MENU_MIN_WIDTH_PX, popoverAnchorAlign: 'end' as const } : {})}
        />
    );
}

/** Steps this form does not write keep their name, and say what the form leaves out: the one step's condition, or how many there are. */
function describeKeptThen(target: TriggerTargetV1): Readonly<{ selectedLabel: string; subtitle?: string }> {
    const selectedLabel = describeTriggerSteps(target);
    const blocks = target.kind === 'inline' ? target.definition.blocks : [];
    const only = blocks.length === 1 ? blocks[0] : undefined;
    if (target.kind === 'inline' && only && 'onlyWhen' in only && only.onlyWhen !== undefined) return { selectedLabel,
        subtitle: t('workflows.page.inspector.onlyWhenSentence', { condition: formatWorkflowConditionSentence(target.definition, only.onlyWhen) }) };
    return blocks.length > 1 ? { selectedLabel, subtitle: t('workflows.triggers.row.steps', { count: blocks.length }) } : { selectedLabel };
}

/**
 * The one trigger popover (FIN 04 §5.4–§5.5; 07 S4, S16, S16b; lab `editor-T1/T2`): title = the
 * summary, **When** (the kinds), the kind's own rows, **Then** with its four choices and their rows,
 * and a foot with history, Run now and **Delete trigger**, or **Cancel** and **Add trigger** for a new
 * one. Session and Account triggers differ only in the kinds offered and the write their host makes.
 */
export function TriggerPopover(props: TriggerPopoverProps): React.ReactElement {
    const Shell = props.shell ?? TriggerAnchoredPopoverShell;
    const scope = useActiveServerAccountScope();
    const originServerId = props.serverId ?? scope?.serverId;
    const contextualServerId = resolvePortableServerIdentityForRoutingId(originServerId);
    function seedContextualWhen(value: TriggerWhenValue): TriggerWhenValue | null {
        if (props.creatingSession || props.sessionId === null || !isSessionLifecycleWhen(value) || value.subject !== undefined) return value;
        return contextualServerId === null ? null
            : { ...value, subject: { kind: 'session', serverId: contextualServerId, sessionId: props.sessionId } };
    }
    const isNew = props.initial === null && props.submitRefusal === undefined;
    const [savedWhen] = React.useState(() => props.initial?.when);
    const [when, setWhen] = React.useState<TriggerWhenValue>(() => {
        const initial = props.initialWhen ?? createDefaultWhen(props.whenKinds[0] ?? 'turnEnds', props.pullRequestLinks);
        return savedWhen ?? seedContextualWhen(initial) ?? initial;
    });
    const displayedWhen = when.kind === 'schedule' && when.once === undefined && props.recurringScheduleTimezone
        ? { ...when, timezone: props.recurringScheduleTimezone } : when;
    const contextualWhen = isNew ? seedContextualWhen(displayedWhen) : displayedWhen;
    function changeWhenKind(kind: SessionTriggerWhenKind): void {
        const customized = props.changeWhen?.(kind, when);
        if (customized !== undefined) {
            setWhen(customized);
            return;
        }
        const next = carryPullRequestApprovalProfile(createDefaultWhen(kind, props.pullRequestLinks), when, savedWhen);
        if (isSessionLifecycleWhen(when) && isSessionLifecycleWhen(next)) {
            const startId = readWorkflowTriggerStartId(next);
            setWhen(startId === null ? next : createWorkflowTriggerStartWhen(startId, when) ?? next);
        } else {
            const seeded = savedWhen?.kind === kind && isSessionLifecycleWhen(savedWhen)
                ? savedWhen
                : seedContextualWhen(next);
            if (seeded !== null) setWhen(seeded);
        }
    }
    const triggerScope = props.creatingSession ? 'session' : props.scope ?? (props.sessionId !== null ? 'session' : 'account');
    // Standalone Account enrollment has no executable target. A Session or
    // saved workflow's trigger still belongs to its host's execution contract.
    const allowsObservationOnly = triggerScope === 'account' && props.showThen !== false;
    const observationOnly = allowsObservationOnly && when.kind === 'pluginEvent' ? when.observationOnly : undefined;
    const [draftThen, setThen] = React.useState<TriggerThenValue>(() => props.initial?.then
        ?? (props.initialActionTargets?.[0] ? readTriggerThen(props.initialActionTargets[0], { kind: 'detached_run' })
            : props.initialPrompt === undefined ? createDefaultThen(props.initialThenKind ?? 'sendPrompt') : { kind: 'sendPrompt', prompt: props.initialPrompt }));
    const savedThen = React.useRef(draftThen).current;
    const fixedWorkflowRef = props.fixedWorkflow?.ref;
    const then = React.useMemo<TriggerThenValue>(() => fixedWorkflowRef !== undefined
        && (draftThen.kind !== 'runWorkflow' || draftThen.ref !== fixedWorkflowRef)
        ? { kind: 'runWorkflow', ref: fixedWorkflowRef, inputs: {} } : draftThen, [draftThen, fixedWorkflowRef]);
    const enabled = props.initial?.enabled ?? true;
    const [pending, setPending] = React.useState(false);
    const [failure, setFailure] = React.useState<WorkflowProblemPresentation | null>(null);
    const refusedPresetId = failure?.code === 'placement_preset_managed_by_other_member' && props.sessionPlacement?.kind === 'preset'
        ? props.sessionPlacement.presetId : '';
    const { state: { value: refusedPreset } } = useMachinePreset(refusedPresetId ? originServerId ?? '' : '', refusedPresetId);
    // Happier Cloud keeps a schedule for one of the person's computers only while their Account is encrypted.
    const cloudScheduleRefused = failure?.code === 'broker_operation_unavailable' && when.kind === 'schedule'
        && props.sessionPlacement?.kind !== 'preset'
        && isHappierCloudHomeOrigin(getServerProfileById(originServerId ?? '')?.serverUrl ?? '');
    const scheduleNeedsEncryption = useAccountEncryptionMode({ enabled: cloudScheduleRefused, binding: props.accountLifetime }) === 'plain';
    const [rawInputText, setRawInputText] = React.useState<Readonly<Record<string, string>>>({});
    const [examplesOpen, setExamplesOpen] = React.useState(false);
    const [eventEditing, setEventEditing] = React.useState(props.autoOpenEventEditor ?? Boolean(props.initialEventSeed));
    const workflow = useTriggerWorkflowDefinition(!observationOnly && then.kind === 'runWorkflow' ? then.ref : null,
        props.libraryWorkflowsAvailable !== false, props.accountLifetime);
    const inlineDefinition = props.showThen !== false && !observationOnly && then.kind === 'kept' && then.target.kind === 'inline' ? then.target.definition : null;
    const trigger = React.useMemo(() => props.manual || props.creatingSession || contextualWhen === null ? null
        : buildTriggerDefinition({ when: contextualWhen, enabled, sessionId: props.sessionId }), [props.manual, props.creatingSession, props.sessionId, contextualWhen, enabled]);
    const initialTrigger = React.useMemo(() => props.creatingSession ? buildInitialTriggerDefinition({ when, enabled }) : null,
        [props.creatingSession, when, enabled]);
    const displayedTrigger = props.creatingSession ? initialTrigger : trigger;
    const schedule = displayedTrigger?.kind === 'schedule' ? displayedTrigger.schedule : undefined;
    const inputFields = React.useMemo(() => projectSessionTriggerWorkflowInputFields({
        when,
        schedules: schedule === undefined ? undefined : [schedule],
        inputs: inlineDefinition?.inputs ?? workflow.definition?.inputs ?? [],
        definition: inlineDefinition ?? workflow.definition ?? undefined,
        values: then.kind === 'runWorkflow' || then.kind === 'kept' ? then.inputs : {},
        rawTextValues: rawInputText,
        ...(props.sessionId && originServerId ? { originSession: {
            serverId: originServerId, sessionId: props.sessionId,
        } } : {}),
        deferOriginSessionDefault: props.creatingSession === true,
        manual: props.manual,
    }), [when, schedule, inlineDefinition, workflow.definition, then, rawInputText, props.sessionId, props.creatingSession, props.manual, originServerId]);
    const changeThen = (next: TriggerThenValue) => {
        if (next.kind !== then.kind || (next.kind === 'runWorkflow' && then.kind === 'runWorkflow' && next.ref !== then.ref)) {
            setRawInputText({});
        }
        const actionDefault = next.kind === 'doAction' ? props.initialActionTargets?.map(target => readTriggerThen(target))
            .find(value => value.kind === 'doAction' && value.actionId === next.actionId) : undefined;
        setThen(next.kind === 'doAction' && actionDefault?.kind === 'doAction'
            ? { ...next, input: { ...actionDefault.input, ...next.input } } : next);
    };

    const sessionScoped = triggerScope === 'session';
    const showThen = props.showThen ?? true;
    const needsTarget = showThen && !observationOnly;
    const notifyChannels = useNotifyMeChannelOptions(
        needsTarget && then.kind === 'notifyMe' && props.submitRefusal === undefined && props.pushedPage === undefined
            && (!eventEditing || when.kind !== 'pluginEvent'),
        props.accountLifetime,
    );
    const notifyChannelFailure = notifyChannels.result?.kind === 'failed' ? notifyChannels.result : null;
    const workflowReadFailure = then.kind === 'runWorkflow' && workflow.status === 'failed'
        ? { message: t('workflows.loadFailedBody'), retry: workflow.retry } : null;
    // A failed read of the destinations stays under Send to, which keeps its place (R13).
    const sendToProblem = notifyChannelFailure ? resolveWorkflowProblemPresentation(notifyChannelFailure.error).message : '';
    const sendToFailure = notifyChannelFailure
        ? {
            message: resolveActionExecutionErrorMessage(
                notifyChannelFailure.error instanceof WorkflowActionError
                    ? { errorCode: notifyChannelFailure.error.rawCode, details: notifyChannelFailure.error.rawDetails }
                    : notifyChannelFailure.error,
                sendToProblem,
                // A target refusal carries its exact reason; the Workflow owner words it.
                { closedCodesOnly: true, targetUnavailableMessage: sendToProblem },
            ),
            retry: notifyChannels.retry,
        }
        : null;
    const target = needsTarget ? buildTriggerTarget(then, triggerScope) : null;
    const [approvalDraft, setApprovalDraft] = React.useState<'ask' | ScheduledActionOperands>();
    const scheduledApproval = props.scheduledActionApproval;
    const actionId = scheduledApproval && !props.manual && needsTarget && when.kind === 'schedule' && then.kind === 'doAction'
        ? ActionIdSchema.safeParse(then.actionId) : null;
    const approvalOperands = scheduledApproval && then.kind === 'doAction' && actionId?.success
        && isAgentInitiatedApprovalRequiredByDefault(actionId.data)
        ? { then, project: scheduledApproval.project } : null;
    const matchesOperands = (basis: ScheduledActionOperands) => approvalOperands !== null
        && sameStrictJsonValue(approvalOperands.then, basis.then) && sameStrictJsonValue(approvalOperands.project, basis.project);
    const savedApproval = scheduledApproval?.saved;
    const editedServiceJob = savedApproval?.askOnEdit === true && !matchesOperands(savedApproval);
    const requiresExactApproval = scheduledApproval?.askByDefault === true || savedApproval?.askOnEdit === true;
    const defaultApproval = scheduledApproval?.askByDefault || editedServiceJob ? 'ask' : savedApproval?.approval ?? 'automatic';
    const approval = approvalDraft === undefined ? defaultApproval
        : approvalDraft === 'ask' || requiresExactApproval && !matchesOperands(approvalDraft) ? 'ask' : 'automatic';
    // Leave the owner's implicit consent alone unless the person chooses a different mode.
    const actionApproval = approvalOperands !== null && (scheduledApproval?.askByDefault || editedServiceJob
        || approval !== (savedApproval?.approval ?? 'automatic')) ? approval : undefined;
    const runDefinition = target?.kind === 'inline' ? target.definition : workflow.definition;
    const approvalHost = React.useMemo(() => ({ definition: runDefinition, triggerSet: props.triggerSet }),
        [runDefinition, props.triggerSet]);
    const promptDestination = useSessionReferenceTarget(
        needsTarget && then.kind === 'sendPrompt' && then.runsIn?.kind === 'session' ? then.runsIn.sessionId : '', originServerId,
    );
    const unavailableWhen = when.kind === 'runLifecycle' || when.kind === 'action' ? undefined : props.unavailableKinds?.[when.kind];
    const refused = props.submitRefusal !== undefined || failure?.code === 'legacy_conversion_unsupported';
    // Saved forms may omit the private definition. Retain their When until the user
    // changes it; only a changed When needs to build a replacement definition.
    const whenUnchanged = when === savedWhen;
    const committedSchedule = props.committedSchedule;
    const locked = props.lockWhileSubmitting === true && pending && !committedSchedule;
    const complete = committedSchedule !== undefined || !props.readOnly && !refused && props.pushedPage === undefined && (whenUnchanged || props.manual || displayedTrigger !== null) && (!needsTarget || (target !== null && !promptDestination.deleted)) && unavailableWhen === undefined
        && (observationOnly || props.hostComplete !== false) && (!needsTarget || then.kind !== 'runWorkflow'
            || (workflow.status === 'ready' && !inputFields.some((field) => field.blocking)))
        && (inlineDefinition === null || !inputFields.some((field) => field.blocking));
    const title = props.submitRefusal !== undefined ? props.newTitle ?? t('workflows.triggers.legacy.reviewRequired') : isNew
        ? props.newTitle ?? t('workflows.triggers.popover.newTrigger')
        : props.manual ? t('workflows.triggers.summary.manual')
            : displayedTrigger === null ? when.kind === 'pluginEvent'
                ? when.eventRef ? formatTriggerSummary({ kind: 'pluginEvent', eventRef: when.eventRef }) : t('workflows.triggers.kind.pluginEvent')
                : t('workflows.triggers.summary.schedule') : formatTriggerSummary(displayedTrigger);

    const run = React.useCallback((operation: () => Promise<void | false>, close = true) => {
        if (pending) return;
        setPending(true);
        setFailure(null);
        return operation()
            .then((result) => { if (close && result !== false) props.onRequestClose(); })
            .catch((error: unknown) => setFailure(resolveWorkflowProblemPresentation(error, props.problemScope)))
            .finally(() => setPending(false));
    }, [pending, props]);

    const submit = (context?: ActionExecutorContext) => {
        if (!complete) return;
        if (committedSchedule) return run(committedSchedule.retry);
        if (observationOnly && whenUnchanged) {
            props.onRequestClose();
            return;
        }
        // Confirmation freezes relative text into one instant. Save failures, retries and the
        // workflow's later Save retain this instant rather than starting the delay again.
        const submittedTrigger = props.manual || props.creatingSession ? null : buildTriggerDefinition({ when: contextualWhen ?? when, enabled, sessionId: props.sessionId });
        const submittedInitialTrigger = props.creatingSession ? buildInitialTriggerDefinition({ when, enabled }) : null;
        if (!props.manual && !whenUnchanged && (props.creatingSession ? submittedInitialTrigger : submittedTrigger) === null) return;
        const submittedSchedule = submittedTrigger?.kind === 'schedule' ? submittedTrigger.schedule
            : submittedInitialTrigger?.kind === 'schedule' ? submittedInitialTrigger.schedule : null;
        const submittedWhen = submittedSchedule?.kind === 'once' ? readScheduleWhen(submittedSchedule) : contextualWhen ?? when;
        if (submittedWhen !== when && (!props.recurringScheduleTimezone || submittedSchedule?.kind === 'once')) setWhen(submittedWhen);
        const preserveInputs = props.preserveUneditedWorkflowInputs && draftThen === savedThen
            && Object.keys(rawInputText).length === 0;
        const inputs = observationOnly ? {} : preserveInputs && then.kind === 'runWorkflow' ? then.inputs
            : then.kind === 'runWorkflow' || inlineDefinition !== null ? buildSessionTriggerWorkflowInputs({ when,
            fields: inputFields, declarations: inlineDefinition?.inputs ?? workflow.definition?.inputs ?? [],
            retainedInputs: then.kind === 'runWorkflow' || then.kind === 'kept' ? then.inputs : {} })
            : then.kind === 'kept' ? then.inputs : {};
        const submittedThen = then.kind === 'runWorkflow' || then.kind === 'kept' ? { ...then, inputs } : then;
        const value = { when: submittedWhen, then: submittedThen, enabled };
        return run(() => props.creatingSession
            ? props.onSubmit(value, { trigger: submittedInitialTrigger, target, inputs }, context)
            : props.onSubmit(value, { trigger: submittedTrigger, target, inputs,
                ...(observationOnly ? { observationOnly } : {}),
                ...(actionApproval === undefined ? {} : { actionApproval }),
            }, context));
    };
    const scheduleUnchanged = when.kind === 'schedule' && savedWhen?.kind === 'schedule'
        && when.expression === savedWhen.expression && when.timezone === savedWhen.timezone && when.everyMs === savedWhen.everyMs
        && when.once?.scheduledAt === savedWhen.once?.scheduledAt && when.once?.date === savedWhen.once?.date
        && when.once?.time === savedWhen.once?.time && when.once?.relative === savedWhen.once?.relative;
    // A monthly rule names its next dates, so a saved one is read too.
    const namesDates = when.kind === 'schedule' && when.schedule?.repeat === 'monthlyWeekday';
    // A refused trigger has no schedule to edit, so there is no occurrence to promise.
    const preview = useProposedScheduleOccurrence(enabled && !committedSchedule && props.submitRefusal === undefined && (!scheduleUnchanged || namesDates) && props.pushedPage === undefined
        && displayedTrigger?.kind === 'schedule' ? displayedTrigger.schedule : null, props.accountLifetime);
    const nextRunAt = enabled && scheduleUnchanged ? props.savedNextRunAt ?? null
        : preview?.status === 'ready' ? preview.nextRunAt : null;
    const readNextRefresh = React.useCallback((nowMs: number) => readNextScheduledRunRefreshAtMs(nextRunAt, nowMs), [nextRunAt]);
    const nowMs = useSessionListRuntimeDeadlineNowMs(readNextRefresh, nextRunAt !== null && props.pushedPage === undefined);
    const scheduleError = preview?.status === 'invalid_schedule' ? t('workflows.triggers.popover.invalidSchedule') : null;
    const cronError = displayedWhen.kind === 'schedule' && displayedWhen.schedule === null
        && displayedTrigger?.kind === 'schedule' && displayedTrigger.schedule.kind === 'cron' ? scheduleError : null;
    // A monthly schedule's own row says why its dates are missing.
    const previewSubtitle = preview?.status === 'failed' ? namesDates ? null : preview.message
        : preview?.status === 'loading' ? t('common.loading') : cronError === null ? scheduleError : null;
    // A saved schedule that isn't running has no occurrence to promise; its rows name its start time.
    const nextLine = committedSchedule ? undefined : nextRunAt === null ? previewSubtitle ?? props.subtitle : t('workflows.triggers.popover.nextOccurrence', {
        time: formatNextScheduledRunTime(nextRunAt, enabled, nowMs, scheduleUnchanged ? presentScheduleHold(props.savedScheduleHold, nextRunAt, nowMs) : null),
    });
    const subtitle = joinHappierFacts(props.subject, nextLine) || undefined;
    const failureMessage = props.submitRefusal ?? (failure === null ? null : failure.code === 'legacy_conversion_unsupported'
        // The saved schedule's own notice says what happened; only the reason is new.
        || committedSchedule ? failure.message : `${t('workflows.triggers.section.saveFailed')} ${refusedPreset
            ? t('workflows.triggers.custody.refusals.presetManagedByOtherMemberNamed', { preset: refusedPreset.name })
            : scheduleNeedsEncryption ? t('workflows.triggers.custody.refusals.scheduleNeedsEncryption') : failure.message}`);
    const problemMessage = failureMessage ?? props.savedScheduleProblem?.message ?? null;
    const commandScope = props.currentUiContextCommandScope;
    const commands = useCurrentUiContextLocalCommands(commandScope === undefined ? [] : [{
        key: 'submit', title: props.submitLabel ?? t('workflows.triggers.popover.done'),
        description: JSON.stringify({ control: `${commandScope}.submit`, complete: Boolean(complete), pending }),
        invoke: (_input, context) => { if (!complete || pending) return false; return submit(context); },
    }], { foregroundOverlay: true, contextKey: commandScope });
    const handleSubmit = commandScope === undefined ? () => submit() : () => { void commands.invoke('submit'); };

    const whenItems: DropdownMenuItem[] = props.whenKinds.map((kind) => {
        const reason = props.unavailableKinds?.[kind];
        return {
            id: kind,
            testID: `${props.testID}-when:${kind}`,
            title: t(`workflows.triggers.kind.${kind}`),
            ...(reason === undefined ? {} : { subtitle: reason, disabled: true }),
        };
    });
    const whenOptions = props.whenKinds.map((kind) => {
        const reason = props.unavailableKinds?.[kind];
        const label = kind === 'needsYou' ? t('workflows.filters.needsYou') : t(`workflows.triggers.kind.${kind}`);
        return { id: kind, label, ...(reason === undefined ? {} : { unavailableReason: reason }) };
    });
    const thenItems: DropdownMenuItem[] = [...TRIGGER_THEN_KINDS.map((kind) => ({
        id: kind,
        testID: `${props.testID}-then:${kind}`,
        title: t(`workflows.triggers.then.${kind}`),
    })), { id: 'example', testID: `${props.testID}-examples`, title: t('workflows.examples.title') }];
    const completion = props.readOnly ? <TextLinkButton testID={`${props.testID}-close`}
        label={t('common.close')} onPress={props.onRequestClose} /> : <TextLinkButton testID={`${props.testID}-submit`}
        label={pending ? t('common.loading') : props.submitLabel ?? t('workflows.triggers.popover.done')}
        disabled={!complete || pending} onPress={handleSubmit} />;

    return (
        <Shell
            // Each step reuses the overlay's focus/close owner; the parent keeps the form draft.
            key={eventEditing ? 'event' : 'trigger'}
            open
            phonePresentation="sheet"
            sheetHeaderAction={!isNew && !eventEditing && !props.pushedPage && failureMessage === null ? completion : undefined}
            sheetSubtitle={eventEditing || props.pushedPage || props.savedSection ? undefined : unavailableWhen ?? subtitle}
            accessibilityLabel={props.pushedPage?.title ?? (eventEditing ? t('workflows.triggers.popover.configureEvent') : props.savedSection?.title ?? title)}
            anchorRef={props.anchorRef}
            boundaryRef={props.boundaryRef}
            maxWidthCap={TRIGGER_POPOVER_WIDTH}
            maxHeightCap={640}
            autoFocusOnOpen
            onRequestClose={props.onRequestClose}
        >
            {({ maxHeight, placement, presentation }) => <TriggerApprovalHostContext.Provider value={approvalHost}><TriggerPushedPageHost page={props.pushedPage} presentation={presentation}
                renderPage={(page, sheetHeaderBack) => (
                // Its own scroller: reusing the form's kept the form's scroll offset and hid Back and the title (D13).
                <FloatingOverlay key="pushed-page" maxHeight={maxHeight} scrollEnabled edgeFades={TRIGGER_POPOVER_EDGE_FADES} surfaceChrome="theme" arrow={placement ? { placement } : false}>
                    <ListPresentationProvider value="page" pageInsets="contained">
                        <View style={styles.surface}>
                            {sheetHeaderBack ? null : <View style={styles.back}><ToolbarButton testID={`${props.testID}-back`}
                                label={t('common.back')} onPress={page.onBack} /></View>}
                            {/* A phone sheet already names the pushed page in its header; the section repeats no title. */}
                            <ItemGroup title={presentation === 'sheet' ? undefined : page.title} surface="none">{page.content}</ItemGroup>
                        </View>
                    </ListPresentationProvider>
                </FloatingOverlay>
            )}>{!props.readOnly && eventEditing && when.kind === 'pluginEvent' ? (
                <TriggerPluginEventRows testID={props.testID} when={when} onChange={setWhen}
                    machineId={props.machineId ?? null} serverId={props.serverId ?? null} initialEventSeed={props.initialEventSeed}
                    accountLifetime={props.accountLifetime}
                    initialEventEditSeed={props.initialEventEditSeed}
                    onEditSeedApplied={props.onEditSeedApplied}
                    eventEdit={props.eventEdit} activityEvent={props.activityEvent} allowsObservationOnly={allowsObservationOnly}
                    editing onEditingChange={setEventEditing} editorMaxHeight={maxHeight} />
            ) : (
                // The floating theme surface every popover shares (DESIGN.md floating glass).
                <FloatingOverlay maxHeight={maxHeight} scrollEnabled edgeFades={TRIGGER_POPOVER_EDGE_FADES} surfaceChrome="theme" arrow={placement ? { placement } : false} footer={<RoundButtonSizeScope size="small" presentation="uniform"><View style={styles.foot}>
                            {problemMessage === null ? null : <Text testID={`${props.testID}-failure`} accessibilityLiveRegion="polite" style={styles.failure}>{problemMessage}</Text>}
                            {!isNew && failureMessage !== null && props.submitRefusal === undefined ? <View>{completion}</View> : null}
                            {isNew ? (
                                <>
                                    <RoundButton size="small" display="inverted"
                                        testID={`${props.testID}-cancel`}
                                        title={t(committedSchedule ? 'common.close' : 'workflows.triggers.popover.cancel')}
                                        onPress={props.onRequestClose}
                                    />
                                    <View style={styles.footEnd}>
                                        <RoundButton
                                            testID={`${props.testID}-submit`}
                                            size="small"
                                            title={committedSchedule ? t('common.retry') : props.submitLabel ?? t('workflows.triggers.popover.addTrigger')}
                                            disabled={!complete}
                                            loading={pending}
                                            onPress={handleSubmit}
                                        />
                                    </View>
                                </>
                            ) : (
                                <>
                                    {props.onOpenFile ? <RoundButton size="small" display="secondary" testID={`${props.testID}-open-file`}
                                        title={t('workflows.triggers.row.openFile')} onPress={props.onOpenFile} /> : null}
                                    {props.onHistory ? <RoundButton size="small" display="inverted" testID={`${props.testID}-history`}
                                        title={t("workflows.destination.history.title")} onPress={props.onHistory} /> : null}
                                    {props.onRunNow ? <RoundButton size="small" display="secondary" testID={`${props.testID}-run-now`}
                                        title={t('workflows.editor.runNow')} disabled={pending || props.onToggleEnabled?.enabled === false}
                                        onPress={() => run(props.onRunNow!, false)} /> : null}
                                    {props.onToggleEnabled && (!props.readOnly || props.readOnly.canTurnOn || props.onToggleEnabled.enabled) ? <RoundButton size="small" display="inverted" testID={`${props.testID}-toggle`}
                                        title={t(props.onToggleEnabled.enabled ? 'workflows.triggers.popover.turnOff' : 'workflows.triggers.popover.turnOn')}
                                        disabled={pending} onPress={props.onToggleEnabled.onPress} /> : null}
                                    {props.onDelete ? (
                                        <View style={styles.footEnd}>
                                            {/* Last and quiet, as T1 draws it: red words, no outline beside Run now. */}
                                            <RoundButton size="small" display="inverted"
                                                textStyle={styles.deleteLabel}
                                                testID={`${props.testID}-delete`}
                                                title={t(props.manual ? 'workflows.page.deleteWorkflow' : 'workflows.triggers.popover.deleteTrigger')}
                                                disabled={pending}
                                                onPress={() => run(props.onDelete!)}
                                            />
                                        </View>
                                    ) : null}
                                </>
                            )}
                        </View></RoundButtonSizeScope>}>
                    <ListPresentationProvider value="page" pageInsets="contained">
                    <View testID={props.testID} style={styles.surface} pointerEvents={locked ? 'none' : undefined}
                        {...(Platform.OS === 'web' && locked ? { inert: true } : {})}>
                        {/* The popover is a configuration page (07 §3 Sections): its title is the
                            summary, its description the next occurrence, and Done is its one primary,
                            beside the title (lab T1). */}
                        {/* The popover is the surface: its rows sit on it directly, with no card inside it (lab T1). */}
                        {/* Done stays on the title line beside the next occurrence (lab T1), never dropped beneath it. */}
                        {/* A phone sheet's header names its first section: the saved ones, or else the form. */}
                        {props.savedSection ? <ItemGroup testID={`${props.testID}-saved`} header={presentation === 'sheet' ? 'none' : 'section'} surface="none"
                            title={presentation === 'sheet' ? undefined : props.savedSection.title}>{props.savedSection.content}</ItemGroup> : null}
                        <ItemGroup
                            header={presentation === 'sheet' && !props.savedSection ? 'none' : 'section'}
                            surface="none"
                            title={presentation === 'sheet' && !props.savedSection ? undefined : title}
                            {...(unavailableWhen !== undefined ? { description: unavailableWhen }
                                : subtitle === undefined ? {} : { description: subtitle })}
                            {...(isNew || presentation === 'sheet' || failureMessage !== null ? {} : { action: completion, actionLayout: 'trailing' as const })}
                        >
                            {props.submitNotice ? <Item mode="info" title={props.submitNotice} titleLines={0} showChevron={false} /> : null}
                            {committedSchedule ? <>
                                <Item testID={`${props.testID}-committed`} mode="info" title={t('workflows.triggers.hosted.scheduleSavedNotRunning')} titleLines={0} showChevron={false} />
                                <Item testID={`${props.testID}-committed-schedule`} mode="info" title={t('workflows.triggers.popover.when')}
                                    subtitle={committedSchedule.schedule.kind === 'cron' ? committedSchedule.schedule.timezone ?? undefined : undefined}
                                    detail={formatTriggerSummary({ kind: 'schedule', schedule: committedSchedule.schedule })} wrapDetail showChevron={false} />
                                {/* A one-time schedule's When row already is its start time. */}
                                {committedSchedule.schedule.kind === 'once' ? null : <Item testID={`${props.testID}-committed-start`} mode="info"
                                    title={t('settingsNotifications.quietHours.startTime')}
                                    detail={formatOnceScheduleInstant(committedSchedule.startsAt)} wrapDetail showChevron={false} />}
                                {typeof props.setRows === 'function' ? props.setRows(when, setWhen) : props.setRows ?? null}
                            </> : props.readOnly ? <>
                                <Item testID={`${props.testID}-read-only`} mode="info" title={props.readOnly.notice} titleLines={0} showChevron={false} />
                                {typeof props.setRows === 'function' ? props.setRows(when, setWhen) : props.setRows ?? null}
                            </> : props.submitRefusal === undefined ? <>
                            {props.manual || when.kind === 'runLifecycle' || when.kind === 'action' ? <Item mode="info" title={t('workflows.triggers.popover.when')}
                                detail={when.kind === 'runLifecycle' || when.kind === 'action' ? formatTriggerSummary(when) : t('workflows.triggers.summary.manual')} showChevron={false} />
                                // Two to four short choices stay visible side by side; longer lists keep the field select.
                                : props.whenKinds.length >= 2 && props.whenKinds.length <= 4 ? <SegmentedChoiceItem<SessionTriggerWhenKind>
                                testID={`${props.testID}-when`}
                                testIDPrefix={`${props.testID}-when`}
                                // The same stacked field anatomy as Repeat beneath it, so the two choices read alike.
                                accessoryLayout="stacked"
                                labelSize="field"
                                title={t('workflows.triggers.popover.when')}
                                {...(whenDescription(when.kind, sessionScoped) === undefined
                                    ? {} : { subtitle: whenDescription(when.kind, sessionScoped) })}
                                options={whenOptions}
                                value={when.kind}
                                onChange={changeWhenKind}
                            /> : <FieldSelect
                                currentUiContextCommandScope={commandScope === undefined ? undefined : `${commandScope}-when`}
                                testID={`${props.testID}-when`}
                                title={t('workflows.triggers.popover.when')}
                                {...(whenDescription(when.kind, sessionScoped) === undefined
                                    ? {} : { subtitle: whenDescription(when.kind, sessionScoped) })}
                                items={whenItems}
                                selectedId={when.kind}
                                onSelect={(id) => {
                                    const kind = props.whenKinds.find((candidate) => candidate === id);
                                    if (kind !== undefined) changeWhenKind(kind);
                                }}
                            />}
                            {displayedTrigger?.kind === 'sessionLifecycle'
                                && (displayedTrigger.policy.kind === 'currentTurn' || displayedTrigger.policy.kind === 'firstMatch') ? <Item
                                testID={`${props.testID}-${displayedTrigger.policy.kind === 'currentTurn' ? 'current-turn' : 'next-time'}`}
                                mode="info" title={t('workflows.triggers.card.howOften')}
                                detail={t(displayedTrigger.policy.kind === 'currentTurn'
                                    ? 'workflows.triggers.card.howOftenKind.thisTurn' : 'workflows.triggers.card.howOftenKind.nextTime')}
                                showChevron={false} /> : null}
                            {!props.manual && displayedWhen.kind === 'schedule' ? <ScheduleRows testID={props.testID}
                                currentUiContextCommandScope={commandScope} when={displayedWhen} cronError={cronError} preview={preview}
                                recurringTimezoneFixed={props.recurringScheduleTimezone !== undefined} recurringOnly={props.recurringOnly}
                                onChange={next => setWhen(next.kind === 'schedule' && next.once === undefined && when.kind === 'schedule'
                                    && props.recurringScheduleTimezone ? { ...next, timezone: when.timezone } : next)} /> : null}
                            {!props.manual && isSessionLifecycleWhen(when) ? <Item
                                title={t('automations.form.trigger.eventFilter')} accessoryLayout="stacked" showChevron={false}
                                rightElement={<SessionLifecycleFilterFields when={when} onChange={setWhen} />} /> : null}
                            {!props.manual && when.kind === 'pluginEvent' ? <TriggerPluginEventRows
                                testID={props.testID} when={when} onChange={setWhen} machineId={props.machineId ?? null}
                                serverId={props.serverId ?? null} eventEdit={props.eventEdit} activityEvent={props.activityEvent} initialEventSeed={props.initialEventSeed}
                                accountLifetime={props.accountLifetime}
                                initialEventEditSeed={props.initialEventEditSeed}
                                onEditSeedApplied={props.onEditSeedApplied}
                                allowsObservationOnly={allowsObservationOnly} onEditingChange={setEventEditing} /> : null}
                            {(when.kind === 'prComment' || when.kind === 'ciFailed') && props.sessionId !== null ? (
                                <SessionTriggerPullRequestPicker
                                    testID={`${props.testID}-pull-request`}
                                    sessionId={props.sessionId}
                                    serverId={props.accountLifetime === undefined ? props.serverId : props.accountLifetime?.scope.serverId ?? null}
                                    selection={when.pullRequest}
                                    onSelect={(pullRequest) => setWhen({ ...when, pullRequest })}
                                />
                            ) : null}
                            {(when.kind === 'prComment' || when.kind === 'ciFailed') && when.defaultApprovalProfileId !== undefined && props.accountLifetime ? (
                                <EventSourceApprovalProfile testID={`${props.testID}-approval-profile`} strangersCanWrite={false} scope={props.accountLifetime.scope}
                                    value={when.defaultApprovalProfileId} onChange={(defaultApprovalProfileId) => setWhen({ ...when, defaultApprovalProfileId })} />
                            ) : null}
                            {observationOnly ? null : typeof props.setRows === 'function' ? props.setRows(when, setWhen) : props.setRows ?? null}
                            {needsTarget ? (
                                <>
                                    {props.fixedWorkflow !== undefined ? (
                                        <Item testID={`${props.testID}-then`} title={t('workflows.triggers.then.label')}
                                            detail={t('workflows.triggers.then.runWorkflow')} showChevron={false} />
                                    ) : (
                                        <FieldSelect
                                            testID={`${props.testID}-then`}
                                            title={t('workflows.triggers.then.label')}
                                            {...(then.kind === 'sendPrompt' && sessionScoped ? { subtitle: t('workflows.triggers.then.sendPromptDescription') }
                                                : then.kind === 'kept' ? describeKeptThen(then.target) : {})}
                                            items={thenItems}
                                            selectedId={then.kind === 'kept' ? null : then.kind}
                                            onSelect={(id) => {
                                                if (id === 'example') { setExamplesOpen(true); return; }
                                                const kind = TRIGGER_THEN_KINDS.find((candidate) => candidate === id);
                                                if (kind !== undefined) changeThen(createDefaultThen(kind));
                                            }}
                                        />
                                    )}
                                    {examplesOpen && props.fixedWorkflow === undefined ? <WorkflowExamplesSection opensDraft={false} onUse={(example) => {
                                        setRawInputText({});
                                        setExamplesOpen(false);
                                        changeThen({ kind: 'kept', target: { kind: 'inline', definition: example.definition }, inputs: {} });
                                    }} /> : null}
                                    <ThenRows
                                        testID={props.testID}
                                        then={then}
                                        onChange={changeThen}
                                        actionChoices={props.actionChoices}
                                        workflowOptions={props.workflowOptions}
                                        fixedWorkflowTitle={props.fixedWorkflow?.title}
                                        sendToOptions={notifyChannels.result?.kind === 'failed' ? EMPTY_SEND_TO_OPTIONS : notifyChannels.result?.options ?? EMPTY_SEND_TO_OPTIONS}
                                        sendToFailure={sendToFailure}
                                        scope={triggerScope}
                                        accountScope={props.accountLifetime === null ? null : props.accountLifetime?.scope}
                                        machineId={props.machineId ?? null}
                                        sessionPlacement={props.sessionPlacement}
                                        serverId={props.serverId ?? null}
                                        directory={props.directory ?? null}
                                        workflowFields={inputFields}
                                        nextRunAt={nextRunAt}
                                        rawInputText={rawInputText}
                                        onChangeInputText={(name, text) => setRawInputText((current) => ({ ...current, [name]: text }))}
                                        onChangeInputValue={(name, value) => {
                                            setRawInputText((current) => {
                                                const { [name]: _previous, ...rest } = current;
                                                return rest;
                                            });
                                            if (then.kind !== 'runWorkflow' && then.kind !== 'kept') return;
                                            const { [name]: _previous, ...rest } = then.inputs;
                                            setThen({ ...then, inputs: value === undefined ? rest : { ...rest, [name]: value } });
                                        }}
                                        pending={pending}
                                    />
                                    {then.kind === 'runWorkflow' && workflow.status === 'loading' ? (
                                        <Item title={t('common.loading')} mode="info" />
                                    ) : null}
                                    {workflowReadFailure ? (
                                        <Item title={t('workflows.loadFailedTitle')} subtitle={workflowReadFailure.message}
                                            detail={t('workflows.retry')} onPress={workflowReadFailure.retry} />
                                    ) : null}
                                    {/* Its own steps open as a workflow to review: a destination, so a row
                                        under the steps that says what happens, not one more foot button. No
                                        icon: one would shift every row of the popover onto an icon column. */}
                                    {!isNew && props.onSaveAsWorkflow && target?.kind === 'inline' ? (
                                        <Item
                                            testID={`${props.testID}-save-as-workflow`}
                                            title={t('workflows.triggers.popover.saveAsWorkflow')}
                                            subtitle={t('workflows.triggers.popover.saveAsWorkflowDescription')}
                                            onPress={() => {
                                                props.onSaveAsWorkflow?.(target);
                                                props.onRequestClose();
                                            }}
                                        />
                                    ) : null}
                                </>
                            ) : null}
                            {approvalOperands !== null ? <SegmentedChoiceItem<ActionApproval>
                                title={t('inbox.approvals')} testIDPrefix="scheduled-action-approval" value={approval}
                                onChange={choice => setApprovalDraft(choice === 'ask' ? 'ask' : approvalOperands)}
                                options={[
                                    { id: 'ask', label: t('settingsApiTokens.grant.deployApproval.ask') },
                                    { id: 'automatic', label: t('settingsApiTokens.grant.deployApproval.automatic') },
                                ]} />
                                : props.manual || observationOnly || then.kind === 'sendPrompt'
                                || when.kind === 'pluginEvent' || when.kind === 'prComment' || when.kind === 'ciFailed' ? null
                                : <Item testID={`${props.testID}-steps-dont-ask`} mode="info" title={t('workflows.triggers.popover.stepsDontAsk')}
                                    titleLines={0} showChevron={false} />}
                            {typeof props.afterRows === 'function' ? props.afterRows(when) : props.afterRows ?? null}
                            </> : null}
                        </ItemGroup>
                        {/* Placement rows already present this review; Session hosts supply only their Machine. */}
                        {!props.setRows && !observationOnly ? <WorkflowRequesterDisclosure machineId={props.machineId}
                            serverId={props.serverId} accountLifetime={props.accountLifetime} retention="trigger" /> : null}

                    </View>
                    </ListPresentationProvider>
                </FloatingOverlay>
            )}</TriggerPushedPageHost></TriggerApprovalHostContext.Provider>}
        </Shell>
    );
}

type TriggerPopoverPushedPage = Readonly<{ title: string; onBack: () => void; content: React.ReactNode }>;

/**
 * A page pushed over the trigger form (its History, its roles). In a phone sheet it pushes into the
 * sheet's own stack, so the sheet's header leads with Back and names it, and the form stays mounted
 * under it; an anchored popover shows it in place of the form, under a Back row.
 */
function TriggerPushedPageHost(props: Readonly<{
    page: TriggerPopoverPushedPage | undefined;
    presentation: 'sheet' | 'popover';
    renderPage: (page: TriggerPopoverPushedPage, sheetHeaderBack: boolean) => React.ReactNode;
    children: React.ReactNode;
}>): React.ReactElement {
    const stack = React.useContext(PhoneSheetPushContext);
    const pushes = props.presentation === 'sheet' && stack !== null;
    // The form keeps its place whichever way the page shows, so a popover turning into a sheet keeps its rows.
    return <>
        {pushes ? <TriggerSheetPushedPage page={props.page} stack={stack} renderPage={props.renderPage} /> : null}
        {pushes || props.page === undefined ? props.children : props.renderPage(props.page, false)}
    </>;
}

function TriggerSheetPushedPage(props: Readonly<{
    page: TriggerPopoverPushedPage | undefined;
    stack: PhoneSheetPushStack;
    renderPage: (page: TriggerPopoverPushedPage, sheetHeaderBack: boolean) => React.ReactNode;
}>): null {
    const { page, renderPage } = props;
    usePhoneSheetPush({
        stack: props.stack,
        open: page !== undefined,
        title: page?.title,
        onRequestClose: page?.onBack,
        render: () => page === undefined ? null : renderPage(page, true),
    });
    return null;
}

/** Repeat's six choices in one row beside the label (lab agents-at-work, story 4). */
const REPEATS_BESIDE_WIDTH = 436;

/** The fields that stand beside their labels share one width; a longer value widens its own. */
const BESIDE_FIELD_STYLE = { minWidth: 174, maxWidth: '100%' } as const;

/** A field beside its label on every screen, a phone too. */
export function BesideField(props: Readonly<{ testID?: string; title: string; children: React.ReactNode }>) {
    return <Item testID={props.testID} title={props.title} showChevron={false} accessoryLayout="inline" accessoryMaxWidth="row"
        rightElement={<View style={BESIDE_FIELD_STYLE}>{props.children}</View>} />;
}

/** A short choice in such a field. */
export function BesideSelect(props: Readonly<Pick<React.ComponentProps<typeof ValueFieldSelect>, 'testID' | 'items' | 'selectedId' | 'onSelect' | 'onOpenChange' | 'keepsOpen' | 'emptyLabel' | 'invalid'> & { title: string }>) {
    const { title, ...field } = props;
    return <BesideField title={title}><ValueFieldSelect fill {...field} label={title} /></BesideField>;
}

/** Repeat · Day · At, or the expression a schedule was written with when it is not a simple one. */
export function ScheduleRows(props: Readonly<{
    currentUiContextCommandScope?: string;
    recurringTimezoneFixed?: boolean;
    recurringOnly?: boolean;
    cronError?: string | null;
    /** The host's own read of this draft's next occurrences; without one a monthly schedule reads its dates here. */
    preview?: ReturnType<typeof useProposedScheduleOccurrence>;
    /** Every field stands beside its label, Repeats too; a phone then draws Repeats as one select. */
    fieldsBeside?: true;
    testID: string;
    when: Extract<TriggerWhenValue, Readonly<{ kind: 'schedule' }>>;
    onChange: (next: TriggerWhenValue) => void;
    /** A flow sheet can pair its destination with the schedule's first field. */
    pairedField?: React.ReactElement;
}>) {
    const { when } = props;
    const triggerFieldLayout = useTriggerFieldLayout();
    const stackField = props.pairedField !== undefined;
    const accessoryLayout = stackField ? 'stacked' : props.fieldsBeside ? 'inline' : triggerFieldLayout;
    const schedule = when.schedule;
    const commands = useTriggerScheduleCommands(props);
    const nextDates = useScheduleNextDates(when, props.preview);
    const repeatField = props.fieldsBeside && (commands.useRepeatSelect || triggerFieldLayout === 'stacked') ? <BesideSelect
        testID={`${props.testID}-repeat`} title={t('workflows.triggers.popover.repeat')}
        items={commands.repeatOptions.map(option => ({ id: option.id, title: option.label }))}
        selectedId={commands.repeatValue} onSelect={commands.changeRepeat} /> : stackField || commands.useRepeatSelect ? <FieldSelect
        testID={`${props.testID}-repeat`}
        title={t('workflows.triggers.popover.repeat')}
        stackField={stackField}
        items={commands.repeatOptions.map(option => ({ id: option.id, title: option.label }))}
        selectedId={commands.repeatValue} onSelect={commands.changeRepeat} /> : <SegmentedChoiceItem
        {...(props.fieldsBeside ? { besideWidth: REPEATS_BESIDE_WIDTH } : { accessoryLayout: 'stacked' as const, labelSize: 'field' as const })} testIDPrefix={`${props.testID}-repeat`}
        title={t('workflows.triggers.popover.repeat')} value={commands.repeatValue}
        onChange={commands.changeRepeat} options={commands.repeatOptions} />;
    const repeatRow = props.pairedField === undefined ? repeatField
        : <HappierFieldRow stack="narrow">{repeatField}{props.pairedField}</HappierFieldRow>;
    if (when.once !== undefined) {
        // A retained occurrence may already be done; only edited fields must choose a future instant.
        return <>
            {repeatRow}
            <Item title={t('workflows.triggers.popover.at')} subtitle={when.timezone ?? undefined}
                accessoryLayout="stacked" showChevron={false}
                rightElement={<LocalDateTimeEditor nowMs={readOnceDateTimeBound(when.once)}
                    value={when.once} onChange={commands.changeOnceDateTime} testIDPrefix={`${props.testID}-once`}
                    labels={{ date: t('sessionsList.reminders.dateLabel'), time: t('sessionsList.reminders.timeLabel'),
                        pastInstant: t('sessionsList.reminders.futureTimeRequired') }} />} />
            <FieldValueItem testID={`${props.testID}-relative`} accessoryLayout={accessoryLayout}
                title={t('workflows.triggers.once.relative')} subtitle={t('workflows.triggers.once.relativeHint')}
                value={when.once.relative} onCommit={commands.commitRelative} autoCapitalize="none"
                error={when.once.relative.trim() && resolveOnceSchedule(when.once) === null ? t('workflows.triggers.once.relativeInvalid') : null} />
        </>;
    }
    const timezoneRow = when.everyMs !== undefined ? null : <Item title={t('workflows.triggers.popover.timezone')} showChevron={false}
        accessoryLayout={accessoryLayout} {...(props.fieldsBeside ? { accessoryMaxWidth: 'row' as const } : {})}
        {...(props.recurringTimezoneFixed ? { detail: commands.timezone } : {
            rightElement: props.fieldsBeside
                ? <View style={BESIDE_FIELD_STYLE}><ScheduleTimeZoneField testID={`${props.testID}-timezone`} fill value={commands.timezone} onChange={commands.changeTimezone} /></View>
                : <ScheduleTimeZoneField testID={`${props.testID}-timezone`} value={commands.timezone} onChange={commands.changeTimezone} />,
        })} />;
    const UnitSelect = props.fieldsBeside ? BesideSelect : FieldSelect;
    if (commands.interval !== null) {
        return <>{repeatRow}
            <FieldValueItem accessoryLayout={accessoryLayout} testID={`${props.testID}-period`}
                title={t('workflows.triggers.popover.interval.period')} kind="integer"
                value={commands.interval.amount} onCommit={commands.commitIntervalAmount} />
            <UnitSelect testID={`${props.testID}-unit`} title={t('workflows.triggers.popover.interval.unit')} {...(props.fieldsBeside ? {} : { stackField })}
                selectedId={commands.interval.unit} items={commands.interval.units} onSelect={commands.changeIntervalUnit} />
            {timezoneRow}
        </>;
    }
    if (schedule === null) {
        return <>{repeatRow}<FieldValueItem
            accessoryLayout={accessoryLayout} testID={`${props.testID}-expression`}
            title={t('workflows.triggers.popover.expression')}
            value={when.expression} monospace autoCapitalize="none" error={props.cronError}
            readDraftRef={commands.expressionDraftRef} onCommit={commands.commitExpression} />{timezoneRow}</>;
    }
    return (
        <>
            {repeatRow}
            {commands.weekday === null ? null : props.fieldsBeside ? <BesideSelect testID={`${props.testID}-day`} title={t('workflows.triggers.popover.day')}
                items={commands.weekday.options} selectedId={commands.weekday.value} onSelect={commands.weekday.change} /> : (
                <FieldSelect
                    currentUiContextCommandScope={props.currentUiContextCommandScope === undefined ? undefined : `${props.currentUiContextCommandScope}-day`}
                    testID={`${props.testID}-day`}
                    title={t('workflows.triggers.popover.day')}
                    stackField={stackField}
                    items={commands.weekday.options}
                    selectedId={commands.weekday.value}
                    onSelect={commands.weekday.change}
                    listsNames={accessoryLayout !== 'stacked' && schedule.repeat === 'monthlyWeekday'}
                />
            )}
            <FieldValueItem
                // A clock is a short value: beside its label, beneath it only on a phone.
                accessoryLayout={accessoryLayout === 'stacked' ? 'stacked' : 'inline'}
                testID={`${props.testID}-at`}
                fieldStyle={stackField ? undefined : CLOCK_FIELD_STYLE}
                title={t('workflows.triggers.popover.at')}
                value={formatScheduleTimeInput(schedule)}
                onCommit={commands.commitTime}
            />
            {timezoneRow}
            {nextDates !== null ? <Item testID={`${props.testID}-next-dates`} mode="info" title={t('workflows.triggers.popover.nextDates')}
                {...(nextDates.failed ? { subtitle: nextDates.text, subtitleLines: 0 } : { detail: nextDates.text, wrapDetail: true })} showChevron={false} /> : null}
        </>
    );
}

type ActionThenValue = Extract<TriggerThenValue, { kind: 'doAction' }>;
type ActionChoices = Readonly<{
    actions: readonly ActionThenValue[];
    fixedInputFields: readonly string[];
}>;

/** The chosen Then's own rows (07 S16b); "kept" steps show no editor and stay as they are. */
export function ThenRows(props: Readonly<{
    testID: string;
    then: TriggerThenValue;
    onChange: (next: TriggerThenValue) => void;
    actionChoices?: ActionChoices;
    workflowOptions: readonly TriggerWorkflowOption[];
    fixedWorkflowTitle?: string;
    /** Null where the host shows **Send to** itself. */
    sendToOptions: readonly SendToOption[] | null;
    sendToFailure: SendToFailure | null;
    scope: 'session' | 'account';
    accountScope?: ServerAccountScope | null;
    machineId: string | null;
    sessionPlacement?: WorkflowRunsOnTargetV1['sessionPlacement'];
    serverId: string | null;
    directory: string | null;
    workflowFields: readonly WorkflowRunInputFieldState[];
    /** The next date this schedule falls on, as its Home computed it. */
    nextRunAt?: number | null;
    rawInputText: Readonly<Record<string, string>>;
    onChangeInputText: (name: string, text: string) => void;
    onChangeInputValue: (name: string, value: JsonValue | undefined) => void;
    pending: boolean;
}>) {
    const { then } = props;
    const accessoryLayout = useTriggerFieldLayout();
    switch (then.kind) {
        case 'sendPrompt':
            return (
                <>
                    {props.scope === 'account' ? (
                        <RunsInRows
                            testID={props.testID}
                            runsIn={then.runsIn ?? { kind: 'newSession' }}
                            machineId={props.machineId}
                            serverId={props.serverId}
                            onChange={(runsIn) => props.onChange({ ...then, runsIn })}
                        />
                    ) : null}
                    {props.scope === 'account' && then.runsIn?.kind !== 'session' ? (
                        <PromptAgentRows testID={props.testID} then={then} onChange={props.onChange}
                            machineId={props.machineId} sessionPlacement={props.sessionPlacement}
                            serverId={props.serverId} accountScope={props.accountScope} directory={props.directory} />
                    ) : null}
                    <Item
                        title={t('workflows.triggers.then.promptLabel')}
                        showChevron={false}
                        accessoryLayout="stacked"
                        rightElement={(
                            <FieldTextInput
                                testID={`${props.testID}-prompt`}
                                value={then.prompt}
                                multiline
                                placeholder={t('workflows.triggers.then.promptPlaceholder')}
                                accessibilityLabel={t('workflows.triggers.then.promptLabel')}
                                onChangeText={(prompt) => props.onChange({ ...then, prompt })}
                            />
                        )}
                    />
                </>
            );
        case 'doAction':
            return (
                <DoActionRows
                    testID={props.testID}
                    value={then}
                    choices={props.actionChoices}
                    machineId={props.machineId}
                    runsOnPreset={props.sessionPlacement?.kind === 'preset'}
                    serverId={props.serverId}
                    onChange={props.onChange}
                />
            );
        case 'notifyMe':
            return (
                <>
                    <FieldValueItem
                        accessoryLayout={accessoryLayout}
                        testID={`${props.testID}-message`}
                        title={t('workflows.triggers.then.message')}
                        value={then.message}
                        onCommit={(message) => props.onChange({ ...then, message })}
                    />
                    <FieldValueItem
                        accessoryLayout={accessoryLayout}
                        testID={`${props.testID}-title`}
                        title={t('workflows.triggers.then.title')}
                        value={then.title}
                        allowEmpty
                        onCommit={(title) => props.onChange({ ...then, title })}
                    />
                    {props.sendToOptions === null ? null : <SendToSelect
                        testID={`${props.testID}-send-to`}
                        options={props.sendToOptions}
                        failure={props.sendToFailure}
                        selected={then.channels}
                        machineId={props.machineId}
                        onChange={(channels) => props.onChange({ ...then, channels })}
                    />}
                </>
            );
        case 'runWorkflow':
            return (
                <>
                    {props.fixedWorkflowTitle !== undefined ? (
                        <Item testID={`${props.testID}-workflow`} title={t('workflows.triggers.then.workflow')}
                            detail={props.fixedWorkflowTitle} showChevron={false} />
                    ) : (
                        <FieldSelect
                            testID={`${props.testID}-workflow`}
                            title={t('workflows.triggers.then.workflow')}
                            listsNames
                            items={props.workflowOptions.map((option) => ({ id: option.ref, title: option.title,
                                ...(option.unavailableReason === undefined ? {} : { disabled: true, subtitle: option.unavailableReason }) }))}
                            selectedId={then.ref}
                            onSelect={(ref) => {
                                if (!props.workflowOptions.some(option => option.ref === ref && option.unavailableReason === undefined)) return;
                                props.onChange({ kind: 'runWorkflow', ref, inputs: {} });
                            }}
                        />
                    )}
                    <React.Suspense fallback={null}>
                        <LazyWorkflowRunInputs fields={props.workflowFields} nextRunAt={props.nextRunAt} values={then.inputs} rawTextValues={props.rawInputText}
                            optionsConsumer={then.ref === null ? undefined : { kind: 'workflow', workflow: then.ref }}
                            onChangeText={props.onChangeInputText} onChangeValue={props.onChangeInputValue}
                            pending={props.pending} machineId={props.machineId} serverId={props.serverId}
                            prefix={`${props.testID}-input`} />
                    </React.Suspense>
                </>
            );
        case 'kept':
            return then.target.kind !== 'inline' ? null : <React.Suspense fallback={null}>
                <LazyWorkflowRunInputs fields={props.workflowFields} nextRunAt={props.nextRunAt}
                    values={then.inputs} rawTextValues={props.rawInputText} onChangeText={props.onChangeInputText}
                    onChangeValue={props.onChangeInputValue} pending={props.pending} machineId={props.machineId}
                    serverId={props.serverId} prefix={`${props.testID}-input`} />
            </React.Suspense>;
    }
}

/** Uses the editor/New Session catalog and picker only while authoring a new Agent session. */
export function PromptAgentRows(props: Readonly<{
    testID: string;
    then: Extract<TriggerThenValue, { kind: 'sendPrompt' }>;
    onChange: (next: TriggerThenValue) => void;
    machineId: string | null;
    sessionPlacement?: WorkflowRunsOnTargetV1['sessionPlacement'];
    serverId: string | null;
    accountScope?: ServerAccountScope | null;
    directory: string | null;
}>) {
    const activeScope = useActiveServerAccountScope();
    const serverId = props.serverId ?? activeScope?.serverId ?? null;
    const presetId = props.sessionPlacement?.kind === 'preset' ? props.sessionPlacement.presetId : null;
    const modelMachineId = useModelCatalogMachineId(serverId, props.machineId, presetId);
    const facts = useSessionAuthoringControlFacts({ machineId: props.machineId, ...(presetId === null ? {} : { modelMachineId }),
        serverId, directory: props.directory, profilesDemanded: false, forWorkflowStep: true });
    const source = props.then.sourceDefinition;
    const only = source?.blocks.length === 1 ? source.blocks[0] : undefined;
    const retained = resolveWorkflowStepSelectionV1({ defaults: source?.defaults ?? {},
        step: only?.kind === 'step' ? only.execution : undefined, purpose: 'authoring' });
    const values = props.then.selection === undefined ? retained.selection
        : resolveWorkflowStepSelectionV1({ defaults: withWorkflowAuthoringEngineFields(retained.selection, props.then.selection), purpose: 'authoring' }).selection;
    const retainedEngine = readWorkflowEngineChoiceV1(source?.defaults ?? {}, only?.kind === 'step' ? only.execution : undefined);
    const defaultAgentTarget = facts.contextualDefaultAgentTarget;
    React.useEffect(() => {
        if (values.agentTarget != null || retainedEngine !== undefined || defaultAgentTarget == null) return;
        props.onChange({ ...props.then, selection: { ...props.then.selection, agentTarget: defaultAgentTarget } });
    }, [values.agentTarget, retainedEngine, defaultAgentTarget, props.then, props.onChange]);
    return (
        <>
            <SessionAuthoringControls presentation="fields" fields={['agentTarget', 'connectedServices']} values={values}
                facts={facts} testIDPrefix={`${props.testID}-agent`}
                onChangeFields={(fields) => props.onChange({ ...props.then, selection: { ...props.then.selection, ...fields } })}
                onChangeField={(field, value) => props.onChange({ ...props.then,
                    selection: { ...props.then.selection, [field]: value } })} />
            <MissingRegistryAgentNotice backendTarget={values.agentTarget} serverId={serverId} scope={props.accountScope} />
        </>
    );
}

const RUNS_IN_KINDS = ['newSession', 'session', 'backgroundRun'] as const;

/**
 * Runs in (07 S16b, X12): A new session · A session… · A background run, over existing leaf
 * capabilities. "A session…" lists the sessions on Runs on's machine (01 §5.5).
 */
export function RunsInRows(props: Readonly<{
    testID: string;
    /** The choices this host can keep; absent, all of them. */
    kinds?: readonly TriggerRunsIn['kind'][];
    /** The Session the work belongs to: the first of "A session…", and the only one unless `others`. */
    ownSession?: Readonly<{ sessionId: string; machineId: string; title: string; others: boolean }>;
    fieldsBeside?: true;
    runsIn: TriggerRunsIn;
    machineId: string | null;
    serverId: string | null;
    onChange: (next: TriggerRunsIn) => void;
}>) {
    const activeServerId = useActiveServerAccountScope()?.serverId ?? null;
    const serverId = props.serverId ?? activeServerId;
    const [runsInOpen, setRunsInOpen] = React.useState(false);
    const [sessionOpen, setSessionOpen] = React.useState(false);
    const own = props.ownSession;
    const demanded = (runsInOpen || sessionOpen) && own?.others !== false;
    const { existingSessions, sessionOptionsStatus, retrySessionOptions } = useWorkflowExistingSessionOptions({ serverId,
        machineId: props.machineId, enabled: demanded });
    const first = own ?? existingSessions[0];
    const choice = resolveWorkflowSessionChoice(sessionOptionsStatus, first !== undefined);
    const keepsOpen = React.useCallback((id: string) => choice === 'failed'
        && (id === 'session' || id === WORKFLOW_SESSION_RETRY_ITEM_ID), [choice]);
    const storedSessionId = props.runsIn.kind === 'session' ? props.runsIn.sessionId : '';
    const stored = useStoredSessionItem({ sessionId: storedSessionId, serverId,
        offered: storedSessionId === own?.sessionId || existingSessions.some((option) => option.sessionId === storedSessionId),
        settled: demanded && sessionOptionsStatus === 'ready' });
    const sessionMenu = workflowSessionMenuState(choice, t('workflows.triggers.then.noSessionOnMachine'));
    const Select = props.fieldsBeside ? BesideSelect : FieldSelect;
    const others = own ? existingSessions.filter((option) => own.others && option.sessionId !== own.sessionId) : existingSessions;
    return (
        <>
            {/* Three long choices: a select, not a segmented bar that cannot fit a popover or a phone (DESIGN-18 T1). */}
            <Select
                testID={`${props.testID}-runs-in`}
                onOpenChange={setRunsInOpen}
                title={t('workflows.triggers.then.runsIn')}
                items={RUNS_IN_KINDS.filter((kind) => props.kinds?.includes(kind) ?? true).map((kind) => ({
                    id: kind,
                    testID: `${props.testID}-runs-in:${kind}`,
                    title: t(`workflows.triggers.then.runsInChoice.${kind}`),
                    // The chosen kind needs no reason; its Session field below speaks for it.
                    ...(kind === 'session' && props.runsIn.kind !== 'session'
                        ? workflowSessionOptionState(choice, t('workflows.triggers.then.noSessionOnMachine')) : {}),
                }))}
                selectedId={props.runsIn.kind}
                keepsOpen={keepsOpen}
                onSelect={(id) => {
                    const kind = RUNS_IN_KINDS.find((candidate) => candidate === id);
                    if (kind === undefined) return;
                    if (kind === 'session' && choice === 'failed') {
                        retrySessionOptions();
                        return;
                    }
                    if (kind === props.runsIn.kind) return;
                    if (kind === 'session') {
                        if (first !== undefined) props.onChange({ kind: 'session', sessionId: first.sessionId, machineId: first.machineId });
                        return;
                    }
                    props.onChange({ kind });
                }}
            />
            {props.runsIn.kind === 'session' ? (
                <Select
                    testID={`${props.testID}-runs-in-session`}
                    onOpenChange={setSessionOpen}
                    title={t('workflows.triggers.then.session')}
                    {...(props.fieldsBeside ? {} : { listsNames: true })}
                    items={[...(sessionMenu.retryItem ? [sessionMenu.retryItem] : []), ...(own ? [{ id: own.sessionId, title: own.title }] : []), ...(stored === null ? [] : [stored]),
                        ...others.map((option) => ({ id: option.sessionId, title: option.label, ...workflowSessionOptionRow(option) }))]}
                    {...(sessionMenu.emptyLabel === undefined ? {} : { emptyLabel: sessionMenu.emptyLabel })}
                    selectedId={props.runsIn.sessionId}
                    keepsOpen={keepsOpen}
                    invalid={stored?.disabled === true}
                    onSelect={(sessionId) => {
                        if (sessionId === WORKFLOW_SESSION_RETRY_ITEM_ID) { retrySessionOptions(); return; }
                        const option = own?.sessionId === sessionId ? own : existingSessions.find((candidate) => candidate.sessionId === sessionId);
                        if (option) props.onChange({ kind: 'session', sessionId: option.sessionId, machineId: option.machineId });
                    }}
                />
            ) : null}
        </>
    );
}

/**
 * The stored Session of a "A session…" trigger while it is not among the offered Sessions: by its name
 * when this device knows it, never as an empty "Choose…". It is called unavailable only on evidence
 * (deleted here, or a settled read that no longer offers it); an unloaded Session is not a missing one.
 */
export function useStoredSessionItem(params: Readonly<{ sessionId: string; serverId: string | null; offered: boolean; settled: boolean }>): DropdownMenuItem | null {
    const nameSource = useSessionDisplayNameSource(params.sessionId, params.serverId);
    const isSessionVisible = useSessionRecordingVisibility();
    const visible = isSessionVisible({ sessionId: params.sessionId, serverId: params.serverId });
    const { deleted } = useSessionReferenceTarget(params.sessionId, params.serverId);
    if (params.sessionId.length === 0 || params.offered) return null;
    const name = !visible ? t('workflows.conversation.savedSession') : nameSource === null ? null : getSessionName(nameSource);
    const unavailable = deleted || (visible && params.settled);
    return {
        id: params.sessionId,
        title: name ?? (unavailable ? t('workflows.conversation.unavailableSession') : t('workflows.conversation.savedSession')),
        ...(unavailable ? { disabled: true, subtitle: deleted ? t('workflows.conversation.sessionGone') : t('workflows.conversation.sessionNotHere') } : {}),
    };
}

/** The digest inputs drawn by name instead of from their hints. */
const DIGEST_OWN_FIELDS: ReadonlySet<string> = new Set(['boardId', 'widgets', 'channels', 'channelDestinations']);

/**
 * Do an action (07 S16b): the Actions catalog a workflow's Action step offers (Notify me has its own
 * Then), then the chosen Action's fields from its own input hints, with pickers from its options
 * sources on the trigger's Machine. Values are written as literals of one Action step.
 */
function DoActionRows(props: Readonly<{
    testID: string;
    value: ActionThenValue;
    choices?: ActionChoices;
    machineId: string | null;
    runsOnPreset: boolean;
    serverId: string | null;
    onChange: (next: TriggerThenValue) => void;
}>) {
    const { value, choices } = props;
    const catalog = useWorkflowActionCatalog({ kind: 'machine', machineId: props.machineId, serverId: props.serverId,
        ...(props.runsOnPreset ? { runsOnPreset: true } : {}) });
    const specs = React.useMemo(
        () => catalog.specs.filter((spec) => spec.id !== NOTIFY_ME_ACTION_ID),
        [catalog.specs],
    );
    const spec = value.actionId === null ? null : findWorkflowActionSpec(value.actionId, specs, { authored: true });
    const fields = React.useMemo(
        () => (spec === null ? [] : resolveEffectiveActionInputFields(spec, value.input)
            .map(field => choices?.fixedInputFields.includes(field.path) ? { ...field, disabled: true } : field)),
        [spec, value.input, choices?.fixedInputFields],
    );
    const activeServerId = useActiveServerAccountScope()?.serverId ?? null;
    const resolveFieldOptions = useActionFieldOptionsForMachine({
        machineId: props.machineId,
        serverId: props.serverId ?? activeServerId,
        enabled: spec !== null,
        requests: fields.map((field) => ({ field, actionId: spec?.id, draftInput: value.input })),
    });
    // A Board digest reads as its own sheet does: the Board, its widgets and who receives it by name.
    const digestChannels = value.actionId === REPORTS_BOARD_DIGEST_ACTION_ID_V1 && !choices ? fields.find(field => field.path === 'channels') : undefined;
    const channelsState = digestChannels && resolveFieldOptions.state?.(digestChannels);
    const shownFields = digestChannels === undefined ? fields : fields.filter(({ path }) => !DIGEST_OWN_FIELDS.has(path)
        && !isBoardDigestCallerInput(value.actionId, path, value.input[path]));
    return (
        <>
            <FieldSelect
                testID={`${props.testID}-action`}
                title={t('workflows.triggers.then.action')}
                search
                emptyLabel={catalog.phase === 'ready' ? t('workflows.triggers.card.noActions')
                    : catalog.phase === 'error' ? t('common.requestFailed')
                    : catalog.phase === 'loading' ? t('workflows.triggers.card.actionsLoading')
                    : t('common.unavailable')}
                items={(choices ? specs.filter(candidate => choices.actions.some(action => action.actionId === candidate.id)) : specs)
                    .map((candidate) => ({
                    id: candidate.id,
                    title: candidate.title,
                    ...(candidate.description ? { subtitle: candidate.description } : {}),
                }))}
                selectedId={value.actionId}
                onSelect={(actionId) => {
                    if (!choices) {
                        props.onChange({ kind: 'doAction', actionId, input: {} });
                        return;
                    }
                    const action = choices.actions.find(candidate => candidate.actionId === actionId);
                    if (action) props.onChange(action);
                }}
            />
            {digestChannels === undefined ? null : <>
                <BoardDigestInputFields names={['boardId', 'widgets']} input={value.input} editable
                    onPatch={(patch) => props.onChange({ ...value, input: { ...value.input, ...patch } })}
                    testID={(name) => `${props.testID}-action-field-${name}`} />
                <SendToSelect
                    testID={`${props.testID}-send-to`}
                    options={resolveFieldOptions(digestChannels).flatMap(option => typeof option.value === 'string'
                        ? [{ value: option.value, label: option.label }] : [])}
                    failure={channelsState?.status === 'failed' ? { message: t('common.requestFailed'), retry: () => resolveFieldOptions.retry?.() } : null}
                    selected={readNotificationSendTo(value.input)}
                    machineId={props.machineId}
                    onChange={(selected) => {
                        const { channels: _channels, channelDestinations: _destinations, ...rest } = value.input;
                        props.onChange({ ...value, input: { ...rest, ...writeNotificationSendTo(selected) } });
                    }}
                />
            </>}
            {spec === null || shownFields.length === 0 ? null : (
                <ActionInputFields
                    fields={shownFields}
                    input={{ ...value.input }}
                    editable
                    resolveFieldOptions={resolveFieldOptions}
                    onPatch={(patch) => props.onChange({ ...value, input: { ...value.input, ...patch } })}
                    resolveFieldTestID={(field) => `${props.testID}-action-field-${field.path}`}
                />
            )}
        </>
    );
}

type SendToFailure = Readonly<{ message: string; retry: () => void }>;

/**
 * Send to (F2): a multi-select over Notify me's own channel options, read only while this row is
 * shown; none chosen means your notification settings (03 §3.4).
 */
export function SendToSelect(props: Readonly<{
    testID: string;
    options: readonly SendToOption[];
    selected: readonly NotificationSendTo[];
    onChange: (selected: readonly NotificationSendTo[]) => void;
    /** The Machine that sends, and so lists the recipients; any connected one when none is chosen yet. */
    machineId: string | null;
    failure?: SendToFailure | null;
    /** What the current choice means, under the row's title. */
    description?: string;
    stackField?: boolean;
}>) {
    const [open, setOpen] = React.useState(false);
    const { toggle, recipientsUnavailable } = useNotificationSendToChoice(props);
    const accessoryLayout = useTriggerFieldLayout();
    const { options } = props;
    const labels = new Map(options.map((option) => [option.value, option.label]));
    const summary = props.selected.length === 0
        ? t('workflows.triggers.then.sendToDefault')
        : props.selected.map(({ channelId, destination }) => formatNotificationSendTo(labels.get(channelId) ?? channelId, destination)).join(', ');
    const choose = (channelId: string) => {
        // The recipient's own sheet follows: this list makes way for it.
        if (parseQualifiedPluginContributionKey(channelId) !== null && !props.selected.some(entry => entry.channelId === channelId)) setOpen(false);
        return toggle(channelId);
    };
    return (<>
        {/* A chosen address can be longer than its field: a pointer shows it whole. */}
        <Tooltip label={props.selected.some(({ destination }) => destination) ? summary : ''} focusable={false} hidden={open}>
            <DropdownMenu
                testID={props.testID}
                open={open}
                onOpenChange={setOpen}
                closeOnSelect={false}
                items={options.map((option) => ({
                    id: option.value,
                    testID: `${props.testID}:${option.value}`,
                    title: option.label,
                    checked: props.selected.some(entry => entry.channelId === option.value),
                    ...(option.unavailableReason === undefined ? {} : { disabled: true, subtitle: option.unavailableReason }),
                }))}
                onSelect={(id) => { void choose(id); }}
                itemTrigger={{ title: t('workflows.triggers.then.sendTo'), detailFormatter: () => summary,
                    itemProps: { accessoryLayout: props.stackField ? 'stacked' : accessoryLayout,
                        ...(props.description === undefined ? {} : { subtitle: props.description, subtitleLines: 0 }) } }}
            />
        </Tooltip>
        {props.failure ? <SurfaceStateCard testID={`${props.testID}-failed`} kind="error" size="line"
            title={t('workflows.triggers.then.sendToFailed')} reason={props.failure.message}
            action={{ testID: `${props.testID}-retry`, label: t('common.retry'), onPress: props.failure.retry }} /> : null}
        {recipientsUnavailable ? <SurfaceStateCard testID={`${props.testID}-recipients-unavailable`} size="line" kind="unavailable"
            title={t('workflows.bi.scheduledDestinationUnavailable')} /> : null}
    </>);
}

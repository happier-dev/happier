import { readSep3415ManagedWebhookSourceV1, SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_COLLECTION_LIST_METRICS, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { TriggerTargetV1} from '@happier-dev/protocol/workflows/triggers/triggerTargetV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readAutomationArmingKindV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { readHeldWorkflowSetupRefusalV1 } from '@happier-dev/protocol/workflows/workflowSessionContentPlacementV1';
import { AutomationTriggerReferenceV1Schema, type AutomationTriggerReferenceV1 } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows';
import { readEnvironmentScheduleAuthoring } from './environmentScheduleAuthoring';
import type { DeploymentEnvironmentRefV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentRefV1';
import { isHealthCheckEventSourceV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import type { PluginUiOpenAutomationEventRequestV1 } from '@happier-dev/protocol/plugins/ui';
import type { PluginEventAutomationSetupSeed } from '@/components/automations/editor/pluginEventAutomationSetup';
import type { PluginEventAutomationEditSeed } from '@/sync/domains/automations/pluginEventAutomationEditSeed';
import { MACHINE_SERVICE_EXEC_ACTION_ID } from '@happier-dev/protocol/local/services/actionIdsV1';
import { readManagedMachineTriggerAction } from '@happier-dev/protocol/actions/executor/workflowTriggerActions';
import { supportedMachineRetentionEffectsV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import { buildManagedCreationScopeTriggerTarget } from '@/sync/domains/machines/managedCreationScopeTrigger';
import { managedControlRetentionIntents } from '@/components/settings/machines/managed/managedRetentionPresentation';
import { useWorkflowCloudComputerOffer } from '@/components/settings/machines/managed/useCloudComputerOffer';
import { useMachinePreset } from '@/components/settings/machines/managed/useMachinePresets';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { useManagedProvisionerPresentation } from '@/components/settings/machines/managed/useManagedProvisionerPresentation';

import { ReviewHabitLaunchProfileField } from '@/components/reviews/habit/ReviewHabitLaunchProfileField';
import { findAccountReviewHabit, readReviewHabitLaunchProfile, REVIEW_HABIT_WHEN_KIND,
    setReviewHabitLaunchProfile, setReviewHabitWhenKind } from '@/components/reviews/habit/reviewHabit';
import { CollectionListGroupLabel } from '@/components/ui/lists/collection/CollectionList';
import { Item } from '@/components/ui/lists/Item';
import { Modal } from '@/modal';
import { useActiveServerAccountScope, useActiveServerAccountScopeLifetime, useStorage } from '@/sync/domains/state/storage';
import { selectWorkflowBrokerRentalProviders } from '@/sync/api/machines/cloudComputerOfferApi';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { projectPresetArmingPlacement } from '@/sync/domains/workflows/triggerArmingCustody';
import { readFixedProvisionBroker } from '@/sync/ops/settings/provisionBroker';
import type { AutomationDefinitionUnavailableRow } from '@/sync/domains/automations/automationTypes';
import { usePrivateBrokerAvailable, usePrivateBrokerConfigured } from '@/sync/domains/plans/accountPlanResource';
import { gscServiceRef } from '@happier-dev/plugins-seo/identity';
import { useMachineDisplayNamesById } from '@/sync/store/hooks';
import { areServerAccountScopesEqual, serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { createRepositoryWorkflowEditorRoute } from '@/sync/domains/workflows/workflowRepositoryEditorSeed';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readSessionRouteServerId } from '@/hooks/session/sessionRouteServerScope';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeBinding, useServerCredentialAccountScopeDisplayBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { WorkflowAccountLifetimeProvider } from '../workflowAccountScope';
import { useGlobalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { describeKnownWorkflowRunFailure, formatWorkflowProblemMessage, hostedWorkflowNeedsNewBrokerConsent } from '@/components/workflows/presentation/workflowProblemPresentation';
import { publishWorkflowTriggerPostWriteFailure } from '@/components/workflows/presentation/workflowPostWriteNotice';
import { useAutomationRunNowController } from '@/components/automations/list/useAutomationRunNowController';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { usePopoverBoundaryRef } from '@/components/ui/popover/PopoverBoundary';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';
import {
    listWorkflowTriggerSets,
    removeWorkflowTrigger,
    reviewWorkflowTriggerSet,
    readHostedPushEditRefusal,
    updateWorkflowTrigger,
    writeAccountTriggerEnabled,
} from '@/sync/domains/workflows/workflowTriggerActions';
import { canArmWorkflowAwayFromOwnComputers } from '@/sync/domains/workflows/awayArmingAvailability';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { newHostedDataViewAutomationDraft, saveHostedDataViewAutomation } from '@/sync/domains/workflows/hostedDataViewAutomation';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { accountTriggerRemoval, projectAccountTriggerRows, readAccountCloudDataViewSchedule, readRecurringDataViewDelivery, type AccountTriggerRow } from './accountTriggerRows';
import { isWorkflowTriggerSourceGone, readRepositoryTriggerFile } from './sessionTriggerGroups';
import { FieldSelect, TriggerPopover } from './TriggerPopover';
import { TriggerRow } from './TriggerRow';
import { DeploymentPushTriggerFields, showDeploymentPushDeliveryResult } from './DeploymentPushTriggerFields';
import { buildDeploymentPushFilter, namesExactDeploymentBranch, readDeploymentPushManagedRepositoryId } from './deploymentPushSetup';
import { useEnvironmentRecord } from '@/components/projects/deployments/useEnvironmentName';
import { EnvironmentTriggerController, TriggerRunsOnRow } from './TriggerRunsOnRow';
import { TriggerTurnOffPendingCard } from './TriggerTurnOffPendingCard';
import { HostedDataViewScheduleEditor } from './HostedDataViewScheduleEditor';
import { readSavedDataViewSchedules, SavedDataViewSchedules, type SavedDataViewSchedule } from './SavedDataViewSchedules';
import { HostedDataViewPicker, type HostedDataViewSelection } from './HostedDataViewPicker';
import { HostedDataViewScheduleFields, initialHostedScheduleDelivery, readHostedScheduleDelivery, type HostedScheduleDeliveryDraft } from './HostedDataViewScheduleFields';
import { buildTriggerExecutionTarget, isSessionLifecycleWhen, readTriggerThen, readWorkflowTriggerSetForm, type SessionTriggerWhenKind, type TriggerWhenValue } from './sessionTriggerForm';
import { useTriggerThenOptions } from './useTriggerThenOptions';
import { useWorkflowRunWindow } from '../library/workflowLibraryReads';
import { useWorkflowTriggerWriteReceipt } from './useWorkflowTriggerWriteReceipt';
import { useOpenTriggerAsWorkflow } from './useOpenTriggerAsWorkflow';
import { useWorkflowTriggerSets } from './useWorkflowTriggerSets';
import { WorkflowTriggerRunHistory } from './WorkflowTriggerRunHistory';
import { formatTriggerSummary } from './formatTriggerSummary';
import { presentSpentOnceSchedule } from './triggerSchedule';
import { readTriggerScheduleHold } from './scheduleHoldPresentation';
import { PausedPermissionLine } from '@/components/settings/account/standingPermissions/PausedPermissionLine';
import { usePausedTriggerIds } from '@/components/settings/account/standingPermissions/pausedPermissions';
import { ScheduleLimitPause } from './ScheduleLimitPause';
import { canLimitScheduleSpending, canLimitWhen, ScheduleSpendingLimit, type ScheduleLimit } from './ScheduleSpendingLimit';

/**
 * The Account's inline trigger sets through `workflow.trigger.list {scope:'account_inline'}`, the one
 * membership the column and agents share. The Automation projection is only a change signal: when an
 * unscoped row changes (an agent wrote a trigger, a run finished) the list is read again.
 */
const ACCOUNT_TRIGGER_QUERY = { scope: 'account_inline' } as const;
const MANAGED_END_FIXED_FIELDS = ['homeId', 'managedId', 'intent', 'when'] as const;

/**
 * The standalone trigger-set list: a retained addressed-Home link (`?serverId=`) and the testkit
 * preview, each with its exact-Home read and editor scope. The active Home's Account Workflows are
 * Library rows (Q7), drawn by the Library itself through `useAccountWorkflowEditor`.
 */
type AccountTriggersSectionProps = Readonly<{
    first?: boolean;
    /** The visible Library host handles addressed trigger links. List-only consumers omit this anchor. */
    triggerLinkAnchor?: React.RefObject<View | null>;
}>;

export const AccountTriggersSection = React.memo(function AccountTriggersSection(props: AccountTriggersSectionProps) {
    const params = useGlobalSearchParams<{ serverId?: string | string[] }>();
    const serverId = readSessionRouteServerId(params);
    const home = useServerCredentialAccountScopeDisplayBinding(serverId);
    const { displayBinding, resolution } = home;
    const activeScope = useActiveServerAccountScope();
    const scope = serverId ? displayBinding?.scope : activeScope;
    if (serverId && !displayBinding && resolution.kind !== 'resolving') return <SurfaceStateCard size="line" kind="unavailable"
        testID="retired-automation-unavailable" title={t('workflows.triggers.legacy.notAvailable')} />;
    const content = <WorkflowAccountLifetimeProvider value={serverId ? displayBinding : undefined}>
        <AccountTriggersContent key={`${serverId}:${scope ? serverAccountScopeKeySuffix(scope) : 'unscoped'}`} {...props}
            {...(serverId ? { accountLifetime: displayBinding } : {})} />
    </WorkflowAccountLifetimeProvider>;
    return serverId ? <ServerCredentialAccountScopeBindingProvider serverId={serverId} state={home}>
        {content}
    </ServerCredentialAccountScopeBindingProvider> : content;
});

function AccountTriggersContent(props: AccountTriggersSectionProps & Readonly<{ accountLifetime?: ServerAccountScopeLifetime | null }>) {
    const params = useGlobalSearchParams<{ trigger?: string; triggerId?: string; view?: string }>();
    const { triggerLinkAnchor } = props;
    if (triggerLinkAnchor && params.triggerId !== undefined) {
        const reference = AutomationTriggerReferenceV1Schema.safeParse({ automationId: params.trigger, triggerId: params.triggerId });
        if (reference.success) {
            const intent = params.view === 'history' ? 'history' : 'review';
            return <AccountTriggerReviewLink key={JSON.stringify([reference.data, intent])} {...reference.data}
                intent={intent} anchor={triggerLinkAnchor} accountLifetime={props.accountLifetime} />;
        }
        return <SurfaceStateCard size="line" kind="unavailable" title={t('workflows.triggers.legacy.notAvailable')} />;
    }
    const linkedAutomationId = triggerLinkAnchor && typeof params.trigger === 'string' ? params.trigger : undefined;
    return <AccountTriggerRows first={props.first} accountLifetime={props.accountLifetime} linkedAutomationId={linkedAutomationId} />;
}

type AccountTriggerRowsProps = Readonly<{
    first?: boolean;
    accountLifetime?: ServerAccountScopeLifetime | null;
    linkedAutomationId?: string;
}>;

function AccountTriggerRows(props: AccountTriggerRowsProps) {
    const read = useWorkflowTriggerSets(ACCOUNT_TRIGGER_QUERY, props.accountLifetime);
    return <AccountTriggersReadContent {...props} read={read} />;
}

const NO_TRIGGER_LIST = { sets: [], retry: () => {}, attachedPage: undefined } as const;
const NO_UNREADABLE_AUTOMATIONS: readonly AutomationDefinitionUnavailableRow[] = Object.freeze([]);

/** Stored Automations this Account's definition read could not read, named by the read owner. */
function useUnreadableAutomations(accountLifetime: ServerAccountScopeLifetime | null | undefined) {
    const active = useActiveServerAccountScopeLifetime();
    const lifetime = accountLifetime === undefined ? active : accountLifetime;
    return useStorage(state => {
        const read = state.automationDefinitionRead;
        return lifetime && read?.result.kind === 'available' && read.result.unavailableAutomations
            && areServerAccountScopesEqual(read.lifetime.scope, lifetime.scope)
            ? read.result.unavailableAutomations : NO_UNREADABLE_AUTOMATIONS;
    });
}

/** A transcript link opens the one saved trigger through the editor's exact read. */
function AccountTriggerReviewLink({ automationId, triggerId, intent, accountLifetime, anchor }: AutomationTriggerReferenceV1 & Readonly<{
    intent: TriggerEditorIntent;
    anchor: React.RefObject<View | null>;
    accountLifetime?: ServerAccountScopeLifetime | null;
}>) {
    const { open, popover } = useAccountWorkflowEditor({ accountLifetime, read: NO_TRIGGER_LIST });
    React.useEffect(() => {
        if (accountLifetime === null) return;
        void open({ automationId, triggerId }, anchor, intent);
    }, [accountLifetime, anchor, automationId, intent, open, triggerId]);
    return popover;
}

/** Hydrate an interacted row through its admitted scope; opening the list never inventories private bodies. */
import type { TriggerEditorIntent } from './triggerEditorDestination';
import { useAccountWorkflowEditor, type AccountWorkflowEditorOpenState } from './useAccountWorkflowEditor';

export { useAccountWorkflowEditor };

/** Popover host for `useAccountWorkflowEditor`, loaded lazily only when a trigger popover is opened. */
export function AccountTriggerEditorPopover(props: Readonly<{
    open: AccountWorkflowEditorOpenState;
    setOpen: React.Dispatch<React.SetStateAction<AccountWorkflowEditorOpenState | null>>;
    sets: readonly WorkflowTriggerSetV1[];
    workflowOptions: ReturnType<typeof useTriggerThenOptions>['workflowOptions'];
    accountLifetime?: ServerAccountScopeLifetime | null;
    refresh: (written?: WorkflowTriggerSetV1) => void;
    toggle: (row: Pick<AccountTriggerRow, 'automationId' | 'triggerId'>, next: boolean) => Promise<void>;
    openTriggerAsWorkflow: ReturnType<typeof useOpenTriggerAsWorkflow>;
}>) {
    const { open, setOpen, sets, workflowOptions, refresh, toggle, openTriggerAsWorkflow } = props;
    const actionOptions = props.accountLifetime === undefined ? {} : { accountLifetime: props.accountLifetime };
    const openTrigger = open.triggerId == null ? undefined : open.set.triggers.find((trigger) => trigger.id === open.triggerId);
    const currentSet = sets.find(set => set.automationId === open.set.automationId) ?? open.set;
    const currentTrigger = currentSet.triggers.find(trigger => trigger.id === open.triggerId);
    const openEnabled = currentSet.turnOffPending === true || (currentSet.enabled && currentTrigger?.enabled !== false);
    const keyPaused = usePausedTriggerIds(props.accountLifetime).has(open.triggerId ?? '');
    // A one-time schedule that already ran stays enabled on the server; Turn off/on would read as armed (R12 M12).
    const openSpent = openTrigger ? presentSpentOnceSchedule(openTrigger) : null;
    const keyPause = (suffix = '') => open.triggerId === null ? null : <PausedPermissionLine testID={`workflows-column-trigger-key-pause${suffix}`}
        automationId={open.set.automationId} triggerId={open.triggerId} accountLifetime={props.accountLifetime} />;
    const limitPause = (suffix = '') => open.triggerId !== null && openEnabled && !open.refusal
        ? <ScheduleLimitPause testID={`workflows-column-trigger-limit-pause${suffix}`}
            set={currentSet} triggerId={open.triggerId} accountLifetime={props.accountLifetime}
            onResumed={(written) => { refresh(written); setOpen(null); }} /> : null;
    // History reads the current list's occurrence, not the revision kept open for editing.
    const liveSet = open.history ? currentSet : undefined;
    const liveTrigger = open.history ? currentTrigger : undefined;
    const hosted = !open.refusal && openTrigger && readRecurringDataViewDelivery(open.set)?.id === openTrigger.id;
    const history = openTrigger && open.history ? { title: t('workflows.destination.history.title'),
        onBack: () => setOpen({ ...open, history: false }),
        content: <WorkflowTriggerRunHistory automationId={open.set.automationId} triggerId={openTrigger.id}
            triggerName={formatTriggerSummary(openTrigger)} {...actionOptions} trigger={liveTrigger ?? openTrigger}
            nextRunAt={!keyPaused && liveSet?.enabled && liveTrigger?.enabled && liveTrigger.kind === 'schedule' ? liveTrigger.nextRunAt : null}
            hold={liveSet?.enabled && liveTrigger?.enabled ? readTriggerScheduleHold(liveSet, liveTrigger.id) : undefined}
            pause={<>{keyPause('-history')}{limitPause('-history')}</>} /> } : undefined;
    const onToggleEnabled = openSpent || (open.refusal !== undefined && !open.sourceUnavailable) || open.set.legacy?.lockedReason === 'review_required'
        ? undefined : { enabled: openEnabled, onPress: () => {
            if (!hosted || openEnabled || !keyPaused) setOpen(null);
            void toggle({ automationId: open.set.automationId, triggerId: open.triggerId }, !openEnabled);
        } };
    if (hosted && openTrigger && open.set.hostedDataViewArtifactId) return <HostedDataViewScheduleEditor
        key={`${open.set.automationId}:${openTrigger.id}`}
        set={currentSet} keyPaused={keyPaused} triggerId={openTrigger.id} artifactId={open.set.hostedDataViewArtifactId}
        anchorRef={open.anchor} {...actionOptions} onRequestClose={() => setOpen(null)}
        onHistory={() => setOpen({ ...open, history: true })} pushedPage={history} onToggleEnabled={onToggleEnabled}
        pause={<>{keyPause()}{limitPause()}</>} onWritten={refresh} />;
    return (
        <AccountTriggerPopover
            key={`${open.set.automationId}:${open.triggerId ?? 'manual'}`}
            set={open.set}
            triggerId={open.triggerId}
            anchorRef={open.anchor}
            workflowOptions={workflowOptions}
            refusal={open.refusal}
            pushAskOnly={open.pushAskOnly}
            {...(open.sourceUnavailable ? { sourceUnavailable: true } : {})}
            {...actionOptions}
            onRequestClose={() => setOpen(null)}
            {...(openTrigger ? { onHistory: () => setOpen({ ...open, history: true }) } : {})}
            pushedPage={history}
            limitPause={openEnabled && !open.refusal ? <>{keyPause()}{limitPause()}</> : null}
            onWritten={refresh}
            {...(openSpent ? { subtitle: joinHappierFacts(openSpent.line, t('workflows.triggers.once.runAgain')) } : {})}
            onToggleEnabled={onToggleEnabled}
            onSaveAsWorkflow={(target) => openTriggerAsWorkflow(target, {
                scope: 'account', automationId: open.set.automationId,
                ...(open.triggerId === null ? {} : { triggerId: open.triggerId }), expectedRevision: open.set.revision,
                savedTarget: open.set.target,
            })}
        />
    );
}

export function AccountTriggersReadContent(props: AccountTriggerRowsProps & Readonly<{ read: ReturnType<typeof useWorkflowTriggerSets> }>) {
    const { sets, status, retry: refresh } = props.read;
    const { pending, open: openRow, toggle, popover, resolveWorkflowTitle } = useAccountWorkflowEditor(props);
    const triggerMachineIds = React.useMemo(
        () => sets.flatMap((set) => [
            ...(set.project?.machineId ? [set.project.machineId] : []),
            ...(set.placements ?? []).map((placement) => placement.machineId),
        ]),
        [sets],
    );
    const machineNamesById = useMachineDisplayNamesById(triggerMachineIds, { serverId: props.accountLifetime?.scope.serverId });
    const pausedTriggers = usePausedTriggerIds(props.accountLifetime);
    const rows = React.useMemo(() => projectAccountTriggerRows({ sets, resolveWorkflowTitle, pausedTriggers,
        resolveMachineTitle: (id) => machineNamesById[id] ?? getMachineDisplayName({ id, absence: 'unlisted' }) }),
        [sets, resolveWorkflowTitle, machineNamesById, pausedTriggers]);
    const setsById = React.useMemo(() => new Map(sets.map((set) => [set.automationId, set])), [sets]);
    const firstRowByAutomationId = React.useMemo(() => {
        const first = new Map<string, AccountTriggerRow>();
        for (const row of rows) {
            if (!first.has(row.automationId)) first.set(row.automationId, row);
        }
        return first;
    }, [rows]);
    const unreadable = useUnreadableAutomations(props.accountLifetime);
    if (rows.length === 0 && unreadable.length === 0 && status === 'ready') return null;
    // Between other sections, a section whose existence is not yet known draws nothing: a "Triggers ·
    // Loading…" inserted after the column drew, then removed for an Account with none, pushed the
    // sections under it twice (DESIGN-14 D12). As the page's only section it keeps the loading line.
    if (rows.length === 0 && status === 'loading' && props.first !== true) return null;
    return (
        <>
            <CollectionListGroupLabel
                testID="workflows-column:group:triggers"
                title={t('workflows.destination.sections.triggers')}
                count={rows.length + unreadable.length > 0 ? rows.length + unreadable.length : undefined}
                {...(props.first ? { first: true } : {})}
            />
            {/* Nothing to say while the retained rows refresh: they stay put at full strength. With
                nothing retained, the loading or failed line holds the rows' place. */}
            {rows.length === 0 && status !== 'ready' ? (
                <SurfaceStateCard testID="account-triggers-read" size="line" kind={status === 'failed' ? 'error' : 'loading'}
                    title={status === 'failed' ? t('workflows.triggers.section.accountLoadFailed') : t('common.loading')}
                    {...(status === 'failed' ? { action: { testID: 'account-triggers-read-retry', label: t('workflows.triggers.popover.tryAgain'), onPress: refresh } } : {})} />
            ) : null}
            {rows.map((row) => {
                const set = setsById.get(row.automationId);
                return (
                    <AccountTriggerRowView
                        key={`${row.automationId}:${row.triggerId ?? 'manual'}`}
                        row={row}
                        multiple={(set?.triggers.length ?? 0) > 1}
                        pending={pending.has(row.automationId)}
                        reviewRequired={set?.legacy?.lockedReason === 'review_required'}
                        deepLink={props.linkedAutomationId === row.automationId && firstRowByAutomationId.get(row.automationId) === row}
                        onOpen={openRow}
                        onToggle={toggle}
                    />
                );
            })}
            {/* A stored Automation that couldn't be read keeps its place in the list, named by id, so the
                rows beside it still load and it does not silently disappear. */}
            {unreadable.map((row, index) => (
                <SurfaceStateCard key={row.id ?? `unreadable:${index}`} testID={`account-triggers-unreadable:${row.id ?? index}`}
                    size="line" kind="unavailable" title={t('workflows.triggers.section.automationUnreadable')}
                    reason={t('workflows.triggers.section.automationUnreadableReason')}
                    {...(row.id === null ? {} : { detail: row.id })} diagnosticCode={row.reason} />
            ))}
            {/* A failed refresh is stale content: said once, under the rows it concerns, so the rows
                themselves never move when it arrives. */}
            {rows.length > 0 && status === 'failed' ? (
                <View style={styles.stale}>
                    <SurfaceFreshnessLine testID="account-triggers-read" tone="warning"
                        reason={t('workflows.triggers.section.accountLoadFailed')}
                        action={{ label: t('workflows.triggers.popover.tryAgain'), onPress: refresh }} />
                </View>
            ) : null}
            {popover}
        </>
    );
}

const AccountTriggerRowView = React.memo(function AccountTriggerRowView(props: Readonly<{
    row: AccountTriggerRow;
    multiple: boolean;
    pending: boolean;
    reviewRequired: boolean;
    deepLink: boolean;
    onOpen: (row: AccountTriggerRow, anchor: React.RefObject<View | null>) => unknown;
    onToggle: (row: AccountTriggerRow, next: boolean) => unknown;
}>) {
    const anchorRef = React.useRef<View>(null);
    const { onOpen, onToggle, row } = props;
    const openRef = React.useRef(onOpen);
    openRef.current = onOpen;
    const rowRef = React.useRef(row);
    rowRef.current = row;
    React.useEffect(() => { if (props.deepLink) void openRef.current(rowRef.current, anchorRef); }, [props.deepLink]);
    const handleToggle = React.useCallback((next: boolean) => { void onToggle(row, next); }, [onToggle, row]);
    const handlePress = React.useCallback(() => { void openRef.current(row, anchorRef); }, [row]);
    return (
        <View ref={anchorRef} collapsable={false}>
            <TriggerRow
                testID={`workflows-column:trigger:${row.automationId}${props.multiple ? `:${row.triggerId}` : ''}`}
                presentation="column"
                glyph={row.glyph}
                // "{when}" over "{then summary}" (04 §3.3); a 0.2 Automation keeps its own name.
                title={props.reviewRequired ? row.title : row.legacy?.title ?? row.title}
                qualifier={row.legacy?.qualifier ?? row.subtitle}
                qualifierTime={row.legacy?.qualifierTime}
                enabled={!row.off}
                multiline={!!row.legacy}
                attention={props.reviewRequired ? t('workflows.triggers.legacy.reviewReason')
                    : row.turnOffPending ? t('workflows.triggers.custody.turnOffPending.title') : row.sourceWarning}
                toggleDisabled={props.pending || props.reviewRequired || props.row.sourceGone === true}
                onToggle={handleToggle}
                onPress={handlePress}
            />
        </View>
    );
});

/** An opened revision is kept while editing: a refresh cannot replace a dirty draft. */
function AccountTriggerPopover(props: Readonly<{
    accountLifetime?: ServerAccountScopeLifetime | null;
    set: WorkflowTriggerSetV1;
    triggerId: AccountTriggerRow['triggerId'];
    anchorRef: React.RefObject<View | null>;
    workflowOptions: ReturnType<typeof useTriggerThenOptions>['workflowOptions'];
    refusal?: string;
    pushAskOnly?: true;
    sourceUnavailable?: true;
    onRequestClose: () => void;
    onWritten: (written?: WorkflowTriggerSetV1) => void;
    onToggleEnabled?: React.ComponentProps<typeof TriggerPopover>['onToggleEnabled'];
    /** A saved one-time schedule that already ran says so under the title until its time is changed. */
    subtitle?: string;
    onHistory?: () => void;
    pushedPage?: React.ComponentProps<typeof TriggerPopover>['pushedPage'];
    limitPause?: React.ReactNode;
    onSaveAsWorkflow?: (target: TriggerTargetV1) => void;
    initialEventSeed?: PluginUiOpenAutomationEventRequestV1;
    initialEventEditSeed?: PluginEventAutomationEditSeed;
}>) {
    const [draftProject, setProject] = React.useState<WorkflowRunsOnTargetV1 | null>(() =>
        props.set.deploymentEnvironment ? null : props.set.project ?? null);
    const runNow = useAutomationRunNowController(props.accountLifetime);
    const form = readWorkflowTriggerSetForm(props.set, props.triggerId);
    const { set } = props;
    const router = useRouter();
    const boundaryRef = usePopoverBoundaryRef();
    // A file that can't start opens in its own editor, which says what is wrong in it.
    const file = props.sourceUnavailable ? readRepositoryTriggerFile(set) : null;
    const fileProject = set.project?.machineId === undefined ? undefined : set.project;
    const openFile = file && fileProject ? () => {
        const lifetime = props.accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : props.accountLifetime;
        if (!lifetime?.isCurrent()) return;
        props.onRequestClose();
        router.push(createRepositoryWorkflowEditorRoute({ project: fileProject, workflow: file.workflow }, lifetime) as never);
    } : undefined;
    const project = set.deploymentEnvironment ? set.project ?? null : draftProject;
    const receipt = useWorkflowTriggerWriteReceipt(props.accountLifetime, props.onWritten);
    const needsReview = set.legacy?.lockedReason === 'review_required';
    const placements = set.placements ?? [];
    const placementMachineIds = React.useMemo(() => placements.map((placement) => placement.machineId), [placements]);
    const placementMachineNames = useMachineDisplayNamesById(placementMachineIds, { serverId: props.accountLifetime?.scope.serverId });
    const triggerId = props.triggerId;
    const savedTrigger = set.triggers.find(trigger => trigger.id === triggerId);
    const accountReviewHabit = triggerId !== null && findAccountReviewHabit([set], triggerId) !== null;
    const whenKind = form?.when.kind;
    const pullRequestWhen = whenKind === 'prComment' || whenKind === 'ciFailed' ? whenKind : undefined;
    const whenKinds: readonly SessionTriggerWhenKind[] = accountReviewHabit ? Object.values(REVIEW_HABIT_WHEN_KIND)
        : set.observationOnly ? ['pluginEvent']
        : pullRequestWhen ? [pullRequestWhen, 'schedule', 'pluginEvent']
        : form !== null && isSessionLifecycleWhen(form.when) ? [form.when.kind, 'schedule', 'pluginEvent']
        : ['schedule', 'pluginEvent'];
    const controllerField = set.deploymentEnvironment
        && !(set.observationOnly && savedTrigger?.kind === 'pluginEvent' && isHealthCheckEventSourceV1(savedTrigger))
        ? <EnvironmentTriggerController testID={set.executionPlacement === 'cloud' ? "workflows-column-trigger-controller" : "workflows-column-trigger-runs-on"}
            environment={set.deploymentEnvironment}
            label={set.observationOnly || set.executionPlacement === 'cloud' ? t('projects.deployments.sectionController') : undefined} /> : null;
    const cloudSchedule = readAccountCloudDataViewSchedule(set);
    const searchConsole = set.cloudGscSchedule;
    const searchConsoleScheduleActive = set.enabled && savedTrigger?.enabled;
    const canEditSearchConsole = props.refusal === undefined && searchConsole !== undefined
        && set.triggers.length === 1 && savedTrigger?.kind === 'schedule' && savedTrigger.schedule.kind === 'interval';
    const brokerConfigured = usePrivateBrokerConfigured(props.accountLifetime?.scope.serverId,
        canEditSearchConsole && props.accountLifetime !== null);
    const observesReportPlacement = set.scopeSessionId != null && set.target?.kind === 'workflow'
        && set.context?.reportOnly === true && set.enabled && savedTrigger?.kind === 'schedule' && savedTrigger.enabled;
    const observesSearchConsole = canEditSearchConsole && brokerConfigured && searchConsoleScheduleActive && searchConsole?.brokerPermission;
    const scheduleRuns = useWorkflowRunWindow(`trigger:${triggerId ?? ''}`, {
        accountLifetime: props.accountLifetime,
        enabled: !props.pushedPage && Boolean(observesReportPlacement || observesSearchConsole),
        includeFailureDetails: false,
    });
    const latestScheduleRun = scheduleRuns.rows.find(({ summary }) => {
        if (summary?.origin.kind !== 'automation' || summary.origin.automationId !== set.automationId) return false;
        const cause = summary.origin.cause;
        return cause?.kind === 'trigger' && cause.triggerKind === 'schedule' && cause.triggerId === triggerId
            && cause.triggerRevision === savedTrigger?.revision;
    })?.summary;
    const searchConsoleNeedsConsent = latestScheduleRun?.state === 'failed'
        && hostedWorkflowNeedsNewBrokerConsent(latestScheduleRun.errorCode);
    const savedScheduleProblem = observesReportPlacement && latestScheduleRun?.state === 'failed'
        && latestScheduleRun.errorCode === 'session_trigger_project_mismatch'
        ? describeKnownWorkflowRunFailure(latestScheduleRun.errorCode) : null;
    const canAuthorizeSearchConsole = canEditSearchConsole && brokerConfigured
        && (!searchConsoleScheduleActive || searchConsole.brokerPermission === undefined || searchConsoleNeedsConsent);
    const authorizeSearchConsole = async () => {
        if (!canAuthorizeSearchConsole || triggerId === null || !searchConsole) return;
        const accountLifetime = props.accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : props.accountLifetime;
        if (!accountLifetime?.isCurrent()) return;
        try {
            const { presentConnectSheet } = await import('@/components/settings/connectedServices/setup/ConnectedServiceSetupModal');
            if (!accountLifetime.isCurrent()) return;
            const account = searchConsole.connectedAccountId ? { service: gscServiceRef, accountId: searchConsole.connectedAccountId } : undefined;
            const selected = await presentConnectSheet({
                scope: accountLifetime.scope,
                service: gscServiceRef,
                intent: searchConsole.brokerPermission ? 'link' : account ? 'reconnect' : 'add',
                ...(account ? { account } : {}),
            });
            if (selected.kind === 'dismissed' || !accountLifetime.isCurrent()) return;
            const saved = await updateWorkflowTrigger({
                automationId: set.automationId,
                triggerId,
                expectedRevision: set.revision,
                patch: { cloudGrowth: {
                    siteId: searchConsole.siteId,
                    jobKind: 'gsc_sync',
                    gscProperty: searchConsole.property,
                    connectedAccountId: selected.account.accountId,
                } },
            }, { accountLifetime });
            if (accountLifetime.isCurrent()) receipt.finish(saved);
        } catch (error) {
            if (accountLifetime.isCurrent()) Modal.alert(t('common.error'), formatWorkflowProblemMessage(error));
        }
    };
    const savedLimit = triggerId === null ? null : set.context?.spendingLimits?.[triggerId] ?? null;
    const [limit, setLimit] = React.useState(savedLimit);
    const deploymentTrigger = set.context?.deploymentTriggers?.find(trigger => trigger.triggerId === triggerId);
    const { serverId: deploymentServerId, environmentId: deploymentEnvironmentId } = set.context?.inputs ?? {};
    const deploymentEnvironment = typeof deploymentServerId === 'string' && typeof deploymentEnvironmentId === 'string'
        ? { serverId: deploymentServerId, environmentId: deploymentEnvironmentId } : null;
    const [branch, setBranch] = React.useState(deploymentTrigger?.branch ?? '');
    const [actionApproval, setActionApproval] = React.useState<'automatic' | 'ask' | undefined>();
    const hostedPush = deploymentTrigger?.brokerManaged === true;
    const hostedPushEnvironment = useEnvironmentRecord(hostedPush ? deploymentEnvironment?.serverId ?? null : null,
        hostedPush ? deploymentEnvironment?.environmentId ?? null : null);
    // Such a trigger on a Team's Environment deploys with the key shared with that Team.
    const teamKey = hostedPushEnvironment.value?.environment.owner.kind === 'team';
    const savedActionApproval = hostedPush
        ? (set.context?.actionAsks?.some(id => id === triggerId) ? 'ask' : 'automatic')
        : (set.context?.actionApprovals?.some(approval => approval.triggerId === triggerId) ? 'automatic' : 'ask');
    const managed = set.target && readManagedMachineTriggerAction(set.target);
    // Ending a computer on a schedule uses no AI.
    const limitsSpending = !managed && canLimitScheduleSpending(set);
    const activeAccountScope = useActiveServerAccountScope();
    const accountScope = props.accountLifetime === undefined ? activeAccountScope : props.accountLifetime?.scope;
    const serverId = accountScope?.serverId ?? '';
    const inventory = useManagedMachineInventory(managed && serverId && !props.pushedPage ? [serverId] : [], managed?.input.managedId);
    const entry = inventory.entries[serverId];
    const machine = managed && entry?.status === 'ready' && entry.homeId === managed.input.homeId && entry.accountId === accountScope?.accountId
        && entry.machines[0]?.archivedAt === undefined ? entry.machines[0] : undefined;
    const reviewedCapabilities = machine?.reviewedFacts?.retentionCapabilities;
    const fallbackLaunch = reviewedCapabilities ? undefined : machine?.launch;
    const { descriptor } = useManagedProvisionerPresentation({
        serverId, purpose: 'mark', controller: fallbackLaunch ? machine?.controller : undefined,
        accountScope: fallbackLaunch ? accountScope : undefined, provider: fallbackLaunch?.provider, schemaVersion: fallbackLaunch?.schemaVersion,
    });
    const supportedIntents = machine ? managedControlRetentionIntents(machine, reviewedCapabilities ?? descriptor?.retention) : [];
    const actionChoices = managed ? {
        fixedInputFields: MANAGED_END_FIXED_FIELDS,
        actions: supportedMachineRetentionEffectsV1(supportedIntents).map(effect => readTriggerThen(buildManagedCreationScopeTriggerTarget({
            homeId: managed.input.homeId, managedId: managed.input.managedId, effect, supportedIntents,
            ...('afterMs' in managed.input ? { afterMs: managed.input.afterMs } : {}),
        }))).filter(action => action.kind === 'doAction'),
    } : undefined;
    const effectiveInitialEventSeed = React.useMemo<PluginEventAutomationSetupSeed | undefined>(() => {
        if (deploymentTrigger === undefined || savedTrigger?.kind !== 'pluginEvent' || savedTrigger.observation.kind === 'durablePush') {
            return props.initialEventSeed;
        }
        return {
            ...(props.initialEventSeed ?? { eventRef: savedTrigger.eventRef, setupInput: {} }),
            allowedObservationTransports: ['checkpointedPull'],
        };
    }, [deploymentTrigger, props.initialEventSeed, savedTrigger]);
    const confirmedWebhookEndpointId = savedTrigger?.kind === 'pluginEvent' && savedTrigger.observation.kind === 'durablePush'
        ? savedTrigger.observation.webhookEndpointId
        : null;
    return (
        <TriggerPopover
            testID="workflows-column-trigger-popover"
            anchorRef={props.anchorRef}
            boundaryRef={set.scopeSessionId ? boundaryRef ?? undefined : undefined}
            onRequestClose={props.onRequestClose}
            onHistory={props.onHistory}
            pushedPage={props.pushedPage}
            triggerSet={set.context}
            whenKinds={whenKinds}
            changeWhen={accountReviewHabit ? (kind, when) => isSessionLifecycleWhen(when)
                && (kind === REVIEW_HABIT_WHEN_KIND.eachTurn || kind === REVIEW_HABIT_WHEN_KIND.eachCommit)
                ? setReviewHabitWhenKind(when, kind) : undefined : undefined}
            preserveUneditedWorkflowInputs={accountReviewHabit}
            sessionId={pullRequestWhen === undefined ? null : set.scopeSessionId ?? null}
            serverId={props.accountLifetime?.scope.serverId}
            accountLifetime={props.accountLifetime}
            initial={form}
            newTitle={cloudSchedule ? formatTriggerSummary(cloudSchedule)
                : props.sourceUnavailable && savedTrigger ? formatTriggerSummary(savedTrigger) : undefined}
            onOpenFile={openFile}
            submitRefusal={props.refusal ?? (form === null ? t('workflows.triggers.legacy.changeUnavailable') : undefined)}
            savedNextRunAt={savedTrigger?.kind === 'schedule' ? savedTrigger.nextRunAt : null}
            savedScheduleHold={readTriggerScheduleHold(set, savedTrigger?.id)}
            savedScheduleProblem={savedScheduleProblem}
            initialEventSeed={effectiveInitialEventSeed}
            autoOpenEventEditor={Boolean(props.initialEventSeed)}
            initialEventEditSeed={props.initialEventEditSeed}
            actionChoices={actionChoices}
            manual={triggerId === null}
            submitNotice={set.legacy ? [t(needsReview ? 'workflows.triggers.legacy.reviewReason' : 'workflows.triggers.legacy.editNotice'),
                ...(props.refusal !== undefined ? [] : [t(needsReview ? 'workflows.triggers.legacy.reviewConversionNotice' : 'workflows.triggers.legacy.conversionBoundary')])].join('\n') : undefined}
            submitLabel={needsReview ? t('common.save') : undefined}
            workflowOptions={props.workflowOptions}
            machineId={project?.machineId ?? null}
            sessionPlacement={project?.sessionPlacement}
            directory={project?.directory ?? null}
            {...(triggerId !== null && form?.when.kind === 'pluginEvent' ? { eventEdit: { automationId: set.automationId, triggerId } } : {})}
            hostComplete={hostedPush ? !teamKey || namesExactDeploymentBranch(branch) : project !== null}
            fixedEventSource={hostedPush}
            readOnly={set.executionPlacement === 'cloud' ? { notice: t('workflows.triggers.popover.ownerManagedSchedule') } : undefined}
            setRows={(when, onChange) => {
                return <>
                {props.limitPause}
                {set.turnOffPending ? <TriggerTurnOffPendingCard testID="workflows-column-trigger-turn-off-pending" set={set}
                    accountLifetime={props.accountLifetime} onTurnedOff={(written) => { props.onWritten(written); props.onRequestClose(); }} /> : null}
                {accountReviewHabit && isSessionLifecycleWhen(when) ? <ReviewHabitLaunchProfileField
                    accountLifetime={props.accountLifetime} profileId={readReviewHabitLaunchProfile(when.filter)}
                    onChange={profileId => onChange({ ...when, filter: setReviewHabitLaunchProfile(when.filter, profileId) })} /> : null}
                {needsReview && placements.length > 1 ? <Item mode="info"
                    title={t('workflows.triggers.row.machines', { count: placements.length })}
                    subtitle={placements.map((placement) => `${placementMachineNames[placement.machineId] ?? getMachineDisplayName({ id: placement.machineId, absence: 'unlisted' })} · ${placement.directory}`).join('\n')}
                    subtitleLines={0} showChevron={false} /> : null}
                {canAuthorizeSearchConsole && searchConsole ? <Item
                    title={t('workflows.triggers.hosted.resumeSearchConsole')}
                    subtitle={searchConsole.property}
                    testID="workflows-column-trigger-search-console-broker"
                    onPress={authorizeSearchConsole} /> : null}
                {hostedPush ? null : set.deploymentEnvironment && set.executionPlacement !== 'cloud'
                    ? controllerField
                    : <TriggerRunsOnRow testID="workflows-column-trigger-runs-on" target={project}
                        executionPlacement={set.executionPlacement}
                        copyOnceScheduleWarning={when.kind === 'schedule'}
                        allowRestrictedSchedule={when.kind === 'schedule' && !set.scopeSessionId && !set.context?.visibleTeamId
                            && set.triggers.every(trigger => trigger.id === triggerId || !trigger.enabled || trigger.kind === 'schedule')}
                        onChange={setProject} accountLifetime={props.accountLifetime}
                        description={t('workflows.triggers.editor.runsOnAccountDescription')} />}
                {set.executionPlacement === 'cloud' ? controllerField : null}
            </>;
            }}
            showThen={deploymentTrigger ? false : undefined}
            scheduledActionApproval={deploymentTrigger || set.scopeSessionId ? undefined : {
                project,
                saved: savedTrigger?.kind === 'schedule' && form?.kind === 'execution' && form.then.kind === 'doAction'
                    ? { then: form.then, project: set.project ?? null,
                        approval: set.context?.actionAsks?.some(id => id === triggerId) ? 'ask' : 'automatic',
                        askOnEdit: form.then.actionId === MACHINE_SERVICE_EXEC_ACTION_ID }
                    : undefined,
            }}
            afterRows={deploymentTrigger ? when => <DeploymentPushTriggerFields branch={branch} onBranchChange={setBranch}
                teamKey={teamKey} approval={actionApproval ?? savedActionApproval} onApprovalChange={setActionApproval}
                askOnlyReason={props.pushAskOnly ? t('projects.deployments.overviewStatus.pushAccount.askOnly') : undefined}
                environment={deploymentEnvironment}
                source={when.kind === 'pluginEvent' ? when.value : undefined}
                confirmedWebhookEndpointId={confirmedWebhookEndpointId} /> : set.observationOnly ? controllerField
                : limitsSpending ? when => <ScheduleSpendingLimit testID="workflows-column-trigger" when={when}
                    placement={project?.sessionPlacement} limit={limit} onChange={setLimit}
                    usageSource={triggerId !== null && savedLimit && savedTrigger?.kind === 'schedule' && savedTrigger.schedule.kind !== 'once'
                        ? { automationId: set.automationId, triggerId, accountLifetime: props.accountLifetime, savedLimit }
                        : undefined} /> : undefined}
            onRunNow={!hostedPush && !needsReview && triggerId === null ? async () => { await runNow.runNow(set.automationId, 'newSession'); } : undefined}
            onToggleEnabled={props.onToggleEnabled}
            subtitle={props.subtitle}
            onSaveAsWorkflow={needsReview ? undefined : props.onSaveAsWorkflow}
            onSubmit={async (value, write) => {
                // A save whose webhook was refused is already stored: go on from what it wrote.
                const base = receipt.refused?.set ?? set;
                const expectedRevision = base.revision;
                if (hostedPush && deploymentTrigger && triggerId !== null) {
                    receipt.finish(await updateWorkflowTrigger({
                        automationId: set.automationId, triggerId, expectedRevision,
                        patch: { deployment: buildDeploymentPushFilter(branch, deploymentTrigger),
                            ...(actionApproval === undefined ? {} : { actionApproval }) },
                    }, props.accountLifetime === undefined ? {} : { accountLifetime: props.accountLifetime }));
                    return;
                }
                if (write.observationOnly && write.trigger !== null && triggerId !== null) {
                    const { enabled: _enabled, ...definition } = write.trigger;
                    const saved = await updateWorkflowTrigger({ automationId: set.automationId, triggerId, expectedRevision,
                        patch: { trigger: definition } },
                        props.accountLifetime === undefined ? {} : { accountLifetime: props.accountLifetime });
                    receipt.finish(saved);
                    return;
                }
                const nextApproval = deploymentTrigger ? actionApproval ?? savedActionApproval : write.actionApproval;
                const target = write.target ?? (deploymentTrigger ? set.target : null);
                if (target === null || project === null) return;
                const definition = write.trigger === null ? null : (({ enabled: _enabled, ...definition }) => definition)(write.trigger);
                const managedGithubRepositoryId = deploymentTrigger ? readDeploymentPushManagedRepositoryId(write.trigger) : undefined;
                const executionTarget = buildTriggerExecutionTarget(value.then, base.context?.executionTarget);
                const inputs = deploymentTrigger ? base.context?.inputs ?? {} : write.inputs;
                // Schedule edits and habit cadence edits keep the existing setup. Send only fields the person edited.
                const patchChangedFields = !needsReview && (accountReviewHabit || (definition?.kind === 'schedule'
                    && base.triggers.find(trigger => trigger.id === triggerId)?.kind === 'schedule'));
                const changed = (next: unknown, saved: unknown) => !patchChangedFields || !sameStrictJsonValue(next, saved);
                const saved = await updateWorkflowTrigger({
                    automationId: set.automationId,
                    ...(triggerId === null ? {} : { triggerId }),
                    expectedRevision,
                    ...(needsReview ? { confirmLegacyConversion: true } : {}),
                    patch: {
                        ...(!patchChangedFields && base.context ? (({ workspace: _workspace, inlineDefinition: _inlineDefinition, inlineSavedBy: _inlineSavedBy, onComplete: _onComplete,
                            actionApprovals: _actionApprovals, actionAsks: _actionAsks, deploymentTriggers: _deploymentTriggers,
                            approvalProfileId: _approvalProfileId, approvalProfileChosen: _approvalProfileChosen,
                            workflowTarget: _workflowTarget, presetTarget: _presetTarget, spendingLimits: _spendingLimits,
                            ...context }) => context)(base.context) : {}),
                        ...(nextApproval === undefined ? {} : { actionApproval: nextApproval }),
                        ...(managedGithubRepositoryId === undefined ? {} : { managedGithubRepositoryId }),
                        ...(deploymentTrigger && branch !== (deploymentTrigger.branch ?? '')
                            ? { deployment: buildDeploymentPushFilter(branch, deploymentTrigger) } : {}),
                        ...(changed(target, base.target) ? { target } : {}),
                        ...(!set.deploymentEnvironment && changed(project, base.project) ? { project } : {}),
                        ...(triggerId === null || definition === null ? {} : { trigger: definition }),
                        ...(limitsSpending && definition?.kind === 'schedule' && canLimitWhen(value.when) && !sameStrictJsonValue(limit, savedLimit) ? { spendingLimit: limit } : {}),
                        ...(needsReview ? { enabled: value.enabled } : {}),
                        ...(changed(executionTarget, base.context?.executionTarget) ? { executionTarget } : {}),
                        ...(changed(inputs, base.context?.inputs ?? {}) ? { inputs } : {}),
                    },
                }, props.accountLifetime === undefined ? {} : { accountLifetime: props.accountLifetime });
                if (deploymentTrigger) showDeploymentPushDeliveryResult(saved?.managedGithubRepositoryHook);
                receipt.finish(saved);
            }}
            onDelete={async () => {
                const receipt = await removeWorkflowTrigger(accountTriggerRemoval(set, triggerId),
                    props.accountLifetime === undefined ? {} : { accountLifetime: props.accountLifetime });
                props.onWritten();
                publishWorkflowTriggerPostWriteFailure(receipt, { set, triggerId });
            }}
        />
    );
}

type NewAccountTriggerPopoverProps = Readonly<{
    deploymentEnvironment?: DeploymentEnvironmentRefV1;
    /** A null value means an Environment starter is saving a personal schedule. */
    scheduleEnvironment?: DeploymentEnvironmentRefV1 | null;
    anchorRef: React.RefObject<View | null>;
    onRequestClose: () => void;
    eventSeed?: PluginUiOpenAutomationEventRequestV1;
    accountLifetime?: ServerAccountScopeLifetime | null;
    /** Opened from a Machine's own Triggers section: Runs on starts at that Machine. */
    initialProject?: WorkflowRunsOnTargetV1;
    initialActionTargets?: readonly TriggerTargetV1[];
    askByDefault?: boolean;
    /** The Library's New schedule entry starts at the schedule picker. */
    scheduleOnly?: true;
    /** The saved Data View New schedule was opened for: chosen for a cloud read, named in the prompt anywhere else. */
    initialDataView?: HostedDataViewSelection;
    /** The Account's sets that Data View's own saved schedules are among: listed above the new one. */
    savedSchedules?: Readonly<{ sets: readonly WorkflowTriggerSetV1[]; onOpen: (schedule: SavedDataViewSchedule) => void }>;
    /** A Machine schedule opened inside a Workflow is added to that Workflow's unsaved draft. */
    onAddWorkflowSchedule?: (when: Extract<TriggerWhenValue, { kind: 'schedule' }>, project: WorkflowRunsOnTargetV1 | null) => void;
}>;

export function NewAccountTriggerPopover(props: NewAccountTriggerPopoverProps): React.ReactElement {
    const eventSeed = props.eventSeed;
    return eventSeed?.sourceInstanceId
        ? <ExistingAccountEventSourceIntake {...props} eventSeed={eventSeed} sourceInstanceId={eventSeed.sourceInstanceId} />
        : <NewAccountTriggerDraftPopover {...props} />;
}

/** Resolve private source identity once; an opened revision remains the editor's draft. */
function ExistingAccountEventSourceIntake(props: Omit<NewAccountTriggerPopoverProps, 'eventSeed'> & Readonly<{
    eventSeed: PluginUiOpenAutomationEventRequestV1;
    sourceInstanceId: string;
}>): React.ReactElement {
    const inventory = useWorkflowTriggerSets({ scope: 'account_inline' }, props.accountLifetime);
    const inventorySets = React.useRef(inventory.sets);
    inventorySets.current = inventory.sets;
    const thenOptions = useTriggerThenOptions(props.accountLifetime === undefined ? {} : { accountLifetime: props.accountLifetime });
    const [resolution, setResolution] = React.useState<
        | Readonly<{ kind: 'loading' }>
        | Readonly<{ kind: 'unavailable'; failure?: unknown }>
        | Readonly<{ kind: 'new' }>
        | Readonly<{ kind: 'existing'; set: WorkflowTriggerSetV1; seed: PluginEventAutomationEditSeed; pushAskOnly?: true }>
    >({ kind: 'loading' });
    const { pluginId, localId } = props.eventSeed.eventRef;
    React.useEffect(() => {
        if (resolution.kind !== 'loading' || inventory.status !== 'ready') return;
        const lifetime = props.accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : props.accountLifetime;
        if (!lifetime?.isCurrent()) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        void (async () => {
            const candidates = inventorySets.current.flatMap(set => set.triggers.flatMap(trigger =>
                trigger.kind === 'pluginEvent' && trigger.eventRef.pluginId === pluginId && trigger.eventRef.localId === localId
                    ? [{ set, automationId: set.automationId, triggerId: trigger.id }] : []));
            const seeds = await sync.getAutomationPluginEventEditSeeds(candidates, controller.signal, { accountLifetime: lifetime });
            if (controller.signal.aborted || !lifetime.isCurrent()) return;
            if (!seeds) {
                setResolution({ kind: 'unavailable' });
                return;
            }
            const matches = seeds.flatMap((seed, index) => seed.source.sourceInstanceId === props.sourceInstanceId
                ? [{ set: candidates[index]!.set, seed }] : []);
            const [match] = matches;
            if (matches.length === 0) setResolution({ kind: 'new' });
            else if (matches.length === 1 && match && readWorkflowTriggerSetForm(match.set, match.seed.triggerId)) {
                const refusal = await readHostedPushEditRefusal(match.set, match.seed.triggerId, lifetime, controller.signal);
                if (!controller.signal.aborted && lifetime.isCurrent()) {
                    setResolution({ kind: 'existing', ...match, ...(refusal ? { pushAskOnly: true } : {}) });
                }
            } else setResolution({ kind: 'unavailable' });
        })().catch(failure => {
            if (!controller.signal.aborted && lifetime.isCurrent()) setResolution({ kind: 'unavailable', failure });
        });
        return () => { retirement.dispose(); controller.abort(); };
    }, [inventory.status, localId, pluginId, props.accountLifetime, props.sourceInstanceId, resolution.kind]);
    if (resolution.kind === 'unavailable' || (resolution.kind === 'loading' && inventory.status === 'failed')) {
        const failure = resolution.kind === 'unavailable' ? resolution.failure : inventory.failure;
        const code = failure instanceof HappyError || failure instanceof WorkflowActionError ? failure.code : null;
        return <SurfaceStateCard
            testID="automation-event-source-intake-unavailable" size="line" kind="unavailable"
            title={t('automations.form.trigger.sourceUnavailable')}
            reason={failure === undefined ? undefined : formatWorkflowProblemMessage(failure)}
            diagnosticCode={code ?? undefined}
            action={{ label: t('common.retry'), onPress: () => { inventory.retry(); setResolution({ kind: 'loading' }); } }} />;
    }
    if (resolution.kind === 'loading') return <SurfaceStateCard size="line" kind="loading" title={t('common.loading')} />;
    if (resolution.kind === 'new') return <NewAccountTriggerDraftPopover {...props} />;
    const { seed, set } = resolution;
    const eventSeed: PluginUiOpenAutomationEventRequestV1 = {
        ...props.eventSeed,
        ...(seed.observation.kind === 'durablePush' ? {} : { monitoringMachineId: seed.observation.watcherMaterializationRef.machineId }),
        setupInput: { ...Object.fromEntries<PluginEventAutomationEditSeed['source']['sourceConfig']>(
            Object.entries(seed.source.sourceConfig ?? {})), ...props.eventSeed.setupInput },
    };
    return <AccountTriggerPopover set={set} triggerId={seed.triggerId} anchorRef={props.anchorRef}
        accountLifetime={props.accountLifetime} workflowOptions={thenOptions.workflowOptions}
        pushAskOnly={resolution.pushAskOnly} initialEventSeed={eventSeed} initialEventEditSeed={seed} onRequestClose={props.onRequestClose}
        onWritten={() => { fireAndForget(sync.refreshAutomations()); props.onRequestClose(); }} />;
}

function NewAccountTriggerDraftPopover(props: NewAccountTriggerPopoverProps): React.ReactElement {
    const thenOptions = useTriggerThenOptions(props.accountLifetime === undefined ? {} : { accountLifetime: props.accountLifetime });
    const eventSeed = props.eventSeed;
    const deploymentSchedule = props.onAddWorkflowSchedule ? props.deploymentEnvironment : undefined;
    const [draftProject, setProject] = React.useState<WorkflowRunsOnTargetV1 | null>(() =>
        deploymentSchedule ? null : props.initialProject ?? null);
    const project = deploymentSchedule ? props.initialProject ?? null : draftProject;
    const [wantsCloud, setCloud] = React.useState(props.initialDataView !== undefined);
    const offersCloudRunner = props.scheduleOnly === true && !deploymentSchedule;
    const offersProvisioning = () => props.accountLifetime !== null && canArmWorkflowAwayFromOwnComputers()
        && props.onAddWorkflowSchedule === undefined && Platform.OS !== 'web';
    const brokerAvailable = usePrivateBrokerAvailable(props.accountLifetime?.scope.serverId,
        (offersCloudRunner || offersProvisioning()) && props.accountLifetime !== null);
    const cloud = brokerAvailable && wantsCloud;
    const [limit, setLimit] = React.useState<ScheduleLimit | null>(null);
    const [fundedProvisioning, setFundedProvisioning] = React.useState(false);
    const [view, setView] = React.useState<HostedDataViewSelection | null>(props.initialDataView ?? null);
    const [delivery, setDelivery] = React.useState<HostedScheduleDeliveryDraft>(initialHostedScheduleDelivery);
    const cloudDraft = React.useRef<ReturnType<typeof newHostedDataViewAutomationDraft> | null>(null);
    const receipt = useWorkflowTriggerWriteReceipt(props.accountLifetime, () => fireAndForget(sync.refreshAutomations()));
    const canChooseProvisioning = () => offersProvisioning() && brokerAvailable && !cloud && project?.sessionPlacement?.kind === 'preset';
    // A computer from the Home starts a Run's Sessions without the person's Before triggers. The answer is
    // asked for when the popover opens and enters the row only with a choice made here, so a late one moves nothing.
    const beforeTriggers = React.useRef(false);
    const [beforeTriggersSkipped, setBeforeTriggersSkipped] = React.useState(false);
    const activeLifetime = useActiveServerAccountScopeLifetime(offersProvisioning() && props.accountLifetime === undefined);
    const beforeTriggersLifetime = offersProvisioning() ? props.accountLifetime ?? activeLifetime : null;
    const scope = beforeTriggersLifetime?.scope;
    const placement = project?.sessionPlacement;
    const fixed = scope && canChooseProvisioning() ? readFixedProvisionBroker(scope.serverId) : null;
    const checkScheduledProvision = fixed?.kind === 'unavailable' && scope !== undefined && placement?.kind === 'preset'
        && placement.homeId === getServerProfileById(scope.serverId)?.serverIdentityId;
    const { state: presetRead } = useMachinePreset(checkScheduledProvision ? scope.serverId : '', checkScheduledProvision ? placement.presetId : '');
    const preset = presetRead.value;
    const armPlacement = preset && scope && projectPresetArmingPlacement(preset, scope.accountId);
    const canUseScheduledProvision = !!preset && preset.archivedAt === undefined && !!armPlacement && armPlacement.kind !== 'device'
        && readAutomationArmingKindV1(armPlacement) === 'hosted-workflow' && !readHeldWorkflowSetupRefusalV1(preset.setup);
    const size = canUseScheduledProvision && preset.funding?.kind === 'home' ? preset.funding.size : undefined;
    const { binding } = useServerCredentialAccountScopeBinding(size !== undefined ? scope?.serverId : null);
    const rental = useWorkflowCloudComputerOffer(binding && scope && areServerAccountScopesEqual(binding.scope, scope) ? binding : null);
    const check = () => {
        if (!checkScheduledProvision) return null;
        if (!preset) return presetRead.error ?? 'loading';
        if (!canUseScheduledProvision) return null;
        if (size === undefined) return fixed.code;
        if (rental.readFailed) return 'admission_unavailable';
        if (rental.readPending || !rental.offer) return 'loading';
        return selectWorkflowBrokerRentalProviders(rental.offer, size) ? null : fixed.code;
    };
    const scheduledProvisionRefusal = check();
    const provisionRefusalText = scheduledProvisionRefusal === null ? undefined
        : scheduledProvisionRefusal === 'loading' ? t('common.loading')
            : formatWorkflowProblemMessage(new WorkflowActionError({ rawCode: scheduledProvisionRefusal, message: scheduledProvisionRefusal }));
    React.useEffect(() => {
        const lifetime = beforeTriggersLifetime;
        beforeTriggers.current = false;
        if (!lifetime?.isCurrent()) return;
        let active = true;
        void import('@/sync/ops/actions/actionAutomations').then(index => index.hasSessionStartBeforeTriggers(lifetime.scope))
            .then(has => { if (active && lifetime.isCurrent()) beforeTriggers.current = has; }, () => {});
        return () => { active = false; };
    }, [beforeTriggersLifetime]);
    const cloudLifetime = props.accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : props.accountLifetime;
    const { savedSchedules, initialDataView } = props;
    const saved = savedSchedules && initialDataView
        ? readSavedDataViewSchedules(savedSchedules.sets, initialDataView.artifactId) : [];
    return (
        <TriggerPopover
            testID="workflows-column-new-trigger-popover"
            savedSection={savedSchedules && saved.length > 0 ? {
                title: t('workflows.triggers.hosted.savedSchedules'),
                content: <SavedDataViewSchedules schedules={saved} onOpen={savedSchedules.onOpen} />,
            } : undefined}
            newTitle={t(props.scheduleOnly ? 'workflows.triggers.hosted.newSchedule' : 'workflows.triggers.editor.title')}
            // On Happier Cloud the View has a field of its own.
            subject={cloud ? undefined : props.initialDataView?.title}
            submitNotice={readEnvironmentScheduleAuthoring(props.scheduleEnvironment).notice}
            submitLabel={t(cloud && delivery.outcome === 'alert' ? 'workflows.bi.scheduledCreateAlert'
                : cloud && delivery.outcome === 'digest' ? 'workflows.bi.scheduledCreateDigest'
                : props.onAddWorkflowSchedule && !cloud ? 'common.add' : 'common.create')}
            anchorRef={props.anchorRef}
            onRequestClose={props.onRequestClose}
            whenKinds={props.scheduleOnly ? ['schedule'] : ['schedule', 'pluginEvent']}
            sessionId={null}
            initial={null}
            initialWhen={eventSeed ? { kind: 'pluginEvent', value: null, eventRef: eventSeed.eventRef } : undefined}
            initialEventSeed={eventSeed}
            initialActionTargets={props.initialActionTargets}
            initialPrompt={props.initialDataView && t('workflows.triggers.hosted.viewPrompt', { title: props.initialDataView.title })}
            accountLifetime={props.accountLifetime}
            serverId={props.accountLifetime?.scope.serverId}
            workflowOptions={thenOptions.workflowOptions}
            machineId={project?.machineId ?? null}
            sessionPlacement={project?.sessionPlacement}
            directory={project?.directory ?? null}
            showThen={!cloud && props.onAddWorkflowSchedule === undefined}
            scheduledActionApproval={{ project, askByDefault: props.askByDefault }}
            recurringScheduleTimezone={cloud ? 'UTC' : undefined}
            hostComplete={cloud ? view !== null && (delivery.outcome === 'read'
                || readHostedScheduleDelivery(delivery) !== undefined)
                : props.onAddWorkflowSchedule !== undefined || project !== null}
            lockWhileSubmitting={cloud}
            setRows={when => <>
                {deploymentSchedule ? <EnvironmentTriggerController testID="workflows-column-new-trigger-runs-on"
                    environment={deploymentSchedule} /> : <TriggerRunsOnRow
                    testID="workflows-column-new-trigger-runs-on"
                    target={project}
                    custodyPreset={checkScheduledProvision ? preset : undefined}
                    copyOnceScheduleWarning={when.kind === 'schedule'}
                    allowRestrictedSchedule={when.kind === 'schedule' && !props.scheduleEnvironment && !props.deploymentEnvironment}
                    onChange={(next) => {
                        setProject(next);
                        setFundedProvisioning(false);
                        setBeforeTriggersSkipped(beforeTriggers.current);
                    }}
                    accountLifetime={props.accountLifetime}
                    description={t('workflows.triggers.editor.runsOnAccountDescription')}
                    cloudPlacement={offersCloudRunner && brokerAvailable && when.kind === 'schedule' ? { selected: cloud, onChange: setCloud } : undefined}
                />}
                {cloud && <HostedDataViewPicker testID="workflows-column-new-trigger-data-view"
                    accountLifetime={props.accountLifetime} selected={view} onChange={(selection) => {
                        cloudDraft.current = null;
                        setView(selection);
                    }} />}
                {cloud && view && when.kind === 'schedule' ? <HostedDataViewScheduleFields
                    lifetime={cloudLifetime} artifactId={view.artifactId} draft={delivery} onChange={next => {
                        cloudDraft.current = null;
                        setDelivery(next);
                    }} /> : null}
                {canChooseProvisioning() && (when.kind === 'schedule'
                    || (when.kind === 'pluginEvent' && when.eventRef?.pluginId === SEP3415_MCP_EVENTS_PLUGIN_ID_V1)) && <FieldSelect
                    testID="workflows-column-new-trigger-funded-provisioning"
                    title={t('workflows.triggers.hosted.fundedProvisioning')}
                    subtitle={[when.kind === 'schedule' && provisionRefusalText !== undefined ? provisionRefusalText
                        : t('workflows.triggers.hosted.fundedProvisioningProvider'),
                        ...(beforeTriggersSkipped ? [t('workflows.triggers.hosted.fundedProvisioningBeforeTriggers')] : [])].join('\n')}
                    items={[
                        { id: 'existing', title: t('common.no') },
                        { id: 'funded', title: t('common.yes'), disabled: when.kind === 'schedule' && scheduledProvisionRefusal !== null },
                    ]}
                    selectedId={fundedProvisioning ? 'funded' : 'existing'}
                    onSelect={(id) => {
                        if (id === 'funded' && when.kind === 'schedule' && scheduledProvisionRefusal !== null) return;
                        setFundedProvisioning(id === 'funded');
                        setBeforeTriggersSkipped(beforeTriggers.current);
                    }}
                />}
            </>}
            afterRows={cloud || props.onAddWorkflowSchedule ? undefined : when => <ScheduleSpendingLimit
                testID="workflows-column-new-trigger" when={when} placement={project?.sessionPlacement} limit={limit} onChange={setLimit} />}
            onSubmit={async (value, write) => {
                if (cloud) {
                    if (write.trigger?.kind !== 'schedule' || view === null) return false;
                    const lifetime = props.accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : props.accountLifetime;
                    if (!lifetime?.isCurrent()) return false;
                    const selectedDelivery = readHostedScheduleDelivery(delivery);
                    if (delivery.outcome !== 'read' && !selectedDelivery) return false;
                    const draft = cloudDraft.current ??= newHostedDataViewAutomationDraft(view.artifactId, selectedDelivery);
                    if (!await saveHostedDataViewAutomation(draft, write.trigger, lifetime,
                        value.then.kind === 'notifyMe' ? value.then.title : undefined)) return false;
                    fireAndForget(sync.refreshAutomations());
                    return;
                }
                if (props.onAddWorkflowSchedule && value.when.kind === 'schedule') {
                    props.onAddWorkflowSchedule(value.when, project);
                    return;
                }
                if (write.observationOnly && write.trigger !== null) {
                    await receipt.add({
                        trigger: write.trigger,
                        observationOnly: props.deploymentEnvironment
                            ? { ...write.observationOnly, deploymentEnvironment: props.deploymentEnvironment }
                            : write.observationOnly,
                    });
                    return;
                }
                if (write.target === null || write.trigger === null || project === null) return;
                const useFundedProvisioning = fundedProvisioning && canChooseProvisioning() && (write.trigger.kind === 'schedule' || (write.trigger.kind === 'pluginEvent'
                    && 'sourceConfig' in write.trigger && readSep3415ManagedWebhookSourceV1(write.trigger.eventRef, write.trigger.sourceConfig) !== null));
                if (useFundedProvisioning && write.trigger.kind === 'schedule' && scheduledProvisionRefusal !== null) return false;
                const { deploymentEnvironment } = readEnvironmentScheduleAuthoring(props.scheduleEnvironment, write.trigger.kind);
                await receipt.add({
                    target: write.target,
                    project,
                    trigger: write.trigger,
                    executionTarget: buildTriggerExecutionTarget(value.then, receipt.refused?.set.context?.executionTarget
                        ?? (props.initialActionTargets ? { kind: 'detached_run' } : undefined)),
                    inputs: write.inputs,
                    ...(limit !== null && canLimitWhen(value.when) ? { spendingLimit: limit } : {}),
                    ...(write.actionApproval === undefined ? {} : { actionApproval: write.actionApproval }),
                    ...(deploymentEnvironment === undefined ? {} : { deploymentEnvironment }),
                    ...(useFundedProvisioning ? { armingCustody: 'hosted', armingIssuer: 'private_provision_broker' } : {}),
                });
            }}
        />
    );
}

const styles = StyleSheet.create((theme) => ({
    // The column's row inset, so the line's edges sit on the rows' edges.
    stale: { paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.rowInset, paddingTop: theme.space.s4 },
}));

import * as React from 'react';
import { View } from 'react-native';
import { HappierFieldBoxTrigger, HappierPressable, resolveHappierFieldBoxLabel } from '@happier-dev/plugin-ui/presentation';
import { useRouter } from 'expo-router';
import { Switch } from '@/components/ui/forms/Switch';
import { useUnistyles } from 'react-native-unistyles';
import { arePluginMachineExecutionOriginsEqual, getPluginMachineExecutionOriginRef, type PluginMachineExecutionOriginV1 } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';

import { readMachineServicesEventRoleId } from '@happier-dev/plugins-machine-services/health-results';
import { isFolderFileArrivedEventRefV1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';
import { MachineWatchOffNotice } from '@/components/machines/security/MachineWatchOffNotice';
import { HappierBrandMark } from '@/components/ui/media/HappierBrandMark';
import { useInstalledPluginBrandPresentation } from '@/components/plugins/shared/installedPluginBrandPresentation';
import { getPluginExecutionOriginCandidateOrigin, getPluginExecutionOriginCandidateVersion } from '@/sync/domains/machines/administration/pluginExecutionOrigin';
import { machineAdministrationTargetKey } from '@/sync/domains/machines/administration/targetSelection';
import { PluginPresentedExecutionOriginProjectionDemand, readPluginPresentedExecutionOriginProjectionTargets } from '@/sync/domains/machines/administration/usePluginExecutionOriginProjectionDemand';
import { EventSourceApprovalProfile } from './EventSourceApprovalProfile';
import type { GithubHomeAppApproval } from './githubHomeAppDelivery';
import { EVENT_WATCHER_NOT_OWNED, type PluginEventAutomationWatcherFailure } from './pluginEventAutomationObservationBinding';
import { isGithubDeploymentWatchSetup } from './pluginEventAutomationDraft';
import { resolvePluginExecutionOriginReasonDetail as originReasonDetail } from '@/sync/domains/surfaces/copy';
import { resolvePluginEventSourceFailureCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { resolveActionExecutionFailureMessage, resolvePluginOwnFailureText } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { resolveGithubHomeAppFailureCopy } from '@/components/plugins/homeChannelApps/githubHomeAppFailureCopy';
import { SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { flattenSettingsPageCatalog, SETTINGS_PAGE_CATALOG } from '@/components/settings/catalog/pageCatalog';
import { buildPluginsHomeRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { useMachineDisplayNamesById, useServerScopedMachineLabel } from '@/sync/store/hooks';
import { Text } from '@/components/ui/text/Text';
import { StartEllipsisText } from '@/components/ui/text/StartEllipsisText';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { renderDropdownItemTriggerRightElement } from '@/components/ui/forms/dropdown/renderDropdownItemTriggerRightElement';
import { SegmentedTabBar, type SegmentedTab } from '@/components/ui/navigation/SegmentedTabBar';
import { Icon } from '@/components/ui/icons/Icon';
import {
    SelectionList,
    type SelectionListOption,
    type SelectionListStep,
} from '@/components/ui/selectionList';
import { t } from '@/text';

import type {
    PluginEventAutomationComposerModel,
    PluginEventAutomationPluginPresentation,
    PluginEventAutomationWatcherRow,
} from './usePluginEventAutomationComposer';
import { eventAutomationComposerStyles as styles } from './eventAutomationComposerStyles';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { AutomationEventFilterFields, useEventComposerPickerDisclosure } from './AutomationEventFilterFields';

type Props = Readonly<{
    model: PluginEventAutomationComposerModel;
    watcherOnly?: boolean;
    /** The Workflow draft already names the Folder Watch Event on its trigger. */
    folderSetup?: boolean;
    movesSavedWebhook?: boolean;
}>;

function watcherKey(origin: PluginMachineExecutionOriginV1): string {
    return 'materializationRef' in origin ? `${origin.materializationRef.machineId}:${origin.materializationRef.materializationId}`
        : JSON.stringify(origin);
}

/** The watcher's raw identity: support's words, shown only under Technical details. */
function watcherTechnicalId(origin: PluginMachineExecutionOriginV1): string {
    const ref = getPluginMachineExecutionOriginRef(origin);
    return `${ref.machineId} / ${'materializationRef' in origin ? origin.materializationRef.materializationId : ref.pluginId}`;
}

/** Why a watcher cannot observe the selected Event, in the Machines picker's words. */
function watcherFailureDetail(failure: PluginEventAutomationWatcherFailure): string {
    return failure.reason === 'not_owned' ? t('automations.form.trigger.watcherNotOwned')
        : failure.reason === 'observer_binding_unavailable'
            ? t('automations.form.trigger.watcherCannotObserve')
            : originReasonDetail(failure.reason);
}

/** A settings remedy is named by the page it opens, as the settings rail names it. */
function settingsRemedy(path: string): Readonly<{ id: string; path: string; title: string }> {
    const page = flattenSettingsPageCatalog(SETTINGS_PAGE_CATALOG).find((node) => node.route === path);
    return { id: page?.id ?? path, path, title: page?.titleKey ? t(page.titleKey) : t('modals.openSettings') };
}

function EventPluginBrand(props: Readonly<{
    presentation: PluginEventAutomationPluginPresentation;
    testID: string;
}>) {
    const scope = React.useMemo(
        () => new AbortController(),
        [
            props.presentation.eventKey,
            props.presentation.expectedOccurrenceId,
            props.presentation.machineId,
            props.presentation.serverId,
        ],
    );
    React.useEffect(() => () => scope.abort(), [scope]);
    const brand = useInstalledPluginBrandPresentation({
        installedPackage: props.presentation.installedPackage,
        machineId: props.presentation.machineId,
        serverId: props.presentation.serverId,
        signal: scope.signal,
        accountLifetime: props.presentation.accountLifetime,
        isCurrent: props.presentation.isCurrent,
    });
    return brand ? (
        <HappierBrandMark
            brand={brand}
            externallyLabelled
            size="small"
            testID={props.testID}
        />
    ) : null;
}

type DeliveryTabId = PluginEventAutomationComposerModel['observationTransport'] | 'homeApp';

/** The approval this Home's GitHub app waits for: GitHub opens on the person's press, and a refusal stays beside it. */
function GithubHomeAppApprovalCard({ approval }: Readonly<{ approval: GithubHomeAppApproval }>) {
    return (
        <View testID="automation-event-home-app-approval" style={styles.webhookEndpoint}>
            <Text style={styles.webhookEndpointTitle}>
                {t('settingsPlugins.eventAutomationComposer.githubHomeApp.title')}
            </Text>
            {approval.failure ? (
                <Text testID="automation-event-home-app-failure" accessibilityRole="alert" accessibilityLiveRegion="polite"
                    style={styles.unavailableText}>
                    {resolveGithubHomeAppFailureCopy(approval.failure)}
                </Text>
            ) : (
                <Text style={styles.webhookEndpointInstructions}>
                    {t('settingsPlugins.eventAutomationComposer.githubHomeApp.body')}
                </Text>
            )}
            <View style={styles.watcherRemedyActions}>
                {approval.open ? (
                    <RoundButton testID="automation-event-home-app-open" size="small"
                        title={t('settingsPlugins.eventAutomationComposer.githubHomeApp.open')} onPress={approval.open} />
                ) : null}
                <RoundButton testID="automation-event-home-app-check" size="small" display="secondary"
                    title={t('settingsPlugins.eventAutomationComposer.githubHomeApp.checkAgain')}
                    loading={approval.checking} disabled={approval.checking} onPress={approval.checkAgain} />
            </View>
        </View>
    );
}

const NO_HOMES: readonly string[] = [];

/** A cloud computer goes off by itself, and nothing is checked while it is. Quiet for a person's own computer. */
function CloudWatcherNote(props: Readonly<{ serverId: string | null; machineId: string; webhookOffered: boolean }>) {
    const { serverId, machineId } = props;
    const homes = React.useMemo(() => serverId ? [serverId] : NO_HOMES, [serverId]);
    const inventory = useManagedMachineInventory(homes, undefined, undefined, false, machineId);
    const managed = serverId ? inventory.machinesByEnrolledMachineIdByServerId[serverId]?.[machineId] : undefined;
    return managed ? (
        <Text testID="automation-event-only-while-on" style={styles.optionDescription}>
            {t(props.webhookOffered && managed.wakeOnAcceptedMessage
                ? 'settingsPlugins.eventAutomationComposer.onlyWhileOnWebhookWakes'
                : 'settingsPlugins.eventAutomationComposer.onlyWhileOn')}
        </Text>
    ) : null;
}

function formatPayloadSample(value: unknown): string {
    try {
        return JSON.stringify(value, null, 2);
    } catch {
        return '';
    }
}

/**
 * The Event branch of the incumbent Automation popover. It owns only
 * transient control presentation; Event discovery, setup input, Action
 * dispatch, watcher freshness, and durable writes remain with their
 * canonical owners.
 */
export function PluginEventAutomationComposerContent(props: Props) {
    const router = useRouter();
    const { theme } = useUnistyles();
    const [eventPickerOpen, setEventPickerOpen] = React.useState(false);
    const [watcherPickerOpen, setWatcherPickerOpen] = React.useState(false);
    const [filterFieldPickerOpenFor, setFilterFieldPickerOpenFor] = React.useState<string | null>(null);
    const [filterOperatorPickerOpenFor, setFilterOperatorPickerOpenFor] = React.useState<string | null>(null);
    const collapseAllPickers = React.useCallback(() => {
        setEventPickerOpen(false);
        setWatcherPickerOpen(false);
        setFilterFieldPickerOpenFor(null);
        setFilterOperatorPickerOpenFor(null);
    }, []);
    const {
        pickerTriggerRef,
        notePickerCollapsed,
        notePickerTriggerPressed,
    } = useEventComposerPickerDisclosure({
        anyPickerOpen: eventPickerOpen
            || watcherPickerOpen
            || filterFieldPickerOpenFor !== null
            || filterOperatorPickerOpenFor !== null,
        collapseAllPickers,
    });
    const selectedEvent = props.model.selectedEvent;
    const catalogMachineLabel = useServerScopedMachineLabel(props.model.catalogServerId, props.model.catalogMachineId);
    const selectedWatcher = props.model.selectedWatcherOrigin;
    const watcherRows = React.useMemo<readonly PluginEventAutomationWatcherRow[]>(() =>
        props.model.folderWatcherRows ?? props.model.watcherCandidates.map(candidate => ({ candidate })),
    [props.model.folderWatcherRows, props.model.watcherCandidates]);
    // A watcher is a Machine to the person: named as the Machine list names it (name · short suffix).
    const watcherMachineIds = React.useMemo(() => [
        ...watcherRows.map(row => 'candidate' in row
            ? getPluginMachineExecutionOriginRef(getPluginExecutionOriginCandidateOrigin(row.candidate)).machineId
            : row.target.machineId),
        ...(selectedWatcher ? [getPluginMachineExecutionOriginRef(selectedWatcher).machineId] : []),
    ], [watcherRows, selectedWatcher]);
    const watcherMachineNames = useMachineDisplayNamesById(watcherMachineIds,
        props.model.catalogServerId ? { serverId: props.model.catalogServerId } : {});
    const watcherMachineLabel = React.useCallback((machineId: string): string =>
        watcherMachineNames[machineId] ?? t('machine.unnamedMachine'), [watcherMachineNames]);
    const watcherDisplayLabel = React.useCallback((origin: PluginMachineExecutionOriginV1): string =>
        watcherMachineLabel(getPluginMachineExecutionOriginRef(origin).machineId), [watcherMachineLabel]);
    const showsReceiveOn = !props.movesSavedWebhook && props.model.observationTransport === 'durablePush';
    const observationPlacementTitle = props.watcherOnly ? t('projects.deployments.services.checkFrom')
        : props.folderSetup ? t('newSession.wizardSection.machine')
        : showsReceiveOn
        ? t('automations.form.trigger.receiveOn')
        : t('automations.form.trigger.watchFrom');
    const chooseObservationPlacement = props.watcherOnly || !showsReceiveOn
        ? t('projects.open.chooseMachine')
        : t('automations.form.trigger.receiveOn');
    const fieldColors = resolveFieldBoxColors(theme);
    const selectedEventPlugin = selectedEvent ? props.model.getPluginPresentation(selectedEvent) : null;
    const selectedEventAvailability = selectedEventPlugin?.availability ?? null;
    const webhookService = selectedEventPlugin?.displayName ?? null;
    // Index producer-supplied facts without deriving eligibility again. Full
    // origins keep equal Machine ids on different Homes distinct.
    const watcherFailureByOrigin = React.useMemo(() => new Map((props.model.watcherFailures ?? []).map(failure => [
        createCanonicalJsonSigningInput(failure.origin), failure,
    ])), [props.model.watcherFailures]);
    const selectedWatcherFailure = selectedWatcher
        ? watcherFailureByOrigin.get(createCanonicalJsonSigningInput(selectedWatcher)) : undefined;
    const selectedWatcherCurrent = selectedWatcher === null || props.model.eventCatalogStatus === 'loading'
        ? null
        : !selectedWatcherFailure && props.model.watcherCandidates.some(candidate =>
            arePluginMachineExecutionOriginsEqual(getPluginExecutionOriginCandidateOrigin(candidate), selectedWatcher));
    const displayedEvents = props.model.retainedEventOptions ?? props.model.eligibleEvents;
    const eventOptionByKey = React.useMemo(() => new Map(displayedEvents.map((event) => {
        const presentation = props.model.getPluginPresentation(event);
        return [presentation.eventKey, event] as const;
    })), [displayedEvents, props.model.getPluginPresentation]);
    const eventSelectionOptions = React.useMemo<ReadonlyArray<SelectionListOption>>(
        () => displayedEvents.map((event) => {
            const plugin = props.model.getPluginPresentation(event);
            const presentation = props.model.getEventPresentation(event);
            return {
                id: plugin.eventKey,
                testID: `automation-event-option-${event.event.id}`,
                label: presentation.title,
                subtitle: [presentation.description, plugin.displayName].filter(Boolean).join(' · '),
                subtitleLines: 2,
                // The descriptor name leads; the raw Event id stays findable by search.
                searchText: event.event.id,
                exactSearchText: event.event.id,
                accessibilityLabel: [presentation.title, plugin.displayName].filter(Boolean).join(', '),
                icon: (
                    <EventPluginBrand
                        presentation={plugin}
                        testID={`automation-event-plugin-brand-${event.event.id}`}
                    />
                ),
                // Healthy is quiet: only a source that cannot be chosen says so.
                ...(plugin.availability === 'available' ? {} : { rightAccessory: t(plugin.availability === 'loading' ? 'common.loading' : 'common.unavailable') }),
                disabled: plugin.availability !== 'available',
            };
        }),
        [displayedEvents, props.model.getPluginPresentation, props.model.getEventPresentation],
    );
    const eventSelectionStep = React.useMemo<SelectionListStep>(() => ({
        id: 'automation-events',
        inputPlaceholder: t('automations.form.trigger.searchEvents'),
        emptyStateLabel: t('automations.form.trigger.noEligibleEvents'),
        sections: [{
            kind: 'static',
            id: 'events',
            options: eventSelectionOptions,
            virtualization: 'force',
        }],
    }), [eventSelectionOptions]);
    const watcherOptionByKey = React.useMemo(
        () => new Map(props.model.watcherCandidates.map((candidate) => [
            watcherKey(getPluginExecutionOriginCandidateOrigin(candidate)),
            candidate,
        ])),
        [props.model.watcherCandidates],
    );
    const watcherProjectionTargets = React.useMemo(() => readPluginPresentedExecutionOriginProjectionTargets(props.model.watcherCandidates),
        [props.model.watcherCandidates]);
    const watcherSelectionOptions = React.useMemo<ReadonlyArray<SelectionListOption>>(
        // Machines that can watch lead; the ones that can't follow with their reason (PAGE-ACCEPT-176 R10-D3).
        () => watcherRows.map((row): SelectionListOption => {
            if ('target' in row) {
                const key = `machine:${machineAdministrationTargetKey(row.target)}`;
                return {
                    id: key,
                    testID: `automation-event-watcher-option-${key}`,
                    label: watcherMachineLabel(row.target.machineId),
                    subtitle: watcherFailureDetail(row.failure),
                    subtitleLines: 2,
                    disabled: true,
                };
            }
            const { candidate } = row;
            const origin = getPluginExecutionOriginCandidateOrigin(candidate);
            const key = watcherKey(origin);
            const version = getPluginExecutionOriginCandidateVersion(candidate);
            const failure = watcherFailureByOrigin.get(createCanonicalJsonSigningInput(origin)) ?? null;
            return {
                id: key,
                testID: `automation-event-watcher-option-${key}`,
                label: watcherDisplayLabel(origin),
                // The Machines picker's own reason words, ahead of the version they qualify.
                // The version says nothing about a Machine that can't be chosen for whose it is.
                subtitle: props.watcherOnly || failure?.reason === 'not_owned' ? (failure ? watcherFailureDetail(failure) : undefined)
                    : failure ? `${watcherFailureDetail(failure)} · ${version}` : version,
                subtitleLines: failure ? 2 : 1,
                disabled: failure !== null,
            };
        }).sort((left, right) => Number(left.disabled) - Number(right.disabled)),
        [watcherRows, props.watcherOnly, watcherFailureByOrigin, watcherDisplayLabel, watcherMachineLabel],
    );
    // An unavailable row cannot carry its own control (a disabled row disables its secondary
    // actions), so the settings pages that fix them follow the list, once per page. A transient
    // failure recovers on the pushed machine state and earns no control.
    const watcherSettingsRemedies = React.useMemo(() => {
        const paths = new Set<string>();
        for (const failure of watcherFailureByOrigin.values()) {
            if (failure.remediation?.kind === 'openSettings') paths.add(failure.remediation.path);
        }
        return [...paths].map(settingsRemedy);
    }, [watcherFailureByOrigin]);
    const watcherSelectionStep = React.useMemo<SelectionListStep>(() => ({
        id: 'automation-event-watchers',
        inputPlaceholder: chooseObservationPlacement,
        emptyStateLabel: props.watcherOnly ? t('runs.noMachinesAvailable') : t('automations.form.trigger.noEligibleWatchers'),
        sections: [{
            kind: 'static',
            id: 'watchers',
            options: watcherSelectionOptions,
            virtualization: 'force',
        }],
    }), [chooseObservationPlacement, props.watcherOnly, watcherSelectionOptions]);
    // Preserve the selected draft so the user can recover by choosing a
    // replacement source or watcher, but never make an out-of-date binding
    // look actionable while the writer is correctly refusing it.
    const sourceCurrentnessUnavailable = selectedEventAvailability === 'unavailable'
        || selectedWatcherCurrent === false;
    const sourceSetupDisabled = props.model.sourceStatus === 'settingUp'
        || selectedWatcher === null
        || selectedEventAvailability !== 'available'
        || selectedWatcherCurrent !== true
        || !props.model.filterValid
        || !props.model.maximumObservationAgeMsValid;
    const configuredSourceLabel = props.model.sourceStatus === 'configured' && !sourceCurrentnessUnavailable
        ? props.model.sourceDisplayLabel : null;
    const sourceDisplayText = props.model.sourceStatus === 'configured' && !sourceCurrentnessUnavailable
        ? configuredSourceLabel ?? t('automations.form.trigger.sourceConfigured')
        : props.model.sourceStatus === 'settingUp'
            ? t(props.model.homeApp?.approval ? 'connect.waitingForApproval' : 'common.loading')
            : props.folderSetup ? t('session.composerBanners.promptLink.chooseFolder') : t('automations.form.trigger.configureSource');
    const sourceDisplayIsPath = configuredSourceLabel !== null && selectedEvent !== null
        && isFolderFileArrivedEventRefV1(selectedEvent.event.identity);
    const sourceDisplayStyle = [resolveHappierFieldBoxLabel({ value: sourceDisplayText,
        placeholder: sourceDisplayText, colors: fieldColors }).style, styles.fieldValueText];
    const sourceUnavailable = props.model.eventCatalogStatus !== 'loading'
        && (props.model.sourceStatus === 'unavailable' || sourceCurrentnessUnavailable);
    const sourceFailureDetails = sourceUnavailable && props.model.sourceFailure ? (
        <TechnicalDetailsDisclosure testID="automation-event-source-unavailable.details"
            title={t('workflows.run.technicalDetails')}
            lines={[
                { key: 'code', label: t('workflows.run.technical.failureCode'), value: props.model.sourceFailure.code },
                { key: 'reason', label: t('workflows.run.technical.failureCause'), value: props.model.sourceFailure.message ?? props.model.sourceFailure.reason },
            ]} />
    ) : null;
    const sourceSettingsPath = props.model.sourceFailure?.remediation?.kind === 'openSettings'
        ? props.model.sourceFailure.remediation.path
        : null;
    const pluginFailureCopy = props.model.sourceFailure && selectedEvent
        ? resolvePluginOwnFailureText(props.model.sourceFailure, selectedEvent.event.identity.pluginId)?.reason ?? null : null;
    // What the Home said comes before the plugin's sentence, which only knows that a webhook is missing.
    const sourceFailureCopy = resolvePluginEventSourceFailureCopy(props.model.sourceFailure)
        ?? (props.model.sourceFailure?.code === 'webhook_endpoint_unavailable' && props.model.sourceFailure.failureCause
            ? resolveActionExecutionFailureMessage({ ok: false, errorCode: props.model.sourceFailure.failureCause.errorCode,
                failureCause: props.model.sourceFailure.failureCause }, pluginFailureCopy ?? t('automations.form.trigger.sourceUnavailable')) : null)
        ?? (props.model.sourceFailure?.code === EVENT_WATCHER_NOT_OWNED.code && props.model.sourceFailure.reason === EVENT_WATCHER_NOT_OWNED.reason
            ? watcherFailureDetail(EVENT_WATCHER_NOT_OWNED) : null)
        ?? pluginFailureCopy;
    const sourceUnavailableCopy = sourceUnavailable
        ? sourceFailureCopy ?? (selectedWatcherFailure
            ? watcherFailureDetail(selectedWatcherFailure)
            : t('automations.form.trigger.sourceUnavailable'))
        : undefined;
    const sourceSetupHint = sourceUnavailableCopy
        ? sourceUnavailableCopy
        : !props.model.filterValid
            ? t('automations.form.trigger.eventFilterInvalid')
            : !props.model.maximumObservationAgeMsValid
                ? t('automations.form.trigger.maximumObservationAgeInvalid')
                : undefined;
    const showSourceInstanceId = props.model.sourceStatus === 'configured'
        && selectedEventAvailability === 'available' && selectedWatcherCurrent === true
        && props.model.sourceInstanceId !== null;
    // The one-time secret is disclosed by the ensure that configured this
    // source. Keeping it tied to `configured` means a reconfiguration cannot
    // leave a stale credential on screen next to a new endpoint, and requiring
    // live source currentness means an out-of-date event/watcher binding — the
    // shape an Account or target change leaves behind — stops disclosing it.
    // For an MCP server's event Happier subscribes itself, so there is nothing to add elsewhere.
    const webhookEndpoint = props.model.sourceStatus === 'configured'
        && props.model.selectedEvent?.event.identity.pluginId !== SEP3415_MCP_EVENTS_PLUGIN_ID_V1
        && selectedEventAvailability === 'available' && selectedWatcherCurrent === true
        ? props.model.webhookEndpoint
        : null;


    const { homeApp } = props.model;
    const webhooksOffReason = props.model.webhooksOff ? t('errors.heartbeatPluginWebhooksDisabled') : undefined;
    const deliveryTabs: SegmentedTab<DeliveryTabId>[] = props.model.availableObservationTransports.map((kind) => ({
        id: kind,
        testID: `automation-event-observation-${kind}`,
        label: kind === 'durablePush'
            ? t('automations.form.trigger.observationDurablePush')
            : kind === 'socket'
                ? t('automations.form.trigger.observationSocket')
                : t('automations.form.trigger.observationCheckpointedPull'),
        ...(kind === 'durablePush' && webhooksOffReason ? { disabled: true, unavailableReason: webhooksOffReason } : {}),
    }));
    if (homeApp) deliveryTabs.push({ id: 'homeApp', testID: 'automation-event-observation-homeApp',
        label: t('settingsPlugins.eventAutomationComposer.githubHomeApp.tab') });

    const watcherPicker = props.watcherOnly || (props.model.eventCatalogStatus === 'ready' && selectedEvent)
        || watcherPickerOpen
        || (props.model.pendingEventRef && watcherRows.length > 0) ? (
        <>
            {props.watcherOnly ? null : <Text style={styles.fieldLabel}>{observationPlacementTitle}</Text>}
            <HappierPressable
                testID="automation-event-watcher-picker"
                accessibilityRole="button"
                accessibilityLabel={observationPlacementTitle}
                expanded={watcherPickerOpen}
                controlRef={pickerTriggerRef('watcher')}
                onPress={() => {
                    notePickerTriggerPressed('watcher', watcherPickerOpen);
                    setWatcherPickerOpen((current) => !current);
                }}
                style={({ pressed }) => [styles.fieldPress, pressed ? styles.pressed : null]}
            >
                {renderDropdownItemTriggerRightElement({
                    detail: selectedWatcher ? watcherDisplayLabel(selectedWatcher) : null,
                    placeholder: chooseObservationPlacement,
                    open: watcherPickerOpen,
                    detailColor: theme.colors.text.secondary,
                    chevronColor: theme.colors.text.secondary,
                    field: fieldColors,
                    fieldSpan: 'row',
                })}
            </HappierPressable>
            {watcherPickerOpen ? (
                <View testID="automation-event-watcher-picker-options" style={styles.optionList}>
                    <PluginPresentedExecutionOriginProjectionDemand
                        key={selectedEvent?.event.identity.pluginId ?? props.model.pendingEventRef?.pluginId}
                        targets={watcherProjectionTargets}
                    />
                    <SelectionList
                        rootStep={watcherSelectionStep}
                        listAccessibilityLabel={observationPlacementTitle}
                        selectedOptionId={selectedWatcher
                            ? watcherKey(selectedWatcher)
                            : null}
                        onSelect={(key) => {
                            const candidate = watcherOptionByKey.get(key);
                            if (!candidate) return;
                            props.model.selectWatcher(candidate);
                            notePickerCollapsed('watcher');
                            setWatcherPickerOpen(false);
                        }}
                        onRequestClose={() => {
                            notePickerCollapsed('watcher');
                            setWatcherPickerOpen(false);
                        }}
                        keyboardHintsEnabled={false}
                        autoFocusInputOnWeb
                        disableTransitions
                        maxHeight={300}
                        testID="automation-event-watcher-selection-list"
                        inputTestID="automation-event-watcher-search"
                    />
                    {watcherSettingsRemedies.length > 0 ? (
                        <View testID="automation-event-watcher-remedies" style={styles.watcherRemedies}>
                            <Text style={styles.optionDescription}>
                                {t('automations.form.trigger.fixUnavailableWatchers')}
                            </Text>
                            <View style={styles.watcherRemedyActions}>
                                {watcherSettingsRemedies.map((remedy) => (
                                    <RoundButton
                                        key={remedy.id}
                                        testID={`automation-event-watcher-remedy-${remedy.id}`}
                                        size="mini"
                                        display="secondary"
                                        title={remedy.title}
                                        trailing={<Icon name="caret-right" size={12} color={theme.colors.text.secondary} />}
                                        onPress={() => router.push(remedy.path as never)}
                                    />
                                ))}
                            </View>
                        </View>
                    ) : null}
                </View>
            ) : null}

        </>
    ) : null;
    if (props.watcherOnly) return watcherPicker;

    return (
        <View testID="automation-event-composer" style={styles.section}>
                <View style={styles.eventFields}>
                    {props.model.eventCatalogStatus !== 'ready' && props.model.retainedEventOptions === undefined ? (
                        <Text testID="automation-event-catalog-status" style={styles.unavailableText}>
                            {props.model.eventCatalogStatus === 'idle'
                                // Only a saved push endpoint waits on placement; anything else waits on a Machine.
                                ? props.model.observationTransport === 'durablePush'
                                    ? chooseObservationPlacement
                                    : t('automations.form.trigger.eventCatalogNeedsMachine')
                                : props.model.eventCatalogStatus === 'loading'
                                    ? t('automations.form.trigger.eventCatalogLoading')
                                    : sourceFailureCopy ?? t('automations.form.trigger.eventCatalogUnavailable')}
                        </Text>
                    ) : displayedEvents.length === 0 && !selectedEvent ? (
                        // The Machine's catalog is the owner's answer: name it and offer that Machine's Store, not an empty picker.
                        <View testID="automation-event-catalog-empty" style={styles.watcherRemedies}>
                            <Text style={styles.unavailableText}>
                                {catalogMachineLabel
                                    ? t('automations.form.trigger.noEventSourcesOnMachine', { machine: catalogMachineLabel })
                                    : t('automations.form.trigger.noEligibleEvents')}
                            </Text>
                            <View style={styles.watcherRemedyActions}>
                                <RoundButton
                                    testID="automation-event-add-from-store"
                                    size="mini"
                                    display="secondary"
                                    title={t('automations.form.trigger.addFromStore')}
                                    trailing={<Icon name="caret-right" size={12} color={theme.colors.text.secondary} />}
                                    onPress={() => router.push(buildPluginsHomeRoute('app', {
                                        machine: props.model.catalogMachineId && props.model.catalogServerId
                                            ? { serverId: props.model.catalogServerId, machineId: props.model.catalogMachineId } : null,
                                    }) as never)}
                                />
                            </View>
                        </View>
                    ) : props.folderSetup ? null : (
                        <>
                            <Text style={styles.fieldLabel}>{t('automations.form.trigger.eventSource')}</Text>
                            <HappierPressable
                                testID="automation-event-picker"
                                accessibilityRole="button"
                                expanded={eventPickerOpen}
                                controlRef={pickerTriggerRef('event')}
                                onPress={() => {
                                    notePickerTriggerPressed('event', eventPickerOpen);
                                    setEventPickerOpen((current) => !current);
                                }}
                                style={({ pressed }) => [styles.fieldPress, pressed ? styles.pressed : null]}
                            >
                                {renderDropdownItemTriggerRightElement({
                                    detail: selectedEvent ? props.model.getEventPresentation(selectedEvent).title : null,
                                    placeholder: t('automations.form.trigger.chooseEvent'),
                                    open: eventPickerOpen,
                                    detailColor: theme.colors.text.secondary,
                                    chevronColor: theme.colors.text.secondary,
                                    field: fieldColors,
                                    fieldSpan: 'row',
                                })}
                            </HappierPressable>
                            {eventPickerOpen ? (
                                <View testID="automation-event-picker-options" style={styles.optionList}>
                                    <SelectionList
                                        rootStep={eventSelectionStep}
                                        listAccessibilityLabel={t('automations.form.trigger.eventSource')}
                                        selectedOptionId={selectedEvent
                                            ? props.model.getPluginPresentation(selectedEvent).eventKey
                                            : null}
                                        onSelect={(eventKey) => {
                                            const event = eventOptionByKey.get(eventKey);
                                            if (!event) return;
                                            props.model.selectEvent(event);
                                            notePickerCollapsed('event');
                                            setEventPickerOpen(false);
                                            setWatcherPickerOpen(false);
                                        }}
                                        onRequestClose={() => {
                                            notePickerCollapsed('event');
                                            setEventPickerOpen(false);
                                        }}
                                        keyboardHintsEnabled={false}
                                        autoFocusInputOnWeb
                                        disableTransitions
                                        maxHeight={320}
                                        testID="automation-event-selection-list"
                                        inputTestID="automation-event-search"
                                    />
                                </View>
                            ) : null}

                        </>
                    )}
                            {watcherPicker}
                            {props.model.eventCatalogStatus === 'ready' && selectedEvent ? (
                                <>
                                    {deliveryTabs.length > 1 && !isGithubDeploymentWatchSetup(selectedEvent) ? (
                                        <>
                                            <Text style={styles.fieldLabel}>
                                                {t('automations.form.trigger.observationTransport')}
                                            </Text>
                                            <View testID="automation-event-observation-transport">
                                                <SegmentedTabBar<DeliveryTabId>
                                                    tabs={deliveryTabs}
                                                    activeTabId={homeApp?.selected ? 'homeApp' : props.model.observationTransport}
                                                    onSelectTab={(id) => id === 'homeApp' ? homeApp?.select() : props.model.setObservationTransport(id)}
                                                    segmentSizing="content"
                                                    role="radiogroup"
                                                    accessibilityLabel={t('automations.form.trigger.observationTransport')}
                                                />
                                            </View>
                                        </>
                                    ) : null}
                                    {webhooksOffReason ? (
                                        <Text testID="automation-event-webhooks-off" style={styles.optionDescription}>{webhooksOffReason}</Text>
                                    ) : null}
                                    {selectedWatcher && props.model.observationTransport !== 'durablePush' ? (
                                        <CloudWatcherNote serverId={props.model.catalogServerId ?? null}
                                            machineId={getPluginMachineExecutionOriginRef(selectedWatcher).machineId}
                                            webhookOffered={!props.model.webhooksOff && (homeApp != null || props.model.availableObservationTransports.includes('durablePush'))} />
                                    ) : null}
                                    {selectedWatcher && props.model.observationTransport !== 'durablePush'
                                        && readMachineServicesEventRoleId(selectedEvent.event.identity) !== null ? (
                                        <MachineWatchOffNotice testID="automation-event-role-off" serverId={props.model.catalogServerId ?? null}
                                            machineId={getPluginMachineExecutionOriginRef(selectedWatcher).machineId} watches="events" />
                                    ) : null}

                                    <Text style={styles.fieldLabel}>{t(props.folderSetup ? 'workflows.events.folder' : 'automations.form.trigger.source')}</Text>
                                    <HappierPressable
                                        testID="automation-event-configure-source"
                                        accessibilityRole="button"
                                        accessibilityLabel={props.folderSetup ? t('workflows.events.folder') : undefined}
                                        accessibilityHint={sourceSetupHint}
                                        busy={props.model.sourceStatus === 'settingUp'}
                                        disabled={sourceSetupDisabled}
                                        onPress={props.model.configureSource}
                                        style={({ pressed }) => [
                                            styles.fieldPress,
                                            sourceSetupDisabled ? styles.disabled : null,
                                            pressed ? styles.pressed : null,
                                        ]}
                                    >
                                        <HappierFieldBoxTrigger colors={fieldColors} span="row"
                                            trailing={<Icon name={props.folderSetup ? 'folder-open' : 'gear'} size={14} color={theme.colors.text.secondary} />}>
                                            {sourceDisplayIsPath
                                                ? <StartEllipsisText style={sourceDisplayStyle}>{sourceDisplayText}</StartEllipsisText>
                                                : <Text numberOfLines={1} style={sourceDisplayStyle}>{sourceDisplayText}</Text>}
                                        </HappierFieldBoxTrigger>
                                    </HappierPressable>
                                    {sourceUnavailableCopy ? (
                                        <Text
                                            testID="automation-event-source-unavailable"
                                            accessibilityRole="alert"
                                            accessibilityLiveRegion="polite"
                                            style={styles.unavailableText}
                                        >
                                            {sourceUnavailableCopy}
                                        </Text>
                                    ) : null}
                                    {sourceSettingsPath ? (
                                        <HappierPressable
                                            testID="automation-event-source-open-settings"
                                            accessibilityRole="button"
                                            onPress={() => router.push(sourceSettingsPath as never)}
                                            style={({ pressed }) => [
                                                styles.sourceRemediation,
                                                pressed ? styles.pressed : null,
                                            ]}
                                        >
                                            <Icon name="gear" size={14} color={theme.colors.accent.blue} />
                                            <Text style={styles.sourceRemediationText}>
                                                {t('modals.openSettings')}
                                            </Text>
                                        </HappierPressable>
                                    ) : null}
                                    {homeApp?.approval ? <GithubHomeAppApprovalCard approval={homeApp.approval} /> : null}
                                    {webhookEndpoint?.viaHomeApp ? (
                                        <Text testID="automation-event-home-app-connected" style={styles.webhookEndpointInstructions}>
                                            {t('settingsPlugins.eventAutomationComposer.githubHomeApp.connected')}
                                        </Text>
                                    ) : webhookEndpoint ? (
                                        <View testID="automation-event-webhook-endpoint" style={styles.webhookEndpoint}>
                                            <Text style={styles.webhookEndpointTitle}>
                                                {webhookService
                                                    ? t('automations.form.trigger.webhookEndpointTitle', { service: webhookService })
                                                    : t('automations.form.trigger.observationDurablePush')}
                                            </Text>
                                            <Text style={styles.webhookEndpointInstructions}>
                                                {t('automations.form.trigger.webhookEndpointInstructions')}
                                            </Text>
                                            {selectedWatcher ? (
                                                <>
                                                    <Text style={styles.fieldLabel}>
                                                        {t('automations.detail.event.observationPlacementTitle')}
                                                    </Text>
                                                    <Text
                                                        testID="automation-event-webhook-endpoint-placement"
                                                        selectable
                                                        style={styles.webhookEndpointValue}
                                                    >
                                                        {watcherDisplayLabel(selectedWatcher)}
                                                    </Text>
                                                </>
                                            ) : null}
                                            <Text style={styles.fieldLabel}>
                                                {t('automations.form.trigger.webhookEndpointUrl')}
                                            </Text>
                                            <Text
                                                testID="automation-event-webhook-endpoint-url"
                                                selectable
                                                style={styles.webhookEndpointValue}
                                            >
                                                {webhookEndpoint.publicUrl}
                                            </Text>
                                            {!webhookEndpoint.oneTimeGeneratedSecret
                                                && webhookEndpoint.readiness === 'ready' ? null : (
                                                    <>
                                                        <Text style={styles.fieldLabel}>
                                                            {t('automations.form.trigger.webhookEndpointSecret')}
                                                        </Text>
                                                        {webhookEndpoint.oneTimeGeneratedSecret ? (
                                                            <Text
                                                                testID="automation-event-webhook-endpoint-secret"
                                                                selectable
                                                                style={styles.webhookEndpointValue}
                                                            >
                                                                {webhookEndpoint.oneTimeGeneratedSecret}
                                                            </Text>
                                                        ) : (
                                                            <Text
                                                                testID="automation-event-webhook-endpoint-secret-lost"
                                                                style={styles.unavailableText}
                                                            >
                                                                {t('automations.form.trigger.webhookEndpointSecretLost')}
                                                            </Text>
                                                        )}
                                                    </>
                                                )}
                                            {webhookEndpoint.readiness === 'ready' ? null : (
                                                <>
                                                    <Text
                                                        testID="automation-event-webhook-endpoint-readiness"
                                                        accessibilityRole="alert"
                                                        accessibilityLiveRegion="polite"
                                                        style={styles.unavailableText}
                                                    >
                                                        {t('automations.form.trigger.webhookEndpointAwaitingConfirmation')}
                                                    </Text>
                                                    {props.model.refreshWebhookEndpoint ? (
                                                        <View style={styles.watcherRemedyActions}>
                                                            <RoundButton
                                                                testID="automation-event-webhook-endpoint-recheck"
                                                                size="small"
                                                                display="secondary"
                                                                title={t('automations.form.trigger.webhookEndpointRecheck')}
                                                                loading={props.model.webhookEndpointRefreshing}
                                                                disabled={props.model.webhookEndpointRefreshing}
                                                                onPress={props.model.refreshWebhookEndpoint}
                                                            />
                                                        </View>
                                                    ) : null}
                                                </>
                                            )}
                                        </View>
                                    ) : null}

                                    {props.model.approvalProfileChoice ? <EventSourceApprovalProfile {...props.model.approvalProfileChoice} /> : null}
                                    <AutomationEventFilterFields model={props.model} disclosure={{
                                        filterFieldPickerOpenFor, filterOperatorPickerOpenFor,
                                        setFilterFieldPickerOpenFor, setFilterOperatorPickerOpenFor,
                                        pickerTriggerRef, notePickerCollapsed, notePickerTriggerPressed,
                                    }} />

                                    {props.model.labelledTaskQueue ? (
                                        <View style={styles.labelledTaskQueueRow}>
                                            {props.model.labelledTaskQueue.matches ? (
                                                <View style={styles.labelledTaskQueueGroup}>
                                                    <Text style={styles.fieldLabel}>{t('settingsPlugins.eventAutomationComposer.existingTasks', {
                                                        count: props.model.labelledTaskQueue.matches.count,
                                                    })}</Text>
                                                    <Text style={styles.fieldLabel} aria-hidden>·</Text>
                                                    <HappierPressable
                                                        testID="automation-event-open-matching-tasks"
                                                        accessibilityRole="link"
                                                        style={styles.labelledTaskQueueLink}
                                                        onPress={() => {
                                                            const href = props.model.labelledTaskQueue?.matches?.href;
                                                            if (href) router.push(href as never);
                                                        }}
                                                    >
                                                        <Text style={styles.labelledTaskQueueLinkText}>{t('settingsPlugins.eventAutomationComposer.openMatchingTasks')}</Text>
                                                    </HappierPressable>
                                                </View>
                                            ) : null}
                                            <View style={styles.labelledTaskQueueGroup}>
                                                <Text style={styles.fieldLabel}>{t('settingsPlugins.eventAutomationComposer.alsoWorkOnThese')}</Text>
                                                <Switch
                                                    testID="automation-event-include-existing-tasks"
                                                    accessibilityLabel={t('settingsPlugins.eventAutomationComposer.alsoWorkOnThese')}
                                                    value={props.model.labelledTaskQueue.includeExisting}
                                                    onValueChange={props.model.labelledTaskQueue.setIncludeExisting}
                                                />
                                            </View>
                                        </View>
                                    ) : null}

                                    {/* What the person chose stays above; raw identities, payload pointers, the sample and the
                                        observation age are support's words, on request only (MF-4). */}
                                    <TechnicalDetailsDisclosure
                                        testID="automation-event-technical-details"
                                        title={t('settingsPlugins.eventAutomationComposer.technicalDetails')}
                                        lines={[
                                            ...(selectedWatcher === null ? [] : [{ key: 'watcher', label: observationPlacementTitle,
                                                value: watcherTechnicalId(selectedWatcher) }]),
                                            ...(showSourceInstanceId && props.model.sourceInstanceId !== null ? [{ key: 'source',
                                                label: t('automations.form.trigger.source'), value: props.model.sourceInstanceId }] : []),
                                            ...(props.model.maximumObservationAgeMsText.trim() === '' ? [] : [{ key: 'age',
                                                label: t('automations.form.trigger.maximumObservationAge'),
                                                value: props.model.maximumObservationAgeMsText.trim() }]),
                                            ...props.model.payloadBrowser.fields.map((field) => ({ key: `field:${field.pointer}`,
                                                label: field.label, value: field.pointer })),
                                            ...(props.model.payloadBrowser.samplePayload === null ? [] : [{ key: 'sample',
                                                label: t('settingsPlugins.eventAutomationComposer.payloadSample'),
                                                value: formatPayloadSample(props.model.payloadBrowser.samplePayload) }]),
                                        ]}
                                    />
                                </>
                            ) : null}
                            {sourceFailureDetails}
                </View>
        </View>
    );
}

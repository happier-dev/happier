import * as React from 'react';

import { DetailCompanionPane } from '@/components/appShell/panes/details/DetailsPaneSlot';
import { ServiceOccurrenceLogs } from '@/components/machines/services/MachineServiceLogs';
import { useScopedPluginUiProjection } from '@/components/plugins/projection/useScopedPluginUiProjection';
import { useMachinePresenceSummary } from '@/components/sessions/model/useMachinePresenceSummary';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useSessionWorkspaceTarget } from '@/hooks/session/useSessionWorkspaceTarget';
import { PluginSurfacePlacementStack } from '@/components/plugins/surfaces';
import type { FrontDoorRuntimeActionExecutor } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type {
    LocalServiceLauncherSnapshotClient,
    LocalServiceLauncherState,
} from '@/sync/domains/local/services/launch';
import type { LocalServiceInventorySnapshotClient } from '@/sync/domains/local/services/inventory/useLocalServiceInventoryState';
import type { LocalServiceInventoryState } from '@/sync/domains/local/services/inventory/store';
import type { LocalServicePublicPreviewState } from '@/sync/domains/local/services/publicPreview/store';
import type { LocalServicePublicPreviewStatusClient } from '@/sync/domains/local/services/publicPreview/useLocalServicePublicPreviewState';
import type { LocalServicePreviewPlatform } from '@/sync/domains/local/services/preview/url';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { t } from '@/text';

import { readLocalServiceActionOutcome } from './localServiceActionOutcome';
import { DetectedLocalServicesPane } from './DetectedLocalServicesPane';
import { isLocalServiceSupervisorControlled } from './localServiceEntryActions';
import { readLocalServiceLogOccurrence, selectLocalServiceOccurrenceTarget, type LocalServiceLogOccurrence } from './localServiceOccurrenceActions';
import { resolveListenersLostService, resolveLocalServiceOccurrenceFault } from '@/sync/domains/local/services/serviceFailure';
import type { DescribeServiceDeclaration, ServiceRow } from '@/sync/domains/local/services/serviceRow';
import { formatServiceRowDisplayAddress, type ServiceRowOpenHandler } from './ServiceRowView';
import { useLocalServiceEntryActions } from './useLocalServiceEntryActions';
import { useLocalServiceLiveFeeds } from './useLocalServiceLiveFeeds';
import { useLocalServicePresentationFeatures } from './useLocalServicePublicPreviewFeature';
import { WorktreePortsLine } from './WorktreePortsLine';
import { useProjectCommandOutputHostScope } from '@/components/inbox/actionOperations/projectCommandOutputHost';
import { DATABASE_CAPTURE_RESOURCE_REF_V1 } from '@happier-dev/database-protocol';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { resolveWorkspaceRefByAddress } from '@/sync/domains/workspaces/workspaceRefs';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SelectionListFilterChips } from '@/components/ui/selectionList/SelectionListFilterChips';
import { useProjectContext } from '@/components/projects/useProjectContext';
import type { ProjectWidgetAreaContextV1 } from '@/sync/domains/widgets/projectWidgetAreaContext';
import { useProjectAccountWorkspaceRef } from '@/sync/domains/workspaces/projectAccountRows';
import { readPluginUiResourceProjection } from '@/sync/domains/plugins/ui/projection';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import type {
    LocalServiceCaptureViewId,
    LocalServiceCaptureWorktree,
    LocalServiceOpenApp,
} from './LocalServiceCaptureView';
import type { LocalServiceOccurrenceFault } from '@/sync/domains/local/services/serviceFailure';

const LazyLocalServiceCaptureView = React.lazy(() =>
    import('./LocalServiceCaptureView').then((module) => ({
        default: module.LocalServiceCaptureView,
    })),
);

type LocalServicesViewId = 'servers' | LocalServiceCaptureViewId;
const CAPTURE_RESOURCE = { pluginId: DATABASE_CAPTURE_RESOURCE_REF_V1.pluginId, localId: DATABASE_CAPTURE_RESOURCE_REF_V1.contributionId };
const LOCAL_SERVICES_PROJECTION_SECTIONS = Object.freeze([
    'familiesById.pluginUi',
    'resourcesById',
] as const);

export type LocalServicesSurfaceHostProps = Readonly<{
    machineId?: string | null;
    serverId?: string | null;
    sessionId?: string;
    /** Session-less project scoping by repo root (raw; canonicalized at the daemon boundary). */
    workspaceRoot?: string | null;
    /** Standalone Project hosts supply their accepted ref here when there is no catalogue. */
    workspaceRefId?: string | null;
    /** The Project catalogue's context, including its resolved checkout when available. */
    projectContext?: ProjectWidgetAreaContextV1;
    /** Initial scope; defaults to 'workspace'. The toggle mutates local scope state. */
    scope?: 'workspace' | 'machine';
    inventoryState?: LocalServiceInventoryState;
    inventorySnapshotClient?: LocalServiceInventorySnapshotClient;
    launcherState?: LocalServiceLauncherState | null;
    launcherSnapshotClient?: LocalServiceLauncherSnapshotClient;
    publicPreviewState?: LocalServicePublicPreviewState | null;
    publicPreviewStatusClient?: LocalServicePublicPreviewStatusClient;
    runtimeActionExecute?: FrontDoorRuntimeActionExecutor;
    onOpenServiceInBrowser?: ServiceRowOpenHandler;
    /** Exact AppPane-admitted projection when a driver-owned surface supplies it. */
    pluginUiProjection?: PluginUiProjectionModel | null;
    projectionInteractionEnabled?: boolean;
    platform?: LocalServicePreviewPlatform;
    /** `page` on the Project Services page; the rail and Session panel keep the pane chrome. */
    presentation?: 'pane' | 'page';
    /** Leads the empty state to where a service is declared (Project Scripts page). */
    onAddService?: () => void;
    /** The placement owner's per-row "Runs on" control (plan 32), hosted in each row's expansion. */
    renderServicePlacement?: (row: ServiceRow) => React.ReactNode;
    /** The Project definition's command and source file for a declared service. */
    describeDeclaration?: DescribeServiceDeclaration;
    testID: string;
}>;

export function LocalServicesSurfaceHost(props: LocalServicesSurfaceHostProps): React.ReactElement {
    const machineId = props.machineId ?? null;
    const serverId = props.serverId ?? null;
    const sessionId = props.sessionId;
    const sessionWorkspace = useSessionWorkspaceTarget(sessionId, serverId);
    const workspaceRoot = props.workspaceRoot ?? sessionWorkspace?.rootPath ?? null;
    const selectedCheckout = props.projectContext?.target?.checkout;
    const workspaceRefId = props.projectContext ? selectedCheckout?.id ?? null : props.workspaceRefId ?? null;
    const [scope, setScope] = React.useState<'workspace' | 'machine'>(props.scope ?? 'workspace');
    // The header line and the offline state name the machine and read its presence: one summary,
    // primitives only, so presence heartbeats that change nothing re-render nothing.
    const machine = useMachinePresenceSummary(serverId, machineId);
    // Resolved once for the whole surface: the server names which prerequisite is unmet, and the
    // rows render it instead of one generic sentence for eleven different causes (audit P1-3).
    // The same observation decides whether this Home offers Local services at all: nothing scans while it does not.
    const { localServicesArm, publicPreviewStatusEnabled, publicPreviewCapabilityDisabledReasons } = useLocalServicePresentationFeatures(serverId);
    const feeds = useLocalServiceLiveFeeds({
        available: localServicesArm === 'available',
        machineId,
        serverId,
        sessionId,
        workspaceRoot,
        workspaceRefId,
        scope,
        inventoryState: props.inventoryState,
        launcherState: props.launcherState,
        inventorySnapshotClient: props.inventorySnapshotClient,
        launcherSnapshotClient: props.launcherSnapshotClient,
    });
    const { inventoryState, launcherState, refresh: onRefresh } = feeds;
    // Show terminal attaches a service's retained output in the bottom terminal of the page that hosts this surface.
    const terminalScopeId = useProjectCommandOutputHostScope();
    const entryActions = useLocalServiceEntryActions({
        machineId,
        serverId,
        sessionId,
        workspaceRoot,
        ...(terminalScopeId ? { terminalScopeId } : {}),
        scope,
        runtimeActionExecute: props.runtimeActionExecute,
        onRefresh,
        applyLauncherSnapshot: feeds.applyLauncherSnapshot,
        testID: props.testID,
    });
    const hasAdmittedPluginProjection = props.pluginUiProjection !== undefined;
    // AppPane has already admitted the exact projection for a driver-rendered
    // surface. Keep this hook unconditional for React, but disable its
    // ambient target lookup so an explicit unavailable projection cannot
    // subscribe to or replace the driver-owned snapshot.
    const pluginProjection = useScopedPluginUiProjection(hasAdmittedPluginProjection
        ? { machineId: null, serverId: null, enabled: false, sections: LOCAL_SERVICES_PROJECTION_SECTIONS }
        : { machineId, serverId, sections: LOCAL_SERVICES_PROJECTION_SECTIONS });
    const pluginUiProjection = hasAdmittedPluginProjection
        ? props.pluginUiProjection ?? null
        : pluginProjection.pluginUiProjection;
    const projectionInteractionEnabled = hasAdmittedPluginProjection
        ? props.projectionInteractionEnabled === true
        : pluginProjection.interactionEnabled;
    const platform = hasAdmittedPluginProjection
        ? props.platform ?? pluginProjection.platform
        : pluginProjection.platform;

    // The checkout's own ports, when its project gives each checkout its own (the ports owner's selected-root result).
    const worktreePorts = launcherState?.worktreePorts ?? null;
    const portsRoot = props.projectContext ? selectedCheckout?.rootPath : workspaceRoot;
    const portsWorkspace = React.useMemo(() => serverId && machineId && workspaceRefId && portsRoot
        ? { serverId, machineId, workspaceId: workspaceRefId, rootPath: portsRoot } : null,
    [machineId, serverId, workspaceRefId, portsRoot]);
    const scopeNote = worktreePorts ? (
        <WorktreePortsLine
            result={worktreePorts.result}
            workspace={portsWorkspace}
            onReassigned={onRefresh}
            testID={`${props.testID}-worktree-ports`}
        />
    ) : null;

    // The Project and its admitted checkout, read once: the Services panel's plugin surfaces (the Workbench mount's
    // Worktree scope) and this page's capture views are about the same checkout.
    const projectRef = useProjectAccountWorkspaceRef(sessionId || props.projectContext ? null : workspaceRefId, serverId ?? undefined);
    const fallbackProjectContext = useProjectContext(sessionId
        ? { sessionId, serverId: serverId ?? sessionWorkspace?.serverId ?? '' }
        : { serverId: serverId ?? projectRef?.serverId ?? '', projectRef, activeCheckout: projectRef,
            ...(props.projectContext ? { accountLifetime: null } : {}) });
    const projectContext = props.projectContext ?? fallbackProjectContext;
    const projectKey = projectContext.target?.projectKey ?? null;
    const checkout = projectContext.target?.checkout ?? null;
    // Capture is offered where this Machine's Telemetry declares its capture Resource for the checkout's Project.
    const captureOffered = readPluginUiResourceProjection(pluginUiProjection?.resourcesById, CAPTURE_RESOURCE) !== null;
    const captureMachineId = checkout?.machineId ?? null;
    const captureWorkspaceId = checkout?.id ?? null;
    const captureRootPath = checkout?.rootPath ?? null;
    const worktree = React.useMemo((): LocalServiceCaptureWorktree | null => captureOffered && projectKey && captureMachineId && captureWorkspaceId && captureRootPath
        ? { machineId: captureMachineId, projectId: projectKey, workspaceId: captureWorkspaceId, rootPath: captureRootPath } : null,
    [captureOffered, projectKey, captureMachineId, captureWorkspaceId, captureRootPath]);
    const [view, setView] = React.useState<LocalServicesViewId>('servers');
    const shownView: LocalServicesViewId = worktree ? view : 'servers';
    const lifetime = useActiveServerAccountScopeLifetime();
    const captureLifetime = lifetime && serverId && lifetime.scope.serverId === projectContext.scope.serverId ? lifetime : null;
    const presented = useLayoutPresentationActive();
    const viewTabs = worktree ? (
        <SegmentedTabBar<LocalServicesViewId>
            accessibilityLabel={t('deploymentTelemetry.local.views')}
            testIDPrefix={`${props.testID}-view`}
            segmentSizing={props.presentation === 'page' ? 'content' : 'equal'}
            activeTabId={shownView}
            tabs={[{ id: 'servers', label: t('deploymentTelemetry.local.servers') },
                { id: 'endpoints', label: t('deploymentTelemetry.tabs.endpoints') },
                { id: 'traces', label: t('deploymentTelemetry.tabs.traces') },
                { id: 'logs', label: t('deploymentTelemetry.tabs.logs') }]}
            onSelectTab={setView}
        />
    ) : null;
    const showServers = React.useCallback(() => setView('servers'), []);
    // Capture is not "on" while a service of this checkout was started through listeners an earlier daemon held, and
    // its Restart is offered here: the Machine scope's feed spans other checkouts, which these capture views are not about.
    const listenersLost = React.useMemo(() => scope === 'workspace' ? resolveListenersLostService(launcherState) : null, [scope, launcherState]);
    const restartManagedService = entryActions.handlers.onRestartManagedService;
    const restartLostService = React.useMemo(() => listenersLost && restartManagedService && isLocalServiceSupervisorControlled(listenersLost.target)
        ? { name: listenersLost.target.title, run: async () => restartManagedService(listenersLost.target) } : undefined,
    [listenersLost, restartManagedService]);
    // Capture reaches a dev server only through its launch: turning it on restarts the ones this checkout has running.
    const restartRunningServices = (serviceRows: readonly ServiceRow[]) => {
        if (!checkout || !restartManagedService) return undefined;
        const targets = serviceRows.flatMap(row => row.status === 'running' && isLocalServiceSupervisorControlled(row.target)
            && row.target.workspace && resolveWorkspaceRefByAddress([checkout], row.target.workspace).kind === 'resolved'
            ? [row.target] : []);
        return targets.length === 0 ? undefined : {
            name: targets.map(target => target.title).join(', '),
            // The first restart that does not succeed is the answer the person sees.
            run: async (options?: Readonly<{ pressed: true }>) => {
                let result: unknown;
                for (const target of targets) {
                    result = await restartManagedService(target, options?.pressed ? CONFIRMED_BY_PRESS : undefined);
                    if (readLocalServiceActionOutcome(result).kind !== 'succeeded') break;
                }
                return result;
            },
        };
    };
    const openRunningService = (serviceRows: readonly ServiceRow[]): LocalServiceOpenApp | null => {
        const open = props.onOpenServiceInBrowser;
        if (!checkout || !open) return null;
        const row = serviceRows.find(candidate => candidate.status === 'running'
            && candidate.primaryAction?.kind === 'open'
            && candidate.target.workspace
            && resolveWorkspaceRefByAddress([checkout], candidate.target.workspace).kind === 'resolved');
        if (row?.primaryAction?.kind !== 'open') return null;
        const target = row.primaryAction.openTarget;
        return { name: row.title, address: formatServiceRowDisplayAddress(row) ?? row.title,
            open: async () => open(target) };
    };
    const viewBody = worktree && shownView !== 'servers' ? (serviceRows: readonly ServiceRow[]) => (
        <React.Suspense fallback={null}>
            <LazyLocalServiceCaptureView
                lifetime={captureLifetime}
                worktree={worktree}
                view={shownView}
                active={presented}
                machineName={machine.sentenceName ?? t('machine.thisMachineInSentence')}
                onShowServers={showServers}
                openApp={openRunningService(serviceRows)}
                nativeLogs={shownView === 'logs' && serverId && checkout ? (
                    <WorktreeNativeLogs
                        key={checkout.id}
                        serverId={serverId}
                        checkout={checkout}
                        serviceRows={serviceRows}
                        machineName={machine.sentenceName ?? t('machine.thisMachineInSentence')}
                        active={presented && !entryActions.logOccurrence}
                    />
                ) : null}
                occurrenceFault={listenersLost?.fault}
                restartSelectedService={restartLostService ?? restartRunningServices(serviceRows)}
                testID={`${props.testID}-capture`}
            />
        </React.Suspense>
    ) : null;

    const pluginStack = (
        <PluginSurfacePlacementStack
            container="servicesPanel"
            pluginUiProjection={pluginUiProjection}
            projectionInteractionEnabled={projectionInteractionEnabled}
            machineId={machineId}
            serverId={serverId}
            sessionId={sessionId}
            platform={platform}
            targetKind="services"
            projectContext={scope === 'workspace' ? projectContext : undefined}
            testID={`${props.testID}-plugin-stack`}
        />
    );

    const logOccurrence = entryActions.logOccurrence;
    const servingCheckout = logOccurrence?.workspace;
    const capture = worktree && captureLifetime && checkout && servingCheckout
        && resolveWorkspaceRefByAddress([checkout], servingCheckout).kind === 'resolved'
        ? { lifetime: captureLifetime, worktree } : null;
    // The selected occurrence's own supervisor fault, read from the launcher feed's target for that exact generation.
    const occurrenceFault = React.useMemo(() => logOccurrence
        ? resolveLocalServiceOccurrenceFault(selectLocalServiceOccurrenceTarget(launcherState, logOccurrence)) : null,
    [launcherState, logOccurrence]);
    const restartTarget = logOccurrence?.restartTarget;
    const onRestart = entryActions.handlers.onRestartManagedService;
    const restartSelectedService = capture && restartTarget && onRestart
        ? { name: restartTarget.title, run: async (options?: Readonly<{ pressed: true }>) => onRestart(restartTarget, options?.pressed ? CONFIRMED_BY_PRESS : undefined) } : undefined;

    return (<>
        <DetectedLocalServicesPane
            inventoryState={inventoryState}
            launcherState={launcherState}
            publicPreviewState={props.publicPreviewState}
            sourceMachineId={machineId}
            serverId={serverId}
            publicPreviewEnabled={publicPreviewStatusEnabled}
            publicPreviewStatusClient={props.publicPreviewStatusClient}
            sessionId={sessionId}
            scope={scope}
            onChangeScope={setScope}
            {...entryActions.handlers}
            onRestartBackgroundProgram={entryActions.onRestartBackgroundProgram}
            onOpenServiceInBrowser={props.onOpenServiceInBrowser}
            publicPreviewCapabilityDisabledReasons={publicPreviewCapabilityDisabledReasons}
            availability={localServicesArm}
            machine={machine}
            onRefresh={onRefresh}
            presentation={props.presentation}
            onAddService={props.onAddService}
            renderServicePlacement={props.renderServicePlacement}
            describeDeclaration={props.describeDeclaration}
            viewerAccountId={entryActions.viewerAccountId}
            effectReview={restartSelectedService ? undefined : entryActions.review}
            scopeNote={scopeNote}
            viewTabs={viewTabs}
            viewBody={viewBody}
            testID={props.testID}
            footer={pluginStack}
        />
        {serverId && logOccurrence ? (
            <LocalServiceLogsCompanion
                serverId={serverId}
                occurrence={logOccurrence}
                capture={capture}
                occurrenceFault={occurrenceFault}
                restartSelectedService={restartSelectedService}
                effectReview={restartSelectedService ? entryActions.review : null}
                onClose={entryActions.dismissServiceLogs}
                testID={`${props.testID}-logs`}
            />
        ) : null}
    </>);
}

function WorktreeNativeLogs(props: Readonly<{
    serverId: string;
    checkout: WorkspaceRefV1;
    serviceRows: readonly ServiceRow[];
    machineName: string;
    active: boolean;
}>): React.ReactElement | null {
    const { checkout, serviceRows } = props;
    const occurrences = React.useMemo(() => serviceRows.flatMap(row => {
        const occurrence = readLocalServiceLogOccurrence(row.target);
        return occurrence?.workspace && resolveWorkspaceRefByAddress([checkout], occurrence.workspace).kind === 'resolved'
            ? [occurrence] : [];
    }), [checkout, serviceRows]);
    const [selectedId, setSelectedId] = React.useState<string | null>(null);
    const selected = occurrences.find(occurrence => occurrence.serviceId === selectedId) ?? occurrences[0];
    if (!selected) return null;
    return (
        <>
            <SelectionListFilterChips placement="inline" filters={[{
                id: 'worktree-native-logs-service',
                testID: 'worktree-native-logs-service',
                label: t('machineServices.logs.title'),
                valueLabel: selected.name,
                selectedId: selected.serviceId,
                ...(occurrences.length > 1 ? {
                    options: occurrences.map(occurrence => ({ id: occurrence.serviceId, label: occurrence.name })),
                    onChange: setSelectedId,
                } : {}),
            }]} />
            <ServiceOccurrenceLogs
                key={JSON.stringify([selected.serviceId, selected.expectedGeneration])}
                serverId={props.serverId}
                machineId={selected.machineId}
                machineName={props.machineName}
                serviceId={selected.serviceId}
                expectedGeneration={selected.expectedGeneration}
                name={selected.name}
                active={props.active}
            />
        </>
    );
}

/** The press named this restart ("Turn on and restart"); a changed start command is still reviewed. */
const CONFIRMED_BY_PRESS = { confirmation: async () => true } as const;

function LocalServiceLogsCompanion({ serverId, occurrence, capture, occurrenceFault, restartSelectedService, effectReview, onClose, testID }: Readonly<{
    serverId: string;
    occurrence: LocalServiceLogOccurrence;
    capture: Readonly<{ lifetime: ServerAccountScopeLifetime; worktree: LocalServiceCaptureWorktree }> | null;
    occurrenceFault: LocalServiceOccurrenceFault | null | undefined;
    restartSelectedService?: React.ComponentProps<typeof LazyLocalServiceCaptureView>['restartSelectedService'];
    effectReview: React.ReactNode;
    onClose: () => void;
    testID: string;
}>): React.ReactElement {
    const presented = useLayoutPresentationActive();
    const machine = useMachinePresenceSummary(serverId, presented ? occurrence.machineId : null);
    const machineName = machine.sentenceName ?? t('machine.thisMachineInSentence');
    return (
        <DetailCompanionPane open title={t('machineServices.logs.title')} subtitle={occurrence.name}
            onClose={onClose} testID={testID}>
            {effectReview}
            <ServiceOccurrenceLogs
                machineId={occurrence.machineId}
                serviceId={occurrence.serviceId}
                expectedGeneration={occurrence.expectedGeneration}
                name={occurrence.name}
                serverId={serverId}
                machineName={machineName}
                active={presented}
                // A failed or unhealthy server's capture card says why there is nothing to read; the log read does not
                // also answer "keeps no logs" above it. A running service that lost its capture listeners keeps that answer.
                quietWhenUnsupported={capture !== null && occurrenceFault != null && occurrenceFault.state !== 'listenersLost'}
            />
            {capture ? (
                <React.Suspense fallback={null}>
                    <LazyLocalServiceCaptureView
                        {...capture}
                        view="logs"
                        active={presented}
                        machineName={machineName}
                        onShowServers={onClose}
                        occurrenceFault={occurrenceFault}
                        restartSelectedService={restartSelectedService}
                        testID={`${testID}-capture`}
                    />
                </React.Suspense>
            ) : null}
        </DetailCompanionPane>
    );
}

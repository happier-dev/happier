import { readBundledPluginName, resolveInstalledPluginText } from '@/sync/domains/plugins/ui/installedPluginText';
import * as React from 'react';
import { useRouteLaunchCurtainHold } from '@/components/appShell/workspace/useRouteLaunchCurtainHold';
import { Redirect, useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import type { PluginPortableReleaseManifestV1 } from '@happier-dev/protocol/plugins/availability';
import { HAPPIER_PICKS_SOURCE_ID } from '@happier-dev/protocol/registries';

import type { PluginProjectionEntry } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import { MachineAdministrationContextBar } from '@/components/settings/machines/MachineAdministrationContextBar';
import { PluginMachineExecutionOriginSelectorView } from '@/components/settings/machines/PluginMachineExecutionOriginSelector';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Item } from '@/components/ui/lists/Item';
import { usePageNoticeActive } from '@/components/ui/lists/listPresentation';
import { PaneLoadingFallback } from '@/components/ui/panels/PaneLoadingFallback';
import type { PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { usePluginSurfaceExecutionOrigin } from '@/components/plugins/surfaces/pluginSurfaceExecutionOrigin';
import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { DAEMON_AGENT_CATALOG_SECTIONS } from '@/agents/backendCatalog/agentCatalogSections';
import {
    useActivePluginAccountAvailabilityReader,
} from '@/sync/domains/plugins/availability/projection';
import { pluginDetailSections } from '@/sync/domains/plugins/ui/projectionSections';
import type { PluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/reader';
import { t } from '@/text';

import { PluginDetailContributionsSection } from './PluginDetailContributionsSection';
import { PluginDetailConnectedServiceDiagnosticsSection } from './PluginDetailConnectedServiceDiagnosticsSection';
import { PluginDetailDiagnosticsSection, PluginDetailTechnicalDetails } from './PluginDetailDiagnosticsSection';
import { PluginDetailGenericSettingsSection, type PluginSettingReveal } from './PluginDetailGenericSettingsSection';
import { useRequestedSettingAnchor } from '@/components/settings/shell/SettingRow';
import { PluginDetailHeader, PluginDetailRecoveryHeader } from './PluginDetailHeader';
import {
    PluginDetailInvocationLogsSection,
    PluginDetailInvocationLogsUnavailableSection,
} from './PluginDetailInvocationLogsSection';
import { PluginDetailLeaveActions } from './PluginDetailLeaveActions';
import { PluginIncludedDetail } from './PluginIncludedDetail';
import { PluginMachineMatrixSection } from '../machines/PluginMachineMatrixSection';
import { PluginListingScreen } from '../listing/PluginListingScreen';
import {
    usePluginSettingsScreenState,
    type InstalledPluginActionId,
    type PluginSettingsScreenState,
} from '../model/usePluginSettingsScreenState';
import { buildPluginsHomeRoute } from '../model/pluginsSurfaceRoutes';
import { usePluginsRouteMachine } from '../model/usePluginsAdministrationTarget';
import { usePluginsSurfaceHost } from '../model/usePluginsSurfaceHost';
import {
    pluginPageShowsMachineChip,
    projectInstalledPluginLifecycleCapabilities,
    readPluginNoTargetNeed,
    resolveInstalledPluginEnablementToggle,
    resolvePluginChipPageNotice,
    resolvePluginSettingsTitle,
    type InstalledPluginEntry,
    type PluginReadOnlySnapshotNoticeState,
} from '../model/pluginMarketplaceModel';
import { PluginAccountReleaseSelectionSection } from '../PluginAccountReleaseSelectionSection';
import { PluginReadOnlySnapshotNotice } from '../PluginReadOnlySnapshotNotice';
import { PluginEnablementSection } from './PluginEnablementSection';
import { PluginProjectScopeItem } from './PluginProjectScopeItem';
import { PluginSetupSection } from './PluginSetupSection';
import { StorePresetEditorHandoff, type StorePresetChoice } from '@/components/store/presets/StoreAddToPreset';
import type { StorePresetDoorItem } from '@/components/store/presets/storePresetDoor';
import { usePluginSettingSetupObservations, usePluginSetupSettingsDeclaration } from '../model/useInstalledPluginSetup';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { PluginUpdatePolicySection } from './PluginUpdatePolicySection';
import { PluginRoutineOperationSettlementRow } from '../PluginMarketplaceSections';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { useInPlaceApprovalReview, type InPlaceApprovalReview } from '@/components/approvals/ApprovalReviewInPlace';

/**
 * One screen-owned execution-origin controller feeds both its presentation and
 * the log reader. Installed-only management stays conditional without hiding a
 * current daemon projection or inventing installed metadata for it.
 *
 * Reading order: the machine this page manages, the plugin's identity with its
 * state switch and rare operations, anything blocking it, its settings, where it
 * runs and how it updates, what it adds and reports, and finally the actions
 * that remove it.
 */
const ACCOUNT_RECOVERY_NOTICE: PluginReadOnlySnapshotNoticeState = { reason: 'accountRecovery' };

function PluginDetailCurrentContent(props: Readonly<{
    pluginId: string;
    /** The page's in-place review of its own Update; beside the Plugins page the page's notice stands. */
    approvalReview?: InPlaceApprovalReview;
    presentation: PluginDetailPresentation;
    installed: InstalledPluginEntry | null;
    state: PluginSettingsScreenState;
    projection: PluginProjectionEntry | null;
    accountSettingsDeclaration: PluginPortableReleaseManifestV1 | null;
    accountAvailability: PluginAccountAvailabilityReader | null;
    requestedSetting: PluginSettingReveal | null;
}>) {
    const pluginUiProjection = useAppShellPluginUiProjection(value => value.pluginUiProjection);
    const { selection } = usePluginSurfaceExecutionOrigin({
        pluginId: props.pluginId, projection: pluginUiProjection, enabled: true,
    });
    const { installed, state } = props;
    const host = usePluginsSurfaceHost();
    const setupSettings = usePluginSettingSetupObservations();
    const settingRevealSequence = React.useRef(0);
    const [settingReveal, setSettingReveal] = React.useState<PluginSettingReveal | null>(null);
    const revealSetting = React.useCallback((fieldId: string) => {
        setSettingReveal({ fieldId, requestId: `setup-${++settingRevealSequence.current}` });
    }, []);
    // A recipe added to a preset's Setup opens the one preset editor here, where it was chosen; its Save writes.
    const [presetHandoff, setPresetHandoff] = React.useState<Readonly<{ choice: StorePresetChoice; item: StorePresetDoorItem }> | null>(null);
    const closePresetHandoff = React.useCallback(() => setPresetHandoff(null), []);
    // A required plugin this Machine could not get is listed without a version.
    const accountReleaseVersion = installed?.version || props.projection?.version || null;
    // Its Machine takes the switches above while it answers; the Home enables what ships with Happier while it does not.
    const enabledByHome = installed?.source.kind === 'bundled' && !state.daemonAdministrationAvailable
        && state.readOnlySnapshotNotice !== null && state.readOnlySnapshotNotice.reason !== 'refreshing';
    const archiveSettingsUnavailable = (installed?.source.kind ?? props.projection?.provenance?.sourceKind) === 'archive'
        && props.accountAvailability?.readCurrentSettingsDeclaration({ pluginId: props.pluginId })?.kind !== 'available';
    const capabilities = installed ? projectInstalledPluginLifecycleCapabilities(installed) : null;
    const actionsDisabled = !state.canRefreshInstalledPlugins
        || (installed ? state.isPluginActionInFlight(installed.pluginId) : true);
    const scopedEnablement = installed?.machineEnabled !== undefined || installed?.organizationPolicy !== undefined;
    // The same decision the plugin's card draws in its footer.
    const enablement = installed ? resolveInstalledPluginEnablementToggle(installed) : null;
    const machineEnabled = enablement?.value;
    const toggleAction = enablement?.action ?? 'enable';
    const canToggle = enablement?.canToggle === true;
    const runAction = (action: InstalledPluginActionId) => {
        if (installed) state.runInstalledPluginAction(action, installed.pluginId);
    };
    const menuActions: PageHeaderMenuAction[] = [
        ...(capabilities?.canUpdate ? [{
            id: 'update',
            title: t('common.update'),
            testID: `settings.plugins.detail.${props.pluginId}.action.update`,
            disabled: actionsDisabled,
            onSelect: () => runAction('update'),
        }] : []),
        ...(capabilities?.canRollback ? [{
            id: 'rollback',
            title: t('settingsPlugins.rollback'),
            testID: `settings.plugins.detail.${props.pluginId}.action.rollback`,
            disabled: actionsDisabled,
            onSelect: () => runAction('rollback'),
        }] : []),
    ];
    if (presetHandoff) {
        return <StorePresetEditorHandoff choice={presetHandoff.choice} item={presetHandoff.item} onReturn={closePresetHandoff} />;
    }
    return (
        <ItemList style={{ paddingTop: 0 }}>
            {/*
              * Two different facts, both true at once: the plugin EXECUTES on the
              * origin chosen under "Run on", while its settings, secrets and
              * lifecycle operations are ADMINISTERED on the machine named here.
              * Beside the Plugins page the page's own chip names that machine.
              */}
            {props.presentation === 'page' && pluginPageShowsMachineChip(state.readOnlySnapshotNotice) ? (
                <MachineAdministrationContextBar
                    label={t('settingsPlugins.administrationMachineTitle')}
                    selection={state.administrationTargetSelection}
                    testIDPrefix="settings.plugins.detail.administration.target"
                />
            ) : null}
            <PluginDetailHeader
                pluginId={props.pluginId}
                installed={installed}
                projection={props.projection}
                machineId={state.executionMachineId}
                serverId={state.executionServerId}
                enabled={installed && !scopedEnablement ? {
                    value: machineEnabled === true,
                    disabled: !canToggle || actionsDisabled,
                    testID: `settings.plugins.detail.${props.pluginId}.action.${toggleAction}`,
                    onChange: () => runAction(toggleAction),
                } : null}
                menuActions={menuActions}
            />
            {props.presentation === 'page' && state.readOnlySnapshotNotice ? (
                <PluginReadOnlySnapshotNotice
                    testID="settings.plugins.detail.readOnlySnapshot"
                    notice={state.readOnlySnapshotNotice}
                    noTargetDescription={t('settingsPlugins.surfaces.chooseMachineDetail')}
                    onRetry={state.refreshPluginTruth}
                />
            ) : null}
            {props.projection?.diagnostics.filter((diagnostic) => diagnostic.stage === 'recovery').map((diagnostic) => (
                <AttentionBanner
                    key={`${diagnostic.code}:${diagnostic.message}`}
                    testID={`settings.plugins.detail.${props.pluginId}.diagnostic.${diagnostic.code}`}
                    title={t('settingsPlugins.diagnosticsIssueTitle')}
                    description={diagnostic.message}
                    details={[t('settingsPlugins.diagnosticsTechnicalCode', { code: diagnostic.code })]}
                    accessibilityLiveRegion="polite"
                />
            ))}
            {props.approvalReview?.waiting ? (
                <ActionApprovalPendingNotice
                    testID="settings.plugins.detail.approvalWaiting"
                    message={t('approvals.waitingForYou')}
                    summary={state.pluginActionApproval.approvalSummary}
                    onOpenApproval={props.approvalReview.reopen}
                />
            ) : null}
            <PluginRoutineOperationSettlementRow
                settlement={state.routineOperationSettlement}
                scope="installed"
            />
            {installed ? (
                <PluginSetupSection
                    pluginId={props.pluginId}
                    title={resolveInstalledPluginText(props.pluginId, 'displayName', props.projection?.title) ?? installed.title ?? props.pluginId}
                    host={host}
                    projection={state.pluginProjectionV2}
                    machineId={state.executionMachineId}
                    serverId={state.executionServerId}
                    settings={props.projection || props.accountSettingsDeclaration ? setupSettings.settings : null}
                    onRevealSetting={revealSetting}
                    onAddToPreset={(choice, item) => setPresetHandoff({ choice, item })}
                />
            ) : null}
            {/* Its settings come first, right after what it needs set up (lab cplugins G2). */}
            <PluginDetailGenericSettingsSection
                pluginId={props.pluginId}
                projection={props.projection}
                accountSettingsDeclaration={props.accountSettingsDeclaration}
                accountSettingsUnavailable={archiveSettingsUnavailable}
                machineId={state.executionMachineId}
                serverId={state.executionServerId}
                accountServerIdentityId={state.accountServerIdentityId}
                daemonServerIdentityId={state.executionServerIdentityId}
                perActiveServerIdentityId={state.selectedServerIdentityId}
                daemonOperationsAvailable={state.daemonOperationsAvailable}
                isDaemonTargetCurrent={state.isDaemonSettingsTargetCurrent}
                onSetupObservation={installed ? setupSettings.publish : undefined}
                settingReveal={settingReveal ?? props.requestedSetting}
            />
            {installed && !scopedEnablement ? (
                <ItemGroup>
                    {/* The Account intent: only this plugin's own change in flight holds it, never the Machine. */}
                    <PluginProjectScopeItem pluginId={installed.pluginId} disabled={state.isPluginActionInFlight(installed.pluginId)} />
                </ItemGroup>
            ) : null}
            {installed && scopedEnablement ? (
                <PluginEnablementSection
                    installed={installed}
                    machineLabel={state.administrationTargetLabel?.machine ?? null}
                    disabled={actionsDisabled}
                    projectScopeBusy={state.isPluginActionInFlight(installed.pluginId)}
                    onChange={(action, scope) => state.runInstalledPluginAction(action, installed.pluginId, scope)}
                />
            ) : null}
            <PluginMachineExecutionOriginSelectorView
                selection={selection}
                machineCandidates={state.administrationTargetSelection.candidates}
                groupTitle={t('settingsPlugins.executionOriginTitle')}
                testIDPrefix="settings.plugins.detail.executionOrigin"
            />
            {installed ? (
                <PluginUpdatePolicySection
                    installed={installed}
                    targetLabel={state.administrationTargetLabel}
                    disabled={actionsDisabled}
                    onSelect={(policy) => state.setInstalledPluginUpdatePolicy(
                        installed.pluginId,
                        policy,
                    )}
                />
            ) : null}
            {accountReleaseVersion || props.accountAvailability ? (
                <PluginAccountReleaseSelectionSection
                    pluginId={props.pluginId}
                    version={accountReleaseVersion}
                    enabledByHome={enabledByHome}
                    reader={props.accountAvailability}
                    installedDistribution={installed?.install.trust?.distribution}
                    projection={state.pluginProjectionV2}
                    daemon={{
                        serverId: state.executionServerId,
                        serverIdentityId: state.executionServerIdentityId,
                        machineId: state.executionMachineId,
                    }}
                    testID={`settings.plugins.detail.${props.pluginId}.accountRelease`}
                />
            ) : null}
            <PluginDetailContributionsSection pluginId={props.pluginId} projection={props.projection} />
            {/*
              * Read-only Account-wide truth for this one plugin: where it is
              * installed and where it is missing or broken. It selects nothing
              * — the machine chip and "Run on" remain the only target authorities.
              */}
            <PluginMachineMatrixSection
                pluginId={props.pluginId}
                includedWithHappier={installed?.source.kind === 'bundled'}
                testIDPrefix="settings.plugins.detail.machineMatrix"
            />
            <PluginDetailInvocationLogsSection
                pluginId={props.pluginId}
                selection={selection}
            />
            <PluginDetailDiagnosticsSection
                pluginId={props.pluginId}
                projection={props.projection}
                registryDiagnostics={state.registryDiagnostics}
                machineId={state.executionMachineId}
                accountScope={state.executionAccountScope}
                descriptorProjection={state.pluginProjectionV2?.agentsById ?? null}
            />
            <PluginDetailConnectedServiceDiagnosticsSection pluginId={props.pluginId} />
            {installed ? (
                <PluginDetailLeaveActions
                    pluginId={installed.pluginId}
                    uninstall={capabilities?.canUninstall ? {
                        disabled: actionsDisabled,
                        onPress: () => runAction('uninstall'),
                    } : null}
                    forgetTrust={capabilities?.canForgetTrust ? {
                        disabled: actionsDisabled,
                        onPress: () => runAction('forgetTrust'),
                    } : null}
                />
            ) : null}
        </ItemList>
    );
}

function PluginDetailPageLoading({ serverId }: Readonly<{ serverId: string | null }>) {
    useRouteLaunchCurtainHold(true, serverId);
    return <PaneLoadingFallback />;
}

/** A plugin's own page (`page`), or its detail beside the Plugins page (`pane`). */
export type PluginDetailPresentation = 'page' | 'pane';

export const PluginDetailScreen = React.memo(function PluginDetailScreen(props: Readonly<{
    pluginId: string | null;
}>) {
    // Settings or the app page: a missing plugin falls back to the Plugins home of the same host.
    const host = usePluginsSurfaceHost();
    const routeMachine = usePluginsRouteMachine();
    const { name } = useLocalSearchParams();
    const state = usePluginSettingsScreenState({
        routeMachine,
        projectionSections: props.pluginId ? pluginDetailSections(props.pluginId) : DAEMON_AGENT_CATALOG_SECTIONS,
    });
    // Update's evaluated review opens on this page, where it was pressed.
    const approvalReview = useInPlaceApprovalReview(state.pluginActionApproval);
    if (!props.pluginId) {
        return <Redirect href={buildPluginsHomeRoute(host)} />;
    }
    return <PluginDetailView pluginId={props.pluginId} name={typeof name === 'string' ? name.trim() : undefined}
        state={state} presentation="page"
        machineQualified={routeMachine.initialTarget != null} approvalReview={approvalReview} />;
});

/**
 * One installed plugin's detail, for its own page and for the pane beside the Plugins page: the
 * pane passes the page's screen state, so opening a plugin reads nothing twice.
 */
export const PluginDetailView = React.memo(function PluginDetailView(props: Readonly<{
    pluginId: string;
    name?: string;
    state: PluginSettingsScreenState;
    presentation: PluginDetailPresentation;
    machineQualified?: boolean;
    approvalReview?: InPlaceApprovalReview;
}>) {
    const host = usePluginsSurfaceHost();
    const fieldId = useRequestedSettingAnchor();
    const requestedSetting = fieldId ? { fieldId, requestId: fieldId } : null;
    const { state } = props;
    const pageNoticeActive = usePageNoticeActive();
    const accountAvailability = useActivePluginAccountAvailabilityReader(props.pluginId, { exact: true });
    const observedInstallation = state.installedPlugins.find(entry => entry.pluginId === props.pluginId) ?? null;
    const projection = state.pluginProjectionById[props.pluginId] ?? null;
    // Account inventory can describe a different Machine. Once this Machine answers, its own inventory governs this page.
    const machineInstallationMissing = props.machineQualified && state.pluginTruthSettled && state.daemonAdministrationAvailable
        && !state.installedPluginById.has(props.pluginId) && projection === null;
    const installed = machineInstallationMissing ? null : observedInstallation;
    // The installed record can arrive before the plugin's current facts. Drawing the page then would push it
    // down when its notice lands, so a read still under way keeps the page's own loading.
    const readUnderWay = !state.pluginTruthSettled
        && (state.readOnlySnapshotNotice === null || state.readOnlySnapshotNotice.reason === 'refreshing');
    const accountSettingsDeclaration = usePluginSetupSettingsDeclaration(props.pluginId, projection, accountAvailability, !readUnderWay);
    const accountRecoveryPluginId = React.useMemo(() => {
        if (installed || projection || machineInstallationMissing || !props.pluginId) return null;
        if (!accountAvailability) return null;
        const admission = accountAvailability.readMaterializations();
        return accountSettingsDeclaration !== null
            || (
                admission.kind === 'available'
                && admission.materializations.some((materialization) => materialization.pluginId === props.pluginId)
            )
            ? props.pluginId
            : null;
    }, [accountAvailability, accountSettingsDeclaration, installed, machineInstallationMissing, projection, props.pluginId]);
    const included = readBundledPluginName(props.pluginId) !== null;
    // Only a Machine that has it can enable a plugin Happier does not ship.
    const noMachineDescription = included ? undefined : t('settingsPlugins.targetSelection.noMachineWithPlugin');
    const accountOnlyReleaseSelection = (
        <PluginAccountReleaseSelectionSection
            pluginId={props.pluginId}
            version={included ? accountSettingsDeclaration?.version ?? null : null}
            enabledByHome={included}
            reader={accountAvailability}
            projection={null}
            daemon={{ serverId: null, serverIdentityId: null, machineId: null }}
            testID={`settings.plugins.detail.${props.pluginId}.accountRelease`}
        />
    );
    const headerTitle = resolveInstalledPluginText(props.pluginId, 'displayName', projection?.title)
        ?? observedInstallation?.title
        ?? (props.pluginId ? resolvePluginSettingsTitle(props.pluginId, accountSettingsDeclaration?.displayName, props.name || props.pluginId) : '');

    const accountOnlySettings = accountSettingsDeclaration ? (
        <PluginDetailGenericSettingsSection
            pluginId={props.pluginId}
            projection={null}
            accountSettingsDeclaration={accountSettingsDeclaration}
            machineId={null}
            serverId={null}
            accountServerIdentityId={state.accountServerIdentityId}
            daemonServerIdentityId={null}
            perActiveServerIdentityId={state.selectedServerIdentityId}
            daemonOperationsAvailable={false}
            settingReveal={requestedSetting}
        />
    ) : null;
    // Ships with the App, and no computer of this Account ever had it: there is no installation to recover.
    const materializations = accountAvailability?.readMaterializations();
    if (!installed && !projection && state.readOnlySnapshotNotice
        && readPluginNoTargetNeed(state.readOnlySnapshotNotice)?.kind === 'noMachine'
        && included
        && !(materializations?.kind === 'available' && materializations.materializations.some(entry => entry.pluginId === props.pluginId))) {
        return (
            <PluginIncludedDetail pluginId={props.pluginId} title={headerTitle}
                notice={state.readOnlySnapshotNotice} declaration={accountSettingsDeclaration}>
                {accountOnlySettings}
                {accountOnlyReleaseSelection}
            </PluginIncludedDetail>
        );
    }

    if (!projection && readUnderWay && (installed || !accountRecoveryPluginId)) {
        return props.presentation === 'page'
            ? <PluginDetailPageLoading serverId={state.executionServerId ?? state.selectedServerIdentityId} />
            : <PaneLoadingFallback />;
    }

    if (!installed && !projection && !accountRecoveryPluginId) {
        const notice = state.readOnlySnapshotNotice;
        const showSnapshot = notice && notice.reason !== 'refreshing';
        const recovery = showSnapshot ? (
            <ItemList style={{ paddingTop: 0 }}>
                {/* The page still names its plugin, and the chip that answers "which Machine" stays on it while there is one to choose. */}
                {props.presentation === 'page' ? <>
                    {pluginPageShowsMachineChip(state.readOnlySnapshotNotice) ? <MachineAdministrationContextBar
                        label={t('settingsPlugins.administrationMachineTitle')}
                        selection={state.administrationTargetSelection}
                        testIDPrefix="settings.plugins.detail.administration.target"
                    /> : null}
                    <PluginDetailRecoveryHeader pluginId={props.pluginId} title={headerTitle}
                        unavailable={state.readOnlySnapshotNotice.reason !== 'noTarget'} />
                </> : null}
                {pageNoticeActive ? <Item
                    testID="settings.plugins.detail.noSnapshot"
                    title={t('settingsPlugins.surfaces.noSavedDetails')}
                    mode="info"
                    showChevron={false}
                /> : <PluginReadOnlySnapshotNotice
                    testID="settings.plugins.detail.readOnlySnapshot"
                    notice={state.readOnlySnapshotNotice}
                    noTargetDescription={t('settingsPlugins.surfaces.chooseMachineDetail')}
                    noMachineDescription={noMachineDescription}
                    onRetry={state.refreshPluginTruth}
                />}
                <PluginDetailTechnicalDetails pluginId={props.pluginId} />
                <PluginDetailConnectedServiceDiagnosticsSection pluginId={props.pluginId} />
            </ItemList>
        ) : (
            <ItemList style={{ paddingTop: 0 }}>
                {props.presentation === 'page' && pluginPageShowsMachineChip(state.readOnlySnapshotNotice) ? (
                    <MachineAdministrationContextBar
                        label={t('settingsPlugins.administrationMachineTitle')}
                        selection={state.administrationTargetSelection}
                        testIDPrefix="settings.plugins.detail.missing.target"
                    />
                ) : null}
                <PluginDetailRecoveryHeader pluginId={props.pluginId} title={headerTitle} />
                <SurfaceStateCard
                    testID={`settings.plugins.detail.${props.pluginId}.missing`}
                    kind="unavailable"
                    title={t('settingsPlugins.detailMissingTitle')}
                    reason={t('settingsPlugins.detailMissingBody', { pluginId: headerTitle })}
                    action={{
                        label: t('settingsPlugins.detailMissingRetry'),
                        onPress: state.refreshPluginTruth,
                    }}
                />
                {/*
                  * "Is it somewhere else?" is the reader's next question, and
                  * this is the one Account-wide answer. Read-only, as on every
                  * other plugin route.
                  */}
                <PluginMachineMatrixSection
                    pluginId={props.pluginId}
                    testIDPrefix="settings.plugins.detail.machineMatrix"
                />
                {machineInstallationMissing && state.accountServerIdentityId === state.selectedServerIdentityId
                    ? accountOnlyReleaseSelection : null}
                <PluginDetailTechnicalDetails pluginId={props.pluginId} />
                <PluginDetailConnectedServiceDiagnosticsSection pluginId={props.pluginId} />
            </ItemList>
        );
        if (props.presentation === 'page' && props.pluginId && (!showSnapshot || notice.reason === 'noTarget')) {
            return <PluginListingScreen
                sourceId={HAPPIER_PICKS_SOURCE_ID}
                pluginId={props.pluginId}
                missingFallback={recovery}
            />;
        }
        return recovery;
    }

    if (installed || projection) {
        return (
            <PluginDetailCurrentContent
                key={props.pluginId}
                requestedSetting={requestedSetting}
                approvalReview={props.approvalReview}
                pluginId={props.pluginId}
                presentation={props.presentation}
                installed={installed}
                state={state}
                projection={projection}
                accountSettingsDeclaration={accountSettingsDeclaration}
                accountAvailability={accountAvailability}
            />
        );
    }

    const recoveryPluginId = accountRecoveryPluginId;
    if (!recoveryPluginId) return <Redirect href={buildPluginsHomeRoute(host)} />;
    return (
        <ItemList style={{ paddingTop: 0 }}>
            {props.presentation === 'page' && pluginPageShowsMachineChip(state.readOnlySnapshotNotice) ? (
                <MachineAdministrationContextBar
                    label={t('settingsPlugins.administrationMachineTitle')}
                    selection={state.administrationTargetSelection}
                    testIDPrefix="settings.plugins.detail.administration.target"
                />
            ) : null}
            <PluginDetailRecoveryHeader
                pluginId={recoveryPluginId}
                title={headerTitle}
            />
            <PluginReadOnlySnapshotNotice
                testID={`settings.plugins.detail.${recoveryPluginId}.accountRecovery`}
                // A machine that is away can't say whether it has the plugin.
                notice={resolvePluginChipPageNotice(state.readOnlySnapshotNotice) ?? ACCOUNT_RECOVERY_NOTICE}
                noMachineDescription={noMachineDescription}
                onRetry={state.refreshPluginTruth}
            />
            {/*
              * This route is reached precisely because the selected machine has
              * no installation for a plugin the Account still holds elsewhere,
              * so "which machine actually has it?" is the reader's whole
              * question here. Same read-only Account-wide section as the
              * installed route; it still selects and mutates nothing.
              */}
            <PluginMachineMatrixSection
                pluginId={recoveryPluginId}
                testIDPrefix="settings.plugins.detail.machineMatrix"
            />
            {accountOnlySettings}
            {/*
              * Account-hosted UI artifacts outlive every machine installation
              * — hosting exists precisely so this release still loads when no
              * daemon offers it. Their status, opt-out, removal and local cache
              * clear therefore stay reachable on this Account-only route; the
              * section hides itself when no hosting fact is current.
              */}
            {accountOnlyReleaseSelection}
            <PluginDetailInvocationLogsUnavailableSection pluginId={recoveryPluginId} />
            <PluginDetailTechnicalDetails pluginId={recoveryPluginId} />
            <PluginDetailConnectedServiceDiagnosticsSection pluginId={recoveryPluginId} />
            <PluginDetailLeaveActions pluginId={recoveryPluginId} />
        </ItemList>
    );
});

export default PluginDetailScreen;

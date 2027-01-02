import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierProgress, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';
import { DAEMON_INFERENCE_INSTALL_INCOMPLETE_ERROR } from '@happier-dev/protocol/daemon/voiceInference';
import type { ModelPackTask } from '@happier-dev/protocol/modelPacks/manifest';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

import { useCurrentRouteParamsSelector } from '@/components/appShell/workspace/currentRouteLocation';
import { MachineAdministrationTargetSelector, type MachineAdministrationTargetSelectorProps } from '@/components/settings/machines/MachineAdministrationTargetSelector';
import { describeMachineDiskExact } from '@/components/machines/summary/machineSummaryStripModel';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Item } from '@/components/ui/lists/Item';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { openExternalUrlWithFeedback } from '@/hooks/ui/useOpenExternalUrl';
import {
    machineAdministrationTargetsEqual,
    resolveMachineAdministrationTargetLabel,
} from '@/sync/domains/machines/administration/targetSelection';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import { useMachineAdministrationTargetSelection } from '@/sync/domains/machines/administration/useTargetSelection';
import { useMachineResourceSummary } from '@/sync/domains/machines/resources/useMachineResourceSummary';
import { useMachineResourceLiveDemand } from '@/sync/domains/machines/resources/useMachineResourceLiveDemand';
import {
    useDaemonVoiceModelCatalogState,
    type DaemonVoiceModelCatalogErrorCode,
} from '@/voice/settings/panels/modelCatalog/useDaemonVoiceModelCatalogState';
import { isUnfinishedInstall } from '@/voice/settings/panels/modelCatalog/buildModelCatalogRows';
import { modelCatalogStateLabel } from '@/voice/settings/panels/modelCatalog/formatModelCatalogRowDetail';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { t } from '@/text';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';

import { buildLocalModelRows, sumInstalledLocalModelBytes, type LocalModelRow } from './buildLocalModelRows';
import { useDeviceLocalModelCatalogState } from './useDeviceLocalModelCatalogState';

const TASK_ICON: Readonly<Record<ModelPackTask, 'image' | 'microphone' | 'speaker-high' | 'magnifying-glass'>> = {
    'background-removal': 'image',
    'automatic-speech-recognition': 'microphone',
    'text-to-speech': 'speaker-high',
    'feature-extraction': 'magnifying-glass',
};

const SPEECH_TASKS: ReadonlySet<ModelPackTask> = new Set([
    'automatic-speech-recognition',
    'text-to-speech',
]);

function taskLabel(task: ModelPackTask): string {
    switch (task) {
        case 'background-removal': return t('localModels.taskBackgroundRemoval');
        case 'automatic-speech-recognition': return t('localModels.taskSpeechRecognition');
        case 'text-to-speech': return t('localModels.taskSpeech');
        case 'feature-extraction': return t('localModels.taskSearch');
    }
}

const formatSize = (bytes: number) => formatAppDataBytes(bytes, { kind: 'storage' });

/** The catalog owner's typed read refusal, said once in this page's words. */
function presentReadFailure(errorCode: DaemonVoiceModelCatalogErrorCode): Readonly<{ title: string; retryable: boolean }> | null {
    switch (errorCode) {
        case null: return null;
        case RPC_ERROR_CODES.FORBIDDEN: return { title: t('errors.permissionDenied'), retryable: false };
        case 'feature_disabled': return { title: t('localModels.readOff'), retryable: false };
        case 'unsupported_runtime_family': return { title: t('localModels.readUnsupported'), retryable: false };
        default: return { title: t('localModels.readFailed'), retryable: true };
    }
}

function readSingleParam(value: unknown): string | null {
    if (typeof value === 'string') return value.trim() || null;
    if (Array.isArray(value) && typeof value[0] === 'string') return value[0].trim() || null;
    return null;
}

/**
 * Settings → Local models: every model pack on one Machine or natively on This device, installed then available.
 * The target is this page's own choice; Voice keeps its execution Machine. Reads, progress, consent, removal
 * confirmation and mutation admission all belong to the shared model-pack catalog owners; this view only lays them out.
 */
export const LocalModelsSettingsView = React.memo(function LocalModelsSettingsView() {
    const routeFilter = useCurrentRouteParamsSelector((params) => readSingleParam(params?.filter));
    const routeTarget = useCurrentRouteParamsSelector((params) => readSingleParam(params?.target));
    const [filterCleared, setFilterCleared] = React.useState(false);
    const [chipOpen, setChipOpen] = React.useState(false);
    const [targetScope, setTargetScope] = React.useState<'machine' | 'device'>(routeTarget === 'device' ? 'device' : 'machine');
    const handleMachineChoice = React.useCallback(() => setTargetScope('machine'), []);
    const selection = useMachineAdministrationTargetSelection(MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels, {
        explicitSelection: 'lastKnown',
        allowSoleCandidate: false,
        onTargetCommitted: handleMachineChoice,
    });
    const presented = useLayoutPresentationActive();

    const speechOnly = routeFilter === 'speech' && !filterCleared;
    const target = selection.state.kind === 'online' || selection.state.kind === 'offline' ? selection.state : null;
    const online = target?.kind === 'online';

    const deviceCatalog = useDeviceLocalModelCatalogState({
        enabled: presented && targetScope === 'device',
    });
    const usingDevice = deviceCatalog.supported && targetScope === 'device';

    const daemonCatalog = useDaemonVoiceModelCatalogState({
        // An away Machine or active This-device view does not query the daemon.
        enabled: presented && !usingDevice && online,
        target: target?.target ?? null,
    });

    const inventoryAsOf = daemonCatalog.state.lastObservedAtMs;
    const activeCatalog = usingDevice ? deviceCatalog : daemonCatalog;
    const hasTarget = usingDevice || target !== null;
    const targetOnline = usingDevice || online;
    const destinationTarget = target?.target ?? selection.selectedTarget;
    const destinationMachineLabel = useServerScopedMachineLabel(
        usingDevice ? null : destinationTarget?.serverIdentityId,
        usingDevice ? null : destinationTarget?.machineId,
    );
    const destination = React.useMemo(() => {
        if (usingDevice) return t('localModels.thisDevice');
        const labels = resolveMachineAdministrationTargetLabel({
            target: destinationTarget,
            candidates: selection.candidates,
        });
        return labels ? joinHappierFacts(destinationMachineLabel ?? labels.machine, labels.server) : null;
    }, [selection.candidates, destinationTarget, destinationMachineLabel, usingDevice]);
    const confirmation = React.useCallback((model: LocalModelRow) => {
        if (destination === null) return undefined;
        return {
            destination,
            displayName: model.row.displayName,
            downloadBytes: model.downloadBytes,
            removalBytes: model.removalBytes,
        };
    }, [destination]);
    const installModel = React.useCallback((model: LocalModelRow) => (
        activeCatalog.install(model.row.packId, confirmation(model))
    ), [activeCatalog, confirmation]);
    const removeModel = React.useCallback((model: LocalModelRow) => (
        activeCatalog.remove(model.row.packId, confirmation(model))
    ), [activeCatalog, confirmation]);

    const targetGroups = React.useMemo(() => buildLocalModelRows({
        statuses: hasTarget ? activeCatalog.state.statuses : [],
        statusUnavailable: !targetOnline || activeCatalog.state.errorCode !== null,
        actionError: activeCatalog.state.actionError,
        catalogOnly: !hasTarget || (!targetOnline && activeCatalog.state.statuses.length === 0),
    }), [activeCatalog.state.actionError, activeCatalog.state.errorCode, activeCatalog.state.statuses, hasTarget, targetOnline]);
    const groups = React.useMemo(() => {
        if (!speechOnly) return targetGroups;
        const installed = targetGroups.installed.filter((item) => item.task !== null && SPEECH_TASKS.has(item.task));
        const available = targetGroups.available.filter((item) => item.task !== null && SPEECH_TASKS.has(item.task));
        return { ...targetGroups, installed, available, installedBytes: sumInstalledLocalModelBytes(installed) };
    }, [speechOnly, targetGroups]);

    const readFailure = targetOnline ? presentReadFailure(activeCatalog.state.errorCode) : null;
    const compact = useViewportClass() === 'compact';
    const targetOwnerNote = compact ? (
        <Text testID="local-models-target-owner-note" variant="meta" style={styles.targetOwnerNote}>
            {t('localModels.targetOwnerNote')}
        </Text>
    ) : undefined;

    // Opening the chooser projects snapshots already held by the two active catalog owners.
    // The catalog hooks continue to follow only demand from the chosen shelf.
    const machineModelBytes = React.useMemo(() => {
        if (!chipOpen || inventoryAsOf === undefined) return null;
        return usingDevice
            ? buildLocalModelRows({ statuses: daemonCatalog.state.statuses }).installedBytes
            : targetGroups.installedBytes;
    }, [chipOpen, daemonCatalog.state.statuses, targetGroups.installedBytes, inventoryAsOf, usingDevice]);
    const deviceModelBytes = React.useMemo(() => {
        if (!chipOpen || deviceCatalog.state.statuses.length === 0) return null;
        return usingDevice
            ? targetGroups.installedBytes
            : buildLocalModelRows({ statuses: deviceCatalog.state.statuses }).installedBytes;
    }, [chipOpen, deviceCatalog.state.statuses, targetGroups.installedBytes, usingDevice]);
    const resolveCandidatePresentation = React.useCallback<NonNullable<MachineAdministrationTargetSelectorProps['resolveCandidatePresentation']>>(candidate => {
        if (machineModelBytes === null || !selection.selectedTarget
            || !machineAdministrationTargetsEqual(candidate.target, selection.selectedTarget)) return {};
        return { subtitle: t('localModels.installedUsed', { size: formatSize(machineModelBytes) }) };
    }, [machineModelBytes, selection.selectedTarget]);
    const deviceChoice = chipOpen && deviceCatalog.supported ? (
        <Item
            testID="local-models-target.picker-device"
            icon={<Icon name="device-mobile" />}
            title={t('localModels.thisDevice')}
            subtitle={deviceModelBytes === null ? undefined : t('localModels.installedUsed', { size: formatSize(deviceModelBytes) })}
            selected={usingDevice}
            onPress={() => {
                setTargetScope('device');
                setChipOpen(false);
            }}
        />
    ) : null;

    const headerActions = (
        <View style={styles.headerActions}>
            {deviceCatalog.supported ? (
                <RoundButton
                    testID="local-models-target-device"
                    size="small"
                    display={usingDevice ? 'default' : 'secondary'}
                    title={t('localModels.thisDevice')}
                    onPress={() => setTargetScope((prev) => prev === 'device' ? 'machine' : 'device')}
                />
            ) : null}
            <MachineAdministrationTargetSelector
                selection={selection}
                testIDPrefix="local-models-target"
                presentation="chip"
                groupTitle={t('localModels.showModelsOn')}
                selectionPolicy="lastKnown"
                chipOpen={chipOpen}
                onChipOpenChange={setChipOpen}
                resolveCandidatePresentation={resolveCandidatePresentation}
                chipAlternativeSelected={usingDevice}
                chosenTitle={usingDevice ? t('localModels.thisDevice') : undefined}
                chipPickerFooter={<>{deviceChoice}{targetOwnerNote}</>}
            />
        </View>
    );
    const header = <LocalModelsPageHeader
        serverId={!usingDevice && target ? target.target.serverIdentityId : null}
        machineId={!usingDevice && target ? target.target.machineId : null}
        actions={headerActions}
    />;

    if (!hasTarget) {
        // The header's target chip is the one way to choose a Machine; the catalog is browsable meanwhile.
        return (
            <ItemList pageColumn="wide">
                {header}
                {deviceCatalog.supported ? (
                    <ItemGroup>
                        <Item
                            testID="local-models-use-device"
                            icon={<Icon name="device-mobile" />}
                            title={t('localModels.useThisDevice')}
                            onPress={() => setTargetScope('device')}
                        />
                    </ItemGroup>
                ) : null}
                {groups.available.length ? (
                    <ItemGroup title={t('localModels.availableTitle')} description={t('localModels.chooseMachine')}>
                        {groups.available.map((model) => (
                            <LocalModelItem
                                key={model.row.packId}
                                model={model}
                                compact={compact}
                                operable={false}
                                actionInFlight={false}
                                actionsDisabled
                                onInstall={installModel}
                                onRemove={removeModel}
                                onCancel={activeCatalog.cancel}
                            />
                        ))}
                    </ItemGroup>
                ) : null}
            </ItemList>
        );
    }

    const actionsDisabled = !groups.operable || activeCatalog.state.actionPackId !== null;
    const renderRow = (model: LocalModelRow) => (
        <LocalModelItem
            key={model.row.packId}
            model={model}
            compact={compact}
            operable={groups.operable}
            actionInFlight={activeCatalog.state.actionPackId === model.row.packId}
            actionsDisabled={actionsDisabled}
            onInstall={installModel}
            onRemove={removeModel}
            onCancel={activeCatalog.cancel}
        />
    );

    return (
        <ItemList pageColumn="wide">
            {header}
            {speechOnly ? (
                <ItemGroup>
                    <Item
                        testID="local-models-speech-filter"
                        icon={<Icon name="microphone" />}
                        title={t('localModels.filterSpeechBanner')}
                        rightElement={(
                            <RoundButton
                                testID="local-models-show-all"
                                size="small"
                                display="secondary"
                                title={t('localModels.showAllModels')}
                                onPress={() => setFilterCleared(true)}
                            />
                        )}
                        rightElementOutsidePressable
                        showChevron={false}
                    />
                </ItemGroup>
            ) : null}
            {!usingDevice && !online ? (
                <ItemGroup>
                    <Item
                        testID="local-models-offline"
                        icon={<Icon name="wifi-slash" />}
                        title={t('localModels.offline')}
                        subtitle={inventoryAsOf === undefined ? undefined : t('surfaceState.asOf', { time: formatAsOfTime(inventoryAsOf) })}
                        subtitleLines={0}
                        titleLines={0}
                        rightElement={(
                            <RoundButton
                                testID="local-models-choose-another"
                                size="small"
                                display="secondary"
                                title={t('localModels.chooseAnotherMachine')}
                                onPress={() => setChipOpen(true)}
                            />
                        )}
                        rightElementOutsidePressable
                        showChevron={false}
                    />
                    {deviceCatalog.supported ? (
                        <Item
                            testID="local-models-use-device"
                            icon={<Icon name="device-mobile" />}
                            title={t('localModels.useThisDevice')}
                            onPress={() => setTargetScope('device')}
                        />
                    ) : null}
                </ItemGroup>
            ) : null}
            {readFailure ? (
                <ItemGroup>
                    <Item
                        testID="local-models-read-failure"
                        icon={<Icon name="warning" />}
                        title={readFailure.title}
                        titleLines={0}
                        rightElement={readFailure.retryable ? (
                            <RoundButton
                                testID="local-models-retry"
                                size="small"
                                display="secondary"
                                title={t('common.retry')}
                                onPress={() => fireAndForget(activeCatalog.refresh(), { tag: 'LocalModels.retry' })}
                            />
                        ) : undefined}
                        rightElementOutsidePressable
                        showChevron={false}
                    />
                </ItemGroup>
            ) : null}
            {groups.installed.length > 0 || groups.operable ? (
                <ItemGroup
                    title={t('localModels.installedTitle')}
                    description={groups.installedBytes !== null && (groups.installedBytes > 0 || (groups.operable && !activeCatalog.state.loading))
                        ? t('localModels.installedUsed', { size: formatSize(groups.installedBytes) })
                        : undefined}
                >
                    {groups.installed.length ? groups.installed.map(renderRow) : (
                        <Item
                            testID="local-models-installed-empty"
                            title={activeCatalog.state.loading ? t('common.loading') : t('localModels.installedEmptyTitle')}
                            subtitle={activeCatalog.state.loading ? undefined : usingDevice ? t('localModels.deviceInstalledEmptyBody') : t('localModels.installedEmptyBody')}
                            loading={activeCatalog.state.loading}
                            showChevron={false}
                        />
                    )}
                </ItemGroup>
            ) : null}
            {groups.available.length ? (
                <ItemGroup title={t('localModels.availableTitle')} description={t('localModels.availableFooter')}>
                    {groups.available.map(renderRow)}
                </ItemGroup>
            ) : null}
        </ItemList>
    );
});

/** Keep resource arrivals local to the header; the resource owner admits its one-shot read. */
const LocalModelsPageHeader = React.memo(function LocalModelsPageHeader(props: Readonly<{
    serverId: string | null;
    machineId: string | null;
    actions: React.ReactNode;
}>) {
    const keys = React.useMemo(() => props.machineId ? [{ serverId: props.serverId, machineId: props.machineId }] : [], [props.serverId, props.machineId]);
    useMachineResourceLiveDemand(keys, { detail: 'summary', acquisition: 'once' });
    const availability = useMachineResourceSummary({ serverId: props.serverId, machineId: props.machineId ?? '' });
    const reporting = availability?.kind === 'reporting' ? availability : null;
    const disk = reporting?.dataFolderDisk ? describeMachineDiskExact(reporting.dataFolderDisk) : null;
    return <SettingsPageHeader
        description={t('localModels.pagePurpose')}
        meta={disk === null ? [] : [
            { key: 'data-folder-disk', testID: 'local-models-free-disk', text: disk },
            ...(reporting?.summary && reporting.freshness !== 'live' ? [{ key: 'data-folder-disk-as-of', testID: 'local-models-free-disk-as-of',
                text: t('surfaceState.asOf', { time: formatAsOfTime(reporting.summary.sampledAt) }) }] : []),
        ]}
        actions={props.actions}
        actionsPlacement="page"
    />;
});

/** One pack's use, size, licence and controls. */
function LocalModelItem(props: Readonly<{
    model: LocalModelRow;
    compact: boolean;
    operable: boolean;
    actionInFlight: boolean;
    actionsDisabled: boolean;
    onInstall: (model: LocalModelRow) => Promise<void>;
    onRemove: (model: LocalModelRow) => Promise<void>;
    onCancel: () => void;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const progressTheme = usePluginUiTheme(theme);
    const { row, task, sizeBytes, downloadBytes, downloadedBytes, totalBytes, licenseLabel, licenseUrl } = props.model;
    const testID = `local-model-${row.packId}`;
    const size = sizeBytes !== null ? formatSize(sizeBytes) : null;
    const downloading = row.state === 'downloading' || props.actionInFlight;
    const retrying = isUnfinishedInstall(row.state);
    const installLabel = retrying ? t('common.retry') : t('localModels.download');
    const accessibleInstallLabel = retrying || downloadBytes === null
        ? installLabel : t('settingsVoice.local.models.downloadSize', { size: formatSize(downloadBytes) });
    // The licence is the longest fact and the least compared: it wraps last, never ahead of the size.
    const installError = row.lastError === DAEMON_INFERENCE_INSTALL_INCOMPLETE_ERROR
        ? t('settingsVoice.local.modelPackDownload.incompleteDetail')
        : row.lastError;
    const subtitle = [[task && taskLabel(task), props.compact ? size : null, licenseLabel].filter(Boolean).join(' · '),
        row.state === 'error' ? installError
            : row.state === 'stopped' || row.state === 'unsupported' ? modelCatalogStateLabel(row.state) : null].filter(Boolean).join('\n');

    const progressLine = downloading && row.progress !== null ? (
        <View style={styles.progress} testID={`${testID}-progress`}>
            <HappierProgress
                value={row.progress}
                label={row.displayName}
                theme={progressTheme}
                height={4}
                fillColor={theme.colors.text.primary}
                trackColor={theme.colors.border.default}
            />
            {downloadedBytes !== null && totalBytes !== null ? (
                <Text style={styles.progressText}>
                    {t('localModels.downloadProgress', { done: formatSize(downloadedBytes), total: formatSize(totalBytes) })}
                </Text>
            ) : null}
        </View>
    ) : undefined;

    const install = () => fireAndForget(props.onInstall(props.model), { tag: 'LocalModelItem.install' });
    const download = !downloading && row.canInstall && (retrying || !row.removal) ? (
        <RoundButton
            testID={`${testID}-download`}
            size="small"
            display="secondary"
            title={installLabel}
            accessibilityLabel={`${accessibleInstallLabel}: ${row.displayName}`}
            disabled={props.actionsDisabled}
            onPress={install}
        />
    ) : undefined;
    const more = !downloading && row.removal ? (
        <ItemRowActions
            title={t('localModels.more', { name: row.displayName })}
            overflowTriggerAccessibilityLabel={t('common.moreActionsFor', { title: row.displayName })}
            overflowOnly
            overflowTriggerTestID={`${testID}-more`}
            actions={[
                ...(row.canInstall && row.licenseReview?.accepted === false ? [{
                    id: 'review-license',
                    title: t('common.update'),
                    icon: 'file-text' as const,
                    disabled: props.actionsDisabled,
                    onPress: install,
                }] : []),
                ...(licenseLabel && licenseUrl ? [{
                    id: 'view-license',
                    title: licenseLabel,
                    icon: 'arrow-square-out' as const,
                    onPress: () => fireAndForget(openExternalUrlWithFeedback(licenseUrl), { tag: 'LocalModelItem.license' }),
                }] : []),
                {
                    id: 'remove',
                    title: t(row.removal),
                    icon: 'trash',
                    disabled: props.actionsDisabled,
                    onPress: () => fireAndForget(props.onRemove(props.model), { tag: 'LocalModelItem.remove' }),
                },
            ]}
        />
    ) : undefined;
    const control = props.actionInFlight ? (
        <RoundButton
            testID={`${testID}-cancel`}
            size="small"
            display="ghost"
            title={t('common.cancel')}
            accessibilityLabel={`${t('common.cancel')}: ${row.displayName}`}
            onPress={props.onCancel}
        />
    ) : download && more ? (
        <View style={styles.rowActions}>{download}{more}</View>
    ) : download ?? more;

    return (
        <Item
            testID={testID}
            icon={<Icon name={task ? TASK_ICON[task] : 'package'} />}
            title={row.displayName}
            subtitle={props.actionInFlight ? undefined : downloading ? modelCatalogStateLabel('downloading') : subtitle}
            subtitleLines={0}
            bottomElement={progressLine}
            bottomElementInset="text"
            detail={props.compact || downloading ? undefined : size ?? undefined}
            detailStyle={styles.size}
            rightElement={props.operable ? control : undefined}
            rightElementOutsidePressable
            showChevron={false}
            destructive={row.state === 'error'}
        />
    );
}

const styles = StyleSheet.create((theme) => ({
    headerActions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    rowActions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    targetOwnerNote: { color: theme.colors.text.secondary, paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s12 },
    progress: { gap: theme.space.s4, paddingTop: theme.space.s4 },
    progressText: { ...Typography.variant('meta'), ...Typography.tabular(), color: theme.colors.text.secondary },
    size: Typography.tabular(),
}));

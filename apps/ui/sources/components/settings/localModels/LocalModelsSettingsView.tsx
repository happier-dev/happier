import * as React from 'react';
import { useWindowDimensions, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { formatHappierDataBytes, HappierProgress } from '@happier-dev/plugin-ui/presentation';
import type { ModelPackTask } from '@happier-dev/protocol/modelPacks/manifest';

import { MachineAdministrationTargetSelector } from '@/components/settings/machines/MachineAdministrationTargetSelector';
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
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import { useMachineAdministrationTargetSelection } from '@/sync/domains/machines/administration/useTargetSelection';
import {
    useDaemonVoiceModelCatalogState,
    type DaemonVoiceModelCatalogErrorCode,
} from '@/voice/settings/panels/modelCatalog/useDaemonVoiceModelCatalogState';
import { resolveViewportClass } from '@/utils/platform/viewportClass';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { t } from '@/text';

import { buildLocalModelRows, type LocalModelRow } from './buildLocalModelRows';

const TASK_ICON: Readonly<Record<ModelPackTask, 'image' | 'microphone' | 'speaker-high' | 'magnifying-glass'>> = {
    'background-removal': 'image',
    'automatic-speech-recognition': 'microphone',
    'text-to-speech': 'speaker-high',
    'feature-extraction': 'magnifying-glass',
};

function taskLabel(task: ModelPackTask): string {
    switch (task) {
        case 'background-removal': return t('localModels.taskBackgroundRemoval');
        case 'automatic-speech-recognition': return t('localModels.taskSpeechRecognition');
        case 'text-to-speech': return t('localModels.taskSpeech');
        case 'feature-extraction': return t('localModels.taskSearch');
    }
}

const formatSize = (bytes: number) => formatHappierDataBytes(bytes, { kind: 'storage' });

/** The catalog owner's typed read refusal, said once in this page's words. */
function presentReadFailure(errorCode: DaemonVoiceModelCatalogErrorCode): Readonly<{ title: string; retryable: boolean }> | null {
    switch (errorCode) {
        case null: return null;
        case 'feature_disabled': return { title: t('localModels.readOff'), retryable: false };
        case 'unsupported_runtime_family': return { title: t('localModels.readUnsupported'), retryable: false };
        default: return { title: t('localModels.readFailed'), retryable: true };
    }
}

/**
 * Settings → Local models: every model pack on one Machine, installed then available. The Machine is this
 * page's own choice; Voice keeps its execution Machine. Reads, progress, consent, removal confirmation and
 * mutation admission all belong to the shared model-pack catalog owner; this view only lays them out.
 */
export const LocalModelsSettingsView = React.memo(function LocalModelsSettingsView() {
    const selection = useMachineAdministrationTargetSelection(MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels, {
        explicitSelection: 'lastKnown',
    });
    const [chipOpen, setChipOpen] = React.useState(false);
    const presented = useLayoutPresentationActive();
    const target = selection.state.kind === 'online' || selection.state.kind === 'offline' ? selection.state : null;
    const online = target?.kind === 'online';
    const catalog = useDaemonVoiceModelCatalogState({
        // An away Machine is not asked; its last-known rows stay from the shared observation.
        enabled: presented && online,
        refreshKey: target?.target.machineId ?? '',
        mutationOwner: 'target',
    });
    const hasTarget = target !== null;
    const groups = React.useMemo(() => buildLocalModelRows({
        statuses: hasTarget ? catalog.state.statuses : [],
        statusUnavailable: !online || catalog.state.errorCode !== null,
        actionError: catalog.state.actionError,
    }), [catalog.state.actionError, catalog.state.errorCode, catalog.state.statuses, hasTarget, online]);
    const readFailure = online ? presentReadFailure(catalog.state.errorCode) : null;
    const { width, height } = useWindowDimensions();
    const compact = resolveViewportClass({ width, height }) === 'compact';

    const machineChip = (
        <MachineAdministrationTargetSelector
            selection={selection}
            testIDPrefix="local-models-target"
            presentation="chip"
            selectionPolicy="lastKnown"
            chipOpen={chipOpen}
            onChipOpenChange={setChipOpen}
        />
    );
    const header = <SettingsPageHeader description={t('localModels.pagePurpose')} actions={machineChip} actionsPlacement="page" />;

    if (!target) {
        return (
            <ItemList>
                {header}
                <ItemGroup>
                    <Item
                        testID="local-models-choose-machine"
                        icon={<Icon name="desktop" />}
                        title={t('localModels.chooseMachine')}
                        onPress={() => setChipOpen(true)}
                    />
                </ItemGroup>
            </ItemList>
        );
    }

    const actionsDisabled = !groups.operable || catalog.state.actionPackId !== null;
    const renderRow = (model: LocalModelRow) => (
        <LocalModelItem
            key={model.row.packId}
            model={model}
            compact={compact}
            operable={groups.operable}
            actionInFlight={catalog.state.actionPackId === model.row.packId}
            actionsDisabled={actionsDisabled}
            onInstall={catalog.install}
            onRemove={catalog.remove}
            onCancel={catalog.cancel}
        />
    );

    return (
        <ItemList>
            {header}
            {!online ? (
                <ItemGroup>
                    <Item
                        testID="local-models-offline"
                        icon={<Icon name="wifi-slash" />}
                        title={t('localModels.offline')}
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
                                onPress={() => fireAndForget(catalog.refresh(), { tag: 'LocalModels.retry' })}
                            />
                        ) : undefined}
                        rightElementOutsidePressable
                        showChevron={false}
                    />
                </ItemGroup>
            ) : null}
            <ItemGroup
                title={t('localModels.installedTitle')}
                description={groups.installed.length ? t('localModels.installedUsed', { size: formatSize(groups.installedBytes) }) : undefined}
            >
                {groups.installed.length ? groups.installed.map(renderRow) : (
                    <Item
                        testID="local-models-installed-empty"
                        title={catalog.state.loading ? t('common.loading') : t('localModels.installedEmptyTitle')}
                        subtitle={catalog.state.loading ? undefined : t('localModels.installedEmptyBody')}
                        loading={catalog.state.loading}
                        showChevron={false}
                    />
                )}
            </ItemGroup>
            {groups.available.length ? (
                <ItemGroup title={t('localModels.availableTitle')} description={t('localModels.availableFooter')}>
                    {groups.available.map(renderRow)}
                </ItemGroup>
            ) : null}
        </ItemList>
    );
});

/** One pack: use glyph, name, use · licence, its catalog size, and one control (`…`, Download, or Cancel). */
function LocalModelItem(props: Readonly<{
    model: LocalModelRow;
    compact: boolean;
    operable: boolean;
    actionInFlight: boolean;
    actionsDisabled: boolean;
    onInstall: (packId: string) => Promise<void>;
    onRemove: (packId: string) => Promise<void>;
    onCancel: () => void;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const progressTheme = usePluginUiTheme(theme);
    const { row, task, sizeBytes, downloadedBytes, licenseId } = props.model;
    const testID = `local-model-${row.packId}`;
    const size = sizeBytes !== null ? formatSize(sizeBytes) : null;
    const downloading = row.state === 'downloading' || props.actionInFlight;
    const use = [taskLabel(task), licenseId].filter(Boolean).join(' · ');
    const subtitle = [props.compact && size && !downloading ? `${use} · ${size}` : use,
        row.state === 'error' ? row.lastError : null].filter(Boolean).join('\n');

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
            {downloadedBytes !== null && sizeBytes !== null ? (
                <Text style={styles.progressText}>
                    {t('localModels.downloadProgress', { done: formatSize(downloadedBytes), total: formatSize(sizeBytes) })}
                </Text>
            ) : null}
        </View>
    ) : undefined;

    const control = downloading ? (
        <RoundButton
            testID={`${testID}-cancel`}
            size="small"
            display="ghost"
            title={t('common.cancel')}
            accessibilityLabel={`${t('common.cancel')}: ${row.displayName}`}
            disabled={!props.actionInFlight}
            onPress={props.onCancel}
        />
    ) : row.canInstall && row.state !== 'installed' && row.state !== 'ready' && row.state !== 'warming' ? (
        <RoundButton
            testID={`${testID}-download`}
            size="small"
            display="secondary"
            title={row.state === 'error' ? t('common.retry') : t('localModels.download')}
            accessibilityLabel={`${t('localModels.download')}: ${row.displayName}`}
            disabled={props.actionsDisabled}
            onPress={() => fireAndForget(props.onInstall(row.packId), { tag: 'LocalModelItem.install' })}
        />
    ) : row.canRemove ? (
        <ItemRowActions
            title={t('localModels.more', { name: row.displayName })}
            overflowOnly
            overflowTriggerTestID={`${testID}-more`}
            actions={[{
                id: 'remove',
                title: t('common.remove'),
                icon: 'trash',
                disabled: props.actionsDisabled,
                onPress: () => fireAndForget(props.onRemove(row.packId), { tag: 'LocalModelItem.remove' }),
            }]}
        />
    ) : undefined;

    return (
        <Item
            testID={testID}
            icon={<Icon name={TASK_ICON[task]} />}
            title={row.displayName}
            subtitle={downloading ? undefined : subtitle}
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
    progress: { gap: theme.space.s4, paddingTop: theme.space.s4 },
    progressText: { ...Typography.variant('meta'), ...Typography.tabular(), color: theme.colors.text.secondary },
    size: Typography.tabular(),
}));

import * as React from 'react';
import { StyleSheet as RNStyleSheet, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { useIsMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { MENU_ROW_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { SelectableRow } from '@/components/ui/lists/SelectableRow';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import {
    PROJECT_FILES_OPTIONS,
    type ProjectFilesOption,
    type ProjectFilesOptionId,
} from '@/sync/domains/machines/projectFiles/projectFilesOptions';
import { t } from '@/text';

import type { CloudWhereChoice, RemoteWorkspaceWherePopoverProps } from './remoteWorkspacePlacementPresentation';
import { RemoteWorkspaceProviderMark } from './RemoteWorkspaceProviderMark';

/** Approved lab width for the focused remote-workspace Where popover (`NOTES.md` §2). */
export const REMOTE_WORKSPACE_WHERE_POPOVER_WIDTH_PX = 400;
/** Compact ceiling so the popover stays well within 60% of a phone viewport and never clips desktop rows. */
export const REMOTE_WORKSPACE_WHERE_POPOVER_MAX_HEIGHT_PX = 480;

function copyModeTestId(optionId: ProjectFilesOptionId): string {
    // Preserve the existing copy-once testID used by composed session-creation tests.
    return optionId === 'copy_once'
        ? 'new-session-machine-managed-project-copy'
        : `new-session-machine-managed-project-${optionId}`;
}

function formatCopyModeSubtitle(
    option: ProjectFilesOption,
    input: Readonly<{
        rootPath: string;
        workspaceName: string | null;
        gitRepository?: string | null;
        gitBranch?: string | null;
    }>,
): string {
    if (option.id === 'copy_once') {
        return t('newSession.remoteWorkspaceWhere.copyOnceSubtitle', { path: input.rootPath });
    }
    if (option.id === 'git_clone') {
        if (input.gitRepository && input.gitBranch) {
            return t('newSession.remoteWorkspaceWhere.gitCloneSubtitleWithBranch', {
                repository: input.gitRepository,
                branch: input.gitBranch,
            });
        }
        if (input.gitRepository) {
            return t('newSession.remoteWorkspaceWhere.gitCloneSubtitleRepo', {
                repository: input.gitRepository,
            });
        }
        return t(option.subtitleKey as never);
    }
    if (option.id === 'keep_synced') {
        return input.workspaceName
            ? t('newSession.remoteWorkspaceWhere.keepSyncedSubtitle', { workspace: input.workspaceName })
            : t(option.subtitleKey as never);
    }
    return input.workspaceName
        ? t('newSession.remoteWorkspaceWhere.twoWaySubtitle', { workspace: input.workspaceName })
        : t(option.subtitleKey as never);
}

/**
 * Focused Where popover for a remote workspace checkout (approved lab `where-open*` / `where-twoOpen*` /
 * `where-openp*`): lists "In <workspace>" (Default) followed by "On <controller>, in a copy" with the
 * four canonical Project files modes from `PROJECT_FILES_OPTIONS`.
 */
export function RemoteWorkspaceWherePopoverContent(
    props: RemoteWorkspaceWherePopoverProps & Readonly<{
        presentation?: 'popover' | 'sheet';
        onRequestClose: () => void;
        cloudWhere?: CloudWhereChoice;
        copyOnSourceMachine?: boolean;
        /** The other computer that gets the copy. */
        copyMachineName?: string | null;
        copyMachinePicker?: React.ReactNode;
    }>,
): React.ReactElement {
    const { theme } = useUnistyles();
    const isMobileLayout = useIsMobileLayoutWidth();
    const isPhoneHeader = props.presentation === 'sheet' || isMobileLayout;
    const workspaceLabel = props.workspaceName?.trim() || null;
    const cloudWhere = props.cloudWhere;
    const inPlaceSelected = !cloudWhere?.selected && props.selected === 'in_place';
    const [choosingCopyMachine, setChoosingCopyMachine] = React.useState(false);

    if (choosingCopyMachine && props.copyMachinePicker) {
        return (
            <View>
                <SelectableRow presentation="menu" title={t('common.back')}
                    left={<Icon name="caret-left" size={ICON_SIZE.sm} />}
                    onPress={() => setChoosingCopyMachine(false)} />
                {props.copyMachinePicker}
            </View>
        );
    }

    const otherMachineSelected = !cloudWhere?.selected && props.copyOnSourceMachine === false && props.selected === 'copy';

    return (
        <View testID="new-session-remote-where-popover" style={styles.container}>
            {isPhoneHeader ? (
                <View testID="new-session-remote-where-header" style={styles.phoneHeader}>
                    <View style={styles.phoneHeaderText}>
                        <Text
                            variant="label"
                            emphasis="semiBold"
                            accessibilityRole="header"
                            style={styles.phoneTitle}
                        >
                            {t('newSession.remoteWorkspaceWhere.title')}
                        </Text>
                        {workspaceLabel ? (
                            <Text style={styles.headerMeta} numberOfLines={1}>
                                {t('newSession.remoteWorkspaceWhere.livesIn', {
                                    project: props.projectName,
                                    workspace: workspaceLabel,
                                })}
                            </Text>
                        ) : null}
                    </View>
                    <HappierPressable
                        testID="new-session-remote-where-close"
                        accessibilityRole="button"
                        accessibilityLabel={t('common.close')}
                        onPress={props.onRequestClose}
                        style={styles.closeButton}
                    >
                        <Icon name="x" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                    </HappierPressable>
                </View>
            ) : (
                <View testID="new-session-remote-where-header" style={styles.desktopHeader}>
                    <Text style={styles.headerMeta} numberOfLines={1} accessibilityRole="header">
                        {workspaceLabel
                            ? t('newSession.remoteWorkspaceWhere.headerDesktop', {
                                project: props.projectName,
                                workspace: workspaceLabel,
                            })
                            : t('newSession.remoteWorkspaceWhere.title')}
                    </Text>
                </View>
            )}

            <SelectableRow
                testID="new-session-machine-managed-project-in-place"
                presentation="menu"
                accessibilityRole="radio"
                accessibilityChecked={inPlaceSelected}
                selected={inPlaceSelected}
                left={!props.isSsh && props.providerPluginId ? (
                    <RemoteWorkspaceProviderMark
                        pluginId={props.providerPluginId}
                        size={ICON_SIZE.sm}
                        fallbackGlyph={props.providerGlyph}
                    />
                ) : (
                    <Icon
                        name={props.providerGlyph}
                        size={ICON_SIZE.sm}
                        color={theme.colors.text.secondary}
                    />
                )}
                title={workspaceLabel
                    ? t('newSession.remoteWorkspaceWhere.inWorkspace', { workspace: workspaceLabel })
                    : t('newSession.remoteWorkspaceWhere.inWorkspaceUnnamed')}
                subtitle={t('newSession.remoteWorkspaceWhere.inWorkspaceSubtitle')}
                right={(
                    <View style={styles.rowRight}>
                        <Text variant="meta" style={styles.rowTag}>
                            {t('machineDetailPage.projectFiles.isDefault')}
                        </Text>
                        {inPlaceSelected ? (
                            <Icon name="check" size={ICON_SIZE.sm} color={theme.colors.text.primary} />
                        ) : null}
                    </View>
                )}
                onPress={() => {
                    cloudWhere?.onSelectMachine?.();
                    props.onSelectInPlace();
                    props.onRequestClose();
                }}
            />

            {cloudWhere ? (
                <>
                    <SelectableRow
                        testID="new-session-where-agent-cloud"
                        presentation="menu"
                        accessibilityRole="radio"
                        accessibilityChecked={cloudWhere.selected}
                        selected={cloudWhere.selected}
                        title={cloudWhere.label}
                        left={cloudWhere.mark}
                        subtitle={cloudWhere.controllerName
                            ? t('newSession.cloudWhere.controller', { machine: cloudWhere.controllerName })
                            : t('newSession.cloudWhere.controllerRequired')}
                        onPress={cloudWhere.onSelect}
                    />
                    {cloudWhere.selected ? cloudWhere.content : null}
                </>
            ) : null}

            <View testID="new-session-remote-where-copy-group" style={styles.groupHeader}>
                <Text style={styles.groupTitle} numberOfLines={1}>
                    {t('newSession.remoteWorkspaceWhere.onControllerInCopy', { machine: props.controllerName })}
                </Text>
            </View>

            {PROJECT_FILES_OPTIONS.map((option) => {
                const isSelected = !cloudWhere?.selected && props.copyOnSourceMachine !== false
                    && props.selected === 'copy' && props.copyOptionId === option.id;
                const isAdvanced = option.mark === 'advanced';
                const subtitle = formatCopyModeSubtitle(option, {
                    rootPath: props.rootPath,
                    workspaceName: workspaceLabel,
                    gitRepository: props.gitRepository,
                    gitBranch: props.gitBranch,
                });
                return (
                    <React.Fragment key={option.id}>
                        <SelectableRow
                            testID={copyModeTestId(option.id)}
                            presentation="menu"
                            accessibilityRole="radio"
                            accessibilityChecked={isSelected}
                            selected={isSelected}
                            left={(
                                <Icon
                                    name="hard-drives"
                                    size={ICON_SIZE.sm}
                                    color={theme.colors.text.secondary}
                                />
                            )}
                            title={t(option.titleKey as never)}
                            subtitle={subtitle}
                            right={isAdvanced || isSelected ? (
                                <View style={styles.rowRight}>
                                    {isAdvanced ? (
                                        <Text variant="meta" style={styles.rowTag}>
                                            {t('machineDetailPage.projectFiles.advanced')}
                                        </Text>
                                    ) : null}
                                    {isSelected ? (
                                        <Icon name="check" size={ICON_SIZE.sm} color={theme.colors.text.primary} />
                                    ) : null}
                                </View>
                            ) : undefined}
                            onPress={() => {
                                cloudWhere?.onSelectMachine?.();
                                props.onSelectCopyOption(option.id);
                                props.onRequestClose();
                            }}
                        />
                        {option.id === 'keep_both_in_sync' && isSelected ? (
                            <View testID="new-session-remote-where-two-way-caution" style={styles.caution}>
                                <View style={styles.cautionIcon}>
                                    <Icon
                                        name="warning-circle"
                                        size={ICON_SIZE.xs}
                                        color={theme.colors.state.warning.foreground}
                                    />
                                </View>
                                <Text style={styles.cautionText}>
                                    {t('newSession.remoteWorkspaceWhere.twoWayCaution', {
                                        workspace: workspaceLabel ?? props.projectName,
                                        machine: props.controllerName,
                                    })}
                                </Text>
                            </View>
                        ) : null}
                    </React.Fragment>
                );
            })}
            {props.copyMachinePicker ? (
                <SelectableRow
                    testID="new-session-remote-where-copy-other-machine"
                    presentation="menu"
                    accessibilityRole="radio"
                    accessibilityChecked={otherMachineSelected}
                    selected={otherMachineSelected}
                    title={(otherMachineSelected ? props.copyMachineName : null) ?? t('newSession.selectMachineTitle')}
                    subtitle={t('machineDetailPage.projectFiles.copyOnce')}
                    left={<Icon name="hard-drives" size={ICON_SIZE.sm} />}
                    right={otherMachineSelected ? (
                        <View style={styles.rowRight}>
                            <Icon name="check" size={ICON_SIZE.sm} color={theme.colors.text.primary} />
                        </View>
                    ) : undefined}
                    onPress={() => {
                        cloudWhere?.onSelectMachine?.();
                        setChoosingCopyMachine(true);
                    }}
                />
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    container: {
        paddingBottom: theme.space.s6,
    },
    desktopHeader: {
        paddingHorizontal: MENU_ROW_METRICS.paddingHorizontalPx,
        paddingTop: theme.space.s10,
        paddingBottom: theme.space.s6,
    },
    phoneHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.space.s8,
        paddingHorizontal: MENU_ROW_METRICS.paddingHorizontalPx,
        paddingTop: theme.space.s12,
        paddingBottom: theme.space.s10,
        borderBottomWidth: RNStyleSheet.hairlineWidth || 1,
        borderBottomColor: theme.colors.border.subtle,
    },
    phoneHeaderText: {
        flex: 1,
        minWidth: 0,
        rowGap: theme.space.s2,
    },
    phoneTitle: {
        color: theme.colors.text.primary,
    },
    closeButton: {
        width: 28,
        height: 28,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: theme.borderRadius.sm,
    },
    headerMeta: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    groupHeader: {
        paddingHorizontal: MENU_ROW_METRICS.paddingHorizontalPx,
        paddingTop: theme.space.s12,
        paddingBottom: theme.space.s4,
    },
    groupTitle: {
        ...Typography.variant('meta', 'medium'),
        color: theme.colors.text.secondary,
    },
    rowRight: {
        flexDirection: 'row',
        alignItems: 'center',
        columnGap: theme.space.s8,
        flexShrink: 0,
    },
    rowTag: {
        color: theme.colors.text.secondary,
    },
    caution: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        columnGap: theme.space.s8,
        paddingHorizontal: MENU_ROW_METRICS.paddingHorizontalPx,
        paddingTop: theme.space.s8,
        paddingBottom: theme.space.s8,
        borderTopWidth: RNStyleSheet.hairlineWidth || 1,
        borderTopColor: theme.colors.border.subtle,
    },
    cautionIcon: {
        height: Typography.variant('meta').lineHeight,
        justifyContent: 'center',
    },
    cautionText: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        flex: 1,
    },
}));

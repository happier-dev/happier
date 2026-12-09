import * as React from 'react';
import { Platform, View } from 'react-native';

import {
    ChangedFileEvidenceDisclosure,
    checkpointAttributionDescription,
    sessionAttributedFileAccessibilityQualification,
} from '@/components/workspaces/scm/changes/ChangedFileEvidenceDisclosure';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import {
    filterPresentableSessionAttributedFiles,
    resolveChangedFilesEmptyStateTranslationKey,
    type SessionAttributedFile,
    type ChangedFilesViewMode,
} from '@/scm/scmAttribution';
import type { ScmFileStatus } from '@/scm/scmStatusFiles';
import { t } from '@/text';
import { ChangedFilesSectionHeader } from '@/components/workspaces/scm/review/ChangedFilesSectionHeader';
import { ScmChangeRow, resolveScmChangeStatsColumnWidth } from '@/components/workspaces/scm/changes/ScmChangeRow';
import { filterDirectoryLikeScmFileStatuses } from '@/scm/isDirectoryLikeScmFileStatus';
import type { RepositoryCheckpointTurnMetadata } from '@happier-dev/protocol/sessions/changes/types';

const EMPTY_ATTRIBUTED_FILES: SessionAttributedFile[] = Object.freeze([]) as unknown as SessionAttributedFile[];

type ChangedFilesListProps = {
    theme: any;
    changedFilesViewMode: ChangedFilesViewMode;
    allRepositoryChangedFiles: ScmFileStatus[];
    turnAttributedFiles?: SessionAttributedFile[];
    turnAgentReportedFiles?: SessionAttributedFile[];
    turnCheckpointFiles?: SessionAttributedFile[];
    turnCheckpointMetadata?: RepositoryCheckpointTurnMetadata | null;
    turnRepositoryOnlyFiles?: ScmFileStatus[];
    sessionAttributedFiles: SessionAttributedFile[];
    repositoryOnlyFiles: ScmFileStatus[];
    onFilePress: (file: ScmFileStatus) => void;
    onFilePressPinned?: (file: ScmFileStatus) => void;
    onToggleSelectionForFile?: (file: ScmFileStatus) => void;
    renderFileActions?: (file: ScmFileStatus) => React.ReactNode;
    renderFileTrailingActions?: (file: ScmFileStatus) => React.ReactNode;
    rowDensity?: 'comfortable' | 'compact';
    showSectionHeader?: boolean;
};

type ChangedFileItemRowProps = Readonly<{
    theme: any;
    file: ScmFileStatus;
    accessibilityQualification?: string | null;
    density: 'comfortable' | 'compact';
    statsColumnWidth: number;
    showDivider: boolean;
    onFilePress: (file: ScmFileStatus) => void;
    onFilePressPinned?: (file: ScmFileStatus) => void;
    onToggleSelectionForFile?: (file: ScmFileStatus) => void;
    renderFileActions?: (file: ScmFileStatus) => React.ReactNode;
    renderFileTrailingActions?: (file: ScmFileStatus) => React.ReactNode;
}>;

const ChangedFileItemRow = React.memo(function ChangedFileItemRow({
    theme,
    file,
    accessibilityQualification,
    density,
    statsColumnWidth,
    showDivider,
    onFilePress,
    onFilePressPinned,
    onToggleSelectionForFile,
    renderFileActions,
    renderFileTrailingActions,
}: ChangedFileItemRowProps) {
    const handlePress = React.useCallback(() => onFilePress(file), [file, onFilePress]);
    const handlePressPinned = React.useMemo(
        () => (onFilePressPinned ? () => onFilePressPinned(file) : undefined),
        [file, onFilePressPinned],
    );
    const handleToggleSelection = React.useMemo(
        () => (onToggleSelectionForFile ? () => onToggleSelectionForFile(file) : undefined),
        [file, onToggleSelectionForFile],
    );
    return (
        <ScmChangeRow
            theme={theme}
            file={file}
            accessibilityQualification={accessibilityQualification ?? undefined}
            density={density}
            leadingElement={renderFileActions ? renderFileActions(file) : null}
            trailingElement={renderFileTrailingActions ? renderFileTrailingActions(file) : null}
            onPress={handlePress}
            onPressPinned={handlePressPinned}
            onToggleSelection={handleToggleSelection}
            statsColumnWidth={statsColumnWidth}
            showDivider={showDivider}
        />
    );
});

export const ChangedFilesList = React.memo(function ChangedFilesList({
    theme,
    changedFilesViewMode,
    allRepositoryChangedFiles,
    turnAttributedFiles = EMPTY_ATTRIBUTED_FILES,
    turnAgentReportedFiles = EMPTY_ATTRIBUTED_FILES,
    turnCheckpointFiles = EMPTY_ATTRIBUTED_FILES,
    turnCheckpointMetadata = null,
    sessionAttributedFiles,
    onFilePress,
    onFilePressPinned,
    onToggleSelectionForFile,
    renderFileActions,
    renderFileTrailingActions,
    rowDensity = 'comfortable',
    showSectionHeader = true,
}: ChangedFilesListProps) {
    const activeAttributedSource = changedFilesViewMode === 'turn'
        ? turnAttributedFiles
        : changedFilesViewMode === 'turn_agent_reported'
            ? turnAgentReportedFiles
            : changedFilesViewMode === 'turn_checkpoint'
                ? turnCheckpointFiles
                : changedFilesViewMode === 'repository'
                    ? null
                    : sessionAttributedFiles;

    const repositoryChangedFiles = React.useMemo(() => {
        if (changedFilesViewMode !== 'repository') return null;
        return filterDirectoryLikeScmFileStatuses(allRepositoryChangedFiles);
    }, [allRepositoryChangedFiles, changedFilesViewMode]);

    const activeAttributedFiles = React.useMemo(() => {
        if (activeAttributedSource === null) return null;
        return filterPresentableSessionAttributedFiles(activeAttributedSource);
    }, [activeAttributedSource]);

    const statsColumnWidth = React.useMemo(() => {
        if (repositoryChangedFiles !== null) {
            return resolveScmChangeStatsColumnWidth(repositoryChangedFiles);
        }
        return resolveScmChangeStatsColumnWidth(
            (activeAttributedFiles ?? EMPTY_ATTRIBUTED_FILES).map((entry) => entry.file),
        );
    }, [activeAttributedFiles, repositoryChangedFiles]);

    if (changedFilesViewMode === 'repository') {
        const files = repositoryChangedFiles!;
        return (
            <>
                {showSectionHeader ? (
                    <ChangedFilesSectionHeader theme={theme} color={theme.colors.text.secondary}>
                        {t('files.repositoryChangedFiles', { count: files.length })}
                    </ChangedFilesSectionHeader>
                ) : null}
                {files.map((file, index) => (
                    <ChangedFileItemRow
                        key={`repo-all-${file.fullPath}-${index}`}
                        theme={theme}
                        file={file}
                        density={rowDensity}
                        renderFileActions={renderFileActions}
                        renderFileTrailingActions={renderFileTrailingActions}
                        onFilePress={onFilePress}
                        onFilePressPinned={onFilePressPinned}
                        onToggleSelectionForFile={onToggleSelectionForFile}
                        statsColumnWidth={statsColumnWidth}
                        showDivider={index < files.length - 1}
                    />
                ))}
            </>
        );
    }

    const filteredEntries = activeAttributedFiles ?? EMPTY_ATTRIBUTED_FILES;

    if (changedFilesViewMode === 'turn') {
        return (
            <>
                {showSectionHeader ? (
                    <View
                        style={{
                            backgroundColor: theme.colors.surface.inset,
                            paddingHorizontal: theme.space.s16,
                            paddingVertical: theme.space.s12,
                            borderBottomWidth: Platform.select({ ios: 0.33, default: 1 }),
                            borderBottomColor: theme.colors.border.default,
                        }}
                    >
                        <Text
                            style={{
                                ...Typography.variant('label', 'semiBold'),
                                color: theme.colors.text.primary,
                            }}
                        >
                            {t('files.latestTurnChanges', { count: filteredEntries.length })}
                        </Text>
                        <Text
                            style={{
                                marginTop: theme.space.s4,
                                ...Typography.variant('meta'),
                                color: theme.colors.text.secondary,
                            }}
                        >
                            {checkpointAttributionDescription(turnCheckpointMetadata) ?? t('files.latestTurnDescription')}
                        </Text>
                    </View>
                ) : null}

                {filteredEntries.length === 0 ? (
                    <View style={{ paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s12 }}>
                        <Text style={{ color: theme.colors.text.secondary, ...Typography.variant('meta') }}>
                            {t(resolveChangedFilesEmptyStateTranslationKey(changedFilesViewMode))}
                        </Text>
                    </View>
                ) : (
                    filteredEntries.map((entry, index) => (
                        <View key={`turn-${entry.file.fullPath}-${index}`}>
                            <ChangedFileItemRow
                                theme={theme}
                                file={entry.file}
                                accessibilityQualification={sessionAttributedFileAccessibilityQualification(entry)}
                                density={rowDensity}
                                renderFileActions={renderFileActions}
                                renderFileTrailingActions={renderFileTrailingActions}
                                onFilePress={onFilePress}
                                onFilePressPinned={onFilePressPinned}
                                onToggleSelectionForFile={onToggleSelectionForFile}
                                statsColumnWidth={statsColumnWidth}
                                showDivider={index < filteredEntries.length - 1}
                            />
                            <ChangedFileEvidenceDisclosure entry={entry} />
                        </View>
                    ))
                )}

            </>
        );
    }

    if (changedFilesViewMode === 'turn_agent_reported' || changedFilesViewMode === 'turn_checkpoint') {
        const isCheckpointMode = changedFilesViewMode === 'turn_checkpoint';
        const checkpointUnavailable = isCheckpointMode && turnCheckpointMetadata?.contentConfidence === 'unavailable';
        return (
            <>
                {showSectionHeader ? (
                    <View
                        style={{
                            backgroundColor: theme.colors.surface.inset,
                            paddingHorizontal: theme.space.s16,
                            paddingVertical: theme.space.s12,
                            borderBottomWidth: Platform.select({ ios: 0.33, default: 1 }),
                            borderBottomColor: theme.colors.border.default,
                        }}
                    >
                        <Text
                            style={{
                                ...Typography.variant('label', 'semiBold'),
                                color: theme.colors.text.primary,
                            }}
                        >
                            {isCheckpointMode
                                ? t('files.checkpointTurnChanges', { count: filteredEntries.length })
                                : t('files.agentReportedTurnChanges', { count: filteredEntries.length })}
                        </Text>
                        <Text
                            style={{
                                marginTop: theme.space.s4,
                                ...Typography.variant('meta'),
                                color: theme.colors.text.secondary,
                            }}
                        >
                            {isCheckpointMode
                                ? checkpointAttributionDescription(turnCheckpointMetadata)
                                : t('files.agentReportedTurnDescription')}
                        </Text>
                    </View>
                ) : null}

                {filteredEntries.length === 0 && !checkpointUnavailable ? (
                    <View style={{ paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s12 }}>
                        <Text style={{ color: theme.colors.text.secondary, ...Typography.variant('meta') }}>
                            {t(resolveChangedFilesEmptyStateTranslationKey(changedFilesViewMode))}
                        </Text>
                    </View>
                ) : filteredEntries.length > 0 ? (
                    filteredEntries.map((entry, index) => (
                        <View key={`${isCheckpointMode ? 'turn-checkpoint' : 'turn-agent'}-${entry.file.fullPath}-${index}`}>
                            <ChangedFileItemRow
                                theme={theme}
                                file={entry.file}
                                accessibilityQualification={sessionAttributedFileAccessibilityQualification(entry)}
                                density={rowDensity}
                                renderFileActions={renderFileActions}
                                renderFileTrailingActions={renderFileTrailingActions}
                                onFilePress={onFilePress}
                                onFilePressPinned={onFilePressPinned}
                                onToggleSelectionForFile={onToggleSelectionForFile}
                                statsColumnWidth={statsColumnWidth}
                                showDivider={index < filteredEntries.length - 1}
                            />
                            <ChangedFileEvidenceDisclosure entry={entry} />
                        </View>
                    ))
                ) : null}
            </>
        );
    }

    return (
        <>
            {showSectionHeader ? (
                <View
                    style={{
                        backgroundColor: theme.colors.surface.inset,
                        paddingHorizontal: theme.space.s16,
                        paddingVertical: theme.space.s12,
                        borderBottomWidth: Platform.select({ ios: 0.33, default: 1 }),
                        borderBottomColor: theme.colors.border.default,
                    }}
                >
                    <Text
                        style={{
                            ...Typography.variant('label', 'semiBold'),
                            color: theme.colors.text.primary,
                        }}
                    >
                        {t('files.sessionAttributedChanges', { count: sessionAttributedFiles.length })}
                    </Text>
                </View>
            ) : null}

            {filteredEntries.length === 0 ? (
                <View style={{ paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s12 }}>
                    <Text style={{ color: theme.colors.text.secondary, ...Typography.variant('meta') }}>
                        {t('files.noSessionAttributedChanges')}
                    </Text>
                </View>
            ) : (
                filteredEntries.map((entry, index) => (
                    <View key={`session-${entry.file.fullPath}-${index}`}>
                        <ChangedFileItemRow
                            theme={theme}
                            file={entry.file}
                            accessibilityQualification={sessionAttributedFileAccessibilityQualification(entry)}
                            density={rowDensity}
                            renderFileActions={renderFileActions}
                            renderFileTrailingActions={renderFileTrailingActions}
                            onFilePress={onFilePress}
                            onFilePressPinned={onFilePressPinned}
                            onToggleSelectionForFile={onToggleSelectionForFile}
                            statsColumnWidth={statsColumnWidth}
                            showDivider={index < filteredEntries.length - 1}
                        />
                        <ChangedFileEvidenceDisclosure entry={entry} />
                    </View>
                ))
            )}
        </>
    );
});

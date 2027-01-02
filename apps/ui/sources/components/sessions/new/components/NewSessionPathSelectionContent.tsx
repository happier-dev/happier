import * as React from 'react';
import { View, type ViewStyle } from 'react-native';

import { projectProjectListV1 } from '@happier-dev/protocol/projects/projectListProjectionV1';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { buildProjectGroupDisplayIndex, createProjectGroupIdentityKeyResolver } from '@/sync/domains/workspaces/projectGroupDisplay';
import { useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';
import { resolvePopoverSelectionListHeightBehavior } from '@/components/ui/selectionList/resolvePopoverSelectionListHeightBehavior';
import type { useMachineOwnIsolationStatus } from '@/hooks/machine/useMachineOwnIsolationStatus';
import { t } from '@/text';
import { readStartableRequesterDirectories } from '@/utils/sessions/machineDefaultDirectory';
import { machineMetadataPlatformToTarget } from '@/utils/path/machinePlatform';
import {
    normalizeDirectoryFavoritePaths,
    resolveDirectoryFavoriteComparisonKey,
    toggleHomeAwareDirectoryFavorite,
} from '@/utils/sessions/favoriteDirectoriesToggle';

import { PathSelectionList } from './PathSelectionList';
import type { PathSelectionInitialSuggestionMode } from './createPathSelectionInputBehavior';

export type NewSessionPathSelectionContentProps = Readonly<{
    machineHomeDir: string;
    selectedPath: string;
    /**
     * Popover callers use history-first so opening the path chip shows saved
     * locations before machine folder suggestions. Dedicated picker surfaces
     * omit this to preserve direct browse-from-selected-path behavior.
     */
    initialSuggestionMode?: PathSelectionInitialSuggestionMode;
    onChangeSelectedPath: (path: string) => void;
    onChangeDraftSelectedPath?: (path: string) => void;
    onSubmitSelectedPath?: (path: string) => void;
    onBeforeBrowseMachinePath?: () => void | Promise<void>;
    submitBehavior?: 'showRow' | 'confirm';
    commitDraftOnBlur?: boolean;
    recentPaths: ReadonlyArray<string>;
    favoriteDirectories: ReadonlyArray<string>;
    onChangeFavoriteDirectories: (dirs: string[]) => void;
    focusInputOnSelect?: boolean;
    machineBrowse?: Readonly<{
        enabled: boolean;
        machineId: string | null;
        serverId?: string | null;
        title?: string;
    }>;
    requesterIsolation?: Pick<ReturnType<typeof useMachineOwnIsolationStatus>, 'status' | 'loading' | 'launchPreparable'>;
    machinePlatform?: string | null;
    maxHeight?: number;
    /** Offers "No folder" first (the composer's picker); see `PathSelectionList`. */
    noFolderOption?: React.ComponentProps<typeof PathSelectionList>['noFolderOption'];
    /** Choices listed first (a seeded draft's saved projects); see `PathSelectionList`. */
    leadingSections?: React.ComponentProps<typeof PathSelectionList>['leadingSections'];
}>;

export function NewSessionPathSelectionContent(props: NewSessionPathSelectionContentProps) {
    const maxWidthStyle = useLayoutMaxWidthStyle();
    const machineId = props.machineBrowse?.enabled ? props.machineBrowse.machineId : null;
    const directories = readStartableRequesterDirectories(props.requesterIsolation?.status);
    const machineHomeDir = directories?.home ?? props.machineHomeDir;
    const canBrowse = !props.requesterIsolation?.loading && !props.requesterIsolation?.launchPreparable;
    const [optimisticFavoriteDirectories, setOptimisticFavoriteDirectories] = React.useState<ReadonlyArray<string>>(
        props.favoriteDirectories,
    );
    React.useEffect(() => {
        setOptimisticFavoriteDirectories((current) => {
            const next = props.favoriteDirectories;
            if (current.length === next.length && current.every((entry, index) => entry === next[index])) {
                return current;
            }
            return next;
        });
    }, [props.favoriteDirectories]);

    const visibleFavoriteDirectories = React.useMemo(
        () => normalizeDirectoryFavoritePaths(optimisticFavoriteDirectories, machineHomeDir),
        [optimisticFavoriteDirectories, machineHomeDir],
    );
    const favoriteKeys = React.useMemo(() => new Set(
        visibleFavoriteDirectories.map((path) =>
            resolveDirectoryFavoriteComparisonKey(path, machineHomeDir)
        ),
    ), [visibleFavoriteDirectories, machineHomeDir]);
    const recentEntries = React.useMemo(() => {
        const seenRecentKeys = new Set<string>();
        return props.recentPaths
            .filter((path) => typeof path === 'string' && path.trim().length > 0)
            .filter((path) => {
                const key = resolveDirectoryFavoriteComparisonKey(path, machineHomeDir);
                if (favoriteKeys.has(key)) return false;
                if (seenRecentKeys.has(key)) return false;
                seenRecentKeys.add(key);
                return true;
            })
            .map((path, index) => ({ path, lastUsedAt: index }));
    }, [favoriteKeys, machineHomeDir, props.recentPaths]);

    const machineServerId = props.machineBrowse?.serverId;
    const projectRows = useProjectAccountRows();
    // The Projects the person added on this Machine: a new one has no Session yet, so it isn't a recent folder.
    const projects = React.useMemo(() => {
        if (!machineId || !projectRows) return [];
        const { workspaceRefs, organizations } = projectRows;
        const { items } = projectProjectListV1({
            serverId: machineServerId ?? projectRows.scope.serverId, machineId, listing: 'listed',
            workspaceRefs, organizations, normalizeServerId: resolveServerProfileScopeIdForIdentifier,
        });
        if (items.length === 0) return [];
        const resolveProjectKey = createProjectGroupIdentityKeyResolver();
        const displays = buildProjectGroupDisplayIndex(workspaceRefs, organizations, undefined, resolveProjectKey);
        return items.map(({ project, rootPath }) => ({
            path: rootPath, label: displays.get(resolveProjectKey(project))?.title ?? undefined,
        }));
    }, [machineId, machineServerId, projectRows]);

    const handleToggleFavorite = React.useCallback((path: string) => {
        const next = toggleHomeAwareDirectoryFavorite(
            optimisticFavoriteDirectories,
            path,
            machineHomeDir,
        );
        setOptimisticFavoriteDirectories(next);
        props.onChangeFavoriteDirectories([...next]);
    }, [optimisticFavoriteDirectories, machineHomeDir, props.onChangeFavoriteDirectories]);

    const commitPath = (path: string) => {
        props.onChangeDraftSelectedPath?.(path);
        props.onChangeSelectedPath(path);
        props.onSubmitSelectedPath?.(path);
    };
    const leadingSections: NewSessionPathSelectionContentProps['leadingSections'] = directories
        ? [{
            kind: 'static',
            id: 'startable-member-folders',
            title: t('newSession.pathPicker.suggestedTitle'),
            options: [
                { id: 'member-folder:home', label: t('workspacePresentation.homeFolder'), onSelect: () => commitPath(directories.home) },
                { id: 'member-folder:workspace', label: t('workspacePresentation.memberWorkspace'), onSelect: () => commitPath(directories.workspace) },
            ],
        }, ...(props.leadingSections ?? [])]
        : props.leadingSections;

    return (
        <View style={[styles.contentWrapper, maxWidthStyle]}>
            <PathSelectionList
                initialValue={props.selectedPath}
                initialSuggestionMode={props.initialSuggestionMode}
                machineHomeDir={machineHomeDir}
                favorites={visibleFavoriteDirectories.map((path) => ({ path }))}
                recents={recentEntries}
                projects={projects}
                machineId={canBrowse ? machineId : null}
                serverId={props.machineBrowse?.serverId ?? null}
                machinePlatform={machineMetadataPlatformToTarget(props.machinePlatform)}
                onCommit={commitPath}
                onChangeDraftPath={props.onChangeDraftSelectedPath}
                onRequestClose={() => {}}
                onBeforeBrowseMachinePath={props.onBeforeBrowseMachinePath}
                isFavorite={(path) => favoriteKeys.has(resolveDirectoryFavoriteComparisonKey(path, machineHomeDir))}
                onToggleFavorite={handleToggleFavorite}
                maxHeight={props.maxHeight}
                noFolderOption={props.noFolderOption}
                leadingSections={leadingSections}
                heightBehavior={
                    props.maxHeight === undefined
                        ? undefined
                        : resolvePopoverSelectionListHeightBehavior('stabilizedContentHeight')
                }
            />
        </View>
    );
}

const styles = {
    contentWrapper: {
        width: '100%' as const,
        alignSelf: 'center' as const,
    } satisfies ViewStyle,
};

import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { PopoverScope } from '@/components/ui/popover';
import { CollectionShellColumnScope, CollectionSkeletonRows } from '@/components/ui/lists/collection/CollectionList';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';

import type { BuiltinAppShellColumnId } from '@/components/appShell/destinations/compactAppDestinationCatalog';

import { MainView } from '../MainView';
import type { AppShellColumn as AppShellColumnModel } from './appRailModel';

const LazyPluginAppPageColumn = retryableLazy(async () => ({
    default: (await import('@/components/appShell/plugins/PluginAppPageColumn')).PluginAppPageColumn,
}));
const LazyProjectsColumn = retryableLazy(async () => ({
    default: (await import('@/components/projects/ProjectsColumn')).ProjectsColumn,
}));
const LazyReviewsListHost = retryableLazy<NonNullable<React.ComponentProps<typeof import('@/components/reviews/ReviewsListHost')['ReviewsListHost']>>>(async () => ({
    default: (await import('@/components/reviews/ReviewsListHost')).ReviewsListHost,
}));
const LazyDiscussionsColumn = retryableLazy(async () => ({
    default: (await import('@/components/discussions/DiscussionsColumn')).DiscussionsColumn,
}));
const LazyWorkflowsColumn = retryableLazy(async () => ({
    default: (await import('@/components/workflows/column/WorkflowsColumn')).WorkflowsColumn,
}));
const LazyBoardsColumn = retryableLazy(async () => ({
    default: (await import('@/components/boards/BoardsColumn')).BoardsColumn,
}));
const LazyPluginsNavigationColumn = retryableLazy(async () => ({
    default: (await import('@/components/settings/plugins/PluginsNavigationColumn')).PluginsNavigationColumn,
}));
const LazySettingsSidebar = retryableLazy(async () => ({
    default: (await import('@/components/settings/shell/SettingsSidebar')).SettingsSidebar,
}));
const LazyMachinesColumn = retryableLazy(async () => ({
    default: (await import('@/components/machines/collection/MachinesColumn')).MachinesColumn,
}));
const LazyServicesColumn = retryableLazy(async () => ({
    default: (await import('@/components/projects/deployments/ServicesColumn')).ServicesColumn,
}));

/**
 * The column beside the page, owned by the open destination (lab `xrail-R1*`): the grouped session
 * list for Sessions, the Discussions you can read for Discussions, the projects for Projects, what needs you, runs and your library for Workflows,
 * Installed/Browse and the installed plugins for Plugins, and the settings
 * navigation for Settings (a Home's console stands its own sidebar beside it, inside the page), and the
 * machine list for the Machines page's rail door, and the Projects with their Environments for Services. Only
 * the open destination's column is mounted, so a closed one keeps no subscriptions.
 */
export const AppShellColumn = React.memo(function AppShellColumn(props: Readonly<{
    column: AppShellColumnModel;
    /** Laid over another destination's page by a peek, rather than standing beside its own page. */
    peeked?: boolean;
}>) {
    const styles = stylesheet;
    const popoverBoundaryRef = React.useRef<View>(null);
    const { column } = props;
    if (column.kind === 'none') return null;
    const Column = column.kind === 'builtin' ? BUILTIN_COLUMNS[column.id] : null;
    const id = column.kind === 'builtin' ? column.id : column.destinationId;
    return (
        <View testID={`app-shell-column:${id}`} ref={popoverBoundaryRef} style={styles.column}>
            <PopoverScope boundaryRef={popoverBoundaryRef}>
                {/* Every list standing here is the column on the shell's plane: no ground of its own (A4), one row edge. */}
                <CollectionShellColumnScope>
                    {/* A demand-loaded column holds its place with loading rows until its module arrives, never a blank column. */}
                    <React.Suspense fallback={COLUMN_LOADING}>
                        {Column ? <Column /> : null}
                        {column.kind === 'plugin' ? <LazyPluginAppPageColumn destinationId={column.destinationId} peeked={props.peeked === true} /> : null}
                    </React.Suspense>
                </CollectionShellColumnScope>
            </PopoverScope>
        </View>
    );
});

const COLUMN_LOADING = <CollectionSkeletonRows count={6} testID="app-shell-column-loading" />;

/** Sessions: the column's own entries (Browse external sessions, plugin session views) and the list. */
const SessionsColumn = React.memo(function SessionsColumn() {
    return <MainView variant="sidebar" />;
});

function ReviewsColumn() {
    return <LazyReviewsListHost surface="column" />;
}

/** The only built-in column table: a column id the catalog knows without an entry here is a type error. */
const BUILTIN_COLUMNS = {
    sessions: SessionsColumn,
    discussions: LazyDiscussionsColumn,
    projects: LazyProjectsColumn,
    workflows: LazyWorkflowsColumn,
    boards: LazyBoardsColumn,
    plugins: LazyPluginsNavigationColumn,
    settings: LazySettingsSidebar,
    machines: LazyMachinesColumn,
    services: LazyServicesColumn,
    reviews: ReviewsColumn,
} satisfies Record<BuiltinAppShellColumnId, React.ComponentType>;

const stylesheet = StyleSheet.create(() => ({
    column: {
        flex: 1,
        minHeight: 0,
        overflow: 'visible',
    },
}));

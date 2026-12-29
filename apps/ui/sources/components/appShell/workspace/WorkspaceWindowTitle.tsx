import * as React from 'react';
import { Platform } from 'react-native';

import { useDestinationInstanceTitles } from '../destinations/compactAppDestinationCatalog';
import { setDesktopWindowTitle } from '@/utils/platform/desktopWindowBridge';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { t } from '@/text';
import { useOptionalWorkspaceNavigation, useWorkspacePresentationVisibility } from './WorkspaceNavigationContext';
import { selectWorkspaceVisibleGroup } from './workspaceState';

const DEFAULT_WINDOW_TITLE = 'Happier';

function publishWindowTitle(title: string): void {
    if (typeof document !== 'undefined') document.title = title;
    fireAndForget(setDesktopWindowTitle(title), { tag: 'Workspace.windowTitle' });
}

/** Browser and desktop window titles follow the same focused destination. */
export function useWorkspaceFocusedDestinationTitle(): string | null {
    const workspace = useOptionalWorkspaceNavigation();
    const presentation = useWorkspacePresentationVisibility(workspace?.desktopPresentation);
    const state = workspace?.active ? workspace.state : undefined;
    const group = state?.groups[state.focusedGroupId];
    const tab = state && group ? state.tabs[selectWorkspaceVisibleGroup(state, group, presentation).activeTabId] : undefined;
    const saved = tab ? workspace?.state.fallbackTitlesByTabId[tab.id] : undefined;
    const entries = React.useMemo(() => tab ? [{ key: tab.id, ref: tab.target, fallbackTitle: saved }] : [], [tab, saved]);
    const titles = useDestinationInstanceTitles(workspace?.catalog ?? [], entries);
    return tab ? titles.get(tab.id) ?? t('common.loading') : null;
}

/** Expo disables automatic document titles; the workspace owns this one platform projection. */
export function WorkspaceWindowTitle(): null {
    const focusedTitle = useWorkspaceFocusedDestinationTitle();
    const title = focusedTitle ?? DEFAULT_WINDOW_TITLE;
    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        publishWindowTitle(title);
    }, [title]);
    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        return () => publishWindowTitle(DEFAULT_WINDOW_TITLE);
    }, []);
    return null;
}

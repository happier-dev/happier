import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { hrefForDestinationRef, readDestinationSessionAddress, useDestinationInstanceTitles, useDestinationInstanceTitleSources, type CompactAppDestination, type DestinationInstanceTitleEntry } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { DETAILS_TAB_STRIP_METRICS as M } from '@/components/appShell/panes/details/header/detailsTabHeaderMetrics';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { ChromeGlyph } from '@/components/ui/icons/chromeGlyphInk';
import { DocumentTabStrip, DOCUMENT_BAR_GLYPH_TAB_MIN_WIDTH_PX, DOCUMENT_BAR_TAB_MIN_WIDTH_PX, DOCUMENT_TAB_BAR_METRICS as B, type DocumentTabItem } from '@/components/ui/navigation/DocumentTabStrip';
import type { PopoverAnchor } from '@/components/ui/popover';
import { resolvePointerMenuAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { useKeyboardShortcutLabels } from '@/keyboard/shortcutLabels';
import { t } from '@/text';
import { toTestIdSafeValue } from '@/utils/ui/toTestIdSafeValue';
import { useWorkspacePresentationVisibility, type WorkspaceNavigationContextValue } from '../WorkspaceNavigationContext';
import { selectWorkspaceVisibleGroup, type WorkspaceGroup } from '../workspaceState';
import { selectWorkspaceTabsToClose } from '../workspaceActions';
import { executeWorkspaceUiAction } from '../workspaceActionRuntime';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useWorkspaceRefs, useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { useEntityDragDropRuntime } from '@/components/ui/treeDragDrop/entityDragDropHooks';
import { useEntityDropDomBinding } from '@/components/ui/treeDragDrop/useEntityDragDomBinding';
import { useDragSessionWindowBounds } from '@/components/ui/treeDragDrop/registry/useDragSessionWindowBounds';
import { executeWorkspaceEntityDrop, resolveWorkspaceEntityDrop, WORKSPACE_ENTITY_KINDS } from '../workspaceEntityDrop';
import type { DocumentTabEntityDragDrop } from '@/components/ui/navigation/DocumentTabStrip';
import { useDestinationInstanceTabPresentations } from './useDestinationInstanceTabPresentations';
import { splitCanvasEntityTargetId } from '@/components/appShell/splitCanvas/hooks/useSplitCanvasDnD';
import { presentPaneDropAdmission } from '@/components/appShell/splitCanvas/presentation/paneDropPresentation';
import { usePaneDropStripCue } from '@/components/appShell/splitCanvas/presentation/usePaneDropStripCue';
import { createWorkspaceDropScene } from '../workspaceDropScene';
import { useWorkspaceOpenActions } from '../useWorkspaceOpenActions';

type WorkspaceDocumentTab = DocumentTabItem & Readonly<{
    icon: IconName;
}>;
type MenuState = Readonly<{ tabId: string; anchor: PopoverAnchor | undefined }>;
const EMPTY_TITLE_ENTRIES: readonly DestinationInstanceTitleEntry[] = [];

/**
 * One pane's tabs, wherever the pane's tabs live: in the window's top strip over a top-row pane
 * (`bar`), or in the pane's own strip below the top row (`strip`). Both are the same tabs and menu;
 * only the height and the surface they sit on differ (workspace lab T/S). Every tab stays in the
 * strip, which scrolls sideways; one trailing menu lists them all with the recently closed ones. A pane too
 * narrow for one whole tab shows its open tab alone; New tab then joins that menu.
 */
const EMPTY_MOUNTED_TAB_KEYS: ReadonlySet<string> = new Set();
const WORKSPACE_TAB_TEST_IDS = Object.freeze({
    tab: (key: string) => `workspace-tab-${key}`,
    tabClose: (key: string) => `workspace-tab-close-${key}`,
});

export const WorkspaceGroupTabs = React.memo(function WorkspaceGroupTabs(props: Readonly<{
    workspace: WorkspaceNavigationContextValue;
    group: WorkspaceGroup;
    catalog: readonly CompactAppDestination[];
    focused: boolean;
    placement: 'bar' | 'strip';
    /** The room the caller already knows when the row first stands, so its tab and controls fit in the first frame. */
    initialWidthPx?: number;
    /**
     * A control the caller adds at the trailing end (the bar's split button). It gives way in a pane too narrow for
     * it beside the open tab: every tab's own menu offers Split right.
     */
    trailing?: React.ReactNode;
}>) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const { workspace } = props;
    const presentation = useWorkspacePresentationVisibility(workspace.desktopPresentation);
    const isSessionVisible = useSessionRecordingVisibility();
    const group = React.useMemo(() => {
        const visible = selectWorkspaceVisibleGroup(workspace.state, props.group, presentation);
        const tabIds = visible.tabIds.filter(id => {
            const target = workspace.state.tabs[id]?.target;
            const session = target ? readDestinationSessionAddress(target) : null;
            return !session || isSessionVisible(session);
        });
        return tabIds.length === visible.tabIds.length ? visible : { ...visible, tabIds };
    }, [presentation, props.group, workspace.state, isSessionVisible]);
    // The controls after the tabs: + New tab, All tabs and the caller's own.
    const actionSize = props.placement === 'bar' ? BAR_ACTION_SIZE_PX : M.actionSizePx;
    const controlCount = props.trailing ? 3 : 2;
    const pinnedCount = group.tabIds.filter(id => id !== group.activeTabId && workspace.state.tabs[id]?.pinned).length;
    const rowWidth = React.useRef(props.initialWidthPx ?? 0);
    const [openTabOnlyWidthPx, setOpenTabOnlyWidthPx] = React.useState<number | undefined>(undefined);
    const [actionsFolded, setActionsFolded] = React.useState(false);
    const fitRow = React.useCallback(() => {
        // A hidden strip measures nothing; it keeps the layout it was last shown with.
        if (rowWidth.current <= 0) return;
        const fit = resolveNarrowRowFit({ widthPx: rowWidth.current, actionSizePx: actionSize, controlCount, pinnedCount });
        setOpenTabOnlyWidthPx(fit.openTabOnlyWidthPx);
        setActionsFolded(fit.actionsFolded);
    }, [actionSize, controlCount, pinnedCount]);
    React.useLayoutEffect(fitRow, [fitRow]);
    const recentlyClosed = React.useMemo(() => workspace.state.recentlyClosed.filter(entry => {
        const session = readDestinationSessionAddress(entry.tab.target);
        return !session || isSessionVisible(session);
    }), [workspace.state.recentlyClosed, isSessionVisible]);
    const scope = useActiveServerAccountScope();
    const workspaceRefs = useWorkspaceRefs();
    const runtime = useEntityDragDropRuntime();
    const safeGroup = toTestIdSafeValue(group.id);
    const shortcutLabels = useKeyboardShortcutLabels();
    const [menu, setMenu] = React.useState<MenuState | null>(null);
    const [overflowOpen, setOverflowOpen] = React.useState(false);
    const tabHeightPx = props.placement === 'bar' ? B.tabHeightPx : M.tabHeightPx;

    const titleEntries = React.useMemo(() => group.tabIds.flatMap((id) => {
        const tab = workspace.state.tabs[id];
        return tab ? [{ key: id, ref: tab.target, fallbackTitle: workspace.state.fallbackTitlesByTabId[id] }] : [];
    }), [group.tabIds, workspace.state.tabs, workspace.state.fallbackTitlesByTabId]);
    // The live instance title (a session's name, a file, a page); the title saved with the layout
    // stands in only while the instance cannot be named yet.
    const titleResolutionEntries = React.useMemo(() => overflowOpen
        ? [...titleEntries, ...recentlyClosed.map(entry => ({ key: `closed:${entry.tab.id}`, instanceKey: entry.tab.id, ref: entry.tab.target, fallbackTitle: entry.fallbackTitle }))]
        : titleEntries, [overflowOpen, titleEntries, recentlyClosed]);
    // Session content is demanded for the tabs the bar has mounted (its window), not every restored tab; the
    // open All-tabs list names every tab, so it demands them all while it is open.
    const [mountedTabKeys, setMountedTabKeys] = React.useState<ReadonlySet<string>>(EMPTY_MOUNTED_TAB_KEYS);
    const reportMountedTabKeys = React.useCallback((keys: readonly string[]) => {
        setMountedTabKeys(current => current.size === keys.length && keys.every(key => current.has(key)) ? current : new Set(keys));
    }, []);
    const titleSources = useDestinationInstanceTitleSources(props.catalog, titleResolutionEntries, overflowOpen ? null : mountedTabKeys);
    const liveTitles = useDestinationInstanceTitles(props.catalog, overflowOpen ? titleResolutionEntries : EMPTY_TITLE_ENTRIES);
    const hasRecentlyClosed = recentlyClosed.length > 0;
    const [previousTabs] = React.useState<{ current: ReadonlyMap<string, WorkspaceDocumentTab> }>(() => ({ current: new Map() }));
    const tabs = React.useMemo(() => {
        const byId = new Map<string, WorkspaceDocumentTab>();
        for (const id of group.tabIds) {
            const tab = workspace.state.tabs[id];
            if (!tab) continue;
            const previous = previousTabs.current.get(id);
            const titleSource = titleSources.get(id);
            const href = titleSource?.href ?? null;
            const icon = titleSource?.icon ?? 'file';
            const next: WorkspaceDocumentTab = {
                key: tab.id,
                closeShortcutCommandId: props.focused ? 'workspace.tab.close' : undefined,
                title: previous && previous.titleSource === titleSource ? previous.title : titleSource?.getSnapshot() ?? t(href ? 'common.loading' : 'common.unavailable'),
                titleSource,
                isPinned: tab.pinned, isPreview: tab.preview, canPin: !tab.pinned,
                icon,
            };
            byId.set(id, previous
                && previous.title === next.title
                && previous.titleSource === next.titleSource
                && previous.isPinned === next.isPinned
                && previous.isPreview === next.isPreview
                && previous.canPin === next.canPin
                && previous.closeShortcutCommandId === next.closeShortcutCommandId
                && previous.icon === next.icon ? previous : next);
        }
        // Reconcile the lightweight projection so another tab's publication leaves this tab unchanged.
        previousTabs.current = byId;
        return byId;
    }, [props.focused, group.tabIds, titleSources, workspace.state.tabs]);

    const stripTabs = React.useMemo(() => group.tabIds.flatMap((id) => tabs.get(id) ?? []), [group.tabIds, tabs]);
    const livePresentations = useDestinationInstanceTabPresentations(titleEntries);
    const renderLeadingIcon = React.useCallback((tab: WorkspaceDocumentTab, emphasized: boolean) => (
        <ChromeGlyph name={tab.icon} size={M.tabGlyphPx} active={emphasized} />
    ), []);

    const execute = React.useCallback((request: Parameters<typeof executeWorkspaceUiAction>[0]) => {
        fireAndForget(executeWorkspaceUiAction(request, href => {
            const navigation = workspace.navigationForTab(group.activeTabId);
            (navigation.pushRetainingCurrent ?? navigation.push)(href);
        }), { tag: 'Workspace.tabs' });
    }, [group.activeTabId, workspace]);
    // A tab's own menu offers every bulk close around it; the pane's tab list ends with Close others / Close all.
    const closeItems = React.useCallback((tabId: string, prefix: 'workspace-tab-menu' | 'workspace-overflow'): readonly DropdownMenuItem[] => [
        { id: 'closeOthers', actionId: 'workspace.tabs.close_others' as const, title: t('workspaceBar.closeOtherTabs'), testID: `${prefix}-close-others` },
        ...(prefix === 'workspace-tab-menu' ? [
            { id: 'closeLeft', actionId: 'workspace.tabs.close_left' as const, title: t('workspaceBar.closeTabsToLeft'), testID: `${prefix}-close-left` },
            { id: 'closeRight', actionId: 'workspace.tabs.close_right' as const, title: t('workspaceBar.closeTabsToRight'), testID: `${prefix}-close-right` },
        ] : []),
        { id: 'closeAll', actionId: 'workspace.tabs.close_all' as const, title: t('workspaceBar.closeAllTabs'), testID: `${prefix}-close-all`, shortcut: shortcutLabels['workspace.tab.closeAll'] },
    ].filter(item => (selectWorkspaceTabsToClose(workspace.state, item.actionId,
        item.actionId === 'workspace.tabs.close_all' ? { groupId: group.id } : { tabId })?.tabIds.length ?? 0) > 0),
    [group.id, shortcutLabels, workspace.state]);

    const close = React.useCallback((itemId: string, tabId: string) => {
        switch (itemId) {
            case 'closeOthers': execute({ actionId: 'workspace.tabs.close_others', input: { tabId } }); return true;
            case 'closeLeft': execute({ actionId: 'workspace.tabs.close_left', input: { tabId } }); return true;
            case 'closeRight': execute({ actionId: 'workspace.tabs.close_right', input: { tabId } }); return true;
            case 'closeAll': execute({ actionId: 'workspace.tabs.close_all', input: { groupId: group.id } }); return true;
            default: return false;
        }
    }, [execute, group.id]);

    const menuTab = menu && group.tabIds.includes(menu.tabId) ? workspace.state.tabs[menu.tabId] : undefined;
    const openActions = useWorkspaceOpenActions(menuTab ? hrefForDestinationRef(props.catalog, menuTab.target) : null, undefined, { sourceTabId: menuTab?.id });
    const menuItems = React.useMemo((): readonly DropdownMenuItem[] => {
        if (!menuTab) return [];
        const glyph = (name: IconName) => <Icon name={name} size={16} color={theme.colors.text.secondary} />;
        const multiplePanes = Object.keys(workspace.state.groups).length > 1;
        const maximized = workspace.state.maximizedGroupId === group.id;
        return [
            ...openActions.presentationItems,
            menuTab.pinned
                ? { id: 'unpin', testID: 'workspace-tab-menu-unpin', title: t('workspaceBar.unpinTab'), icon: glyph('push-pin-slash') }
                : { id: 'pin', testID: 'workspace-tab-menu-pin', title: t('workspaceBar.pinTab'), icon: glyph('push-pin') },
            { id: 'splitRight', testID: 'workspace-tab-menu-split-right', title: t('workspaceBar.splitRight'), icon: glyph('square-split-horizontal'), shortcut: shortcutLabels['workspace.splitRight'] },
            { id: 'splitDown', testID: 'workspace-tab-menu-split-down', title: t('workspaceBar.splitDown'), icon: glyph('square-split-vertical'), shortcut: shortcutLabels['workspace.splitDown'] },
            ...(multiplePanes ? [{
                id: 'maximize', testID: 'workspace-tab-menu-maximize',
                title: maximized ? t('workspaceBar.restorePane') : t('workspaceBar.maximizePane'),
                icon: glyph('arrows-out'), shortcut: shortcutLabels['workspace.toggleMaximize'],
            }] : []),
            { id: 'close', testID: 'workspace-tab-menu-close', title: t('workspaceBar.closeTab'), icon: glyph('x'), shortcut: shortcutLabels['workspace.tab.close'] },
            ...(hasRecentlyClosed ? [{ id: 'reopen', testID: 'workspace-tab-menu-reopen', title: t('workspaceTabs.reopenTab'), shortcut: shortcutLabels['workspace.tab.reopen'], icon: glyph('clock-counter-clockwise') }] : []),
            ...closeItems(menuTab.id, 'workspace-tab-menu'),
        ];
    }, [closeItems, group.id, hasRecentlyClosed, menuTab, openActions.items, shortcutLabels, theme.colors.text.secondary, workspace.state.groups,
        workspace.state.maximizedGroupId, workspace.state.tabs]);

    const selectMenu = React.useCallback((itemId: string) => {
        const tabId = menu?.tabId;
        setMenu(null);
        if (!tabId) return;
        if (openActions.select(itemId)) return;
        if (close(itemId, tabId)) return;
        switch (itemId) {
            case 'pin': execute({ actionId: 'workspace.tabs.pin', input: { tabId, pinned: true } }); break;
            case 'unpin': execute({ actionId: 'workspace.tabs.pin', input: { tabId, pinned: false } }); break;
            case 'splitRight': execute({ actionId: 'workspace.split', input: { tabId, groupId: group.id, direction: 'right' } }); break;
            case 'splitDown': execute({ actionId: 'workspace.split', input: { tabId, groupId: group.id, direction: 'down' } }); break;
            case 'maximize': execute(workspace.state.maximizedGroupId === group.id
                ? { actionId: 'workspace.groups.restore', input: {} }
                : { actionId: 'workspace.groups.maximize', input: { groupId: group.id } }); break;
            case 'close': execute({ actionId: 'workspace.tabs.close', input: { tabId } }); break;
            case 'reopen': execute({ actionId: 'workspace.tabs.reopen', input: {} }); break;
        }
    }, [close, execute, group.id, menu?.tabId, openActions.select, workspace.state.maximizedGroupId]);

    // The menu lists the tabs in the strip's order: pinned marks lead, and each says so.
    const overflowItems = React.useMemo((): readonly DropdownMenuItem[] => overflowOpen ? [...(actionsFolded ? [{
        id: 'newTab', testID: 'workspace-overflow-new-tab', title: t('workspaceBar.newTab'), shortcut: shortcutLabels['workspace.tab.new'],
        icon: <Icon name="plus" size={16} color={theme.colors.text.secondary} />,
    }] : []), ...[...stripTabs].sort((a, b) => Number(b.isPinned) - Number(a.isPinned)).map((tab) => ({
        id: tab.key, testID: `workspace-overflow-tab-${toTestIdSafeValue(tab.key)}`, title: liveTitles.get(tab.key) ?? tab.title,
        icon: <Icon name={tab.icon} size={16} color={theme.colors.text.secondary} />,
        ...(tab.isPinned ? {
            rightElement: <View style={styles.menuTabMarks}>
                <View testID={`workspace-overflow-pinned-${toTestIdSafeValue(tab.key)}`}>
                    <Icon name="push-pin" size={14} color={theme.colors.text.tertiary} />
                </View>
                {tab.key === group.activeTabId ? <Icon name="check" size={16} color={theme.colors.text.primary} /> : null}
            </View>,
        } : {}),
        checked: tab.key === group.activeTabId,
        category: t('workspaceBar.tabsLabel'),
    })), ...recentlyClosed.map((entry, index) => ({
        id: `closed:${entry.tab.id}`, testID: `workspace-reopen-tab-${toTestIdSafeValue(entry.tab.id)}`,
        title: liveTitles.get(`closed:${entry.tab.id}`) ?? t('common.loading'),
        category: t('workspaceTabs.recentlyClosed'),
        icon: <Icon name="clock-counter-clockwise" size={16} color={theme.colors.text.secondary} />,
        ...(index === 0 ? { shortcut: shortcutLabels['workspace.tab.reopen'] } : {}),
    })), ...closeItems(group.activeTabId, 'workspace-overflow').map(item => ({ ...item, category: t('workspaceBar.tabMenuLabel') }))] : [],
    [overflowOpen, actionsFolded, closeItems, group.activeTabId, hasRecentlyClosed, liveTitles, shortcutLabels, stripTabs, styles.menuTabMarks, theme.colors.text.primary, theme.colors.text.secondary, theme.colors.text.tertiary, recentlyClosed]);

    const dragInputsRef = React.useRef({ workspace, catalog: props.catalog, workspaceRefs, scope });
    dragInputsRef.current = { workspace, catalog: props.catalog, workspaceRefs, scope };
    const scopeServerId = scope?.serverId ?? null;
    const scopeAccountId = scope?.accountId ?? null;
    const entityDragDrop = React.useMemo<DocumentTabEntityDragDrop | undefined>(() => {
        if (!scopeServerId || !scopeAccountId) return undefined;
        const stableScope = { serverId: scopeServerId, accountId: scopeAccountId };
        return {
            runtime, id: `workspace-tabs:${group.id}`, scope: stableScope, acceptedKinds: WORKSPACE_ENTITY_KINDS,
            isCurrent: () => {
                const current = dragInputsRef.current;
                return current.workspace.active && Boolean(current.workspace.state.groups[group.id])
                    && !current.workspace.phone && (!current.workspace.state.maximizedGroupId || current.workspace.state.maximizedGroupId === group.id);
            },
            getItem: tabId => {
                const current = dragInputsRef.current;
                return current.workspace.state.tabs[tabId] && current.workspace.state.groups[group.id]?.tabIds.includes(tabId)
                    ? { kind: 'workspace-tab', scope: stableScope, tabId } : null;
            },
            resolve: ({ item, beforeTabId }) => {
                const current = dragInputsRef.current;
                return presentPaneDropAdmission(resolveWorkspaceEntityDrop({
                    workspace: current.workspace, scope: stableScope, item, beforeTabId, target: { leafId: group.id, placement: 'center' },
                    catalog: current.catalog, workspaceRefs: current.workspaceRefs,
                }), createWorkspaceDropScene(current.workspace.state, current.catalog, {
                    paneId: group.id, beforeTabId, destinationTitles: current.workspace.readDestinationTitles?.(),
                }));
            },
            execute: effect => executeWorkspaceEntityDrop(effect, stableScope),
        };
    }, [runtime, group.id, scopeServerId, scopeAccountId]);
    const latestEntity = React.useRef(entityDragDrop);
    latestEntity.current = entityDragDrop;
    const stripHost = React.useRef<HTMLElement | null>(null);
    const stripBounds = useDragSessionWindowBounds(runtime, stripHost);
    const dropDomOptions = React.useMemo(() => ({ beforeRelease: stripBounds.invalidate }), [stripBounds.invalidate]);
    const dropHostRef = useEntityDropDomBinding(runtime, dropDomOptions);
    const attachStrip = React.useCallback((node: unknown) => {
        stripHost.current = node as HTMLElement | null;
        stripBounds.invalidate();
        dropHostRef(node);
    }, [dropHostRef, stripBounds]);
    React.useEffect(() => {
        if (!scopeServerId || !scopeAccountId) return;
        const stableScope = { serverId: scopeServerId, accountId: scopeAccountId };
        return runtime.registerTarget({
            id: `workspace-strip:${group.id}`, scope: stableScope, acceptedKinds: WORKSPACE_ENTITY_KINDS,
            isCurrent: () => latestEntity.current?.scope.serverId === stableScope.serverId
                && latestEntity.current.scope.accountId === stableScope.accountId && latestEntity.current.isCurrent?.() !== false,
            getBounds: stripBounds.getBounds,
            measureBounds: stripBounds.measure,
            listDestinations: () => [{ destination: { beforeTabId: null }, label: t('workspaceBar.tabsLabel') }],
            resolve: ({ item, input }) => latestEntity.current!.resolve({ item, beforeTabId: null, input }),
            execute: effect => latestEntity.current!.execute(effect),
        });
    }, [runtime, group.id, scopeServerId, scopeAccountId, stripBounds]);

    // The pane centre (shell canvas id `workspace`) and this strip's empty end both land a kept tab here.
    const dropTargetIds = React.useMemo(() => [splitCanvasEntityTargetId('workspace', group.id, 'center'), `workspace-strip:${group.id}`], [group.id]);
    const dropCue = usePaneDropStripCue(scope ? runtime : null, { targetIds: dropTargetIds, tabIds: group.tabIds });

    const resolveTabPresentation = React.useCallback((tab: WorkspaceDocumentTab) => livePresentations.get(tab.key), [livePresentations]);
    const handleActivateTab = React.useCallback((tabId: string) => execute({ actionId: 'workspace.tabs.activate', input: { tabId } }), [execute]);
    const handlePinTab = React.useCallback((tabId: string) => execute({ actionId: 'workspace.tabs.pin', input: { tabId, pinned: true } }), [execute]);
    const handleUnpinTab = React.useCallback((tabId: string) => execute({ actionId: 'workspace.tabs.pin', input: { tabId, pinned: false } }), [execute]);
    const handleCloseTab = React.useCallback((tabId: string) => execute({ actionId: 'workspace.tabs.close', input: { tabId } }), [execute]);
    const handleTabMenu = React.useCallback((tabId: string, event: unknown) => setMenu({ tabId, anchor: resolvePointerMenuAnchor(event) }), []);
    const handleDismissTabMenu = React.useCallback((tabId: string) => setMenu(current => current?.tabId === tabId ? null : current), []);
    const tabNativeId = React.useCallback((key: string) => `workspace-${safeGroup}-tab-${toTestIdSafeValue(key)}`, [safeGroup]);
    const panelNativeId = React.useCallback((key: string) => `workspace-${safeGroup}-panel-${toTestIdSafeValue(key)}`, [safeGroup]);

    const openNewTab = () => execute({ actionId: 'workspace.tabs.open', input: { groupId: group.id } });
    const onRowLayout = (event: LayoutChangeEvent) => {
        rowWidth.current = event.nativeEvent.layout.width;
        fitRow();
        stripBounds.onLayout();
    };

    return (
        <View ref={attachStrip} onLayout={onRowLayout} testID={`workspace-tabs-${safeGroup}`} style={styles.row}>
            <DocumentTabStrip
                variant="bar"
                barTabHeightPx={tabHeightPx}
                barOpenTabOnlyWidthPx={openTabOnlyWidthPx}
                barFadeColor={theme.colors.background.canvas}
                activeEmphasis={props.focused ? 'focused' : 'unfocused'}
                tabs={stripTabs}
                activeTabKey={group.activeTabId}
                resolveTabPresentation={resolveTabPresentation}
                accessibilityLabel={t('workspaceBar.tabsLabel')}
                onActivate={handleActivateTab}
                onPin={handlePinTab}
                onUnpin={handleUnpinTab}
                onClose={handleCloseTab}
                onTabMenu={handleTabMenu}
                onDismissTabMenu={handleDismissTabMenu}
                entityDragDrop={entityDragDrop}
                dropSlot={dropCue.slot}
                dropRingTabKey={dropCue.pulseTabKey}
                renderLeadingIcon={renderLeadingIcon}
                tabNativeId={tabNativeId}
                panelNativeId={panelNativeId}
                testIds={WORKSPACE_TAB_TEST_IDS}
                onMountedTabKeysChange={reportMountedTabKeys}
            />
            {/* The spacer, then the pane's tab actions as one group: + New tab, All tabs and (last pane) split. */}
            <View style={[styles.grow, actionsFolded ? styles.growFolded : null]} />
            {/* The new-tab square keeps its design size; a finger reaches it through the shared hit area. */}
            {actionsFolded ? null : <IconButton
                testID={`workspace-new-tab-${safeGroup}`}
                variant="plain"
                size={actionSize}
                icon={<ChromeGlyph name="plus" size={M.actionGlyphPx} />}
                accessibilityLabel={t('workspaceBar.newTab')}
                tooltip={t('workspaceBar.newTab')}
                shortcutCommandId="workspace.tab.new"
                tooltipPlacement="bottom"
                interactiveTargetEdgesPx={NEW_TAB_EDGES_PX}
                onPress={openNewTab}
            />}
            <DropdownMenu
                open={overflowOpen}
                onOpenChange={setOverflowOpen}
                items={overflowItems}
                onSelect={(tabId) => {
                    if (tabId === 'newTab') return openNewTab();
                    if (close(tabId, group.activeTabId)) return;
                    const closed = workspace.state.recentlyClosed.find(entry => `closed:${entry.tab.id}` === tabId);
                    if (closed) execute({ actionId: 'workspace.tabs.reopen', input: { tabId: closed.tab.id } });
                    else execute({ actionId: 'workspace.tabs.activate', input: { tabId } });
                }}
                search
                separateCategories
                searchPlaceholder={t('workspaceBar.searchTabs')}
                matchTriggerWidth={false}
                maxWidthCap={300}
                placement="bottom"
                popoverAnchorAlign="end"
                trigger={({ toggle }) => (
                    <IconButton
                        testID={`workspace-overflow-${safeGroup}`}
                        variant="plain"
                        size={actionSize}
                        icon={<ChromeGlyph name="caret-down" size={M.actionGlyphPx} active={overflowOpen} />}
                        accessibilityLabel={t('workspaceBar.allTabs')}
                        tooltip={t('workspaceBar.allTabs')}
                        tooltipPlacement="bottom"
                        hasPopup="menu"
                        expanded={overflowOpen}
                        interactiveTargetEdgesPx={ALL_TABS_EDGES_PX}
                        onPress={toggle}
                    />
                )}
            />
            {actionsFolded ? null : props.trailing}
            {menu ? (
                <DropdownMenu
                    open
                    onOpenChange={(open) => { if (!open) setMenu(null); }}
                    items={menuItems}
                    onSelect={selectMenu}
                    search={false}
                    trigger={null}
                    popoverAnchor={menu.anchor}
                    matchTriggerWidth={false}
                    maxWidthCap={260}
                    placement="bottom"
                    popoverAnchorAlign="start"
                    allowEmptySelection
                />
            ) : null}
        </View>
    );
});

const BAR_ACTION_SIZE_PX = 28;
/** The empty spacer between the tabs and the pane's tab actions never gets narrower than this. */
const SPACER_MIN_PX = 8;
/** The hairline after the pinned marks, with its margins and gap. */
const PIN_SEPARATOR_PX = 11;
/**
 * The row's hit areas tile its gaps: + New tab takes half of the narrowest spacer after the tabs and half the strip gap
 * to All tabs, which takes the other half and half the gap to the pane's trailing control.
 */
const NEW_TAB_EDGES_PX = { leading: (B.stripGapPx * 2 + SPACER_MIN_PX) / 2, trailing: B.stripGapPx / 2 } as const;
const ALL_TABS_EDGES_PX = { leading: B.stripGapPx / 2, trailing: B.stripGapPx / 2 } as const;

/** The title strip's narrowest row that still serves its pane: the open tab with a readable name and its close, and All tabs. */
export const WORKSPACE_BAR_ROW_LEAST_WIDTH_PX = DOCUMENT_BAR_TAB_MIN_WIDTH_PX + BAR_ACTION_SIZE_PX + 4 * B.stripGapPx;

/**
 * The row in a pane too narrow for its controls and one whole tab. The open tab comes first: the others leave the strip
 * for All tabs, and where the open tab still has no room for a readable name, only All tabs stays beside it.
 */
function resolveNarrowRowFit(input: Readonly<{ widthPx: number; actionSizePx: number; controlCount: number; pinnedCount: number }>):
    Readonly<{ openTabOnlyWidthPx: number | undefined; actionsFolded: boolean }> {
    // The strip insets its tabs by one gap at either end; every control and the spacer stand one gap after what precedes them.
    const roomBeside = (controls: number, spacerPx: number) =>
        input.widthPx - controls * input.actionSizePx - spacerPx - (controls + 3) * B.stripGapPx;
    const room = roomBeside(input.controlCount, SPACER_MIN_PX);
    const pinnedPx = input.pinnedCount === 0 ? 0 : input.pinnedCount * (B.tabHeightPx + B.stripGapPx) + PIN_SEPARATOR_PX;
    if (room - pinnedPx >= B.tabMinWidthPx) return { openTabOnlyWidthPx: undefined, actionsFolded: false };
    const actionsFolded = room < DOCUMENT_BAR_GLYPH_TAB_MIN_WIDTH_PX;
    return { actionsFolded, openTabOnlyWidthPx: Math.max(0, Math.min(B.tabMinWidthPx, actionsFolded ? roomBeside(1, 0) : room)) };
}

const stylesheet = StyleSheet.create(() => ({
    row: {
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: B.stripGapPx,
    },
    grow: {
        flex: 1,
        minWidth: SPACER_MIN_PX,
    },
    growFolded: {
        minWidth: 0,
    },
    menuTabMarks: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
    },
}));

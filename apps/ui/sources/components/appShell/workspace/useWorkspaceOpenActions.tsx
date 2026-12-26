import * as React from 'react';
import { Platform } from 'react-native';
import { resolveHappierPointerPlatform } from '@happier-dev/plugin-ui/presentation';

import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';
import { useWorkspaceRouterFacts, type WorkspaceNavigationContextValue } from './WorkspaceNavigationContext';
import { WORKSPACE_VIEW_MINIMUM } from './workspaceSplit';
import type { WorkspaceOpenOptions } from './workspaceNavigationAdapter';
import { hrefForDestinationRef, resolveDestinationRefFromHref, type DestinationRef } from '../destinations/compactAppDestinationCatalog';
import { useDesktopHostRoleAvailability } from '@/utils/platform/desktopHost';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { executeWorkspaceUiAction } from './workspaceActionRuntime';
import type { DesktopWindowTarget } from '@happier-dev/protocol/actions/actionSpecs';
import { useRouter } from './destinationRoute';
import { canOpenBrowserAppWindow, openBrowserAppWindow, openBrowserAppWindowHref } from '@/desktop/window/browserAppWindow';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { AppPaneContext } from '../panes/AppPaneContext';
import { resolvePaneTabWindowTarget } from '../panes/paneTabWindowTransfer';

export const WORKSPACE_OPEN_IN_NEW_TAB_ID = 'workspace.open.newTab';
export const WORKSPACE_OPEN_TO_RIGHT_ID = 'workspace.open.right';
export const WORKSPACE_OPEN_BELOW_ID = 'workspace.open.below';
export const WORKSPACE_OPEN_IN_WINDOW_ID = 'workspace.open.window';

export type WorkspaceOpenMode = 'newTab' | 'splitRight' | 'splitDown';
export type WorkspaceOpenActionsOptions = Readonly<{
    sourceTabId?: string;
    /** Open the row's location. An optional qualified route seeds Back in Desktop. */
    addressedDestination?: Readonly<{ backHref?: string }>;
    /** A pane or a surface outside the workspace keeps its actual qualified address. */
    windowTarget?: DesktopWindowTarget;
    presentationAction?: Readonly<{
        item: DropdownMenuItem & Readonly<{ icon: React.ReactElement }>;
        onSelect: () => void;
    }>;
    /** Pre-resolved destination ref when the caller already parsed `href` against the workspace catalog. */
    resolvedTarget?: DestinationRef | null;
}>;

/**
 * Opens `href` in the workspace as a kept tab (never the preview), or beside the focused pane — the
 * split admitted by that pane's measured size like every other split. False when the workspace is
 * not the navigation owner here or the destination/split cannot open.
 */
export function openInWorkspace(workspace: WorkspaceNavigationContextValue | null, href: string, mode: WorkspaceOpenMode,
    groupId?: string, onOpened?: () => void): boolean {
    // A phone keeps tabs but has no canvas to split: only a kept tab opens there.
    if (workspace?.phone) return mode === 'newTab' && (onOpened
        ? workspace.phone.openHref(href, 'newTab', onOpened) : workspace.phone.openHref(href, 'newTab'));
    if (!workspace?.active) return false;
    if (mode === 'newTab') return workspace.openHref(href, { mode: 'newTab', ...(groupId ? { groupId } : {}), ...(onOpened ? { onOpened } : {}) });
    const direction = mode === 'splitRight' ? 'right' : 'down';
    const measurement = workspace.canvasControlsRef?.current?.readSplitMeasurement(workspace.state.focusedGroupId, direction);
    if (!measurement) return false;
    const options: WorkspaceOpenOptions = {
        ...(onOpened ? { onOpened } : {}),
        mode,
        availableSizePx: measurement.availableSizePx,
        minimumFirstSizePx: measurement.minimumExistingSizePx,
        minimumSecondSizePx: direction === 'right' ? WORKSPACE_VIEW_MINIMUM.width : WORKSPACE_VIEW_MINIMUM.height,
    };
    return workspace.openHref(href, options);
}

/**
 * The open mode a pointer gesture asks for on a row that opens a destination (workspace lab O):
 * Middle-click, ⌥-click and the platform's Command/control-click keep the page as a new tab. A plain
 * click returns null and follows the row's own navigation (the focused pane's preview tab).
 */
export function resolveWorkspaceOpenModeFromPointer(event: unknown): WorkspaceOpenMode | null {
    if (!event || typeof event !== 'object') return null;
    const source = event as { metaKey?: unknown; ctrlKey?: unknown; altKey?: unknown; button?: unknown;
        nativeEvent?: { metaKey?: unknown; ctrlKey?: unknown; altKey?: unknown; button?: unknown } };
    const read = (key: 'metaKey' | 'ctrlKey' | 'altKey' | 'button') => source[key] ?? source.nativeEvent?.[key];
    if (read('button') === 2) return null;
    if (read('button') === 1 || read('altKey') === true) return 'newTab';
    const platform = resolveHappierPointerPlatform(Platform.OS);
    if (read(platform === 'macos' || platform === 'ios' ? 'metaKey' : 'ctrlKey') === true) return 'newTab';
    return null;
}

type WorkspaceOpenMenuItem = DropdownMenuItem & Readonly<{ icon: React.ReactElement }>;
const EMPTY_WORKSPACE_CATALOG: readonly never[] = Object.freeze([]);
const EMPTY_OPEN_ACTION_ITEMS: readonly WorkspaceOpenMenuItem[] = Object.freeze([]);
const ICON_OPEN_NEW_TAB = <Icon name="plus" size={16} />;
const ICON_OPEN_RIGHT = <Icon name="square-split-horizontal" size={16} />;
const ICON_OPEN_BELOW = <Icon name="square-split-vertical" size={16} />;
const ICON_OPEN_WINDOW = <Icon name="arrow-square-out" size={16} />;

// Share localized static menu item tuples across hundreds of mounted destination rows.
let cachedMenuSets: Readonly<{
    newTabTitle: string;
    rightTitle: string;
    belowTitle: string;
    windowTitle: string;
    phoneItems: readonly WorkspaceOpenMenuItem[];
    activeItems: readonly WorkspaceOpenMenuItem[];
    windowItems: readonly WorkspaceOpenMenuItem[];
    phoneWithWindowItems: readonly WorkspaceOpenMenuItem[];
    activeWithWindowItems: readonly WorkspaceOpenMenuItem[];
}> | null = null;

function readLocalizedOpenMenuSets() {
    const newTabTitle = t('workspaceBar.openInNewTab');
    const rightTitle = t('workspaceBar.openToRight');
    const belowTitle = t('workspaceBar.openBelow');
    const windowTitle = t('workspaceBar.openInWindow');
    if (
        cachedMenuSets
        && cachedMenuSets.newTabTitle === newTabTitle
        && cachedMenuSets.rightTitle === rightTitle
        && cachedMenuSets.belowTitle === belowTitle
        && cachedMenuSets.windowTitle === windowTitle
    ) {
        return cachedMenuSets;
    }
    const newTabItem: WorkspaceOpenMenuItem = Object.freeze({
        id: WORKSPACE_OPEN_IN_NEW_TAB_ID, testID: 'workspace-open-new-tab', title: newTabTitle, icon: ICON_OPEN_NEW_TAB,
    });
    const rightItem: WorkspaceOpenMenuItem = Object.freeze({
        id: WORKSPACE_OPEN_TO_RIGHT_ID, testID: 'workspace-open-right', title: rightTitle, icon: ICON_OPEN_RIGHT,
    });
    const belowItem: WorkspaceOpenMenuItem = Object.freeze({
        id: WORKSPACE_OPEN_BELOW_ID, testID: 'workspace-open-below', title: belowTitle, icon: ICON_OPEN_BELOW,
    });
    const windowItem: WorkspaceOpenMenuItem = Object.freeze({
        id: WORKSPACE_OPEN_IN_WINDOW_ID, testID: 'workspace-open-window', title: windowTitle, icon: ICON_OPEN_WINDOW,
    });
    const phoneItems = Object.freeze([newTabItem]);
    const activeItems = Object.freeze([newTabItem, rightItem, belowItem]);
    const windowItems = Object.freeze([windowItem]);
    cachedMenuSets = Object.freeze({
        newTabTitle, rightTitle, belowTitle, windowTitle,
        phoneItems,
        activeItems,
        windowItems,
        phoneWithWindowItems: Object.freeze([newTabItem, windowItem]),
        activeWithWindowItems: Object.freeze([newTabItem, rightItem, belowItem, windowItem]),
    });
    return cachedMenuSets;
}

/**
 * "Open in new tab / to the right / below" for a row that opens `href`: the menu items and their
 * handler, from the one workspace owner. A phone offers only "Open in new tab" (it has no canvas to
 * split). Presentation items use the canonical desktop host availability and the supplied address.
 */
export function useWorkspaceOpenActions(href: string | null, onOpened?: () => void, options?: WorkspaceOpenActionsOptions): Readonly<{
    items: readonly (DropdownMenuItem & Readonly<{ icon: React.ReactElement }>)[];
    presentationItems: readonly (DropdownMenuItem & Readonly<{ icon: React.ReactElement }>)[];
    select: (itemId: string) => boolean;
    open: (mode: WorkspaceOpenMode) => boolean;
}> {
    // Tab state, titles and history are invocation-time facts: a row subscribes to capabilities only.
    const facts = useWorkspaceRouterFacts();
    const router = useRouter();
    const windows = useDesktopHostRoleAvailability('windows');
    const paneSubscription = React.useContext(AppPaneContext);
    const active = facts?.active === true && href !== null;
    const phone = facts?.hasPhone === true && href !== null;
    const catalog = facts?.catalog ?? EMPTY_WORKSPACE_CATALOG;
    const hasPreResolvedTarget = options?.resolvedTarget !== undefined;
    const preResolvedTarget = options?.resolvedTarget ?? null;
    const target = React.useMemo(
        () => hasPreResolvedTarget ? preResolvedTarget : (href ? resolveDestinationRefFromHref(catalog, href) : null),
        [catalog, hasPreResolvedTarget, href, preResolvedTarget],
    );
    const browserWindow = Platform.OS === 'web' && canOpenBrowserAppWindow();
    const canOpenWindow = !facts?.hasPhone && (browserWindow
        ? Boolean(options?.windowTarget?.kind === 'paneTab' || (facts?.active && (options?.sourceTabId || target)))
        : windows?.kind === 'available'
            && Boolean(options?.windowTarget || target?.kind === 'session' || (facts?.active && options?.sourceTabId) || (active && target)));
    const presentationAction = !phone && (target?.kind === 'session' || options?.windowTarget?.kind === 'session') ? options?.presentationAction : undefined;
    const sourceTabId = options?.sourceTabId;
    const addressedDestination = options?.addressedDestination !== undefined && sourceTabId === undefined;
    const backHref = options?.addressedDestination?.backHref;
    const factsRef = React.useRef(facts);
    factsRef.current = facts;
    const open = React.useCallback((mode: WorkspaceOpenMode) => (href ? openInWorkspace(factsRef.current?.read() ?? null, href, mode, undefined, onOpened) : false), [href, onOpened]);
    const menuSets = phone || active || canOpenWindow ? readLocalizedOpenMenuSets() : null;
    const items = phone ? menuSets!.phoneItems : active ? menuSets!.activeItems : EMPTY_OPEN_ACTION_ITEMS;
    const presentationItems = React.useMemo((): readonly WorkspaceOpenMenuItem[] => {
        if (!canOpenWindow && !presentationAction) return EMPTY_OPEN_ACTION_ITEMS;
        if (canOpenWindow && !presentationAction) return menuSets!.windowItems;
        return [
            ...(canOpenWindow ? menuSets!.windowItems : []),
            ...(presentationAction ? [presentationAction.item] : []),
        ];
    }, [canOpenWindow, menuSets, presentationAction]);
    const allItems = React.useMemo((): readonly WorkspaceOpenMenuItem[] => {
        if (presentationItems.length === 0) return items;
        if (items.length === 0) return presentationItems;
        if (canOpenWindow && !presentationAction && menuSets) {
            return phone ? menuSets.phoneWithWindowItems : menuSets.activeWithWindowItems;
        }
        return [...items, ...presentationItems];
    }, [canOpenWindow, items, menuSets, phone, presentationAction, presentationItems]);
    const select = React.useCallback((itemId: string) => {
        if (presentationAction?.item.id === itemId) { presentationAction.onSelect(); return true; }
        switch (itemId) {
            case WORKSPACE_OPEN_IN_NEW_TAB_ID: open('newTab'); return true;
            case WORKSPACE_OPEN_TO_RIGHT_ID: open('splitRight'); return true;
            case WORKSPACE_OPEN_BELOW_ID: open('splitDown'); return true;
            case WORKSPACE_OPEN_IN_WINDOW_ID: {
                const workspace = factsRef.current?.read();
                if (!canOpenWindow) return false;
                const tabId = sourceTabId ?? (!addressedDestination && href ? workspace?.findOpenHref?.(href)?.tabId : undefined);
                const scope = workspace?.desktopPresentation;
                if (browserWindow) {
                    const pane = options?.windowTarget;
                    if (pane?.kind === 'paneTab') {
                        const context = paneSubscription?.getSnapshot();
                        const address = context ? resolvePaneTabWindowTarget(context, pane) : pane;
                        if (!address) return false;
                        const { kind, layoutId, scopeId, tabKey, resourceId } = address;
                        openBrowserAppWindow(pane, { kind, layoutId, scopeId, tabKey, resourceId });
                        return true;
                    }
                    const destination = (tabId ? workspace?.state.tabs[tabId]?.target : null) ?? target;
                    if (!scope || !destination) return false;
                    const serverId = destination.params.serverId ?? scope.serverId;
                    if (areServerProfileIdentifiersEquivalent(serverId, scope.serverId)) {
                        openBrowserAppWindow({ serverId, accountId: destination.params.accountId ?? scope.accountId }, { kind: 'destination', target: destination });
                        return true;
                    }
                    const { accountId: _accountId, ...params } = destination.params;
                    const addressedTarget = { ...destination, params };
                    const destinationScope = readCurrentServerCredentialAccountScopeLifetime(serverId)?.scope;
                    if (destinationScope) {
                        openBrowserAppWindow(destinationScope, { kind: 'destination', target: addressedTarget });
                    } else {
                        // Ordinary addressed links resolve their Home's sign-in during boot.
                        const addressedHref = hrefForDestinationRef(catalog, addressedTarget);
                        if (!addressedHref) return false;
                        openBrowserAppWindowHref(addressedHref);
                    }
                    return true;
                }
                const windowTarget = options?.windowTarget ?? (scope && tabId
                    ? { kind: 'workspaceTab' as const, serverId: scope.serverId, accountId: scope.accountId,
                        ...(scope.layoutId ? { layoutId: scope.layoutId } : {}), tabId }
                    : scope && href ? { kind: 'destination' as const, serverId: scope.serverId, accountId: scope.accountId,
                        ...(scope.layoutId ? { layoutId: scope.layoutId } : {}), href,
                        ...(addressedDestination && backHref !== undefined ? { backHref } : {}) } : null);
                const sessionTarget = options?.windowTarget?.kind === 'session' ? options.windowTarget
                    : !options?.windowTarget && !addressedDestination && target?.kind === 'session' ? {
                        sessionId: target.params.id, serverId: target.params.serverId,
                    } : null;
                const request = sessionTarget ? { actionId: 'session.open' as const, input: {
                    sessionId: sessionTarget.sessionId, ...(sessionTarget.serverId ? { serverId: sessionTarget.serverId } : {}),
                    ...('destination' in sessionTarget && sessionTarget.destination ? { destination: sessionTarget.destination } : {}),
                    ...(tabId ? { tabId } : {}), presentation: 'window',
                } } : windowTarget ? { actionId: 'desktop.windows.open' as const, input: { target: windowTarget } } : null;
                if (!request) return false;
                // The window lifecycle moves presentation while retaining membership. `onOpened`
                // belongs to the existing tab/split handoff and must not close a moved pane tab.
                fireAndForget(executeWorkspaceUiAction(request, approvalHref => {
                    const group = workspace?.state.groups[workspace.state.focusedGroupId];
                    const navigation = group ? workspace?.navigationForTab(group.activeTabId) : null;
                    if (navigation) (navigation.pushRetainingCurrent ?? navigation.push)(approvalHref);
                    else router.push(approvalHref);
                }), { tag: 'Workspace.openWindow' });
                return true;
            }
            default: return false;
        }
    }, [addressedDestination, backHref, browserWindow, canOpenWindow, catalog, href, open, options?.windowTarget, paneSubscription, presentationAction, router, sourceTabId, target]);
    return React.useMemo(() => ({ items: allItems, presentationItems, select, open }), [allItems, open, presentationItems, select]);
}

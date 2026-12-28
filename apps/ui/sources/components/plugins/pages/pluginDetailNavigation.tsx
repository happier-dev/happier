import * as React from 'react';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { PluginUiPageNavigationProjectionV1 } from '@happier-dev/protocol/plugins/ui/pageNavigation';
import { resolveDetailNavigationItems, type DetailPageNavigationItem } from '@/components/appShell/rightSidebar/detailNavigationItems';
import { selectPresentedDetailNavigationItem, usePresentedDetailNavigation } from '@/components/appShell/rightSidebar/usePresentedDetailNavigation';
import type { DetailNavigationAddress } from '@/sync/domains/settings/navigationPlacement';
import { useSetting } from '@/sync/store/settingsReadHooks';
import { useDeviceType } from '@/utils/platform/responsive';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { ShellColumnActionOwner } from '@/sync/ops/actions/scopeActionFamily';
import { PluginDetailCockpitTabBar } from './PluginDetailNavigationViews';
import type { PluginSurfaceOpenHandler, PluginSurfaceOpenRequest } from '@/components/plugins/surfaces/openPluginSurface';
import { createPluginPageNavigationOwner } from './pluginPageNavigationOwner';
import type { PluginCompanionOpenedFrom } from './pluginPageNavigationContext';

export type PluginDetailNavigationModel = Readonly<{
    scope: ServerAccountScope | null;
    pageKind: string;
    title: string;
    items: readonly DetailPageNavigationItem[];
    companionItems: readonly DetailPageNavigationItem[];
    activeId: string;
    desktopAddress: DetailNavigationAddress;
    companionAddress: DetailNavigationAddress;
    phoneAddress: DetailNavigationAddress;
    readColumn: (column: 'main' | 'side') => ShellColumnActionOwner;
    /** The page's launch input and current location, which its page companions read. */
    openedFrom?: PluginCompanionOpenedFrom;
}>;
const EMPTY_ITEMS: readonly DetailPageNavigationItem[] = Object.freeze([]);

/** The descriptor supplies M1 once; placement and selection never rebuild its catalog. */
export function usePluginDetailNavigation(input: Readonly<{
    identity: string;
    lifetime: unknown;
    scope: ServerAccountScope | null;
    live: boolean;
    presented: boolean;
    title: string;
    openSurface?: PluginSurfaceOpenHandler;
    /**
     * The page's launch input and current location. A companion opened from this page receives the current
     * declared companion input or the page's launch input as its own. It reads the effective input and
     * page location through `openedFrom` in its surface context. A pane opens without a `subPath`.
     */
    surfaceInput?: Readonly<{ launchInput?: PluginSurfaceOpenRequest['input']; subPath: string | null; review?: PluginCompanionOpenedFrom['review'] }>;
}>) {
    const owner = React.useMemo(() => createPluginPageNavigationOwner(), [input.identity, input.lifetime]);
    React.useEffect(() => () => owner.clear(), [owner]);
    React.useEffect(() => { if (!input.live) owner.clear(); }, [owner, input.live]);
    const snapshot = React.useSyncExternalStore(owner.subscribe, owner.getSnapshot, owner.getSnapshot);
    const navigation = snapshot.navigation;
    const pageKind = navigation ? buildQualifiedPluginContributionKey(navigation.pageKind) : input.identity;
    const companionInput = navigation?.companionInput === undefined ? input.surfaceInput?.launchInput : navigation.companionInput;
    const pageSubPath = input.surfaceInput?.subPath ?? null;
    const review = input.surfaceInput?.review;
    const openedFrom = React.useMemo(() => navigation ? Object.freeze({ pageKind: navigation.pageKind,
        ...(companionInput === undefined ? {} : { launchInput: companionInput }), subPath: pageSubPath,
        ...(review ? { review } : {}) }) : undefined,
    [navigation?.pageKind.pluginId, navigation?.pageKind.localId, Boolean(navigation), companionInput, pageSubPath, review]);
    const declaredItems = navigation?.items;
    const items = React.useMemo(() => declaredItems ? resolveDetailNavigationItems({ scope: 'plugin', items: declaredItems }) : EMPTY_ITEMS, [declaredItems]);
    const pages = React.useMemo(() => items.filter(item => item.navigation.kind !== 'companion'), [items]);
    const companions = React.useMemo(() => items.filter(item => item.navigation.kind !== 'page').map(item =>
        // The primary page is reserved; its independently addressed companion is movable.
        item === pages[0] ? { ...item, allowedPlacements: undefined } : item), [items, pages]);
    const phoneDevice = useDeviceType() === 'phone';
    const cockpit = useSetting('mobileWorkspaceExperienceV1') === 'cockpit';
    const phonePresented = navigation?.phonePresented !== false;
    const cockpitChrome = phoneDevice && cockpit && phonePresented;
    const detail = usePresentedDetailNavigation({ pageKind, identity: input.identity, scope: input.scope,
        title: input.title, items, activeId: navigation?.value ?? '', phone: phoneDevice,
        presented: input.live && input.presented && navigation !== null && (!phoneDevice || phonePresented),
        rootHosted: true, registerSide: false, selectPage: owner.select, ...(openedFrom ? { openedFrom } : {}),
        companion: { items: companions, activeId: null, close: () => {}, select: id => {
            const item = navigation?.items.find(item => item.value === id);
            if (!item || item.kind === 'page') return;
            void input.openSurface?.({ destination: item.companion, ...(companionInput === undefined ? {} : { input: companionInput }) });
        } },
        phoneChrome: execute => {
            if (!model) return null;
            const props = { model, onSelect: (id: string) => selectPresentedDetailNavigationItem(execute, model, id) };
            return { node: <PluginDetailCockpitTabBar {...props} />, systemModel: { kind: 'pluginCockpit', props } };
        } });
    const { desktop, phonePlacement: phone } = detail;
    const projection = React.useMemo<PluginUiPageNavigationProjectionV1 | null>(() => navigation ? {
        pageKind: navigation.pageKind,
        items: navigation.items,
        tabIds: (cockpitChrome
            ? (phone.pageTabs === 'top' ? phone.placements.pinned.filter(item => item.navigation.kind !== 'companion') : EMPTY_ITEMS)
            : (phoneDevice ? pages : desktop.pinned)).map(item => item.id),
        overflowIds: phoneDevice ? [] : desktop.overflow.map(item => item.id),
        presentation: cockpitChrome ? phone.pageTabs : 'local',
        request: snapshot.request,
    } : null, [navigation?.pageKind.pluginId, navigation?.pageKind.localId, Boolean(navigation), snapshot.request,
        phoneDevice, cockpitChrome, phone.placements, phone.pageTabs, pages, desktop.pinned, desktop.overflow]);
    const model = React.useMemo<PluginDetailNavigationModel | null>(() => navigation ? detail.model : null,
        [Boolean(navigation), detail.model]);
    return { owner, projection, model, readColumn: detail.readColumn };
}

export const selectPluginDetailNavigationItem = selectPresentedDetailNavigationItem;

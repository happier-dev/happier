import * as React from 'react';

import type { IconName } from '@/components/ui/icons/Icon';
import { t } from '@/text';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { readSessionRecordingVisibility } from '@/sync/store/sessionRecordingVisibility';
import {
    readDestinationInstanceIcon, readDestinationInstanceTitle, readDestinationSessionAddress, resolveWorkspaceDestinationInstanceRoute, useDestinationInstanceTitleSnapshots, useDestinationInstanceTitleSources, type CompactAppDestination, type DestinationInstanceTitleEntry,
} from '../destinations/compactAppDestinationCatalog';
import { useOptionalWorkspaceNavigation, type WorkspaceNavigationContextValue } from './WorkspaceNavigationContext';
import { projectWorkspacePhoneTabs, type WorkspacePhoneTab } from './workspacePhoneProjection';
import type { WorkspaceState } from './workspaceState';

/** One open tab as a phone shows it: the owner's instances plus what a row needs to name it. */
export type PhoneWorkspaceTab = WorkspacePhoneTab & Readonly<{
    /** The live title of the pane on screen (a session's name, a file, a page). */
    title: string;
    /** The destination's glyph; null for a session, which shows its agent's mark instead. */
    icon: IconName | null;
    /** Set when the pane on screen is a session. */
    session: Readonly<{ sessionId: string; serverId: string | null }> | null;
    /** The tab still exists here but this phone cannot show it (unknown kind, unavailable plugin). */
    unavailable: boolean;
    pinned: boolean;
    /** The phone's preview: replaced by the next thing opened, never synced. */
    preview: boolean;
    /**
     * One line saying where a non-session tab lives when its title alone does not (the destination's
     * own name, a split's pane position, or why it is unavailable); null when there is nothing to add.
     */
    context: string | null;
}>;

export type PhoneWorkspaceTabs = Readonly<{
    /** The workspace owner runs on this phone (tabs may still be empty). */
    available: boolean;
    /** Rail order: the owner's order (pinned first), the preview last. */
    tabs: readonly PhoneWorkspaceTab[];
    /** The rail is a set the person chose to keep, so it appears once a second tab is open (lab R). */
    railVisible: boolean;
    /** The tab on screen, when the screen is one of them. */
    activeTabId: string | null;
    /** Shows a tab (any pane id of it): the phone navigates; a tab switch is never a history step. */
    activate: (tabId: string) => void;
    /** Closes a tab everywhere its set is synced. */
    close: (tabId: string) => void;
}>;

const NONE: readonly WorkspacePhoneTab[] = Object.freeze([]);
const NO_PHONE_TABS: readonly PhoneWorkspaceTab[] = Object.freeze([]);
const NO_ENTRIES: readonly DestinationInstanceTitleEntry[] = Object.freeze([]);
const NO_CATALOG: readonly CompactAppDestination[] = Object.freeze([]);
const noop = () => {};

function projectVisiblePhoneWorkspaceTabs(
    state: WorkspaceState,
    isSessionVisible: ReturnType<typeof readSessionRecordingVisibility>,
): readonly WorkspacePhoneTab[] {
    const rows = projectWorkspacePhoneTabs(state)
        // A blank "new tab" is the owner's empty-group filler, never something to show.
        .map((tab) => ({ ...tab, panes: tab.panes.filter((pane) => {
            const session = readDestinationSessionAddress(pane.target);
            return pane.target.kind !== 'newTab' && (!session || isSessionVisible(session));
        }) }))
        .filter((tab) => tab.panes.length > 0)
        .map((tab) => (tab.panes.some((pane) => pane.id === tab.activeTabId) ? tab : { ...tab, activeTabId: tab.panes[0].id }));
    return [...rows.filter((tab) => !tab.panes.some((pane) => pane.preview)), ...rows.filter((tab) => tab.panes.some((pane) => pane.preview))];
}

function buildPhoneWorkspaceTabs(
    projected: readonly WorkspacePhoneTab[],
    catalog: readonly CompactAppDestination[],
    readPresentation: (tab: WorkspacePhoneTab, pane: WorkspacePhoneTab['panes'][number]) => Readonly<{
        title: string | null | undefined; icon?: IconName;
    }>,
): readonly PhoneWorkspaceTab[] {
    if (projected.length === 0) return NO_PHONE_TABS;
    return projected.map((tab) => {
        const pane = tab.panes.find((item) => item.id === tab.activeTabId) ?? tab.panes[0];
        const route = resolveWorkspaceDestinationInstanceRoute(catalog, pane.target);
        const { destination, presentation } = route;
        const isSession = pane.target.kind === 'session' && typeof pane.target.params.id === 'string';
        const instance = readPresentation(tab, pane);
        const title = instance.title ?? t(route.href ? 'common.loading' : 'common.unavailable');
        const unavailable = route.href === null || (destination?.kind === 'plugin' && destination.availability === 'unavailable');
        const position = tab.panes.findIndex((item) => item.id === pane.id) + 1;
        const context = unavailable
            ? (destination?.kind === 'plugin' ? destination.unavailableCopy?.message : undefined) ?? t('phoneNav.rail.notAvailableTitle')
            : tab.panes.length > 1
                ? t('phoneNav.rail.paneOf', { position, total: tab.panes.length })
                : destination && destination.title !== title ? destination.title : null;
        return {
            ...tab,
            title,
            context,
            icon: isSession ? null : instance.icon ?? presentation?.icon ?? 'file',
            session: isSession ? { sessionId: pane.target.params.id, serverId: pane.target.params.serverId ?? null } : null,
            unavailable,
            pinned: tab.panes.some((item) => item.pinned),
            preview: tab.panes.some((item) => item.preview),
        };
    });
}

/**
 * On-demand snapshot of the phone's open workspace tabs using the exact same projection and
 * non-subscribing title owner (`readDestinationInstanceTitle`). Used by closed chrome surfaces
 * like the session switcher so they hold zero store/workspace/title subscriptions while idle.
 */
export function readPhoneWorkspaceTabsSnapshot(workspace: WorkspaceNavigationContextValue | null): readonly PhoneWorkspaceTab[] {
    const phone = workspace?.phone ?? null;
    const state = workspace?.state ?? null;
    if (!phone || !state) return NO_PHONE_TABS;
    const isSessionVisible = readSessionRecordingVisibility();
    const projected = projectVisiblePhoneWorkspaceTabs(state, isSessionVisible);
    if (projected.length === 0) return NO_PHONE_TABS;
    const catalog = phone.catalog ?? NO_CATALOG;
    const publishedTitles = workspace?.readDestinationTitles?.();
    return buildPhoneWorkspaceTabs(projected, catalog, (_tab, pane) => ({
        title: readDestinationInstanceTitle(catalog, pane.target, {
            publishedTitle: publishedTitles?.[pane.id],
            fallbackTitle: state.fallbackTitlesByTabId[pane.id],
        }),
        icon: readDestinationInstanceIcon(pane.target),
    }));
}

function usePhoneWorkspaceTabLayout(enabled = true) {
    const phone = useOptionalWorkspaceNavigation(value => enabled ? value?.phone ?? null : null);
    const state = useOptionalWorkspaceNavigation(value => enabled ? value?.state ?? null : null);
    const isSessionVisible = useSessionRecordingVisibility(phone !== null);
    const projected = React.useMemo(() => phone && state ? projectVisiblePhoneWorkspaceTabs(state, isSessionVisible) : NONE,
        [phone, state, isSessionVisible]);
    const focusedPaneId = phone?.onTab && state ? state.groups[state.focusedGroupId]?.activeTabId : undefined;
    const activeTab = focusedPaneId ? projected.find(tab => tab.panes.some(pane => pane.id === focusedPaneId)) : undefined;
    return { phone, state, projected, activeTab, railVisible: projected.length >= 2 };
}

/** The destination the rail presents, for a phone pane whose enclosing header mounts that rail. */
export function usePhoneWorkspaceRailActiveTarget(enabled: boolean) {
    const { activeTab, railVisible } = usePhoneWorkspaceTabLayout(enabled);
    return railVisible ? activeTab?.panes.find(pane => pane.id === activeTab.activeTabId)?.target ?? null : null;
}

/**
 * The phone's view of the canonical workspace owner: the same tab instances the desktop strip shows,
 * recomposed for one screen (a desktop split is one tab holding its panes). Not a store — every read
 * and write goes through `WorkspaceProvider`.
 *
 * `contentDemandKeys`: the tabs whose Session content this reader demands so they can be named (the
 * rail's mounted window); null for every tab (a page that lists them all). Titles of other tabs come
 * from content already held or the title saved with the layout.
 */
export function usePhoneWorkspaceTabs(contentDemandKeys: ReadonlySet<string> | null): PhoneWorkspaceTabs {
    const { phone, state, projected, activeTab, railVisible } = usePhoneWorkspaceTabLayout();
    const titleEntries = React.useMemo(() => (projected.length === 0 ? NO_ENTRIES : projected.flatMap((tab) => {
        const pane = tab.panes.find((item) => item.id === tab.activeTabId) ?? tab.panes[0];
        return [{ key: tab.id, instanceKey: pane.id, ref: pane.target, fallbackTitle: state?.fallbackTitlesByTabId[pane.id] }];
    })), [projected, state?.fallbackTitlesByTabId]);
    const catalog = phone?.catalog ?? null;
    const sources = useDestinationInstanceTitleSources(catalog ?? NO_CATALOG, titleEntries, contentDemandKeys);
    const titles = useDestinationInstanceTitleSnapshots(sources, titleEntries);
    const tabs = React.useMemo(
        (): readonly PhoneWorkspaceTab[] => buildPhoneWorkspaceTabs(projected, catalog ?? NO_CATALOG, (tab) => ({
            title: titles.get(tab.id), icon: sources.get(tab.id)?.icon,
        })),
        [catalog, projected, sources, titles],
    );
    return React.useMemo(() => ({
        available: phone !== null,
        tabs,
        railVisible,
        activeTabId: activeTab?.id ?? null,
        activate: phone?.activateTab ?? noop,
        close: phone?.closeTab ?? noop,
    }), [activeTab?.id, phone, railVisible, tabs]);
}

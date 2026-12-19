import * as React from 'react';
import type { DiscussionAnchorV1 } from '@happier-dev/protocol/discussions';

import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import {
    useCurrentRouteParamsSelector,
    useCurrentRoutePathnameSelector,
} from '@/components/appShell/workspace/currentRouteLocation';
import {
    useDestinationInstance,
    useHasDestinationRoute,
    type DestinationInstanceContextValue,
} from '@/components/appShell/workspace/destinationInstanceContext';
import {
    useWorkspaceFocusedRouteSelector,
    type WorkspaceFocusedRoute,
} from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { hrefForDestinationRef } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import type { DiscussionHomeAddress } from './discussionDetailsTarget';
import { buildDiscussionRouteHref, type DiscussionSourceSurface } from './discussionRoutes';
import { useOptionalDetailsTabOpener } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { useOptionalAppPaneContext } from '@/components/appShell/panes/AppPaneContext';
import { buildDetailsWorkspaceStateView } from '@/components/appShell/panes/details/workspace/detailsWorkspaceSelectors';
import { useDestinationPaneScopeId } from '@/components/appShell/workspace/DestinationInstanceHost';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { createSessionDiscussionDetailsTab } from '@/components/sessions/panes/details/sessionDetailsTabBuilders';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { useDeviceType } from '@/utils/platform/responsive';
import { randomUUID } from '@/platform/randomUUID';
import type { DiscussionDetailsTarget } from './discussionDetailsTarget';

export { buildDiscussionRouteHref, buildDiscussionsRouteHref } from './discussionRoutes';

const NO_FOCUSED_ROUTE: unique symbol = Symbol('no focused route');
const NO_DISCUSSION_ID: unique symbol = Symbol('no discussionId');
const sameRouteKey = <T,>(left: T, right: T) => Object.is(left, right);

function readRouteActiveDiscussionKey(
    pathname: string,
    params: Readonly<{ serverId?: string | string[]; discussionId?: string | string[] }>,
    serverId: string,
): string | null {
    if (params.serverId !== serverId) return null;
    if (pathname === '/discussions/new') return 'new';
    return pathname.startsWith('/discussions/') && typeof params.discussionId === 'string'
        ? params.discussionId
        : null;
}

function useNonHostedRouteActiveDiscussionKey(serverId: string, enabled: boolean): string | null {
    const selectFocused = React.useCallback(
        (route: WorkspaceFocusedRoute | null): string | null | typeof NO_FOCUSED_ROUTE => {
            if (!enabled) return null;
            if (!route) return NO_FOCUSED_ROUTE;
            const pathname = hrefForDestinationRef(route.catalog, route.target)?.split(/[?#]/, 1)[0] ?? '';
            return readRouteActiveDiscussionKey(pathname, route.target.params, serverId);
        },
        [enabled, serverId],
    );
    const focused = useWorkspaceFocusedRouteSelector(selectFocused);
    const selectFallbackPathKind = React.useCallback(
        (pathname: string): 'new' | 'discussion' | null =>
            !enabled ? null : pathname === '/discussions/new' ? 'new' : pathname.startsWith('/discussions/') ? 'discussion' : null,
        [enabled],
    );
    const selectFallbackParam = React.useCallback(
        (params: Readonly<Record<string, string | string[] | undefined>>): string | null | typeof NO_DISCUSSION_ID =>
            !enabled || params.serverId !== serverId
                ? null
                : typeof params.discussionId === 'string'
                    ? params.discussionId
                    : NO_DISCUSSION_ID,
        [enabled, serverId],
    );
    const fallbackPathKind = useCurrentRoutePathnameSelector(selectFallbackPathKind);
    const fallbackParam = useCurrentRouteParamsSelector(selectFallbackParam);
    if (!enabled) return null;
    if (focused !== NO_FOCUSED_ROUTE) return focused;
    if (fallbackParam === null) return null;
    if (fallbackPathKind === 'new') return 'new';
    return fallbackPathKind === 'discussion' && typeof fallbackParam === 'string' ? fallbackParam : null;
}

function useRouteActiveDiscussionKey(serverId: string, enabled: boolean): string | null {
    const hosted = useHasDestinationRoute();
    const selectHosted = React.useCallback(
        (instance: DestinationInstanceContextValue | null) =>
            enabled && instance ? readRouteActiveDiscussionKey(instance.pathname, instance.ref.params, serverId) : null,
        [enabled, serverId],
    );
    const hostedKey = useDestinationInstance(selectHosted, sameRouteKey);
    if (hosted) return hostedKey;
    // eslint-disable-next-line react-hooks/rules-of-hooks -- route ownership is stable for a mounted body.
    return useNonHostedRouteActiveDiscussionKey(serverId, enabled);
}

/** Home, People and Inbox open the same resource on every layout. */
export function useOpenDiscussion(input: Readonly<{
    address: DiscussionHomeAddress;
    anchor?: DiscussionAnchorV1;
    sourceSurface?: DiscussionSourceSurface;
    /** An explicit entry may seed its own fresh document before navigation. Never runs on mount. */
    prepareNewDraft?: (draftId: string) => void;
    /** A source modal retains the originating destination's pane occurrence. */
    paneScopeId?: string;
    /** `false` when the caller only invokes open actions and does not render active-row selection. */
    observeActiveKey?: boolean;
}>): Readonly<{
    openNewDiscussion: () => void;
    openDiscussion: (discussionId: string, title?: string | null, messageId?: string) => void;
    activeDiscussionKey: string | null;
}> {
    const router = useRouter();
    const { serverId } = input.address;
    const { anchor, sourceSurface, prepareNewDraft } = input;
    const observeActiveKey = input.observeActiveKey !== false;
    const deviceType = useDeviceType();
    const sessionId = anchor?.kind === 'session' ? anchor.sessionId : null;
    // Home/Inbox/phone callers do not require a pane host. An anchored desktop
    // entry uses the existing pane owner only when that host is available.
    const destinationScopeId = useDestinationPaneScopeId(sessionId ? createSessionPaneScopeId(sessionId, serverId) : '');
    const scopeId = input.paneScopeId ?? destinationScopeId;
    const openDetailsTab = useOptionalDetailsTabOpener(scopeId);
    const activeTabKey = useOptionalAppPaneContext(value => {
        if (!observeActiveKey || sessionId === null) return null;
        const details = value.state.scopes[scopeId]?.details;
        return details ? buildDetailsWorkspaceStateView(details).activeTabKey : null;
    }) ?? null;
    const inSessionPane = sessionId !== null && deviceType !== 'phone' && openDetailsTab !== null;
    const routeActiveDiscussionKey = useRouteActiveDiscussionKey(serverId, observeActiveKey && !inSessionPane);
    const prefix = sessionId ? `discussion:${sessionAddressKey({ serverId, sessionId })}:` : null;
    const tabKey = prefix && activeTabKey?.startsWith(prefix) ? activeTabKey.slice(prefix.length) : null;
    const activeDiscussionKey = !observeActiveKey
        ? null
        : inSessionPane
            ? tabKey?.startsWith('new:') ? 'new' : tabKey
            : routeActiveDiscussionKey;
    const openTarget = React.useCallback((target: DiscussionDetailsTarget, title?: string | null) => {
        if (inSessionPane && sessionId && openDetailsTab) {
            openDetailsTab(createSessionDiscussionDetailsTab({ ...target, address: { serverId, sessionId }, title }), { intent: 'preview' });
        } else {
            router.push(buildDiscussionRouteHref({ target, sourceSurface }) as Href);
        }
    }, [inSessionPane, openDetailsTab, router, serverId, sessionId, sourceSurface]);
    const actions = React.useMemo(() => ({
        openNewDiscussion: () => {
            const draftId = randomUUID();
            prepareNewDraft?.(draftId);
            openTarget({ kind: 'new', address: { serverId }, draftId, ...(anchor ? { anchor } : {}) });
        },
        openDiscussion: (discussionId: string, title?: string | null, messageId?: string) => openTarget({
            kind: 'discussion', address: { serverId }, discussionId, ...(messageId ? { messageId } : {}),
        }, title),
    }), [anchor, openTarget, prepareNewDraft, serverId]);
    return React.useMemo(() => ({ ...actions, activeDiscussionKey }), [actions, activeDiscussionKey]);
}

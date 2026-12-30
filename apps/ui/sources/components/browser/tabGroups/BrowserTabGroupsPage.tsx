import type { BrowserBridgeTabGroupSummaryV1 } from '@happier-dev/protocol/actions/browserBridgeActions';
import type { BrowserDaemonViewV1 } from '@happier-dev/protocol/browser/control/v1';
import type { BrowserEventV1 } from '@happier-dev/protocol/browser/events/v1';
import { useOptionalPluginUiScrollActivityTracker } from '@happier-dev/plugin-ui/advanced';
import * as React from 'react';
import type { View } from 'react-native';

import { useDestinationPageTitle } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { buildSessionDestinationRouteHref } from '@/components/workspaceCockpit/session/sessionCockpitNavigation';
import { useMobileWorkspaceExperienceState } from '@/components/workspaceCockpit/useMobileWorkspaceExperienceState';
import { useBrowserStreamedSurfaceRuntime } from '@/components/browser/streamed/useBrowserStreamedSurfaceRuntime';
import { ItemList } from '@/components/ui/lists/ItemList';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useMeasuredNearViewport } from '@/components/widgets/nearViewport';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { applyBrowserControlEvent, createBrowserControlState } from '@/sync/domains/browser/control/reducer';
import { readChromeTabEnd } from '@/sync/domains/browser/control/chromeTabEnd';
import type { BrowserControlState } from '@/sync/domains/browser/control/state';
import { t } from '@/text';
import { useHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';

import { BrowserTabGroupsView, TabGroupCardView } from './BrowserTabGroupsView';
import { useBrowserBridgeStatus, type BrowserBridgeActionExecutor } from './useBrowserBridgeStatus';

const EMPTY_GROUPS: readonly BrowserBridgeTabGroupSummaryV1[] = [];

type BrowserTabGroupView = Readonly<{ browserSessionId: string; viewId: string }>;

type BrowserTabGroupsSource = Readonly<{
    serverId: string | null;
    machineId: string | null;
    machineName: string;
    executeAction?: BrowserBridgeActionExecutor;
}>;

/** The Session's own Tab groups page: the shared body under this page's title. */
export function BrowserTabGroupsPage(props: BrowserTabGroupsSource & Readonly<{
    /** The Session whose browser opened this page. */
    sessionId: string;
}>): React.ReactElement {
    useDestinationPageTitle(t('browserPresence.tabGroups.title'));
    return <ItemList testID="browser-tab-groups"><BrowserTabGroupsBody {...props} /></ItemList>;
}

/**
 * The person's Chrome on one Machine (lab 1208): every Happier tab group with its live page, the
 * facts the extension popup shows on the computer, and the way into each group's Session.
 *
 * The bridge supplies the groups and each card's page stream supplies its live picture.
 * While Chrome is away the page keeps the groups and the last pictures it already has, and says how old they are.
 */
export function BrowserTabGroupsBody(props: BrowserTabGroupsSource & Readonly<{
    /** Opened from a Session; the Machine page has none. */
    sessionId?: string;
    underPageHead?: boolean;
}>): React.ReactElement {
    const presented = useLayoutPresentationActive();
    const viewed = useHostActivelyViewed();
    const { bridge, automationAvailable, presentation, lastConnected } = useBrowserBridgeStatus({
        enabled: presented && viewed,
        machineId: props.machineId, serverId: props.serverId, sessionId: props.sessionId, executeAction: props.executeAction,
    });
    const { push } = useRouter();
    const { cockpitEnabled } = useMobileWorkspaceExperienceState();
    const openLiveView = React.useCallback((sessionId: string, view: BrowserTabGroupView) => {
        push(buildSessionDestinationRouteHref({
            sessionId, serverId: props.serverId, cockpitEnabled, surface: 'browser', rightTabId: 'browser',
            query: { browserSessionId: view.browserSessionId, browserViewId: view.viewId },
        }) as Href);
    }, [cockpitEnabled, props.serverId, push]);
    const connected = presentation.kind === 'connected';
    const groups = lastConnected?.groups ?? EMPTY_GROUPS;
    const seenAtMs = connected ? null : lastConnected?.atMs ?? null;

    return <BrowserTabGroupsView bridge={bridge} automationAvailable={automationAvailable} presentation={presentation} machineName={props.machineName} groups={groups}
        underPageHead={props.underPageHead}
        renderGroup={group => <TabGroupCard group={group} serverId={props.serverId} machineId={props.machineId}
            seenAtMs={seenAtMs} viewed={viewed} openLiveView={openLiveView} />} />;
}

type TabGroupPageInput = Readonly<{
    browserSessionId: string; serverId: string | null; machineId: string | null; enabled: boolean;
}>;

function selectGroupPreview(control: BrowserControlState, previousViewId: string | null) {
    const prior = previousViewId ? control.viewsById[previousViewId] : undefined;
    const previous = prior?.adapterKind === 'userBrowserExtension' ? prior : undefined;
    const live = previous && readChromeTabEnd(previous) === null ? previous
        : Object.values(control.viewsById).find(view => view.adapterKind === 'userBrowserExtension' && readChromeTabEnd(view) === null);
    return { control, viewId: live?.viewId ?? previous?.viewId ?? null };
}

/** The group's page as the daemon streams it, watched without taking part: no input, no controls. */
function useTabGroupPage(input: TabGroupPageInput) {
    const [preview, setPreview] = React.useState(() => ({ control: createBrowserControlState(), viewId: null as string | null }));
    const onBrowserEvent = React.useCallback((event: BrowserEventV1) => {
        if (event.browserSessionId !== input.browserSessionId) return;
        setPreview(current => {
            // A managed opening under an existing ID replaces that binding in discovery.
            if (event.kind === 'viewOpened' && event.adapterKind !== 'userBrowserExtension'
                && !current.control.viewsById[event.viewId]) return current;
            const control = applyBrowserControlEvent(current.control, event);
            if (control === current.control) return current;
            return selectGroupPreview(control, current.viewId);
        });
    }, [input.browserSessionId]);
    const onDiscoveredViews = React.useCallback((views: readonly BrowserDaemonViewV1[]) => {
        const personalIds = new Set(views.filter(view => view.adapterKind === 'userBrowserExtension').map(view => view.viewId));
        setPreview(current => {
            const entries = Object.entries(current.control.viewsById);
            const retained = entries.filter(([viewId, view]) => view.adapterKind === 'userBrowserExtension' && personalIds.has(viewId));
            if (retained.length === entries.length) return current;
            const viewsById = Object.fromEntries(retained);
            const control = { ...current.control, viewsById, currentTarget: retained.at(-1)?.[1].target ?? null };
            return selectGroupPreview(control, current.viewId);
        });
    }, []);
    const view = preview.viewId ? preview.control.viewsById[preview.viewId] ?? null : null;
    const runtime = useBrowserStreamedSurfaceRuntime({
        view,
        browserSessionId: input.browserSessionId, machineId: input.machineId, serverId: input.serverId,
        interactionEnabled: false, retainPictureWithoutStream: true, enabled: input.enabled, onBrowserEvent, onDiscoveredViews,
    });
    return {
        pictureUrl: runtime?.playerState?.lastFrameUrl ?? null,
        liveView: view && readChromeTabEnd(view) === null ? view : null,
    };
}

const TabGroupCard = React.memo(function TabGroupCard(props: Readonly<{
    group: BrowserBridgeTabGroupSummaryV1;
    serverId: string | null;
    machineId: string | null;
    seenAtMs: number | null;
    viewed: boolean;
    openLiveView: (sessionId: string, view: BrowserTabGroupView) => void;
}>) {
    const { browserSessionId, sessionId } = props.group;
    const { serverId } = props;
    const navigateToSession = useNavigateToSession();
    const tracker = useOptionalPluginUiScrollActivityTracker();
    const presented = useLayoutPresentationActive();
    const node = React.useRef<View>(null);
    const { near, measure } = useMeasuredNearViewport(tracker, node, presented, browserSessionId);
    const { pictureUrl, liveView } = useTabGroupPage({ browserSessionId, serverId, machineId: props.machineId, enabled: near && presented && props.viewed });
    const { openLiveView, seenAtMs } = props;
    const open = React.useCallback(() => {
        if (!sessionId) return;
        if (seenAtMs === null && liveView) openLiveView(sessionId, liveView);
        else void navigateToSession(sessionId, { serverId });
    }, [liveView, navigateToSession, openLiveView, seenAtMs, serverId, sessionId]);
    return <TabGroupCardView group={props.group} seenAtMs={seenAtMs} pictureUrl={pictureUrl}
        cardRef={node} onLayout={measure} onOpen={sessionId ? open : undefined} />;
});

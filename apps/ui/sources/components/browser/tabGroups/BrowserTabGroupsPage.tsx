import type { BrowserBridgeTabGroupSummaryV1 } from '@happier-dev/protocol/actions/browserBridgeActions';
import type { BrowserEventV1 } from '@happier-dev/protocol/browser/events/v1';
import { useOptionalPluginUiScrollActivityTracker } from '@happier-dev/plugin-ui/advanced';
import * as React from 'react';
import type { View } from 'react-native';

import { useDestinationPageTitle } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useBrowserStreamedSurfaceRuntime } from '@/components/browser/streamed/useBrowserStreamedSurfaceRuntime';
import { ItemList } from '@/components/ui/lists/ItemList';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useMeasuredNearViewport } from '@/components/widgets/nearViewport';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { applyBrowserControlEvent, createBrowserControlState } from '@/sync/domains/browser/control/reducer';
import { selectActiveBrowserView } from '@/sync/domains/browser/shell';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { useHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';

import { BrowserTabGroupsView, TabGroupCardView } from './BrowserTabGroupsView';
import { useBrowserBridgeStatus, type BrowserBridgeActionExecutor } from './useBrowserBridgeStatus';

const EMPTY_GROUPS: readonly BrowserBridgeTabGroupSummaryV1[] = [];

/**
 * A phone's view of the person's Chrome on one Machine (lab 1208): every Happier tab group with its live page, the
 * facts the extension popup shows on the computer, and the way into each group's Session.
 *
 * The groups are the bridge's answer; each card's page stream also says when they moved, which is what re-reads them.
 * While Chrome is away the page keeps the groups and the last pictures it already has, and says how old they are.
 */
export function BrowserTabGroupsPage(props: Readonly<{
    /** The Session whose browser opened this page; its own Chrome group is watched before it exists. */
    sessionId: string;
    serverId: string | null;
    machineId: string | null;
    machineName: string;
    executeAction?: BrowserBridgeActionExecutor;
}>): React.ReactElement {
    useDestinationPageTitle(t('browserPresence.tabGroups.title'));
    const presented = useLayoutPresentationActive();
    const viewed = useHostActivelyViewed();
    const { bridge, phase, failure, refresh, installHost } = useBrowserBridgeStatus({
        enabled: presented && viewed,
        machineId: props.machineId, serverId: props.serverId, sessionId: props.sessionId, executeAction: props.executeAction,
    });
    const liveGroups = bridge?.status === 'connected' ? bridge.groups ?? EMPTY_GROUPS : null;
    const [lastSeen, setLastSeen] = React.useState<Readonly<{ groups: readonly BrowserBridgeTabGroupSummaryV1[]; atMs: number }> | null>(null);
    React.useEffect(() => {
        if (liveGroups) setLastSeen({ groups: liveGroups, atMs: Date.now() });
    }, [liveGroups]);
    const groups = liveGroups ?? lastSeen?.groups ?? EMPTY_GROUPS;
    const seenAtMs = liveGroups ? null : lastSeen?.atMs ?? null;

    return <ItemList testID="browser-tab-groups">
        <BrowserTabGroupsView bridge={bridge} phase={phase} machineName={props.machineName} groups={groups}
            failureReason={failure ? presentActionExecutionFailure(failure, undefined, { closedCodesOnly: true }).reason : null} onRetry={refresh} onConnect={installHost}
            renderGroup={group => <TabGroupCard group={group} serverId={props.serverId} machineId={props.machineId}
                seenAtMs={seenAtMs} onFactsMoved={refresh} />} />
        {liveGroups && !liveGroups.some(group => group.browserSessionId === props.sessionId)
            ? <TabGroupWatch browserSessionId={props.sessionId} serverId={props.serverId} machineId={props.machineId} onFactsMoved={refresh} /> : null}
    </ItemList>;
}

type TabGroupPageInput = Readonly<{
    browserSessionId: string; serverId: string | null; machineId: string | null; enabled?: boolean; onFactsMoved: () => void;
}>;

/** The group's page as the daemon streams it, watched without taking part: no input, no controls. */
function useTabGroupPage(input: TabGroupPageInput) {
    const [state, setState] = React.useState(createBrowserControlState);
    const onFactsMoved = input.onFactsMoved;
    const onBrowserEvent = React.useCallback((event: BrowserEventV1) => {
        setState(current => applyBrowserControlEvent(current, event));
        onFactsMoved();
    }, [onFactsMoved]);
    return useBrowserStreamedSurfaceRuntime({
        view: selectActiveBrowserView(state, input.browserSessionId),
        browserSessionId: input.browserSessionId, machineId: input.machineId, serverId: input.serverId,
        interactionEnabled: false, enabled: input.enabled !== false, onBrowserEvent,
    })?.playerState ?? null;
}

/** This Session has no group yet: the same watch says when its agent opens the first one. */
function TabGroupWatch(props: TabGroupPageInput): null {
    useTabGroupPage(props);
    return null;
}

const TabGroupCard = React.memo(function TabGroupCard(props: Readonly<{
    group: BrowserBridgeTabGroupSummaryV1;
    serverId: string | null;
    machineId: string | null;
    seenAtMs: number | null;
    onFactsMoved: () => void;
}>) {
    const { browserSessionId, sessionId } = props.group;
    const { serverId } = props;
    const navigateToSession = useNavigateToSession();
    const tracker = useOptionalPluginUiScrollActivityTracker();
    const presented = useLayoutPresentationActive();
    const node = React.useRef<View>(null);
    const { near, measure } = useMeasuredNearViewport(tracker, node, presented, browserSessionId);
    const page = useTabGroupPage({ browserSessionId, serverId, machineId: props.machineId, enabled: near && presented, onFactsMoved: props.onFactsMoved });
    const open = React.useCallback(() => { if (sessionId) void navigateToSession(sessionId, { serverId }); }, [navigateToSession, serverId, sessionId]);
    return <TabGroupCardView group={props.group} seenAtMs={props.seenAtMs} pictureUrl={page?.lastFrameUrl ?? null}
        cardRef={node} onLayout={measure} onOpen={sessionId ? open : undefined} />;
});

import * as React from 'react';
import { Platform } from 'react-native';
import { useLaunchCurtainState } from '@/boot/launchCurtain';
import { readHomeArrival, subscribeHomeArrival } from '@/components/hub/homeArrival';
import { useWorkspaceNavigationActive } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { tryRenderWebPortal } from '@/components/ui/popover/portal';
import { MobileBottomChromeHost } from './MobileBottomChromeHost';
import { VoicePresenceAppShellMount } from '@/components/voice/presence/VoicePresenceAppShellMount';
import { useCurrentRoutePathnameSelector } from '@/components/appShell/workspace/currentRouteLocation';
import { resolveDesktopWindowContext } from '@/desktop/window/isDesktopAuxiliaryWindowContext';
import { isTerminalConnectWebPathname } from '@/utils/path/terminalConnectUrl';

/**
 * Where the one bottom-chrome host mounts: `shell` beside the workspace shell, `route` in the app's route layout.
 * On web, while the workspace leads, the shell paints the page from the main bundle, but the route layout commits
 * only once the router's lazily loaded route chunks resolve (the production export loads routes asynchronously):
 * seconds after the page shows, so a composer painted without its bar's room rose 56 px when the bar arrived (K01,
 * 3 of 3 cold 390 loads on cut 53). There the host mounts with the shell. Natively, and on web without a workspace,
 * it stays in the route layout.
 */
export type MobileBottomChromeSite = 'shell' | 'route';

const WebFloatingVoicePresence = React.memo(function WebFloatingVoicePresence(): React.ReactElement | null {
    const isTerminalConnect = useCurrentRoutePathnameSelector(isTerminalConnectWebPathname);
    if (isTerminalConnect) return null;
    return <VoicePresenceAppShellMount />;
});

/** Keep Voice's existing primary-window and terminal-route exclusions at its selected mount site. */
const FloatingVoicePresence = React.memo(function FloatingVoicePresence(): React.ReactElement | null {
    if (resolveDesktopWindowContext().role !== 'primary') return null;
    if (Platform.OS !== 'web') return <VoicePresenceAppShellMount />;
    return <WebFloatingVoicePresence />;
});

/** Home is still behind Welcome: it waits, or its move has not drawn its first frame. */
function isBehindWelcome(): boolean {
    const arrival = readHomeArrival();
    return arrival.phase === 'waiting' || arrival.phase === 'failed' || (arrival.phase === 'moving' && arrival.epoch === null);
}

export function MobileBottomChromePortal(props: Readonly<{ site: MobileBottomChromeSite }>): React.ReactElement | null {
    // This web portal sits outside the stacking context of the curtain, and of Welcome while Home loads behind it.
    // Release it with the fade of the one, or the move of the other.
    const behindWelcome = React.useSyncExternalStore(subscribeHomeArrival, isBehindWelcome, isBehindWelcome) && Platform.OS === 'web';
    const contentHidden = useLaunchCurtainState() === 'up' || behindWelcome;
    const shellHolds = useWorkspaceNavigationActive() && Platform.OS === 'web';
    if ((props.site === 'shell') !== shellHolds) return null;
    // The retained navigator is hidden while the workspace owns the visible session.
    // Keep its single bottom-chrome host visible and in the same React registry.
    const chrome = <><MobileBottomChromeHost contentHidden={contentHidden} /><FloatingVoicePresence /></>;
    return <>{tryRenderWebPortal({
        shouldPortalWeb: Platform.OS === 'web',
        portalTargetOnWeb: 'body',
        modalPortalTarget: null,
        getBoundaryDomElement: () => null,
        content: chrome,
    }) ?? chrome}</>;
}

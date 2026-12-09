import * as React from 'react';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { desktopHostKind, getDesktopHostWindowLabel, invokeDesktopHost, listenDesktopHostEvent } from '@/utils/platform/desktopHost';
import { resolveDesktopWindowContext } from './isDesktopAuxiliaryWindowContext';
import { fireAndForget } from '@/utils/system/fireAndForget';

type HomeResponder = Readonly<{ homeId: string; accountId: string; windowId: string }>;

function isWindowHomeResponder(
    responders: readonly HomeResponder[],
    scope: Readonly<{ serverId: string; accountId: string }> | null,
    windowId: string | undefined,
): boolean {
    if (!scope || !windowId) return false;
    return responders.some(
        responder => responder.homeId === scope.serverId
            && responder.accountId === scope.accountId
            && responder.windowId === windowId,
    );
}

/** Tauri live-window order selects the responder; other hosts retain their primary realm. */
export function useDesktopHomeResponder(): boolean {
    const scope = useActiveServerAccountScope();
    const context = resolveDesktopWindowContext();
    const multiwindow = desktopHostKind() === 'tauri';
    const windowId = multiwindow ? getDesktopHostWindowLabel()?.replace(/^destination_/u, '') : undefined;
    const scopeRef = React.useRef(scope);
    scopeRef.current = scope;
    const respondersRef = React.useRef<readonly HomeResponder[]>([]);
    const publishedVersionRef = React.useRef(0);
    const listenerReadyRef = React.useRef<Promise<void>>(Promise.resolve());
    const [isResponder, setIsResponder] = React.useState(false);
    const isResponderRef = React.useRef(false);
    isResponderRef.current = isResponder;
    const publishIsResponder = React.useCallback((next: boolean) => {
        if (next === isResponderRef.current) return;
        isResponderRef.current = next;
        setIsResponder(next);
    }, []);

    React.useEffect(() => {
        if (!multiwindow || context.role === 'presenter' || context.chrome !== 'full') return;
        let current = true;
        let stop: (() => void) | undefined;
        const ready = (async () => {
            stop = await listenDesktopHostEvent<readonly HomeResponder[]>('desktopAppWindow://responders', snapshot => {
                publishedVersionRef.current += 1;
                respondersRef.current = snapshot;
                if (current) publishIsResponder(isWindowHomeResponder(snapshot, scopeRef.current, windowId));
            });
            if (!current) { stop(); return; }
        })();
        listenerReadyRef.current = ready;
        fireAndForget(ready, { tag: 'desktop.homeResponder.listen' });
        return () => { current = false; stop?.(); };
    }, [multiwindow, context.role, context.chrome, publishIsResponder, windowId]);

    React.useEffect(() => {
        if (!multiwindow || context.role === 'presenter' || context.chrome !== 'full') return;
        let current = true;
        const versionAtStart = publishedVersionRef.current;
        publishIsResponder(isWindowHomeResponder(respondersRef.current, scope, windowId));
        fireAndForget((async () => {
            await listenerReadyRef.current;
            if (!current) return;
            const snapshot = await invokeDesktopHost<readonly HomeResponder[]>('desktop_app_window_responders',
                context.role === 'primary' ? { homeId: scope?.serverId ?? null, accountId: scope?.accountId ?? null } : undefined);
            if (current && publishedVersionRef.current === versionAtStart) {
                respondersRef.current = snapshot;
                publishIsResponder(isWindowHomeResponder(snapshot, scopeRef.current, windowId));
            }
        })(), { tag: 'desktop.homeResponder' });
        return () => { current = false; };
    }, [multiwindow, context.role, context.chrome, publishIsResponder, scope?.serverId, scope?.accountId, windowId]);

    // The primary renderer publishes its Home scope through the responder command.
    // Withdraw it when the authenticated runtime leaves so another window can respond.
    React.useEffect(() => {
        if (!multiwindow || context.role !== 'primary' || context.chrome !== 'full') return;
        return () => {
            fireAndForget(invokeDesktopHost('desktop_app_window_responders', {
                homeId: null,
                accountId: null,
            }), { tag: 'desktop.homeResponder.withdraw' });
        };
    }, [multiwindow, context.role, context.chrome]);

    if (!multiwindow) return context.role === 'primary';
    if (!scope) return false;
    return isResponder;
}

import * as React from 'react';
import { Linking, Platform } from 'react-native';
import { captureActiveServerAccountScopeLifetime, type ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { readNativeAppLinkLocation } from '@/utils/url/nativeAppLink';
import { desktopHostKind } from '@/utils/platform/desktopHost';
import { usePathname } from '@/components/appShell/workspace/destinationRoute';

export type StagePluginPageExplicitHref = (href: string, lifetime?: ActiveServerAccountScopeLifetime | null) => boolean;

const subscribeNoPending = () => () => {};
const returnFalse = () => false;

function readWebDocumentHref(): string | null {
    return Platform.OS === 'web' && typeof window !== 'undefined'
        ? `${window.location.pathname}${window.location.search}` : null;
}

/** Observe explicit platform ingress, never URL restoration or route changes. */
export function usePluginPageIngress(stage: StagePluginPageExplicitHref, enabled: boolean): void {
    const stageRef = React.useRef(stage);
    stageRef.current = stage;
    // Capture the document address before a child's router layout effect can rewrite it.
    const documentHref = enabled ? readWebDocumentHref() : null;
    React.useEffect(() => {
        if (!enabled) return;
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (Platform.OS === 'web') {
            // Desktop IPC already delivers the native startup/live URL; it is
            // not a second fresh browser-document open.
            if (desktopHostKind() === 'tauri') return;
            const entry = typeof window !== 'undefined'
                ? window.performance?.getEntriesByType?.('navigation')[0] : undefined;
            if (documentHref && entry && 'type' in entry && entry.type === 'navigate') {
                stageRef.current(documentHref, lifetime);
            }
            return;
        }
        let disposed = false;
        let receivedLiveUrl = false;
        const subscription = Linking.addEventListener('url', event => {
            receivedLiveUrl = true;
            const href = readNativeAppLinkLocation(event.url);
            if (href) stageRef.current(href);
        });
        void Linking.getInitialURL().then(url => {
            if (disposed || receivedLiveUrl || !url) return;
            const href = readNativeAppLinkLocation(url);
            if (href) stageRef.current(href, lifetime);
        }).catch(() => {});
        return () => { disposed = true; subscription.remove(); };
        // Platform ingress is subscribed once per owning app scope. Catalog/route
        // changes reconcile the existing pending slot, not the OS startup snapshot.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [enabled]);
}

function PluginPageLocationObserver(props: Readonly<{
    pathnameRef: React.MutableRefObject<string>;
    retireUnmatchedLocation: (href: string) => void;
    observeDeparture: boolean;
}>): null {
    const { pathnameRef, retireUnmatchedLocation, observeDeparture } = props;
    const pathname = usePathname();
    pathnameRef.current = pathname;
    // Capture the document address before a child's router layout effect can rewrite it.
    const documentHref = observeDeparture ? readWebDocumentHref() : null;
    const currentHref = documentHref ?? pathname;
    React.useEffect(() => {
        if (!observeDeparture) return;
        // Only an address unchanged through this commit proves a departure.
        // A child layout can reconcile a temporary parent URL back to the
        // still-current source page while its replacement open is in flight.
        // Startup provenance below keeps the original document address.
        const committedHref = readWebDocumentHref() ?? currentHref;
        if (committedHref !== currentHref) return;
        retireUnmatchedLocation(committedHref);
    }, [currentHref, observeDeparture, retireUnmatchedLocation]);
    return null;
}

/**
 * Leaf route observer for `PluginPageLaunchInputScope`: on web, subscribes to
 * `usePathname()` only while a staged launch input is pending departure check
 * (0 renders on normal session-to-session navigation). On native, keeps
 * `pathnameRef` current for origin capture and retires staged launches on
 * committed departure without re-rendering the root `PluginPageLaunchInputScope`.
 */
export function PluginPageLocationObserverGate(props: Readonly<{
    pathnameRef: React.MutableRefObject<string>;
    retireUnmatchedLocation: (href: string) => void;
    observeDeparture: boolean;
    subscribePending: (listener: () => void) => () => void;
    hasPending: () => boolean;
}>): React.ReactElement | null {
    const isWeb = Platform.OS === 'web';
    const observeWebPending = isWeb && props.observeDeparture;
    const pending = React.useSyncExternalStore(
        observeWebPending ? props.subscribePending : subscribeNoPending,
        observeWebPending ? props.hasPending : returnFalse,
        observeWebPending ? props.hasPending : returnFalse,
    );
    if (isWeb && (!props.observeDeparture || !pending)) return null;
    return React.createElement(PluginPageLocationObserver, {
        pathnameRef: props.pathnameRef,
        retireUnmatchedLocation: props.retireUnmatchedLocation,
        observeDeparture: props.observeDeparture,
    });
}

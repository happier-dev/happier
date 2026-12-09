import * as React from 'react';

// The Expo URL mirror is a platform boundary. Workspace state, transports,
// catalog admission and the draft decision all remain production code.
const subscribers = new Set<() => void>();
const changed = () => subscribers.forEach(listener => listener());
export const router = {
    replace: (href: string) => { history.replaceState(null, '', href); changed(); },
    push: (href: string) => { history.pushState(null, '', href); changed(); },
    back: () => history.back(),
    canGoBack: () => history.length > 1,
};
export const useRouter = () => router;
export function usePathname() {
    return React.useSyncExternalStore(listener => { subscribers.add(listener); return () => subscribers.delete(listener); }, () => location.pathname);
}
export function useSegments() {
    const pathname = usePathname();
    return React.useMemo(() => pathname.split('/').filter(Boolean), [pathname]);
}
const emptyParams = {};
export const useGlobalSearchParams = () => emptyParams;
export const useLocalSearchParams = useGlobalSearchParams;
export const useNavigation = () => null;
export const useFocusEffect = React.useEffect;
export function installUrlMirror() {
    // SDK58 reconstructs an unknown history entry from its URL instead of resetting it.
    window.addEventListener('popstate', changed);
}

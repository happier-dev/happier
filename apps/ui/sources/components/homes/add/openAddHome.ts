import type { ImperativeRouter } from 'expo-router';

import { getCurrentAuth } from '@/auth/context/currentAuth';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import type { AddHomePath } from './addHomeFlowModel';
import { presentAddHomeSheet } from './presentAddHomeSheet';

/**
 * One entry decision for Home connection. Signed in, Add a Home is the flow sheet over the page that opened it (a route
 * that only forwards, `replace`, lands on Settings → Homes under it); a named Home to connect at once (`auto`) keeps
 * its route. Signed out, it is the welcome's Home step; an already-open welcome keeps its in-pane navigation.
 */
export function openAddHome(router: Pick<ImperativeRouter, 'push' | 'replace'>, options: Readonly<{
    replace?: boolean;
    address?: string;
    returnToOpener?: boolean;
    auto?: boolean;
    source?: 'notification';
    path?: AddHomePath;
    onWelcomeHomeStep?: () => void;
    /**
     * The caller's Account presentation (`useAuth().isAuthenticated`). A route that forwards on mount passes it: on a
     * cold launch the route mounts in the Account provider's first commit, before `getCurrentAuth()` is published.
     */
    signedIn?: boolean;
}> = {}): void {
    const signedIn = options.signedIn ?? getCurrentAuth()?.isAuthenticated === true;
    if (!signedIn && options.onWelcomeHomeStep) {
        options.onWelcomeHomeStep();
        return;
    }
    if (signedIn && !options.auto) {
        if (options.replace) router.replace(SETTINGS_ROUTES.servers as Parameters<ImperativeRouter['replace']>[0]);
        presentAddHomeSheet({ initialPath: options.path, initialAddress: options.address, returnToOpener: options.returnToOpener });
        return;
    }
    const query = new URLSearchParams();
    if (!signedIn) query.set('step', 'home');
    if (options.address) query.set(signedIn ? 'address' : 'server', options.address);
    if (signedIn) {
        query.set('auto', '1');
        if (options.source) query.set('source', options.source);
        if (options.path) query.set('path', options.path);
    }
    const search = query.toString();
    const href = `${signedIn ? SETTINGS_ROUTES.serversAdd : '/'}${search ? `?${search}` : ''}`;
    if (options.replace) router.replace(href as Parameters<ImperativeRouter['replace']>[0]);
    else router.push(href as Parameters<ImperativeRouter['push']>[0]);
}

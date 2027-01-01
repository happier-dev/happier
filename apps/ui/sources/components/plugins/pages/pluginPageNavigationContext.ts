import { createContext, useContext, useLayoutEffect } from 'react';
import type { PluginUiPageNavigationProjectionV1 } from '@happier-dev/protocol/plugins/ui/pageNavigation';
import type { SurfaceContext } from '@happier-dev/plugin-sdk/ui';

/** The existing context factory carries this same projection to both physical renderers. */
export const PluginPageNavigationContext = createContext<PluginUiPageNavigationProjectionV1 | null>(null);

/** A page companion's opener: the page's launch input and current location, provided only around that companion. */
export type PluginCompanionOpenedFrom = NonNullable<SurfaceContext['openedFrom']>;
export const PluginCompanionOpenedFromContext = createContext<PluginCompanionOpenedFrom | null>(null);

/**
 * What a `canvas` page draws in its own header for the host: the Machine chip's words (`page.machine`) and whether the
 * host has a way back (`page.back`). Provided only around a canvas page.
 */
export type PluginPageCanvasChrome = Pick<NonNullable<SurfaceContext['page']>, 'machine' | 'back' | 'headerEndInsetPx'>;
export const PluginPageCanvasChromeContext = createContext<PluginPageCanvasChrome | null>(null);

export const PluginPageMachineUnreadContext = createContext<((unread: boolean) => void) | null>(null);

/**
 * A place in a page whose data never comes through the page's chosen Machine (the Home answers, or the record names its
 * own Machine): its chip then stands in the header only while a person has to act on it.
 */
export function usePluginPageMachineUnread(unread: boolean): void {
    const publish = useContext(PluginPageMachineUnreadContext);
    useLayoutEffect(() => {
        if (!publish || !unread) return;
        publish(true);
        return () => publish(false);
    }, [publish, unread]);
}

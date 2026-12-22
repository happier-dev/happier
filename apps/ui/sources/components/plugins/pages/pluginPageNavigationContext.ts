import { createContext } from 'react';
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

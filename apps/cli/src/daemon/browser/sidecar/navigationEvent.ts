import type { BrowserEventV1 } from '@happier-dev/protocol';
import { BrowserNavigationStateChangedEventV1Schema } from '@happier-dev/protocol/browser/events/v1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { BrowserSidecarNavigationState } from './controlAdapter';

export type BrowserNavigationEvent = Extract<BrowserEventV1, { kind: 'navigationStateChanged' }>;

/**
 * Page script can copy entered material into title or a navigation URL. Public events,
 * inventories and command results share this projection; private target proof/human
 * capture continue to read the unmodified engine state through getNavigationState.
 */
export function projectBrowserNavigationEvent(input: Readonly<{
    view: Readonly<{ browserSessionId: string; viewId: string }>;
    state: BrowserSidecarNavigationState;
    observationHeld: boolean;
    previous?: BrowserNavigationEvent;
    nextEventId: () => string;
}>): BrowserNavigationEvent {
    const { view, previous } = input;
    const state = input.observationHeld
        ? { navigationGeneration: input.state.navigationGeneration, loadingState: input.state.loadingState,
            canGoBack: input.state.canGoBack, canGoForward: input.state.canGoForward }
        : input.state;
    const projection = { kind: 'navigationStateChanged', eventId: previous?.eventId ?? '',
        browserSessionId: view.browserSessionId, viewId: view.viewId, occurredAt: previous?.occurredAt ?? 0, ...state };
    if (previous && sameStrictJsonValue(previous, projection)) return previous;
    // Discovery and command responses read the same published fact as live metadata. A read
    // must not mint another event identity or timestamp for unchanged navigation.
    return BrowserNavigationStateChangedEventV1Schema.parse({ ...projection, eventId: input.nextEventId(), occurredAt: Date.now() });
}

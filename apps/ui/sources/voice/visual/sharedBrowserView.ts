import * as React from 'react';
import type { VoiceVisualSelection } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import {
    readRegisteredBrowserRuntimeControlAdapter, subscribeRegisteredBrowserViews,
} from '@/sync/domains/browser/actions/runtimeControlRegistry';

type SharedTab = Pick<VoiceVisualSelection, 'accountScope' | 'target'>;

/** What the shared tab shows now. It can have gone on to another page since it was shared. */
export function readSharedBrowserView({ accountScope, target: { browserSessionId, viewId } }: SharedTab) {
    return readRegisteredBrowserRuntimeControlAdapter(browserSessionId, viewId, accountScope)?.readState()?.viewsById[viewId] ?? null;
}

export function useSharedBrowserView(tab: SharedTab) {
    const read = () => readSharedBrowserView(tab);
    return React.useSyncExternalStore(subscribeRegisteredBrowserViews, read, read);
}

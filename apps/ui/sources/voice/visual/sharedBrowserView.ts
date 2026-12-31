import * as React from 'react';
import type { VoiceVisualSelection } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import {
    readRegisteredBrowserRuntimeControlAdapter, subscribeRegisteredBrowserViews,
} from '@/sync/domains/browser/actions/runtimeControlRegistry';

import { formatBrowserDisplayUrl, selectBrowserViewDisplayHost } from '@/sync/domains/browser/shell';
import { t } from '@/text';

type SharedTab = Pick<VoiceVisualSelection, 'accountScope' | 'target'>;

/** What the shared tab shows now. It can have gone on to another page since it was shared. */
export function readSharedBrowserView({ accountScope, target: { browserSessionId, viewId } }: SharedTab) {
    return readRegisteredBrowserRuntimeControlAdapter(browserSessionId, viewId, accountScope)?.readState()?.viewsById[viewId] ?? null;
}

export function resolveSharedBrowserViewName(view: ReturnType<typeof readSharedBrowserView>): string {
    return view?.title?.trim()
        || view && formatBrowserDisplayUrl(view.currentUrl, { displayHost: selectBrowserViewDisplayHost(view) })
        || t('computerUse.presentation.sourceBrowser');
}

export function useSharedBrowserView(tab: SharedTab) {
    const read = () => readSharedBrowserView(tab);
    return React.useSyncExternalStore(subscribeRegisteredBrowserViews, read, read);
}

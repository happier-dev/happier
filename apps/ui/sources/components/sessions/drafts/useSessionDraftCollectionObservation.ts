import * as React from 'react';

import { sync } from '@/sync/sync';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';

/**
 * The Account's saved-draft collection is observed (and kept live) only while a surface that draws Drafts is
 * on screen with its data demand active: the Sessions list, and the phone Sessions tab before a first Session.
 */
export function useSessionDraftCollectionObservation(enabled: boolean): void {
    const lifetime = useActiveServerAccountScopeLifetime(enabled);
    React.useEffect(() => {
        if (!lifetime?.isCurrent()) return;
        return sync.observeSessionDraftCollection(lifetime.scope);
    }, [lifetime]);
}

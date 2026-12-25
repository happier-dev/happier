import * as React from 'react';

import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { presentLockedArtifact, type LockedArtifactPresentation } from './presentLockedArtifact';
import { useArtifactAudienceWake } from './useArtifactAudience';

export type LockedArtifact = Extract<DecryptedArtifact, { isDecrypted: false }>;

/**
 * An item's own page while this Account can't open it: what it says, and one more read whenever the Home names the
 * item, as it does to the person whose key just came. `locked` is the row the page's last read answered with.
 */
export function useLockedArtifact(params: Readonly<{
    homeId: string | null;
    artifactId: string | null;
    locked: LockedArtifact | null;
    readAgain: () => void;
}>): LockedArtifactPresentation | null {
    const { homeId, artifactId, locked, readAgain } = params;
    const wake = useArtifactAudienceWake(homeId, artifactId);
    const answered = React.useRef(wake);
    React.useEffect(() => {
        // A push that arrived during the read still counts: that read may have started before the key was there.
        if (!locked || wake === null || wake === answered.current) return;
        answered.current = wake;
        readAgain();
    }, [locked, readAgain, wake]);
    return React.useMemo(() => locked ? presentLockedArtifact(locked) : null, [locked]);
}

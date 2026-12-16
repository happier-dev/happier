import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { sync } from '@/sync/sync';
import { storage, useStorage } from '@/sync/domains/state/storageStore';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { fireAndForget } from '@/utils/system/fireAndForget';

type ArtifactTitleState = Pick<ReturnType<typeof storage.getState>, 'artifacts' | 'profileScope'>;

export function readArtifactTitleProjection(state: ArtifactTitleState, scope: ServerAccountScope | null, id: string): string | null | undefined {
    if (!areServerAccountScopesEqual(state.profileScope, scope)) return null;
    const artifact = state.artifacts[id];
    return !artifact ? undefined : artifact.isDecrypted ? artifact.title ?? null : null;
}

const EMPTY_ARTIFACT_TITLES: readonly (string | null | undefined)[] = Object.freeze([]);
const EMPTY_ARTIFACT_TITLES_SCOPE = Object.freeze({ artifacts: Object.freeze([]) });

/** Exact Doc labels consume the canonical opened header, never an independently retained title. */
export function useArtifactTitleProjections(scope: ServerAccountScope | null, artifactIds: readonly string[], active = true, openedArtifactId?: string | null): readonly (string | null | undefined)[] {
    const presentedSignal = useLayoutPresentationSignal();
    const current = useStorage(state => areServerAccountScopesEqual(state.profileScope, scope));
    const artifactIdsKey = artifactIds.join('\u0000');
    const artifactIdsRef = React.useRef(artifactIds);
    artifactIdsRef.current = artifactIds;
    const titleStorageScope = React.useMemo(
        () => (artifactIds.length > 0 ? { profileScope: true as const, artifacts: artifactIds } : EMPTY_ARTIFACT_TITLES_SCOPE),
        [artifactIdsKey],
    );
    // `undefined` while the Artifact hasn't been opened yet (its title is on its way); `null` once opened without one
    // or unreadable, so a list draws a pending title rather than a stand-in word (U8 R8 L3).
    const titles = useStorage(useShallow(state => {
        if (artifactIds.length === 0) return EMPTY_ARTIFACT_TITLES;
        return artifactIds.map(id => readArtifactTitleProjection(state, scope, id));
    }), titleStorageScope);
    React.useEffect(() => {
        // Presentation only starts and stops this work: a subscription, so a show/hide renders nothing here.
        const start = (presented: boolean): (() => void) | void => {
            if (!active || !presented || !scope || !current) return;
            const missingIds = artifactIdsRef.current.filter(id => id !== openedArtifactId && !storage.getState().artifacts[id]?.isDecrypted);
            if (missingIds.length === 0) return;
            const controller = new AbortController();
            fireAndForget(sync.refreshArtifactsByIds(missingIds, { signal: controller.signal }), { tag: 'artifacts.hydrateTitles' });
            return () => controller.abort();
        };
        let presented = presentedSignal.get();
        let stop = start(presented);
        const unsubscribe = presentedSignal.subscribe(() => {
            if (presentedSignal.get() === presented) return;
            presented = presentedSignal.get();
            stop?.();
            stop = start(presented);
        });
        return () => { unsubscribe(); stop?.(); };
    }, [active, scope?.serverId, scope?.accountId, current, artifactIdsKey, openedArtifactId, presentedSignal]);
    return titles;
}

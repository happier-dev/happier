import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { sync } from '@/sync/sync';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { storage, useStorage } from '@/sync/domains/state/storageStore';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { fireAndForget } from '@/utils/system/fireAndForget';
import type { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

type ArtifactTitleState = Pick<ReturnType<typeof storage.getState>, 'artifacts' | 'profileScope'>;

export function readArtifactTitleProjection(state: ArtifactTitleState, scope: ServerAccountScope | null, id: string): string | null | undefined {
    const artifact = readOpenedArtifact(state, scope, id);
    return artifact ? artifact.title ?? null : artifact;
}

function readOpenedArtifact(state: ArtifactTitleState, scope: ServerAccountScope | null, id: string) {
    if (!areServerAccountScopesEqual(state.profileScope, scope)) return null;
    const artifact = state.artifacts[id];
    return !artifact ? undefined : artifact.isDecrypted ? artifact : null;
}

const EMPTY_ARTIFACT_PROJECTIONS: readonly never[] = Object.freeze([]);
const EMPTY_ARTIFACT_TITLES_SCOPE = Object.freeze({ artifacts: Object.freeze([]) });

const projectTitle = (artifact: Extract<DecryptedArtifact, { isDecrypted: true }>) => artifact.title ?? null;
type AddressedArtifactAccount = Awaited<ReturnType<typeof captureLazyActionAccountContext>>;
const readAddressedTitles = (account: AddressedArtifactAccount, ids: readonly string[], signal: AbortSignal) =>
    account.readArtifactTitles(ids, signal);

/** Exact Doc labels consume the canonical opened header, never an independently retained title. */
export function useArtifactTitleProjections(
    scope: ServerAccountScope | null,
    artifactIds: readonly string[],
    active = true,
    openedArtifactId?: string | null,
    lifetime?: ServerAccountScopeLifetime,
): readonly (string | null | undefined)[] {
    return useArtifactHeaderProjections(scope, artifactIds, projectTitle, active, openedArtifactId, lifetime, readAddressedTitles);
}

/** Projects the same hydrated Artifact header on the active or an addressed Home. */
export function useArtifactHeaderProjections<T>(
    scope: ServerAccountScope | null,
    artifactIds: readonly string[],
    project: (artifact: Extract<DecryptedArtifact, { isDecrypted: true }>) => T,
    active = true,
    openedArtifactId?: string | null,
    lifetime?: ServerAccountScopeLifetime,
    readAddressed?: (account: AddressedArtifactAccount, ids: readonly string[], signal: AbortSignal) => Promise<ReadonlyMap<string, T | null>>,
): readonly (T | null | undefined)[] {
    const headers = useOpenedArtifactHeaderProjections(scope, artifactIds, project);
    const presentedSignal = useLayoutPresentationSignal();
    const current = useStorage(state => areServerAccountScopesEqual(state.profileScope, scope));
    const artifactIdsKey = artifactIds.join('\u0000');
    const artifactIdsRef = React.useRef(artifactIds);
    artifactIdsRef.current = artifactIds;
    const addressedLifetime = !current && lifetime && areServerAccountScopesEqual(scope, lifetime.scope) ? lifetime : undefined;
    const [addressedRead, setAddressedRead] = React.useState<Readonly<{
        lifetime: ServerAccountScopeLifetime;
        key: string;
        headers: readonly (T | null | undefined)[];
    }> | null>(null);
    const readKey = `${scope?.serverId}\u0000${scope?.accountId}\u0000${artifactIdsKey}`;
    const [absentReadKey, setAbsentReadKey] = React.useState<string | null>(null);
    React.useEffect(() => {
        // Presentation only starts and stops this work: a subscription, so a show/hide renders nothing here.
        const start = (presented: boolean): (() => void) | void => {
            if (!active || !presented || !scope) return;
            if (addressedLifetime) {
                const ids = artifactIdsRef.current.filter(id => id !== openedArtifactId);
                if (ids.length === 0) return;
                const controller = new AbortController();
                const { signal } = controller;
                const retired = addressedLifetime.onRetire(() => {
                    controller.abort();
                    setAddressedRead(read => read?.lifetime === addressedLifetime ? null : read);
                });
                fireAndForget((async () => {
                    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
                    signal.throwIfAborted();
                    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
                    try {
                        const opened = readAddressed ? await readAddressed(account, ids, signal)
                            : new Map((await account.readArtifactHeaders(ids, { signal })).map((result, index) => {
                                const row = result.status === 'fulfilled' ? result.value : null;
                                return [ids[index]!, row?.isDecrypted ? project(row) : null] as const;
                            }));
                        if (!signal.aborted) setAddressedRead({
                            lifetime: addressedLifetime,
                            key: readKey,
                            headers: artifactIdsRef.current.map(id => id === openedArtifactId ? undefined : opened.get(id) ?? null),
                        });
                    } finally { account.dispose(); }
                })(), { tag: 'artifacts.hydrateAddressedTitles' });
                return () => { controller.abort(); retired.dispose(); };
            }
            if (!current) return;
            const missingIds = artifactIdsRef.current.filter(id => id !== openedArtifactId && !storage.getState().artifacts[id]?.isDecrypted);
            if (missingIds.length === 0) return;
            const controller = new AbortController();
            fireAndForget(sync.refreshArtifactsByIds(missingIds, { signal: controller.signal }).finally(() => {
                // The read is over: an Artifact it didn't bring has no title on its way.
                if (!controller.signal.aborted && missingIds.some(id => !storage.getState().artifacts[id])) setAbsentReadKey(readKey);
            }), { tag: 'artifacts.hydrateTitles' });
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
    }, [active, scope?.serverId, scope?.accountId, current, addressedLifetime, artifactIdsKey, openedArtifactId, presentedSignal, project, readAddressed]);
    return React.useMemo(() => {
        if (addressedRead?.lifetime === addressedLifetime && addressedRead?.key === readKey) return addressedRead.headers;
        // The opened item loads itself, so this read says nothing about it.
        return absentReadKey === readKey
            ? headers.map((header, index) => artifactIdsRef.current[index] === openedArtifactId ? header : header ?? null)
            : headers;
    }, [absentReadKey, addressedLifetime, addressedRead, openedArtifactId, readKey, headers]);
}

/** Reads a projection of already hydrated headers without starting another fetch. */
export function useOpenedArtifactHeaderProjections<T>(
    scope: ServerAccountScope | null,
    artifactIds: readonly string[],
    project: (artifact: Extract<DecryptedArtifact, { isDecrypted: true }>) => T,
): readonly (T | null | undefined)[] {
    const artifactIdsKey = artifactIds.join('\u0000');
    const headerStorageScope = React.useMemo(
        () => (artifactIds.length > 0 ? { profileScope: true as const, artifacts: artifactIds } : EMPTY_ARTIFACT_TITLES_SCOPE),
        [artifactIdsKey],
    );
    // `undefined` while the Artifact hasn't been opened yet (its title is on its way); `null` once opened without one
    // or unreadable, so a list draws a pending title rather than a stand-in word (U8 R8 L3).
    return useStorage(useShallow(state => {
        if (artifactIds.length === 0) return EMPTY_ARTIFACT_PROJECTIONS;
        return artifactIds.map(id => {
            const artifact = readOpenedArtifact(state, scope, id);
            return artifact ? project(artifact) : artifact;
        });
    }), headerStorageScope);
}

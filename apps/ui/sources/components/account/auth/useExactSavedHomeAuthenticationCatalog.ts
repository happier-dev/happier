import * as React from 'react';

import { acquireAccountServiceAuthTransport } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import { fetchHomeAuthEntry, readHomeAuthEntryRefusal, type HomeAuthEntryRefusal, type HomeAuthEntryFetchResult } from '@/auth/entry/authEntryClient';
import { useServerFeaturesSnapshotForServerId } from '@/sync/domains/features/featureDecisionRuntime';
import { retryServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { resolveServerProfileScopeId, type ServerProfile } from '@/sync/domains/server/serverProfiles';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { createUsableAuthEntryObservation, type UsableAuthEntryObservation } from './useAuthEntryOptions';

type HomeAuthTransport = Awaited<ReturnType<typeof acquireAccountServiceAuthTransport>>['transport'];
type AuthenticationActions = UsableAuthEntryObservation['options']['authenticationActions'];

export type ExactSavedHomeAuthenticationCatalog = Readonly<{
    state: 'loading' | 'ready' | 'unavailable';
    /** The Home's own advertised methods; empty until `ready`. */
    actions: AuthenticationActions;
    transport: HomeAuthTransport | null;
    keyChallengeV2Available: boolean;
    /** Whether an `unavailable` Home answered as incompatible rather than unreachable. */
    incompatible: boolean;
    refusal?: HomeAuthEntryRefusal;
    retry: () => void;
}>;

type EntryTarget = Readonly<{
    canonicalServerUrl: string;
    homeServerIdentityId: string;
    scopeId: string;
    attempt: number;
}>;
type EntryObservation = Readonly<{
    target: EntryTarget;
    transport: HomeAuthTransport | null;
    entry: HomeAuthEntryFetchResult;
}>;

const NO_ACTIONS: AuthenticationActions = [];

/**
 * The authentication methods one exact saved Home advertises, read from that
 * Home itself — never from whichever Home is focused. It owns the Home's auth
 * transport (acquired and closed per Home), the Home's auth-entry projection
 * with the released feature catalog as the unsupported-endpoint fallback, and
 * aborts in-flight reads when the profile changes.
 */
export function useExactSavedHomeAuthenticationCatalog(
    profile: ServerProfile | null,
): ExactSavedHomeAuthenticationCatalog {
    const homeServerIdentityId = profile?.serverIdentityId?.trim() || null;
    const scopeId = profile && homeServerIdentityId ? resolveServerProfileScopeId(profile) : null;
    const canonicalServerUrl = homeServerIdentityId ? profile?.canonicalServerUrl ?? profile?.serverUrl ?? null : null;
    const snapshot = useServerFeaturesSnapshotForServerId(scopeId, { enabled: Boolean(scopeId) });
    const [attempt, setAttempt] = React.useState(0);
    const target = React.useMemo<EntryTarget | null>(() => canonicalServerUrl && homeServerIdentityId && scopeId
        ? { canonicalServerUrl, homeServerIdentityId, scopeId, attempt }
        : null, [attempt, canonicalServerUrl, homeServerIdentityId, scopeId]);
    const [observation, setObservation] = React.useState<EntryObservation | null>(null);

    React.useEffect(() => {
        if (!target) return;
        const controller = new AbortController();
        const { signal } = controller;
        let close = async () => {};
        void (async () => {
            const acquired = await acquireAccountServiceAuthTransport({
                serverIdentityId: target.homeServerIdentityId,
                canonicalServerUrl: target.canonicalServerUrl,
            });
            if (signal.aborted) {
                await acquired.close();
                return;
            }
            close = acquired.close;
            const entry = await fetchHomeAuthEntry({
                endpointUrl: target.canonicalServerUrl,
                serverId: target.scopeId,
                ...acquired.transport,
                signal,
            });
            if (!signal.aborted) setObservation({ target, transport: acquired.transport, entry });
        })().catch(() => {
            if (!signal.aborted) setObservation({ target, transport: null, entry: { kind: 'unavailable' } });
        });
        return () => {
            controller.abort();
            void close();
        };
    }, [target]);

    const retry = React.useCallback(() => {
        if (scopeId) {
            fireAndForget(retryServerFeaturesSnapshot({ serverId: scopeId }), {
                tag: 'useExactSavedHomeAuthenticationCatalog.retryFeatures',
            });
        }
        setAttempt((value) => value + 1);
    }, [scopeId]);

    const current = observation?.target === target ? observation : null;
    const entry = current?.entry;
    const projection = entry?.kind === 'ready' && entry.projection.state === 'ready' ? entry.projection : null;
    const features = snapshot.status === 'ready' ? snapshot.features : null;
    // Older Homes without contextual auth entry still use the released feature catalog.
    const usable = React.useMemo(() => features && (projection || entry?.kind === 'unsupported')
        ? createUsableAuthEntryObservation({ features, entryProjection: projection, authEntryUnavailable: false })
        : null, [entry?.kind, features, projection]);
    if (!target || snapshot.status === 'error' || snapshot.status === 'unsupported' || current?.transport === null
        || (features && entry && !usable)) {
        return {
            state: 'unavailable',
            actions: NO_ACTIONS,
            transport: null,
            keyChallengeV2Available: false,
            incompatible: snapshot.status === 'unsupported' || entry?.kind === 'incompatible'
                || (entry?.kind === 'ready' && entry.projection.state === 'update_required'),
            refusal: entry ? readHomeAuthEntryRefusal(entry) : undefined,
            retry,
        };
    }
    if (!usable || !current) {
        return { state: 'loading', actions: NO_ACTIONS, transport: null, keyChallengeV2Available: false, incompatible: false, retry };
    }
    return {
        state: 'ready',
        actions: usable.options.authenticationActions,
        transport: current.transport,
        keyChallengeV2Available: usable.options.keyChallengeV2Available,
        incompatible: false,
        retry,
    };
}

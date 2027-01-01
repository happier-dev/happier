import * as React from 'react';

import { PAIRING_CONTENT_RELINK_REQUIRED } from '@happier-dev/protocol/crypto/pairingProvisioning';

import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import type { ArtifactViewRead } from '@/sync/engine/artifacts/syncArtifacts';
import { isArtifactWakeAwaitingClassifiedFeed, subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

import { readArtifactActionFailure } from './artifactActionsClient';
import type { ArtifactBodyState } from './useArtifactBody';

/** One kept version of an Artifact beside the newest one, both from the same read. */
export type ArtifactVersionRead = Readonly<{
    state: ArtifactBodyState;
    /** The version that was asked for, never another one. */
    result: ArtifactViewRead | null;
    latest: DecryptedArtifact | null;
    failure?: unknown;
    /** Its content was removed: nothing else is shown in its place. */
    unavailable: boolean;
    retry: () => void;
    lifetime: ServerAccountScopeLifetime | null;
}>;

/** What the App hears once this person may no longer read an Artifact here: it is gone, kept from them, locked, or they are signed out. */
const WITHDRAWN_CODES: ReadonlySet<string> = new Set(['not_found', 'artifact_not_found', 'artifact_access_forbidden', 'artifact_kind_internal',
    'team_authentication_required', 'team_authentication_unavailable', 'content_unavailable', 'recipient_key_unavailable', PAIRING_CONTENT_RELINK_REQUIRED,
    'unauthorized', 'action_home_signed_out', 'action_account_scope_changed']);

/** Whether a failed read takes away what is already open. Any other failure, such as a Home that is away or fails itself, leaves it. */
export function endsOpenedArtifact(failure: unknown): boolean {
    const { code, failureCause } = readArtifactActionFailure(failure);
    if (code === 'artifact_content_unavailable') {
        // A busy Home says this too, so its status decides.
        const status = failureCause?.httpStatus;
        return typeof status !== 'number' || (status < 500 && status !== 408 && status !== 429);
    }
    return WITHDRAWN_CODES.has(code) || isRevisionUnavailable(failure);
}

const isRevisionUnavailable = (failure: unknown) => readArtifactActionFailure(failure).code === 'artifact_revision_unavailable';

type Read = Pick<ArtifactVersionRead, 'state' | 'result' | 'latest' | 'failure'> & Readonly<{ key: object | null }>;

/**
 * Reads exactly `bodyVersion`. The store holds only the newest version, so this read stays with its page and a
 * later save never replaces what is open; it only tells the page that a newer version exists.
 */
export function useArtifactVersion(artifactId: string, bodyVersion: number, addressed?: ServerAccountScopeLifetime): ArtifactVersionRead {
    const active = useActiveServerAccountScopeLifetime();
    const lifetime = addressed ?? active;
    const key = React.useMemo(() => ({ artifactId, bodyVersion, lifetime }), [artifactId, bodyVersion, lifetime]);
    const [read, setRead] = React.useState<Read>({ key: null, state: 'loading', result: null, latest: null });
    const [attempt, setAttempt] = React.useState(0);
    const serverId = lifetime?.scope.serverId;
    React.useEffect(() => serverId === undefined ? undefined : subscribeHomeAccountChange(event => {
        if (isArtifactWakeAwaitingClassifiedFeed(event)) return;
        if ((!event.changeKinds || event.changeKinds.includes('artifact')) && (!event.entityIds || event.entityIds.includes(artifactId)))
            setAttempt(value => value + 1);
    }, { serverIds: [serverId] }), [artifactId, serverId]);
    React.useEffect(() => {
        if (!lifetime) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        void (async () => {
            const { readArtifactViewThroughAction } = await import('@/sync/ops/actions/defaultActionExecutor');
            controller.signal.throwIfAborted();
            return readArtifactViewThroughAction(artifactId, lifetime.scope, controller.signal, { bodyVersion, readAcceptance: true });
        })().then(opened => {
            if (controller.signal.aborted) return;
            setRead({ key, state: opened ? 'ready' : 'missing', latest: opened?.latest ?? null,
                result: opened && { ...opened, artifact: { ...opened.artifact, updatedAt: opened.savedAt } } });
        }, failure => {
            if (controller.signal.aborted) return;
            // A kept version never changes: a connection lost while looking again takes nothing off the screen.
            setRead(current => current.key === key && current.result && !endsOpenedArtifact(failure) ? current
                : { key, state: 'failed', result: null, latest: null, failure });
        });
        return () => { controller.abort(); retirement?.dispose(); };
    }, [artifactId, attempt, bodyVersion, key, lifetime]);
    const retry = React.useCallback(() => {
        setRead(current => current.state === 'failed' ? { key: null, state: 'loading', result: null, latest: null } : current);
        setAttempt(value => value + 1);
    }, []);
    const current: Omit<Read, 'key'> = read.key === key ? read : { state: 'loading', result: null, latest: null };
    return { state: current.state, result: current.result, latest: current.latest, failure: current.failure, retry, lifetime,
        unavailable: current.state === 'failed' && isRevisionUnavailable(current.failure) };
}

import * as React from 'react';
import type { TeamCredentialResourceCatalogEntryV1, TeamCredentialResourceSummaryV1 } from '@happier-dev/protocol/teams';
import { TEAM_CREDENTIAL_SHARES_KV_KEY_V1 } from '@happier-dev/protocol/teams/credentials/shareRecordV1';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { TeamCredentialShareAvailability, TeamCredentialShareState } from '@/sync/domains/teams/teamCredentialShareContract';
import { subscribeKvPrefixChanges } from '@/sync/engine/socket/kvUpdateDispatcher';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { readTeamCredentialShareAvailability, readTeamCredentialShareStates } from '@/sync/ops/teams/teamCredentialShareRecord';

const LOADING = Object.freeze({ kind: 'loading' } as const);
const UNAVAILABLE = Object.freeze({ kind: 'unavailable' } as const);

type Read<T> = Readonly<{ key: string; value: T | null; failed: boolean }>;

/**
 * One read of what the person agreed to share, repeated when that record changes on any device. The last answer
 * stays while a repeat runs; a read that never answered is a failure, never "nothing to do".
 */
function useShareRead<T>(scope: ServerAccountScope, key: string | null, read: (signal: AbortSignal) => Promise<T>): Readonly<{
    value: T | null;
    failed: boolean;
    reload: () => void;
}> {
    const { serverId, accountId } = scope;
    const readKey = key === null ? null : JSON.stringify([serverId, accountId, key]);
    const [state, setState] = React.useState<Read<T> | null>(null);
    const [revision, reload] = React.useReducer((value: number) => value + 1, 0);
    const readRef = React.useRef(read);
    readRef.current = read;

    React.useEffect(() => {
        if (readKey === null) return;
        const controller = new AbortController();
        const active = () => !controller.signal.aborted;
        readRef.current(controller.signal).then(
            value => { if (active()) setState({ key: readKey, value, failed: false }); },
            () => {
                if (active()) setState(previous => ({ key: readKey, value: previous?.key === readKey ? previous.value : null, failed: true }));
            },
        );
        return () => controller.abort();
    }, [readKey, revision]);

    const observes = readKey !== null;
    React.useEffect(() => {
        if (!observes) return;
        const controller = new AbortController();
        let unsubscribe: (() => void) | null = null;
        let release: (() => void) | null = null;
        captureLazyActionAccountContext(serverId, controller.signal).then(account => {
            if (controller.signal.aborted || account.accountId !== accountId) { account.dispose(); return; }
            release = () => account.dispose();
            unsubscribe = subscribeKvPrefixChanges(TEAM_CREDENTIAL_SHARES_KV_KEY_V1, reload, {
                credentials: account.credentials,
                shouldContinue: () => !controller.signal.aborted && account.accountLifetime.isCurrent(),
            });
        // A signed-out or replaced Account has no changes to follow; the read above already reports that it failed.
        }, () => {});
        return () => { controller.abort(); unsubscribe?.(); release?.(); };
    }, [accountId, observes, serverId]);

    const current = state?.key === readKey ? state : null;
    return { value: current?.value ?? null, failed: current?.failed ?? false, reload };
}

/** Whether this device can share for this Account, asked before anybody fills in a form. */
export function useTeamCredentialShareAvailability(scope: ServerAccountScope, enabled = true): Readonly<{
    availability: TeamCredentialShareAvailability;
    reload: () => void;
}> {
    const read = useShareRead(scope, enabled ? 'availability' : null, signal => readTeamCredentialShareAvailability(scope, signal));
    return { availability: read.value ?? (read.failed ? UNAVAILABLE : LOADING), reload: read.reload };
}

/** A share of the person's own, with its source: the only ones they can share again. */
function ownShare(
    scope: ServerAccountScope,
    resource: TeamCredentialResourceSummaryV1 | TeamCredentialResourceCatalogEntryV1,
): TeamCredentialResourceSummaryV1 | null {
    return 'custodianAccountId' in resource && resource.custodianAccountId === scope.accountId ? resource : null;
}

/** How the person's own shares stand. Somebody else's share answers `null`. */
export function useTeamCredentialShareStates(
    scope: ServerAccountScope,
    resources: readonly (TeamCredentialResourceSummaryV1 | TeamCredentialResourceCatalogEntryV1)[],
): Readonly<{
    stateFor: (resource: TeamCredentialResourceSummaryV1 | TeamCredentialResourceCatalogEntryV1) => TeamCredentialShareState | null;
    failed: boolean;
    reload: () => void;
}> {
    const own = resources.flatMap(resource => ownShare(scope, resource) ?? []);
    const key = own.length === 0 ? null : JSON.stringify(own.map(resource => [resource.id, resource.revision]));
    const { value, failed, reload } = useShareRead(scope, key, signal => readTeamCredentialShareStates(scope, own, signal));
    // A list that grew or changed keeps what each share last answered until its own read settles.
    const last = React.useRef<Readonly<{ scope: string; states: ReadonlyMap<string, TeamCredentialShareState> }> | null>(null);
    const scopeKey = `${scope.serverId}\u0000${scope.accountId}`;
    if (value) last.current = { scope: scopeKey, states: value };
    const states = value ?? (last.current?.scope === scopeKey ? last.current.states : null);
    const { serverId, accountId } = scope;
    const stateFor = React.useCallback((resource: TeamCredentialResourceSummaryV1 | TeamCredentialResourceCatalogEntryV1): TeamCredentialShareState | null => {
        if (!ownShare({ serverId, accountId }, resource)) return null;
        const state = states?.get(resource.id) ?? (value || failed ? UNAVAILABLE : LOADING);
        if ((state.kind === 'shared' || state.kind === 'plain') && resource.readiness.kind === 'source_unavailable'
            && resource.readiness.reason === 'share_again_required') {
            return { kind: 'share_again', usable: false, recorded: state.kind === 'shared' ? state.recorded : null, newPoolAccountIds: [] };
        }
        return state;
    }, [accountId, failed, serverId, states, value]);
    return React.useMemo(() => ({
        stateFor,
        failed: failed || (value !== null && [...value.values()].some(state => state.kind === 'unavailable')),
        reload,
    }), [failed, reload, stateFor, value]);
}

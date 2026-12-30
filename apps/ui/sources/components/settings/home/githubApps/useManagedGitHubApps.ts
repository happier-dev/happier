import * as React from 'react';
import type { ManagedGitHubAppOwnerV1, ManagedGitHubAppsListOutputV1 } from '@happier-dev/protocol/identity/githubApps';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { managedGitHubAppsObservations } from '@/sync/store/home/governance/homeGovernanceSnapshots';

import { useManagedIdentityObservationTarget, useManagedIdentityWake } from '../identity/useManagedIdentityObservationTarget';
import { createManagedGitHubAppsClient } from './managedGitHubAppsClient';
import {
    beginManagedGitHubAppsRefresh,
    INITIAL_MANAGED_GITHUB_APPS_STATE,
    settleManagedGitHubAppsRefresh,
    type ManagedGitHubAppsState,
} from './managedGitHubAppsState';

export const HOME_GITHUB_APP_OWNER: ManagedGitHubAppOwnerV1 = Object.freeze({ kind: 'home' });

export function useManagedGitHubAppsClient(scope: ServerAccountScope) {
    return React.useMemo(() => createManagedGitHubAppsClient(scope), [scope.accountId, scope.serverId]);
}

function retainedState(data: ManagedGitHubAppsListOutputV1 | undefined): ManagedGitHubAppsState {
    return data === undefined ? INITIAL_MANAGED_GITHUB_APPS_STATE : beginManagedGitHubAppsRefresh(
        settleManagedGitHubAppsRefresh(INITIAL_MANAGED_GITHUB_APPS_STATE, { kind: 'succeeded', value: data }),
    );
}

function selectRegistration(data: ManagedGitHubAppsListOutputV1, id: string): ManagedGitHubAppsListOutputV1 {
    return {
        registrations: data.registrations.filter(registration => registration.id === id),
        installations: data.installations.filter(installation => installation.registrationId === id),
    };
}

/**
 * The registrations one owner may administer on one Home.
 *
 * Owner is a parameter rather than a fixed Home because a Team-owned App is the
 * same record read through the same Action; giving the Team its own hook would
 * be a second reader of one list.
 */
export function useManagedGitHubApps(
    scope: ServerAccountScope,
    owner: ManagedGitHubAppOwnerV1 = HOME_GITHUB_APP_OWNER,
    requiredRegistrationId?: string,
): Readonly<{
    state: ManagedGitHubAppsState;
    refresh: () => void;
}> {
    const client = useManagedGitHubAppsClient(scope);
    const ownerTeamId = owner.kind === 'team' ? owner.teamId : null;
    const { queryKey, binding, resolving } = useManagedIdentityObservationTarget(scope, ownerTeamId);
    const readRetained = React.useCallback(() => {
        const observation = managedGitHubAppsObservations.get(queryKey);
        if (!observation || requiredRegistrationId === undefined) return observation?.complete;
        return observation.exact?.get(requiredRegistrationId)
            ?? (observation.complete?.registrations.some(registration => registration.id === requiredRegistrationId)
                ? selectRegistration(observation.complete, requiredRegistrationId) : undefined);
    }, [queryKey, requiredRegistrationId]);
    const [observation, setObservation] = React.useState(() => ({
        readRetained, binding,
        state: retainedState(binding ? readRetained() : undefined),
    }));
    const [generation, setGeneration] = React.useState(0);
    const hasMountedObservation = !resolving && observation.readRetained === readRetained && observation.binding === binding;
    const seed = React.useMemo(() => retainedState(binding || resolving ? readRetained() : undefined),
        [binding, readRetained, resolving]);
    const state = hasMountedObservation ? observation.state : seed;

    React.useEffect(() => {
        if (resolving) return;
        const controller = new AbortController();
        const stored = binding ? readRetained() : undefined;
        setObservation(current => ({
            readRetained, binding,
            state: current.readRetained === readRetained && current.binding === binding
                ? beginManagedGitHubAppsRefresh(current.state) : retainedState(stored),
        }));
        const exactOwner: ManagedGitHubAppOwnerV1 = ownerTeamId === null
            ? HOME_GITHUB_APP_OWNER
            : { kind: 'team', teamId: ownerTeamId };
        void client.execute('identity.githubApps.list', { owner: exactOwner, registrationId: requiredRegistrationId }, { signal: controller.signal })
            .then(result => {
                if (controller.signal.aborted || (binding && !binding.isCurrent())) return;
                // An older Home can return the complete owner projection on this same request.
                const settled = result.kind === 'succeeded' && requiredRegistrationId !== undefined
                    ? { ...result, value: selectRegistration(result.value, requiredRegistrationId) } : result;
                if (binding && settled.kind === 'succeeded') {
                    if (requiredRegistrationId === undefined) {
                        // This owner-wide observation covers every previously retained exact read.
                        managedGitHubAppsObservations.apply(queryKey, binding, { complete: settled.value });
                    } else {
                        const previous = managedGitHubAppsObservations.get(queryKey);
                        const exact = new Map(previous?.exact).set(requiredRegistrationId, settled.value);
                        managedGitHubAppsObservations.apply(queryKey, binding, { ...previous, exact });
                    }
                }
                if (binding && settled.kind === 'failed' && settled.failure.withdrawsObservation) {
                    managedGitHubAppsObservations.apply(queryKey, binding, null);
                }
                setObservation(current => ({
                    readRetained, binding, state: settleManagedGitHubAppsRefresh(current.state, settled),
                }));
            }, error => {
                if (!controller.signal.aborted) throw error;
            });
        return () => controller.abort();
    }, [binding, client, generation, ownerTeamId, queryKey, readRetained, requiredRegistrationId, resolving]);
    const refresh = React.useCallback(() => setGeneration((value) => value + 1), []);
    useManagedIdentityWake(scope.serverId, ownerTeamId, refresh);
    return React.useMemo(() => ({ state, refresh }), [refresh, state]);
}

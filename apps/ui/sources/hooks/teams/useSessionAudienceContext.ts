import { compareCodeUnits } from '@/utils/strings/compareCodeUnits';
import * as React from 'react';
import type { SessionEffectiveAccessV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import type { TeamGroupNameProjectionV1 } from '@happier-dev/protocol/teams';

import { storage, useStorage } from '@/sync/domains/state/storageStore';
import { retainIfEqual } from '@/sync/domains/state/structuralSharing';
import { readSessionListRowForServerId, resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { buildSessionContextFacts, type SessionAudiencePresentation } from '@/sync/domains/session/presentation/sessionContextPresentation';
import { sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { captureServerProfileScopeResolver } from '@/sync/domains/server/serverProfiles';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { observeTeam, observeTeamGroup } from '@/sync/engine/teams/teamsDirectoryEngine';
import { serverAccountScopedTeamKey, serverAccountScopedTeamResourceKey } from '@/sync/domains/teams/teamAddress';
import { readTeamGroup, subscribeTeamsSnapshots } from '@/sync/store/teams/teamsSnapshots';
import { teamGroupDisplayNameKey, useScopedTeamGroupNameProjectionDisplayNames } from './useTeamGroupDisplayNames';

type AudienceTarget = Readonly<{
    address: SessionAddress;
    audience: NonNullable<SessionEffectiveAccessV1['audienceContext']>;
}>;

type ScopedAudience = AudienceTarget & Readonly<{ scope: ServerAccountScope }>;
type AudienceSnapshot = Readonly<{
    groupName: TeamGroupNameProjectionV1 | null;
    presentation: SessionAudiencePresentation | null;
}>;

function createAudienceSelector(addresses: readonly (readonly [string, SessionAddress])[]) {
    const resolveScopeId = captureServerProfileScopeResolver();
    const addressesById = new Map<string, (readonly [string, SessionAddress])[]>();
    for (const entry of addresses) {
        const id = entry[1].sessionId;
        const matches = addressesById.get(id);
        if (matches) matches.push(entry);
        else addressesById.set(id, [entry]);
    }
    type Inputs = Pick<ReturnType<typeof storage.getState>, 'sessions' | 'sessionListRowsByServerId' | 'sessionListRenderableDelta'>;
    let previous: Inputs | undefined;
    let targets = new Map<string, AudienceTarget>();
    return (state: Inputs): ReadonlyMap<string, AudienceTarget> => {
        const { sessions, sessionListRowsByServerId, sessionListRenderableDelta: delta } = state;
        const baseline = previous;
        previous = { sessions, sessionListRowsByServerId, sessionListRenderableDelta: delta };
        if (baseline?.sessions === sessions && baseline.sessionListRowsByServerId === sessionListRowsByServerId) return targets;
        // The row publisher supplies exhaustive ids for a consecutive publication. Snapshot
        // replacement and missed deltas need a fresh read, including previously unanswered rows.
        const previousDelta = baseline?.sessionListRenderableDelta;
        const entries = previousDelta && delta && delta.revision === previousDelta.revision + 1
            ? new Set([...delta.changedSessionIds, ...delta.removedSessionIds, ...(delta.hydratedSessionIds ?? [])])
            : null;
        const candidates = entries ? [...entries].flatMap(id => addressesById.get(id) ?? []) : addresses;
        let next = targets;
        for (const [key, address] of candidates) {
            const row = readSessionListRowForServerId(sessionListRowsByServerId, address.serverId, address.sessionId, resolveScopeId);
            const hydrated = sessions[address.sessionId];
            const record = row ?? (hydrated?.serverId === address.serverId ? hydrated : null);
            const current = targets.get(key);
            const audience = record?.access?.audienceContext ?? undefined;
            if (retainIfEqual(current?.audience, audience) === current?.audience) continue;
            if (next === targets) next = new Map(targets);
            if (audience) next.set(key, { address, audience });
            else next.delete(key);
        }
        targets = next;
        return targets;
    };
}

/** One surface binding to existing exact-Home credentials and Team projections, never per card. */
export function useSessionAudienceContext(addresses: readonly SessionAddress[]) {
    const stableAddressesRef = React.useRef<[string, SessionAddress][]>([]);
    const stableAddresses = React.useMemo(() => {
        const deduped = new Map<string, SessionAddress>();
        for (const address of addresses) {
            deduped.set(sessionAddressKey(address), address);
        }
        const next = [...deduped.entries()].sort(([leftKey], [rightKey]) => compareCodeUnits(leftKey, rightKey));
        const prev = stableAddressesRef.current;
        if (
            prev.length === next.length
            && prev.every(([prevKey, prevAddress], index) => {
                const [nextKey, nextAddress] = next[index]!;
                return prevKey === nextKey
                    && prevAddress.serverId === nextAddress.serverId
                    && prevAddress.sessionId === nextAddress.sessionId;
            })
        ) {
            return prev;
        }
        stableAddressesRef.current = next;
        return next;
    }, [addresses]);
    const profileGeneration = useServerProfilesGeneration(stableAddresses.length > 0);
    const serverIds = React.useMemo(() => [...new Set(stableAddresses.map(([, address]) => address.serverId))], [stableAddresses]);
    const audienceStorageScope = React.useMemo(() => {
        if (stableAddresses.length === 0) return {};
        const sessionIds = [...new Set(stableAddresses.map(([, address]) => address.sessionId))];
        const homeKeys = new Set<string>();
        for (const serverId of serverIds) {
            for (const key of resolveSessionListHomeSubscriptionKeys(serverId)) homeKeys.add(key);
        }
        return {
            sessions: sessionIds,
            sessionListRowsByServerId: [...homeKeys],
            // Delta is only read as an incremental hint when sessions or sessionListRowsByServerId change.
            sessionListRenderableDelta: [] as const,
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- profileGeneration refreshes Home alias keys.
    }, [profileGeneration, serverIds, stableAddresses]);
    const selectTargets = React.useMemo(() => createAudienceSelector(stableAddresses),
        // A profile publication can change which canonical row bucket an address reads.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [stableAddresses, profileGeneration]);
    const targets = useStorage(selectTargets, audienceStorageScope);
    const credentialBindingsByServerId = useServerCredentialAccountScopeBindings(serverIds);
    const scopes = React.useMemo(() => new Map<string, ServerAccountScope>(
        [...credentialBindingsByServerId].map(([serverId, binding]) => [serverId, binding.scope]),
    ), [credentialBindingsByServerId]);

    const { scopedAudiences, audienceKeyBySessionKey, observations } = React.useMemo(() => {
        const scopedAudiences = new Map<string, ScopedAudience>();
        const audienceKeyBySessionKey = new Map<string, string>();
        const observations = new Map<string, () => () => void>();
        for (const [key, target] of targets) {
            const { address, audience } = target;
            const scope = scopes.get(address.serverId);
            if (!scope) continue;
            const teamAddress = { serverId: address.serverId, teamId: audience.teamId };
            const teamKey = serverAccountScopedTeamKey(scope, teamAddress);
            if (!observations.has(teamKey)) observations.set(teamKey, () => observeTeam(scope, teamAddress));
            let audienceKey = teamKey;
            if (audience.kind === 'group') {
                const groupId = audience.groupId;
                audienceKey = serverAccountScopedTeamResourceKey(scope, teamAddress, groupId);
                if (!observations.has(audienceKey)) observations.set(audienceKey, () => observeTeamGroup(scope, teamAddress, groupId));
            }
            if (!scopedAudiences.has(audienceKey)) scopedAudiences.set(audienceKey, { ...target, scope });
            audienceKeyBySessionKey.set(key, audienceKey);
        }
        return { scopedAudiences, audienceKeyBySessionKey, observations };
    }, [scopes, targets]);

    const [releases] = React.useState(() => new Map<string, () => void>());
    React.useEffect(() => () => {
        for (const release of releases.values()) release();
        releases.clear();
    }, [releases]);
    React.useEffect(() => {
        for (const [key, release] of releases) {
            if (observations.has(key)) continue;
            releases.delete(key);
            release();
        }
        for (const [key, observe] of observations) {
            if (!releases.has(key)) releases.set(key, observe());
        }
    }, [observations, releases]);

    const readAudienceSnapshots = React.useMemo(() => {
        let previous = new Map<string, AudienceSnapshot>();
        return () => {
            let next = previous;
            for (const [key, { address, audience, scope }] of scopedAudiences) {
                const groupName = audience.kind === 'group'
                    ? readTeamGroup(scope, { serverId: address.serverId, teamId: audience.teamId }, audience.groupId)?.name ?? null
                    : null;
                const presentation = buildSessionContextFacts({ address, audienceContext: audience, audienceScope: scope }).audience;
                const old = previous.get(key);
                if (old?.groupName === groupName && retainIfEqual(old.presentation, presentation) === old.presentation) continue;
                if (next === previous) next = new Map(previous);
                next.set(key, { groupName, presentation });
            }
            previous = next;
            return previous;
        };
    }, [scopedAudiences]);
    const subscribe = React.useCallback((listener: () => void) =>
        subscribeTeamsSnapshots(listener, { scopes: [...scopes.values()], slices: ['team', 'directory', 'groups'] }), [scopes]);
    const snapshots = React.useSyncExternalStore(subscribe, readAudienceSnapshots, readAudienceSnapshots);
    const groups = React.useMemo(() => [...scopedAudiences].flatMap(([key, { scope, audience }]) => {
        const name = snapshots.get(key)?.groupName;
        return audience.kind === 'group' && name ? [{ scope, id: audience.groupId, name }] : [];
    }), [scopedAudiences, snapshots]);
    const groupDisplayNames = useScopedTeamGroupNameProjectionDisplayNames(groups);
    const [presentationsRef] = React.useState<{ current: ReadonlyMap<string, SessionAudiencePresentation | null> }>(() => ({ current: new Map() }));
    const presentationsBySessionKey = React.useMemo(() => {
        const byAudience = new Map<string, SessionAudiencePresentation | null>();
        for (const [key, { address, audience, scope }] of scopedAudiences) {
            const label = audience.kind === 'group' ? groupDisplayNames.get(teamGroupDisplayNameKey(scope, audience.groupId)) : null;
            byAudience.set(key, label
                ? buildSessionContextFacts({ address, audienceContext: audience, audienceScope: scope, audienceLabel: label }).audience
                : snapshots.get(key)?.presentation ?? null);
        }
        const previous = presentationsRef.current;
        const next = new Map<string, SessionAudiencePresentation | null>();
        for (const key of targets.keys()) {
            const audienceKey = audienceKeyBySessionKey.get(key);
            const value = audienceKey === undefined ? null : byAudience.get(audienceKey) ?? null;
            next.set(key, retainIfEqual(previous.get(key), value));
        }
        const result = next.size === previous.size && [...next].every(([key, value]) => previous.get(key) === value)
            ? previous : next;
        presentationsRef.current = result;
        return result;
    }, [audienceKeyBySessionKey, groupDisplayNames, scopedAudiences, snapshots, targets]);

    return React.useMemo(() => ({
        credentialBindingsByServerId,
        scopes,
        presentationsBySessionKey,
    }), [credentialBindingsByServerId, scopes, presentationsBySessionKey]);
}

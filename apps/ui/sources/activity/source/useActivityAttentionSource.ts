import { useSessionAudienceContext } from '@/hooks/teams/useSessionAudienceContext';
import { normalizeSessionAddress, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { buildSessionListHomeObservations } from '@/sync/domains/session/listing/sessionListHomeObservation';
import * as React from 'react';

import { storage, useStorage } from '@/sync/domains/state/storage';
import {
    getActiveServerSnapshot,
    getServerProfilesGeneration,
    listServerProfiles,
    subscribeActiveServer,
    subscribeServerProfiles,
    resolveServerProfileScopeId,
    type ActiveServerSnapshot,
    type ServerProfile,
} from '@/sync/domains/server/serverProfiles';

import { createActivityRequestMachineReachabilitySelector, subscribeActivityRequestMachineReachability } from './activityRequestMachineReachability';
import type { ActivityAttentionSource } from './activityAttentionSourceTypes';
import { createActivityAttentionStoreSourceSelector, createActivityDetailSourceSelector, readActivityAttentionStoreSource } from './createActivityAttentionStoreSourceSelector';
import { observeActivityStore, readActivityStoreChangeScope, type ActivityStoreObservation } from './activityStoreSignatures';
import { useActivityPersonalSessionMembership, type ActivityPersonalSessionMembership } from './activityPersonalSessionMembership';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { StorageState } from '@/sync/store/types';

/** The store source, re-published only when one of the store values it carries moved. */
function createIdentityStoreSourceSelector(includeSessionMessages: boolean, includeFollowRuleFacts: boolean) {
    let previous: ReturnType<typeof readActivityAttentionStoreSource> | undefined;
    return (state: StorageState) => {
        const next = readActivityAttentionStoreSource(state, includeSessionMessages, includeFollowRuleFacts);
        if (previous && (Object.keys(next) as (keyof typeof next)[]).every(key => Object.is(previous![key], next[key]))) return previous;
        previous = next;
        return next;
    };
}

/** The Activity summary source for one personal membership and active Home, as a store selector. */
export function createActivityAttentionSourceSelector(params: Readonly<{
    personalMembership: ActivityPersonalSessionMembership;
    activeServer: ActiveServerSnapshot;
    includeSessionMessages: boolean;
    /**
     * `signature` (default) publishes a new source only when a fact Activity reads changed; it signs
     * the Sessions a publication names (every row only for a structural or gap publication), but its
     * consumer then re-projects the whole source. `identity` publishes whenever a store collection it
     * reads moved, for a reader that follows the changed-id publication itself and so never re-reads
     * unchanged rows.
     */
    changeDetection?: 'signature' | 'identity';
}>): (state: StorageState) => ActivityAttentionSource {
    const { personalMembership, activeServer } = params;
    const includeFollowRuleFacts = Object.values(personalMembership.followRulesByServerId ?? {}).some(snapshot =>
        snapshot.status === 'ready' && snapshot.rules.some(rule => rule.receiver.kind === 'account' && rule.definition.enabled));
    const storeSourceSelector = params.changeDetection === 'identity'
        ? createIdentityStoreSourceSelector(params.includeSessionMessages, includeFollowRuleFacts)
        : createActivityAttentionStoreSourceSelector(
            personalMembership.membershipByServerId,
            { includeSessionMessages: params.includeSessionMessages, includeFollowRuleFacts,
                ruleMembershipByServerId: personalMembership.ruleSessionMembershipByServerId },
        );
    let previousSource: ReturnType<typeof storeSourceSelector> | undefined;
    let selected: ActivityAttentionSource | undefined;
    return (state: StorageState) => {
        const storeSource = storeSourceSelector(state);
        if (previousSource === storeSource && selected) return selected;
        // Membership is fixed for this selector's lifetime. Session arrivals cannot change Home currentness.
        const homeObservations = selected && previousSource?.concurrentSessionListCacheByServerId === storeSource.concurrentSessionListCacheByServerId
            ? selected.sessionListHomeObservationByServerId
            : buildSessionListHomeObservations({
                concurrentSessionListCacheByServerId: storeSource.concurrentSessionListCacheByServerId,
                queryStatesByServerId: personalMembership.statesByServerId,
            });
        previousSource = storeSource;
        selected = {
            ...storeSource,
            activeServer,
            activeServerId: activeServer.serverId,
            personalSessionListMembershipByServerId: personalMembership.membershipByServerId,
            ruleSessionMembershipByServerId: personalMembership.ruleSessionMembershipByServerId,
            personalSessionListQueryStatesByServerId: personalMembership.statesByServerId,
            personalSessionListCoverageComplete: personalMembership.coverageComplete,
            personalFollowRulesByServerId: personalMembership.followRulesByServerId,
            receiverRuleEvaluationByServerId: personalMembership.receiverRuleEvaluationByServerId,
            accountDeliveryMutesByServerId: personalMembership.accountDeliveryMutesByServerId,
            sessionListHomeObservationByServerId: homeObservations,
        };
        return selected;
    };
}

/** The active Home snapshot every Activity source is read against. */
export function useActivityActiveServer(): ActiveServerSnapshot {
    return React.useSyncExternalStore(
        React.useCallback((listener) => {
            return subscribeActiveServer(() => listener());
        }, []),
        getActiveServerSnapshot,
        getActiveServerSnapshot,
    );
}

/** Select at the subscription owner, before a changed source can render closed chrome. */
export function useActivityAttentionStoreSelector(
    includeSessionMessages: boolean,
    detailAddresses?: readonly SessionAddress[],
    changeDetection?: Parameters<typeof createActivityAttentionSourceSelector>[0]['changeDetection'],
): (state: StorageState) => ActivityAttentionSource {
    const personalMembership = useActivityPersonalSessionMembership();
    const activeServer = useActivityActiveServer();
    const shownDetails = includeSessionMessages ? detailAddresses : undefined;
    const includeEveryTranscript = includeSessionMessages && shownDetails === undefined;
    const selectSource = React.useMemo(
        () => createActivityAttentionSourceSelector({ personalMembership, activeServer, includeSessionMessages: includeEveryTranscript, changeDetection }),
        [activeServer, changeDetection, includeEveryTranscript, personalMembership],
    );
    return React.useMemo(() => {
        const select = shownDetails ? createActivityDetailSourceSelector(selectSource, shownDetails) : selectSource;
        return (state: StorageState) => select(state);
    }, [selectSource, shownDetails]);
}

/**
 * The exact-Home scopes the address-admission owner needs for rule-query candidacy. Chrome that
 * projects a count or a pending list does not present Team labels or observe Session audiences,
 * so it needs these scopes and not the full audience context.
 */
export function useActivityRuleAudienceScopes(): ReadonlyMap<string, ServerAccountScope> {
    const personalMembership = useActivityPersonalSessionMembership();
    const homeIds = React.useMemo(() => Object.keys(personalMembership.ruleSessionMembershipByServerId ?? {}),
        [personalMembership.ruleSessionMembershipByServerId]);
    const bindings = useServerCredentialAccountScopeBindings(homeIds);
    return React.useMemo(() => new Map([...bindings].map(([home, binding]) => [home, binding.scope])), [bindings]);
}

export type MountedActivityAttentionSource = ActivityAttentionSource & Required<Pick<ActivityAttentionSource, 'audienceScopes'>>;

/** Summary surfaces never subscribe to or scan detailed transcript messages. */
export function useActivityAttentionSummarySource(): MountedActivityAttentionSource {
    return useActivityAttentionSourceContext(false);
}

export function useActivityAttentionSource(options?: Readonly<{
    includeSessionMessages?: boolean;
    detailAddresses?: readonly SessionAddress[];
    changeDetection?: Parameters<typeof createActivityAttentionSourceSelector>[0]['changeDetection'];
}>): MountedActivityAttentionSource {
    return useActivityAttentionSourceContext(options?.includeSessionMessages !== false, options?.detailAddresses, options?.changeDetection);
}

function useActivityAttentionSourceContext(includeSessionMessages: boolean, detailAddresses?: readonly SessionAddress[],
    changeDetection?: Parameters<typeof createActivityAttentionSourceSelector>[0]['changeDetection']): MountedActivityAttentionSource {
    const subscriptionScope = React.useMemo(() => includeSessionMessages && detailAddresses
        ? { sessionMessages: detailAddresses.map(address => address.sessionId) }
        : undefined, [includeSessionMessages, detailAddresses]);
    const summarySource = useStorage(useActivityAttentionStoreSelector(includeSessionMessages, detailAddresses, changeDetection), subscriptionScope);
    const audienceAddresses = React.useMemo(() => collectActivityAudienceAddresses(summarySource), [
        summarySource.ordinarySessionListMembershipByServerId,
        summarySource.personalSessionListMembershipByServerId,
        summarySource.ruleSessionMembershipByServerId,
        summarySource.sessionsById,
    ]);
    const detail = useActivitySourceDetail(audienceAddresses);
    const source = React.useMemo(() => ({ ...summarySource, ...detail }), [detail, summarySource]);
    const projectReachability = React.useMemo(createActivityRequestMachineReachabilitySelector, []);
    const selectReachability = React.useCallback((state: StorageState) => projectReachability(source, state), [projectReachability, source]);
    useStorage(selectReachability);
    const readReachability = React.useCallback(() => selectReachability(storage.getState()), [selectReachability]);
    const requestMachineReachability = React.useSyncExternalStore(
        subscribeActivityRequestMachineReachability, readReachability, readReachability,
    );
    return React.useMemo(() => ({ ...source, requestMachineReachability }), [requestMachineReachability, source]);
}

/** What a full Activity source adds to the store source: Session audience presentation and Home profiles. */
export type ActivitySourceDetail = Readonly<Required<Pick<ActivityAttentionSource,
    'audienceScopes' | 'audiencePresentationsBySessionKey'>> & {
    serverProfilesById: Readonly<Record<string, ServerProfile>>;
}>;

/** Every Session address whose audience a full Activity source presents. */
export function collectActivityAudienceAddresses(source: Pick<ActivityAttentionSource, 'sessionsById'
    | 'ordinarySessionListMembershipByServerId' | 'personalSessionListMembershipByServerId' | 'ruleSessionMembershipByServerId'>,
): SessionAddress[] {
    const fromMembership = (membership: Readonly<Record<string, readonly string[] | undefined>> | undefined) =>
        Object.entries(membership ?? {}).flatMap(([serverId, ids]) => (ids ?? []).flatMap((id) => {
            const address = normalizeSessionAddress(serverId, id);
            return address ? [address] : [];
        }));
    return [
        ...Object.values(source.sessionsById).flatMap((session) => {
            const address = normalizeSessionAddress(session.serverId, session.id);
            return address ? [address] : [];
        }),
        ...fromMembership(source.ordinarySessionListMembershipByServerId),
        ...fromMembership(source.personalSessionListMembershipByServerId),
        ...fromMembership(source.ruleSessionMembershipByServerId),
    ];
}

/** The audience and Home-profile detail for `audienceAddresses`, kept while neither moved. */
export function useActivitySourceDetail(audienceAddresses: readonly SessionAddress[]): ActivitySourceDetail {
    const serverProfilesGeneration = React.useSyncExternalStore(
        subscribeServerProfiles,
        getServerProfilesGeneration,
        getServerProfilesGeneration,
    );
    const serverProfilesById = React.useMemo(() => {
        const profileEntries = listServerProfiles().flatMap((profile) => [
            [profile.id, profile] as const,
            [resolveServerProfileScopeId(profile), profile] as const,
        ]);
        return Object.fromEntries(profileEntries);
    }, [serverProfilesGeneration]);
    const audience = useSessionAudienceContext(audienceAddresses);
    return React.useMemo(() => ({
        audienceScopes: audience.scopes,
        audiencePresentationsBySessionKey: audience.presentationsBySessionKey,
        serverProfilesById,
    }), [audience.presentationsBySessionKey, audience.scopes, serverProfilesById]);
}

/** The audience addresses of the store's Sessions and memberships, re-read incrementally on row updates. */
function createActivityAudienceAddressesKeySelector(membership: ActivityPersonalSessionMembership) {
    const collectMembershipAddresses = (byServerId: Readonly<Record<string, readonly string[] | undefined>> | undefined): SessionAddress[] =>
        Object.entries(byServerId ?? {}).flatMap(([serverId, ids]) => (ids ?? []).flatMap((id) => {
            const address = normalizeSessionAddress(serverId, id);
            return address ? [address] : [];
        }));
    const staticMembershipAddresses: readonly SessionAddress[] = [
        ...collectMembershipAddresses(membership.membershipByServerId),
        ...collectMembershipAddresses(membership.ruleSessionMembershipByServerId),
    ];
    let observation: ActivityStoreObservation | null = null;
    let previousSessions: StorageState['sessions'] | undefined;
    let previousOrdinary: StorageState['ordinarySessionListMembershipByServerId'] | undefined;
    const sessionAddressById = new Map<string, SessionAddress>();
    let ordinaryAddresses: SessionAddress[] = [];
    let key = '[]';

    return (state: StorageState): string => {
        const delta = state.sessionListRenderableDelta;
        const sessionsChanged = previousSessions !== state.sessions;
        const ordinaryChanged = previousOrdinary !== state.ordinarySessionListMembershipByServerId;
        if (!sessionsChanged && !ordinaryChanged) {
            // Keep the change-scope revision aligned across row-only updates so the next
            // `sessions` update can still take the O(changed) incremental fast path.
            observation = observeActivityStore(state, delta);
            return key;
        }
        const scope = readActivityStoreChangeScope(observation, state, delta);
        observation = observeActivityStore(state, delta);
        previousSessions = state.sessions;
        previousOrdinary = state.ordinarySessionListMembershipByServerId;

        let addressSetChanged = false;
        if (sessionsChanged) {
            if (scope.complete) {
                const nextAddresses = new Map<string, SessionAddress>();
                for (const session of Object.values(state.sessions)) {
                    const address = normalizeSessionAddress(session.serverId, session.id);
                    if (address) nextAddresses.set(session.id, address);
                }
                if (nextAddresses.size !== sessionAddressById.size) {
                    addressSetChanged = true;
                } else {
                    for (const [id, nextAddress] of nextAddresses) {
                        const prev = sessionAddressById.get(id);
                        if (!prev || prev.serverId !== nextAddress.serverId || prev.sessionId !== nextAddress.sessionId) {
                            addressSetChanged = true;
                            break;
                        }
                    }
                }
                if (addressSetChanged) {
                    sessionAddressById.clear();
                    for (const [id, address] of nextAddresses) sessionAddressById.set(id, address);
                }
            } else {
                for (const id of scope.sessionIds) {
                    const session = state.sessions[id];
                    const nextAddress = session ? normalizeSessionAddress(session.serverId, session.id) : null;
                    const prev = sessionAddressById.get(id);
                    if (prev === undefined && nextAddress === null) continue;
                    if (prev && nextAddress && prev.serverId === nextAddress.serverId && prev.sessionId === nextAddress.sessionId) {
                        continue;
                    }
                    addressSetChanged = true;
                    if (nextAddress) sessionAddressById.set(id, nextAddress);
                    else sessionAddressById.delete(id);
                }
            }
        }
        if (ordinaryChanged) {
            ordinaryAddresses = collectMembershipAddresses(state.ordinarySessionListMembershipByServerId);
            addressSetChanged = true;
        }
        if (!addressSetChanged) return key;
        key = JSON.stringify([
            ...sessionAddressById.values(),
            ...ordinaryAddresses,
            ...staticMembershipAddresses,
        ]);
        return key;
    };
}

/**
 * The full source's detail for the store's Session census, for a reader that does not subscribe to the
 * source itself: it renders when the audience address set, an audience or a Home profile moves, never
 * for a Session row write or a transcript delta.
 */
export function useActivityStoreSourceDetail(): ActivitySourceDetail {
    const membership = useActivityPersonalSessionMembership();
    const selectAudienceAddressesKey = React.useMemo(() => createActivityAudienceAddressesKeySelector(membership), [membership]);
    const audienceAddressesKey = useStorage(selectAudienceAddressesKey);
    const audienceAddresses = React.useMemo(() => JSON.parse(audienceAddressesKey) as SessionAddress[], [audienceAddressesKey]);
    return useActivitySourceDetail(audienceAddresses);
}

import * as React from 'react';

import { storage, useStorage } from '@/sync/domains/state/storageStore';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { ActiveServerSnapshot } from '@/sync/domains/server/serverProfiles';
import type { StorageState } from '@/sync/store/types';
import {
    areSessionMachineTargetInputsEqual,
    resolveSessionMachinesForServerId,
} from '@/sync/domains/session/resolveMachineTargetForSessionFromState';

import { areActivityRequestMachineInputsEqual, createActivityRequestMachineReachabilitySelector,
    readActivityRequestMachineInputs, subscribeActivityRequestMachineReachability } from './activityRequestMachineReachability';
import type { ActivityAttentionSource } from './activityAttentionSourceTypes';
import type { ActivityPersonalSessionMembership } from './activityPersonalSessionMembership';
import { useActivityBoundaryRefresh } from './useActivityBoundaryRefresh';
import {
    createActivityAttentionSourceSelector,
    useActivityActiveServer,
    useActivityRuleAudienceScopes,
    useActivityStoreSourceDetail,
    type ActivitySourceDetail,
    type MountedActivityAttentionSource,
} from './useActivityAttentionSource';
import { useActivityPersonalSessionMembership } from './activityPersonalSessionMembership';

/** One projection input: the summary source with its rule audience scopes, the instant, and the store state. */
export type ActivitySourceProjectionInput = Readonly<{
    source: MountedActivityAttentionSource;
    nowMs: number;
    state: StorageState;
}>;

type Projected = Readonly<{ nextAttentionBoundaryMs: number | null }>;

/**
 * A projector may keep state between calls (a per-address table); it is created once per shared
 * projection and again after a freshness boundary, so a boundary always re-projects completely.
 */
export type ActivitySourceProjector<T extends Projected> = Readonly<{
    /** Re-attribute Sessions when this Home's Machines change their display target, or any Home's when null. */
    machineTargetServerId?: string | null;
    /** Called when the source moved. */
    project: (input: ActivitySourceProjectionInput) => T;
    /** Called for a publication the source owner found nothing in, so a changed-id reader keeps its revision. */
    observeUnchangedSource?: (state: StorageState) => void;
}>;

export type ActivitySourceProjectorFactory<T extends Projected> = () => ActivitySourceProjector<T>;

type SharedProjection<T extends Projected> = {
    consumers: number;
    select: (state: StorageState) => T;
    /** A freshness boundary of the published value elapsed: the next read re-projects at the new instant. */
    expire: (boundaryMs: number) => void;
};

type Inputs = Readonly<{
    membership: ActivityPersonalSessionMembership;
    activeServer: ActiveServerSnapshot;
    audienceScopes: ReadonlyMap<string, ServerAccountScope>;
    /** A detailed projection's transcripts-plus-audience source detail; `null` projects the summary source. */
    detail: ActivitySourceDetail | null;
}>;

/** How a shared projection learns that its source moved; see `createActivityAttentionSourceSelector`. */
export type ActivitySourceChangeDetection = 'signature' | 'identity';

type SharedByProjector = Map<ActivitySourceProjectorFactory<Projected>, SharedProjection<Projected>>;

// Every mounted consumer of the same projection with the same inputs reads one selector, one source
// signature and one projection per store publication, instead of one each.
const sharedByMembership = new WeakMap<ActivityPersonalSessionMembership,
    WeakMap<ActiveServerSnapshot, Map<string, Map<ActivitySourceDetail | null, SharedByProjector>>>>();

function audienceScopesKey(scopes: ReadonlyMap<string, ServerAccountScope>): string {
    return JSON.stringify([...scopes].map(([home, scope]) => [home, scope.serverId, scope.accountId]).sort());
}

type MachineTargetInputs = Pick<StorageState, 'machines' | 'machineListByServerId' | 'machineListStatusByServerId'>;

function haveMachineTargetInputsChanged(
    previous: MachineTargetInputs,
    next: MachineTargetInputs,
    serverId: string | null,
    activeServerId: string,
): boolean {
    if (previous.machines === next.machines
        && previous.machineListByServerId === next.machineListByServerId
        && previous.machineListStatusByServerId === next.machineListStatusByServerId) return false;

    const homes = serverId === null
        ? new Set([activeServerId, ...Object.keys(previous.machineListByServerId), ...Object.keys(next.machineListByServerId)])
        : [serverId];
    for (const home of homes) {
        if (!areSessionMachineTargetInputsEqual(
            resolveSessionMachinesForServerId(previous, home),
            resolveSessionMachinesForServerId(next, home),
        )) return true;
    }
    return false;
}

type SharedProjectionStateIdentity = Readonly<{
    isDataReady: StorageState['isDataReady'];
    sessions: StorageState['sessions'];
    sessionListRowsByServerId: StorageState['sessionListRowsByServerId'];
    ordinarySessionListMembershipByServerId: StorageState['ordinarySessionListMembershipByServerId'];
    sessionListIndexByServerId: StorageState['sessionListIndexByServerId'];
    concurrentSessionListCacheByServerId: StorageState['concurrentSessionListCacheByServerId'];
    sessionListRenderableDelta: StorageState['sessionListRenderableDelta'];
    projectAccountRows: StorageState['projectAccountRows'];
    profileScope: StorageState['profileScope'];
    requestMachineInputs: ReturnType<typeof readActivityRequestMachineInputs>;
    machineTargets?: MachineTargetInputs;
    sessionMessages?: StorageState['sessionMessages'];
    sessionOrganizationTagAssignmentsBySessionKey?: StorageState['sessionOrganizationTagAssignmentsBySessionKey'];
    sessionOrganizationFolderAssignmentsBySessionKey?: StorageState['sessionOrganizationFolderAssignmentsBySessionKey'];
}>;

function readSharedProjectionStateIdentity(
    state: StorageState,
    includeSessionMessages: boolean,
    includeFollowRuleFacts: boolean,
    includeMachineTargets: boolean,
): SharedProjectionStateIdentity {
    return {
        isDataReady: state.isDataReady,
        sessions: state.sessions,
        sessionListRowsByServerId: state.sessionListRowsByServerId,
        ordinarySessionListMembershipByServerId: state.ordinarySessionListMembershipByServerId,
        sessionListIndexByServerId: state.sessionListIndexByServerId,
        concurrentSessionListCacheByServerId: state.concurrentSessionListCacheByServerId,
        sessionListRenderableDelta: state.sessionListRenderableDelta,
        projectAccountRows: state.projectAccountRows,
        profileScope: state.profileScope,
        requestMachineInputs: readActivityRequestMachineInputs(state),
        ...(includeMachineTargets ? { machineTargets: {
            machines: state.machines,
            machineListByServerId: state.machineListByServerId,
            machineListStatusByServerId: state.machineListStatusByServerId,
        } } : {}),
        ...(includeSessionMessages ? { sessionMessages: state.sessionMessages } : {}),
        ...(includeFollowRuleFacts ? {
            sessionOrganizationTagAssignmentsBySessionKey: state.sessionOrganizationTagAssignmentsBySessionKey,
            sessionOrganizationFolderAssignmentsBySessionKey: state.sessionOrganizationFolderAssignmentsBySessionKey,
        } : {}),
    };
}

function isSameSharedProjectionStateIdentity(
    previous: SharedProjectionStateIdentity,
    next: SharedProjectionStateIdentity,
    includeSessionMessages: boolean,
    includeFollowRuleFacts: boolean,
): boolean {
    return previous.isDataReady === next.isDataReady
        && previous.sessions === next.sessions
        && previous.sessionListRowsByServerId === next.sessionListRowsByServerId
        && previous.ordinarySessionListMembershipByServerId === next.ordinarySessionListMembershipByServerId
        && previous.sessionListIndexByServerId === next.sessionListIndexByServerId
        && previous.concurrentSessionListCacheByServerId === next.concurrentSessionListCacheByServerId
        && previous.sessionListRenderableDelta === next.sessionListRenderableDelta
        && previous.projectAccountRows === next.projectAccountRows
        && previous.profileScope === next.profileScope
        && areActivityRequestMachineInputsEqual(previous.requestMachineInputs, next.requestMachineInputs)
        && (!includeSessionMessages || previous.sessionMessages === next.sessionMessages)
        && (!includeFollowRuleFacts || (
            previous.sessionOrganizationTagAssignmentsBySessionKey === next.sessionOrganizationTagAssignmentsBySessionKey
            && previous.sessionOrganizationFolderAssignmentsBySessionKey === next.sessionOrganizationFolderAssignmentsBySessionKey
        ));
}

function createSharedProjection<T extends Projected>(inputs: Inputs, createProjector: ActivitySourceProjectorFactory<T>,
    retain: (previous: T | undefined, next: T) => T, changeDetection: ActivitySourceChangeDetection): SharedProjection<T> {
    const includeSessionMessages = inputs.detail !== null;
    const includeFollowRuleFacts = Object.values(inputs.membership.followRulesByServerId ?? {}).some(snapshot =>
        snapshot.status === 'ready' && snapshot.rules.some(rule => rule.receiver.kind === 'account' && rule.definition.enabled));
    const selectSource = createActivityAttentionSourceSelector({
        personalMembership: inputs.membership, activeServer: inputs.activeServer, includeSessionMessages,
        changeDetection,
    });
    const sourceDetail = inputs.detail ?? { audienceScopes: inputs.audienceScopes };
    let projector = createProjector();
    const machineTargetServerId = projector.machineTargetServerId;
    let previousStateIdentity: SharedProjectionStateIdentity | undefined;
    const projectReachability = createActivityRequestMachineReachabilitySelector();
    let previousSelected: ActivityAttentionSource | undefined;
    let base: MountedActivityAttentionSource | undefined;
    let source: MountedActivityAttentionSource | undefined;
    let published: T | undefined;
    let expired = false;
    return {
        consumers: 0,
        select(state) {
            const nowMs = Date.now();
            // A store arrival may get a turn before an already-due boundary timer.
            if (published?.nextAttentionBoundaryMs != null && published.nextAttentionBoundaryMs <= nowMs) expired = true;
            // Compare raw store slice references instead of `previousState === state`: `useStorage`
            // wraps each consumer read in a fresh root Proxy, so identity comparison on `state`
            // missed across mounted consumers while reading the slice fields here keeps every
            // consumer's Proxy key tracking intact.
            const stateIdentity = readSharedProjectionStateIdentity(
                state, includeSessionMessages, includeFollowRuleFacts, machineTargetServerId !== undefined,
            );
            const lastStateIdentity = previousStateIdentity;
            previousStateIdentity = stateIdentity;
            const machineTargetsChanged = machineTargetServerId !== undefined
                && lastStateIdentity?.machineTargets !== undefined && stateIdentity.machineTargets !== undefined
                && haveMachineTargetInputsChanged(
                    lastStateIdentity.machineTargets, stateIdentity.machineTargets, machineTargetServerId, inputs.activeServer.serverId,
                );
            if (published && !expired && !machineTargetsChanged && lastStateIdentity
                && isSameSharedProjectionStateIdentity(lastStateIdentity, stateIdentity, includeSessionMessages, includeFollowRuleFacts)) {
                return published;
            }
            const selected = selectSource(state);
            if (!base || previousSelected !== selected) base = { ...selected, ...sourceDetail };
            const requestMachineReachability = projectReachability(base, state, nowMs);
            if (expired || machineTargetsChanged) {
                expired = false;
                projector = createProjector();
            } else if (published && previousSelected === selected && source?.requestMachineReachability === requestMachineReachability) {
                projector.observeUnchangedSource?.(state);
                return published;
            }
            if (!source || previousSelected !== selected || source.requestMachineReachability !== requestMachineReachability) {
                source = { ...base, requestMachineReachability };
            }
            previousSelected = selected;
            published = retain(published, projector.project({ source, nowMs, state }));
            return published;
        },
        expire(boundaryMs) {
            if (published?.nextAttentionBoundaryMs === boundaryMs) expired = true;
        },
    };
}

function sharedProjectionsFor(inputs: Inputs): SharedByProjector {
    let byServer = sharedByMembership.get(inputs.membership);
    if (!byServer) sharedByMembership.set(inputs.membership, byServer = new WeakMap());
    let byScopes = byServer.get(inputs.activeServer);
    if (!byScopes) byServer.set(inputs.activeServer, byScopes = new Map());
    const scopesKey = audienceScopesKey(inputs.audienceScopes);
    let byDetail = byScopes.get(scopesKey);
    if (!byDetail) byScopes.set(scopesKey, byDetail = new Map());
    let byProjector = byDetail.get(inputs.detail);
    if (!byProjector) byDetail.set(inputs.detail, byProjector = new Map());
    return byProjector;
}

function acquireSharedProjection<T extends Projected>(inputs: Inputs, createProjector: ActivitySourceProjectorFactory<T>,
    retain: (previous: T | undefined, next: T) => T, changeDetection: ActivitySourceChangeDetection): SharedProjection<T> {
    const byProjector = sharedProjectionsFor(inputs);
    let shared = byProjector.get(createProjector as ActivitySourceProjectorFactory<Projected>) as SharedProjection<T> | undefined;
    if (!shared) {
        shared = createSharedProjection(inputs, createProjector, retain, changeDetection);
        byProjector.set(createProjector as ActivitySourceProjectorFactory<Projected>, shared as SharedProjection<Projected>);
    }
    return shared;
}

/** A mounted consumer keeps its projection registered (again, after a remount released it). */
function retainSharedProjection(inputs: Inputs, createProjector: ActivitySourceProjectorFactory<Projected>, shared: SharedProjection<Projected>): void {
    const byProjector = sharedProjectionsFor(inputs);
    if (!byProjector.has(createProjector)) byProjector.set(createProjector, shared);
    shared.consumers += 1;
}

function releaseSharedProjection(inputs: Inputs, createProjector: ActivitySourceProjectorFactory<Projected>, shared: SharedProjection<Projected>): void {
    shared.consumers -= 1;
    if (shared.consumers > 0) return;
    const byScopes = sharedByMembership.get(inputs.membership)?.get(inputs.activeServer);
    const scopesKey = audienceScopesKey(inputs.audienceScopes);
    const byDetail = byScopes?.get(scopesKey);
    const byProjector = byDetail?.get(inputs.detail);
    if (!byScopes || !byDetail || !byProjector || byProjector.get(createProjector) !== shared) return;
    byProjector.delete(createProjector);
    if (byProjector.size > 0) return;
    byDetail.delete(inputs.detail);
    if (byDetail.size === 0) byScopes.delete(scopesKey);
}

/**
 * The summary attention source projected once per publication for every mounted consumer of the same
 * `createProjector` (a module-scope factory, or a stable callback for a consumer-specific projection).
 * `retain` keeps the previous value while it reads the same, so a Session row write that changes nothing
 * projected renders no consumer; a freshness boundary re-projects at the new instant. `presented: false`
 * (a hidden retained surface) holds the last value and reads nothing. A projector that follows the
 * store's changed-id publication itself uses `identity` change detection, so no publication signs the
 * whole corpus; the same factory is always used with the same mode.
 */
type SharedActivitySourceProjectionOptions<T extends Projected, R extends Projected> = Readonly<{
    presented?: boolean;
    changeDetection?: ActivitySourceChangeDetection;
    /** A consumer's own reading of the shared value (stable); returning the previous value renders nothing. */
    pick?: (value: T) => R;
}>;

export function useSharedActivitySourceProjection<T extends Projected, R extends Projected = T>(
    createProjector: ActivitySourceProjectorFactory<T>,
    retain: (previous: T | undefined, next: T) => T,
    options: SharedActivitySourceProjectionOptions<T, R> = {},
): R {
    return useSharedProjection(null, createProjector, retain, options);
}

/**
 * The full Activity source (transcripts, Session audience presentation and Home profiles) projected
 * inside the store subscription, so a consumer renders only when its projection moved: a streamed
 * transcript delta re-classifies its Session and renders nothing while the projection reads the same.
 * Only the audience address set is selected outside the projection, and it moves with the Session
 * census, not with transcripts.
 */
export function useSharedActivitySourceDetailProjection<T extends Projected, R extends Projected = T>(
    createProjector: ActivitySourceProjectorFactory<T>,
    retain: (previous: T | undefined, next: T) => T,
    options: SharedActivitySourceProjectionOptions<T, R> = {},
): R {
    return useSharedProjection(useActivityStoreSourceDetail(), createProjector, retain, options);
}

const subscribeHiddenActivity = () => () => {};

function useSharedProjection<T extends Projected, R extends Projected>(
    detail: ActivitySourceDetail | null,
    createProjector: ActivitySourceProjectorFactory<T>,
    retain: (previous: T | undefined, next: T) => T,
    options: SharedActivitySourceProjectionOptions<T, R>,
): R {
    const presented = options.presented !== false;
    const changeDetection = options.changeDetection ?? 'signature';
    const pick = options.pick;
    const [boundaryVersion, advanceBoundary] = React.useReducer((value: number) => value + 1, 0);
    const membership = useActivityPersonalSessionMembership();
    const activeServer = useActivityActiveServer();
    const audienceScopes = useActivityRuleAudienceScopes();
    const inputs = React.useMemo<Inputs>(() => ({ membership, activeServer, audienceScopes, detail }),
        [activeServer, audienceScopes, detail, membership]);
    const shared = React.useMemo(() => acquireSharedProjection(inputs, createProjector, retain, changeDetection),
        [changeDetection, createProjector, inputs, retain]);
    React.useEffect(() => {
        retainSharedProjection(inputs, createProjector as ActivitySourceProjectorFactory<Projected>, shared as SharedProjection<Projected>);
        return () => releaseSharedProjection(inputs, createProjector as ActivitySourceProjectorFactory<Projected>,
            shared as SharedProjection<Projected>);
    }, [createProjector, inputs, shared]);
    const held = React.useRef<R | undefined>(undefined);
    // `boundaryVersion` re-creates the reader, so the store re-reads after `expire` even without a publication.
    const select = React.useMemo(() => (state: StorageState): R => {
        if (!presented && held.current) return held.current;
        const value = shared.select(state);
        return pick ? pick(value) : value as unknown as R;
    }, [boundaryVersion, pick, presented, shared]);
    useStorage(select);
    const read = React.useCallback(() => select(storage.getState()), [select]);
    const value = React.useSyncExternalStore(
        presented ? subscribeActivityRequestMachineReachability : subscribeHiddenActivity, read, read,
    );
    if (presented) held.current = value;
    const boundaryMs = presented ? value.nextAttentionBoundaryMs : null;
    const refresh = React.useCallback(() => {
        if (boundaryMs !== null) shared.expire(boundaryMs);
        advanceBoundary();
    }, [boundaryMs, shared]);
    useActivityBoundaryRefresh(boundaryMs, refresh);
    return value;
}

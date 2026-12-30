import { canAdvanceActionOperationSnapshotV1, projectActionOperationListSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { createActionOperationAcknowledgementPersistence } from './actionOperationAcknowledgements';
import { createWorkerStatusChanges } from './workerStatusChanges';
import { EMPTY_MANAGED_RECEIPT_INDEX, reconcileManagedMachineReceipts } from './managedMachineReceipts';
import { serverAccountScopedResourceKey, type ServerAccountScope } from '../scope/serverAccountScope';
import { resolveServerProfileScopeIdForIdentifier } from '../server/serverProfiles';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ActionOperationSnapshotV1, ActionOperationStateV1, MachineServiceRowV1 } from '@happier-dev/protocol';

import {
    actionOperationAddressKey,
    actionOperationMachineAddressKey,
    actionOperationRequestAddressKey,
    normalizeActionOperationServerId,
    qualifyActionOperationSnapshot,
    type ActionOperationAddress,
    type ActionOperationMachineAddress,
    type ActionOperationRequestAddress,
    type QualifiedActionOperation,
} from './qualifiedActionOperation';

export type ActionOperationObservation = 'available' | 'reconnecting' | 'unavailable';

export type ActionOperationReadOwner = Readonly<{ accountId: string; machineId: string; actionId: string }>;

function sameReadOwner(left: ActionOperationReadOwner, right: ActionOperationReadOwner): boolean {
    return left.accountId === right.accountId && left.machineId === right.machineId && left.actionId === right.actionId;
}

/** Ordinary admitted Machine facts, not a second reboot receipt or authority. */
export type MachineRebootReadFacts = Readonly<{
    installationId: string | null;
    bootedAt: number | null;
    services: readonly MachineServiceRowV1[] | null;
}>;

/** A held review waits on a person; the Machine is observed normally while it does. */
export function isActionOperationReviewHeld(snapshot: ActionOperationSnapshotV1): boolean {
    return snapshot.observation?.kind === 'review_required';
}

/** Activity and Inbox share the same eligibility; held reviews require a decision. */
export function canDismissActionOperation(
    snapshot: ActionOperationSnapshotV1,
    isUnavailableProjection: boolean,
    hasFollowUpAttention = false,
): boolean {
    if (isActionOperationReviewHeld(snapshot)) return false;
    return snapshot.state === 'failed' || snapshot.state === 'cancelled' || snapshot.state === 'succeeded' && hasFollowUpAttention
        || !isActionOperationTerminal(snapshot.state) && isUnavailableProjection;
}

/** Reachable transport cannot erase the execution owner's uncertainty about an active outcome. */
export function resolveActionOperationObservation(
    snapshot: ActionOperationSnapshotV1,
    transportObservation: ActionOperationObservation,
): ActionOperationObservation {
    return snapshot.observation && !isActionOperationReviewHeld(snapshot) ? 'unavailable' : transportObservation;
}

type ManagedReceiptListener = (keys: readonly string[]) => void;

export type ActionOperationStoreSnapshot = Readonly<{
    operationsByKey: ReadonlyMap<string, QualifiedActionOperation>;
    managedMachineReceiptIndex: typeof EMPTY_MANAGED_RECEIPT_INDEX;
    machineObservationByKey: ReadonlyMap<string, ActionOperationObservation>;
    unavailableOperationKeys: ReadonlySet<string>;
    missingOperationOwnerByKey: ReadonlyMap<string, ActionOperationReadOwner>;
    seenAtByOperationKey: ReadonlyMap<string, Readonly<{ seenAt: number; revision: number }>>;
    dismissedRecentOperationKeys: ReadonlySet<string>;
    dismissedUnavailableOperationKeys: ReadonlySet<string>;
    followUpAttentionByRequestKey: ReadonlyMap<string, string>;
    displayTitleByOperationKey: ReadonlyMap<string, string>;
}>;

export type ActionOperationStore = Readonly<{
    getSnapshot(): ActionOperationStoreSnapshot;
    retainNewSessionContinuation(address: ActionOperationAddress, resume: NonNullable<QualifiedActionOperation['resumeNewSession']>): boolean;
    takeNewSessionContinuation(address: ActionOperationAddress): QualifiedActionOperation['resumeNewSession'] | null;
    subscribe(listener: () => void): () => void;
    subscribeRequest(address: ActionOperationRequestAddress, listener: () => void): () => void;
    subscribeDeploymentBackupRunSettlements(scope: ServerAccountScope, machineId: string, environmentId: string, listener: () => void): () => void;
    subscribeManagedMachineReceipts(keys: readonly string[], listener: ManagedReceiptListener): () => void;
    readWorkerStatusRevision(scope: ServerAccountScope, machineId: string): number;
    subscribeWorkerStatus(scope: ServerAccountScope, machineIds: readonly string[], listener: () => void): () => void;
    mergeSnapshots(input: Readonly<{ serverId: string | null; snapshots: readonly ActionOperationSnapshotV1[]; snapshotComplete?: true }>): void;
    isOperationUnavailable(address: ActionOperationAddress, owner: ActionOperationReadOwner): boolean;
    markOperationUnavailable(input: ActionOperationAddress & ActionOperationReadOwner & Readonly<{ expectedRevision?: number }>): void;
    reobserveMachineAgentIsolation(input: Readonly<{
        serverId: string; accountId: string; machineId: string; operationId: string;
        recovery: NonNullable<QualifiedActionOperation['agentIsolationRecovery']>;
    }>): void;
    reobserveMachineReboot(input: Readonly<{
        serverId: string;
        accountId: string;
        machineId: string;
        operationId: string;
        facts: MachineRebootReadFacts | null;
    }>): void;
    reconcileMachineProjection(input: Readonly<{
        serverId: string;
        accountId: string;
        machineId: string;
        snapshots: readonly ActionOperationSnapshotV1[];
        knownOperationKeys: ReadonlySet<string>;
        managedId?: string;
    }>): void;
    retainAccountMachines(input: Readonly<{
        serverId: string;
        /** Null applies the retention to every Account on this Home. */
        accountId: string | null;
        machineIds: ReadonlySet<string>;
    }>): void;
    setMachineObservation(address: ActionOperationMachineAddress, observation: ActionOperationObservation): void;
    setOperationDisplayTitle(address: ActionOperationAddress, title: string): void;
    markTerminalSeen(address: ActionOperationAddress, seenAt?: number, options?: Readonly<{ bindOnTerminal?: true }>): boolean;
    markAllTerminalSeen(seenAt?: number): boolean;
    dismissRecent(): boolean;
    dismissUnavailable(address: ActionOperationAddress): boolean;
    dismissOperation(address: ActionOperationAddress): boolean;
    markFollowUpNeedsAttention(input: Readonly<{
        serverId: string | null;
        accountId: string;
        requestId: string;
        message: string;
    }>): void;
    reset(): void;
}>;

const EMPTY_STATE: ActionOperationStoreSnapshot = Object.freeze({
    operationsByKey: new Map(),
    managedMachineReceiptIndex: EMPTY_MANAGED_RECEIPT_INDEX,
    machineObservationByKey: new Map(),
    unavailableOperationKeys: new Set<string>(),
    missingOperationOwnerByKey: new Map(),
    seenAtByOperationKey: new Map(),
    dismissedRecentOperationKeys: new Set<string>(),
    dismissedUnavailableOperationKeys: new Set<string>(),
    followUpAttentionByRequestKey: new Map<string, string>(),
    displayTitleByOperationKey: new Map<string, string>(),
});

const TERMINAL_STATES: ReadonlySet<ActionOperationStateV1> = new Set(['succeeded', 'failed', 'cancelled']);

function deploymentBackupRunSubject(scope: ServerAccountScope, machineId: string, environmentId: string): string {
    const serverId = resolveServerProfileScopeIdForIdentifier(scope.serverId);
    return serverAccountScopedResourceKey({ ...scope, serverId }, machineId, environmentId);
}

function deploymentBackupRunSettlementKey(operation: QualifiedActionOperation | undefined): string | null {
    if (!operation) return null;
    const { snapshot } = operation;
    if (snapshot.actionId !== DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1 || !TERMINAL_STATES.has(snapshot.state)) return null;
    const domain = snapshot.domainRef;
    if (domain?.kind !== 'deploymentEnvironment' && domain?.kind !== 'deployment') return null;
    const serverId = resolveServerProfileScopeIdForIdentifier(operation.serverId);
    if (serverId !== resolveServerProfileScopeIdForIdentifier(domain.serverId)) return null;
    return serverAccountScopedResourceKey({ serverId, accountId: snapshot.scope.accountId }, snapshot.scope.machineId, domain.environmentId);
}

function canMergeSnapshot(current: ActionOperationSnapshotV1 | undefined, incoming: ActionOperationSnapshotV1): boolean {
    if (!current) return true;
    return canAdvanceActionOperationSnapshotV1(current, incoming);
}

function retainOperationClientState(incoming: QualifiedActionOperation, current: QualifiedActionOperation | undefined): QualifiedActionOperation {
    const { snapshot } = incoming;
    // A new revision of the uncertain old receipt cannot erase a
    // fresh Machine CHECK. Terminal/review or scope changes retire it.
    const recovery = snapshot.actionId === 'machines.agentIsolation.set'
        && snapshot.observation?.kind === 'outcome_uncertain' && !TERMINAL_STATES.has(snapshot.state)
        && current?.snapshot.scope.accountId === snapshot.scope.accountId
        && current.snapshot.scope.machineId === snapshot.scope.machineId ? current.agentIsolationRecovery : undefined;
    const resumeNewSession = current?.resumeNewSession;
    if (!recovery && !resumeNewSession) return incoming;
    return Object.freeze({ ...incoming, ...(resumeNewSession ? { resumeNewSession } : {}),
        ...(recovery ? { agentIsolationRecovery: recovery } : {}) });
}

function operationKey(operation: QualifiedActionOperation): string {
    return actionOperationAddressKey({ serverId: operation.serverId, operationId: operation.snapshot.operationId });
}

function machineKey(operation: QualifiedActionOperation): string {
    return actionOperationMachineAddressKey({ serverId: operation.serverId, machineId: operation.snapshot.scope.machineId });
}

function machineKeyHasServerId(key: string, serverId: string): boolean {
    try {
        const value: unknown = JSON.parse(key);
        return Array.isArray(value) && value.length === 2 && value[0] === serverId;
    } catch {
        return false;
    }
}

export function createActionOperationStore(): ActionOperationStore {
    let state = EMPTY_STATE;
    const persistence = createActionOperationAcknowledgementPersistence();
    const hydrateScope = (scope: ServerAccountScope) => {
        const entries = persistence.hydrate(scope);
        if (entries.length === 0) return;
        const seenAtByOperationKey = new Map(state.seenAtByOperationKey);
        const dismissedRecentOperationKeys = new Set(state.dismissedRecentOperationKeys);
        for (const entry of entries) {
            const key = actionOperationAddressKey({ serverId: scope.serverId, operationId: entry.operationId });
            // The predecessor has no revision acknowledgement. Bind it once to
            // the first terminal replay, then use current revision semantics.
            if (entry.seenAt !== undefined && !seenAtByOperationKey.has(key)) seenAtByOperationKey.set(key, { seenAt: entry.seenAt, revision: entry.seenRevision ?? -1 });
            if (entry.dismissed) dismissedRecentOperationKeys.add(key);
        }
        state = Object.freeze({ ...state, seenAtByOperationKey, dismissedRecentOperationKeys });
    };
    const bindPredecessorSeenRevision = (
        operation: QualifiedActionOperation,
        pending: Map<string, Readonly<{ seenAt: number; revision: number }>> | null,
    ) => {
        if (!TERMINAL_STATES.has(operation.snapshot.state)) return pending;
        const key = operationKey(operation);
        const seenAtByOperationKey = pending ?? state.seenAtByOperationKey;
        const seen = seenAtByOperationKey.get(key);
        return seen?.revision === -1
            ? new Map(seenAtByOperationKey).set(key, { ...seen, revision: operation.snapshot.revision })
            : pending;
    };
    const listeners = new Set<() => void>();
    const requestListeners = new Map<string, Set<() => void>>();
    const deploymentBackupRunListeners = new Map<string, Set<() => void>>();
    const collectRequestListeners = (operation: QualifiedActionOperation | undefined, deliveries: Set<() => void>) => {
        if (!operation?.snapshot.requestId) return;
        const key = actionOperationRequestAddressKey({
            serverId: operation.serverId,
            accountId: operation.snapshot.scope.accountId,
            requestId: operation.snapshot.requestId,
        });
        for (const listener of requestListeners.get(key) ?? []) deliveries.add(listener);
    };
    const workerStatusChanges = createWorkerStatusChanges();
    const receiptListeners = new Map<string, Set<ManagedReceiptListener>>();
    const publishReceiptChanges = (changed: ReadonlySet<string>) => {
        const deliveries = new Map<ManagedReceiptListener, string[]>();
        for (const key of changed) {
            for (const listener of receiptListeners.get(key) ?? []) {
                const keys = deliveries.get(listener);
                if (keys) keys.push(key);
                else deliveries.set(listener, [key]);
            }
        }
        for (const [listener, keys] of deliveries) listener(keys);
    };
    const publish = (next: ActionOperationStoreSnapshot, persist = true, changedOperationKeys: ReadonlySet<string> | readonly string[] = [],
        receiptDependencies: Readonly<{ observations?: Iterable<string>; requests?: Iterable<string> }> = {}) => {
        if (next.operationsByKey !== state.operationsByKey && next.missingOperationOwnerByKey.size > 0) {
            let missingOperationOwnerByKey: Map<string, ActionOperationReadOwner> | undefined;
            for (const key of changedOperationKeys) {
                const missingOwner = next.missingOperationOwnerByKey.get(key);
                const snapshot = next.operationsByKey.get(key)?.snapshot;
                if (!missingOwner || !snapshot || !sameReadOwner(missingOwner, { ...snapshot.scope, actionId: snapshot.actionId })) continue;
                missingOperationOwnerByKey ??= new Map(next.missingOperationOwnerByKey);
                missingOperationOwnerByKey.delete(key);
            }
            if (missingOperationOwnerByKey) next = Object.freeze({ ...next, missingOperationOwnerByKey });
        }
        if (persist && (next.seenAtByOperationKey !== state.seenAtByOperationKey
            || next.dismissedRecentOperationKeys !== state.dismissedRecentOperationKeys)) {
            persistence.save(next);
        }
        const previous = state;
        const { index, changed } = reconcileManagedMachineReceipts(previous, next, changedOperationKeys,
            receiptDependencies.observations ?? [], receiptDependencies.requests ?? []);
        state = next.managedMachineReceiptIndex === index ? next : Object.freeze({ ...next, managedMachineReceiptIndex: index });
        if (previous.operationsByKey !== next.operationsByKey) workerStatusChanges.publish(previous.operationsByKey, next.operationsByKey, changedOperationKeys);
        publishReceiptChanges(changed);
        if (deploymentBackupRunListeners.size > 0 && previous.operationsByKey !== next.operationsByKey) {
            const deliveries = new Set<() => void>();
            for (const key of changedOperationKeys) {
                const subject = deploymentBackupRunSettlementKey(next.operationsByKey.get(key));
                if (!subject || deploymentBackupRunSettlementKey(previous.operationsByKey.get(key)) === subject) continue;
                for (const listener of deploymentBackupRunListeners.get(subject) ?? []) deliveries.add(listener);
            }
            for (const listener of deliveries) listener();
        }
        if (requestListeners.size > 0 && (previous.operationsByKey !== next.operationsByKey
            || previous.unavailableOperationKeys !== next.unavailableOperationKeys)) {
            const deliveries = new Set<() => void>();
            for (const key of changedOperationKeys) {
                const before = previous.operationsByKey.get(key);
                const after = next.operationsByKey.get(key);
                if (before?.snapshot === after?.snapshot && before?.snapshotComplete === after?.snapshotComplete
                    && previous.unavailableOperationKeys.has(key) === next.unavailableOperationKeys.has(key)) continue;
                collectRequestListeners(before, deliveries);
                collectRequestListeners(after, deliveries);
            }
            for (const listener of deliveries) listener();
        }
        for (const listener of listeners) listener();
    };

    const store: ActionOperationStore = {
        getSnapshot: () => state,
        isOperationUnavailable(address, owner) {
            const key = actionOperationAddressKey(address);
            const snapshot = state.operationsByKey.get(key)?.snapshot;
            if (!snapshot) {
                const missingOwner = state.missingOperationOwnerByKey.get(key);
                return !!missingOwner && sameReadOwner(owner, missingOwner);
            }
            return state.unavailableOperationKeys.has(key)
                && sameReadOwner(owner, { ...snapshot.scope, actionId: snapshot.actionId });
        },
        markOperationUnavailable(input) {
            const key = actionOperationAddressKey(input);
            const current = state.operationsByKey.get(key)?.snapshot;
            if (!current) {
                // Only a direct read of a known accepted operation can record absence before a snapshot.
                if (input.expectedRevision !== undefined) return;
                const owner = state.missingOperationOwnerByKey.get(key);
                if (owner && sameReadOwner(owner, input)) return;
                const { accountId, machineId, actionId } = input;
                const missingOperationOwnerByKey = new Map(state.missingOperationOwnerByKey).set(key, { accountId, machineId, actionId });
                publish(Object.freeze({ ...state, missingOperationOwnerByKey }), false);
                return;
            }
            // A definitive read retires only its own live projection, never newer pushes or terminal history.
            if (!sameReadOwner(input, { ...current.scope, actionId: current.actionId })
                || current.revision !== input.expectedRevision || isActionOperationTerminal(current.state)) return;
            if (state.unavailableOperationKeys.has(key)) return;
            const unavailableOperationKeys = new Set(state.unavailableOperationKeys);
            unavailableOperationKeys.add(key);
            publish(Object.freeze({ ...state, unavailableOperationKeys }), true, [key]);
        },
        retainNewSessionContinuation(address, resume) {
            const key = actionOperationAddressKey(address);
            const current = state.operationsByKey.get(key);
            if (!current) return false;
            const operationsByKey = new Map(state.operationsByKey);
            operationsByKey.set(key, Object.freeze({ ...current, resumeNewSession: resume }));
            publish(Object.freeze({ ...state, operationsByKey }), false, [key]);
            return true;
        },
        takeNewSessionContinuation(address) {
            const key = actionOperationAddressKey(address);
            const current = state.operationsByKey.get(key);
            if (!current?.resumeNewSession) return null;
            const { resumeNewSession, ...operation } = current;
            const operationsByKey = new Map(state.operationsByKey);
            operationsByKey.set(key, Object.freeze(operation));
            publish(Object.freeze({ ...state, operationsByKey }), false, [key]);
            return resumeNewSession;
        },
        readWorkerStatusRevision: workerStatusChanges.read,
        subscribeWorkerStatus: workerStatusChanges.subscribe,
        subscribeManagedMachineReceipts(keys, listener) {
            for (const key of keys) {
                const listeners = receiptListeners.get(key) ?? new Set<ManagedReceiptListener>();
                listeners.add(listener);
                receiptListeners.set(key, listeners);
            }
            return () => {
                for (const key of keys) {
                    const listeners = receiptListeners.get(key);
                    listeners?.delete(listener);
                    if (listeners?.size === 0) receiptListeners.delete(key);
                }
            };
        },
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        subscribeRequest(address, listener) {
            const key = actionOperationRequestAddressKey(address);
            const listeners = requestListeners.get(key) ?? new Set<() => void>();
            listeners.add(listener);
            requestListeners.set(key, listeners);
            return () => {
                listeners.delete(listener);
                if (listeners.size === 0 && requestListeners.get(key) === listeners) requestListeners.delete(key);
            };
        },
        subscribeDeploymentBackupRunSettlements(scope, machineId, environmentId, listener) {
            const subject = deploymentBackupRunSubject(scope, machineId, environmentId);
            const listeners = deploymentBackupRunListeners.get(subject) ?? new Set();
            listeners.add(listener);
            deploymentBackupRunListeners.set(subject, listeners);
            return () => {
                listeners.delete(listener);
                if (listeners.size === 0 && deploymentBackupRunListeners.get(subject) === listeners) deploymentBackupRunListeners.delete(subject);
            };
        },
        mergeSnapshots(input) {
            const serverId = normalizeActionOperationServerId(input.serverId);
            if (!serverId) return;
            let operationsByKey: Map<string, QualifiedActionOperation> | null = null;
            let seenAtByOperationKey: Map<string, Readonly<{ seenAt: number; revision: number }>> | null = null;
            let machineObservationByKey: Map<string, ActionOperationObservation> | null = null;
            let unavailableOperationKeys: Set<string> | null = null;
            let dismissedUnavailableOperationKeys: Set<string> | null = null;

            const changedObservationKeys = new Set<string>();
            for (const snapshot of input.snapshots) {
                hydrateScope({ serverId, accountId: snapshot.scope.accountId });
                const incoming = qualifyActionOperationSnapshot(serverId, snapshot);
                const incomingOperationKey = operationKey(incoming);
                const incomingMachineKey = machineKey(incoming);
                const current = (operationsByKey ?? state.operationsByKey).get(incomingOperationKey);
                // A full read can confirm a missing projection recovered at the same revision.
                // At that revision the only allowed change is enrichment of a list summary.
                const sameCompleteRevision = input.snapshotComplete && current && (state.unavailableOperationKeys.has(incomingOperationKey) || !current.snapshotComplete)
                    && current.snapshot.revision === snapshot.revision
                    && (sameStrictJsonValue(current.snapshot, snapshot)
                        || !current.snapshotComplete && sameStrictJsonValue(current.snapshot, projectActionOperationListSnapshotV1(snapshot)));
                const advances = canMergeSnapshot(current?.snapshot, snapshot);
                if (!sameCompleteRevision && !advances) continue;
                if (state.unavailableOperationKeys.has(incomingOperationKey)) {
                    unavailableOperationKeys ??= new Set(state.unavailableOperationKeys);
                    unavailableOperationKeys.delete(incomingOperationKey);
                }
                if (state.dismissedUnavailableOperationKeys.has(incomingOperationKey)) {
                    dismissedUnavailableOperationKeys ??= new Set(state.dismissedUnavailableOperationKeys);
                    dismissedUnavailableOperationKeys.delete(incomingOperationKey);
                }
                if ((machineObservationByKey ?? state.machineObservationByKey).get(incomingMachineKey) !== 'available') {
                    machineObservationByKey ??= new Map(state.machineObservationByKey);
                    machineObservationByKey.set(incomingMachineKey, 'available');
                    changedObservationKeys.add(incomingMachineKey);
                }
                if (!advances && current?.snapshotComplete) continue;
                const qualified = input.snapshotComplete ? Object.freeze({ ...incoming, snapshotComplete: true as const }) : incoming;
                seenAtByOperationKey = bindPredecessorSeenRevision(qualified, seenAtByOperationKey);
                operationsByKey ??= new Map(state.operationsByKey);
                operationsByKey.set(incomingOperationKey, retainOperationClientState(qualified, current));
            }
            if (!operationsByKey && !seenAtByOperationKey && !machineObservationByKey && !unavailableOperationKeys && !dismissedUnavailableOperationKeys) return;
            publish(Object.freeze({
                ...state,
                operationsByKey: operationsByKey ?? state.operationsByKey,
                seenAtByOperationKey: seenAtByOperationKey ?? state.seenAtByOperationKey,
                machineObservationByKey: machineObservationByKey ?? state.machineObservationByKey,
                unavailableOperationKeys: unavailableOperationKeys ?? state.unavailableOperationKeys,
                dismissedUnavailableOperationKeys: dismissedUnavailableOperationKeys ?? state.dismissedUnavailableOperationKeys,
            }), true, input.snapshots.map(snapshot => actionOperationAddressKey({ serverId, operationId: snapshot.operationId })), { observations: changedObservationKeys });
        },
        reobserveMachineAgentIsolation(input) {
            const key = actionOperationAddressKey(input);
            const current = state.operationsByKey.get(key);
            const snapshot = current?.snapshot;
            if (!current || !snapshot || snapshot.actionId !== 'machines.agentIsolation.set'
                || TERMINAL_STATES.has(snapshot.state) || snapshot.scope.accountId !== input.accountId
                || snapshot.scope.machineId !== input.machineId
                || snapshot.observation?.kind !== 'outcome_uncertain'
                || sameStrictJsonValue(current.agentIsolationRecovery, input.recovery)) return;
            const operationsByKey = new Map(state.operationsByKey);
            operationsByKey.set(key, Object.freeze({ ...current, agentIsolationRecovery: Object.freeze(input.recovery) }));
            publish(Object.freeze({ ...state, operationsByKey }), true, [key]);
        },
        reobserveMachineReboot(input) {
            const serverId = normalizeActionOperationServerId(input.serverId);
            if (!serverId) return;
            const key = actionOperationAddressKey({ serverId, operationId: input.operationId });
            const current = state.operationsByKey.get(key)?.snapshot;
            if (!current || !state.unavailableOperationKeys.has(key) || TERMINAL_STATES.has(current.state)
                || current.actionId !== 'machines.reboot' || current.domainRef?.kind !== 'machineReboot'
                || current.scope.accountId !== input.accountId || current.scope.machineId !== input.machineId) return;
            const basis = current.domainRef.basis;
            const facts = input.facts;
            const rows = new Map(facts?.services?.map(row => [row.serviceId, row]));
            const expected = basis?.expectedRunningServiceIds.map(id => rows.get(id)) ?? [];
            const restored = !!basis?.dispatchStarted && basis.expectedRunningServicesKnown
                && facts?.installationId === current.domainRef.installationId
                && facts.bootedAt !== null && facts.bootedAt !== basis.bootedAt && facts.services !== null
                && expected.every(row => !!row && !row.unavailableReason
                    && (row.state === 'healthy' || row.state === 'running')
                    && (!row.native || row.native.phase === 'running' && row.native.readiness !== 'not_ready'));
            if (!restored && current.observation?.kind === 'outcome_uncertain'
                && current.observation.code === 'action_outcome_unknown') return;
            const { observation: _oldObservation, error: _oldError, ...retained } = current;
            const next: ActionOperationSnapshotV1 = restored && basis ? {
                ...retained, revision: current.revision + 1, state: 'succeeded', cancellation: 'unsupported',
                settledAt: Math.max(current.startedAt ?? current.createdAt, Date.now()),
                progress: { kind: 'phase', label: current.title, phase: expected.some(row => row?.state !== 'healthy'
                    && row?.native?.readiness !== 'ready') ? 'reboot.restored_unverified' : 'reboot.restored' },
                result: { kind: 'accepted', operation: { operationId: current.operationId }, bootedAt: basis.bootedAt },
            } : { ...current, revision: current.revision + 1,
                observation: { kind: 'outcome_uncertain', code: 'action_outcome_unknown' } };
            const operationsByKey = new Map(state.operationsByKey);
            operationsByKey.set(key, qualifyActionOperationSnapshot(serverId, next));
            const unavailableOperationKeys = new Set(state.unavailableOperationKeys);
            if (restored) unavailableOperationKeys.delete(key);
            publish(Object.freeze({ ...state, operationsByKey, unavailableOperationKeys }), true, [key]);
        },
        reconcileMachineProjection(input) {
            const serverId = normalizeActionOperationServerId(input.serverId);
            if (!serverId) return;
            hydrateScope({ serverId, accountId: input.accountId });
            const listedOperationKeys = new Set(input.snapshots.map((snapshot) => actionOperationAddressKey({
                serverId,
                operationId: snapshot.operationId,
            })));
            let operationsByKey: Map<string, QualifiedActionOperation> | null = null;
            let seenAtByOperationKey: Map<string, Readonly<{ seenAt: number; revision: number }>> | null = null;
            let unavailableOperationKeys: Set<string> | null = null;
            let dismissedUnavailableOperationKeys: Set<string> | null = null;
            let dismissedRecentOperationKeys: Set<string> | null = null;
            let displayTitleByOperationKey: Map<string, string> | null = null;
            // The complete list cannot retire decisions for rows accepted after
            // its read began, just as it cannot retire those snapshots.
            const retainedAcknowledgementKeys = new Set(listedOperationKeys);
            for (const [currentOperationKey, operation] of state.operationsByKey) {
                const snapshot = operation.snapshot;
                if (operation.serverId !== serverId || snapshot.scope.accountId !== input.accountId || snapshot.scope.machineId !== input.machineId) continue;
                if (!input.knownOperationKeys.has(currentOperationKey)) retainedAcknowledgementKeys.add(currentOperationKey);
                if (listedOperationKeys.has(currentOperationKey)) {
                    if (state.unavailableOperationKeys.has(currentOperationKey)) {
                        unavailableOperationKeys ??= new Set(state.unavailableOperationKeys);
                        unavailableOperationKeys.delete(currentOperationKey);
                    }
                    if (state.dismissedUnavailableOperationKeys.has(currentOperationKey)) {
                        dismissedUnavailableOperationKeys ??= new Set(state.dismissedUnavailableOperationKeys);
                        dismissedUnavailableOperationKeys.delete(currentOperationKey);
                    }
                    continue;
                }
                if (!input.knownOperationKeys.has(currentOperationKey)) continue;
                // This surviving holder proved recovery after the target lost its
                // in-memory receipt. A later empty daemon list cannot erase it.
                if (snapshot.actionId === 'machines.reboot' && snapshot.domainRef?.kind === 'machineReboot'
                    && snapshot.state === 'succeeded' && snapshot.progress?.kind === 'phase'
                    && (snapshot.progress.phase === 'reboot.restored' || snapshot.progress.phase === 'reboot.restored_unverified')) {
                    retainedAcknowledgementKeys.add(currentOperationKey);
                    continue;
                }
                if (!TERMINAL_STATES.has(snapshot.state)) {
                    if (!state.unavailableOperationKeys.has(currentOperationKey)) {
                        unavailableOperationKeys ??= new Set(state.unavailableOperationKeys);
                        unavailableOperationKeys.add(currentOperationKey);
                    }
                    continue;
                }
                operationsByKey ??= new Map(state.operationsByKey);
                operationsByKey.delete(currentOperationKey);
                if (state.seenAtByOperationKey.has(currentOperationKey)) {
                    seenAtByOperationKey ??= new Map(state.seenAtByOperationKey);
                    seenAtByOperationKey.delete(currentOperationKey);
                }
                if (state.dismissedUnavailableOperationKeys.has(currentOperationKey)) {
                    dismissedUnavailableOperationKeys ??= new Set(state.dismissedUnavailableOperationKeys);
                    dismissedUnavailableOperationKeys.delete(currentOperationKey);
                }
                if (state.unavailableOperationKeys.has(currentOperationKey)) {
                    unavailableOperationKeys ??= new Set(state.unavailableOperationKeys);
                    unavailableOperationKeys.delete(currentOperationKey);
                }
                if (state.displayTitleByOperationKey.has(currentOperationKey)) {
                    displayTitleByOperationKey ??= new Map(state.displayTitleByOperationKey);
                    displayTitleByOperationKey.delete(currentOperationKey);
                }
            }

            // Persisted decisions track the controller, so a single allocation cannot retire them.
            if (!input.managedId) {
                for (const key of persistence.prune({ serverId, accountId: input.accountId },
                    machineId => machineId !== input.machineId, retainedAcknowledgementKeys)) {
                    seenAtByOperationKey ??= new Map(state.seenAtByOperationKey);
                    seenAtByOperationKey.delete(key);
                    dismissedRecentOperationKeys ??= new Set(state.dismissedRecentOperationKeys);
                    dismissedRecentOperationKeys.delete(key);
                }
            }

            for (const snapshot of input.snapshots) {
                if (snapshot.scope.accountId !== input.accountId || snapshot.scope.machineId !== input.machineId) continue;
                const incoming = qualifyActionOperationSnapshot(serverId, snapshot);
                const incomingOperationKey = operationKey(incoming);
                const current = (operationsByKey ?? state.operationsByKey).get(incomingOperationKey);
                if (!canMergeSnapshot(current?.snapshot, snapshot)) continue;
                operationsByKey ??= new Map(state.operationsByKey);
                seenAtByOperationKey = bindPredecessorSeenRevision(incoming, seenAtByOperationKey);
                operationsByKey.set(incomingOperationKey, retainOperationClientState(incoming, current));
            }

            const scopedMachineKey = actionOperationMachineAddressKey({ serverId, machineId: input.machineId });
            let machineObservationByKey: Map<string, ActionOperationObservation> | null = null;
            if (state.machineObservationByKey.get(scopedMachineKey) !== 'available') {
                machineObservationByKey = new Map(state.machineObservationByKey);
                machineObservationByKey.set(scopedMachineKey, 'available');
            }
            if (!operationsByKey && !machineObservationByKey && !seenAtByOperationKey && !unavailableOperationKeys && !dismissedUnavailableOperationKeys && !dismissedRecentOperationKeys && !displayTitleByOperationKey) return;
            publish(Object.freeze({
                ...state,
                operationsByKey: operationsByKey ?? state.operationsByKey,
                machineObservationByKey: machineObservationByKey ?? state.machineObservationByKey,
                seenAtByOperationKey: seenAtByOperationKey ?? state.seenAtByOperationKey,
                dismissedRecentOperationKeys: dismissedRecentOperationKeys ?? state.dismissedRecentOperationKeys,
                unavailableOperationKeys: unavailableOperationKeys ?? state.unavailableOperationKeys,
                dismissedUnavailableOperationKeys: dismissedUnavailableOperationKeys ?? state.dismissedUnavailableOperationKeys,
                displayTitleByOperationKey: displayTitleByOperationKey ?? state.displayTitleByOperationKey,
            }), true, new Set([...input.knownOperationKeys, ...listedOperationKeys]), { observations: machineObservationByKey ? [scopedMachineKey] : [] });
        },
        retainAccountMachines(input) {
            const serverId = normalizeActionOperationServerId(input.serverId);
            if (!serverId) return;
            const scope = { serverId, accountId: input.accountId };
            if (input.accountId !== null) hydrateScope({ serverId, accountId: input.accountId });
            let operationsByKey: Map<string, QualifiedActionOperation> | null = null;
            let seenAtByOperationKey: Map<string, Readonly<{ seenAt: number; revision: number }>> | null = null;
            let unavailableOperationKeys: Set<string> | null = null;
            let dismissedUnavailableOperationKeys: Set<string> | null = null;
            let dismissedRecentOperationKeys: Set<string> | null = null;
            let displayTitleByOperationKey: Map<string, string> | null = null;
            const changedOperationKeys = new Set<string>();
            for (const key of persistence.prune(scope, machineId => input.machineIds.has(machineId))) {
                seenAtByOperationKey ??= new Map(state.seenAtByOperationKey);
                seenAtByOperationKey.delete(key);
                dismissedRecentOperationKeys ??= new Set(state.dismissedRecentOperationKeys);
                dismissedRecentOperationKeys.delete(key);
            }
            for (const [currentOperationKey, operation] of state.operationsByKey) {
                const snapshot = operation.snapshot;
                if (operation.serverId !== serverId || (scope.accountId !== null && snapshot.scope.accountId !== scope.accountId)
                    || input.machineIds.has(snapshot.scope.machineId)) continue;
                operationsByKey ??= new Map(state.operationsByKey);
                operationsByKey.delete(currentOperationKey);
                changedOperationKeys.add(currentOperationKey);
                if (state.seenAtByOperationKey.has(currentOperationKey)) {
                    seenAtByOperationKey ??= new Map(state.seenAtByOperationKey);
                    seenAtByOperationKey.delete(currentOperationKey);
                }
                if (state.unavailableOperationKeys.has(currentOperationKey)) {
                    unavailableOperationKeys ??= new Set(state.unavailableOperationKeys);
                    unavailableOperationKeys.delete(currentOperationKey);
                }
                if (state.dismissedUnavailableOperationKeys.has(currentOperationKey)) {
                    dismissedUnavailableOperationKeys ??= new Set(state.dismissedUnavailableOperationKeys);
                    dismissedUnavailableOperationKeys.delete(currentOperationKey);
                }
                if (state.displayTitleByOperationKey.has(currentOperationKey)) {
                    displayTitleByOperationKey ??= new Map(state.displayTitleByOperationKey);
                    displayTitleByOperationKey.delete(currentOperationKey);
                }
            }
            const retainedMachineKeys = new Set([...input.machineIds].map((machineId) => actionOperationMachineAddressKey({ serverId, machineId })));
            let machineObservationByKey: Map<string, ActionOperationObservation> | null = null;
            const changedObservationKeys: string[] = [];
            for (const currentMachineKey of state.machineObservationByKey.keys()) {
                if (!machineKeyHasServerId(currentMachineKey, serverId) || retainedMachineKeys.has(currentMachineKey)) continue;
                machineObservationByKey ??= new Map(state.machineObservationByKey);
                machineObservationByKey.delete(currentMachineKey);
                changedObservationKeys.push(currentMachineKey);
            }
            if (!operationsByKey && !machineObservationByKey && !seenAtByOperationKey && !unavailableOperationKeys && !dismissedUnavailableOperationKeys && !dismissedRecentOperationKeys && !displayTitleByOperationKey) return;
            publish(Object.freeze({
                ...state,
                operationsByKey: operationsByKey ?? state.operationsByKey,
                machineObservationByKey: machineObservationByKey ?? state.machineObservationByKey,
                seenAtByOperationKey: seenAtByOperationKey ?? state.seenAtByOperationKey,
                dismissedRecentOperationKeys: dismissedRecentOperationKeys ?? state.dismissedRecentOperationKeys,
                unavailableOperationKeys: unavailableOperationKeys ?? state.unavailableOperationKeys,
                dismissedUnavailableOperationKeys: dismissedUnavailableOperationKeys ?? state.dismissedUnavailableOperationKeys,
                displayTitleByOperationKey: displayTitleByOperationKey ?? state.displayTitleByOperationKey,
            }), true, changedOperationKeys, { observations: changedObservationKeys });
        },
        setMachineObservation(address, observation) {
            const serverId = normalizeActionOperationServerId(address.serverId);
            if (!serverId) return;
            const key = actionOperationMachineAddressKey({ ...address, serverId });
            if (state.machineObservationByKey.get(key) === observation) return;
            const machineObservationByKey = new Map(state.machineObservationByKey);
            machineObservationByKey.set(key, observation);
            publish(Object.freeze({ ...state, machineObservationByKey }), true, [], { observations: [key] });
        },
        setOperationDisplayTitle(address, title) {
            const serverId = normalizeActionOperationServerId(address.serverId);
            const operationId = address.operationId.trim();
            const normalizedTitle = title.trim();
            if (!serverId || !operationId || !normalizedTitle) return;
            const key = actionOperationAddressKey({ serverId, operationId });
            if (state.displayTitleByOperationKey.get(key) === normalizedTitle) return;
            const displayTitleByOperationKey = new Map(state.displayTitleByOperationKey);
            displayTitleByOperationKey.set(key, normalizedTitle);
            publish(Object.freeze({ ...state, displayTitleByOperationKey }), false, [key]);
        },
        markTerminalSeen(address, seenAt = Date.now(), options) {
            const serverId = normalizeActionOperationServerId(address.serverId);
            if (!serverId) return false;
            const key = actionOperationAddressKey({ ...address, serverId });
            const qualifiedOperation = state.operationsByKey.get(key);
            const operation = qualifiedOperation?.snapshot;
            if (!qualifiedOperation || !operation || !TERMINAL_STATES.has(operation.state)) {
                if (options?.bindOnTerminal !== true) return false;
                if (state.seenAtByOperationKey.get(key)?.revision === -1) return false;
                const seenAtByOperationKey = new Map(state.seenAtByOperationKey).set(key, { seenAt, revision: -1 });
                publish(Object.freeze({ ...state, seenAtByOperationKey }));
                return true;
            }
            const current = state.seenAtByOperationKey.get(key);
            const shouldAdvanceSeen = !current || current.revision < operation.revision;
            const followUpKey = operation.requestId
                ? actionOperationRequestAddressKey({
                    serverId: qualifiedOperation.serverId,
                    accountId: operation.scope.accountId,
                    requestId: operation.requestId,
                })
                : null;
            const shouldClearFollowUp = followUpKey !== null && state.followUpAttentionByRequestKey.has(followUpKey);
            if (!shouldAdvanceSeen && !shouldClearFollowUp) return false;
            const seenAtByOperationKey = shouldAdvanceSeen
                ? new Map(state.seenAtByOperationKey).set(key, { seenAt, revision: operation.revision })
                : state.seenAtByOperationKey;
            const clearedFollowUpAttentionByRequestKey = shouldClearFollowUp
                ? new Map(state.followUpAttentionByRequestKey)
                : null;
            if (clearedFollowUpAttentionByRequestKey && followUpKey) clearedFollowUpAttentionByRequestKey.delete(followUpKey);
            const followUpAttentionByRequestKey = clearedFollowUpAttentionByRequestKey ?? state.followUpAttentionByRequestKey;
            publish(Object.freeze({ ...state, seenAtByOperationKey, followUpAttentionByRequestKey }), true, [],
                { requests: shouldClearFollowUp ? [followUpKey] : [] });
            return true;
        },
        markAllTerminalSeen(seenAt = Date.now()) {
            const seenAtByOperationKey = new Map(state.seenAtByOperationKey);
            let changed = false;
            for (const [key, operation] of state.operationsByKey) {
                if (!TERMINAL_STATES.has(operation.snapshot.state)) continue;
                const current = seenAtByOperationKey.get(key);
                if (!current || current.seenAt < seenAt || current.revision < operation.snapshot.revision) {
                    seenAtByOperationKey.set(key, { seenAt, revision: operation.snapshot.revision });
                    changed = true;
                }
            }
            if (!changed) return false;
            publish(Object.freeze({ ...state, seenAtByOperationKey }));
            return true;
        },
        dismissRecent() {
            const dismissedRecentOperationKeys = new Set(state.dismissedRecentOperationKeys);
            let changed = false;
            for (const [key, operation] of state.operationsByKey) {
                if ((operation.snapshot.state !== 'succeeded' && operation.snapshot.state !== 'cancelled') || dismissedRecentOperationKeys.has(key)) continue;
                const requestId = operation.snapshot.requestId;
                if (requestId && state.followUpAttentionByRequestKey.has(actionOperationRequestAddressKey({
                    serverId: operation.serverId, accountId: operation.snapshot.scope.accountId, requestId,
                }))) continue;
                dismissedRecentOperationKeys.add(key);
                changed = true;
            }
            if (!changed) return false;
            publish(Object.freeze({ ...state, dismissedRecentOperationKeys }));
            return true;
        },
        dismissOperation(address) {
            const key = actionOperationAddressKey(address);
            const qualified = state.operationsByKey.get(key);
            if (!qualified) return false;
            const operation = qualified.snapshot;
            const followUpKey = operation.requestId ? actionOperationRequestAddressKey({ serverId: qualified.serverId,
                accountId: operation.scope.accountId, requestId: operation.requestId }) : null;
            const hasFollowUpAttention = followUpKey !== null && state.followUpAttentionByRequestKey.has(followUpKey);
            if (!canDismissActionOperation(operation, state.unavailableOperationKeys.has(key), hasFollowUpAttention)) return false;
            if (operation.state === 'failed' || operation.state === 'cancelled') {
                if (state.dismissedRecentOperationKeys.has(key)) return false;
                const dismissedRecentOperationKeys = new Set(state.dismissedRecentOperationKeys).add(key);
                publish(Object.freeze({ ...state, dismissedRecentOperationKeys }));
                return true;
            }
            return hasFollowUpAttention ? store.markTerminalSeen(address) : store.dismissUnavailable(address);
        },
        dismissUnavailable(address) {
            const serverId = normalizeActionOperationServerId(address.serverId);
            if (!serverId) return false;
            const key = actionOperationAddressKey({ ...address, serverId });
            const operation = state.operationsByKey.get(key)?.snapshot;
            if (!operation || isActionOperationReviewHeld(operation) || TERMINAL_STATES.has(operation.state) || !state.unavailableOperationKeys.has(key) || state.dismissedUnavailableOperationKeys.has(key)) return false;
            const dismissedUnavailableOperationKeys = new Set(state.dismissedUnavailableOperationKeys);
            dismissedUnavailableOperationKeys.add(key);
            publish(Object.freeze({ ...state, dismissedUnavailableOperationKeys }));
            return true;
        },
        markFollowUpNeedsAttention(input) {
            const serverId = normalizeActionOperationServerId(input.serverId);
            if (!serverId) return;
            const requestId = input.requestId.trim();
            const accountId = input.accountId.trim();
            const message = input.message.trim();
            if (!requestId || !accountId || !message) return;
            const key = actionOperationRequestAddressKey({ serverId, accountId, requestId });
            if (state.followUpAttentionByRequestKey.get(key) === message) return;
            const followUpAttentionByRequestKey = new Map(state.followUpAttentionByRequestKey);
            followUpAttentionByRequestKey.set(key, message);
            publish(Object.freeze({ ...state, followUpAttentionByRequestKey }), true, [], { requests: [key] });
        },
        reset() {
            persistence.reset();
            if (state === EMPTY_STATE) return;
            publish(EMPTY_STATE, false, [...state.operationsByKey.keys()]);
        },
    };
    return store;
}

export const actionOperationStore = createActionOperationStore();

export function isActionOperationTerminal(state: ActionOperationStateV1): boolean {
    return TERMINAL_STATES.has(state);
}

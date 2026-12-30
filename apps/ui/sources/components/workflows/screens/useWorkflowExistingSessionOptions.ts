import { releaseCompletedServerRequest } from '@/sync/runtime/orchestration/serverScopedRpc/releaseCompletedServerRequest';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import type { SessionRecordingVisibility } from '@/sync/domains/session/listing/recordingPrivacy';
import * as React from 'react';
import { shallow } from 'zustand/shallow';
import { retainShallow } from '@/sync/domains/state/structuralSharing';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';

import { isAutomationSessionCandidate, isAutomationSessionCandidateVisible } from '@/sync/domains/automations/isAutomationSessionCandidate';

/**
 * What the Session is offered for. `continue` (a step or prompt runs in it) needs its Agent to accept
 * automation; `listen` (a trigger's lifecycle source) only needs a visible, unarchived Session of this
 * Account, which is all the lifecycle admission owner checks.
 */
export type WorkflowSessionOptionPurpose = 'continue' | 'listen';
type SessionCandidate = Parameters<typeof isAutomationSessionCandidate>[0];
function admitsSessionOption(purpose: WorkflowSessionOptionPurpose, session: SessionCandidate,
    accountSettings?: Parameters<typeof isAutomationSessionCandidate>[1]): boolean {
    return purpose === 'listen' ? isAutomationSessionCandidateVisible(session) : isAutomationSessionCandidate(session, accountSettings);
}
import { getStorage, useSetting } from '@/sync/domains/state/storage';
import type { Settings } from '@/sync/domains/settings/settings';
import type { WorkflowExistingSessionOption } from '@/sync/domains/workflows/workflowAuthoring';
import {
    areSessionMachineTargetInputsEqual,
    resolveDisplayMachineIdForSessionFromState,
    resolveSessionMachinesForServerId,
} from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import type { StorageState } from '@/sync/store/types';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { machineCollectionValues, type MachineCollection } from '@/sync/domains/machines/identity/machineCollection';
import { hasSameMachineDisplayNameSource, isMachineDisplayNamePending } from '@/utils/sessions/machineDisplayNames';
import { formatSessionWorkContext, getSessionName, getSessionWorkContextParts } from '@/utils/sessions/sessionUtils';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { ensureSessionMetadataInventoryForServerAccountScope } from '@/sync/domains/session/fetchSessionMetadataInventoryForServerAccountScope';
import { readSessionListRowsForServerId, resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { readSessionListRenderableOwnerMetadataView } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { captureServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { createOperationAccountCurrentnessSource } from '@/sync/runtime/orchestration/serverScopedRpc/fetchSessionByIdWithServerScope';
import { readSessionSnapshotsForAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import { serverFetch } from '@/sync/http/client';
import { readAccountSettingsForScope } from '@/sync/domains/state/accountSettingsPersistence';
import { areServerProfileIdentifiersEquivalent, getActiveServerId, getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { readSessionOwnerMetadataView, SESSION_OWNER_METADATA_PROJECTION } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { waitForServerReachable } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { resolveServerScopedTransport } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerScopedTransport';
import { throwIfAborted } from '@/utils/runtime/abortSignals';

type WorkflowSessionOptions = Readonly<{
    existingSessions: readonly WorkflowExistingSessionOption[];
    /** Every continuable Session on any Machine: what the Session drop target resolves against. */
    sessionDropCandidates: readonly WorkflowExistingSessionOption[];
}>;
type WorkflowSessionOptionsState = WorkflowSessionOptions & Readonly<{
    sessionOptionsStatus: 'loading' | 'ready' | 'error';
    /** Reads again after a reported failure, through the same inventory and snapshot owners; only while demanded. */
    retrySessionOptions: () => void;
}>;
type AcquisitionStatus = Readonly<{ acquisition: object | null; status: 'loading' | 'ready' | 'error' }>;
type WorkflowSessionPolicy = Pick<Settings, 'backendEnabledByTargetKey'>;

const NO_OPTIONS: readonly WorkflowExistingSessionOption[] = [];
const NO_ROWS: readonly SessionListRenderableSession[] = [];
const NO_SESSION_OPTIONS: WorkflowSessionOptions = { existingSessions: NO_OPTIONS, sessionDropCandidates: NO_OPTIONS };
const NO_SCOPE: StorageSubscriptionScope = Object.freeze({});
const ALL_HOMES_OPTIONS_SCOPE: StorageSubscriptionScope = Object.freeze({
    sessions: true,
    sessionListRowsByServerId: true,
    sessionListRenderableDelta: true,
    isDataReady: true,
    machines: true,
    machineListByServerId: true,
    machineListStatusByServerId: true,
    getProjectForSession: true,
    projectAccountRows: true,
});
const selectNoRows = () => NO_ROWS;
const selectNoOptions = () => NO_SESSION_OPTIONS;

function sameOptions(left: readonly WorkflowExistingSessionOption[], right: readonly WorkflowExistingSessionOption[]) {
    return left.length === right.length && left.every((option, index) => shallow(option, right[index]));
}

function sameSessionPublication(
    left: StorageState | undefined,
    right: StorageState | undefined,
    serverId: string | null,
): boolean {
    if (!left || !right || left.sessionListRenderableDelta !== right.sessionListRenderableDelta) return false;
    if (left.sessionListRowsByServerId === right.sessionListRowsByServerId) return true;
    return serverId !== null
        && readSessionListRowsForServerId(left.sessionListRowsByServerId, serverId)
            === readSessionListRowsForServerId(right.sessionListRowsByServerId, serverId);
}

/** Only the writer's immediate predecessor proves a delta is exhaustive. */
function changedSessionIds(
    state: StorageState,
    previous: StorageState | undefined,
    serverId: string | null,
): readonly string[] | null {
    if (!previous) return null;
    const delta = state.sessionListRenderableDelta;
    if (delta.revision === previous.sessionListRenderableDelta.revision + 1) {
        return [...new Set([...delta.changedSessionIds, ...delta.removedSessionIds, ...(delta.hydratedSessionIds ?? [])])];
    }
    // Message/local presentation writes may replace Sessions without changing any continuation fact.
    // Metadata admission (including full-record hydration) is named by the Session/list producer.
    if (delta !== previous.sessionListRenderableDelta) return null;
    if (state.sessionListRowsByServerId === previous.sessionListRowsByServerId) return [];
    return serverId !== null
        && readSessionListRowsForServerId(state.sessionListRowsByServerId, serverId)
            === readSessionListRowsForServerId(previous.sessionListRowsByServerId, serverId)
        ? [] : null;
}

function sameMachineListOptionFacts(
    left: readonly Machine[] | null | undefined,
    right: readonly Machine[] | null | undefined,
): boolean {
    if (left === right) return true;
    if (!left || !right || left.length !== right.length) return false;
    if (!areSessionMachineTargetInputsEqual(left, right)) return false;
    for (let index = 0; index < left.length; index += 1) {
        const before = left[index]!;
        const after = right[index]!;
        if (before === after) continue;
        if (!hasSameMachineDisplayNameSource(before, after)
            || isMachineDisplayNamePending(before) !== isMachineDisplayNamePending(after)) {
            return false;
        }
    }
    return true;
}

function sameMachineRecordOptionFacts(
    left: Readonly<Record<string, Machine>>,
    right: Readonly<Record<string, Machine>>,
): boolean {
    if (left === right) return true;
    if (!areSessionMachineTargetInputsEqual(left, right)) return false;
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    for (const id of leftKeys) {
        if (!Object.prototype.hasOwnProperty.call(right, id)) return false;
        const before = left[id];
        const after = right[id];
        if (before === after) continue;
        if (!before || !after) return false;
        if (!hasSameMachineDisplayNameSource(before, after)
            || isMachineDisplayNamePending(before) !== isMachineDisplayNamePending(after)) {
            return false;
        }
    }
    return true;
}

function sameMachineCollectionOptionFacts(
    left: MachineCollection<Machine>,
    right: MachineCollection<Machine>,
): boolean {
    if (left === right) return true;
    if (Array.isArray(left) && Array.isArray(right)) return sameMachineListOptionFacts(left, right);
    if (!Array.isArray(left) && !Array.isArray(right) && !(left instanceof Map) && !(right instanceof Map)) {
        return sameMachineRecordOptionFacts(
            left as Readonly<Record<string, Machine>>,
            right as Readonly<Record<string, Machine>>,
        );
    }
    return sameMachineListOptionFacts(machineCollectionValues(left), machineCollectionValues(right));
}

/** Routine Machine heartbeats (activeAt/seq/daemonStateVersion) do not change display attribution or labels. */
function sameMachineOptionEnvironment(
    previous: StorageState,
    next: StorageState,
    serverId: string | null,
    homeKeys: readonly string[],
): boolean {
    if (previous.machines === next.machines
        && previous.machineListByServerId === next.machineListByServerId
        && previous.machineListStatusByServerId === next.machineListStatusByServerId) {
        return true;
    }
    if (serverId !== null) {
        const previousScoped = resolveSessionMachinesForServerId(previous, serverId);
        const nextScoped = resolveSessionMachinesForServerId(next, serverId);
        if (!sameMachineCollectionOptionFacts(previousScoped, nextScoped)) return false;
        for (const key of homeKeys) {
            if (!sameMachineListOptionFacts(previous.machineListByServerId[key], next.machineListByServerId[key])) {
                return false;
            }
        }
        if (areServerProfileIdentifiersEquivalent(serverId, getActiveServerId())
            && !sameMachineRecordOptionFacts(previous.machines, next.machines)) {
            return false;
        }
        return true;
    }
    if (!sameMachineRecordOptionFacts(previous.machines, next.machines)) return false;
    if (!shallow(previous.machineListStatusByServerId, next.machineListStatusByServerId)) return false;
    const previousLists = previous.machineListByServerId;
    const nextLists = next.machineListByServerId;
    if (previousLists === nextLists) return true;
    const previousKeys = Object.keys(previousLists);
    const nextKeys = Object.keys(nextLists);
    if (previousKeys.length !== nextKeys.length) return false;
    for (const key of previousKeys) {
        if (!Object.prototype.hasOwnProperty.call(nextLists, key)) return false;
        if (!sameMachineListOptionFacts(previousLists[key], nextLists[key])) return false;
    }
    return true;
}

/** Apply each producer publication before React coalesces renders. A fresh read
 * without that immediate predecessor reconstructs the demanded projection. */
function useSessionProjection<T>(
    select: (state: StorageState, previous?: StorageState) => T,
    enabled: boolean,
    scope: StorageSubscriptionScope,
    serverId: string | null,
): T {
    const projection = React.useMemo(() => {
        const store = getStorage();
        let currentState = enabled ? store.getState() : undefined;
        let value = select(currentState ?? store.getState());
        const update = (state: StorageState, previous?: StorageState) => {
            value = select(state, sameSessionPublication(previous, currentState, serverId) ? previous : undefined);
            currentState = state;
        };
        return {
            read: () => {
                if (!enabled) return value;
                const state = store.getState();
                if (state !== currentState) {
                    update(state, sameSessionPublication(state, currentState, serverId) ? currentState : undefined);
                }
                return value;
            },
            subscribe: (notify: () => void) => !enabled ? () => {} : store.subscribe((state, previous) => {
                const before = value;
                update(state, previous);
                if (value !== before) notify();
            }, scope),
        };
    }, [enabled, scope, select, serverId]);
    return React.useSyncExternalStore(projection.subscribe, projection.read, projection.read);
}

function createUnopenedRowsSelector(serverId: string | null, isSessionVisible: SessionRecordingVisibility) {
    let previous = NO_ROWS;
    const members = new Map<string, SessionListRenderableSession>();
    return (state: StorageState, previousState?: StorageState) => {
        const changedIds = changedSessionIds(state, previousState, serverId);
        const rows = serverId === null ? undefined : readSessionListRowsForServerId(state.sessionListRowsByServerId, serverId);
        const ids = changedIds ?? new Set([...members.keys(), ...Object.keys(rows ?? {})]);
        let changed = false;
        for (const id of ids) {
            const row = rows?.[id];
            if (!row || !isSessionVisible({ sessionId: id, serverId }) || !isAutomationSessionCandidateVisible(row)
                || areServerProfileIdentifiersEquivalent(state.sessions[id]?.serverId, serverId)) {
                changed = members.delete(id) || changed;
                continue;
            }
            const before = members.get(id);
            // Only continuation/disclosure facts start another snapshot acquisition; activity is not demand.
            if (before && row.metadataVersion === before.metadataVersion
                && row.metadataLayoutVersion === before.metadataLayoutVersion && row.metadata === before.metadata
                && row.metadataUnavailable === before.metadataUnavailable && row.access === before.access
                && row[SESSION_OWNER_METADATA_PROJECTION] === before[SESSION_OWNER_METADATA_PROJECTION]
                && row.accessLevel === before.accessLevel && row.encryptedContentAvailability === before.encryptedContentAvailability) continue;
            members.set(id, row);
            changed = true;
        }
        if (changed) previous = [...members.values()];
        return previous;
    };
}

/** One option per continuable Session: its title plus the Agent and Machine that tell same-titled Sessions apart. */
function createSessionOption(source: Parameters<typeof getSessionName>[0], serverId: string | undefined,
    sessionId: string, machineId: string): WorkflowExistingSessionOption {
    const parts = getSessionWorkContextParts(source, serverId);
    return { sessionId, machineId, label: getSessionName(source), agentId: parts.agentId,
        contextLabel: formatSessionWorkContext(parts) };
}

function createOptionsSelector(
    serverId: string | null,
    machineId: string | null,
    purpose: WorkflowSessionOptionPurpose,
    homeKeys: readonly string[],
) {
    let previous = NO_SESSION_OPTIONS;
    let environmentInputs: readonly unknown[] | null = null;
    let lastEnvironmentState: StorageState | null = null;
    let optionsById = new Map<string, WorkflowExistingSessionOption>();
    return (state: StorageState, language: ReturnType<typeof usePreferredLanguage>, policy: WorkflowSessionPolicy, isSessionVisible: SessionRecordingVisibility,
        previousState?: StorageState): WorkflowSessionOptions => {
        const environment = [policy, state.isDataReady, state.getProjectForSession, state.projectAccountRows, language, isSessionVisible];
        const machinesUnchanged = lastEnvironmentState !== null
            && sameMachineOptionEnvironment(lastEnvironmentState, state, serverId, homeKeys);
        const changedIds = environmentInputs === null || !shallow(environment, environmentInputs) || !machinesUnchanged
            ? null : changedSessionIds(state, previousState, serverId);
        environmentInputs = environment;
        lastEnvironmentState = state;
        const beforeOptions = optionsById;
        if (changedIds === null) optionsById = new Map();
        const ids = changedIds ?? (state.isDataReady ? Object.keys(state.sessions) : []);
        let changed = changedIds === null;
        for (const id of ids) {
            const session = state.isDataReady ? state.sessions[id] : undefined;
            let option: WorkflowExistingSessionOption | null = null;
            if (session && isSessionVisible({ sessionId: id, serverId: session.serverId })
                && (serverId === null || areServerProfileIdentifiersEquivalent(session.serverId, serverId))
                && admitsSessionOption(purpose, session, policy)) {
                const sessionMachineId = resolveDisplayMachineIdForSessionFromState({
                    state, serverId: session.serverId, sessionId: id, metadata: session.metadata,
                });
                if (sessionMachineId.length > 0) option = createSessionOption(session, session.serverId, id, sessionMachineId);
            }
            if (option === null) changed = optionsById.delete(id) || changed;
            else {
                const before = beforeOptions.get(id);
                const next = before && shallow(before, option) ? before : option;
                if (optionsById.get(id) !== next) { optionsById.set(id, next); changed = true; }
            }
        }
        if (!changed) return previous;
        const options = retainShallow(previous.sessionDropCandidates, [...optionsById.values()]);
        const existing = machineId === null ? options : options.filter(option => option.machineId === machineId);
        const existingSessions = retainShallow(previous.existingSessions, existing);
        if (options !== previous.sessionDropCandidates || existingSessions !== previous.existingSessions) {
            previous = { sessionDropCandidates: options, existingSessions };
        }
        return previous;
    };
}

/**
 * The existing Sessions a workflow step or an Account trigger's prompt may continue (01 §5.5): the
 * canonical Automation Session candidacy, each with the exact Machine the canonical target owner
 * reads for it. Once a Machine is known only its Sessions are offered, because the coordinator
 * refuses a Session on another Machine.
 */
export function useWorkflowExistingSessionOptions(params: Readonly<{
    serverId: string | null;
    machineId: string | null;
    /** Demand for the full chooser/drop projection; visible recorded labels use the exact Session reader. */
    enabled?: boolean;
    /** Defaults to `continue`. */
    purpose?: WorkflowSessionOptionPurpose;
}>): WorkflowSessionOptionsState {
    const { serverId, machineId } = params;
    const purpose = params.purpose ?? 'continue';
    const enabled = params.enabled !== false;
    const isSessionVisible = useSessionRecordingVisibility(enabled);
    const { binding, resolution } = useServerCredentialAccountScopeBinding(serverId);
    const [retries, setRetries] = React.useState(0);
    const retrySessionOptions = React.useCallback(() => setRetries(count => count + 1), []);
    // One acquisition per demand (or retry): an outcome never outlives the acquisition that
    // produced it, so a new demand starts as loading rather than as the last one's error.
    const acquisition = React.useMemo(() => ({}), [binding, enabled, retries]);
    const [inventory, setInventory] = React.useState<AcquisitionStatus>({ acquisition: null, status: 'ready' });
    React.useEffect(() => {
        if (!enabled || !binding) return;
        const controller = new AbortController();
        const retirement = binding.onRetire(() => controller.abort());
        void (async () => {
            if (retries > 0) {
                const profile = getServerProfileById(binding.scope.serverId);
                if (!profile) throw new Error('Session inventory Home unavailable');
                const credentials = await TokenStorage.getCredentialsForServerUrl(profile.serverUrl, { serverId: binding.scope.serverId });
                if (!credentials) throw new Error('Session inventory credentials unavailable');
                // The scoped transport owner selects this Home's carrier (any Home, not only
                // the focused one); the pool probes only that transport. Retry remains loading
                // until it verifies reachability or this demand/Account leaves; no chooser timer.
                const transport = await resolveServerScopedTransport({ profile, credentials });
                try {
                    await waitForServerReachable({ serverUrl: transport.canonicalServerUrl, token: credentials.token,
                        runtimeOrigin: transport.runtimeOrigin, homeCarrier: transport.homeCarrier ?? null,
                        certificateEndpoint: transport.certificateEndpoint, signal: controller.signal });
                } finally {
                    await releaseCompletedServerRequest(transport);
                }
            }
            throwIfAborted(controller.signal);
            if (!binding.isCurrent()) return;
            // Publish the acquisition's actual read admission, not merely its
            // intent. Partial options must not start fresh reads while a retry
            // is still waiting on the canonical reachability owner.
            setInventory({ acquisition, status: 'loading' });
            await ensureSessionMetadataInventoryForServerAccountScope({ scope: binding.scope, accountLifetime: binding,
                signal: controller.signal });
        })().then(() => {
            if (!controller.signal.aborted && binding.isCurrent()) setInventory({ acquisition, status: 'ready' });
        }).catch(() => {
            if (!controller.signal.aborted && binding.isCurrent()) setInventory({ acquisition, status: 'error' });
        });
        return () => { controller.abort(); retirement.dispose(); };
    }, [acquisition, binding, enabled, retries]);
    const inventoryStatus = !binding ? 'ready' : inventory.acquisition === acquisition ? inventory.status : 'loading';
    const inventoryReadStarted = inventory.acquisition === acquisition;

    const homeKeys = React.useMemo(() => resolveSessionListHomeSubscriptionKeys(serverId), [serverId]);
    const unopenedEnabled = enabled && homeKeys.length > 0;
    const unopenedScope = React.useMemo<StorageSubscriptionScope>(() => (
        unopenedEnabled
            ? { sessions: true, sessionListRowsByServerId: homeKeys, sessionListRenderableDelta: true }
            : NO_SCOPE
    ), [homeKeys, unopenedEnabled]);
    const unopenedSelector = React.useMemo(
        () => unopenedEnabled ? createUnopenedRowsSelector(serverId, isSessionVisible) : selectNoRows,
        [isSessionVisible, serverId, unopenedEnabled],
    );
    const unopenedRows = useSessionProjection(unopenedSelector, unopenedEnabled, unopenedScope, serverId);
    const backendEnabledByTargetKey = useSetting('backendEnabledByTargetKey');
    // Automation's Agent policy reads only this Account preference. Unrelated
    // preference edits do not invalidate hydrated options or restart snapshot admission.
    const policy = React.useMemo<WorkflowSessionPolicy>(() => ({ backendEnabledByTargetKey }), [backendEnabledByTargetKey]);
    // Only the displayed option projection is local. Session inventory, paging,
    // read batching, crypto and currentness stay with the existing Session owners.
    const [unopened, setUnopened] = React.useState<Readonly<{
        binding: typeof binding;
        options: readonly WorkflowExistingSessionOption[];
    }> & AcquisitionStatus>({ binding: null, options: NO_OPTIONS, acquisition: null, status: 'ready' });
    const snapshotAcquisition = React.useMemo(() => ({}), [acquisition, unopenedRows, policy, purpose]);
    React.useEffect(() => {
        // Offer admitted pages while the inventory continues. Ordinary bootstrap
        // rows may still lack owner facts; only their missing-detail fallback
        // waits for completion, so paging never restarts a fleet-sized read.
        if (!enabled || !binding || !inventoryReadStarted || inventoryStatus === 'error' || unopenedRows.length === 0) return;
        const controller = new AbortController();
        const retirement = binding.onRetire(() => controller.abort());
        setUnopened(previous => ({ binding, options: previous.binding === binding ? previous.options : NO_OPTIONS,
            acquisition: snapshotAcquisition, status: 'loading' }));
        void (async () => {
            const authority = await captureServerRequestAuthorityForServerAccountScope({ scope: binding.scope,
                activeRequest: (path, init) => serverFetch(path, init) });
            let currentness: ReturnType<typeof createOperationAccountCurrentnessSource> | undefined;
            try {
                const credentials = authority.context.credentials;
                if (!credentials) throw new Error('Session options credentials unavailable');
                const accountCurrentnessSource = createOperationAccountCurrentnessSource({ credentials, request: authority.request,
                    serverId: authority.scope.serverId });
                currentness = accountCurrentnessSource;
                const isCurrent = () => !controller.signal.aborted && binding.isCurrent() && accountCurrentnessSource.isCurrent();
                const accountCurrentness = await accountCurrentnessSource.read();
                if (!isCurrent()) return;
                const state = getStorage().getState();
                const accountSettings = readAccountSettingsForScope({ scope: binding.scope,
                    focusedScope: state.settingsScope, focusedSettings: state.settings });
                const optionsById = new Map<string, WorkflowExistingSessionOption>();
                let failed = false;
                const publishOption = (sessionId: string, option: WorkflowExistingSessionOption | undefined) => {
                    if (option) optionsById.set(sessionId, option);
                    if (!isCurrent()) return;
                    setUnopened(previous => {
                        // Keep last-known options for not-yet-settled rows on
                        // refresh. Only a settled row may replace its answer.
                        const retained = previous.binding === binding ? previous.options : NO_OPTIONS;
                        const index = retained.findIndex(value => value.sessionId === sessionId);
                        if (index < 0 && !option) return previous;
                        const next = [...retained];
                        if (index < 0 && option) next.push(option);
                        else if (option) next[index] = option;
                        else next.splice(index, 1);
                        if (sameOptions(retained, next)) return previous;
                        return { binding, acquisition: snapshotAcquisition,
                            options: next, status: 'loading' };
                    });
                };
                const missingIds: string[] = [];
                for (const row of unopenedRows) {
                    const metadata = readSessionListRenderableOwnerMetadataView(row, {
                        requireAdmitted: { credentials, accountCurrentness, isCurrent },
                    });
                    if (!metadata) { missingIds.push(row.id); continue; }
                    let option: WorkflowExistingSessionOption | undefined;
                    if (admitsSessionOption(purpose, { ...row, ownerMetadataView: metadata }, accountSettings)) {
                        const sessionMachineId = resolveDisplayMachineIdForSessionFromState({ state: getStorage().getState(),
                            serverId: binding.scope.serverId, sessionId: row.id, metadata });
                        if (sessionMachineId) option = createSessionOption(row, binding.scope.serverId, row.id, sessionMachineId);
                    }
                    if (option) optionsById.set(row.id, option);
                }
                if (missingIds.length > 0) {
                    await currentness.ensureCurrent();
                    if (!isCurrent()) return;
                    // The admitted cohort settles together, without N queued
                    // option-array copies. Missing rows keep their last answer
                    // until the exact owner settles each one progressively.
                    const missing = new Set(missingIds);
                    setUnopened(previous => {
                        const retained = new Map((previous.binding === binding ? previous.options : NO_OPTIONS)
                            .map(option => [option.sessionId, option]));
                        const options = unopenedRows.flatMap(row => {
                            const option = optionsById.get(row.id) ?? (missing.has(row.id) ? retained.get(row.id) : undefined);
                            return option ? [option] : [];
                        });
                        return { binding, acquisition: snapshotAcquisition,
                            options: sameOptions(previous.options, options) ? previous.options : options, status: 'loading' };
                    });
                    // Later inventory pages still hold the ciphertext needed to
                    // admit these facts. Keep partial options usable and loading;
                    // do not duplicate that work through Session detail reads.
                    if (inventoryStatus !== 'ready') return;
                    await readSessionSnapshotsForAuthority({ authority, sessionIds: missingIds,
                        includeTurns: false, signal: controller.signal, isCurrent, accountCurrentnessSource: currentness,
                        onResult: (sessionId, result) => {
                            let option: WorkflowExistingSessionOption | undefined;
                            if (!result.ok) failed = true;
                            else {
                                const session = result.snapshot.session;
                                if (admitsSessionOption(purpose, session, accountSettings)) {
                                    const sessionMachineId = resolveDisplayMachineIdForSessionFromState({ state: getStorage().getState(),
                                        serverId: binding.scope.serverId, sessionId, metadata: readSessionOwnerMetadataView(session) });
                                    if (sessionMachineId) option = createSessionOption(session, binding.scope.serverId, sessionId, sessionMachineId);
                                }
                            }
                            publishOption(sessionId, option);
                        } });
                }
                await currentness.ensureCurrent();
                const options = unopenedRows.flatMap(row => {
                    const option = optionsById.get(row.id);
                    return option ? [option] : [];
                });
                if (isCurrent()) setUnopened(previous => ({ binding, acquisition: snapshotAcquisition,
                    options: sameOptions(previous.options, options) ? previous.options : options, status: failed ? 'error' : 'ready' }));
            } finally { currentness?.dispose(); await releaseCompletedServerRequest(authority); }
        })().catch(() => {
            if (!controller.signal.aborted && binding.isCurrent()) setUnopened(previous => ({ ...previous, acquisition: snapshotAcquisition, status: 'error' }));
        });
        return () => { controller.abort(); retirement.dispose(); };
    }, [snapshotAcquisition, binding, enabled, inventoryReadStarted, inventoryStatus, unopenedRows, policy, purpose]);
    const unopenedStatus = unopened.acquisition === snapshotAcquisition ? unopened.status : 'loading';
    // Every Session the canonical candidacy owner can continue, on any Machine
    // of this server: the drop target needs them to state *why* a Session on
    // another Machine is refused (07 J19), while the picker offers only the
    // Where Machine's.
    const optionsScope = React.useMemo<StorageSubscriptionScope>(() => {
        if (homeKeys.length === 0) return ALL_HOMES_OPTIONS_SCOPE;
        return {
            sessions: true,
            sessionListRowsByServerId: homeKeys,
            sessionListRenderableDelta: true,
            isDataReady: true,
            machines: true,
            machineListByServerId: homeKeys,
            machineListStatusByServerId: homeKeys,
            getProjectForSession: true,
            projectAccountRows: true,
        };
    }, [homeKeys]);
    const language = usePreferredLanguage();
    const selector = React.useMemo(
        () => createOptionsSelector(serverId, machineId, purpose, homeKeys),
        [enabled, homeKeys, serverId, machineId, purpose, isSessionVisible, language, policy],
    );
    const selectHydrated = React.useCallback((state: StorageState, previous?: StorageState) => enabled ? selector(state, language, policy, isSessionVisible, previous) : selectNoOptions(),
        [enabled, isSessionVisible, language, policy, selector]);
    const hydrated = useSessionProjection(selectHydrated, enabled, optionsScope, serverId);
    return React.useMemo<WorkflowSessionOptionsState>(() => {
        const ids = new Set(unopenedRows.map(row => row.id));
        const extra = unopened.binding === binding && binding?.isCurrent()
            ? unopened.options.filter(option => ids.has(option.sessionId) && isSessionVisible({ serverId, sessionId: option.sessionId })) : NO_OPTIONS;
        const candidates = extra.length ? [...hydrated.sessionDropCandidates, ...extra] : hydrated.sessionDropCandidates;
        return { sessionDropCandidates: candidates,
            existingSessions: extra.length ? candidates.filter(option => machineId === null || option.machineId === machineId) : hydrated.existingSessions,
            sessionOptionsStatus: !enabled ? 'ready' : serverId && resolution.kind !== 'bound'
                ? resolution.kind === 'resolving' ? 'loading' : 'error'
                : inventoryStatus === 'error' || unopenedRows.length > 0 && unopenedStatus === 'error' ? 'error'
                    : inventoryStatus === 'loading' || unopenedRows.length > 0 && unopenedStatus === 'loading' ? 'loading' : 'ready',
            retrySessionOptions };
    }, [binding, enabled, hydrated, inventoryStatus, isSessionVisible, machineId, resolution, retrySessionOptions, serverId, unopened, unopenedRows, unopenedStatus]);
}

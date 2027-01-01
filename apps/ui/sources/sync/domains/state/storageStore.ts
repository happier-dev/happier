import { create } from 'zustand';

import { createArtifactsDomain } from '../../store/domains/artifacts';
import { createAuthoringMemoryDomain } from '../../store/domains/authoringMemory';
import { createAutomationsDomain } from '../../store/domains/automations';
import { createFeedDomain } from '../../store/domains/feed';
import { createFriendsDomain } from '../../store/domains/friends';
import { createMachinesDomain, publishMachineInventoryReceipt, subscribeMachineUpdates } from '../../store/domains/machines';
import { createMachinePoolsDomain } from '../../store/domains/machinePools';
import { createProjectAccountRowsDomain } from '../../store/domains/projectAccountRows';
import { createMessagesDomain } from '../../store/domains/messages';
import { createPendingDomain } from '../../store/domains/pending';
import { createPetsDomain } from '../../store/domains/pets';
import { createProfileDomain } from '../../store/domains/profile';
import { createRealtimeDomain } from '../../store/domains/realtime';
import { createSessionOrganizationDomain } from '../../store/domains/sessionOrganization';
import { createSessionsDomain } from '../../store/domains/sessions';
import { createSettingsDomain } from '../../store/domains/settings';
import { createTodosDomain } from '../../store/domains/todos';
import { createTranscriptLoadingDomain } from '../../store/domains/transcriptLoading';
import { createWorkflowRunsDomain } from '../../store/domains/workflowRuns';
import type { StorageState } from '../../store/types';
import { registerStorageStateReader, registerStorageStateSubscribe, registerStorageMachineUpdateSubscribe } from './storageStateReaderBridge';
import { syncPerformanceTelemetry } from '../../runtime/syncPerformanceTelemetry';
import { observeStoragePerformance } from '../../store/storagePerformance';
import { readStorageState, scopeStorageSubscriptions } from './scopedStorage';
import { markChangedStorageKeys, type StorageSubscriptionScope } from './storageSubscriptions';
import { indexMachineInventoryAgainst } from '../../store/domains/machines/machineInventory';
import { reconcileActiveSessionMachines } from '../../store/domains/activeSessionMachines';
import { publishSessionRelations } from '../../store/domains/sessionRelations';
import { projectSavedSecretReferenceSettings } from '../../store/domains/settingsSavedSecretReferences';
import { registerMachineNameInventory } from '@/utils/sessions/machineDisplayNames';

export type { SessionListViewItem } from '../session/listing/sessionListViewData';

export const storage = observeStoragePerformance(scopeStorageSubscriptions(create<StorageState>()((set, read) => {
    const get = () => readStorageState(read());
    const settingsDomain = createSettingsDomain<StorageState>({ set, get });
    const authoringMemoryDomain = createAuthoringMemoryDomain<StorageState>({ set, get });
    const profileDomain = createProfileDomain<StorageState>({ set, get });
    const todosDomain = createTodosDomain<StorageState>({ set, get });
    const machinesDomain = createMachinesDomain<StorageState>({ set, get });
    const machinePoolsDomain = createMachinePoolsDomain<StorageState>({ set, get });
    const projectAccountRowsDomain = createProjectAccountRowsDomain<StorageState>({ set, get });
    const { sessionListWarmCache, ...sessionsDomain } = createSessionsDomain<StorageState>({ set, get });
    const sessionOrganizationDomain = createSessionOrganizationDomain<StorageState>({ set, get });
    const pendingDomain = createPendingDomain<StorageState>({ set, get });
    const messagesDomain = createMessagesDomain<StorageState>({ set, get, sessionListWarmCache });
    const transcriptLoadingDomain = createTranscriptLoadingDomain<StorageState>({ set, get });
    const realtimeDomain = createRealtimeDomain<StorageState>({ set });
    const artifactsDomain = createArtifactsDomain<StorageState>({ set, get });
    const workflowRunsDomain = createWorkflowRunsDomain<StorageState>({ set, get });
    const automationsDomain = createAutomationsDomain<StorageState>({ set, get });
    const petsDomain = createPetsDomain<StorageState>({ set, get });
    const friendsDomain = createFriendsDomain<StorageState>({ set, get });
    const feedDomain = createFeedDomain<StorageState>({ set, get });

    return {
        ...settingsDomain,
        ...authoringMemoryDomain,
        ...profileDomain,
        ...sessionsDomain,
        ...sessionOrganizationDomain,
        ...machinesDomain,
        ...machinePoolsDomain,
        ...projectAccountRowsDomain,
        ...artifactsDomain,
        ...workflowRunsDomain,
        ...automationsDomain,
        ...petsDomain,
        ...friendsDomain,
        ...feedDomain,
        ...todosDomain,
        ...pendingDomain,
        ...messagesDomain,
        ...transcriptLoadingDomain,
        ...realtimeDomain,
    };
})), syncPerformanceTelemetry);

function reconcileMachineRecordsForDirectSnapshot(
    state: StorageState,
    incoming: StorageState,
): StorageState['machineRecordsByServerId'] {
    if (incoming.machineListByServerId === state.machineListByServerId) {
        return incoming.machineRecordsByServerId;
    }
    const previousLists = state.machineListByServerId;
    const nextLists = incoming.machineListByServerId;
    const previousRecords = state.machineRecordsByServerId;
    let nextRecords = incoming.machineRecordsByServerId;
    const changedServerIds: string[] = [];
    let receipt: Omit<Parameters<typeof publishMachineInventoryReceipt>[0], 'previousRecords' | 'nextRecords'> | undefined;
    const serverIds = new Set([...Object.keys(previousLists), ...Object.keys(nextLists)]);
    for (const serverId of serverIds) {
        const prevList = previousLists[serverId];
        const nextList = nextLists[serverId];
        if (nextList === prevList) continue;
        // Preserve caller-supplied explicit records when they already moved for this Home.
        if (incoming.machineRecordsByServerId !== previousRecords
            && incoming.machineRecordsByServerId[serverId] !== previousRecords[serverId]) {
            continue;
        }
        const prevRecord = previousRecords[serverId];
        if (!Array.isArray(nextList)) {
            if (prevRecord !== undefined) {
                if (nextRecords === incoming.machineRecordsByServerId) nextRecords = { ...incoming.machineRecordsByServerId };
                delete nextRecords[serverId];
                changedServerIds.push(serverId);
            }
            continue;
        }
        const { byId: nextById, sameMembership } = indexMachineInventoryAgainst(nextList, previousLists[serverId]);
        const changedMachineIds: string[] = [];
        for (const id of Object.keys(nextById)) {
            if (nextById[id] !== prevRecord?.[id]) changedMachineIds.push(id);
        }
        if (prevRecord) {
            for (const id of Object.keys(prevRecord)) {
                if (!Object.hasOwn(nextById, id)) changedMachineIds.push(id);
            }
            if (changedMachineIds.length === 0) continue;
            markChangedStorageKeys(nextById, prevRecord, changedMachineIds);
        }
        if (nextRecords === incoming.machineRecordsByServerId) nextRecords = { ...incoming.machineRecordsByServerId };
        nextRecords[serverId] = nextById;
        changedServerIds.push(serverId);
        receipt = prevRecord && Array.isArray(prevList) && state.machineListStatusByServerId[serverId] !== undefined ? {
            serverId, changedMachineIds, previousList: prevList, nextList, sameMembership,
            rows: changedMachineIds.flatMap(id => nextById[id] && prevRecord[id] ? [{ previous: prevRecord[id]!, current: nextById[id]! }] : []),
        } : undefined;
    }
    if (changedServerIds.length > 0 && nextRecords !== previousRecords) {
        markChangedStorageKeys(nextRecords, previousRecords, changedServerIds);
        // A single Home's same-membership replacement carries the exact changed rows to its readers.
        if (changedServerIds.length === 1 && receipt) {
            publishMachineInventoryReceipt({ ...receipt, previousRecords, nextRecords });
        }
    }
    return nextRecords;
}

// Direct whole-snapshot writes (restore, reset and scoped snapshots) admit relationship inputs
// through the same Session/list producer. Ordinary domain writes use their exact ingress delta.
const setSnapshot = storage.setState;
storage.setState = (partial: StorageState | Partial<StorageState> | ((state: StorageState) => StorageState | Partial<StorageState>), replace?: boolean) => {
    setSnapshot(state => {
        const update = typeof partial === 'function' ? partial(state) : partial;
        if (update === state) return state;
        const incomingSnapshot = replace ? update as StorageState : { ...state, ...update };
        const machineRecordsByServerId = reconcileMachineRecordsForDirectSnapshot(state, incomingSnapshot);
        const withMachineRecords = machineRecordsByServerId === incomingSnapshot.machineRecordsByServerId
            ? incomingSnapshot
            : { ...incomingSnapshot, machineRecordsByServerId };
        const savedSecretReferenceSettings = projectSavedSecretReferenceSettings(withMachineRecords.settings,
            state.settings, state.savedSecretReferenceSettings);
        const snapshot = savedSecretReferenceSettings === withMachineRecords.savedSecretReferenceSettings ? withMachineRecords
            : { ...withMachineRecords, savedSecretReferenceSettings };
        // Full snapshot writers do not carry reducer deltas; replacing their transcript map is the natural invalidation.
        const sessionMessageToolVersion = state.sessionMessageToolVersion + (snapshot.sessionMessages !== state.sessionMessages ? 1 : 0);
        const placement = reconcileActiveSessionMachines(state, snapshot.sessions);
        const next = snapshot.sessionMessageToolVersion === sessionMessageToolVersion
            && snapshot.activeSessionMachinesById === placement.activeSessionMachinesById
            && snapshot.activeSessionCountsByMachineId === placement.activeSessionCountsByMachineId
            ? snapshot : { ...snapshot, ...placement, sessionMessageToolVersion };
        const sessionRelationsByServerId = publishSessionRelations(state, next);
        return sessionRelationsByServerId === next.sessionRelationsByServerId ? next : { ...next, sessionRelationsByServerId };
    }, true);
};

registerStorageStateReader(() => storage.getState());
registerStorageStateSubscribe((listener, scope) => storage.subscribe(listener, scope));
registerStorageMachineUpdateSubscribe(subscribeMachineUpdates);
// Machine names tell same-named Machines apart from the Home lists sync holds (R2-4/R3-3).
registerMachineNameInventory(() => storage.getState().machineListByServerId ?? null);

export function getStorage() {
    return storage;
}

export const useStorage: {
    (): StorageState;
    <T>(selector: (state: StorageState) => T, scope?: StorageSubscriptionScope, equal?: (a: T, b: T) => boolean): T;
} = storage;

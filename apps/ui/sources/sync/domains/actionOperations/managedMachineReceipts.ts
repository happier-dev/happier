import {
    MACHINE_SETUP_APPLY_ACTION_ID_V1,
    MANAGED_ACQUIRE_ACTION_ID_V1,
    MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1,
} from '@happier-dev/protocol/machines/managed/actionIdsV1';

import type { ActionOperationStoreSnapshot } from './actionOperationStore';
import {
    actionOperationMachineAddressKey,
    actionOperationRequestAddressKey,
    normalizeActionOperationServerId,
    type ActionOperationManagedMachineQuery,
    type QualifiedActionOperation,
} from './qualifiedActionOperation';

type ReceiptIndex = ReadonlyMap<string, ReadonlySet<string>>;
export const EMPTY_MANAGED_RECEIPT_INDEX: ReceiptIndex = new Map();

type ReceiptKeyParts = readonly [serverId: string, accountId: string, machineId: string, managedId: string];

function receiptKey(parts: ReceiptKeyParts, setup?: readonly [kind: 'apply' | 'creation', homeId: string, enrolledMachineId: string]): string {
    return JSON.stringify([...parts, setup]);
}

function receiptKeyForOperation(operation: QualifiedActionOperation | undefined): string | null {
    if (!operation) return null;
    const { snapshot, serverId } = operation;
    const { machineId, accountId } = snapshot.scope;
    const attachment = snapshot.domainRef;
    if (attachment?.kind === 'managedMachine') return receiptKey([serverId, accountId, machineId, attachment.id]);
    if (attachment?.kind !== 'machineSetup' || !attachment.managedId) return null;
    const { actionId } = snapshot;
    const scope = [serverId, accountId, machineId, attachment.managedId] as const;
    if (actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1 && machineId === attachment.machineId) {
        return receiptKey(scope, ['apply', attachment.serverId, attachment.machineId]);
    }
    if (actionId === MANAGED_ACQUIRE_ACTION_ID_V1 || actionId === MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1) {
        return receiptKey(scope, ['creation', attachment.serverId, attachment.machineId]);
    }
    return null;
}

export function managedMachineReceiptKeys(query: ActionOperationManagedMachineQuery): readonly string[] {
    const serverId = normalizeActionOperationServerId(query.serverId);
    if (!serverId || !query.accountId || !query.machineId || !query.managedId) return [];
    const key = receiptKey([serverId, query.accountId, query.machineId, query.managedId]);
    if (!query.homeId || !query.enrolledMachineId) return [key];
    return [key,
        receiptKey([serverId, query.accountId, query.machineId, query.managedId], ['creation', query.homeId, query.enrolledMachineId]),
        receiptKey([serverId, query.accountId, query.enrolledMachineId, query.managedId], ['apply', query.homeId, query.enrolledMachineId]),
    ];
}

function observationKey(key: string): string {
    return 'observation:' + key;
}

function requestKey(key: string): string {
    return 'request:' + key;
}

function indexKeys(operation: QualifiedActionOperation, receipt: string): readonly string[] {
    const { serverId, snapshot } = operation;
    const observed = observationKey(actionOperationMachineAddressKey({ serverId, machineId: snapshot.scope.machineId }));
    const requestId = snapshot.requestId;
    return requestId
        ? [receipt, observed, requestKey(actionOperationRequestAddressKey({ serverId, accountId: snapshot.scope.accountId, requestId }))]
        : [receipt, observed];
}

/** Reconcile only the receipts whose operation or visible auxiliary facts changed. */
export function reconcileManagedMachineReceipts(
    previous: ActionOperationStoreSnapshot,
    next: ActionOperationStoreSnapshot,
    changedOperations: Iterable<string>,
    changedObservations: Iterable<string>,
    changedRequests: Iterable<string>,
): Readonly<{ index: ReceiptIndex; changed: ReadonlySet<string> }> {
    const beforeIndex = previous.managedMachineReceiptIndex;
    let index: Map<string, ReadonlySet<string>> | undefined;
    const changed = new Set<string>();
    const editedBuckets = new Map<string, Set<string>>();

    const edit = (indexKey: string, operationKey: string, include: boolean) => {
        let bucket = editedBuckets.get(indexKey);
        if (!bucket) {
            bucket = new Set(beforeIndex.get(indexKey));
            editedBuckets.set(indexKey, bucket);
        }
        if (include) bucket.add(operationKey);
        else bucket.delete(operationKey);
    };

    for (const key of changedOperations) {
        const before = previous.operationsByKey.get(key);
        const after = next.operationsByKey.get(key);
        const replaced = before !== after;
        if (!replaced && previous.unavailableOperationKeys.has(key) === next.unavailableOperationKeys.has(key)
            && previous.displayTitleByOperationKey.get(key) === next.displayTitleByOperationKey.get(key)) continue;
        const beforeReceipt = receiptKeyForOperation(before);
        const afterReceipt = replaced ? receiptKeyForOperation(after) : beforeReceipt;
        if (beforeReceipt) changed.add(beforeReceipt);
        if (afterReceipt) changed.add(afterReceipt);
        if (!replaced) continue;
        const beforeKeys = before && beforeReceipt ? indexKeys(before, beforeReceipt) : [];
        const afterKeys = after && afterReceipt ? indexKeys(after, afterReceipt) : [];
        for (const oldKey of beforeKeys) if (!afterKeys.includes(oldKey)) edit(oldKey, key, false);
        for (const newKey of afterKeys) if (!beforeKeys.includes(newKey)) edit(newKey, key, true);
    }
    for (const [key, bucket] of editedBuckets) {
        index ??= new Map(beforeIndex);
        if (bucket.size) index.set(key, bucket);
        else index.delete(key);
    }
    const currentIndex = index ?? beforeIndex;
    const markReceipts = (dependencyKey: string) => {
        for (const key of currentIndex.get(dependencyKey) ?? []) {
            const receipt = receiptKeyForOperation(next.operationsByKey.get(key));
            if (receipt) changed.add(receipt);
        }
    };
    for (const key of changedObservations) markReceipts(observationKey(key));
    for (const key of changedRequests) markReceipts(requestKey(key));
    return { index: currentIndex.size ? currentIndex : EMPTY_MANAGED_RECEIPT_INDEX, changed };
}

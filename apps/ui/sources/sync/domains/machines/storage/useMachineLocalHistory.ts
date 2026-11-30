import * as React from 'react';
import { LOCAL_HISTORY_ACTION } from '@happier-dev/protocol/actions/specs/localHistoryActionIdsV1';
import {
    LocalHistoryCleanupPreviewResultV1Schema,
    LocalHistoryCleanupSetResultV1Schema,
    LocalHistoryDueListResultV1Schema,
    LocalHistoryItemsResultV1Schema,
    LocalHistoryRetentionSetResultV1Schema,
    LocalHistorySessionsListResultV1Schema,
    LocalHistoryStatusResultV1Schema,
    type LocalHistoryItemV1,
    type LocalHistoryRetentionSetInputV1,
    type LocalHistorySessionsListInputV1,
    type LocalHistoryStatusInputV1,
} from '@happier-dev/protocol/storage/localHistoryV1';

import { requestMachineStorageAction, type MachineStorageReadInput, type MachineStorageResult } from './machineRpc';
import { useMachineStorageTarget, type MachineStorageHookInput } from './useMachineStorage';

type WithoutTarget<T> = Omit<T, 'machineId' | 'serverId'>;
export type LocalHistoryQuery = WithoutTarget<LocalHistorySessionsListInputV1>;
type RetentionQuery = WithoutTarget<LocalHistoryStatusInputV1>;
type RetentionChange = WithoutTarget<LocalHistoryRetentionSetInputV1>;

export function readLocalHistoryStatus(target: MachineStorageReadInput, query: RetentionQuery) {
    return requestMachineStorageAction(target, LOCAL_HISTORY_ACTION.status, query, LocalHistoryStatusResultV1Schema);
}

function readLocalHistoryPage(target: MachineStorageReadInput, query: LocalHistoryQuery) {
    return requestMachineStorageAction(target, LOCAL_HISTORY_ACTION.list, query, LocalHistorySessionsListResultV1Schema);
}

export function readLocalHistoryDue(target: MachineStorageReadInput) {
    return requestMachineStorageAction(target, LOCAL_HISTORY_ACTION.due, {}, LocalHistoryDueListResultV1Schema);
}

export function useMachineLocalHistory(target: MachineStorageHookInput) {
    const { key, enabled, offline } = useMachineStorageTarget(target);
    return React.useMemo(() => ({
        key, enabled, offline,
        previewRetention: (retentionPreview: NonNullable<RetentionQuery['retentionPreview']>) => readLocalHistoryStatus(key, { retentionPreview }),
        setRetention: (change: RetentionChange, reviewedByPerson: boolean) =>
            requestMachineStorageAction({ ...key, reviewedByPerson }, LOCAL_HISTORY_ACTION.setRetention, change, LocalHistoryRetentionSetResultV1Schema),
        previewCleanup: (agentId: string, olderThanDays: number, signal?: AbortSignal) =>
            requestMachineStorageAction({ ...key, signal }, LOCAL_HISTORY_ACTION.preview, { agentId, olderThanDays }, LocalHistoryCleanupPreviewResultV1Schema),
        setCleanup: (agentId: string, olderThanDays: number | null, expectedCurrentDays: number | null, reviewedByPerson: boolean) =>
            requestMachineStorageAction({ ...key, reviewedByPerson }, LOCAL_HISTORY_ACTION.setCleanup, { agentId, olderThanDays, expectedCurrentDays }, LocalHistoryCleanupSetResultV1Schema),
        keep: (items: readonly LocalHistoryItemV1[]) =>
            requestMachineStorageAction(key, LOCAL_HISTORY_ACTION.keep, { items }, LocalHistoryItemsResultV1Schema),
        letGo: (items: readonly LocalHistoryItemV1[]) =>
            requestMachineStorageAction({ ...key, reviewedByPerson: true }, LOCAL_HISTORY_ACTION.letGo, { items }, LocalHistoryItemsResultV1Schema),
    }), [enabled, key, offline]);
}

type LocalHistoryRead<T> = Readonly<{
    value: T | null;
    failure: Extract<MachineStorageResult<never>, { ok: false }> | null;
    pending: boolean;
}>;
const EMPTY = { value: null, failure: null, pending: false } as const;

function useLocalHistoryRead<T>(
    target: ReturnType<typeof useMachineLocalHistory>,
    identity: object,
    revision: number | null,
    request: (input: MachineStorageReadInput) => Promise<MachineStorageResult<T>>,
) {
    const { enabled, key } = target;
    const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
    const [stored, setStored] = React.useState<Readonly<{
        key: typeof key;
        identity: object;
        revision: number | null;
        attempt: number;
        read: LocalHistoryRead<T>;
    }> | null>(null);
    const current = enabled && stored?.key === key && stored.identity === identity && stored.revision === revision;
    React.useEffect(() => {
        if (!enabled) return;
        const controller = new AbortController();
        const input = { ...key, signal: controller.signal };
        void request(input).then((result) => {
            if (controller.signal.aborted) return;
            setStored({ key, identity, revision, attempt, read: result.ok
                ? { value: result.value, failure: null, pending: false }
                : { value: null, failure: result, pending: false } });
        });
        return () => controller.abort();
    }, [attempt, enabled, identity, key, request, revision]);
    const settled = current ? stored.read : EMPTY;
    const pending = enabled && (!current || stored.attempt !== attempt);
    const update = React.useCallback((transform: (value: T) => T) => {
        setStored(previous => {
            if (!previous || previous.key !== key || previous.identity !== identity || previous.revision !== revision
                || previous.read.value === null) return previous;
            return { ...previous, read: { ...previous.read, value: transform(previous.read.value) } };
        });
    }, [identity, key, revision]);
    return { ...settled, pending, retry, update };
}

const TOTALS_QUERY = { includeTotals: true } as const;
const readTotals = (input: MachineStorageReadInput) => readLocalHistoryStatus(input, TOTALS_QUERY);
const DUE_IDENTITY = {};

export function useLocalHistoryTotals(target: ReturnType<typeof useMachineLocalHistory>, revision: number | null) {
    return useLocalHistoryRead(target, TOTALS_QUERY, revision, readTotals);
}

export function useLocalHistoryPage(target: ReturnType<typeof useMachineLocalHistory>, query: LocalHistoryQuery, revision: number | null) {
    const request = React.useCallback((input: MachineStorageReadInput) => readLocalHistoryPage(input, query), [query]);
    return useLocalHistoryRead(target, query, revision, request);
}

export function useLocalHistoryDue(target: ReturnType<typeof useMachineLocalHistory>, dueAt: number | null) {
    const due = dueAt !== null && dueAt <= Date.now();
    return useLocalHistoryRead({ ...target, enabled: target.enabled && due }, DUE_IDENTITY, dueAt, readLocalHistoryDue);
}

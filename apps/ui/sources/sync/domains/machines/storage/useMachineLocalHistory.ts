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
    type LocalHistoryCleanupSetInputV1,
    type LocalHistoryItemV1,
    type LocalHistoryRetentionSetInputV1,
    type LocalHistorySessionsListInputV1,
    type LocalHistorySourceV1,
    type LocalHistoryStatusInputV1,
} from '@happier-dev/protocol/storage/localHistoryV1';

import { useServerScopedMachine } from '@/sync/store/hooks';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { canManageMachine } from '../canManageMachine';
import { requestMachineStorageAction, type MachineStorageReadInput, type MachineStorageResult } from './machineRpc';
import { useMachineStorageTarget, type MachineStorageHookInput } from './useMachineStorage';

type WithoutTarget<T> = Omit<T, 'machineId' | 'serverId'>;
export type LocalHistoryQuery = WithoutTarget<LocalHistorySessionsListInputV1>;
type RetentionQuery = WithoutTarget<LocalHistoryStatusInputV1>;
type RetentionChange = WithoutTarget<LocalHistoryRetentionSetInputV1>;
type CleanupChange = WithoutTarget<LocalHistoryCleanupSetInputV1>;

export function readLocalHistoryStatus(target: MachineStorageReadInput, query: RetentionQuery) {
    return requestMachineStorageAction(target, LOCAL_HISTORY_ACTION.status, query, LocalHistoryStatusResultV1Schema);
}

function readLocalHistoryPage(target: MachineStorageReadInput, query: LocalHistoryQuery) {
    return requestMachineStorageAction(target, LOCAL_HISTORY_ACTION.list, query, LocalHistorySessionsListResultV1Schema);
}

export function readLocalHistoryDue(target: MachineStorageReadInput) {
    return requestMachineStorageAction(target, LOCAL_HISTORY_ACTION.due, {}, LocalHistoryDueListResultV1Schema);
}

export function useMachineKeptReviewDate(target: MachineStorageHookInput): number | null {
    return useServerScopedMachine(target.serverId, target.machineId, machine => {
        if (!canManageMachine(machine)) return null;
        const projected = machine?.metadata?.keptDueAtMs;
        return projected === undefined ? machine?.daemonState?.keptDueAtMs ?? null : projected;
    });
}

export function useMachineLocalHistory(target: MachineStorageHookInput) {
    const { key, enabled, offline } = useMachineStorageTarget(target);
    return React.useMemo(() => {
        // A shorter period reaches the machine only after the person confirmed its count (`reviewedByPerson`).
        const setRetention = (change: RetentionChange, reviewedByPerson = false) => requestMachineStorageAction(
            { ...key, reviewedByPerson }, LOCAL_HISTORY_ACTION.setRetention, change, LocalHistoryRetentionSetResultV1Schema);
        return {
            key, enabled, offline,
            keep: (items: readonly LocalHistoryItemV1[]) =>
                requestMachineStorageAction(key, LOCAL_HISTORY_ACTION.keep, { items }, LocalHistoryItemsResultV1Schema),
            letGo: (items: readonly LocalHistoryItemV1[]) =>
                requestMachineStorageAction({ ...key, reviewedByPerson: true }, LOCAL_HISTORY_ACTION.letGo, { items }, LocalHistoryItemsResultV1Schema),
            previewRetention: (source: LocalHistorySourceV1, days: number) => readLocalHistoryStatus(key, { retentionPreview: { source, days } }),
            setRetention,
            previewCleanup: (agentId: string, olderThanDays: number) => requestMachineStorageAction(
                key, LOCAL_HISTORY_ACTION.preview, { agentId, olderThanDays }, LocalHistoryCleanupPreviewResultV1Schema),
            /** Turning cleanup on or shortening it carries the batch the person confirmed; the machine refuses another one. */
            setCleanup: (change: CleanupChange, reviewedByPerson = false) => requestMachineStorageAction(
                { ...key, reviewedByPerson }, LOCAL_HISTORY_ACTION.setCleanup, change, LocalHistoryCleanupSetResultV1Schema),
            setNever: (source: LocalHistorySourceV1) => setRetention({ source, days: 'never' }),
        };
    }, [enabled, key, offline]);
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
/** A computer from before Session cleanup refuses the unknown field without a code of its own; it is asked again as before. */
async function readTotals(input: MachineStorageReadInput) {
    const read = await readLocalHistoryStatus(input, { ...TOTALS_QUERY, includeCleanupCapabilities: true });
    const refusedInput = !read.ok && read.reason === 'request_failed' && (!read.errorCode || read.errorCode === 'action_failed');
    return refusedInput && !input.signal?.aborted ? readLocalHistoryStatus(input, TOTALS_QUERY) : read;
}
const DUE_IDENTITY = {};

export function useLocalHistoryTotals(target: ReturnType<typeof useMachineLocalHistory>, revision: number | null) {
    return useLocalHistoryRead(target, TOTALS_QUERY, revision, readTotals);
}

export function useLocalHistoryPage(target: ReturnType<typeof useMachineLocalHistory>, query: LocalHistoryQuery, revision: number | null) {
    const request = React.useCallback((input: MachineStorageReadInput) => readLocalHistoryPage(input, query), [query]);
    return useLocalHistoryRead(target, query, revision, request);
}

export function useLocalHistoryDue(target: ReturnType<typeof useMachineLocalHistory>, dueAt: number | null) {
    const { key } = target;
    type Review = Readonly<{ key: typeof key; notice: number | null }>;
    const activeReview = React.useRef<Review | null>(null);
    const [review, setReview] = React.useState<Review | null>(null);
    // The Machine keeps publishing; only this consumer holds its notice while reviewing.
    const notice = review?.key === key ? review.notice : dueAt;
    const readNextNotice = React.useCallback((now: number) => notice !== null && notice > now ? notice : null, [notice]);
    const now = useSessionListRuntimeDeadlineNowMs(readNextNotice, target.enabled && notice !== null);
    const due = notice !== null && notice <= now;
    const read = useLocalHistoryRead({ ...target, enabled: target.enabled && due }, DUE_IDENTITY, notice, readLocalHistoryDue);
    const { retry } = read;

    React.useLayoutEffect(() => () => {
        if (activeReview.current?.key === key) activeReview.current = null;
    }, [key]);
    const beginReview = React.useCallback(() => {
        if (activeReview.current?.key === key) return null;
        const held = { key, notice: dueAt };
        activeReview.current = held;
        setReview(held);
        return (changed: boolean) => {
            if (activeReview.current !== held) return;
            activeReview.current = null;
            setReview(null);
            if (changed) retry();
        };
    }, [dueAt, key, retry]);
    return { ...read, beginReview };
}

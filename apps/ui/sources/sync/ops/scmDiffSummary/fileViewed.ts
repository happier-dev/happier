import {
    ScmFileViewedReadResultV1Schema, ScmFileViewedSetResultV1Schema,
    type ScmComparisonSource,
} from '@happier-dev/protocol/scm/comparison';
import { createScmFileViewedState, type ScmFileViewedSource } from '@/sync/domains/scm/fileViewed';

type FileViewedActions = NonNullable<Extract<ScmComparisonSource, { kind: 'pullRequest' }>['locator']['fileViewedActions']>;

function errorCode(error: unknown): string {
    return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
        ? error.code : 'result_unavailable';
}

/** One presented PR owns its reads and toggles; Action admission remains at the transport. */
export function createScmFileViewedOperations(params: Readonly<{
    actions: FileViewedActions;
    execute: (invocation: FileViewedActions['read'], signal: AbortSignal) => Promise<unknown>;
    shouldContinue?: () => boolean;
    getReadLimit?: () => number | undefined;
}>): ScmFileViewedSource & Readonly<{
    refresh: (signal?: AbortSignal, headOid?: string) => Promise<void>;
    extend: (signal?: AbortSignal) => Promise<void>;
    retire: () => void;
}> {
    const state = createScmFileViewedState();
    const lifetime = new AbortController();
    let pendingRead: { controller: AbortController; promise: Promise<void>; headOid?: string; append: boolean } | null = null;
    let nextCursor: string | null | undefined;
    const current = () => !lifetime.signal.aborted && params.shouldContinue?.() !== false;
    const read = (signal?: AbortSignal, headOid?: string, extend = false): Promise<void> => {
        if (!current() || signal?.aborted) return Promise.resolve();
        if (pendingRead && !pendingRead.controller.signal.aborted) {
            if (headOid === undefined || headOid === pendingRead.headOid) {
                return extend ? pendingRead.promise.then(() => read(signal, undefined, true)) : pendingRead.promise;
            }
            pendingRead.controller.abort();
        }
        const demand = params.getReadLimit?.();
        const count = state.getReadFileCount();
        const snapshot = state.getSnapshot();
        if (extend && (count === null || nextCursor === null || (demand !== undefined && count >= demand))) return Promise.resolve();
        const continuation = extend && nextCursor && snapshot.headOid ? { cursor: nextCursor, headOid: snapshot.headOid } : undefined;
        const limit = demand === undefined ? undefined : demand - (continuation ? count ?? 0 : 0);
        const controller = new AbortController();
        const abort = () => controller.abort();
        const action = params.actions.read;
        const input = action.input;
        const invocation = limit === undefined && !continuation ? action : { ...action,
            input: { ...(input && typeof input === 'object' && !Array.isArray(input) ? input : {}),
                ...(limit === undefined ? {} : { limit }),
                ...(continuation ? { continuation } : {}),
            },
        };
        lifetime.signal.addEventListener('abort', abort, { once: true });
        signal?.addEventListener('abort', abort, { once: true });
        state.beginRead();
        const promise = (async () => {
            try {
                const result = ScmFileViewedReadResultV1Schema.parse(await params.execute(invocation, controller.signal));
                if (!current() || controller.signal.aborted) return;
                if (result.kind === 'ready') {
                    nextCursor = limit === undefined ? null : result.nextCursor;
                    state.applyRead(result, continuation !== undefined);
                } else state.fail(result.failure.code);
            } catch (error) { if (current() && !controller.signal.aborted) state.fail(errorCode(error)); }
            finally {
                lifetime.signal.removeEventListener('abort', abort);
                signal?.removeEventListener('abort', abort);
                if (pendingRead?.controller === controller) pendingRead = null;
            }
        })();
        pendingRead = { controller, promise, headOid, append: continuation !== undefined };
        return promise;
    };
    const refresh = (signal?: AbortSignal, headOid?: string) => read(signal, headOid);
    const extend = (signal?: AbortSignal) => read(signal, undefined, true);
    const setViewed = async (path: string, viewed: boolean): Promise<boolean> => {
        if (!current() || state.getSnapshot().status !== 'ready') return false;
        const previous = state.getFile(path);
        if (previous.state === null || previous.pending) return false;
        // A whole-map read started before this intent cannot replace its later acknowledgement.
        if (!pendingRead?.append) pendingRead?.controller.abort();
        state.applyFile(path, { ...previous, pending: true, errorCode: null });
        try {
            const base = params.actions.set.input;
            const result = ScmFileViewedSetResultV1Schema.parse(await params.execute({ ...params.actions.set,
                input: { ...(base && typeof base === 'object' && !Array.isArray(base) ? base : {}), path, viewed },
            }, lifetime.signal));
            if (!current()) return false;
            if (result.kind === 'unavailable') {
                state.applyFile(path, { ...previous, pending: false, errorCode: result.failure.code });
                return false;
            }
            state.applyFile(path, { state: result.state, pending: false, errorCode: null });
            return true;
        } catch (error) {
            if (current()) state.applyFile(path, { ...previous, pending: false, errorCode: errorCode(error) });
            return false;
        }
    };
    return {
        getFile: state.getFile, subscribeFile: state.subscribeFile, getSnapshot: state.getSnapshot,
        subscribeStatus: state.subscribeStatus, subscribeChanges: state.subscribeChanges, getViewedPaths: state.getViewedPaths,
        getProgress: state.getProgress,
        getViewedPathsRevision: state.getViewedPathsRevision, getChangedSinceViewedCount: state.getChangedSinceViewedCount,
        refresh, extend, setViewed,
        retire: () => { lifetime.abort(); state.retire(); },
    };
}

import { getHomeHubDefaultLayoutV1, HomeHubMutationErrorV1, createHomeHubArtifactPortV1, type HomeHubArtifactTransportV1,
    type HomeHubLayoutIntent, type HomeHubLayoutValue } from '@happier-dev/protocol/home';

import type { HomeHubLayoutWarmCache } from '@/sync/domains/state/warmCachePersistence';

export type HomeHubReadState = Readonly<{
    layout: HomeHubLayoutValue;
    status: 'loading' | 'ready' | 'error';
    hasSnapshot: boolean;
    preview?: true;
    isWriting: boolean;
    /** Queue-owned outstanding intents, including the currently executing write. */
    pendingIntents: readonly HomeHubLayoutIntent[];
    errorCode?: string;
    failedIntent?: HomeHubLayoutIntent;
}>;

/** A validated mutation receipt survived, but its subsequent projection read did not. */
export class HomeHubAcknowledgedProjectionReadError extends Error {
    readonly code: string;
    constructor(error: unknown) {
        super('Home layout projection unavailable after acknowledgement');
        this.code = error instanceof Error && 'code' in error && typeof error.code === 'string'
            ? error.code : 'home_hub_projection_unavailable';
    }
}

/** A mounted projection of the Artifact owner. Only Actions admit and acknowledge edits. */
export function createHomeHubAccountStore(input: Readonly<{
    accountId: string;
    transport: HomeHubArtifactTransportV1;
    isCurrent(): boolean;
    execute(intent: HomeHubLayoutIntent): Promise<HomeHubLayoutValue>;
    initialProjection?: HomeHubLayoutWarmCache | null;
    readWarmProjection?(): Promise<HomeHubLayoutWarmCache | null>;
    persistProjection?(projection: HomeHubLayoutWarmCache | null): void;
}>) {
    let state: HomeHubReadState = input.initialProjection
        ? { layout: input.initialProjection.layout, status: 'ready', hasSnapshot: true, preview: true, isWriting: false, pendingIntents: [] }
        : { layout: getHomeHubDefaultLayoutV1(), status: 'loading', hasSnapshot: false, isWriting: false, pendingIntents: [] };
    let heldRevision: Readonly<{ headerVersion: number; bodyVersion: number }> | null = null;
    let warmProjectionRead = false;
    let readCompleted = false;
    let writes = 0;
    let refreshing: Promise<void> | null = null;
    let tail: Promise<void> = Promise.resolve();
    const listeners = new Set<() => void>();
    const set = (next: HomeHubReadState) => {
        if (!input.isCurrent()) return;
        if (JSON.stringify(state) === JSON.stringify(next)) return;
        if (JSON.stringify(state.layout) === JSON.stringify(next.layout)) next = { ...next, layout: state.layout };
        state = next;
        for (const listener of listeners) listener();
    };
    let readRevision: Readonly<{ headerVersion: number; bodyVersion: number }> | null = null;
    const reader = createHomeHubArtifactPortV1(input.transport, {
        accountId: input.accountId,
        shouldContinue: input.isCurrent,
        onLayout: (_layout, revision) => {
            readRevision = revision ?? null;
        },
    });
    const errorCode = (error: unknown) => error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'home_hub_unavailable';
    const prepaint = async () => {
        if (warmProjectionRead || !input.readWarmProjection || state.hasSnapshot || !input.isCurrent()) return;
        warmProjectionRead = true;
        const before = writes;
        const warm = await input.readWarmProjection();
        if (warm && before === writes && !readCompleted && !state.hasSnapshot) {
            set({
                ...state, layout: warm.layout, hasSnapshot: true, preview: true,
                status: state.status === 'error' ? 'error' : 'ready',
            });
        }
    };
    const refresh = () => {
        if (!input.isCurrent()) return Promise.resolve();
        if (refreshing) return refreshing;
        const before = writes;
        readRevision = null;
        void prepaint();
        refreshing = reader.read().then(layout => {
            readCompleted = true;
            const revision = readRevision;
            if (before === writes) {
                if (input.isCurrent() && revision
                    && (!heldRevision || revision.headerVersion > heldRevision.headerVersion || revision.bodyVersion > heldRevision.bodyVersion)) {
                    heldRevision = revision;
                }
                if (input.isCurrent()) input.persistProjection?.(revision ? { ...revision, layout } : null);
                set({ layout, status: state.failedIntent ? 'error' : 'ready', hasSnapshot: true,
                    isWriting: state.isWriting, pendingIntents: state.pendingIntents,
                    ...(state.failedIntent ? { failedIntent: state.failedIntent, errorCode: state.errorCode } : {}) });
            }
        }, error => { if (before === writes) set({ ...state, status: 'error', errorCode: errorCode(error) }); })
            .finally(() => { readRevision = null; refreshing = null; });
        return refreshing;
    };
    const dispatch = (intent: HomeHubLayoutIntent, options?: Readonly<{ rethrow?: boolean }>) => {
        if (state.preview) {
            return options?.rethrow ? Promise.reject(new HomeHubMutationErrorV1('home_hub_unavailable')) : Promise.resolve();
        }
        // Each invocation has its own queue entry even when two callers submit the same intent object.
        const queuedIntent = { ...intent };
        if (input.isCurrent()) set({ ...state, isWriting: true, pendingIntents: [...state.pendingIntents, queuedIntent] });
        const operation = tail.then(async () => {
            if (!input.isCurrent()) {
                if (options?.rethrow) throw new HomeHubMutationErrorV1('home_hub_scope_retired');
                return;
            }
            writes++;
            try {
                const layout = await input.execute(queuedIntent);
                set({ layout, status: 'ready', hasSnapshot: true, isWriting: state.isWriting, pendingIntents: state.pendingIntents });
            } catch (error) {
                if (error instanceof HomeHubAcknowledgedProjectionReadError) {
                    // The invoker keeps its actual ACK. Recovery rereads the projection,
                    // never replays the mutation whose receipt was already validated.
                    set({ layout: state.layout, status: 'error', hasSnapshot: state.hasSnapshot,
                        isWriting: state.isWriting, pendingIntents: state.pendingIntents, errorCode: errorCode(error) });
                    return;
                }
                set({ ...state, status: 'error', failedIntent: queuedIntent, errorCode: errorCode(error) });
                if (options?.rethrow) throw error;
            }
        });
        // A checked caller observes failure without poisoning the existing retry/write queue.
        const queuedCompletion = operation.catch(() => {});
        tail = queuedCompletion;
        void operation.finally(() => {
            const pendingIntents = state.pendingIntents.filter(entry => entry !== queuedIntent);
            set({ ...state, pendingIntents, isWriting: pendingIntents.length > 0 });
        }).catch(() => {});
        return operation;
    };
    return {
        getSnapshot: () => state,
        holdsRevision: (observed: Readonly<{ headerVersion: number; bodyVersion?: number }>): boolean => Boolean(
            heldRevision && heldRevision.headerVersion >= observed.headerVersion
            && (observed.bodyVersion === undefined || heldRevision.bodyVersion >= observed.bodyVersion),
        ),
        subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
        prepaint, refresh, dispatch,
        retire() {
            // Retirement publishes no new Account content; it only ends this old queue's busy presentation.
            if (!state.isWriting) return;
            state = { ...state, isWriting: false, pendingIntents: [] };
            for (const listener of listeners) listener();
        },
        retry: (options?: Readonly<{ rethrow?: boolean }>) => state.failedIntent ? dispatch(state.failedIntent, options) : refresh(),
        cancelFailedIntent: () => {
            if (!state.failedIntent) return;
            // Discard only the rejected intent. The acknowledged layout and Artifact writer stay intact.
            set({ layout: state.layout, status: state.hasSnapshot ? 'ready' : 'loading', hasSnapshot: state.hasSnapshot,
                isWriting: state.isWriting, pendingIntents: state.pendingIntents });
        },
    };
}

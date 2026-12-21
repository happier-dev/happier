import { getHomeHubDefaultLayoutV1, HomeHubMutationErrorV1,
    createHomeHubArtifactPortV1, type HomeHubArtifactTransportV1, type HomeHubDefaultUsageBasisV1, type HomeHubLayoutIntent,
    type HomeHubLayoutValue } from '@happier-dev/protocol/home';
import type { WorkBoardArtifactRevisionV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

import type { HomeHubLayoutWarmCache } from '@/sync/domains/state/warmCachePersistence';
import { areSnapshotProjectionsEquivalent, retainIfEqual } from '@/sync/domains/state/structuralSharing';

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

/** A mounted projection of the Artifact owner. Only Actions admit and acknowledge edits. */
export function createHomeHubAccountStore(input: Readonly<{
    accountId: string;
    transport: HomeHubArtifactTransportV1;
    isCurrent(): boolean;
    read?: () => Promise<HomeHubLayoutValue>;
    defaultUsage?: Readonly<{ read(): HomeHubDefaultUsageBasisV1; subscribe(listener: () => void): () => void }>;
    execute(intent: HomeHubLayoutIntent, onRevision: (revision: WorkBoardArtifactRevisionV1) => void): Promise<HomeHubLayoutValue | undefined>;
    initialProjection?: HomeHubLayoutWarmCache | null;
    readWarmProjection?(): Promise<HomeHubLayoutWarmCache | null>;
    persistProjection?(projection: HomeHubLayoutWarmCache | null): void;
}>) {
    let state: HomeHubReadState = input.initialProjection
        ? { layout: input.initialProjection.layout, status: 'ready', hasSnapshot: true, preview: true, isWriting: false, pendingIntents: [] }
        : { layout: getHomeHubDefaultLayoutV1(), status: 'loading', hasSnapshot: false, isWriting: false, pendingIntents: [] };
    let heldRevision: WorkBoardArtifactRevisionV1 | null = null;
    let warmProjectionRead = false;
    let readCompleted = false;
    let writes = 0;
    let refreshing: Promise<void> | null = null;
    let tail: Promise<void> = Promise.resolve();
    const listeners = new Set<() => void>();
    const set = (next: HomeHubReadState) => {
        if (!input.isCurrent()) return;
        const layout = retainIfEqual(state.layout, next.layout);
        const retained = layout === next.layout ? next : { ...next, layout };
        if (layout === state.layout && areSnapshotProjectionsEquivalent(state, retained)) return;
        state = retained;
        for (const listener of listeners) listener();
    };
    let readRevision: WorkBoardArtifactRevisionV1 | null = null;
    let holdsAbsence = false;
    let detachUsage: (() => void) | undefined;
    const projectDefault = () => {
        if (input.isCurrent() && holdsAbsence && input.defaultUsage) {
            set({ ...state, layout: getHomeHubDefaultLayoutV1(input.defaultUsage.read()) });
        }
    };
    const reconcileUsage = () => {
        if (holdsAbsence && listeners.size && input.defaultUsage && input.isCurrent()) {
            if (!detachUsage) {
                detachUsage = input.defaultUsage.subscribe(projectDefault);
                projectDefault();
            }
        } else {
            detachUsage?.();
            detachUsage = undefined;
        }
    };
    const reader = createHomeHubArtifactPortV1(input.transport, {
        accountId: input.accountId,
        shouldContinue: input.isCurrent,
        readDefaultUsageBasis: input.defaultUsage?.read,
        onLayout: (_layout, revision) => {
            readRevision = revision ?? null;
        },
    });
    const holdsRevision = (observed: Readonly<{ headerVersion: number; bodyVersion?: number }>): boolean => Boolean(
        heldRevision && heldRevision.headerVersion >= observed.headerVersion
        && (observed.bodyVersion === undefined || heldRevision.bodyVersion >= observed.bodyVersion),
    );
    function acceptArtifactLayout(layout: HomeHubLayoutValue, revision: WorkBoardArtifactRevisionV1) {
        if (!input.isCurrent() || holdsRevision(revision)) return;
        readCompleted = true;
        heldRevision = revision;
        input.persistProjection?.({ ...revision, layout });
        holdsAbsence = false;
        reconcileUsage();
        set({ ...state, layout, status: state.failedIntent ? 'error' : 'ready', hasSnapshot: true, preview: undefined });
    }
    const errorCode = (error: unknown) => readActionErrorCodeV1(error) ?? 'home_hub_unavailable';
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
        const beforeRevision = heldRevision;
        readRevision = null;
        void prepaint();
        refreshing = (input.read ?? reader.read)().then(layout => {
            readCompleted = true;
            const revision = readRevision;
            if (!input.isCurrent() || before !== writes) return;
            if (revision) {
                if (heldRevision && (heldRevision.headerVersion > revision.headerVersion || heldRevision.bodyVersion > revision.bodyVersion)) return;
                acceptArtifactLayout(layout, revision);
            } else {
                if (beforeRevision !== heldRevision) return;
                heldRevision = null;
                input.persistProjection?.(null);
                holdsAbsence = !input.read;
                set({ ...state, layout, status: state.failedIntent ? 'error' : 'ready', hasSnapshot: true, preview: undefined,
                    errorCode: state.failedIntent ? state.errorCode : undefined });
                reconcileUsage();
            }
            if (state.status === 'error' && !state.failedIntent) set({ ...state, status: 'ready', errorCode: undefined });
        }, error => {
            if (before === writes && beforeRevision === heldRevision) set({ ...state, status: 'error', errorCode: errorCode(error) });
        })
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
                let revision: WorkBoardArtifactRevisionV1 | undefined;
                const committed = await input.execute(queuedIntent, observed => { revision = observed; });
                if (!input.isCurrent()) return;
                if (committed && revision) acceptArtifactLayout(committed, revision);
                // Universal Actions publish the scoped Artifact; their receipt does not carry layout content.
                const layout = committed && !revision ? committed : state.layout;
                set({ layout, status: 'ready', hasSnapshot: state.hasSnapshot || committed !== undefined,
                    isWriting: state.isWriting, pendingIntents: state.pendingIntents });
                if (holdsAbsence) projectDefault();
            } catch (error) {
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
        holdsArtifact: (observed: Parameters<typeof holdsRevision>[0] | undefined) =>
            observed ? holdsRevision(observed) : holdsAbsence,
        acceptArtifactLayout,
        subscribe(listener: () => void) {
            listeners.add(listener);
            reconcileUsage();
            return () => { listeners.delete(listener); reconcileUsage(); };
        },
        prepaint, refresh, dispatch,
        retire() {
            holdsAbsence = false;
            reconcileUsage();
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

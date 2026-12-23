import type { ManagedConnectionState } from '@happier-dev/connection-supervisor';
import type { ServerAccountScopeLifetime } from './domains/scope/serverAccountScope';
// Explicit extension: Node's loader (getSyncSingleton's bundler-only require) cannot resolve extensionless TypeScript.
import { getSyncLocalHydrator } from './syncLocalHydratorRegistry.ts';

// The public sync handle stays independent of the implementation's graph:
// Metro retains a separate transitive graph for every requested lazy entry.
// The app entry loads syncEngine once, in parallel with Router on web or before
// Router and background tasks on native.
type EngineRuntime = typeof import('./syncEngine');
type EngineSync = EngineRuntime['sync'];

export type SyncPublic = Pick<EngineSync, keyof EngineSync>;
export type SyncNonAsyncKeys<T> = {
    [K in keyof T]-?: T[K] extends (...args: never[]) => PromiseLike<unknown> ? never : K;
}[keyof T];

export type SyncRuntime = Pick<EngineRuntime, 'syncCreate' | 'syncHydrateLocalState' | 'syncRestore' | 'syncSwitchServer'>
    & Readonly<{ sync: SyncPublic }>;

export type {
    LoadTargetWindowMessagesTarget,
    LoadTargetWindowMessagesOptions,
    LoadTargetWindowMessagesResult,
    SessionViewportSource,
    SessionViewportAnchorKind,
    SessionViewportAnchorSnapshot,
    SessionViewportSnapshot,
    SessionViewportChangeState,
    SyncMessageTransport,
    SendPendingMessageNowResult,
    SendPendingMessageNowDeliveryIntent,
    SessionSystemRecordRuntime,
    SyncEmbedSessionOptions,
    SyncCreateOptions,
    SyncServerTarget,
} from './syncEngine';

type RegisteredSyncRuntime = SyncRuntime & Readonly<{
    // The demo runtime serves its own fixtures rather than live Account content.
    retainArtifactBodies?: (ids: readonly string[], lifetime: ServerAccountScopeLifetime) => (() => void) | undefined;
    subscribeFocusedConnection?: (listener: (state: ManagedConnectionState) => void) => () => void;
    retireRefusedHomeRequests?: () => void;
}>;

type RuntimeWaiter = Readonly<{
    resolve: (value: RegisteredSyncRuntime) => void;
    reject: (error: unknown) => void;
}>;

export let sync: SyncRuntime['sync'];
let runtime: RegisteredSyncRuntime | null = null;
let syncRuntimeLoading = false;
let hasSyncRuntimeLoadError = false;
let syncRuntimeLoadError: unknown = undefined;
const runtimeWaiters = new Set<RuntimeWaiter>();

function settleWaitersSuccess(value: RegisteredSyncRuntime): void {
    const pending = [...runtimeWaiters];
    runtimeWaiters.clear();
    for (const waiter of pending) waiter.resolve(value);
}

function settleWaitersFailure(error: unknown): void {
    const pending = [...runtimeWaiters];
    runtimeWaiters.clear();
    for (const waiter of pending) waiter.reject(error);
}

/** Records that the web entry started loading SyncEngine in parallel with Router. */
export function markSyncRuntimeLoading(): void {
    if (runtime !== null || hasSyncRuntimeLoadError) return;
    syncRuntimeLoading = true;
}

/** Reports a failed parallel SyncEngine load so awaiting callers reject instead of hanging. */
export function notifySyncRuntimeLoadFailure(error: unknown): void {
    if (runtime !== null) return;
    syncRuntimeLoading = false;
    hasSyncRuntimeLoadError = true;
    syncRuntimeLoadError = error;
    settleWaitersFailure(error);
}

export function isSyncRuntimeLoading(): boolean {
    return runtime === null && (syncRuntimeLoading || hasSyncRuntimeLoadError);
}

/** Settles when the parallel SyncEngine chunk registers or fails; never caches an import promise. */
export function whenSyncRuntimeReady(): Promise<SyncRuntime> {
    if (runtime !== null) return Promise.resolve(runtime);
    if (hasSyncRuntimeLoadError) return Promise.reject(syncRuntimeLoadError);
    if (!syncRuntimeLoading) {
        return Promise.reject(new Error('Sync runtime has not been loaded by the app entry'));
    }
    return new Promise<SyncRuntime>((resolve, reject) => {
        runtimeWaiters.add({ resolve, reject });
    });
}

/** Only the app-owned implementation publishes the existing singleton here. */
export function registerSyncRuntime(value: RegisteredSyncRuntime): void {
    runtime = value;
    sync = value.sync;
    syncRuntimeLoading = false;
    hasSyncRuntimeLoadError = false;
    syncRuntimeLoadError = undefined;
    settleWaitersSuccess(value);
}

function readRuntime(): SyncRuntime {
    if (!runtime) throw new Error('Sync runtime has not been loaded by the app entry');
    return runtime;
}

function resolveAsyncRuntime(): Promise<SyncRuntime> {
    if (runtime) return Promise.resolve(runtime);
    if (syncRuntimeLoading || hasSyncRuntimeLoadError) return whenSyncRuntimeReady();
    return Promise.reject(new Error('Sync runtime has not been loaded by the app entry'));
}

export async function syncCreate(...args: Parameters<SyncRuntime['syncCreate']>): Promise<Awaited<ReturnType<SyncRuntime['syncCreate']>>> {
    return (await resolveAsyncRuntime()).syncCreate(...args);
}

export function syncHydrateLocalState(...args: Parameters<SyncRuntime['syncHydrateLocalState']>): ReturnType<SyncRuntime['syncHydrateLocalState']> {
    if (runtime) return runtime.syncHydrateLocalState(...args);
    const localHydrator = getSyncLocalHydrator();
    if (localHydrator) return localHydrator(...args);
    return readRuntime().syncHydrateLocalState(...args);
}

export async function syncRestore(...args: Parameters<SyncRuntime['syncRestore']>): Promise<Awaited<ReturnType<SyncRuntime['syncRestore']>>> {
    return (await resolveAsyncRuntime()).syncRestore(...args);
}

export async function syncSwitchServer(...args: Parameters<SyncRuntime['syncSwitchServer']>): Promise<Awaited<ReturnType<SyncRuntime['syncSwitchServer']>>> {
    // Without a loaded Sync no Account is running here, so there is none to leave.
    if (args[0] === null && !runtime && !syncRuntimeLoading) return;
    return (await resolveAsyncRuntime()).syncSwitchServer(...args);
}

/** The focused Home's one connection state, as its reachability owner settles it. */
export function subscribeFocusedConnection(listener: (state: ManagedConnectionState) => void): () => void {
    return runtime?.subscribeFocusedConnection?.(listener) ?? (() => {});
}

/** A refused address no longer admits HTTP waiting on the old readiness route. */
export function retireRefusedHomeRequests(): void {
    runtime?.retireRefusedHomeRequests?.();
}

export function retainArtifactBodies(ids: readonly string[], lifetime: ServerAccountScopeLifetime): (() => void) | undefined {
    return runtime?.retainArtifactBodies?.(ids, lifetime);
}

import type { ServerAccountScopeLifetime } from './domains/scope/serverAccountScope';

// The public sync handle stays independent of the implementation's graph:
// Metro retains a separate transitive graph for every requested lazy entry.
// The app entry loads syncEngine once, before Router or background tasks run.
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
}>;

export let sync: SyncRuntime['sync'];
let runtime: RegisteredSyncRuntime | null = null;

/** Only the app-owned implementation publishes the existing singleton here. */
export function registerSyncRuntime(value: RegisteredSyncRuntime): void {
    runtime = value;
    sync = value.sync;
}

function readRuntime(): SyncRuntime {
    if (!runtime) throw new Error('Sync runtime has not been loaded by the app entry');
    return runtime;
}

export function syncCreate(...args: Parameters<SyncRuntime['syncCreate']>): ReturnType<SyncRuntime['syncCreate']> {
    return readRuntime().syncCreate(...args);
}

export function syncHydrateLocalState(...args: Parameters<SyncRuntime['syncHydrateLocalState']>): ReturnType<SyncRuntime['syncHydrateLocalState']> {
    return readRuntime().syncHydrateLocalState(...args);
}

export function syncRestore(...args: Parameters<SyncRuntime['syncRestore']>): ReturnType<SyncRuntime['syncRestore']> {
    return readRuntime().syncRestore(...args);
}

export function syncSwitchServer(...args: Parameters<SyncRuntime['syncSwitchServer']>): ReturnType<SyncRuntime['syncSwitchServer']> {
    return readRuntime().syncSwitchServer(...args);
}

export function retainArtifactBodies(ids: readonly string[], lifetime: ServerAccountScopeLifetime): (() => void) | undefined {
    return runtime?.retainArtifactBodies?.(ids, lifetime);
}

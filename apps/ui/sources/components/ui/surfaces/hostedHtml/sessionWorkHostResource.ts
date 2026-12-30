import { PluginUiResourceSubscriptionRequestV1Schema, type PluginUiResourceSubscriptionEventV1 } from '@happier-dev/protocol/plugins/ui';
import { PluginUiSessionWorkRowTargetV1Schema } from '@happier-dev/protocol/plugins/contributions/ui/resourceLinks';
import type { PluginUiResourceEntry } from '@happier-dev/plugin-ui/advanced';

import type { CallerHostedHtmlHostApiRequestHandler } from '@/components/plugins/hostApi/hostedWebAdapter';
import { createPluginSurfaceHostApiError } from '@/components/plugins/surfaces/createPluginSurfaceHostApi';
import { createPluginSurfaceHostReadStore } from '@/components/plugins/surfaces/pluginSurfaceHostReadStore';
import { createPluginSurfaceResourceReadHandler } from '@/components/plugins/surfaces/pluginSurfaceResourceRead';
import { createPluginSurfaceResourceWatchHandlers } from '@/components/plugins/surfaces/pluginSurfaceResourceWatch';
import { resolveWorkReadPresentation, type WorkItem } from '@/components/sessions/work/workProjection';
import { randomUUID } from '@/platform/randomUUID';
import { createLazyJsonResourceContent } from '@/sync/api/account/usageQueryResourceEncoding';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { findMountedWorkReadOwner, subscribeMountedWorkReadOwners } from '@/sync/ops/actions/mountedWorkReadAction';

type Request = Parameters<CallerHostedHtmlHostApiRequestHandler>[0];
type Options = Parameters<CallerHostedHtmlHostApiRequestHandler>[1];
type Snapshot = ReturnType<PluginUiResourceEntry['getSnapshot']>;
const escapeHtml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const EMPTY: Snapshot = { freshness: 'unknown', pending: 'idle', subscription: 'unsupported' };

export function createSessionWorkHostResource(input: Readonly<{
    scope: ServerAccountScope;
    sessionId: string;
    isCurrent(): boolean;
    isRequestReady?(): boolean;
    isSessionOwned(): boolean;
    admit(signal: AbortSignal): Promise<void>;
    subscribePolicy?(onWithdraw: () => void): () => void;
    subscribeAccess?(onWithdraw: () => void): () => void;
    onWithdraw?(): void;
    publish(event: PluginUiResourceSubscriptionEventV1): void;
    canOpen?(item: WorkItem): boolean;
    open?(item: WorkItem): void;
}>) {
    const lifetime = new AbortController();
    const isCurrent = () => !lifetime.signal.aborted && input.isCurrent();
    let active = true;
    const isActive = () => active && input.isRequestReady?.() !== false;
    let subscriptionId: string | undefined;
    let releaseProducer: (() => void) | undefined;
    let releaseAddresses: (() => void) | undefined;
    let releasePolicy: (() => void) | undefined;
    let releaseAccess: (() => void) | undefined;
    let readSnapshot: (() => string) | undefined;
    let update: (() => void) | undefined;
    const keys = new Map<string, string>();
    const destinations = new Map<string, WorkItem>();
    let snapshot = EMPTY;
    const listeners = new Set<() => void>();
    const publish = () => { for (const listener of [...listeners]) listener(); };
    const park = () => {
        releaseProducer?.();
        releaseProducer = undefined;
        releaseAddresses?.();
        releaseAddresses = undefined;
        destinations.clear();
        snapshot = EMPTY;
        readSnapshot = undefined;
        publish();
    };
    const store = createPluginSurfaceHostReadStore({
        isCurrent,
        lifetimeSignal: lifetime.signal,
        async nativeEntry(reference, signal) {
            if (reference.hostRead !== 'session.work.get') return;
            const releaseAttempt = input.subscribeAccess?.(() => retire('denied'));
            try {
                await input.admit(signal);
                signal.throwIfAborted();
            } catch (error) {
                releaseAttempt?.();
                throw error;
            }
            releaseAccess = releaseAttempt;
            const owned = input.isSessionOwned();
            let owner: ReturnType<typeof findMountedWorkReadOwner>;
            update = () => {
                if (!isActive() || !isCurrent()) return;
                const currentOwner = findMountedWorkReadOwner(input.scope, input.sessionId);
                const current = owned ? currentOwner?.read() : currentOwner?.readGuest?.();
                const projection = current?.projection;
                const items = projection ? [...projection.sessions, ...projection.workflows, ...projection.backgroundRuns,
                    ...projection.agents, ...projection.projectCommands, ...projection.archivedSessions]
                    .flatMap(item => [item, ...(item.projectCommands ?? [])]) : [];
                destinations.clear();
                const presentKeys = new Set<string>();
                const rows = items.map(item => {
                    let key = keys.get(item.key);
                    if (key === undefined) { key = randomUUID(); keys.set(item.key, key); }
                    presentKeys.add(item.key);
                    const openable = subscriptionId !== undefined && input.open !== undefined && input.canOpen?.(item) !== false;
                    if (openable) destinations.set(key, item);
                    return {
                        key, title: item.title, status: { bucket: item.status.bucket, word: item.status.word }, openable,
                        progress: item.progress ?? undefined, atMs: item.atMs ?? undefined,
                        startedAtMs: item.timelineStartedAtMs ?? undefined, endedAtMs: item.timelineEndedAtMs ?? undefined,
                        outcomeAtMs: item.outcomeAtMs ?? undefined,
                    };
                });
                for (const key of keys.keys()) if (!presentKeys.has(key)) keys.delete(key);
                const presentation = current && resolveWorkReadPresentation(current);
                const status = !presentation ? 'unavailable' : rows.length || presentation.nothingYet ? 'ready'
                    : presentation.managedUnavailable || current?.managedRuns.refreshFailed ? 'unavailable' : 'loading';
                const { outstanding = 0, needsYou = 0, stalled = 0, sessions = 0, runs = 0 } = projection?.summary ?? {};
                const value = { status, summary: { outstanding, needsYou, stalled, sessions, runs }, rows };
                snapshot = { freshness: 'fresh', pending: 'idle', subscription: 'live',
                    value: createLazyJsonResourceContent(() => new TextEncoder().encode(JSON.stringify(value))) };
                // The posting preview approves these host-owned facts. Guest DOM may contain
                // opaque keys or authored controls, so it is never used for a Work snapshot.
                readSnapshot = status === 'ready' ? () => {
                    const list = rows.map(({ title, status: rowStatus, progress }) => {
                        const progressText = progress ? ` · ${progress.completed}/${progress.total}` : '';
                        return `<li>${escapeHtml(title)} · ${escapeHtml(rowStatus.word)}${progressText}</li>`;
                    }).join('');
                    return `<!doctype html><html><body><h1>${escapeHtml(t('sessionWork.title'))}</h1><ul>${list}</ul></body></html>`;
                } : undefined;
                publish();
            };
            const connect = () => {
                const current = findMountedWorkReadOwner(input.scope, input.sessionId);
                if (owner !== current || !releaseProducer) {
                    releaseProducer?.();
                    owner = current;
                    releaseProducer = owner?.subscribe?.(connect, owned ? 'owner' : 'guest');
                }
                update?.();
            };
            const activate = () => {
                if (!isActive() || !isCurrent() || !listeners.size || releaseAddresses) return;
                releaseAddresses = subscribeMountedWorkReadOwners(connect);
                connect();
            };
            releasePolicy = input.subscribePolicy?.(() => retire('denied'));
            if (lifetime.signal.aborted) {
                releaseAccess?.();
                releasePolicy?.();
            }
            const entry: PluginUiResourceEntry = {
                getSnapshot: () => snapshot,
                subscribe(listener) {
                    listeners.add(listener);
                    activate();
                    return () => {
                        listeners.delete(listener);
                        if (!listeners.size) park();
                    };
                },
                async refresh() { update?.(); return snapshot; },
                select() { throw new Error('Session Work is delivered as Resource bytes'); },
            };
            resume = activate;
            return entry;
        },
        async admit() { throw Object.assign(new Error('Resource unavailable'), { code: 'denied' }); },
    });
    let resume: (() => void) | undefined;
    const shared = { pluginId: 'session-work', hostResourceStore: store, isCurrent, lifetimeSignal: lifetime.signal };
    const read = createPluginSurfaceResourceReadHandler(shared);
    const watch = createPluginSurfaceResourceWatchHandlers({ ...shared, deliver: input.publish });
    function retire(code?: 'denied' | 'stale_surface') {
        if (lifetime.signal.aborted) return;
        retirement = code;
        if (subscriptionId && code) input.publish({ version: 1, subscriptionId, kind: 'error', code, diagnostics: ['session_work_access_ended'] });
        lifetime.abort();
        park();
        watch.dispose();
        store.dispose();
        keys.clear();
        update = undefined;
        releasePolicy?.();
        releaseAccess?.();
        if (code === 'denied') input.onWithdraw?.();
    }
    let retirement: 'denied' | 'stale_surface' | undefined;
    const retired = () => createPluginSurfaceHostApiError(retirement ?? 'stale_surface', [], 'Work access ended.');
    const inactive = () => createPluginSurfaceHostApiError('unavailable', ['session_work_inactive']);
    return {
        async handle(request: Request, options: Options) {
            if (!isCurrent()) return retired();
            if (request.method === 'disposeHostResource') {
                subscriptionId = undefined;
                return watch.disposeHostResource(request);
            }
            if (!isActive()) return inactive();
            if (request.method === 'readResource') {
                const result = await read(request, options);
                return !isCurrent() ? retired() : isActive() ? result : inactive();
            }
            if (request.method === 'watchResource') {
                const parsed = PluginUiResourceSubscriptionRequestV1Schema.safeParse(request.payload);
                if (!parsed.success) return createPluginSurfaceHostApiError('invalid_payload');
                if (subscriptionId) return createPluginSurfaceHostApiError('denied');
                subscriptionId = parsed.data.subscriptionId;
                const result = await watch.watchResource(request, options);
                if (!isCurrent()) return retired();
                if (!isActive()) {
                    await watch.disposeHostResource({ ...request, payload: { subscriptionId: parsed.data.subscriptionId } });
                    if (subscriptionId === parsed.data.subscriptionId) subscriptionId = undefined;
                    return inactive();
                }
                if (typeof result === 'object' && result !== null && 'code' in result
                    && subscriptionId === parsed.data.subscriptionId) subscriptionId = undefined;
                return result;
            }
            if (request.method === 'openResource') {
                const target = PluginUiSessionWorkRowTargetV1Schema.safeParse(request.payload);
                if (!target.success || options?.consumeHostTransientActivation?.() !== true) return createPluginSurfaceHostApiError('denied');
                const item = destinations.get(target.data.key);
                if (!item) return createPluginSurfaceHostApiError('denied');
                input.open?.(item);
                return null;
            }
            return createPluginSurfaceHostApiError('denied');
        },
        setActive(next: boolean) {
            if (active === next) return;
            active = next;
            if (active) resume?.();
            else park();
        },
        retire,
        canPublish: () => isCurrent() && isActive(),
        readSnapshot: () => isActive() && isCurrent() ? readSnapshot?.() : undefined,
        ownsSubscription: (id: string) => subscriptionId === id,
    };
}

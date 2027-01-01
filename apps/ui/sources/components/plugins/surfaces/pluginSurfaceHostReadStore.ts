import { PluginUiHostReadReferenceV1Schema, type PluginUiHostReadReferenceV1 } from '@happier-dev/protocol/plugins/ui/client';
import { pluginUiResourceReferenceKey, type PluginUiResourceEntry, type PluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import type { PluginUiResourceProjection, PluginUiResourceProjectionSnapshot, PluginUiResourceRefreshOptions } from '@happier-dev/plugin-ui/hostApi';

import { mergeAbortSignals } from '@/utils/runtime/abortSignals';

const UNADMITTED: PluginUiResourceProjectionSnapshot<never> = Object.freeze({ freshness: 'unknown', pending: 'idle', subscription: 'unsupported' });
const ADMITTING: PluginUiResourceProjectionSnapshot<never> = Object.freeze({ freshness: 'unknown', pending: 'initial', subscription: 'establishing' });

/** Permission-only mount facade. Authorized values and all read/watch work stay in the Account store. */
export function createPluginSurfaceHostReadStore(input: Readonly<{
    nativeEntry?(reference: PluginUiHostReadReferenceV1, signal: AbortSignal):
        PluginUiResourceEntry | undefined | Promise<PluginUiResourceEntry | undefined>;
    admit(reference: PluginUiHostReadReferenceV1, signal: AbortSignal): Promise<PluginUiResourceEntry | Readonly<{
        entry: PluginUiResourceEntry;
        /** Prepared observation of one already-admitted finite operation, including its terminal push. */
        admission: 'operation';
    }>>;
    isCurrent(): boolean;
    lifetimeSignal: AbortSignal;
    declaredStore?: PluginUiResourceStore | null;
}>): PluginUiResourceStore {
    const permissions = new Map<string, Readonly<{ entry: PluginUiResourceEntry; dispose(): void }>>();
    let disposed = false;
    const current = () => !disposed && !input.lifetimeSignal.aborted && input.isCurrent();
    return Object.freeze({
        requiresMachine(resource) {
            return typeof resource !== 'string' && 'hostRead' in resource ? false : input.declaredStore?.requiresMachine?.(resource) ?? true;
        },
        getEntry(resource) {
            const parsed = PluginUiHostReadReferenceV1Schema.safeParse(resource);
            if (!parsed.success) {
                if (input.declaredStore) return input.declaredStore.getEntry(resource);
                throw Object.assign(new Error('Resource is not declared for this plugin'), { code: 'plugin_resource_not_found' });
            }
            const key = pluginUiResourceReferenceKey(parsed.data, null);
            const existing = permissions.get(key);
            if (existing) return existing.entry;
            let source: PluginUiResourceEntry | null = null;
            let retainedAdmission = false;
            let observed: ReturnType<PluginUiResourceEntry['getSnapshot']> | undefined;
            let admitted = false;
            let permissionSnapshot = UNADMITTED;
            let admission: { controller: AbortController; result: Promise<PluginUiResourceEntry | null> } | null = null;
            let refreshDemand = 0;
            type Subscription = { listener: Parameters<PluginUiResourceEntry['subscribe']>[0]; live: boolean; release?: () => void };
            const subscriptions = new Set<Subscription>();
            const notify = () => { for (const subscription of [...subscriptions]) subscription.listener(); };
            const refuse = (code: string) => {
                admitted = false;
                retainedAdmission = false;
                source = null;
                observed = undefined;
                if (permissionSnapshot.error?.code !== code) {
                    permissionSnapshot = Object.freeze({ ...UNADMITTED, error: { code, message: code } });
                }
                for (const subscription of subscriptions) { subscription.release?.(); subscription.release = undefined; }
            };
            const abortAdmission = () => {
                const pending = admission;
                admission = null;
                pending?.controller.abort();
            };
            const withdrawIdleAdmission = () => {
                if (!admission || subscriptions.size > 0 || refreshDemand > 0) return;
                permissionSnapshot = UNADMITTED;
                abortAdmission();
            };
            const ensureAdmission = (beforeSubscribe?: (entry: PluginUiResourceEntry) => void): Promise<PluginUiResourceEntry | null> => {
                if (admission) return admission.result;
                if (!current()) { refuse('plugin_surface_retired'); return Promise.resolve(null); }
                if (retainedAdmission) return Promise.resolve(source);
                admitted = false;
                permissionSnapshot = observed
                    ? Object.freeze({ ...UNADMITTED, pending: 'refresh', subscription: observed.subscription })
                    : ADMITTING;
                const controller = new AbortController();
                const scope = mergeAbortSignals([input.lifetimeSignal, controller.signal]);
                const resolveEntry = async () => {
                    const pendingNative = input.nativeEntry?.(parsed.data, scope.signal);
                    if (pendingNative) {
                        const native = await pendingNative;
                        if (native) return { entry: native, retainAdmission: true };
                    }
                    const admitted = await input.admit(parsed.data, scope.signal);
                    return 'entry' in admitted
                        ? { entry: admitted.entry, retainAdmission: true }
                        : { entry: admitted, retainAdmission: false };
                };
                const result = resolveEntry().then(({ entry, retainAdmission }) => {
                    if (admission?.controller !== controller) return null;
                    if (!current()) { refuse('plugin_surface_retired'); return null; }
                    source = entry;
                    retainedAdmission = retainAdmission;
                    beforeSubscribe?.(entry);
                    for (const subscription of subscriptions) {
                        subscription.release ??= watchSource(entry, subscription);
                    }
                    observed = entry.getSnapshot();
                    permissionSnapshot = UNADMITTED;
                    admitted = true;
                    return entry;
                }, error => {
                    if (admission?.controller !== controller) return null;
                    refuse(error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
                        ? error.code : 'plugin_resource_unavailable');
                    return null;
                }).finally(() => {
                    scope.dispose();
                    if (admission?.controller !== controller) return;
                    admission = null;
                    // Read/watch readiness can publish before admission clears.
                    // Reconcile those bytes before exposing the settled mount snapshot.
                    if (source && source.getSnapshot() !== observed) sourceChanged();
                    else notify();
                });
                admission = { controller, result };
                notify();
                return result;
            };
            const sourceChanged = () => {
                if (!source || admission) return;
                if (!current()) { refuse('plugin_surface_retired'); notify(); return; }
                const next = source.getSnapshot();
                if (observed === next) return;
                const previousValue = observed?.value;
                observed = next;
                // Native producers and admitted operations retain their live admission. Borrowed Account reads
                // require a fresh mounted Action admission for changed bytes.
                if (!retainedAdmission && next.value !== undefined && next.value !== previousValue) {
                    void ensureAdmission();
                } else {
                    notify();
                }
            };
            const readAdmittedSource = () => {
                if (!current()) refuse('plugin_surface_retired');
                if (!admitted || !source) return null;
                if (retainedAdmission) return source;
                const { value } = source.getSnapshot();
                // A one-shot consumer has no change callback. A peer must
                // not disclose its next value through this mount's old proof.
                return value === undefined || value === observed?.value ? source : null;
            };
            const watchSource = (entry: PluginUiResourceEntry, subscription: Subscription) =>
                entry.subscribe(messageSeqs => {
                    if (!messageSeqs) { sourceChanged(); return; }
                    if (readAdmittedSource() === entry) subscription.listener(messageSeqs);
                }, subscription.live);
            const entry: PluginUiResourceEntry = Object.freeze({
                getSnapshot() {
                    return readAdmittedSource()?.getSnapshot() ?? permissionSnapshot;
                },
                subscribe(listener, live) {
                    // A live reader joining one that this mount still shows shares its admission. Asking again
                    // would withdraw the value from every reader on the page. A one-time read asks for its own.
                    const held = retainedAdmission || (live && subscriptions.size > 0) ? readAdmittedSource() : null;
                    const subscription: Subscription = { listener, live };
                    subscriptions.add(subscription);
                    if (held) {
                        subscription.release = watchSource(held, subscription);
                    } else {
                        // A cached borrowed value without a current reader is not an admission for this consumer.
                        void ensureAdmission();
                    }
                    return () => {
                        subscriptions.delete(subscription);
                        subscription.release?.();
                        withdrawIdleAdmission();
                    };
                },
                async refresh(options) {
                    refreshDemand += 1;
                    try {
                        let refresh: ReturnType<PluginUiResourceEntry['refresh']> | undefined;
                        // Start an explicit fresh read before static demand can start a baseline read.
                        const authorizedSource = await ensureAdmission(options?.fresh ? entry => {
                            refresh = entry.refresh(options);
                        } : undefined);
                        if (authorizedSource && current()) {
                            const refreshed = await (refresh ?? authorizedSource.refresh(options));
                            if (admission) await admission.result;
                            else if (source === authorizedSource && subscriptions.size === 0) {
                                if (retainedAdmission) return refreshed;
                                observed = refreshed;
                            }
                        }
                        return entry.getSnapshot();
                    } finally {
                        refreshDemand -= 1;
                        withdrawIdleAdmission();
                    }
                },
                select<T, Selected>(projection: PluginUiResourceProjection<T>,
                    selector: (snapshot: PluginUiResourceProjectionSnapshot<T>) => Selected) {
                    let boundSource: PluginUiResourceEntry | null = null;
                    let boundSelection: ReturnType<PluginUiResourceEntry['select']> | null = null;
                    let hasUnadmitted = false;
                    let lastUnadmittedSnapshot: PluginUiResourceProjectionSnapshot<never> | undefined;
                    let lastUnadmittedSelected: Selected;
                    const getSnapshot = (): Selected => {
                        const authorizedSource = readAdmittedSource();
                        if (authorizedSource) {
                            if (boundSource !== authorizedSource || boundSelection === null) {
                                boundSource = authorizedSource;
                                boundSelection = authorizedSource.select(projection, selector);
                            }
                            return boundSelection.getSnapshot() as Selected;
                        }
                        if (hasUnadmitted && lastUnadmittedSnapshot === permissionSnapshot) {
                            return lastUnadmittedSelected;
                        }
                        const selected = selector(permissionSnapshot);
                        lastUnadmittedSnapshot = permissionSnapshot;
                        lastUnadmittedSelected = selected;
                        hasUnadmitted = true;
                        return selected;
                    };
                    return Object.freeze({
                        getSnapshot,
                        subscribe(listener: () => void, live: boolean) {
                            let previous = getSnapshot();
                            return entry.subscribe(() => {
                                const next = getSnapshot();
                                if (Object.is(previous, next)) return;
                                previous = next;
                                listener();
                            }, live);
                        },
                        async refresh(options?: PluginUiResourceRefreshOptions) { await entry.refresh(options); },
                    });
                },
            });
            permissions.set(key, { entry, dispose() { abortAdmission(); refuse('plugin_surface_retired'); notify(); subscriptions.clear(); } });
            return entry;
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            for (const permission of permissions.values()) permission.dispose();
            permissions.clear();
            input.declaredStore?.dispose();
        },
    });
}

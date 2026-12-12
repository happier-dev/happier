import { PluginUiHostReadReferenceV1Schema, type PluginUiHostReadReferenceV1 } from '@happier-dev/protocol/plugins/ui/client';
import { pluginUiResourceReferenceKey, type PluginUiResourceEntry, type PluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import type { PluginUiResourceProjection, PluginUiResourceProjectionSnapshot, PluginUiResourceRefreshOptions } from '@happier-dev/plugin-ui/hostApi';

const UNADMITTED: PluginUiResourceProjectionSnapshot<never> = Object.freeze({ freshness: 'unknown', pending: 'idle', subscription: 'unsupported' });
const ADMITTING: PluginUiResourceProjectionSnapshot<never> = Object.freeze({ freshness: 'unknown', pending: 'initial', subscription: 'establishing' });

/** Permission-only mount facade. Authorized values and all read/watch work stay in the Account store. */
export function createPluginSurfaceHostReadStore(input: Readonly<{
    nativeEntry?(reference: PluginUiHostReadReferenceV1): PluginUiResourceEntry | undefined;
    admit(reference: PluginUiHostReadReferenceV1, signal: AbortSignal): Promise<PluginUiResourceEntry>;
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
            let signedSource = false;
            let observed: ReturnType<PluginUiResourceEntry['getSnapshot']> | undefined;
            let admitted = false;
            let permissionSnapshot = UNADMITTED;
            let admission: Promise<PluginUiResourceEntry | null> | null = null;
            type Subscription = { listener: Parameters<PluginUiResourceEntry['subscribe']>[0]; live: boolean; release?: () => void };
            const subscriptions = new Set<Subscription>();
            const notify = () => { for (const subscription of [...subscriptions]) subscription.listener(); };
            const refuse = (code: string) => {
                admitted = false;
                signedSource = false;
                source = null;
                observed = undefined;
                if (permissionSnapshot.error?.code !== code) {
                    permissionSnapshot = Object.freeze({ ...UNADMITTED, error: { code, message: code } });
                }
                for (const subscription of subscriptions) { subscription.release?.(); subscription.release = undefined; }
            };
            const ensureAdmission = (): Promise<PluginUiResourceEntry | null> => {
                if (admission) return admission;
                if (!current()) { refuse('plugin_surface_retired'); return Promise.resolve(null); }
                if (signedSource) return Promise.resolve(source);
                admitted = false;
                permissionSnapshot = observed
                    ? Object.freeze({ ...UNADMITTED, pending: 'refresh', subscription: observed.subscription })
                    : ADMITTING;
                const resolveEntry = async () => {
                    const native = input.nativeEntry?.(parsed.data);
                    return native ? { entry: native, signed: true }
                        : { entry: await input.admit(parsed.data, input.lifetimeSignal), signed: false };
                };
                admission = resolveEntry().then(({ entry, signed }) => {
                    if (!current()) { refuse('plugin_surface_retired'); return null; }
                    source = entry;
                    signedSource = signed;
                    for (const subscription of subscriptions) {
                        subscription.release ??= watchSource(entry, subscription);
                    }
                    observed = entry.getSnapshot();
                    permissionSnapshot = UNADMITTED;
                    admitted = true;
                    return entry;
                }, error => {
                    refuse(error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
                        ? error.code : 'plugin_resource_unavailable');
                    return null;
                }).finally(() => {
                    admission = null;
                    // Read/watch readiness can publish before admission clears.
                    // Reconcile those bytes before exposing the settled mount snapshot.
                    if (source && source.getSnapshot() !== observed) sourceChanged();
                    else notify();
                });
                notify();
                return admission;
            };
            const sourceChanged = () => {
                if (!source || admission) return;
                if (!current()) { refuse('plugin_surface_retired'); notify(); return; }
                const next = source.getSnapshot();
                if (observed === next) return;
                const previousValue = observed?.value;
                observed = next;
                // The signed producer owns live admission. Borrowed Account reads
                // require a fresh mounted Action admission for changed bytes.
                if (!signedSource && next.value !== undefined && next.value !== previousValue) {
                    void ensureAdmission();
                } else {
                    notify();
                }
            };
            const readAdmittedSource = () => {
                if (!current()) refuse('plugin_surface_retired');
                if (!admitted || !source) return null;
                if (signedSource) return source;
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
                    const subscription: Subscription = { listener, live };
                    subscriptions.add(subscription);
                    if (signedSource && source && current()) {
                        subscription.release = watchSource(source, subscription);
                    } else {
                        // A cached borrowed value is not an admission for this consumer.
                        void ensureAdmission();
                    }
                    return () => { subscriptions.delete(subscription); subscription.release?.(); };
                },
                async refresh(options) {
                    const authorizedSource = await ensureAdmission();
                    if (authorizedSource && current()) {
                        const refreshed = await authorizedSource.refresh(options);
                        if (admission) await admission;
                        else if (source === authorizedSource && subscriptions.size === 0) {
                            if (signedSource) return refreshed;
                            observed = refreshed;
                        }
                    }
                    return entry.getSnapshot();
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
            permissions.set(key, { entry, dispose() { refuse('plugin_surface_retired'); notify(); subscriptions.clear(); } });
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

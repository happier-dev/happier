import { isPluginError } from '@happier-dev/plugin-sdk';
import { isPluginUiResourceReadAuthorityLost } from '@happier-dev/plugin-ui/advanced';
import { readDatabaseProviderReadRecoveryDetailsV1 } from '@happier-dev/protocol/databases/databaseResourceIdentityV1';
import { PluginUiMachineServiceReadReferenceV1Schema, projectTelemetryCaptureTrendDemandV1 } from '@happier-dev/protocol/daemon/machineServiceLogsResource';
import { PluginUiArtifactDigestV1Schema, type PluginUiResourceSubscriptionEventV1, type PluginUiHostApiErrorPayloadV1 } from '@happier-dev/protocol/plugins/ui';
import { classifyMachinePluginUiResourceRefusal, mapMachinePluginUiResourceTransportFailure, machinePluginUiHostResourceFollow, machinePluginUiResourceWatchClose, machinePluginUiResourceWatchNext, machinePluginUiResourceWatchOpen, projectDeclaredHostResource, type MachinePluginUiSelectedResourceInvocation } from '@/sync/ops/machineContributionRegistryProjection';
import { bindPluginSurfaceResourceInput, readExactAccountResourceStore, readPluginResourceStoreSnapshot, type PluginContextualResourceBinding } from './pluginSurfaceResourceRead';
import { readPluginSurfaceHostApiFailureMetadata } from './createPluginSurfaceHostApi';
import type { PluginUiHostReadReferenceV1, PluginUiReadAuthorityReferenceV1, PluginUiResourceContentV1 } from '@happier-dev/protocol/plugins/ui/client';
import type { DaemonPluginStructuredMessageActionExecuteRequest } from '@happier-dev/protocol/plugins/actions/daemonInvocationV1';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { isRuntimeActive, subscribeToRuntimeActiveChange, waitForRuntimeActive } from '@/utils/runtime/isRuntimeActive';

import type { PluginResourceContextV1 } from '@happier-dev/protocol/plugins/contributions/v2';
import type { PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';

type ActionReadWatch = Readonly<{
    request: DaemonPluginStructuredMessageActionExecuteRequest;
    invalidate(): void;
}>;

export type PluginSurfaceResourceWatchTransport = Readonly<{
    open: typeof machinePluginUiResourceWatchOpen;
    next: typeof machinePluginUiResourceWatchNext;
    close: typeof machinePluginUiResourceWatchClose;
    follow?: typeof machinePluginUiHostResourceFollow;
}>;
export function usesAdmittedHostResourceBaseline(hostRead: PluginUiHostReadReferenceV1['hostRead']): boolean {
    return hostRead === 'machines.services.list' || hostRead === 'deployments.health.edge'
        || hostRead === 'database.connection';
}

const RECONNECT_BACKOFF_MS = [250, 1_000, 2_500, 5_000] as const;
type PluginSurfaceResourceDigest = Extract<PluginUiResourceSubscriptionEventV1, { kind: 'invalidated' }>['digest'];

export function invalidatedEvent(
    subscriptionId: string,
    digest: PluginSurfaceResourceDigest,
): PluginUiResourceSubscriptionEventV1 {
    return { version: 1, subscriptionId, kind: 'invalidated', digest };
}

export function terminalEvent(
    subscriptionId: string,
    code: 'unavailable' | 'denied' | 'stale_surface' | 'expired_resource',
    ...diagnostics: string[]
): PluginUiResourceSubscriptionEventV1 {
    return { version: 1, subscriptionId, kind: 'error', code, diagnostics };
}

type ActiveWatch = {
    readonly subscriptionId: string;
    readonly resourceId: string;
    readonly input?: PluginUiJsonValueV1;
    readonly context?: PluginResourceContextV1;
    readonly readAuthority?: PluginUiReadAuthorityReferenceV1['readAuthority'];
    readonly actionRead?: ActionReadWatch;
    readonly selectedInvocation?: MachinePluginUiSelectedResourceInvocation;
    readonly deliver: (event: PluginUiResourceSubscriptionEventV1) => void;
    readonly onRefused?: (code: string) => void;
    readonly controller: AbortController;
    readonly pushed?: true;
    lastDigest: PluginSurfaceResourceDigest | null;
    closed: boolean;
    releaseStore?: () => void;
};

type WatchOpenResult =
    | Readonly<{ ok: true; digest?: PluginSurfaceResourceDigest; initialContent?: PluginUiResourceContentV1;
        initialActionResult?: PluginUiJsonValueV1 }>
    | Readonly<{ ok: false; terminal: boolean; reason: string; diagnostic?: string; staleOccurrence?: true;
        metadata?: Pick<PluginUiHostApiErrorPayloadV1, 'layer' | 'phase' | 'details' | 'message' | 'remediation'> }>;

/**
 * A reconnect wait belongs to the watch lifetime just like its long poll. The
 * default clears its actual timer synchronously on retirement; injected test
 * delays receive the same signal so they cannot model an uncancellable branch.
 */
function waitForReconnectBackoff(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise<void>((resolve) => {
        if (signal.aborted) {
            resolve();
            return;
        }
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const settle = (): void => {
            if (settled) return;
            settled = true;
            if (timer !== null) clearTimeout(timer);
            signal.removeEventListener('abort', settle);
            resolve();
        };
        timer = setTimeout(settle, ms);
        signal.addEventListener('abort', settle, { once: true });
        // The signal could have retired between the first check and listener
        // installation. Resolve through the same cleanup path in that case.
        if (signal.aborted) settle();
    });
}

type ContextualResourceWatchOwner = Readonly<{
    open(params: Readonly<{
        subscriptionId: string;
        resourceId: string;
        input?: PluginUiJsonValueV1;
        readAuthority?: PluginUiReadAuthorityReferenceV1['readAuthority'];
        actionRead?: ActionReadWatch;
        hostResource?: Parameters<typeof machinePluginUiHostResourceFollow>[1]['resource'];
        allowOrdinaryResource?: boolean;
        selectedInvocation?: MachinePluginUiSelectedResourceInvocation;
        deliver: (event: PluginUiResourceSubscriptionEventV1) => void;
        onRefused?: (code: string) => void;
        signal?: AbortSignal;
    }>): Promise<WatchOpenResult>;
    retire(subscriptionId: string): void;
    /** Watches of plain Resource content; a read authority or observed Action read ends with its own event. */
    contentWatchIds(): readonly string[];
    dispose(): void;
}>;

/**
 * The common mounted/contextual Resource watch lifecycle. It keeps the one
 * transport/reconnect owner while callers choose only their input adapter:
 * a Surface envelope or a host-stamped contextual Resource binding.
 */
export function createContextualResourceWatchOwner(input: Readonly<{
    pluginId?: string;
    resource: PluginContextualResourceBinding;
    isCurrent?: () => boolean;
    transport?: Partial<PluginSurfaceResourceWatchTransport>;
    /** Injected only so the pump's backoff is deterministic in tests. */
    delayMs?: (ms: number, signal: AbortSignal) => Promise<void>;
}>): ContextualResourceWatchOwner {
    const open = input.transport?.open ?? machinePluginUiResourceWatchOpen;
    const next = input.transport?.next ?? machinePluginUiResourceWatchNext;
    const close = input.transport?.close ?? machinePluginUiResourceWatchClose;
    const delay = input.delayMs ?? waitForReconnectBackoff;
    const watches = new Map<string, ActiveWatch>();
    let disposed = false;

    const isCurrent = (): boolean => !disposed && input.isCurrent?.() !== false;

    const daemon = Object.freeze({
        machineId: input.resource.machineId,
        serverId: input.resource.serverId ?? null,
        expectedCallerOccurrenceId: input.resource.expectedCallerOccurrenceId,
    });
    const accountTarget = input.resource.accountId ? { accountId: input.resource.accountId } : {};
    const requireMachineId = (): string => {
        if (daemon.machineId === null) throw Object.assign(new Error('Resource requires a Machine'), { code: 'plugin_resource_transport_unavailable' });
        return daemon.machineId;
    };
    const pluginBinding = () => {
        if (!input.pluginId || !daemon.expectedCallerOccurrenceId)
            throw Object.assign(new Error('Resource caller is unavailable'), { code: 'plugin_resource_not_found' });
        return { callerPluginId: input.pluginId, expectedCallerOccurrenceId: daemon.expectedCallerOccurrenceId };
    };

    const hostReferenceFor = (resourceId: string, context = input.resource.context) => 'hostResource' in input.resource
        ? input.resource.hostResource
        : projectDeclaredHostResource({ ...pluginBinding(),
            resource: { pluginId: pluginBinding().callerPluginId, localId: resourceId },
            ...(context === undefined ? {} : { context }) });
    const watchTarget = (resourceId: string, context = input.resource.context) => {
        const hostReference = hostReferenceFor(resourceId, context);
        return hostReference ? { resource: hostReference } : pluginBinding();
    };
    const closeTarget = (resourceId: string, context = input.resource.context) => {
        const hostReference = hostReferenceFor(resourceId, context);
        return hostReference ? { resource: hostReference } : { callerPluginId: pluginBinding().callerPluginId };
    };

    async function openAtDaemon(
        subscriptionId: string,
        resourceId: string,
        signal?: AbortSignal,
        readAuthority?: PluginUiReadAuthorityReferenceV1['readAuthority'],
        actionRead?: ActionReadWatch,
        context = input.resource.context,
    ): Promise<WatchOpenResult> {
        const hostReference = !readAuthority && !actionRead ? hostReferenceFor(resourceId, context) : null;
        const outcome = await open(requireMachineId(), {
            serverId: daemon.serverId,
            ...accountTarget,
            subscriptionId,
            ...(hostReference ? { resource: hostReference }
                : { ...pluginBinding(), resource: actionRead ? { actionRead: actionRead.request }
                    : readAuthority ? { readAuthority } : { pluginId: pluginBinding().callerPluginId, localId: resourceId } }),
            ...(hostReference || context === undefined ? {} : { context }),
            ...(input.resource.timeoutMs === undefined ? {} : { timeoutMs: input.resource.timeoutMs }),
            ...(signal === undefined ? {} : { signal }),
        });
        if (!outcome.supported) {
            const transportFailure = mapMachinePluginUiResourceTransportFailure(outcome.reason);
            return {
                ok: false,
                terminal: !transportFailure.retryable,
                reason: transportFailure.code,
                metadata: { layer: 'transport', phase: 'invocation' },
            };
        }
        if (!outcome.result.ok) {
            return {
                ok: false,
                // A declaration or generation failure is settled: re-opening
                // would ask the same question and get the same answer.
                terminal: outcome.result.reason !== 'unavailable'
                    || classifyMachinePluginUiResourceRefusal(outcome.result.code) === 'denied',
                reason: outcome.result.code,
                ...(outcome.result.reason === 'stale_occurrence' ? { staleOccurrence: true as const } : {}),
                metadata: outcome.failure ?? (outcome.recovery ? { details: outcome.recovery } : undefined),
            };
        }
        if (readAuthority || actionRead) return { ok: true };
        const digest = PluginUiArtifactDigestV1Schema.safeParse(outcome.result.digest);
        return digest.success ? { ok: true, digest: digest.data }
            : { ok: false, terminal: true, reason: 'plugin_resource_digest_invalid' };
    }

    function settleRefusal(watch: ActiveWatch, code: string, details?: unknown): boolean {
        const recovery = readDatabaseProviderReadRecoveryDetailsV1(code, details);
        const refusal = classifyMachinePluginUiResourceRefusal(code);
        if (!refusal && !recovery) return false;
        watch.closed = true;
        watches.delete(watch.subscriptionId);
        if (recovery) watch.deliver(terminalEvent(watch.subscriptionId, 'unavailable', code, recovery.reason));
        else if (refusal === 'target_unavailable' && watch.onRefused) watch.onRefused(code);
        else watch.deliver(terminalEvent(watch.subscriptionId, refusal === 'denied' ? 'denied' : 'unavailable', code));
        return true;
    }

    /**
     * Re-establishes a subscription after a delivery gap and tells the observer
     * only when the digest it last held actually moved.
     */
    async function resynchronize(watch: ActiveWatch): Promise<'reopened' | 'retry' | 'stop'> {
        if (input.resource.store && watch.input === undefined) { retireOrdinaryWatches(); return 'stop'; }
        const reopened = await openAtDaemon(
            watch.subscriptionId,
            watch.resourceId,
            watch.controller.signal, undefined, undefined, watch.context,
        );
        if (watch.closed || !isCurrent()) return 'stop';
        if (input.resource.store && watch.input === undefined) { retireOrdinaryWatches(); return 'stop'; }
        if (!reopened.ok) {
            if (settleRefusal(watch, reopened.reason, reopened.metadata?.details)) return 'stop';
            if (!reopened.terminal) return 'retry';
            // The plugin behind this binding was replaced. The watch waits, and opens again on the next binding.
            if (reopened.staleOccurrence) return 'stop';
            watch.closed = true;
            watches.delete(watch.subscriptionId);
            watch.deliver(terminalEvent(watch.subscriptionId, 'unavailable', reopened.reason));
            return 'stop';
        }
        if (reopened.digest !== undefined && reopened.digest !== watch.lastDigest) {
            watch.lastDigest = reopened.digest;
            watch.deliver(invalidatedEvent(watch.subscriptionId, reopened.digest));
        }
        return 'reopened';
    }

    /**
     * The long-poll pump for one subscription. It is the only place that decides
     * whether an outcome is a change, a retry or the end of the subscription.
     *
     * A parked poll is not work in flight: it follows runtime activity. Hiding
     * the page (or backgrounding the app) cancels the parked poll at once, so it
     * never holds the socket's user-request lease past hide, and no poll,
     * re-open or backoff runs while inactive. On return the pump re-opens and
     * reports a change only if the digest moved while away.
     */
    function pump(watch: ActiveWatch): void {
        void (async () => {
            let consecutiveFailures = 0;
            // Set when a hide cancelled the parked poll: the daemon released that
            // subscription, so the next active iteration must re-open first.
            let pausedByInactivity = false;
            while (!watch.closed && isCurrent()) {
                if (!isRuntimeActive()) {
                    await waitForRuntimeActive(watch.controller.signal);
                    if (watch.closed || !isCurrent()) return;
                    pausedByInactivity = true;
                }
                if (pausedByInactivity) {
                    pausedByInactivity = false;
                    if (watch.readAuthority || watch.actionRead) {
                        // The daemon released the cancelled poll's subscription; a
                        // delivery gap withdraws retained authority (see below).
                        retire(watch.subscriptionId);
                        watch.deliver(terminalEvent(watch.subscriptionId, 'expired_resource', watch.actionRead
                            ? 'plugin_action_read_observation_lost' : 'plugin_read_authority_observation_lost'));
                        return;
                    }
                    const resumed = await resynchronize(watch);
                    if (resumed === 'stop') return;
                    if (resumed === 'reopened') consecutiveFailures = 0;
                    continue;
                }
                const poll = new AbortController();
                const cancelPoll = (): void => { poll.abort(); };
                watch.controller.signal.addEventListener('abort', cancelPoll, { once: true });
                const stopFollowingActivity = subscribeToRuntimeActiveChange(() => {
                    if (!isRuntimeActive()) poll.abort();
                });
                let outcome: Awaited<ReturnType<typeof next>>;
                try {
                    outcome = await next(requireMachineId(), {
                        serverId: daemon.serverId,
                        ...accountTarget,
                        ...(watch.readAuthority || watch.actionRead ? pluginBinding() : watchTarget(watch.resourceId, watch.context)),
                        subscriptionId: watch.subscriptionId,
                        signal: poll.signal,
                    });
                } finally {
                    stopFollowingActivity();
                    watch.controller.signal.removeEventListener('abort', cancelPoll);
                }
                if (watch.closed || !isCurrent()) return;
                // Cancelled by hide: the top of the loop waits for return, then re-opens.
                if (poll.signal.aborted) { pausedByInactivity = true; continue; }
                if (input.resource.store && watch.input === undefined && !watch.readAuthority && !watch.actionRead) { retireOrdinaryWatches(); return; }

                // A daemon that stops or reloads the plugin ends its watches first. Plain content outlives that:
                // it opens again like after any lost connection, and the page keeps what it shows.
                const producerRetired = outcome.supported && outcome.result.ok && outcome.result.status === 'event'
                    && outcome.result.event.kind === 'error' && outcome.result.event.code === 'stale_surface'
                    && !watch.readAuthority && !watch.actionRead;
                if (outcome.supported && outcome.result.ok && !producerRetired) {
                    consecutiveFailures = 0;
                    if (outcome.result.status === 'idle') continue;
                    const event = outcome.result.event;
                    if (event.kind === 'readInvalidated') {
                        if (watch.actionRead) { watch.actionRead.invalidate(); continue; }
                        retire(watch.subscriptionId);
                        watch.deliver(terminalEvent(watch.subscriptionId, 'unavailable', 'plugin_resource_event_invalid'));
                        return;
                    }
                    if (event.kind === 'pages') {
                        watch.deliver(event);
                        continue;
                    }
                    if (event.kind === 'invalidated') {
                        if (watch.actionRead) {
                            retire(watch.subscriptionId);
                            watch.deliver(terminalEvent(watch.subscriptionId, 'expired_resource', 'plugin_action_read_observation_lost'));
                            return;
                        }
                        watch.lastDigest = event.digest;
                        watch.deliver(event);
                        continue;
                    }
                    watch.closed = true;
                    watches.delete(watch.subscriptionId);
                    watch.deliver(event);
                    return;
                }
                if (outcome.supported && !outcome.result.ok) {
                    if (settleRefusal(watch, outcome.result.code)) return;
                    if (outcome.result.reason === 'stale_occurrence') {
                        watch.closed = true;
                        watches.delete(watch.subscriptionId);
                        watch.deliver(terminalEvent(watch.subscriptionId, 'expired_resource', outcome.result.code));
                        return;
                    }
                }
                if (watch.readAuthority || watch.actionRead) {
                    // No credential revision crosses this seam. A delivery gap
                    // withdraws retained authority instead of inventing sameness.
                    retire(watch.subscriptionId);
                    watch.deliver(terminalEvent(watch.subscriptionId, 'expired_resource', watch.actionRead
                        ? 'plugin_action_read_observation_lost' : 'plugin_read_authority_observation_lost'));
                    return;
                }
                if (!outcome.supported) {
                    const transportFailure = mapMachinePluginUiResourceTransportFailure(outcome.reason);
                    if (!transportFailure.retryable) {
                        watch.closed = true;
                        watches.delete(watch.subscriptionId);
                        watch.deliver(terminalEvent(watch.subscriptionId, 'unavailable', transportFailure.code));
                        return;
                    }
                }

                // Everything else — a transport outage, or a daemon that no
                // longer knows this subscription — is a RESYNCHRONIZATION, not a
                // failure: re-open and tell the observer only when the digest it
                // last held actually moved.
                await delay(
                    RECONNECT_BACKOFF_MS[
                        Math.min(consecutiveFailures, RECONNECT_BACKOFF_MS.length - 1)
                    ]!,
                    watch.controller.signal,
                );
                consecutiveFailures += 1;
                if (watch.closed || !isCurrent()) return;
                // Hidden during the backoff: the return path re-opens instead.
                if (!isRuntimeActive()) continue;
                const resynchronized = await resynchronize(watch);
                if (resynchronized === 'stop') return;
                if (resynchronized === 'reopened') consecutiveFailures = 0;
            }
        })();
    }

    function followHost(watch: ActiveWatch, resource: Parameters<typeof machinePluginUiHostResourceFollow>[1]['resource'],
        openingSignal?: AbortSignal): Promise<WatchOpenResult> {
        return new Promise(resolve => {
            let opened = false;
            let failures = 0;
            const followsTrend = resource.hostRead === 'telemetry.capture' && projectTelemetryCaptureTrendDemandV1(resource) !== null;
            const acceptsBaseline = followsTrend || usesAdmittedHostResourceBaseline(resource.hostRead);
            const lifetime = watch.controller.signal;
            const cancelOpen = () => { retire(watch.subscriptionId); };
            openingSignal?.addEventListener('abort', cancelOpen, { once: true });
            const stopOpening = () => openingSignal?.removeEventListener('abort', cancelOpen);
            const follower = input.transport?.follow ?? machinePluginUiHostResourceFollow;
            void (async () => {
                try {
                    if (openingSignal?.aborted) cancelOpen();
                    while (!watch.closed && isCurrent()) {
                        await waitForRuntimeActive(lifetime);
                        if (watch.closed || !isCurrent()) break;
                        const activity = new AbortController();
                        const stopActivity = subscribeToRuntimeActiveChange(() => {
                            if (!isRuntimeActive()) activity.abort();
                        });
                        const { signal, dispose } = mergeAbortSignals([lifetime, activity.signal]);
                        let outcome: Awaited<ReturnType<typeof follower>>;
                        let admitted = false;
                        let transportEnded = false;
                        let initialContent: PluginUiResourceContentV1 | undefined;
                        try {
                            outcome = await follower(requireMachineId(), {
                                serverId: daemon.serverId, ...accountTarget, resource, subscriptionId: watch.subscriptionId, signal,
                                ...watch.selectedInvocation,
                                onOpen(digest, initialActionResult) {
                                    if (signal.aborted || !isCurrent()) return;
                                    const current = PluginUiArtifactDigestV1Schema.safeParse(digest);
                                    if (!current.success) throw new Error('Invalid host Resource watch digest');
                                    admitted = true;
                                    const changed = opened && current.data !== watch.lastDigest;
                                    watch.lastDigest = current.data;
                                    if (changed) {
                                        watch.deliver(initialContent?.digest === current.data
                                            ? { version: 1, subscriptionId: watch.subscriptionId, kind: 'pages', pages: [initialContent] }
                                            : invalidatedEvent(watch.subscriptionId, current.data));
                                    }
                                    if (!opened) {
                                        opened = true;
                                        stopOpening();
                                        resolve({ ok: true, digest: current.data,
                                            ...(initialContent && initialContent.digest === current.data ? { initialContent } : {}),
                                            ...(watch.selectedInvocation && initialActionResult !== undefined ? { initialActionResult } : {}),
                                        });
                                    }
                                },
                                onEvent(event) {
                                    if (signal.aborted || !isCurrent()) return;
                                    // Only an observed Action read is told this, and it never follows a stream.
                                    if (event.kind === 'readInvalidated') return;
                                    if (!admitted) {
                                        // Baseline producers supply current bytes at each admission, including a reconnect.
                                        if (acceptsBaseline && event.kind === 'pages' && event.pages.length === 1) {
                                            initialContent = event.pages[0];
                                        }
                                        return;
                                    }
                                    // An admission alone may be followed immediately by another transport failure.
                                    if (event.kind === 'invalidated' || event.kind === 'pages') failures = 0;
                                    if (event.kind === 'invalidated') watch.lastDigest = event.digest;
                                    if (acceptsBaseline && event.kind === 'pages' && event.pages.length === 1) {
                                        watch.lastDigest = event.pages[0]!.digest;
                                    }
                                    // Its daemon stopped or replaced the producer; the Resource itself did not end.
                                    if (event.kind === 'error' && event.diagnostics.includes('service_transport_unavailable')) {
                                        transportEnded = true;
                                        return;
                                    }
                                    watch.deliver(event);
                                    if (event.kind === 'error' || event.kind === 'complete') retire(watch.subscriptionId);
                                },
                            });
                        } finally {
                            dispose();
                            stopActivity();
                        }
                        if (watch.closed || !isCurrent()) break;
                        if (activity.signal.aborted) continue;
                        const unsupported = outcome.supported ? null : mapMachinePluginUiResourceTransportFailure(outcome.reason);
                        const code = outcome.supported ? outcome.result.ok ? 'target_unavailable' : outcome.result.code
                            : unsupported!.code;
                        const refusal = classifyMachinePluginUiResourceRefusal(code);
                        const terminal = refusal === 'denied' || unsupported?.retryable === false
                            || outcome.supported && !outcome.result.ok && outcome.result.reason !== 'unavailable';
                        const details = outcome.supported ? outcome.recovery : undefined;
                        if (!opened) {
                            const metadata = outcome.supported ? outcome.failure ?? (details ? { details } : undefined) : undefined;
                            resolve({ ok: false, terminal, reason: code, metadata });
                            break;
                        }
                        if (!transportEnded) {
                            if (settleRefusal(watch, code, details)) break;
                            if (terminal) { watch.deliver(terminalEvent(watch.subscriptionId, 'unavailable', code)); break; }
                        }
                        await delay(RECONNECT_BACKOFF_MS[Math.min(failures++, RECONNECT_BACKOFF_MS.length - 1)]!, lifetime);
                    }
                } catch {
                    if (opened && !watch.closed && isCurrent()) watch.deliver(terminalEvent(watch.subscriptionId, 'unavailable', 'target_unavailable'));
                } finally {
                    stopOpening();
                    if (watches.get(watch.subscriptionId) === watch) retire(watch.subscriptionId);
                    if (!opened) resolve({ ok: false, terminal: true, reason: 'plugin_resource_aborted' });
                }
            })();
        });
    }

    function retire(subscriptionId: string): void {
        const watch = watches.get(subscriptionId);
        if (!watch) return;
        watch.closed = true;
        // A daemon `next` may remain parked for its full long-poll budget.
        // Closing the remote subscription alone cannot release that local RPC;
        // this watch-owned controller does so synchronously on every retire.
        watch.controller.abort();
        watches.delete(subscriptionId);
        if (watch.releaseStore) { watch.releaseStore(); return; }
        if (watch.pushed) return;
        void close(requireMachineId(), {
            serverId: daemon.serverId,
            ...accountTarget,
            ...(watch.readAuthority || watch.actionRead ? { callerPluginId: pluginBinding().callerPluginId }
                : closeTarget(watch.resourceId, watch.context)),
            subscriptionId,
            ...(input.resource.timeoutMs === undefined ? {} : { timeoutMs: input.resource.timeoutMs }),
        });
    }

    function retireOrdinaryWatches(): void {
        for (const watch of [...watches.values()]) {
            if (watch.releaseStore || watch.input !== undefined || watch.readAuthority || watch.actionRead || watch.selectedInvocation) continue;
            retire(watch.subscriptionId);
            watch.deliver(terminalEvent(watch.subscriptionId, 'unavailable', 'plugin_resource_not_found'));
        }
    }
    const releaseNamespaceAdmission = input.resource.onDeclaredNamespaceAdmission?.(retireOrdinaryWatches);

    return Object.freeze({
        async open(params): Promise<WatchOpenResult> {
            if (!isCurrent()) {
                return { ok: false, terminal: true, reason: 'plugin_surface_retired' };
            }
            // Re-establishing an id retires the predecessor first, so one
            // client never runs two pumps for one Resource subscription.
            retire(params.subscriptionId);
            const allowOrdinaryResource = params.allowOrdinaryResource !== false;
            // Account Resources can be opened without a daemon caller binding. Keep
            // pluginBinding lazy so ordinary Machine resources retain their existing
            // admission and reconnect path.
            const accountReference = input.pluginId ? { pluginId: input.pluginId, localId: params.resourceId } : undefined;
            const accountStore = accountReference ? readExactAccountResourceStore(input.resource, accountReference) : undefined;
            const store = accountStore ?? input.resource.store;
            const parameterizedAccount = params.input !== undefined && !!accountStore;
            if (allowOrdinaryResource && store && (params.input === undefined || accountStore)
                && !params.readAuthority && !params.actionRead && !params.hostResource) {
                let entry;
                try {
                    const reference = accountReference ?? { pluginId: pluginBinding().callerPluginId, localId: params.resourceId };
                    entry = store.getEntry(reference, params.input);
                }
                catch (error) {
                    return { ok: false, terminal: true, reason: error && typeof error === 'object'
                        && 'code' in error && typeof error.code === 'string' ? error.code : 'plugin_resource_unavailable' };
                }
                const watch: ActiveWatch = { subscriptionId: params.subscriptionId, resourceId: params.resourceId,
                    deliver: params.deliver, controller: new AbortController(), lastDigest: null, closed: false };
                let established = false;
                const changed = (): void => {
                    if (!established || watch.closed || !isCurrent()) return;
                    const snapshot = entry.getSnapshot();
                    if (parameterizedAccount && snapshot.error?.code === 'expired_resource') {
                        watch.deliver(terminalEvent(watch.subscriptionId, 'expired_resource', ...(snapshot.error.diagnostics ?? [])));
                        retire(watch.subscriptionId);
                        return;
                    }
                    if (snapshot.pending !== 'idle') return;
                    if (snapshot.error) {
                        if (parameterizedAccount && (snapshot.subscription === 'live' || snapshot.subscription === 'reconnecting')
                            && !isPluginUiResourceReadAuthorityLost(snapshot)) return;
                        watch.deliver(terminalEvent(watch.subscriptionId, 'unavailable', snapshot.error.code ?? 'plugin_resource_unavailable',
                            ...(parameterizedAccount ? snapshot.error.diagnostics ?? [] : [])));
                        retire(watch.subscriptionId);
                    } else {
                        // The generic store admits opaque digests; this strict Protocol crossing does not.
                        const digest = PluginUiArtifactDigestV1Schema.safeParse(snapshot.digest);
                        if (!digest.success) {
                            watch.deliver(terminalEvent(watch.subscriptionId, 'unavailable', 'plugin_resource_digest_invalid'));
                            retire(watch.subscriptionId);
                        } else if (watch.lastDigest !== digest.data) {
                            watch.lastDigest = digest.data;
                            watch.deliver(invalidatedEvent(watch.subscriptionId, digest.data));
                        }
                    }
                };
                watch.releaseStore = entry.subscribe(changed, true);
                watches.set(params.subscriptionId, watch);
                try {
                    await readPluginResourceStoreSnapshot(entry, params.signal);
                    const snapshot = entry.getSnapshot();
                    if (!isCurrent() || params.signal?.aborted || snapshot.error || !snapshot.value) {
                        retire(params.subscriptionId);
                        return { ok: false, terminal: snapshot.error?.retryable !== true,
                            reason: snapshot.error?.code ?? 'plugin_resource_unavailable',
                            metadata: readPluginSurfaceHostApiFailureMetadata(snapshot.error?.details) };
                    }
                    const digest = PluginUiArtifactDigestV1Schema.safeParse(snapshot.digest);
                    if (!digest.success) {
                        retire(params.subscriptionId);
                        return { ok: false, terminal: true, reason: 'plugin_resource_digest_invalid' };
                    }
                    watch.lastDigest = digest.data;
                    established = true;
                    return { ok: true, digest: digest.data };
                } catch {
                    retire(params.subscriptionId);
                    return { ok: false, terminal: true, reason: 'plugin_resource_aborted' };
                }
            }
            let context: PluginResourceContextV1 | undefined;
            try {
                const resolveContext = !params.readAuthority && !params.actionRead ? input.resource.resolveContext : undefined;
                context = bindPluginSurfaceResourceInput(resolveContext?.(params.resourceId, params.input) ?? input.resource.context, params.input);
            } catch (error) {
                if (isPluginError(error)) return { ok: false, terminal: true, reason: error.code };
                throw error;
            }
            const host = params.hostResource ?? (!params.readAuthority && !params.actionRead ? hostReferenceFor(params.resourceId, context) : null);
            const native = PluginUiMachineServiceReadReferenceV1Schema.safeParse(host);
            if (native.success) {
                const watch: ActiveWatch = { ...params, context, pushed: true, controller: new AbortController(),
                    lastDigest: null, closed: false };
                watches.set(params.subscriptionId, watch);
                return followHost(watch, native.data, params.signal);
            }
            if (!allowOrdinaryResource) {
                return { ok: false, terminal: true, reason: 'unavailable', diagnostic: 'plugin_resource_transport_unavailable' };
            }
            let opened: WatchOpenResult;
            try {
                opened = await openAtDaemon(params.subscriptionId, params.resourceId, params.signal, params.readAuthority, params.actionRead, context);
            } catch (error) {
                if (params.signal?.aborted) {
                    return { ok: false, terminal: true, reason: 'plugin_resource_aborted' };
                }
                throw error;
            }
            if (params.signal?.aborted || input.resource.store && params.input === undefined && !params.readAuthority && !params.actionRead) {
                if (opened.ok) {
                    void close(requireMachineId(), {
                        serverId: daemon.serverId,
                        ...accountTarget,
                        ...(params.readAuthority || params.actionRead ? { callerPluginId: pluginBinding().callerPluginId } : closeTarget(params.resourceId, context)),
                        subscriptionId: params.subscriptionId,
                    });
                }
                return { ok: false, terminal: true, reason: 'plugin_resource_aborted' };
            }
            if (!opened.ok) return opened;
            if (!isCurrent()) {
                void close(requireMachineId(), {
                    serverId: daemon.serverId,
                    ...accountTarget,
                    ...(params.readAuthority || params.actionRead ? { callerPluginId: pluginBinding().callerPluginId } : closeTarget(params.resourceId, context)),
                    subscriptionId: params.subscriptionId,
                });
                return { ok: false, terminal: true, reason: 'plugin_surface_retired' };
            }
            const watch: ActiveWatch = {
                subscriptionId: params.subscriptionId,
                resourceId: params.resourceId,
                ...(params.input === undefined ? {} : { input: params.input }),
                ...(context === undefined ? {} : { context }),
                ...(params.readAuthority === undefined ? {} : { readAuthority: params.readAuthority }),
                ...(params.actionRead === undefined ? {} : { actionRead: params.actionRead }),
                ...(params.onRefused === undefined ? {} : { onRefused: params.onRefused }),
                deliver: params.deliver,
                controller: new AbortController(),
                lastDigest: opened.digest ?? null,
                closed: false,
            };
            watches.set(params.subscriptionId, watch);
            pump(watch);
            return opened;
        },
        retire,
        contentWatchIds: () => [...watches.values()].filter(watch => !watch.readAuthority && !watch.actionRead)
            .map(watch => watch.subscriptionId),
        dispose: (): void => {
            if (disposed) return;
            disposed = true;
            releaseNamespaceAdmission?.();
            for (const watch of [...watches.values()]) {
                retire(watch.subscriptionId);
                if (watch.readAuthority || watch.actionRead) watch.deliver(terminalEvent(watch.subscriptionId, 'expired_resource', watch.actionRead
                    ? 'plugin_action_read_observation_lost' : 'plugin_read_authority_observation_lost'));
            }
        },
    });
}



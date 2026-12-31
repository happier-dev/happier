import type {
    PluginResourceContextV1,
} from '@happier-dev/protocol/plugins/contributions/v2';
import type {
    PluginUiJsonValueV1,
} from '@happier-dev/protocol/plugins/ui';
import { PluginUiHostReadReferenceV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import type { PluginUiHostReadReferenceV1 } from '@happier-dev/protocol/plugins/ui/client';
import type { PluginUiResourceClient, PluginUiResourceEntry, PluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import { pluginUiResourceReferenceKey } from '@happier-dev/plugin-ui/advanced';
import type { PluginUiResourceSnapshot } from '@happier-dev/plugin-ui/hostApi';
import type { PluginDeclaredResourceStore } from './PluginContextualResourceStoreProvider';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';

import {
    machinePluginUiResourceRead,
    classifyMachinePluginUiResourceRefusal,
    mapMachinePluginUiResourceTransportFailure,
} from '@/sync/ops/machineContributionRegistryProjection';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';

import {
    createPluginSurfaceHostApiError,
    createPluginSurfaceHostApiPluginErrorData,
    readPluginSurfaceHostApiFailureMetadata,
    type PluginSurfaceHostApiRequestOptions,
} from './createPluginSurfaceHostApi';

/**
 * The mounted `readResource` handler (§3.6).
 *
 * This module is a transport adapter only. Declared plugin resources delegate
 * to the daemon's resource service; admitted host reads borrow the host widget's
 * Account Resource entry through the mounted permission facade. Neither arm
 * creates a value cache, resource registry, or invalidation owner here.
 *
 * The reference is **caller-scoped**: a bare local id binds to the plugin that
 * owns the mounted surface, and a structured reference naming a different plugin
 * is rejected. The daemon enforces the same bind, so this is a fast local
 * rejection of an already-invalid request, not the authority.
 */

export type PluginSurfaceResourceReadTransport = (
    machineId: string,
    options: Extract<Parameters<typeof machinePluginUiResourceRead>[1], { callerPluginId: string }>,
) => ReturnType<typeof machinePluginUiResourceRead>;

/** Minimal request shape consumed by the Resource adapter, independent of surface provenance. */
export type PluginResourceHostRequest = Readonly<{
    requestId: string;
    method: string;
    payload?: PluginUiJsonValueV1;
}>;

export type PluginSurfaceResourceBinding = Readonly<{
    machineId: string | null;
    serverId?: string | null;
    /** Captured host Account target, never a field in the Resource reference. */
    accountId?: string;
    expectedCallerOccurrenceId: string;
    /**
     * Host-stamped contextual Resource authority for this exact mounted
     * consumer. A request may select launchInput only; scope and identity
     * remain bound by this host context.
     */
    context?: PluginResourceContextV1;
    /** Resolve the bound mount context for an ordinary plugin Resource. */
    resolveContext?: (localId: string, input: PluginUiJsonValueV1 | undefined) => PluginResourceContextV1 | undefined;
    /** A host-stamped binding carries its Resource through signed Home admission. */
    usesHomeAdmission?: boolean;
    timeoutMs?: number;
    read?: PluginSurfaceResourceReadTransport;
    /** Host-private shared owner; never accepted from a plugin request. */
    store?: PluginDeclaredResourceStore;
    /** Exact declarations can establish an Account Resource before the daemon namespace is known. */
    accountStore?: PluginDeclaredResourceStore;
    /** The same contextual fallback owner, borrowed for read cancellation but not legacy watch admission. */
    contextualFallbackStore?: PluginUiResourceStore;
    /** Preserve fresh legacy protocol reads when their contextual store owns cancellation. */
    refreshOnRead?: boolean;
    /** Private declaration-owner notification; no Resource bytes or plugin-authored policy. */
    onDeclaredNamespaceAdmission?: (listener: () => void) => () => void;
}>;

export function readExactAccountResourceStore(binding: Pick<PluginSurfaceResourceBinding, 'accountStore' | 'store'> | undefined,
    reference: Parameters<PluginDeclaredResourceStore['getEntry']>[0]): PluginDeclaredResourceStore | undefined {
    const store = binding?.accountStore ?? binding?.store;
    return store?.requiresMachine?.(reference) === false ? store : undefined;
}

/** Select only the authored operand; scope, mount and target remain host-owned. */
export function bindPluginSurfaceResourceInput(context: PluginResourceContextV1 | undefined,
    input: PluginUiJsonValueV1 | undefined): PluginResourceContextV1 | undefined {
    if (input === undefined) return context;
    if (context?.kind !== 'surface') throw new PluginError({ code: 'plugin_resource_request_invalid' });
    return { ...context, launchInput: input };
}

/** Hold static demand until admitted bytes are available or the read settles. */
export function readPluginResourceStoreSnapshot(entry: PluginUiResourceEntry, signal?: AbortSignal, refresh: boolean | 'fresh' = false,
    awaitCurrent = false): Promise<PluginUiResourceSnapshot> {
    const retained = entry.getSnapshot();
    const reacquire = refresh || (retained.pending === 'idle' && retained.error?.code === 'expired_resource');
    return new Promise((resolve, reject) => {
        let release = () => {};
        let settled = false;
        let refreshSettled = !reacquire;
        const finish = (error?: unknown): void => {
            if (settled) return;
            if (!error && !refreshSettled) return;
            const snapshot = entry.getSnapshot();
            if (!error && snapshot.pending !== 'idle' && (snapshot.value === undefined || (awaitCurrent && snapshot.freshness !== 'fresh'))) return;
            settled = true;
            release();
            signal?.removeEventListener('abort', abort);
            if (error) reject(error); else resolve(snapshot);
        };
        const abort = (): void => finish(Object.assign(new Error('Resource operation was aborted'), { code: 'plugin_resource_aborted' }));
        // A natural read after settled expiry is a fresh acquisition through
        // the same loader. Join a pending replacement without queuing a reread.
        // Start before static demand, which otherwise starts a duplicate read.
        const refreshed = reacquire ? entry.refresh(refresh === 'fresh' ? { fresh: true } : undefined) : null;
        release = entry.subscribe(() => finish(), false);
        if (refreshed) void refreshed.then(() => {
            refreshSettled = true;
            finish();
        }, (error: unknown) => finish(error));
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) abort(); else finish();
        if (settled) release();
    });
}

/** A direct host-stamped Resource binding without a public Surface envelope. */
export type PluginContextualResourceBinding = PluginSurfaceResourceBinding | Readonly<
    Omit<PluginSurfaceResourceBinding, 'expectedCallerOccurrenceId' | 'read'> & {
        expectedCallerOccurrenceId?: never;
        hostResource: Extract<PluginUiHostReadReferenceV1, { hostRead: 'machines.services.logs' | 'machines.services.list' | 'deployments.logs' | 'deployments.health.edge' | 'telemetry.capture' }>;
        read?: typeof machinePluginUiResourceRead;
    }
>;

/**
 * Resource work belongs to the mounted controller as well as its individual
 * caller. A replacement must cancel the old daemon request instead of merely
 * fencing its late delivery; a caller cancellation remains independently
 * observable through the same transport signal.
 */
type JsonRecord = Readonly<Record<string, PluginUiJsonValueV1>>;

function readJsonRecord(value: PluginUiJsonValueV1 | undefined): JsonRecord | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as JsonRecord
        : null;
}

function readRecord(value: unknown): Readonly<Record<string, unknown>> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Readonly<Record<string, unknown>>
        : null;
}

function readString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

/**
 * Resolve the public `{ resource }` payload to one qualified reference. A bare
 * string binds to the calling plugin; a structured reference is taken as given
 * so a cross-plugin reference is visible to the rejection below rather than
 * being silently rewritten to the caller.
 */
export function readPluginSurfaceResourceReference(
    callerPluginId: string,
    value: unknown,
): Readonly<{ pluginId: string; localId: string }> | null {
    const bare = readString(value);
    if (bare) return { pluginId: callerPluginId, localId: bare };
    const record = readRecord(value);
    if (!record) return null;
    const pluginId = readString(record.pluginId);
    const localId = readString(record.localId);
    return pluginId && localId ? { pluginId, localId } : null;
}

function resourceClientFailure(code: string, message: string,
    transportFailure?: ReturnType<typeof mapMachinePluginUiResourceTransportFailure>): never {
    if (transportFailure) throw new PluginError(createPluginSurfaceHostApiPluginErrorData(code, [], message,
        { layer: 'transport', phase: 'invocation', retryable: transportFailure.retryable }));
    throw Object.assign(new Error(message), { code });
}

function assertCurrentContextualResourceClient(
    isCurrent: (() => boolean) | undefined,
    signal: AbortSignal | undefined,
): void {
    if (signal?.aborted) {
        resourceClientFailure('plugin_resource_aborted', 'Resource operation was aborted');
    }
    if (isCurrent?.() === false) {
        resourceClientFailure('plugin_surface_retired', 'Resource surface is retired');
    }
}

/**
 * A direct bound Resource read client for host-owned contextual consumers. It
 * uses the same daemon snapshot authority as a mounted Surface handler while
 * deliberately avoiding a fabricated Surface envelope or author-visible
 * identity. The caller supplies the exact target context from its live host
 * binding; plugin code never writes it.
 */
export function createPluginContextualResourceReadClient(input: Readonly<{
    pluginId?: string;
    resource: PluginContextualResourceBinding;
    isCurrent?: () => boolean;
}>): Pick<PluginUiResourceClient, 'readResource' | 'delivery'> {
    const runtimePages = 'hostResource' in input.resource && input.resource.hostResource.hostRead === 'deployments.logs'
        && input.resource.hostResource.input.kind === 'runtime';
    return Object.freeze({
        ...(runtimePages ? { delivery: 'pages' as const } : {}),
        async readResource(resource, options) {
            if ('hostResource' in input.resource) {
                const read = input.resource.read ?? machinePluginUiResourceRead;
                const held = input.resource.hostResource;
                const selected = PluginUiHostReadReferenceV1Schema.safeParse(resource);
                if (!selected.success || pluginUiResourceReferenceKey(selected.data, null) !== pluginUiResourceReferenceKey(held, null))
                    return resourceClientFailure('plugin_resource_request_invalid', 'Host Resource reference is not current');
                if (options?.input !== undefined) return resourceClientFailure('plugin_resource_request_invalid', 'Host Resource input is part of its reference');
                const signal = options?.signal;
                assertCurrentContextualResourceClient(input.isCurrent, signal);
                if (input.resource.machineId === null) return resourceClientFailure('plugin_resource_transport_unavailable', 'Resource requires a Machine');
                const outcome = await read(input.resource.machineId, { serverId: input.resource.serverId ?? null,
                    ...(input.resource.accountId ? { accountId: input.resource.accountId } : {}),
                    resource: held, ...(signal ? { signal } : {}) });
                assertCurrentContextualResourceClient(input.isCurrent, signal);
                if (!outcome.supported) {
                    const failure = mapMachinePluginUiResourceTransportFailure(outcome.reason);
                    return resourceClientFailure(failure.code, 'Resource transport is unavailable', failure);
                }
                if (!outcome.result.ok) {
                    const { code } = outcome.result;
                    return resourceClientFailure(code, 'Resource is unavailable',
                        classifyMachinePluginUiResourceRefusal(code) ? { code, retryable: false } : undefined);
                }
                return { contentType: outcome.result.contentType, digest: outcome.result.digest,
                    bytes: decodeBase64(outcome.result.bytesBase64, 'base64') };
            }
            const read = input.resource.read ?? machinePluginUiResourceRead;
            if (!input.pluginId) return resourceClientFailure('plugin_resource_not_found', 'Resource caller is unavailable');
            const reference = readPluginSurfaceResourceReference(input.pluginId, resource);
            if (!reference) {
                return resourceClientFailure(
                    'plugin_resource_request_invalid',
                    'Resource reference is invalid',
                );
            }
            if (reference.pluginId !== input.pluginId) {
                return resourceClientFailure('plugin_resource_not_found', 'Resource is not declared for this plugin');
            }
            const signal = options?.signal;
            assertCurrentContextualResourceClient(input.isCurrent, signal);
            if (input.resource.machineId === null) return resourceClientFailure('plugin_resource_transport_unavailable', 'Resource requires a Machine');
            const context = bindPluginSurfaceResourceInput(input.resource.resolveContext?.(reference.localId, options?.input) ?? input.resource.context, options?.input);
            const outcome = await read(input.resource.machineId, {
                ...(options?.fresh ? { fresh: options.fresh } : {}),
                serverId: input.resource.serverId ?? null,
                ...(input.resource.accountId ? { accountId: input.resource.accountId } : {}),
                expectedCallerOccurrenceId: input.resource.expectedCallerOccurrenceId,
                callerPluginId: input.pluginId,
                resource: reference,
                ...(context === undefined ? {} : { context }),
                ...(input.resource.timeoutMs === undefined ? {} : { timeoutMs: input.resource.timeoutMs }),
                ...(signal === undefined ? {} : { signal }),
            });
            assertCurrentContextualResourceClient(input.isCurrent, signal);
            if (!outcome.supported) {
                const transportFailure = mapMachinePluginUiResourceTransportFailure(outcome.reason);
                return resourceClientFailure(
                    transportFailure.code,
                    'Resource transport is unavailable',
                    transportFailure,
                );
            }
            if (!outcome.result.ok) {
                return resourceClientFailure(outcome.result.code, 'Resource is unavailable');
            }
            try {
                return Object.freeze({
                    contentType: outcome.result.contentType,
                    digest: outcome.result.digest,
                    bytes: decodeBase64(outcome.result.bytesBase64, 'base64'),
                });
            } catch {
                return resourceClientFailure('plugin_resource_payload_invalid', 'Resource response bytes are invalid');
            }
        },
    } satisfies Pick<PluginUiResourceClient, 'readResource'>);
}

function errorPayload(
    code: 'unavailable' | 'invalid_payload',
    reason: string,
): PluginUiJsonValueV1 {
    return createPluginSurfaceHostApiError(code, [reason]);
}

/** Read/watch request adapters preserve the same Resource owner's failure. */
export function createPluginSurfaceResourceSnapshotError(error: PluginUiResourceSnapshot['error']): PluginUiJsonValueV1 {
    return error ? createPluginSurfaceHostApiError(error.code ?? 'plugin_resource_unavailable', error.diagnostics,
        error.message, { ...readPluginSurfaceHostApiFailureMetadata(error.details), retryable: error.retryable,
            failureCause: error.failureCause, requestId: error.requestId, effectAttempted: error.effectAttempted })
        : errorPayload('unavailable', 'plugin_resource_unavailable');
}

function resourceAbortPayload(isCurrent: (() => boolean) | undefined): PluginUiJsonValueV1 {
    return errorPayload(
        'unavailable',
        isCurrent?.() === false ? 'plugin_surface_retired' : 'plugin_resource_aborted',
    );
}

export function createPluginSurfaceResourceReadHandler(input: Readonly<{
    pluginId: string;
    resource?: PluginSurfaceResourceBinding;
    hostResourceStore?: PluginUiResourceStore;
    isDaemonAvailable?: () => boolean;
    isCurrent?: () => boolean;
    /** The bound controller's one mount lifetime; absent for direct unit composition. */
    lifetimeSignal?: AbortSignal;
}>) {
    const read = input.resource?.read ?? machinePluginUiResourceRead;
    return async (
        request: PluginResourceHostRequest,
        options?: PluginSurfaceHostApiRequestOptions,
    ): Promise<PluginUiJsonValueV1> => {
        const payload = readJsonRecord(request.payload);
        if (payload?.fresh !== undefined && payload.fresh !== true) return errorPayload('invalid_payload', 'plugin_resource_request_invalid');
        const hostReference = PluginUiHostReadReferenceV1Schema.safeParse(payload?.resource);
        if (hostReference.success && payload?.input !== undefined) return errorPayload('invalid_payload', 'plugin_resource_request_invalid');
        if (hostReference.success && input.hostResourceStore) {
            const merged = mergeAbortSignals([input.lifetimeSignal, options?.signal]);
            try {
                if (merged.signal?.aborted || input.isCurrent?.() === false) return resourceAbortPayload(input.isCurrent);
                const entry = input.hostResourceStore.getEntry(hostReference.data);
                // Leaving while a refresh runs would cancel it, and every reopening would show the same old version.
                // A value just read is current, even while the rest of the same read is still on its way.
                const snapshot = await readPluginResourceStoreSnapshot(entry, merged.signal, payload?.fresh ? 'fresh' : false, true);
                if (merged.signal?.aborted) return resourceAbortPayload(input.isCurrent);
                if (!snapshot.value || (payload?.fresh && snapshot.freshness !== 'fresh')) {
                    return createPluginSurfaceResourceSnapshotError(snapshot.error);
                }
                return { contentType: snapshot.value.contentType, digest: snapshot.value.digest,
                    bytesBase64: encodeBase64(snapshot.value.bytes, 'base64') };
            } catch (error) {
                return errorPayload('unavailable', error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
                    ? error.code : 'plugin_resource_unavailable');
            } finally { merged.dispose(); }
        }
        const reference = payload
            ? readPluginSurfaceResourceReference(input.pluginId, payload.resource)
            : null;
        if (!reference) {
            return errorPayload('invalid_payload', 'plugin_surface_resource_payload_invalid');
        }
        if (reference.pluginId !== input.pluginId) {
            return errorPayload('unavailable', 'plugin_resource_not_found');
        }
        const accountStore = readExactAccountResourceStore(input.resource, reference);
        if (!input.resource || (input.isDaemonAvailable?.() === false && !input.resource.usesHomeAdmission && !accountStore)) {
            return errorPayload('unavailable', 'plugin_resource_transport_unavailable');
        }
        if (input.isCurrent?.() === false) {
            return errorPayload('unavailable', 'plugin_surface_retired');
        }
        const mergedSignal = mergeAbortSignals([input.lifetimeSignal, options?.signal]);
        const signal = mergedSignal.signal;
        try {
        if (signal?.aborted) return resourceAbortPayload(input.isCurrent);

        const declared = accountStore ?? input.resource.store;
        const store = declared ?? input.resource.contextualFallbackStore;
        const parameterizedAccount = payload?.input !== undefined && !!accountStore;
        if (store && (payload?.input === undefined || parameterizedAccount)) {
            try {
                const entry = declared ? declared.getEntry(reference, payload?.input) : store.getEntry(reference);
                // The selected input already keys an Account entry. A watch digest can reuse
                // its current bytes, while a person's explicit Refresh still reacquires them.
                await readPluginResourceStoreSnapshot(entry, signal,
                    payload?.fresh ? 'fresh' : !accountStore && input.resource.refreshOnRead === true, parameterizedAccount);
                if (signal?.aborted) return resourceAbortPayload(input.isCurrent);
                const snapshot = entry.getSnapshot();
                if (snapshot.error || !snapshot.value) return createPluginSurfaceResourceSnapshotError(snapshot.error);
                return { contentType: snapshot.value.contentType, digest: snapshot.value.digest,
                    bytesBase64: encodeBase64(snapshot.value.bytes, 'base64') };
            } catch (error) {
                if (signal?.aborted) return resourceAbortPayload(input.isCurrent);
                return errorPayload('unavailable', error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
                    ? error.code : 'plugin_resource_unavailable');
            }
        }

        if (input.resource.machineId === null) return errorPayload('unavailable', 'plugin_resource_transport_unavailable');
        let outcome: Awaited<ReturnType<PluginSurfaceResourceReadTransport>>;
        try {
            const context = bindPluginSurfaceResourceInput(input.resource.resolveContext?.(reference.localId, payload?.input) ?? input.resource.context, payload?.input);
            outcome = await read(input.resource.machineId, {
                ...(payload?.fresh ? { fresh: payload.fresh } : {}),
                serverId: input.resource.serverId ?? null,
                ...(input.resource.accountId ? { accountId: input.resource.accountId } : {}),
                expectedCallerOccurrenceId: input.resource.expectedCallerOccurrenceId,
                callerPluginId: input.pluginId,
                resource: reference,
                ...(context === undefined ? {} : { context }),
                ...(input.resource.timeoutMs === undefined ? {} : { timeoutMs: input.resource.timeoutMs }),
                ...(signal === undefined ? {} : { signal }),
            });
        } catch (error) {
            if (signal?.aborted) return resourceAbortPayload(input.isCurrent);
            if (isPluginError(error)) return errorPayload('unavailable', error.code);
            throw error;
        }
        if (signal?.aborted || input.resource.store && payload?.input === undefined) return resourceAbortPayload(input.isCurrent);
        if (!outcome.supported) {
            const failure = mapMachinePluginUiResourceTransportFailure(outcome.reason);
            return createPluginSurfaceHostApiError(failure.code, [failure.code], undefined,
                { layer: 'transport', phase: 'invocation', retryable: failure.retryable });
        }
        if (!outcome.result.ok) {
            return createPluginSurfaceHostApiError(outcome.result.code, [outcome.result.code]);
        }
        // Admission belongs to the request boundary. The mount/caller signal
        // still drops a late reply when its physical consumer has gone away.
        return {
            contentType: outcome.result.contentType,
            digest: outcome.result.digest,
            bytesBase64: outcome.result.bytesBase64,
        };
        } finally {
            mergedSignal.dispose();
        }
    };
}

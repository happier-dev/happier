import { decodeBase64 } from '@/encryption/base64';
import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import {
    PluginUiArtifactDigestV1Schema,
    PluginUiDisposeHostResourceRequestV1Schema,
    PluginUiResourceSubscriptionRequestV1Schema,
    type PluginUiJsonValueV1,
    type PluginUiResourceSubscriptionEventV1,
    type PluginUiHostApiErrorPayloadV1,
} from '@happier-dev/protocol/plugins/ui';
import { PluginError } from '@happier-dev/plugin-sdk';
import { DATABASE_INSIGHTS_SOURCES_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { DaemonPluginStructuredMessageActionMountedBinding } from '@happier-dev/protocol/plugins/actions/daemonInvocationV1';
import { projectPrivateMountedDatabaseReadInputV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import type { MachinePluginUiSelectedResourceInvocation } from '@/sync/ops/machineContributionRegistryProjection';

import { mergeAbortSignals } from '@/utils/runtime/abortSignals';

import type { PluginUiResourceClient, PluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import { pluginUiResourceReferenceKey } from '@happier-dev/plugin-ui/advanced';
import type { PluginUiResourceSnapshot } from '@happier-dev/plugin-ui/hostApi';
import { PluginUiHostReadReferenceV1Schema, PluginUiReadAuthorityReferenceV1Schema } from '@happier-dev/protocol/plugins/ui/client';

import {
    readExactAccountResourceStore,
    readPluginSurfaceResourceReference,
    readPluginResourceStoreSnapshot,
    createPluginSurfaceResourceSnapshotError,
    type PluginContextualResourceBinding,
    type PluginResourceHostRequest,
} from './pluginSurfaceResourceRead';
import {
    createPluginSurfaceHostApiError,
    createPluginSurfaceHostApiPluginErrorData,
    readPluginSurfaceHostApiFailureMetadata,
    type PluginSurfaceHostApiRequestOptions,
} from './createPluginSurfaceHostApi';
import { createContextualResourceWatchOwner, invalidatedEvent, terminalEvent, type PluginSurfaceResourceWatchTransport } from './daemonResourceWatch';
import { subscribeMachineContributionRegistryProjectionInvalidation } from '@/sync/ops/machineContributionRegistryProjectionRevision';
import { subscribeMachineRpcRecovery } from '@/sync/runtime/orchestration/serverScopedRpc/subscribeMachineRpcRecovery';
export type { PluginSurfaceResourceWatchTransport } from './daemonResourceWatch';

/**
 * The mounted `watchResource` / `disposeHostResource` handlers (§3.6, EU-4b).
 *
 * This module carries invalidation signals, never Resource values. Declared
 * resources keep the existing daemon watch lifecycle; admitted host reads
 * subscribe to the same Account Resource entry as host widgets. Both deliver
 * through the mount's existing subscription sink without a value cache or poll
 * loop for host reads.
 *
 * **Resynchronization** is this module's real responsibility. `open` answers
 * with the digest the daemon currently observes; the handler keeps that as the
 * subscription's last known good, and whenever the daemon-side subscription is
 * replaced — a reconnect after a transport outage, or a daemon that no longer
 * knows the id — it re-opens and publishes an invalidation when the digest
 * moved. An observer therefore converges on last-known-good plus one re-read
 * instead of a silent stale view.
 */

type JsonRecord = Readonly<Record<string, PluginUiJsonValueV1>>;
type PluginSurfaceResourceDigest = Extract<
    PluginUiResourceSubscriptionEventV1,
    { kind: 'invalidated' }
>['digest'];

function readHostResourceWatchDigest(snapshot: PluginUiResourceSnapshot): PluginSurfaceResourceDigest | undefined {
    // Host reads and watches use the admitted value's transport digest. Typed
    // values compute it on demand and leave the store's snapshot digest unset.
    const digest = PluginUiArtifactDigestV1Schema.safeParse(snapshot.value?.digest);
    if (!digest.success || (snapshot.digest !== undefined && snapshot.digest !== digest.data)) return undefined;
    return digest.data;
}

function readJsonRecord(value: PluginUiJsonValueV1 | undefined): JsonRecord | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as JsonRecord
        : null;
}

function errorPayload(
    code: 'unavailable' | 'invalid_payload',
    reason: string,
): PluginUiJsonValueV1 {
    return createPluginSurfaceHostApiError(code, [reason]);
}

function resourceAbortPayload(isCurrent: (() => boolean) | undefined): PluginUiJsonValueV1 {
    return errorPayload(
        'unavailable',
        isCurrent?.() === false ? 'plugin_surface_retired' : 'plugin_resource_aborted',
    );
}

function resourceClientFailure(
    code: string,
    message: string,
    options?: Pick<PluginUiHostApiErrorPayloadV1, 'layer' | 'phase' | 'retryable' | 'details' | 'remediation'>,
): never {
    throw new PluginError(createPluginSurfaceHostApiPluginErrorData(code, [], message, options));
}

/**
 * Bind the canonical daemon watch lifecycle to one host-owned contextual
 * Resource client. The prefix is an ephemeral mount identity only; it is not
 * a resource cache, Session registry, or plugin-visible Activity id.
 */
export function createPluginContextualResourceWatchClient(input: Readonly<{
    pluginId?: string;
    resource: PluginContextualResourceBinding;
    subscriptionIdPrefix: string;
    isCurrent?: () => boolean;
    transport?: Partial<PluginSurfaceResourceWatchTransport>;
    delayMs?: (ms: number, signal: AbortSignal) => Promise<void>;
}>): Readonly<{
    watchResource: NonNullable<PluginUiResourceClient['watchResource']>;
    onWatchRecovery: NonNullable<PluginUiResourceClient['onWatchRecovery']>;
}> {
    const owner = createContextualResourceWatchOwner(input);
    let nextSubscription = 0;
    return Object.freeze({
        onWatchRecovery(listener) {
            const machineId = input.resource.machineId;
            if (machineId === null) return { dispose() {} };
            const scope = { machineId, serverId: input.resource.serverId ?? null };
            const detachRegistry = subscribeMachineContributionRegistryProjectionInvalidation(scope, listener);
            const detachRecovery = subscribeMachineRpcRecovery({
                ...scope, expectedAccountId: input.resource.accountId ?? null,
            }, () => listener());
            return { dispose() { detachRegistry(); detachRecovery(); } };
        },
        async watchResource(resource, listener, options) {
            const host = 'hostResource' in input.resource ? input.resource.hostResource : null;
            if (host && options?.input !== undefined) return resourceClientFailure('plugin_resource_request_invalid', 'Host Resource input is part of its reference');
            const hostReference = host ? PluginUiHostReadReferenceV1Schema.safeParse(resource) : null;
            if (host && (!hostReference?.success
                || pluginUiResourceReferenceKey(hostReference.data, null) !== pluginUiResourceReferenceKey(host, null)))
                return resourceClientFailure('plugin_resource_request_invalid', 'Host Resource reference is not current');
            const reference = host ? { localId: host.hostRead } : input.pluginId ? readPluginSurfaceResourceReference(input.pluginId, resource) : null;
            if (!reference) {
                return resourceClientFailure('plugin_resource_request_invalid', 'Resource reference is invalid');
            }
            if (!host && 'pluginId' in reference && reference.pluginId !== input.pluginId) {
                return resourceClientFailure('plugin_resource_not_found', 'Resource is not declared for this plugin');
            }
            if (typeof listener !== 'function') {
                return resourceClientFailure('plugin_resource_options_invalid', 'Resource watch listener is invalid');
            }
            const signal = options?.signal;
            if (signal?.aborted) {
                return resourceClientFailure('plugin_resource_aborted', 'Resource watch was aborted');
            }
            if (input.isCurrent?.() === false) {
                return resourceClientFailure('plugin_surface_retired', 'Resource surface is retired');
            }
            const subscriptionId = `${input.subscriptionIdPrefix}:${++nextSubscription}`;
            const onAbort = (): void => { owner.retire(subscriptionId); };
            signal?.addEventListener('abort', onAbort, { once: true });
            const opened = await owner.open({
                subscriptionId,
                resourceId: reference.localId,
                ...(options?.input === undefined ? {} : { input: options.input }),
                deliver: event => listener(event.kind === 'pages'
                    ? { ...event, pages: event.pages.map(page => ({ contentType: page.contentType, digest: page.digest,
                        bytes: decodeBase64(page.bytesBase64, 'base64') })) } : event),
                onRefused: code => listener({ kind: 'watch-refused', code }),
                ...(signal === undefined ? {} : { signal }),
            }).catch((error: unknown) => {
                signal?.removeEventListener('abort', onAbort);
                throw error;
            });
            if (!opened.ok) {
                signal?.removeEventListener('abort', onAbort);
                return resourceClientFailure(
                    opened.reason,
                    opened.metadata?.message ?? opened.reason,
                    { ...opened.metadata, retryable: !opened.terminal },
                );
            }
            if (signal?.aborted || input.isCurrent?.() === false) {
                signal?.removeEventListener('abort', onAbort);
                owner.retire(subscriptionId);
                return resourceClientFailure('plugin_resource_aborted', 'Resource watch was aborted');
            }
            let disposed = false;
            const content = opened.initialContent;
            const bytes = content && decodeBase64(content.bytesBase64, 'base64');
            const initialSnapshot = content && bytes && content.digest === `sha256:${computeSha256HexDigest(bytes)}`
                ? { bytes, contentType: content.contentType, digest: content.digest } : undefined;
            return Object.freeze({
                subscriptionId,
                admittedDigest: opened.digest,
                ...(initialSnapshot ? { initialSnapshot } : {}),
                dispose(): void {
                    if (disposed) return;
                    disposed = true;
                    signal?.removeEventListener('abort', onAbort);
                    owner.retire(subscriptionId);
                },
            });
        },
    } satisfies Readonly<{
        watchResource: NonNullable<PluginUiResourceClient['watchResource']>;
        onWatchRecovery: NonNullable<PluginUiResourceClient['onWatchRecovery']>;
    }>);
}

export function createPluginSurfaceResourceWatchHandlers(input: Readonly<{
    pluginId: string;
    callerBinding?: DaemonPluginStructuredMessageActionMountedBinding;
    resource?: PluginContextualResourceBinding;
    hostResourceStore?: PluginUiResourceStore;
    /** Existing selected-member ceiling applies to ordinary Resource watches only. */
    canWatchPluginResources?(): boolean;
    isDaemonAvailable?: () => boolean;
    /** Publishes one event into the mount's existing subscription registry. */
    deliver: (event: PluginUiResourceSubscriptionEventV1) => void;
    isCurrent?: () => boolean;
    /** The bound controller's one mount lifetime; absent for direct unit composition. */
    lifetimeSignal?: AbortSignal;
    transport?: Partial<PluginSurfaceResourceWatchTransport>;
    /** Injected only so the pump's backoff is deterministic in tests. */
    delayMs?: (ms: number, signal: AbortSignal) => Promise<void>;
}>) {
    let resource = input.resource;
    const createOwner = (binding: PluginContextualResourceBinding | undefined) => binding
        ? createContextualResourceWatchOwner({ ...input, resource: binding }) : null;
    let owner = createOwner(resource);
    const hostWatches = new Map<string, () => void>();
    // Watches whose Machine binding was withdrawn: they open again on the next one.
    const interrupted = new Set<string>();
    return Object.freeze({
        updateResource(next: PluginContextualResourceBinding | undefined): void {
            if (next === resource) return;
            for (const subscriptionId of owner?.contentWatchIds() ?? []) interrupted.add(subscriptionId);
            owner?.dispose();
            resource = next;
            owner = createOwner(next);
            if (!owner) return;
            // A restarted Machine brings a new binding. Silence would leave the page reading through a watch that is gone.
            const ended = [...interrupted];
            interrupted.clear();
            for (const subscriptionId of ended) {
                input.deliver(terminalEvent(subscriptionId, 'expired_resource', 'plugin_resource_binding_replaced'));
            }
        },
        watchResource: async (
            request: PluginResourceHostRequest,
            options?: PluginSurfaceHostApiRequestOptions,
        ): Promise<PluginUiJsonValueV1> => {
            const payload = readJsonRecord(request.payload);
            const parsed = payload
                ? PluginUiResourceSubscriptionRequestV1Schema.safeParse(payload)
                : null;
            if (!parsed?.success) {
                return errorPayload('invalid_payload', 'plugin_surface_resource_subscription_payload_invalid');
            }
            const hostReference = PluginUiHostReadReferenceV1Schema.safeParse(parsed.data.resource);
            const readAuthority = PluginUiReadAuthorityReferenceV1Schema.safeParse(parsed.data.resource);
            if ((hostReference.success || readAuthority.success) && parsed.data.input !== undefined) {
                return errorPayload('invalid_payload', 'plugin_resource_request_invalid');
            }
            if (hostReference.success && input.hostResourceStore) {
                const { subscriptionId } = parsed.data;
                hostWatches.get(subscriptionId)?.();
                const merged = mergeAbortSignals([input.lifetimeSignal, options?.signal]);
                const signal = merged.signal;
                if (signal?.aborted || input.isCurrent?.() === false) { merged.dispose(); return resourceAbortPayload(input.isCurrent); }
                const entry = input.hostResourceStore.getEntry(hostReference.data);
                let lastDigest: PluginSurfaceResourceDigest | undefined;
                let established = false;
                let release = () => {};
                const close = () => {
                    release(); merged.dispose(); signal?.removeEventListener('abort', close);
                    if (hostWatches.get(subscriptionId) === close) hostWatches.delete(subscriptionId);
                };
                hostWatches.set(subscriptionId, close);
                release = entry.subscribe(messageSeqs => {
                    if (!established || signal?.aborted || input.isCurrent?.() === false) return;
                    if (messageSeqs && lastDigest !== undefined) {
                        input.deliver({ version: 1, subscriptionId, kind: 'invalidated', digest: lastDigest, messageSeqs: [...messageSeqs] });
                        return;
                    }
                    const snapshot = entry.getSnapshot();
                    if (!snapshot.value && snapshot.error) {
                        input.deliver(terminalEvent(subscriptionId, 'denied', snapshot.error.code ?? 'plugin_resource_unavailable'));
                        close();
                    } else if (snapshot.value) {
                        const digest = readHostResourceWatchDigest(snapshot);
                        if (digest === undefined) {
                            input.deliver(terminalEvent(subscriptionId, 'unavailable', 'plugin_resource_digest_invalid'));
                            close();
                        } else if (digest !== lastDigest) {
                            lastDigest = digest;
                            input.deliver(invalidatedEvent(subscriptionId, digest));
                        }
                    } else if (snapshot.pending === 'idle') {
                        // A parked local entry has released its value. A pending
                        // admission is only checking access to the same entry.
                        lastDigest = undefined;
                    }
                }, true);
                signal?.addEventListener('abort', close, { once: true });
                try {
                    const snapshot = await readPluginResourceStoreSnapshot(entry, signal);
                    if (signal?.aborted || input.isCurrent?.() === false) { close(); return resourceAbortPayload(input.isCurrent); }
                    if (!snapshot.value) { close(); return createPluginSurfaceResourceSnapshotError(snapshot.error); }
                    const digest = readHostResourceWatchDigest(snapshot);
                    if (digest === undefined) { close(); return errorPayload('unavailable', 'plugin_resource_digest_invalid'); }
                    lastDigest = digest;
                    established = true;
                    return { subscriptionId, digest };
                } catch (error) {
                    close();
                    return errorPayload('unavailable', error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
                        ? error.code : 'plugin_resource_unavailable');
                }
            }
            const reference = readAuthority.success ? readAuthority.data.readAuthority.consumer : readPluginSurfaceResourceReference(
                input.pluginId,
                parsed.data.resource as PluginUiJsonValueV1,
            );
            if (!reference) {
                return errorPayload('invalid_payload', 'plugin_surface_resource_subscription_payload_invalid');
            }
            let selectedInvocation: MachinePluginUiSelectedResourceInvocation | undefined;
            let selectedResource: Parameters<NonNullable<PluginSurfaceResourceWatchTransport['follow']>>[1]['resource'] | undefined;
            if (options?.targetedOperation || options?.selectedActionInput) {
                // The mounted SDK/hosted adapter has already retained and matched
                // this pair. Keep it private through the existing signed ingress;
                // the daemon resolves the selected source's declared Resource.
                const operation = options.targetedOperation;
                const selected = options.selectedActionInput;
                const draft = readJsonRecord(parsed.data.input);
                if (!operation || !selected || !input.callerBinding || !draft) {
                    return errorPayload('invalid_payload', 'plugin_surface_targeted_selection_invalid');
                }
                const action = parseQualifiedPluginActionId(DATABASE_INSIGHTS_SOURCES_READ_ACTION_ID_V1)!;
                const originalInput = projectNativeJsonValueForTransport({ action,
                    input: { ...draft, role: operation.role, sourceSelection: selected.selection } });
                const projected = projectPrivateMountedDatabaseReadInputV1(originalInput);
                if (!projected) return errorPayload('invalid_payload', 'plugin_resource_request_invalid');
                selectedResource = { hostRead: 'database.insightSource', input: projected, resource: reference };
                selectedInvocation = { pluginInvocation: { kind: 'mountedPluginSurface', mountedBinding: input.callerBinding },
                    selectedActionInput: { carrier: { operation, result: selected }, input: originalInput } };
            }
            if (!selectedInvocation && reference.pluginId !== input.pluginId) {
                return errorPayload('unavailable', 'plugin_resource_not_found');
            }
            if (input.isCurrent?.() === false) {
                return errorPayload('unavailable', 'plugin_surface_retired');
            }
            const mergedSignal = mergeAbortSignals([input.lifetimeSignal, options?.signal]);
            const signal = mergedSignal.signal;
            try {
                if (signal?.aborted) return resourceAbortPayload(input.isCurrent);
                // One issued watch retains its owner across awaits. A binding
                // update can retire it, never redirect it.
                const admittedOwner = owner;
                if (!admittedOwner || (input.isDaemonAvailable?.() === false && (selectedInvocation || readAuthority.success
                    || (!resource?.usesHomeAdmission && !readExactAccountResourceStore(resource, reference))))) {
                    // The Machine binding may still be arriving. Let the host's readiness owner settle
                    // this pre-open refusal before it can consume the caller's one-time input.
                    return createPluginSurfaceHostApiError('plugin_resource_transport_unavailable',
                        ['plugin_resource_transport_unavailable'], undefined, { connectionPendingEligible: true });
                }
                const subscriptionId = parsed.data.subscriptionId;
                const opened = await admittedOwner.open({
                    subscriptionId,
                    resourceId: reference.localId,
                    // Signed host reads are admitted by the watch owner. Only ordinary Resource
                    // watches use the selected Machine's projected Resource capability.
                    ...(!selectedInvocation && !readAuthority.success && !hostReference.success && input.canWatchPluginResources
                        ? { allowOrdinaryResource: input.canWatchPluginResources() } : {}),
                    ...(selectedResource ? { hostResource: selectedResource, selectedInvocation }
                        : parsed.data.input === undefined ? {} : { input: parsed.data.input }),
                    ...(readAuthority.success ? { readAuthority: readAuthority.data.readAuthority } : {}),
                    deliver: input.deliver,
                    ...(signal === undefined ? {} : { signal }),
                });
                if (signal?.aborted) return resourceAbortPayload(input.isCurrent);
                if (!opened.ok) return createPluginSurfaceHostApiError(opened.reason, [opened.diagnostic ?? opened.reason], opened.metadata?.message,
                    { ...opened.metadata, retryable: !opened.terminal });
                if (input.isCurrent?.() === false) {
                    admittedOwner.retire(subscriptionId);
                    return resourceAbortPayload(input.isCurrent);
                }
                return {
                    subscriptionId,
                    ...(opened.digest === undefined ? {} : { digest: opened.digest }),
                    ...(opened.initialContent === undefined ? {} : { initialContent: opened.initialContent }),
                    ...(opened.initialActionResult === undefined ? {} : { initialActionResult: opened.initialActionResult }),
                };
            } finally {
                // The established watch pumps on its own controller, so this
                // composition is only live while `owner.open` awaits the daemon.
                // Releasing it here keeps one long-lived mount lifetime from
                // accumulating a listener per author subscription.
                mergedSignal.dispose();
            }
        },
        disposeHostResource: async (request: PluginResourceHostRequest): Promise<PluginUiJsonValueV1> => {
            const parsed = PluginUiDisposeHostResourceRequestV1Schema.safeParse(readJsonRecord(request.payload));
            if (!parsed.success) {
                return errorPayload('invalid_payload', 'plugin_surface_resource_subscription_payload_invalid');
            }
            owner?.retire(parsed.data.subscriptionId);
            interrupted.delete(parsed.data.subscriptionId);
            hostWatches.get(parsed.data.subscriptionId)?.();
            // This is a transport-control operation, not an author-visible
            // result. The hosted wire acknowledges it separately.
            return null;
        },
        dispose: () => { owner?.dispose(); for (const close of [...hostWatches.values()]) close(); },
    });
}

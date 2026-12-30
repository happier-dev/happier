import { createPluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PluginUiMachineServiceLogsReadReferenceV1Schema } from '@happier-dev/protocol/daemon/machineServiceLogsResource';
import {
    type PluginUiResourceSubscriptionEventV1,
    type PluginUiSurfaceContextV1,
} from '@happier-dev/protocol/plugins/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createCanonicalPluginReactNativeHostApiAdapter } from '@/components/plugins/reactNative/hostApi';
import { createDeferred } from '@/dev/testkit';
import { createPluginSurfaceContextFixture } from '@/dev/testkit/fixtures/pluginSurfaceContextFixture';

import { createAppPageActionHostApi as createPluginSurfaceActionHostApi } from '@/dev/testkit/harness/appPluginPage';
import type { MachinePluginUiResourceReadResult, machinePluginUiResourceRead } from '@/sync/ops/machineContributionRegistryProjection';

import {
    createPluginContextualResourceReadClient,
    createPluginSurfaceResourceReadHandler,
    type PluginSurfaceResourceReadTransport,
} from './pluginSurfaceResourceRead';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { createPluginContextualResourceWatchClient, type PluginSurfaceResourceWatchTransport } from './pluginSurfaceResourceWatch';

const rpc = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(rpc.request);
});
afterEach(() => { rpc.request.mockReset(); });

const surfaceContext: PluginUiSurfaceContextV1 = {
    pluginId: 'acme.preview',
    contributionId: 'native-preview',
    surfaceId: 'surface_1',
    sessionId: 'session-1',
    placement: 'sessionPane',
    platform: 'ios',
    channel: 'internal',
    resourceScope: [],
    diagnostics: [],
};

const canonicalSurface = createPluginSurfaceContextFixture({
    mount: {
        kind: 'destination',
        destination: { pluginId: 'acme.preview', localId: 'native-preview' },
        container: 'rightPane',
    },
    target: { kind: 'session', sessionId: 'session-1' },
});

const DIGEST: Extract<PluginUiResourceSubscriptionEventV1, { kind: 'invalidated' }>['digest'] =
    `sha256:${'a'.repeat(64)}`;

/**
 * Composed: the public SDK host API a generated RN surface holds, over the real
 * canonical adapter, over the real mounted host-API composition. Only the daemon
 * machine RPC — a genuine process boundary — is substituted, and it answers with
 * the exact `DaemonPluginUiResourceReadResponse` shape the daemon parses.
 */
function createMountedHostApi(read?: PluginSurfaceResourceReadTransport, lifetime?: Readonly<{
    isCurrent: () => boolean;
    signal: AbortSignal;
}>) {
    const host = createPluginSurfaceActionHostApi({
        surfaceContext,
        resourceInvalidation: { deliver: () => {} },
        ...(lifetime ? { isCurrent: lifetime.isCurrent, resourceLifetimeSignal: lifetime.signal } : {}),
        resource: {
            machineId: 'machine-1',
            serverId: null,
            expectedCallerOccurrenceId: 'occurrence-7',
            ...(read ? { read } : {}),
        },
    });
    return {
        host,
        adapter: createCanonicalPluginReactNativeHostApiAdapter({
            surface: canonicalSurface,
            requestSurface: surfaceContext,
            handleRequest: host.handleRequest,
            installedMethods: host.installedMethods,
        }),
    };
}

describe('mounted plugin surface resource snapshot read (§3.6)', () => {
    it.each([true, false])('carries closed Resource failure metadata through the mounted host (request supplied: %s)', async (withRequestId) => {
        const failureCause = { phase: 'telemetry.capture', errorClass: 'TypeError',
            errorCode: 'permission_denied', httpStatus: 403 } satisfies ActionFailureCauseV1;
        const store = createPluginUiResourceStore({ client: {
            readResource: async () => { throw new PluginError({ code: 'permission_denied', message: 'Capture refused',
                retryable: false, failureCause, effectAttempted: false,
                details: { ...(withRequestId ? { requestId: 'capture-request' } : {}), privateDetail: 'not public' } }); },
        } });
        const host = createPluginSurfaceActionHostApi({ surfaceContext, resource: {
            machineId: null, expectedCallerOccurrenceId: 'occurrence-7', store,
        } });
        let transportRequestId: string | undefined;
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface: canonicalSurface,
            requestSurface: surfaceContext, handleRequest: (request, options) => {
                transportRequestId = request.requestId;
                return host.handleRequest(request, options);
            }, installedMethods: host.installedMethods });
        try {
            const error = await adapter.api.readResource('review-summary').catch((failure: unknown) => failure);
            expect(error).toBeInstanceOf(PluginError);
            expect((error as PluginError).data).toEqual({ name: 'PluginError', code: 'permission_denied',
                message: 'Capture refused', retryable: false, failureCause, effectAttempted: false,
                details: { effectAttempted: false, requestId: withRequestId ? 'capture-request' : transportRequestId },
            });
            expect(transportRequestId).toBeTypeOf('string');
            expect(transportRequestId).not.toBe('capture-request');
            expect(store.getEntry({ pluginId: 'acme.preview', localId: 'review-summary' }).getSnapshot().error?.requestId)
                .toBe(withRequestId ? 'capture-request' : undefined);
        } finally { adapter.dispose(); store.dispose(); }
    });

    it('finishes an admitted read after authority withdrawal and rejects the next admission', async () => {
        let current = true;
        const lifetime = new AbortController();
        let release!: () => void;
        let transportSignal: AbortSignal | undefined;
        const pending = new Promise<void>(resolve => { release = resolve; });
        const { adapter } = createMountedHostApi(async (_machine, options) => {
            transportSignal = options.signal;
            await pending;
            return { supported: true, result: { ok: true, resource: options.resource, kind: 'config',
                contentType: 'application/json', digest: DIGEST, bytesBase64: 'e30=' } };
        }, { isCurrent: () => current, signal: lifetime.signal });
        try {
            const read = adapter.api.readResource('review-summary');
            await vi.waitFor(() => expect(transportSignal).toBeDefined());
            current = false;
            release();
            await expect(read).resolves.toMatchObject({ digest: DIGEST });
            await expect(adapter.api.readResource('review-summary')).rejects.toMatchObject({ code: 'stale_surface' });
        } finally { adapter.dispose(); lifetime.abort(); }
    });

    it.each(['caller', 'mount'] as const)('drops an admitted read after %s cancellation', async (cancel) => {
        const lifetime = new AbortController();
        const caller = new AbortController();
        let release!: () => void;
        let transportSignal: AbortSignal | undefined;
        const pending = new Promise<void>(resolve => { release = resolve; });
        const { adapter } = createMountedHostApi(async (_machine, options) => {
            transportSignal = options.signal;
            await pending;
            return { supported: true, result: { ok: true, resource: options.resource, kind: 'config',
                contentType: 'application/json', digest: DIGEST, bytesBase64: 'e30=' } };
        }, { isCurrent: () => true, signal: lifetime.signal });
        try {
            const read = adapter.api.readResource('review-summary', { signal: caller.signal });
            const rejected = expect(read).rejects.toMatchObject({ code: 'unavailable',
                diagnostics: [{ code: cancel === 'caller' ? 'aborted' : 'plugin_resource_aborted', severity: 'error' }] });
            await vi.waitFor(() => expect(transportSignal).toBeDefined());
            (cancel === 'caller' ? caller : lifetime).abort();
            expect(transportSignal!.aborted).toBe(true);
            release();
            await rejected;
        } finally { adapter.dispose(); lifetime.abort(); }
    });

    it('uses the canonical host identity for equivalent closed log references in reads and watches', async () => {
        const resource = PluginUiMachineServiceLogsReadReferenceV1Schema.parse({
            hostRead: 'machines.services.logs',
            input: { serviceId: 'worker', machineId: 'machine', serverId: 'home' },
            expectedGeneration: 'generation',
            sourceRevision: 'source',
        });
        const equivalent = { ...resource, input: { serverId: 'home', machineId: 'machine', serviceId: 'worker' } };
        const admittedReferences: unknown[] = [];
        const readTransport: typeof machinePluginUiResourceRead = async (_machine, options) => {
            admittedReferences.push(options.resource);
            return { supported: true, result: { ok: true, resource, contentType: 'application/json', digest: DIGEST,
                bytesBase64: Buffer.from(JSON.stringify({ kind: 'unavailable', reason: 'unsupported' })).toString('base64') } };
        };
        const binding = { machineId: 'machine', serverId: 'home', accountId: 'original-account',
            hostResource: resource, read: readTransport };
        const read = createPluginContextualResourceReadClient({ resource: binding });
        await expect(read.readResource(equivalent)).resolves.toMatchObject({ digest: DIGEST });

        // Native log watches stream through the original Account's Action.
        // Model the continuation boundary while keeping the real watch owner.
        const follow = vi.fn<NonNullable<PluginSurfaceResourceWatchTransport['follow']>>(async (_machine, options) => {
            admittedReferences.push(options.resource);
            options.onOpen(DIGEST);
            return createDeferred<never>(options.signal).promise.catch(() => ({ supported: false, reason: 'aborted' } as const));
        });
        const watch = createPluginContextualResourceWatchClient({
            resource: binding, subscriptionIdPrefix: 'host-key', transport: { follow },
        });
        const listener = vi.fn();
        const subscription = await watch.watchResource(equivalent, listener);
        try {
            expect(follow).toHaveBeenCalledWith('machine', expect.objectContaining({
                serverId: 'home', accountId: 'original-account',
            }));
            const [, continuation] = follow.mock.calls[0]!;
            expect(subscription.admittedDigest).toBe(DIGEST);
            const event = { version: 1, subscriptionId: continuation.subscriptionId,
                kind: 'invalidated', digest: `sha256:${'b'.repeat(64)}` } as const;
            continuation.onEvent(event);
            expect(listener).toHaveBeenCalledWith(event);

            const changed = { ...equivalent, sourceRevision: 'different-source' };
            await expect(read.readResource(changed)).rejects.toMatchObject({ code: 'plugin_resource_request_invalid' });
            await expect(watch.watchResource(changed, listener)).rejects.toMatchObject({ code: 'plugin_resource_request_invalid' });
            expect(admittedReferences).toEqual([resource, resource]);
            subscription.dispose();
            expect(continuation.signal.aborted).toBe(true);
        } finally {
            subscription.dispose();
        }
    });

    it('combines mount and caller cancellation when AbortSignal.any is unavailable', () => {
        const lifetime = new AbortController();
        const caller = new AbortController();
        const anyDescriptor = Object.getOwnPropertyDescriptor(AbortSignal, 'any');
        Object.defineProperty(AbortSignal, 'any', {
            configurable: true,
            value: undefined,
        });

        try {
            const signal = mergeAbortSignals([lifetime.signal, caller.signal]).signal;
            caller.abort();
            expect(signal?.aborted).toBe(true);
        } finally {
            if (anyDescriptor) Object.defineProperty(AbortSignal, 'any', anyDescriptor);
            else Reflect.deleteProperty(AbortSignal, 'any');
        }
    });

    it('binds an exact Session context without manufacturing a Surface envelope', async () => {
        const requests: unknown[] = [];
        const client = createPluginContextualResourceReadClient({
            pluginId: 'acme.preview',
            resource: {
                machineId: 'machine-1',
                serverId: null,
                expectedCallerOccurrenceId: 'occurrence-7',
                context: { kind: 'session', sessionId: 'session-a' },
                read: async (machineId, options) => {
                    requests.push({ machineId, ...options });
                    return {
                        supported: true,
                        result: {
                            ok: true,
                            resource: options.resource,
                            kind: 'config',
                            contentType: 'application/json',
                            digest: DIGEST,
                            bytesBase64: Buffer.from('{"session":"session-a"}').toString('base64'),
                        },
                    } satisfies MachinePluginUiResourceReadResult;
                },
            },
        });

        await expect(client.readResource('review-summary')).resolves.toMatchObject({
            contentType: 'application/json',
            digest: DIGEST,
            bytes: new Uint8Array(Buffer.from('{"session":"session-a"}')),
        });
        expect(requests).toEqual([expect.objectContaining({
            machineId: 'machine-1',
            callerPluginId: 'acme.preview',
            expectedCallerOccurrenceId: 'occurrence-7',
            resource: { pluginId: 'acme.preview', localId: 'review-summary' },
            context: { kind: 'session', sessionId: 'session-a' },
        })]);
    });

    it('reads a packaged resource through the daemon snapshot authority', async () => {
        const requests: unknown[] = [];
        const { host, adapter } = createMountedHostApi(async (machineId, options) => {
            requests.push({ machineId, ...options });
            return {
                supported: true,
                result: {
                    ok: true,
                    resource: options.resource,
                    kind: 'asset',
                    contentType: 'application/json',
                    digest: DIGEST,
                    bytesBase64: Buffer.from('{"status":"ready"}').toString('base64'),
                },
            } satisfies MachinePluginUiResourceReadResult;
        });

        expect(host.installedMethods).toContain('readResource');
        await expect(adapter.api.readResource('review-summary')).resolves.toMatchObject({
            contentType: 'application/json',
            digest: DIGEST,
        });
        // The caller plugin is host-stamped from the mounted surface, and a bare
        // local id binds to it.
        expect(requests).toEqual([expect.objectContaining({
            machineId: 'machine-1',
            callerPluginId: 'acme.preview',
            expectedCallerOccurrenceId: 'occurrence-7',
            resource: { pluginId: 'acme.preview', localId: 'review-summary' },
        })]);
        // Destination Resources retain their existing non-contextual daemon
        // contract; only a host-produced targeted context may add this field.
        expect(requests[0]).not.toHaveProperty('context');
    });

    it('rejects an unavailable resource as a typed public error, never as a value', async () => {
        const { adapter } = createMountedHostApi(async () => ({
            supported: true,
            result: { ok: false, code: 'plugin_resource_not_found', reason: 'not_found' },
        } satisfies MachinePluginUiResourceReadResult));

        await expect(adapter.api.readResource('missing')).rejects.toMatchObject({
            code: 'plugin_resource_not_found',
            diagnostics: [{ code: 'plugin_resource_not_found', severity: 'error' }],
        });
    });

    it('keeps the database refusal and last value through a selected Resource refresh, reopen, and retry', async () => {
        const resource = { pluginId: surfaceContext.pluginId, localId: 'view-detail' };
        const input = { artifactId: 'saved-view' };
        const host = createPluginSurfaceActionHostApi({ surfaceContext, resource: {
            machineId: 'machine-1', expectedCallerOccurrenceId: 'occurrence-7',
            context: { kind: 'surface', mountInstanceKey: 'saved-view-mount', launchInput: null },
        } });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface: canonicalSurface,
            requestSurface: surfaceContext, handleRequest: host.handleRequest, installedMethods: host.installedMethods });
        const open = () => createPluginUiResourceStore({ client: {
            readResource: (reference, options) => adapter.api.readResource(reference, { ...options, input }),
        } });
        const answer = (value: number, digest = DIGEST) => ({
            ok: true, resource, kind: 'config', contentType: 'application/json', digest,
            bytesBase64: Buffer.from(JSON.stringify(value)).toString('base64'),
        });
        const outage = { ok: false, code: 'database_target_unavailable', reason: 'unavailable' };
        const warm = open();
        const cold = open();
        try {
            const entry = warm.getEntry(resource);
            rpc.request.mockResolvedValue(answer(7391));
            const before = await entry.refresh();
            expect(before).toMatchObject({ freshness: 'fresh', value: { digest: DIGEST } });
            expect(rpc.request).toHaveBeenLastCalledWith(expect.objectContaining({
                payload: expect.objectContaining({ resource, context: expect.objectContaining({ launchInput: input }) }),
            }));

            rpc.request.mockResolvedValue(outage);
            const during = await entry.refresh({ fresh: true });
            expect.soft(during).toMatchObject({ freshness: 'stale', error: { code: outage.code } });
            expect(during.value).toBe(before.value);
            const coldEntry = cold.getEntry(resource);
            const coldFailure = await coldEntry.refresh();
            expect.soft(coldFailure.error?.code).toBe(outage.code);
            expect(coldFailure.value).toBeUndefined();

            const recoveredDigest = `sha256:${'b'.repeat(64)}` as const;
            rpc.request.mockResolvedValue(answer(9243, recoveredDigest));
            for (const opened of [entry, coldEntry]) {
                const recovered = await opened.refresh({ fresh: true });
                expect(recovered).toMatchObject({ freshness: 'fresh', value: { digest: recoveredDigest } });
                expect(recovered.error).toBeUndefined();
            }
        } finally {
            warm.dispose();
            cold.dispose();
            adapter.dispose();
        }
    });

    it('preserves a real timeout producer through contextual and mounted Resource read/watch errors', async () => {
        // Only the RPC boundary refuses. Real request parsing, transport-code
        // classification, read/watch owners and the physical SDK facade run.
        rpc.request.mockRejectedValue(Object.assign(new Error('RPC timed out'), { code: 'MACHINE_RPC_TIMEOUT' }));
        const contextual = createPluginContextualResourceReadClient({
            pluginId: 'acme.preview',
            resource: {
                machineId: 'machine-1',
                serverId: null,
                expectedCallerOccurrenceId: 'occurrence-7',
            },
        });
        const { adapter } = createMountedHostApi();
        const watch = createPluginContextualResourceWatchClient({ pluginId: 'acme.preview',
            resource: { machineId: 'machine-1', serverId: null, expectedCallerOccurrenceId: 'occurrence-7' },
            subscriptionIdPrefix: 'resource-reason' });
        const failure = { code: 'plugin_resource_transport_timeout', retryable: true,
            details: { layer: 'transport', phase: 'invocation' } };

        await expect.soft(contextual.readResource('review-summary')).rejects.toMatchObject(failure);
        await expect.soft(adapter.api.readResource('review-summary')).rejects.toMatchObject(failure);
        await expect.soft(watch.watchResource('review-summary', () => {})).rejects.toMatchObject(failure);
        await expect.soft(adapter.api.watchResource('review-summary', () => {})).rejects.toMatchObject(failure);
        adapter.dispose();
    });

    it('rejects a cross-plugin reference and admits the owning plugin (positive control)', async () => {
        const seen: unknown[] = [];
        const { adapter } = createMountedHostApi(async (_machineId, options) => {
            seen.push(options.resource);
            return {
                supported: true,
                result: {
                    ok: true,
                    resource: options.resource,
                    kind: 'asset',
                    contentType: 'text/plain',
                    digest: DIGEST,
                    bytesBase64: Buffer.from('ok').toString('base64'),
                },
            } satisfies MachinePluginUiResourceReadResult;
        });

        await expect(adapter.api.readResource({ pluginId: 'other.plugin', localId: 'review-summary' }))
            .rejects.toMatchObject({ code: 'unavailable' });
        // The rejection is not "resources are broken": the owning plugin's own
        // structured reference still reads.
        await expect(adapter.api.readResource({ pluginId: 'acme.preview', localId: 'review-summary' }))
            .resolves.toMatchObject({ digest: DIGEST });
        expect(seen).toEqual([{ pluginId: 'acme.preview', localId: 'review-summary' }]);
    });

    it('does not install readResource when the mount cannot address a daemon generation', () => {
        const host = createPluginSurfaceActionHostApi({
            surfaceContext,
        });
        expect(host.installedMethods).not.toContain('readResource');
    });
});


it('binds selected Resource reads to the mounted surface without replacing host authority', async () => {
    const seen: unknown[] = [];
    let defaultReads = 0;
    const store = createPluginUiResourceStore({ pluginId: 'acme.preview', client: { async readResource() {
        defaultReads++;
        return { contentType: 'application/json', digest: DIGEST, bytes: new TextEncoder().encode('{}') };
    } } });
    const host = createPluginSurfaceActionHostApi({ surfaceContext,
        resourceInvalidation: { deliver: () => {} },
        resource: { machineId: 'machine-1', expectedCallerOccurrenceId: 'occurrence-7', store,
            context: { kind: 'surface', mountInstanceKey: 'rail-mount', launchInput: { scope: 'rail' },
                target: { kind: 'session', sessionId: 'session-1' } },
            read: async (_machine, options) => {
                seen.push(options);
                return { supported: true, result: { ok: true, resource: options.resource, kind: 'config',
                    contentType: 'application/json', digest: DIGEST, bytesBase64: 'e30=' } };
            } },
    });
    const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface: canonicalSurface,
        requestSurface: surfaceContext, handleRequest: host.handleRequest, installedMethods: host.installedMethods });
    try {
        for (const selected of ['first', 'second']) {
            const input = { operation: 'describe', target: { selected } };
            await adapter.api.readResource('connection', { input });
            expect(seen.at(-1)).toMatchObject({ expectedCallerOccurrenceId: 'occurrence-7',
                callerPluginId: 'acme.preview', context: { kind: 'surface', mountInstanceKey: 'rail-mount',
                    target: { kind: 'session', sessionId: 'session-1' }, launchInput: input } });
        }
        expect(defaultReads).toBe(0);
    } finally { adapter.dispose(); store.dispose(); }
});

it.each([
    ['runtime', 'pages'],
    ['build', undefined],
] as const)('sets delivery for deployments.logs (%s) contextual reads to %s', (kind, expectedDelivery) => {
    const client = createPluginContextualResourceReadClient({
        resource: {
            machineId: 'machine-1',
            serverId: 'server-1',
            hostResource: {
                hostRead: 'deployments.logs',
                sourceRevision: 'rev-1',
                input: kind === 'build'
                    ? { serverId: 'server-1', machineId: 'machine-1', installationId: 'inst-1', environmentId: 'env-1', deploymentId: 'dep-1', targetLinkId: 'target-1', kind: 'build', ref: 'build', tail: true }
                    : { serverId: 'server-1', machineId: 'machine-1', installationId: 'inst-1', environmentId: 'env-1', deploymentId: 'dep-1', targetLinkId: 'target-1', kind: 'runtime' },
            },
        },
    });
    expect(client.delivery).toBe(expectedDelivery);
});

it('answers a one-time host read with what finished while nobody was watching', async () => {
    const resource = { hostRead: 'workflow.run.invocations.list', input: { runId: '1283b2cc-47fb-4324-b19a-3053514b5001', includeContent: true } } as const;
    let version = 1;
    let offline = false;
    let abandoned = 0;
    const store = createPluginUiResourceStore({ client: {
        async readResource(_resource, options) {
            const body = String(version);
            await new Promise(resolve => setTimeout(resolve, 10));
            if (options?.signal?.aborted) abandoned += 1;
            if (offline) throw Object.assign(new Error('offline'), { code: 'plugin_resource_transport_unavailable' });
            return { contentType: 'text/plain', digest: `sha256:${body.repeat(64)}` as const, bytes: new TextEncoder().encode(body) };
        },
        async watchResource() { return { dispose() {} }; },
    } });
    const open = async () => {
        const answer = await createPluginSurfaceResourceReadHandler({ pluginId: 'acme.preview', hostResourceStore: store })(
            { requestId: 'read', method: 'readResource', payload: { resource } });
        const { bytesBase64 } = answer as { bytesBase64: string };
        return atob(bytesBase64);
    };
    try {
        const entry = store.getEntry(resource);
        const leave = entry.subscribe(() => {}, true);
        await vi.waitFor(() => expect(entry.getSnapshot()).toMatchObject({ pending: 'idle', value: expect.anything() }));
        leave();

        version = 2;
        expect([await open(), await open()]).toEqual(['2', '2']);
        expect(abandoned).toBe(0);

        // Without a connection the kept version is still better than nothing.
        offline = true;
        await expect(open()).resolves.toBe('2');
    } finally { store.dispose(); }
});

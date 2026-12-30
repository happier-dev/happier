import dns from 'node:dns';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createPluginTestkit, createTestResourceInvocationContext } from '@happier-dev/plugin-sdk/testing';
import type { PluginDynamicResourceRuntime } from '@happier-dev/plugin-sdk/resources';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import { DaemonPluginStructuredMessageActionExecuteResponseSchema, PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { readPluginActionError } from '@happier-dev/protocol/plugins/actions/invocation';
import { contributedActionFailureResult } from '../../../../../cli/src/plugins/runtime/invocation/actions/contributedActionFailure';
import { plugin as databasePlugin } from '../../../../../../packages/plugins/database-workbench/src/manifest';
import { createMemoryDaemonStorageFixture } from '../../../../../../packages/plugins/database-workbench/src/daemonStorage.testkit';
import { createHostWorkbenchClient } from '../../../../../../packages/plugins/database-workbench/src/ui/surface/hostClient';
import type { PluginResourceContextV1 } from '@happier-dev/protocol/plugins/contributions/v2';
import {
    type PluginUiResourceSubscriptionEventV1,
    type PluginUiSurfaceContextV1,
} from '@happier-dev/protocol/plugins/ui';
import type { ResourceContent, ResourceSubscriptionEvent } from '@happier-dev/plugin-sdk/ui';
import { createDeferred } from '@/dev/testkit';
import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import {
    clearPluginAccountAvailabilityProjection,
    readPluginAccountAvailability,
    replacePluginAccountAvailabilityProjection,
} from '@/sync/domains/plugins/availability/projection';
import { storage } from '@/sync/domains/state/storageStore';
import { createElement } from 'react';
import renderer, { act } from 'react-test-renderer';
import { useLivePluginResource, type PluginUiResourceSnapshot } from '@happier-dev/plugin-ui/hostApi';
import { createPluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import { PluginHostApiProviderInternal } from '../../../../../../packages/plugin-ui/src/hostApi/context';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createCanonicalPluginReactNativeHostApiAdapter } from '@/components/plugins/reactNative/hostApi';
import { createPluginSurfaceContextFixture } from '@/dev/testkit/fixtures/pluginSurfaceContextFixture';
import type {
    MachinePluginUiResourceWatchNextResult,
    MachinePluginUiResourceWatchOpenResult,
} from '@/sync/ops/machineContributionRegistryProjection';

import {
    createPluginContextualResourceWatchClient,
    createPluginSurfaceResourceWatchHandlers,
    type PluginSurfaceResourceWatchTransport,
} from './pluginSurfaceResourceWatch';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import type { UsageQueryBatchResult } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { createUsageQueryResourceContent } from '@/sync/api/account/usageQueryResourceEncoding';
import { createPluginSurfaceResourceReadHandler } from './pluginSurfaceResourceRead';
import { createBoundPluginSurfaceController } from './boundPluginSurfaceController';
import { DATABASE_DESCRIBE_ACTION_ID_V1, DATABASE_PLUGIN_ID_V1, TELEMETRY_EVENTS_TREND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { DATABASE_CONNECTION_RESOURCE_ID_V1 } from '@happier-dev/protocol/databases/databaseResourceIdentityV1';

// The real watch owner remains beneath this genuine daemon RPC boundary.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: async () => { throw new Error('Unexpected daemon RPC in an injected watch transport test'); },
}));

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

type ResourceDigest = Extract<PluginUiResourceSubscriptionEventV1, { kind: 'invalidated' }>['digest'];

const DIGEST_A: ResourceDigest = `sha256:${'a'.repeat(64)}`;
const DIGEST_B: ResourceDigest = `sha256:${'b'.repeat(64)}`;
const CURRENT_ACCOUNT_LIFETIME = Object.freeze({
    scope: { serverId: 'server-1', accountId: 'account-a' },
    isCurrent: () => true,
    onRetire: () => Object.freeze({ dispose: () => {} }),
});
const TARGETED_RESOURCE_CONTEXT: PluginResourceContextV1 = Object.freeze({
    kind: 'surface',
    mountInstanceKey: 'targeted-surface:v1:review:mount-a',
    launchInput: { reviewId: 'review-a' },
});

it('holds one admitted connection stream across an idle minute and cancels it on disposal', async () => {
    vi.useFakeTimers();
    const starts: string[] = [];
    let pushed: Parameters<NonNullable<PluginSurfaceResourceWatchTransport['follow']>>[1] | undefined;
    const store = createPluginUiResourceStore({ pluginId: DATABASE_PLUGIN_ID_V1, client: { async readResource() {
        throw new Error('Expected the selected connection');
    } } });
    const launchInput = { operation: 'describe', target: { kind: 'managed_deployment',
        environment: { serverId: 'home', projectSourceId: 'source', environmentId: 'environment' },
        targetLinkId: 'selected-link', contribution: { pluginId: 'happier.neon', contributionId: 'database' },
        platformProjectId: 'project', branchId: 'branch', database: 'selected' } };
    const transport: PluginSurfaceResourceWatchTransport = {
        async open(_machine, request) {
            starts.push('open');
            return { supported: true, result: { ok: true, subscriptionId: request.subscriptionId, digest: DIGEST_A } };
        },
        async next(_machine, request) {
            starts.push('next');
            return new Promise(resolve => {
                const timer = setTimeout(() => resolve({ supported: true, result: { ok: true, status: 'idle' } }), 25_000);
                request.signal?.addEventListener('abort', () => {
                    clearTimeout(timer);
                    resolve({ supported: false, reason: 'aborted' });
                }, { once: true });
            });
        },
        async close() { starts.push('close'); },
        async follow(_machine, request) {
            starts.push('follow');
            pushed = request;
            request.onOpen(DIGEST_A);
            return new Promise(resolve => {
                request.signal.addEventListener('abort', () => resolve({ supported: false, reason: 'aborted' }), { once: true });
            });
        },
    };
    const client = createPluginContextualResourceWatchClient({ pluginId: DATABASE_PLUGIN_ID_V1,
        resource: { machineId: 'machine', serverId: 'home', expectedCallerOccurrenceId: 'occurrence', store,
            context: { kind: 'surface', mountInstanceKey: 'selected-surface', launchInput: { scope: 'rail' } } },
        subscriptionIdPrefix: 'connection', transport });
    const onChange = vi.fn();
    try {
        const subscription = await client.watchResource(DATABASE_CONNECTION_RESOURCE_ID_V1, onChange, { input: launchInput });
        try {
            const opened = starts.length;
            await vi.advanceTimersByTimeAsync(65_000);
            expect(starts.slice(opened)).toEqual([]);
            expect(starts).toEqual(['follow']);
            expect(pushed).toMatchObject({ resource: { hostRead: 'database.connection',
                input: { input: launchInput }, binding: { callerPluginId: DATABASE_PLUGIN_ID_V1,
                    expectedCallerOccurrenceId: 'occurrence', context: { kind: 'surface', mountInstanceKey: 'selected-surface', launchInput } } } });
            pushed!.onEvent({ version: 1, subscriptionId: pushed!.subscriptionId, kind: 'invalidated', digest: DIGEST_B });
            expect(onChange).toHaveBeenCalledOnce();
        } finally { subscription.dispose(); }
        expect(pushed?.signal.aborted).toBe(true);
        expect(starts).toEqual(['follow']);
    } finally { store.dispose(); vi.useRealTimers(); }
});

it('admits the signed Connect once watch when the mounted surface lacks aggregate Resource capability', async () => {
    const target = { kind: 'connection', ownerAccountId: 'account-a', connectionId: 'once:fixture' };
    const input = { operation: 'describe', target };
    const context: PluginResourceContextV1 = { kind: 'surface', mountInstanceKey: 'workbench', launchInput: {} };
    const pending = new TextEncoder().encode(JSON.stringify({ oneTimeConnectionPending: true }));
    const baseline = { contentType: 'application/json', digest: `sha256:${computeSha256HexDigest(pending)}` as const,
        bytesBase64: encodeBase64(pending) };
    const transport: PluginSurfaceResourceWatchTransport = {
        open: async () => { throw new Error('Expected the signed database Resource transport'); },
        next: async () => { throw new Error('The signed watch pushes its events'); },
        close: async () => {},
        async follow(_machine, request) {
            expect(request.resource).toMatchObject({ hostRead: 'database.connection',
                input: { input }, binding: { expectedCallerOccurrenceId: 'database-occurrence' } });
            request.onEvent({ version: 1, subscriptionId: request.subscriptionId, kind: 'pages', pages: [baseline] });
            request.onOpen(baseline.digest);
            return new Promise(resolve => {
                request.signal.addEventListener('abort', () => resolve({ supported: false, reason: 'aborted' }), { once: true });
            });
        },
    };
    const surface = createPluginSurfaceContextFixture({ mount: { kind: 'destination', container: 'appPage',
        destination: { pluginId: DATABASE_PLUGIN_ID_V1, localId: 'database-workbench' } }, target: { kind: 'app' } });
    const mounted = createBoundPluginSurfaceController({
        facts: { ...surfaceContext, pluginId: DATABASE_PLUGIN_ID_V1, contributionId: 'database-workbench', sessionId: undefined, placement: 'appSurface',
            machineId: 'machine-1', occurrenceId: 'database-occurrence', serverId: 'server-1',
            accountLifetime: CURRENT_ACCOUNT_LIFETIME, interactionEnabled: true, daemonInteractionEnabled: true,
            resourceContext: context, resourceCapability: { readable: false, dynamic: false } },
        binding: { watchResource: transport },
    });
    const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface, requestSurface: mounted.surfaceContext,
        handleRequest: mounted.hostApi.handleRequest, installedMethods: mounted.hostApi.installedMethods });
    try {
        expect(mounted.canInteractWithDaemon()).toBe(true);
        const subscription = await adapter.api.watchResource(DATABASE_CONNECTION_RESOURCE_ID_V1, () => {}, { input });
        try {
            expect(subscription.initialSnapshot?.bytes).toEqual(pending);
        } finally {
            subscription.dispose();
        }
        await expect(adapter.api.watchResource('ordinary-resource', () => {}, { input }))
            .rejects.toMatchObject({ diagnostics: expect.arrayContaining([expect.objectContaining({
                code: 'plugin_resource_transport_unavailable',
            })]) });
    } finally { adapter.dispose(); mounted.dispose(); }
});

it.each([
    { scenario: 'stopped database', admission: 'ready', nativeCode: 'ECONNREFUSED', errorCode: 'database_target_unavailable' },
    { scenario: 'stopped database while the Machine placement is settling', admission: 'settling', nativeCode: 'ECONNREFUSED', errorCode: 'database_target_unavailable' },
    { scenario: 'unknown host while its online Machine binding is arriving', admission: 'projecting', nativeCode: 'ENOTFOUND', errorCode: 'database_target_unavailable' },
    { scenario: 'temporary DNS failure after a pending lookup', admission: 'ready', nativeCode: 'EAI_AGAIN', errorCode: 'database_target_unavailable' },
    { scenario: 'wrong database password', admission: 'ready', nativeCode: '28P01', errorCode: 'database_connection_refused' },
    { scenario: 'unreachable Machine', admission: 'offline', nativeCode: null, errorCode: 'plugin_resource_transport_unavailable' },
] as const)('carries the Connect once refusal for $scenario', async ({ admission, nativeCode, errorCode }) => {
    const canary = 'private-connect-once';
    const dnsFailure = nativeCode === 'ENOTFOUND' || nativeCode === 'EAI_AGAIN' ? nativeCode : null;
    const dnsHost = 'private-connect-once.invalid';
    const lookupStarted = createDeferred<() => void>();
    if (dnsFailure) {
        type LookupCallback = Parameters<typeof dns.lookup>[1];
        const lookup = dns.lookup;
        const spy = vi.spyOn(dns, 'lookup').mockImplementation(function (
            hostname, options: dns.LookupOptions | number | LookupCallback, callback?: LookupCallback,
        ) {
            if (hostname !== dnsHost) return Reflect.apply(lookup, dns, arguments);
            const complete = typeof options === 'function' ? options : callback;
            if (!complete) throw new TypeError('Expected a DNS lookup callback');
            // Park the real pg socket at its OS resolver boundary until the
            // test delivers the native lookup failure.
            const failure = Object.assign(new Error(`getaddrinfo ${dnsFailure} ${hostname}`), {
                code: dnsFailure, syscall: 'getaddrinfo', hostname,
            });
            lookupStarted.resolve(() => complete(failure, '', 0));
        });
        onTestFinished(() => { spy.mockRestore(); });
    }
    // The real pg driver either reads an ErrorResponse or connects to a closed port.
    const body = Buffer.from(`SFATAL\0C28P01\0Mrejected ${canary}\0\0`);
    const packet = Buffer.alloc(body.length + 5);
    packet[0] = 0x45;
    packet.writeInt32BE(body.length + 4, 1);
    body.copy(packet, 5);
    const server = createServer(socket => socket.once('data', () => socket.end(packet)));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
    if (nativeCode !== '28P01') {
        server.close();
        await once(server, 'close');
    }
    const { scope } = CURRENT_ACCOUNT_LIFETIME;
    const chosenMachine = { machineId: 'machine-1', installationId: 'installation-1' };
    const placement = { ...scope, ...chosenMachine };
    const { id, version, displayName } = databasePlugin.manifest;
    onTestFinished(installBundledPluginUiDeclarationsForTests([{
        pluginId: id, pluginVersion: version, displayName: resolvePluginLocalizedStringV2Text(displayName), packageName: '@happier-dev/plugins-database-workbench',
        entriesById: {}, normalizedManifest: PluginPortableReleaseManifestV1Schema.parse({
            schemaVersion: 2, id, version, displayName, runtime: { apiVersion: 1 }, contributes: {},
        }),
    }]));
    onTestFinished(clearPluginAccountAvailabilityProjection);
    replacePluginAccountAvailabilityProjection({ scope, snapshot: {
        availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [],
    } });
    const custody = await readPluginAccountAvailability(scope).ensureCurrentAccountExecution(DATABASE_PLUGIN_ID_V1);
    if (custody.kind !== 'available') throw new Error(`Database Account fixture unavailable: ${custody.code}`);
    const previousStorage = storage.getState();
    const machine = createHydratedPlainMachineFixture({ id: chosenMachine.machineId, accountId: scope.accountId });
    storage.setState({ machineListByServerId: { [scope.serverId]: [machine] },
        machineListStatusByServerId: { [scope.serverId]: 'idle' } });
    const person = { requesterAccount: { accountId: scope.accountId }, chosenMachine,
        authority: 'present_user', agentCaller: false } as const;
    const target = { kind: 'connection', ownerAccountId: scope.accountId, connectionId: 'once:fixture' } as const;
    const context: PluginResourceContextV1 = { kind: 'surface', mountInstanceKey: 'workbench', launchInput: {} };
    const inspect = (...values: unknown[]) => {
        const output = JSON.stringify(values);
        expect(output).not.toContain(canary);
        expect(output).not.toContain(`127.0.0.1:${address.port}`);
    };
    const refuseSecret = async (): Promise<never> => { throw new Error('Connect once does not use Saved Secrets'); };
    const secrets: PluginServices['secrets'] = { readSavedSecret: refuseSecret, saveShared: refuseSecret,
        status: refuseSecret, get: refuseSecret, set: refuseSecret, delete: refuseSecret };
    const logger: PluginServices['logger'] = { debug: inspect, info: inspect, warn: inspect, error: inspect, diagnostic: inspect };
    type Producer = Awaited<ReturnType<NonNullable<PluginDynamicResourceRuntime['createProducer']>>>;
    const subscriptions = new Map<string, Producer>();
    const daemon = await createPluginTestkit({ manifest: databasePlugin.manifest, module: databasePlugin, services: {
        logger, secrets, storage: createMemoryDaemonStorageFixture().storage,
        resources: { ...createTestResourceInvocationContext().resources, async invokeDemand({ subscriptionId, input }, options) {
            const producer = subscriptions.get(subscriptionId);
            if (!producer?.invoke || !options?.signal) throw new Error('Action did not receive its admitted Resource');
            return producer.invoke(input, { signal: options.signal });
        } },
    } });
    const describe = parseQualifiedPluginActionId(DATABASE_DESCRIBE_ACTION_ID_V1)!;
    const declaration = databasePlugin.manifest.contributes.actions!.find(action => action.id === describe.localId)!;
    const projectedAction = PluginProjectedActionV2Schema.parse({
        id: declaration.id, pluginId: DATABASE_PLUGIN_ID_V1, occurrenceId: 'database-occurrence',
        title: declaration.title, description: declaration.description, scopes: declaration.scopes,
        surfaces: declaration.surfaces, execution: declaration.execution, dangerLevel: declaration.dangerLevel,
        readOnly: declaration.readOnly, confirmation: declaration.confirmation, available: true,
    });
    const surface = createPluginSurfaceContextFixture({ mount: { kind: 'destination', container: 'appPage',
        destination: { pluginId: DATABASE_PLUGIN_ID_V1, localId: 'database-workbench' } }, target: { kind: 'app' } });
    let ready = admission === 'ready' || admission === 'projecting';
    let bound = admission === 'ready';
    let pending = admission === 'settling' || admission === 'projecting';
    const firstWatch = createDeferred<void>();
    let reachedDaemon = 0;
    let executedActions = 0;
    const mounted = createBoundPluginSurfaceController({
        facts: { ...surfaceContext, pluginId: DATABASE_PLUGIN_ID_V1, contributionId: 'database-workbench', sessionId: undefined, placement: 'appSurface',
            machineId: chosenMachine.machineId, machineDisplayName: 'Fixture computer',
            occurrenceId: custody.custodyId, serverId: scope.serverId,
            accountExecutionOrigin: { ...scope, custodyId: custody.custodyId, sourceCustody: custody.sourceCustody },
            accountLifetime: CURRENT_ACCOUNT_LIFETIME, interactionEnabled: true, daemonInteractionEnabled: ready,
            isDaemonInteractionEnabled: () => ready, isDaemonConnectionPending: () => pending,
            readActionInputFacts: () => ({ daemonOccurrenceId: bound ? 'database-occurrence' : undefined, daemonReachable: ready }),
            resourceContext: context, resourceCapability: { readable: false, dynamic: false },
            resolveContributedAction: identity => identity.localId === describe.localId
                ? projectedAction : null },
        binding: {
            watchResource: { async follow(_machine, request) {
                reachedDaemon++;
                inspect(request.resource);
                const reference = request.resource;
                if (reference.hostRead !== 'database.connection') throw new Error('Expected the signed database Resource');
                const registration = daemon.registration('resources', DATABASE_CONNECTION_RESOURCE_ID_V1)!;
                const invocation = createTestResourceInvocationContext({ ...person, secrets, signal: request.signal,
                    context: { ...context, launchInput: reference.input.input ?? null } });
                const producer = await registration.createProducer!(invocation);
                subscriptions.set(request.subscriptionId, producer);
                try {
                    const bytes = new TextEncoder().encode(String(await producer.read(invocation)));
                    const digest = `sha256:${computeSha256HexDigest(bytes)}` as const;
                    const baseline = { contentType: 'application/json', digest, bytesBase64: encodeBase64(bytes) };
                    request.onEvent({ version: 1, subscriptionId: request.subscriptionId, kind: 'pages', pages: [baseline] });
                    request.onOpen(digest);
                    return await new Promise(resolve => {
                        request.signal.addEventListener('abort', () => resolve({ supported: false, reason: 'aborted' }), { once: true });
                    });
                } finally {
                    subscriptions.delete(request.subscriptionId);
                    await producer.dispose();
                }
            } },
            async executeContributedAction(_machine, request) {
                executedActions++;
                const signal = request.signal ?? new AbortController().signal;
                try {
                    const result = await daemon.invokeAction(describe.localId, request.input ?? null, { ...person, signal });
                    return { supported: true, result: DaemonPluginStructuredMessageActionExecuteResponseSchema.parse({ ok: true, result }) };
                } catch (error) {
                    const failure = readPluginActionError(error);
                    const result = contributedActionFailureResult.project(failure
                        ? { errorCode: failure.code, error: failure.message, retryable: failure.retryable, data: failure.data }
                        : { errorCode: 'plugin_action_execution_failed', error: 'The Action failed.' });
                    inspect(result);
                    return { supported: true, result };
                }
            },
        },
    });
    const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface, requestSurface: mounted.surfaceContext,
        handleRequest(request, options) {
            const result = mounted.hostApi.handleRequest(request, options);
            if (request.method === 'watchResource') firstWatch.resolve();
            return result;
        },
        installedMethods: mounted.hostApi.installedMethods,
    });
    const client = createHostWorkbenchClient(adapter.api, { pageLocation: true, pageTarget: target });
    const takeCredential = vi.fn(() => ({
        connectionString: `postgresql://fixture:${canary}@${dnsFailure ? dnsHost : '127.0.0.1'}:${address.port}/postgres`, placement,
    }));
    try {
        expect(mounted.canInteractWithDaemon()).toBe(ready);
        const result = client.connectOnce(target, takeCredential, new AbortController().signal).catch((error: unknown) => error);
        await firstWatch.promise;
        if (pending) {
            expect(reachedDaemon).toBe(0);
            expect(takeCredential).not.toHaveBeenCalled();
            ready = true;
            bound = true;
            pending = false;
            mounted.updateMountedBindings?.({});
            mounted.hostApi.notifyConnectionSettled?.();
        }
        if (dnsFailure) {
            const finishLookup = await Promise.race([lookupStarted.promise, result.then(() => null)]);
            finishLookup?.();
        }
        const refusal = await result;
        inspect(refusal);
        if (nativeCode === null) {
            expect(refusal).toMatchObject({ code: errorCode, message: expect.stringContaining('Fixture computer') });
            expect(reachedDaemon).toBe(0);
            expect(executedActions).toBe(0);
            expect(takeCredential).not.toHaveBeenCalled();
        } else {
            expect(refusal).toMatchObject({ code: errorCode, retryable: false, data: { failureCause: { nativeErrorCode: nativeCode } } });
            expect(reachedDaemon).toBe(1);
            expect(executedActions).toBe(1);
            expect(takeCredential).toHaveBeenCalledOnce();
        }
    } finally {
        client.dispose();
        adapter.dispose();
        mounted.dispose();
        await daemon.dispose();
        storage.setState(previousStorage);
        if (server.listening) {
            server.close();
            await once(server, 'close');
        }
    }
});

it('replays the admitted Telemetry trend page after a Resource stream reconnect', async () => {
    const action = parseQualifiedPluginActionId(TELEMETRY_EVENTS_TREND_ACTION_ID_V1);
    if (!action) throw new Error('Expected the qualified Telemetry trend Action');
    const reference = { hostRead: 'telemetry.capture' as const, windowMs: 60_000,
        input: { action, input: { serverId: 'home', environmentId: 'environment', bucketMs: 10_000 } } };
    const interrupted = createDeferred<void>();
    let openings = 0;
    const content = (count: number) => {
        const bytes = new TextEncoder().encode(JSON.stringify({ view: 'analytics-trend', result: { count } }));
        const digest = `sha256:${computeSha256HexDigest(bytes)}` as const;
        return { bytes, wire: { contentType: 'application/json', digest, bytesBase64: encodeBase64(bytes) } };
    };
    const baseline = content(1);
    const latest = content(2);
    const listen = vi.fn();
    const client = createPluginContextualResourceWatchClient({
        resource: { machineId: 'collector', serverId: 'home', hostResource: reference },
        subscriptionIdPrefix: 'telemetry-trend',
        delayMs: async () => {},
        transport: { async follow(_machine, request) {
            const first = openings++ === 0;
            const { wire } = first ? baseline : latest;
            request.onEvent({ version: 1, subscriptionId: request.subscriptionId, kind: 'pages', pages: [wire] });
            request.onOpen(wire.digest);
            if (first) {
                await interrupted.promise;
                return { supported: false, reason: 'timeout' };
            }
            return new Promise(resolve => {
                request.signal.addEventListener('abort', () => resolve({ supported: false, reason: 'aborted' }), { once: true });
            });
        } },
    });
    const subscription = await client.watchResource(reference, listen);
    try {
        interrupted.resolve(undefined);
        await vi.waitFor(() => expect(listen).toHaveBeenCalledOnce());
        expect(listen).toHaveBeenCalledWith(expect.objectContaining({ kind: 'pages',
            pages: [{ contentType: 'application/json', digest: latest.wire.digest, bytes: latest.bytes }] }));
        expect(subscription.initialSnapshot).toMatchObject({ digest: baseline.wire.digest, bytes: baseline.bytes });
    } finally {
        subscription.dispose();
    }
});

it('replaces a stopping service row with the running unhealthy row admitted on reconnect', async () => {
    const reference = { hostRead: 'machines.services.list' as const,
        input: { serverId: 'home', machineId: 'machine', environmentId: 'environment' } };
    const incumbent = { serviceId: 'app', state: 'stopping', runningCopies: 0,
        health: { status: 'down', freshness: 'current', expectedDown: 'stop', observedAtMs: 1 } };
    const replacement = { serviceId: 'app', state: 'unhealthy', runningCopies: 1,
        native: { phase: 'running', readiness: 'not_ready' },
        health: { status: 'down', freshness: 'current', observedAtMs: 2 } };
    const interrupted = createDeferred<void>();
    const admitted = createDeferred<void>();
    const reconnected = createDeferred<void>();
    let openings = 0;
    const client = createPluginContextualResourceWatchClient({
        resource: { machineId: 'machine', serverId: 'home', hostResource: reference },
        subscriptionIdPrefix: 'services', delayMs: async () => {},
        transport: { async follow(_machine, request) {
            const first = openings++ === 0;
            const bytes = new TextEncoder().encode(JSON.stringify({ kind: 'snapshot', services: [first ? incumbent : replacement] }));
            const digest = `sha256:${computeSha256HexDigest(bytes)}` as const;
            request.onEvent({ version: 1, subscriptionId: request.subscriptionId, kind: 'pages',
                pages: [{ contentType: 'application/json', digest, bytesBase64: encodeBase64(bytes) }] });
            request.onOpen(digest);
            if (first) {
                await interrupted.promise;
                return { supported: false, reason: 'timeout' };
            }
            reconnected.resolve(undefined);
            return new Promise(resolve => {
                request.signal.addEventListener('abort', () => resolve({ supported: false, reason: 'aborted' }), { once: true });
            });
        } },
    });
    const store = createPluginUiResourceStore({ client: {
        ...client, skipInitialReadOnLiveWatch: true,
        async readResource() { throw new Error('Finite read disconnected'); },
    } });
    const entry = store.getEntry(reference);
    const release = entry.subscribe(() => {
        if (entry.getSnapshot().value) admitted.resolve(undefined);
    }, true);
    const currentServices = () => {
        const value = entry.getSnapshot().value;
        return value ? JSON.parse(new TextDecoder().decode(value.bytes)).services : undefined;
    };
    try {
        await admitted.promise;
        expect(currentServices()).toEqual([incumbent]);
        interrupted.resolve(undefined);
        await reconnected.promise;
        expect(entry.getSnapshot().freshness).toBe('fresh');
        expect(currentServices()).toEqual([replacement]);
    } finally { interrupted.resolve(undefined); release(); store.dispose(); }
});

it('reopens a Machine Resource whose daemon stopped, as soon as the replacement answers', async () => {
    let openings = 0;
    const digests = [`sha256:${'a'.repeat(64)}`, `sha256:${'b'.repeat(64)}`] as const;
    const reference = { hostRead: 'machines.services.list' as const, input: { serverId: 'home', machineId: 'machine' } };
    const listen = vi.fn();
    const client = createPluginContextualResourceWatchClient({
        resource: { machineId: 'machine', serverId: 'home', hostResource: reference },
        subscriptionIdPrefix: 'services', delayMs: async () => {},
        transport: { async follow(_machine, request) {
            const opening = openings++;
            if (opening === 0) {
                request.onOpen(digests[0]);
                // The stopping daemon says so on the open stream, then settles its request.
                request.onEvent({ version: 1, subscriptionId: request.subscriptionId, kind: 'error',
                    code: 'unavailable', diagnostics: ['service_transport_unavailable'] });
                return { supported: true, result: { ok: true, subscriptionId: request.subscriptionId, digest: digests[0] } };
            }
            if (opening === 1) {
                return { supported: true, result: { ok: false, code: 'service_transport_unavailable', reason: 'unavailable' } };
            }
            request.onOpen(digests[1]);
            return new Promise(resolve => {
                request.signal.addEventListener('abort', () => resolve({ supported: false, reason: 'aborted' }), { once: true });
            });
        } },
    });
    const subscription = await client.watchResource(reference, listen);
    try {
        await vi.waitFor(() => expect(listen).toHaveBeenCalled());
        expect(listen.mock.calls).toEqual([[expect.objectContaining({ kind: 'invalidated', digest: digests[1] })]]);
    } finally { subscription.dispose(); }
});

type FakeDaemon = Readonly<{
    transport: PluginSurfaceResourceWatchTransport;
    /** Deliver one daemon-side poll answer to whichever poll is parked. */
    answerNext: (result: MachinePluginUiResourceWatchNextResult) => Promise<void>;
    opens: { subscriptionId: string; resource: unknown; context?: unknown }[];
    closes: string[];
    nextSignals: AbortSignal[];
    openSignals: (AbortSignal | undefined)[];
    parkOpen: () => void;
    setOpenResult: (result: MachinePluginUiResourceWatchOpenResult) => void;
}>;

it('preserves the managed read recovery in the failed signed connection stream', async () => {
    const daemon = createFakeDaemon();
    const client = createPluginContextualResourceWatchClient({ pluginId: DATABASE_PLUGIN_ID_V1,
        resource: { machineId: 'machine', serverId: 'home', expectedCallerOccurrenceId: 'occurrence',
            context: { kind: 'surface', mountInstanceKey: 'selected-surface', launchInput: { scope: 'rail' } } },
        subscriptionIdPrefix: 'connection', transport: { ...daemon.transport,
            async follow() {
                const result = { ok: false, code: 'read_role_invalid', reason: 'unavailable' } as const;
                return { supported: true, result, recovery: { reason: 'provider_read_available' } };
            } } });
    const launchInput = { operation: 'describe', target: { kind: 'managed_deployment',
        environment: { serverId: 'home', projectSourceId: 'source', environmentId: 'environment' },
        targetLinkId: 'selected-link', contribution: { pluginId: 'happier.supabase', contributionId: 'database' },
        platformProjectId: 'project', branchId: 'branch', database: 'selected' } };
    const lifetime = new AbortController();
    try {
        await expect(client.watchResource(DATABASE_CONNECTION_RESOURCE_ID_V1, vi.fn(), { input: launchInput, signal: lifetime.signal }))
            .rejects.toMatchObject({ code: 'read_role_invalid', details: { reason: 'provider_read_available' } });
    } finally { lifetime.abort(); }
});

it('carries the missing engine name and settings link from a refused saved connection watch', async () => {
    const daemon = createFakeDaemon();
    const failure = {
        message: 'Install or re-enable the DuckDB plugin on this computer.',
        details: { enginePluginName: 'DuckDB' },
        remediation: { kind: 'openSettings', path: '/settings/plugins/happier.database.duckdb' },
    } as const;
    const resource = { machineId: 'machine', serverId: 'home', expectedCallerOccurrenceId: 'occurrence',
        context: { kind: 'surface', mountInstanceKey: 'saved-connection', launchInput: { scope: 'rail' } } } as const;
    const client = createPluginContextualResourceWatchClient({ pluginId: DATABASE_PLUGIN_ID_V1, resource,
        subscriptionIdPrefix: 'saved-connection', transport: { ...daemon.transport,
            async follow() {
                return { supported: true, result: { ok: false, code: 'plugin_service_unavailable', reason: 'unavailable' }, failure };
            } } });
    const input = { operation: 'describe', target: { kind: 'connection', ownerAccountId: 'owner', connectionId: 'saved' } };
    const lifetime = new AbortController();
    try {
        await expect(client.watchResource(DATABASE_CONNECTION_RESOURCE_ID_V1, vi.fn(), { input, signal: lifetime.signal }))
            .rejects.toMatchObject({ code: 'plugin_service_unavailable', data: failure });
    } finally { lifetime.abort(); }
});

it('settles an established connection when reconnect refuses the saved reader', async () => {
    const daemon = createFakeDaemon();
    const drop = createDeferred<MachinePluginUiResourceWatchOpenResult>();
    const admitted = createDeferred<PluginUiResourceSnapshot>();
    const ended = createDeferred<PluginUiResourceSnapshot>();
    const retriedRefusal = createDeferred<PluginUiResourceSnapshot>();
    const digest = 'sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a';
    const value: ResourceContent = { contentType: 'application/json', digest, bytes: new TextEncoder().encode('{}') };
    let refused = false;
    const follow = vi.fn<NonNullable<PluginSurfaceResourceWatchTransport['follow']>>()
        .mockImplementationOnce(async (_machine, request) => {
            request.onEvent({ version: 1, subscriptionId: request.subscriptionId, kind: 'pages',
                pages: [{ contentType: value.contentType, digest, bytesBase64: 'e30=' }] });
            request.onOpen(digest);
            return drop.promise;
        })
        .mockImplementationOnce(async () => {
            refused = true;
            return { supported: true, result: { ok: false, code: 'read_role_invalid', reason: 'unavailable' },
                recovery: { reason: 'provider_read_available' } };
        })
        .mockImplementation(async (_machine, request) => new Promise(resolve => {
            request.signal.addEventListener('abort', () => resolve({ supported: false, reason: 'aborted' }), { once: true });
        }));
    const client = createPluginContextualResourceWatchClient({ pluginId: DATABASE_PLUGIN_ID_V1,
        resource: { machineId: 'machine', serverId: 'home', expectedCallerOccurrenceId: 'occurrence',
            context: { kind: 'surface', mountInstanceKey: 'selected-surface', launchInput: { scope: 'rail' } } },
        subscriptionIdPrefix: 'connection', transport: { ...daemon.transport, follow },
        async delayMs() { if (refused) retriedRefusal.resolve(entry.getSnapshot()); } });
    const launchInput = { operation: 'describe', target: { kind: 'managed_deployment',
        environment: { serverId: 'home', projectSourceId: 'source', environmentId: 'environment' },
        targetLinkId: 'selected-link', contribution: { pluginId: 'happier.supabase', contributionId: 'database' },
        platformProjectId: 'project', branchId: 'branch', database: 'selected' } };
    const store = createPluginUiResourceStore({ pluginId: DATABASE_PLUGIN_ID_V1, client: {
        ...client, skipInitialReadOnLiveWatch: true,
        async readResource() { throw new Error('Expected the signed admission baseline'); },
        watchResource: (resource, listener, options) => client.watchResource(resource, listener, { ...options, input: launchInput }),
    } });
    const entry = store.getEntry(DATABASE_CONNECTION_RESOURCE_ID_V1);
    const release = entry.subscribe(() => {
        const snapshot = entry.getSnapshot();
        if (snapshot.subscription === 'live' && snapshot.value) admitted.resolve(snapshot);
        if (snapshot.subscription === 'ended') ended.resolve(snapshot);
    }, true);
    try {
        await expect(admitted.promise).resolves.toMatchObject({ subscription: 'live', freshness: 'fresh', value });
        drop.resolve({ supported: false, reason: 'error' });
        expect(await Promise.race([ended.promise, retriedRefusal.promise])).toMatchObject({
            subscription: 'ended', freshness: 'stale', pending: 'idle', value,
            error: { code: 'unavailable', diagnostics: ['read_role_invalid', 'provider_read_available'] },
        });
        expect(follow).toHaveBeenCalledTimes(2);
    } finally { release(); store.dispose(); }
});

it.each([
    ['Environment', 'deployment_access_denied'],
    ['Machine', 'access_denied'],
])('ends an open service list after %s access is withdrawn', async (_scope, code) => {
    const reference = { hostRead: 'machines.services.list' as const,
        input: { serverId: 'home', machineId: 'machine', environmentId: 'environment' } };
    const bytes = new TextEncoder().encode(JSON.stringify({ kind: 'snapshot', services: [] }));
    const digest = `sha256:${computeSha256HexDigest(bytes)}` as const;
    const value = { contentType: 'application/json', digest, bytes };
    const interrupted = createDeferred<void>();
    const admitted = createDeferred<void>();
    const settled = createDeferred<'terminal' | 'retry'>();
    const listen = vi.fn();
    let refused = false;
    const follow = vi.fn<NonNullable<PluginSurfaceResourceWatchTransport['follow']>>()
        .mockImplementationOnce(async (_machine, request) => {
            request.onEvent({ version: 1, subscriptionId: request.subscriptionId, kind: 'pages',
                pages: [{ contentType: value.contentType, digest, bytesBase64: encodeBase64(bytes) }] });
            request.onOpen(digest);
            await interrupted.promise;
            return { supported: false, reason: 'error' };
        })
        .mockImplementation(async () => {
            refused = true;
            return { supported: true, result: { ok: false, code, reason: 'unavailable' } };
        });
    const client = createPluginContextualResourceWatchClient({
        resource: { machineId: 'machine', serverId: 'home', hostResource: reference },
        subscriptionIdPrefix: 'services', transport: { follow },
        async delayMs(_delay, signal) {
            if (!refused) return;
            settled.resolve('retry');
            await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        },
    });
    const store = createPluginUiResourceStore({ client: {
        ...client, skipInitialReadOnLiveWatch: true,
        async readResource() { throw new Error('Expected the service list admission baseline'); },
        watchResource: (resource, listener, options) => client.watchResource(resource, event => {
            listen(event);
            listener(event);
            settled.resolve('terminal');
        }, options),
    } });
    const entry = store.getEntry(reference);
    const release = entry.subscribe(() => {
        const snapshot = entry.getSnapshot();
        if (snapshot.subscription === 'live' && snapshot.value) admitted.resolve(undefined);
    }, true);
    try {
        await admitted.promise;
        expect(entry.getSnapshot()).toMatchObject({ subscription: 'live', freshness: 'fresh', value });
        interrupted.resolve(undefined);
        expect(await settled.promise).toBe('terminal');
        expect(listen.mock.calls).toEqual([[expect.objectContaining({ kind: 'error', code: 'denied', diagnostics: [code] })]]);
        expect(follow).toHaveBeenCalledTimes(2);
        expect(entry.getSnapshot()).toMatchObject({ subscription: 'ended', freshness: 'unknown',
            error: { code: 'denied', diagnostics: [code] } });
        expect(entry.getSnapshot().value).toBeUndefined();
    } finally { interrupted.resolve(undefined); release(); store.dispose(); }
});

/**
 * The daemon machine RPC is a genuine process boundary, so it is the only thing
 * substituted here. It answers with the exact
 * `DaemonPluginUiResourceWatch*Response` shapes the daemon parses; everything
 * below it — the mount handler, the bound controller's invalidation sink, the
 * canonical React Native adapter and its subscription registry — is real.
 */
function createFakeDaemon(): FakeDaemon {
    const opens: { subscriptionId: string; resource: unknown }[] = [];
    const closes: string[] = [];
    const nextSignals: AbortSignal[] = [];
    const openSignals: (AbortSignal | undefined)[] = [];
    let openResult: MachinePluginUiResourceWatchOpenResult = {
        supported: true,
        result: { ok: true, subscriptionId: 'unused', digest: DIGEST_A },
    };
    let parked: ((result: MachinePluginUiResourceWatchNextResult) => void) | null = null;
    let parkOpen = false;
    return {
        opens,
        closes,
        setOpenResult: (result) => { openResult = result; },
        parkOpen: () => { parkOpen = true; },
        answerNext: async (result) => {
            await vi.waitFor(() => { expect(parked).toBeTypeOf('function'); });
            const resolve = parked!;
            parked = null;
            resolve(result);
            await Promise.resolve();
        },
        transport: {
            open: async (_machineId, opts) => {
                openSignals.push(opts.signal);
                if (parkOpen) {
                    return await new Promise<MachinePluginUiResourceWatchOpenResult>((resolve) => {
                        opts.signal?.addEventListener('abort', () => {
                            resolve({ supported: false, reason: 'aborted' });
                        }, { once: true });
                    });
                }
                opens.push({
                    subscriptionId: opts.subscriptionId,
                    resource: opts.resource,
                    ...(!('context' in opts) || opts.context === undefined ? {} : { context: opts.context }),
                });
                return openResult.supported && openResult.result.ok
                    ? {
                        supported: true,
                        result: { ...openResult.result, subscriptionId: opts.subscriptionId },
                    }
                    : openResult;
            },
            next: async (_machineId, opts) => await new Promise<MachinePluginUiResourceWatchNextResult>((resolve) => {
                if (opts.signal) nextSignals.push(opts.signal);
                parked = resolve;
                opts.signal?.addEventListener('abort', () => {
                    if (parked === resolve) parked = null;
                    resolve({ supported: false, reason: 'aborted' });
                }, { once: true });
            }),
            close: async (_machineId, opts) => { closes.push(opts.subscriptionId); },
        },
        nextSignals,
        openSignals,
    };
}

async function createMountedSurface(
    daemon: FakeDaemon,
    resourceContext?: PluginResourceContextV1,
    resourceCapability = { readable: true, dynamic: true },
    machine: { isDaemonInteractionEnabled?: () => boolean; isDaemonConnectionPending?: () => boolean } = {},
) {
    const facts = {
        pluginId: surfaceContext.pluginId,
        contributionId: surfaceContext.contributionId,
        surfaceId: surfaceContext.surfaceId,
        sessionId: surfaceContext.sessionId,
        placement: surfaceContext.placement,
        platform: surfaceContext.platform,
        channel: surfaceContext.channel,
        machineId: 'machine-1',
        serverId: null,
        projectionGeneration: 7,
        occurrenceId: 'occurrence-7',
        resourceCapability,
        accountLifetime: CURRENT_ACCOUNT_LIFETIME,
        interactionEnabled: true,
        daemonInteractionEnabled: true,
        ...machine,
        ...(resourceContext === undefined ? {} : { resourceContext }),
    };
    const controller = createBoundPluginSurfaceController({
        facts,
        binding: { watchResource: daemon.transport },
    });
    const adapter = createCanonicalPluginReactNativeHostApiAdapter({
        surface: canonicalSurface,
        requestSurface: controller.surfaceContext,
        handleRequest: controller.hostApi.handleRequest,
        installedMethods: controller.hostApi.installedMethods,
    });
    // The one wiring `PluginSurfaceHost` performs: the mount's invalidation sink
    // reaches the adapter's existing subscription registry.
    const unsubscribe = controller.subscribeResourceInvalidations(
        (event) => { adapter.publishResourceSubscriptionEvent(event); },
    );
    return { controller, adapter, unsubscribe };
}

describe('mounted plugin surface live resource invalidation (EU-4b)', () => {
    it.each(['opened', 'review refused'] as const)('follows a selected foreign Insight Resource with private mounted custody (%s)', async mode => {
        const { PluginUiSelectedActionInputCarrierV1Schema } = await import('@happier-dev/protocol/plugins/ui/selectedActionInput');
        const operation = { point: { pointId: 'insights', protocol: { id: 'insights', version: 1 } },
            contributor: { pluginId: 'acme.insights', contributionId: 'queries', occurrenceId: 'source-1',
                sourceCustody: { kind: 'development', registeredRootId: 'insights-root' } },
            role: 'detail', action: { pluginId: 'acme.insights', localId: 'read' } };
        const carrier = PluginUiSelectedActionInputCarrierV1Schema.parse({ operation, result: {
            kind: 'submitted', action: operation.action, input: { query: 'private-query' },
            selection: { target: { pluginId: 'happier.database', sourceCustody: { kind: 'development', registeredRootId: 'database-root' } },
                point: operation.point, contributor: { pluginId: operation.contributor.pluginId,
                    contributionId: operation.contributor.contributionId, sourceCustody: operation.contributor.sourceCustody } },
            connectedAccount: { kind: 'none' }, presentation: { connectedAccountLabel: null, machineDisplayName: null },
        } });
        const mountedBinding = { pluginId: 'happier.database', contributionLocalId: 'workbench', occurrenceId: 'database-1',
            sourceCustody: carrier.result.selection.target.sourceCustody };
        const draft = { target: { kind: 'managed_deployment',
            environment: { serverId: 'home', projectSourceId: 'project-source', environmentId: 'environment' },
            targetLinkId: 'selected-link', contribution: { pluginId: 'acme.insights', contributionId: 'database' },
            platformProjectId: 'project', branchId: 'branch', database: 'database' }, recordKey: 'private-record' };
        const events: PluginUiResourceSubscriptionEventV1[] = [];
        const followed: Parameters<NonNullable<PluginSurfaceResourceWatchTransport['follow']>>[1][] = [];
        const transport = { ...createFakeDaemon().transport,
            follow: async (_machine: string, options: Parameters<NonNullable<PluginSurfaceResourceWatchTransport['follow']>>[1]) => {
                followed.push(options);
                if (mode === 'review refused') return { supported: true as const,
                    result: { ok: false as const, reason: 'unavailable' as const, code: 'action_interactive_review_required' } };
                options.onOpen(DIGEST_A);
                options.onEvent({ version: 1, subscriptionId: options.subscriptionId, kind: 'invalidated', digest: DIGEST_B });
                return new Promise<MachinePluginUiResourceWatchOpenResult>(resolve => options.signal.addEventListener('abort',
                    () => resolve({ supported: false, reason: 'aborted' }), { once: true }));
            } };
        const handlers = createPluginSurfaceResourceWatchHandlers({ pluginId: 'happier.database', callerBinding: mountedBinding,
            resource: { machineId: 'machine-1', serverId: 'home', expectedCallerOccurrenceId: 'database-1' },
            canWatchPluginResources: () => false, transport, deliver: event => events.push(event) });
        try {
            const result = await handlers.watchResource({ requestId: 'selected', method: 'watchResource', payload: {
                subscriptionId: 'selected', resource: { pluginId: 'acme.insights', localId: 'changes' }, input: draft,
            } }, { targetedOperation: carrier.operation, selectedActionInput: carrier.result });
            if (mode === 'opened') expect(result).toEqual({ subscriptionId: 'selected', digest: DIGEST_A });
            else expect(result).toMatchObject({ code: 'action_interactive_review_required' });
            expect(followed).toHaveLength(1);
            expect(followed[0]!.resource).toEqual({ hostRead: 'database.insightSource',
                resource: { pluginId: 'acme.insights', localId: 'changes' },
                input: { action: { pluginId: 'happier.database', localId: 'insights/sources/read' }, input: { target: draft.target } } });
            expect(followed[0]).toMatchObject({
                pluginInvocation: { kind: 'mountedPluginSurface', mountedBinding },
                selectedActionInput: { carrier, input: { action: { pluginId: 'happier.database', localId: 'insights/sources/read' },
                    input: { ...draft, role: operation.role, sourceSelection: carrier.result.selection } } } });
            expect(events).toEqual(mode === 'opened'
                ? [{ version: 1, subscriptionId: 'selected', kind: 'invalidated', digest: DIGEST_B }] : []);
            if (mode === 'opened') {
                await handlers.disposeHostResource({ requestId: 'dispose', method: 'disposeHostResource', payload: { subscriptionId: 'selected' } });
                expect(followed[0]!.signal.aborted).toBe(true);
            }
        } finally { handlers.dispose(); }
    });
    it('withdraws read authority when its mounted transport binding is replaced', async () => {
        const daemon = createFakeDaemon();
        daemon.setOpenResult({ supported: true, result: { ok: true, subscriptionId: 'authority' } });
        const events: PluginUiResourceSubscriptionEventV1[] = [];
        const resource = { machineId: 'machine-1', serverId: 'server-1', expectedCallerOccurrenceId: 'source-1' };
        const handlers = createPluginSurfaceResourceWatchHandlers({ pluginId: 'acme.preview', resource,
            canWatchPluginResources: () => false, transport: daemon.transport, deliver: event => { events.push(event); } });
        try {
            await handlers.watchResource({ requestId: 'authority', method: 'watchResource', payload: {
                subscriptionId: 'authority', resource: { readAuthority: { consumer: { pluginId: 'acme.preview', localId: 'read-ci' },
                    purpose: 'github', input: {} } },
            } });
            handlers.updateResource({ ...resource, context: TARGETED_RESOURCE_CONTEXT });
            expect(events).toEqual([expect.objectContaining({ kind: 'error', code: 'expired_resource' })]);
            expect(daemon.nextSignals[0]?.aborted).toBe(true);
            expect(daemon.opens).toHaveLength(1);
        } finally { handlers.dispose(); }
    });
    it('tells a watch to open again once its restarted Machine is bound, and stays quiet for a disposed one', async () => {
        const daemon = createFakeDaemon();
        const events: PluginUiResourceSubscriptionEventV1[] = [];
        const resource = { machineId: 'machine-1', serverId: 'server-1', expectedCallerOccurrenceId: 'before-restart', context: TARGETED_RESOURCE_CONTEXT };
        const handlers = createPluginSurfaceResourceWatchHandlers({ pluginId: 'acme.preview', resource,
            transport: daemon.transport, deliver: event => { events.push(event); } });
        const watch = (subscriptionId: string) => handlers.watchResource({ requestId: subscriptionId, method: 'watchResource',
            payload: { subscriptionId, resource: 'status', input: { connection: 'shop' } } });
        try {
            for (const id of ['kept', 'closed']) await expect(watch(id)).resolves.toMatchObject({ subscriptionId: id });
            handlers.updateResource(undefined);
            expect(events).toEqual([]);
            await handlers.disposeHostResource({ requestId: 'close', method: 'disposeHostResource', payload: { subscriptionId: 'closed' } });
            handlers.updateResource({ ...resource, expectedCallerOccurrenceId: 'after-restart' });
            expect(events).toEqual([expect.objectContaining({ subscriptionId: 'kept', kind: 'error', code: 'expired_resource' })]);
        } finally { handlers.dispose(); }
    });
    it.each(['same', 'new'] as const)('keeps what an open page shows while its Machine restarts and reads it again afterwards (%s occurrence)', async occurrence => {
        const daemon = createFakeDaemon();
        const events: PluginUiResourceSubscriptionEventV1[] = [];
        const resource = { machineId: 'machine-1', serverId: 'server-1', expectedCallerOccurrenceId: 'before-restart', context: TARGETED_RESOURCE_CONTEXT };
        const handlers = createPluginSurfaceResourceWatchHandlers({ pluginId: 'acme.preview', resource,
            transport: daemon.transport, deliver: event => { events.push(event); } });
        try {
            await handlers.watchResource({ requestId: 'kept', method: 'watchResource',
                payload: { subscriptionId: 'kept', resource: 'status', input: { connection: 'shop' } } });
            // A daemon that stops in good order retires its plugins and says so before its connection ends.
            await daemon.answerNext({ supported: true, result: { ok: true, status: 'event', event: {
                version: 1, subscriptionId: 'kept', kind: 'error', code: 'stale_surface', diagnostics: ['plugin_generation_stale'] } } });
            await new Promise(resolve => setTimeout(resolve, 0));
            expect(events).toEqual([]);
            handlers.updateResource(undefined);
            handlers.updateResource({ ...resource, expectedCallerOccurrenceId: occurrence === 'same' ? 'before-restart' : 'after-restart' });
            expect(events).toEqual([expect.objectContaining({ subscriptionId: 'kept', kind: 'error', code: 'expired_resource' })]);
        } finally { handlers.dispose(); }
    });
    it('follows a Machine that restarted before the page noticed, and waits for the next binding when its plugin is a new one', async () => {
        const daemon = createFakeDaemon();
        const events: PluginUiResourceSubscriptionEventV1[] = [];
        const resource = { machineId: 'machine-1', serverId: 'server-1', expectedCallerOccurrenceId: 'before-restart', context: TARGETED_RESOURCE_CONTEXT };
        const handlers = createPluginSurfaceResourceWatchHandlers({ pluginId: 'acme.preview', resource,
            transport: daemon.transport, deliver: event => { events.push(event); }, delayMs: async () => {} });
        const retired: MachinePluginUiResourceWatchNextResult = { supported: true, result: { ok: true, status: 'event', event: {
            version: 1, subscriptionId: 'kept', kind: 'error', code: 'stale_surface', diagnostics: ['plugin_generation_stale'] } } };
        try {
            await handlers.watchResource({ requestId: 'kept', method: 'watchResource',
                payload: { subscriptionId: 'kept', resource: 'status', input: { connection: 'shop' } } });
            daemon.setOpenResult({ supported: true, result: { ok: true, subscriptionId: 'kept', digest: DIGEST_B } });
            await daemon.answerNext(retired);
            await vi.waitFor(() => { expect(events).toEqual([expect.objectContaining({ kind: 'invalidated', digest: DIGEST_B })]); });
            daemon.setOpenResult({ supported: true, result: { ok: false, code: 'plugin_occurrence_stale', reason: 'stale_occurrence' } });
            await daemon.answerNext(retired);
            await vi.waitFor(() => { expect(daemon.opens).toHaveLength(3); });
            await new Promise(resolve => setTimeout(resolve, 0));
            expect(events).toHaveLength(1);
            handlers.updateResource({ ...resource, expectedCallerOccurrenceId: 'after-restart' });
            expect(events.slice(1)).toEqual([expect.objectContaining({ subscriptionId: 'kept', kind: 'error', code: 'expired_resource' })]);
        } finally { handlers.dispose(); }
    });
    it('withdraws an exact-purpose authority watch through the mounted host without declaring a Resource', async () => {
        const daemon = createFakeDaemon();
        daemon.setOpenResult({ supported: true, result: { ok: true, subscriptionId: 'authority' } });
        const mounted = await createMountedSurface(daemon, undefined, { readable: false, dynamic: false });
        const resource = { readAuthority: { consumer: { pluginId: 'acme.preview', localId: 'read-ci' }, purpose: 'github', input: {} } };
        const events: ResourceSubscriptionEvent[] = [];
        try {
            const subscription = await mounted.adapter.api.watchResource(resource, event => events.push(event));
            expect(subscription).not.toHaveProperty('admittedDigest');
            expect(daemon.opens).toHaveLength(1);
            expect(daemon.opens[0]!.resource).toEqual(resource);
            await expect(mounted.adapter.api.watchResource('undeclared', () => {})).rejects.toMatchObject({ code: 'unavailable' });
            expect(daemon.opens).toHaveLength(1);
            const subscriptionId = daemon.opens[0]!.subscriptionId;
            await daemon.answerNext({ supported: true, result: { ok: true, status: 'event', event: {
                version: 1, subscriptionId, kind: 'error', code: 'expired_resource', diagnostics: [],
            } } });
            await vi.waitFor(() => expect(events).toEqual([expect.objectContaining({ kind: 'error', code: 'expired_resource' })]));
            await subscription.dispose();
            expect(daemon.opens).toHaveLength(1);
            expect(daemon.nextSignals).toHaveLength(1);
        } finally { mounted.unsubscribe(); mounted.adapter.dispose(); mounted.controller.dispose(); }
    });
    it('holds a watch pressed while the daemon reconnects and opens it when the connection settles', async () => {
        const daemon = createFakeDaemon();
        daemon.setOpenResult({ supported: true, result: { ok: true, subscriptionId: 'authority' } });
        let daemonUp = true;
        let reconnecting = false;
        const mounted = await createMountedSurface(daemon, undefined, { readable: false, dynamic: false }, {
            isDaemonInteractionEnabled: () => daemonUp, isDaemonConnectionPending: () => reconnecting,
        });
        const resource = { readAuthority: { consumer: { pluginId: 'acme.preview', localId: 'read-ci' }, purpose: 'github', input: {} } };
        try {
            await (await mounted.adapter.api.watchResource(resource, () => undefined)).dispose();
            expect(daemon.opens).toHaveLength(1);
            // The daemon restarted: the mount cannot reach it yet, but its connection is still settling.
            daemonUp = false;
            reconnecting = true;
            let outcome: 'pending' | 'opened' | 'refused' = 'pending';
            const retry = mounted.adapter.api.watchResource(resource, () => undefined)
                .then(() => { outcome = 'opened'; }, () => { outcome = 'refused'; });
            await new Promise(resolve => setTimeout(resolve, 20));
            expect(outcome).toBe('pending');
            expect(daemon.opens).toHaveLength(1);
            daemonUp = true;
            reconnecting = false;
            mounted.controller.hostApi.notifyConnectionSettled?.();
            await retry;
            expect(outcome).toBe('opened');
            expect(daemon.opens).toHaveLength(2);
        } finally { mounted.unsubscribe(); mounted.adapter.dispose(); mounted.controller.dispose(); }
    });
    it('refuses a watch with the typed transport code once the daemon connection settles unreachable', async () => {
        const daemon = createFakeDaemon();
        const mounted = await createMountedSurface(daemon, undefined, { readable: false, dynamic: false }, {
            isDaemonInteractionEnabled: () => false, isDaemonConnectionPending: () => false,
        });
        const resource = { readAuthority: { consumer: { pluginId: 'acme.preview', localId: 'read-ci' }, purpose: 'github', input: {} } };
        try {
            await expect(mounted.adapter.api.watchResource(resource, () => undefined)).rejects.toMatchObject({
                diagnostics: expect.arrayContaining([expect.objectContaining({ code: 'plugin_resource_transport_unavailable' })]),
            });
            expect(daemon.opens).toHaveLength(0);
        } finally { mounted.unsubscribe(); mounted.adapter.dispose(); mounted.controller.dispose(); }
    });
    it('hydrates and withdraws a contextual Machine watch without retiring an admitted Account watch', async () => {
        const settled = createDeferred<ResourceContent>();
        let progress: ((value: ResourceContent) => void) | undefined;
        const content = (digest: string): ResourceContent => ({ contentType: 'application/json', digest,
            bytes: new TextEncoder().encode('1') });
        const store = createPluginUiResourceStore({ client: {
            readResource: async (_resource, options) => {
                progress = options?.onProgress;
                progress?.(content(DIGEST_A));
                return settled.promise;
            },
        } });
        const daemon = createFakeDaemon();
        const events: PluginUiResourceSubscriptionEventV1[] = [];
        const handlers = createPluginSurfaceResourceWatchHandlers({ pluginId: 'acme.preview', hostResourceStore: store,
            transport: daemon.transport, deliver: event => { events.push(event); } });
        const reference = { hostRead: 'usage.query' as const, input: { queries: [{}] } };
        const updateResource = (resource?: Readonly<{ machineId: string; serverId: string; expectedCallerOccurrenceId: string }>) => {
            // Older owners have no in-place binding update; the observable
            // Machine watch assertion below must refuse under that behavior.
            if ('updateResource' in handlers && typeof handlers.updateResource === 'function') handlers.updateResource(resource);
        };
        try {
            await expect(handlers.watchResource({ requestId: 'account-watch', method: 'watchResource',
                payload: { subscriptionId: 'account-watch', resource: reference } })).resolves.toMatchObject({ digest: DIGEST_A });
            const binding = { machineId: 'machine-1', serverId: 'server-1', expectedCallerOccurrenceId: 'machine-occurrence' };
            updateResource(binding);
            await expect(handlers.watchResource({ requestId: 'machine-watch', method: 'watchResource',
                payload: { subscriptionId: 'machine-watch', resource: 'status' } })).resolves.toMatchObject({ digest: DIGEST_A });
            await vi.waitFor(() => expect(daemon.nextSignals).toHaveLength(1));
            updateResource(binding);
            expect(daemon.nextSignals[0]!.aborted).toBe(false);
            expect(daemon.opens).toHaveLength(1);
            progress?.(content(DIGEST_B));
            expect(events).toEqual([expect.objectContaining({ subscriptionId: 'account-watch', kind: 'invalidated', digest: DIGEST_B })]);
            updateResource();
            expect(daemon.nextSignals[0]!.aborted).toBe(true);
            await expect(handlers.watchResource({ requestId: 'withdrawn-machine-watch', method: 'watchResource',
                payload: { subscriptionId: 'withdrawn-machine-watch', resource: 'status' } })).resolves.toMatchObject({
                code: 'plugin_resource_transport_unavailable', diagnostics: ['plugin_resource_transport_unavailable'],
            });
            progress?.(content(DIGEST_A));
            expect(events).toEqual([
                expect.objectContaining({ subscriptionId: 'account-watch', kind: 'invalidated', digest: DIGEST_B }),
                expect.objectContaining({ subscriptionId: 'account-watch', kind: 'invalidated', digest: DIGEST_A }),
            ]);
            expect(store.getEntry(reference).getSnapshot().pending).toBe('initial');
        } finally { settled.resolve(content(DIGEST_A)); handlers.dispose(); store.dispose(); }
    });

    it('invalidates a host Resource when admitted progress moves before its read settles', async () => {
        const settled = createDeferred<ResourceContent>();
        let progress: ((value: ResourceContent) => void) | undefined;
        const content = (digest: string): ResourceContent => ({ contentType: 'application/json', digest, bytes: new TextEncoder().encode('1') });
        const store = createPluginUiResourceStore({ client: {
            readResource: async (_resource, options) => {
                progress = options?.onProgress;
                progress?.(content(DIGEST_A));
                return settled.promise;
            },
        } });
        const reference = { hostRead: 'usage.query' as const, input: { queries: [{}] } };
        const events: PluginUiResourceSubscriptionEventV1[] = [];
        const handlers = createPluginSurfaceResourceWatchHandlers({ pluginId: 'acme.preview', hostResourceStore: store,
            deliver: event => { events.push(event); } });
        try {
            await expect(handlers.watchResource({ requestId: 'progress-watch', method: 'watchResource',
                payload: { subscriptionId: 'progress-watch', resource: reference } })).resolves.toMatchObject({ digest: DIGEST_A });
            expect(store.getEntry(reference).getSnapshot().pending).toBe('initial');
            progress?.(content(DIGEST_B));
            expect(events).toEqual([expect.objectContaining({ kind: 'invalidated', digest: DIGEST_B })]);
        } finally { settled.resolve(content(DIGEST_B)); handlers.dispose(); store.dispose(); }
    });

    it('mounts a Usage host watch after a typed-identity read supplies transport bytes', async () => {
        const input = { period: { startMs: 0, endMs: 100 }, includeSeries: true, includeQuota: false,
            includeQuotaHistory: false, workProjection: 'summary' as const };
        const query = normalizeUsageQuery(input);
        const batch: UsageQueryBatchResult = { v: 1, results: [{ key: 'usage', requestedQuery: query,
            shownQuery: query, sources: [], pending: false }] };
        const content = createUsageQueryResourceContent(batch);
        const updatedBatch = { ...batch, results: batch.results.map(result => ({ ...result, pending: true })) };
        const updatedContent = createUsageQueryResourceContent(updatedBatch);
        const admitted = new WeakMap([[content, batch], [updatedContent, updatedBatch]]);
        let currentContent = content;
        const store = createPluginUiResourceStore({ client: {
            contentIdentity: value => admitted.get(value),
            readResource: async () => currentContent,
        } });
        const events: PluginUiResourceSubscriptionEventV1[] = [];
        const context = { pluginId: 'acme.preview', hostResourceStore: store };
        const read = createPluginSurfaceResourceReadHandler(context);
        const watch = createPluginSurfaceResourceWatchHandlers({ ...context, deliver: event => { events.push(event); } });
        const resource = { hostRead: 'usage.query' as const, input: { queries: [input] } };
        try {
            await expect(read({ requestId: 'read', method: 'readResource', payload: { resource } }))
                .resolves.toMatchObject({ contentType: 'application/json', digest: content.digest });
            await expect(watch.watchResource({ requestId: 'watch', method: 'watchResource',
                payload: { resource, subscriptionId: 'usage-watch' } }))
                .resolves.toEqual({ digest: content.digest, subscriptionId: 'usage-watch' });

            const entry = store.getEntry(resource);
            currentContent = updatedContent;
            await entry.refresh();
            await entry.refresh();
            expect(events).toEqual([
                expect.objectContaining({ kind: 'invalidated', digest: updatedContent.digest, subscriptionId: 'usage-watch' }),
            ]);
        } finally {
            watch.dispose();
            store.dispose();
        }
    });

    it('refuses a host watch when the stored digest disagrees with the read value digest', async () => {
        let digest: ResourceDigest = DIGEST_A;
        const content: ResourceContent = {
            contentType: 'application/json',
            get digest() { return digest; },
            get bytes() {
                // The external producer changes its reported digest after the store admits the value.
                digest = DIGEST_B;
                return new TextEncoder().encode('1');
            },
        };
        const store = createPluginUiResourceStore({ client: { readResource: async () => content } });
        const context = { pluginId: 'acme.preview', hostResourceStore: store };
        const read = createPluginSurfaceResourceReadHandler(context);
        const watch = createPluginSurfaceResourceWatchHandlers({ ...context, deliver: () => {} });
        const resource = { hostRead: 'usage.query' as const, input: { queries: [{}] } };
        try {
            await expect(read({ requestId: 'read', method: 'readResource', payload: { resource } }))
                .resolves.toMatchObject({ digest: DIGEST_A });
            await expect(watch.watchResource({ requestId: 'watch', method: 'watchResource',
                payload: { resource, subscriptionId: 'conflicting-digest' } }))
                .resolves.toMatchObject({ code: 'unavailable', diagnostics: ['plugin_resource_digest_invalid'] });
        } finally {
            watch.dispose();
            store.dispose();
        }
    });

    it('refuses an opaque host Resource digest and retires a host watch when its digest becomes invalid', async () => {
        let digest = 'opaque-host-version';
        const store = createPluginUiResourceStore({ pluginId: 'acme.preview', client: {
            readResource: async () => ({ contentType: 'application/json', digest, bytes: new TextEncoder().encode('1') }),
        } });
        const reference = { hostRead: 'usage.query' as const, input: { queries: [{}] } };
        const events: PluginUiResourceSubscriptionEventV1[] = [];
        const handlers = createPluginSurfaceResourceWatchHandlers({ pluginId: 'acme.preview', hostResourceStore: store,
            deliver: event => { events.push(event); } });
        const request = { requestId: 'host-watch', method: 'watchResource', payload: { subscriptionId: 'host-watch', resource: reference } };
        try {
            await expect(handlers.watchResource(request)).resolves.toMatchObject({ code: 'unavailable', diagnostics: ['plugin_resource_digest_invalid'] });
            const entry = store.getEntry(reference);
            digest = DIGEST_A;
            await entry.refresh();
            await expect(handlers.watchResource(request)).resolves.toEqual({ subscriptionId: 'host-watch', digest: DIGEST_A });
            digest = DIGEST_B;
            await entry.refresh();
            expect(events).toEqual([expect.objectContaining({ kind: 'invalidated', digest: DIGEST_B })]);
            digest = 'opaque-next-version';
            await entry.refresh();
            expect(events[1]).toMatchObject({ kind: 'error', code: 'unavailable', diagnostics: ['plugin_resource_digest_invalid'] });
            digest = DIGEST_A;
            await entry.refresh();
            expect(events).toHaveLength(2);
        } finally { handlers.dispose(); store.dispose(); }
    });

    it.each(['opaque', 'missing'] as const)('refuses a %s shared Resource digest at the strict watch crossing without narrowing the generic store', async (kind) => {
        let digest: string | undefined = kind === 'opaque' ? 'opaque-resource-version' : undefined;
        const externalWatches: { signal: AbortSignal; disposed: boolean }[] = [];
        const store = createPluginUiResourceStore({ pluginId: 'acme.preview', client: {
            readResource: async () => {
                const content = { contentType: 'application/json', digest: digest ?? '', bytes: new TextEncoder().encode('1') };
                // This genuine external read boundary also supplies a malformed remote payload; no internal store is mocked.
                if (digest === undefined) Reflect.deleteProperty(content, 'digest');
                return content;
            },
            watchResource: async (_resource, _listener, options) => {
                if (!options?.signal) throw new Error('Expected the actual store-owned external watch signal');
                const watch = { signal: options.signal, disposed: false };
                externalWatches.push(watch);
                return { dispose() { watch.disposed = true; } };
            },
        } });
        const daemon = createFakeDaemon();
        const client = createPluginContextualResourceWatchClient({ pluginId: 'acme.preview',
            resource: { machineId: 'machine-1', expectedCallerOccurrenceId: 'occurrence-7', store },
            subscriptionIdPrefix: 'shared-digest', transport: daemon.transport });
        const events: Parameters<Parameters<typeof client.watchResource>[1]>[0][] = [];
        const entry = store.getEntry('live-status');
        let subscription: Readonly<{ dispose(): void }> | undefined;
        try {
            await expect(client.watchResource('live-status', event => { events.push(event); }))
                .rejects.toMatchObject({ code: 'plugin_resource_digest_invalid', retryable: false });
            expect(entry.getSnapshot().digest).toBe(digest);
            expect(entry.getSnapshot().value).toBeDefined();
            expect(events.filter(event => event.kind === 'invalidated')).toHaveLength(0);
            expect(externalWatches.length).toBeGreaterThan(0);
            expect(externalWatches.every(watch => watch.signal.aborted || watch.disposed)).toBe(true);

            events.length = 0;
            digest = DIGEST_A;
            await entry.refresh();
            expect(events).toHaveLength(0);
            subscription = await client.watchResource('live-status', event => { events.push(event); });
            expect(subscription).toMatchObject({ admittedDigest: DIGEST_A });
            await vi.waitFor(() => { expect(externalWatches.filter(watch => !watch.signal.aborted && !watch.disposed)).toHaveLength(1); });
            events.length = 0;
            digest = DIGEST_B;
            await entry.refresh();
            expect(events).toEqual([expect.objectContaining({ kind: 'invalidated', digest: DIGEST_B })]);

            digest = kind === 'opaque' ? 'next-opaque-version' : undefined;
            await entry.refresh();
            expect(events).toHaveLength(2);
            expect(events[1]).toMatchObject({ kind: 'error', code: 'unavailable', diagnostics: ['plugin_resource_digest_invalid'] });
            expect(entry.getSnapshot().digest).toBe(digest);
            expect(entry.getSnapshot().value).toBeDefined();
            expect(externalWatches.every(watch => watch.signal.aborted || watch.disposed)).toBe(true);
            events.length = 0;
            digest = DIGEST_A;
            await entry.refresh();
            expect(events).toHaveLength(0);
            subscription = await client.watchResource('live-status', event => { events.push(event); });
            expect(subscription).toMatchObject({ admittedDigest: DIGEST_A });
            expect(daemon.opens).toHaveLength(0);
        } finally { subscription?.dispose(); store.dispose(); }
        expect(externalWatches.every(watch => watch.signal.aborted || watch.disposed)).toBe(true);
    });

    it('suspends the actual daemon pump for a retained authored Resource and resumes fresh', async () => {
        const daemon = createFakeDaemon();
        const mounted = await createMountedSurface(daemon);
        let digest = DIGEST_A;
        // Only snapshot RPC bytes are supplied at the external host boundary;
        // subscription admission, registry, store and long-poll pump stay real.
        const hostApi = { ...mounted.adapter.api, readResource: async () => ({
            contentType: 'application/json', digest, bytes: new TextEncoder().encode('1'),
        }) };
        let snapshot: PluginUiResourceSnapshot | undefined;
        function Probe() { snapshot = useLivePluginResource('live-status').resource; return null; }
        const content = (active?: boolean) => createElement(PluginHostApiProviderInternal, {
            hostApi, mountedPluginId: 'acme.preview',
            ...(active === undefined ? {} : { surfaceActivity: { active } }),
        }, createElement(Probe));
        let tree: renderer.ReactTestRenderer | undefined;
        try {
            await act(async () => { tree = renderer.create(content(true)); });
            await vi.waitFor(() => { expect(daemon.nextSignals).toHaveLength(1); });
            const value = snapshot?.value;
            expect(value).toBeDefined();
            await act(async () => { tree?.update(content(false)); });
            expect(daemon.nextSignals[0]?.aborted).toBe(true);
            await vi.waitFor(() => { expect(daemon.closes).toHaveLength(1); });
            expect(snapshot?.value).toBe(value);
            digest = DIGEST_B;
            daemon.setOpenResult({ supported: true, result: { ok: true, subscriptionId: 'replaced', digest } });
            await act(async () => { tree?.update(content(true)); });
            await vi.waitFor(() => { expect(daemon.nextSignals).toHaveLength(2); });
            expect(daemon.nextSignals[1]?.aborted).toBe(false);
            expect(snapshot?.digest).toBe(DIGEST_B);
            expect(daemon.opens[1]?.subscriptionId).not.toBe(daemon.opens[0]?.subscriptionId);
            await act(async () => { tree?.update(content()); });
            expect(daemon.nextSignals).toHaveLength(2);
        } finally {
            await act(async () => { tree?.unmount(); });
            mounted.unsubscribe();
            mounted.controller.dispose();
        }
    });

    it('keeps a Session watch under the exact contextual Resource binding', async () => {
        const daemon = createFakeDaemon();
        const client = createPluginContextualResourceWatchClient({
            pluginId: 'acme.preview',
            resource: {
                machineId: 'machine-1',
                serverId: null,
                expectedCallerOccurrenceId: 'occurrence-7',
                context: { kind: 'session', sessionId: 'session-a' },
            },
            subscriptionIdPrefix: 'transcript-activity:session-a',
            transport: daemon.transport,
        });

        const subscription = await client.watchResource(
            'live-status',
            () => undefined,
        );

        try {
            expect(daemon.opens).toEqual([expect.objectContaining({
                resource: { pluginId: 'acme.preview', localId: 'live-status' },
                context: { kind: 'session', sessionId: 'session-a' },
            })]);
            expect(subscription).toMatchObject({ admittedDigest: DIGEST_A });
        } finally {
            subscription.dispose();
            await vi.waitFor(() => { expect(daemon.closes).toEqual([daemon.opens[0]!.subscriptionId]); });
        }
    });

    it('aborts a parked contextual Resource poll when its subscriber disposes', async () => {
        const daemon = createFakeDaemon();
        const client = createPluginContextualResourceWatchClient({
            pluginId: 'acme.preview',
            resource: {
                machineId: 'machine-1',
                serverId: null,
                expectedCallerOccurrenceId: 'occurrence-7',
                context: { kind: 'session', sessionId: 'session-a' },
            },
            subscriptionIdPrefix: 'transcript-activity:session-a',
            transport: daemon.transport,
        });

        const subscription = await client.watchResource('live-status', () => undefined);
        await vi.waitFor(() => { expect(daemon.nextSignals).toHaveLength(1); });
        const [signal] = daemon.nextSignals;
        expect(signal?.aborted).toBe(false);

        subscription.dispose();

        // The caller's disposal must synchronously abort the parked long poll;
        // the close RPC remains the daemon-side subscription cleanup.
        expect(signal?.aborted).toBe(true);
        await vi.waitFor(() => { expect(daemon.closes).toEqual([daemon.opens[0]!.subscriptionId]); });
        expect(daemon.opens).toHaveLength(1);
    });

    it('aborts a contextual Resource reconnect backoff when its subscriber disposes', async () => {
        const daemon = createFakeDaemon();
        const backoffStarted = (() => {
            let resolve!: (signal: AbortSignal | undefined) => void;
            return {
                promise: new Promise<AbortSignal | undefined>((nextResolve) => { resolve = nextResolve; }),
                resolve,
            };
        })();
        let backoffAbortCount = 0;
        const client = createPluginContextualResourceWatchClient({
            pluginId: 'acme.preview',
            resource: {
                machineId: 'machine-1',
                serverId: null,
                expectedCallerOccurrenceId: 'occurrence-7',
                context: { kind: 'session', sessionId: 'session-a' },
            },
            subscriptionIdPrefix: 'transcript-activity:session-a',
            transport: daemon.transport,
            delayMs: (_ms, signal?: AbortSignal) => new Promise<void>((resolve) => {
                backoffStarted.resolve(signal);
                signal?.addEventListener('abort', () => {
                    backoffAbortCount += 1;
                    resolve();
                }, { once: true });
            }),
        });
        let subscription: Readonly<{ dispose(): void }> | undefined;
        try {
            subscription = await client.watchResource('live-status', () => undefined);
            await vi.waitFor(() => { expect(daemon.nextSignals).toHaveLength(1); });

            await daemon.answerNext({ supported: false, reason: 'error' });
            const backoffSignal = await backoffStarted.promise;

            // Retiring the mounted subscription must cancel a pending reconnect
            // wait immediately. Otherwise an abandoned timer remains live until
            // its backoff expires even though the Resource store is disposed.
            expect(backoffSignal).toBeDefined();
            subscription.dispose();
            expect(backoffSignal?.aborted).toBe(true);
            expect(backoffAbortCount).toBe(1);
        } finally {
            subscription?.dispose();
        }
    });

    it('binds selected input to a native Resource watch and exposes its admitted subscription id', async () => {
        const daemon = createFakeDaemon();
        const mounted = await createMountedSurface(daemon, TARGETED_RESOURCE_CONTEXT);
        const input = { reviewId: 'selected-review' };
        const subscription = await mounted.adapter.api.watchResource(
            'live-status',
            () => undefined,
            { input },
        );

        expect(daemon.opens).toEqual([expect.objectContaining({
            resource: { pluginId: 'acme.preview', localId: 'live-status' },
            context: { ...TARGETED_RESOURCE_CONTEXT, launchInput: input },
        })]);
        expect(subscription.subscriptionId).toBe(daemon.opens[0]!.subscriptionId);

        subscription.dispose();
        await vi.waitFor(() => { expect(daemon.closes).toEqual([daemon.opens[0]!.subscriptionId]); });
        mounted.unsubscribe();
        mounted.controller.dispose();
    });

    it('aborts a targeted Resource watch when its host context retires', async () => {
        const daemon = createFakeDaemon();
        const mounted = await createMountedSurface(daemon, TARGETED_RESOURCE_CONTEXT);
        await mounted.adapter.api.watchResource(
            'live-status',
            () => undefined,
        );
        await vi.waitFor(() => { expect(daemon.nextSignals).toHaveLength(1); });
        const [signal] = daemon.nextSignals;

        // A same-mount A→B launch-input replacement retires the old bound
        // controller. Its existing watch owner must cancel the parked poll
        // rather than let B inherit or receive A's invalidation.
        mounted.controller.dispose();

        expect(signal?.aborted).toBe(true);
        await vi.waitFor(() => { expect(daemon.closes).toEqual([daemon.opens[0]!.subscriptionId]); });
        // The retired controller already owns and closed this subscription; a
        // second public unsubscribe would correctly reject as stale.
        mounted.unsubscribe();
    });

    it('aborts a targeted Resource watch establishment when its host context retires', async () => {
        const daemon = createFakeDaemon();
        daemon.parkOpen();
        const mounted = await createMountedSurface(daemon, TARGETED_RESOURCE_CONTEXT);
        const pending = mounted.adapter.api.watchResource(
            'live-status',
            () => undefined,
        );
        await vi.waitFor(() => { expect(daemon.openSignals).toHaveLength(1); });

        mounted.controller.dispose();

        expect(daemon.openSignals[0]).toBeDefined();
        expect(daemon.openSignals[0]?.aborted).toBe(true);
        await expect(pending).rejects.toMatchObject({ code: 'unavailable' });
        mounted.unsubscribe();
    });

    it('composes the mount lifetime with an author cancellation while establishing, without AbortSignal.any', async () => {
        // The mount lifetime and an author-held signal are both live here, which
        // is the only path that has to compose two signals. `AbortSignal.any` is
        // a browser-only static, so the composition may not depend on it.
        const daemon = createFakeDaemon();
        daemon.parkOpen();
        const mounted = await createMountedSurface(daemon, TARGETED_RESOURCE_CONTEXT);
        const author = new AbortController();
        const anyDescriptor = Object.getOwnPropertyDescriptor(AbortSignal, 'any');
        Object.defineProperty(AbortSignal, 'any', { configurable: true, value: undefined });

        try {
            const pending = mounted.adapter.api.watchResource(
                'live-status',
                () => undefined,
                { signal: author.signal },
            );
            await vi.waitFor(() => { expect(daemon.openSignals).toHaveLength(1); });
            // A composition that simply forwarded the mount lifetime would already
            // be aborted-free here and would stay so after the author cancels.
            expect(daemon.openSignals[0]).toBeDefined();
            expect(daemon.openSignals[0]?.aborted).toBe(false);

            author.abort();

            expect(daemon.openSignals[0]?.aborted).toBe(true);
            await expect(pending).rejects.toMatchObject({ code: 'unavailable' });
        } finally {
            if (anyDescriptor) Object.defineProperty(AbortSignal, 'any', anyDescriptor);
            else Reflect.deleteProperty(AbortSignal, 'any');
            mounted.unsubscribe();
            mounted.controller.dispose();
        }
    });

    it('delivers a daemon invalidation to the author listener through the public host API', async () => {
        const daemon = createFakeDaemon();
        const mounted = await createMountedSurface(daemon);
        const events: ResourceSubscriptionEvent[] = [];

        expect(mounted.controller.hostApi.installedMethods).toContain('watchResource');
        expect(mounted.adapter.api.version().methods).toContain('watchResource');

        const subscription = await mounted.adapter.api.watchResource(
            'live-status',
            (event) => { events.push(event); },
        );
        // The establishment carried the caller-scoped reference the daemon
        // expects — never the declarative session-resource-target vocabulary.
        expect(daemon.opens).toHaveLength(1);
        expect(daemon.opens[0]?.resource).toEqual({ pluginId: 'acme.preview', localId: 'live-status' });
        expect(daemon.opens[0]).not.toHaveProperty('context');

        await daemon.answerNext({
            supported: true,
            result: {
                ok: true,
                status: 'event',
                event: { version: 1, subscriptionId: daemon.opens[0]!.subscriptionId, kind: 'invalidated', digest: DIGEST_B },
            },
        });

        await vi.waitFor(() => { expect(events).toHaveLength(1); });
        expect(events[0]).toMatchObject({ kind: 'invalidated', digest: DIGEST_B });

        subscription.dispose();
        await vi.waitFor(() => { expect(daemon.closes).toEqual([daemon.opens[0]!.subscriptionId]); });
        mounted.unsubscribe();
        mounted.controller.dispose();
    });

    it('does not advertise watchResource on a mount that cannot address the daemon', async () => {
        const { createBoundPluginSurfaceController } = await import('./boundPluginSurfaceController');
        const controller = createBoundPluginSurfaceController({
            facts: {
                pluginId: surfaceContext.pluginId,
                contributionId: surfaceContext.contributionId,
                surfaceId: surfaceContext.surfaceId,
                placement: surfaceContext.placement,
                platform: surfaceContext.platform,
                channel: surfaceContext.channel,
                accountLifetime: CURRENT_ACCOUNT_LIFETIME,
                interactionEnabled: true,
                daemonInteractionEnabled: false,
            },
        });
        expect(controller.hostApi.installedMethods).not.toContain('watchResource');
        // Negative control: the mount is otherwise interactive.
        expect(controller.hostApi.installedMethods).toContain('executeAction');
        controller.dispose();
    });

    it('rejects a cross-plugin subscription before any daemon call', async () => {
        const daemon = createFakeDaemon();
        const mounted = await createMountedSurface(daemon);
        await expect(mounted.adapter.api.watchResource(
            { pluginId: 'other.plugin', localId: 'live-status' },
            () => undefined,
        )).rejects.toMatchObject({ code: 'unavailable' });
        expect(daemon.opens).toHaveLength(0);
        // Positive control: the owning plugin's own reference is admitted.
        await expect(mounted.adapter.api.watchResource(
            { pluginId: 'acme.preview', localId: 'live-status' },
            () => undefined,
        )).resolves.toMatchObject({ dispose: expect.any(Function) });
        mounted.unsubscribe();
        mounted.controller.dispose();
    });

    it('rejects establishment when the daemon refuses, without leaving a subscription behind', async () => {
        const daemon = createFakeDaemon();
        daemon.setOpenResult({
            supported: true,
            result: { ok: false, code: 'plugin_resource_watch_unavailable', reason: 'not_found' },
        });
        const mounted = await createMountedSurface(daemon);
        await expect(mounted.adapter.api.watchResource('packaged-doc', () => undefined))
            .rejects.toMatchObject({ code: 'plugin_resource_watch_unavailable' });
        expect(daemon.closes).toHaveLength(0);
        mounted.unsubscribe();
        mounted.controller.dispose();
    });

    it('preserves retryability from initial watch admission for the Resource-store recovery owner', async () => {
        const daemon = createFakeDaemon();
        daemon.setOpenResult({ supported: false, reason: 'error' });
        const transientClient = createPluginContextualResourceWatchClient({
            pluginId: 'acme.preview',
            resource: { machineId: 'machine-1', serverId: null, expectedCallerOccurrenceId: 'occurrence-7' },
            subscriptionIdPrefix: 'initial-open-transient',
            transport: daemon.transport,
        });

        await expect(transientClient.watchResource('live-status', () => undefined)).rejects.toMatchObject({
            code: 'plugin_resource_transport_error',
            retryable: true,
        });

        // A current declaration can be temporarily unavailable at the daemon
        // Resource owner. This is distinct from a missing declaration: the
        // generic Resource store must be allowed to retry the former without
        // making the latter look like a transport outage.
        const unavailableDaemon = createFakeDaemon();
        unavailableDaemon.setOpenResult({
            supported: true,
            result: {
                ok: false,
                code: 'plugin_resource_session_access_unavailable',
                reason: 'unavailable',
            },
        });
        const unavailableClient = createPluginContextualResourceWatchClient({
            pluginId: 'acme.preview',
            resource: { machineId: 'machine-1', serverId: null, expectedCallerOccurrenceId: 'occurrence-7' },
            subscriptionIdPrefix: 'initial-open-unavailable',
            transport: unavailableDaemon.transport,
        });

        await expect(unavailableClient.watchResource('live-status', () => undefined)).rejects.toMatchObject({
            code: 'plugin_resource_session_access_unavailable',
            retryable: true,
        });

        const undeclaredDaemon = createFakeDaemon();
        undeclaredDaemon.setOpenResult({
            supported: true,
            result: {
                ok: false,
                code: 'plugin_resource_not_found',
                reason: 'not_found',
            },
        });
        const undeclaredClient = createPluginContextualResourceWatchClient({
            pluginId: 'acme.preview',
            resource: { machineId: 'machine-1', serverId: null, expectedCallerOccurrenceId: 'occurrence-7' },
            subscriptionIdPrefix: 'initial-open-undeclared',
            transport: undeclaredDaemon.transport,
        });

        await expect(undeclaredClient.watchResource('live-status', () => undefined)).rejects.toMatchObject({
            code: 'plugin_resource_not_found',
            retryable: false,
        });

        const terminalDaemon = createFakeDaemon();
        terminalDaemon.setOpenResult({ supported: false, reason: 'not-supported' });
        const terminalClient = createPluginContextualResourceWatchClient({
            pluginId: 'acme.preview',
            resource: { machineId: 'machine-1', serverId: null, expectedCallerOccurrenceId: 'occurrence-7' },
            subscriptionIdPrefix: 'initial-open-terminal',
            transport: terminalDaemon.transport,
        });

        await expect(terminalClient.watchResource('live-status', () => undefined)).rejects.toMatchObject({
            code: 'plugin_resource_transport_not_supported',
            retryable: false,
        });
        expect(daemon.opens).toHaveLength(1);
        expect(unavailableDaemon.opens).toHaveLength(1);
        expect(undeclaredDaemon.opens).toHaveLength(1);
        expect(terminalDaemon.opens).toHaveLength(1);
    });

    it('resynchronizes through a re-open when the daemon no longer knows the subscription', async () => {
        const daemon = createFakeDaemon();
        const mounted = await createMountedSurface(daemon);
        const events: ResourceSubscriptionEvent[] = [];
        await mounted.adapter.api.watchResource('live-status', (event) => { events.push(event); });

        // The daemon restarted: the poll comes back with a subscription it does
        // not know. The mount must re-open and compare, not go quiet.
        daemon.setOpenResult({
            supported: true,
            result: { ok: true, subscriptionId: 'unused', digest: DIGEST_B },
        });
        await daemon.answerNext({
            supported: true,
            result: { ok: false, code: 'plugin_resource_subscription_unknown', reason: 'unknown_subscription' },
        });

        await vi.waitFor(() => { expect(daemon.opens.length).toBeGreaterThan(1); }, { timeout: 5_000 });
        await vi.waitFor(() => { expect(events).toHaveLength(1); }, { timeout: 5_000 });
        // Last known good was DIGEST_A; the re-open observed DIGEST_B, so the
        // observer is told to re-read rather than being left silently stale.
        expect(events[0]).toMatchObject({ kind: 'invalidated', digest: DIGEST_B });
        mounted.unsubscribe();
        mounted.controller.dispose();
    });

    it('terminates the subscription when the generation the mount is bound to is replaced', async () => {
        const daemon = createFakeDaemon();
        const mounted = await createMountedSurface(daemon);
        const events: ResourceSubscriptionEvent[] = [];
        await mounted.adapter.api.watchResource('live-status', (event) => { events.push(event); });

        await daemon.answerNext({
            supported: true,
            result: { ok: false, code: 'plugin_occurrence_stale', reason: 'stale_occurrence' },
        });

        await vi.waitFor(() => { expect(events).toHaveLength(1); });
        expect(events[0]).toMatchObject({ kind: 'error', code: 'expired_resource' });
        // A terminal arm is not retried: the mount does not re-open a generation
        // that no longer exists.
        expect(daemon.opens).toHaveLength(1);
        mounted.unsubscribe();
        mounted.controller.dispose();
    });
});

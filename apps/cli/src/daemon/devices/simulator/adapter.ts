import type {
    ActionExecutorContext,
    AndroidSimulatorAdapterHealthV1,
    IosSimulatorAdapterHealthV1,
    SimulatorDeviceResourceV1,
    SimulatorDeviceOperationV1,
    SimulatorPlatformV1,
    SimulatorPreviewActionResultV1,
    SimulatorPreviewActionTypeV1,
    SimulatorPreviewActionV1,
    SimulatorPreviewSnapshotV1,
} from '@happier-dev/protocol';
import { isPooledSimulatorResourceIdV1 } from '@happier-dev/protocol/devices/simulator/v1';

import type { MachineLiveStreamCaptureAdapter } from '../../peer/mediation/stream/captureAdapter';
import type { SimulatorDeviceOperationResult } from './operations/deviceOperations';
import { createSimulatorPlatformDiagnosticsReader } from './platform/diagnostics';

type MaybePromise<T> = T | Promise<T>;

export type SimulatorPreviewResourceReadResult = Readonly<{
    resources: readonly SimulatorDeviceResourceV1[];
    refreshState: SimulatorPreviewSnapshotV1['refreshState'];
}>;

export type SimulatorPreviewDaemonAdapterDispatchInput = Readonly<{
    event: SimulatorPreviewActionV1;
    resources: readonly SimulatorDeviceResourceV1[];
    context?: ActionExecutorContext;
}>;

export type SimulatorPreviewDaemonAdapterDispatch = (
    input: SimulatorPreviewDaemonAdapterDispatchInput,
) => MaybePromise<SimulatorPreviewActionResultV1 | void>;

export type SimulatorPreviewDaemonAdapter = Readonly<{
    inventoryMode?: 'requested';
    readAttachment?(streamId: string, sourceId: string): Readonly<{
        resource: SimulatorDeviceResourceV1;
        accountId: string;
    }> | undefined;
    listResources(): MaybePromise<SimulatorPreviewResourceReadResult>;
    listDiagnostics(): MaybePromise<readonly Record<string, unknown>[]>;
    dispatchAction: SimulatorPreviewDaemonAdapterDispatch;
    stop(): Promise<void>;
}>;

export type SimulatorPlatformPreviewDispatchInput = Readonly<{
    event: SimulatorPreviewActionV1;
    resources: readonly SimulatorDeviceResourceV1[];
    platformResources: readonly SimulatorDeviceResourceV1[];
    resource: SimulatorDeviceResourceV1 | null;
    context?: ActionExecutorContext;
}>;

export type SimulatorPlatformPreviewAdapter = Readonly<{
    platform: SimulatorPlatformV1;
    listResources(): MaybePromise<SimulatorPreviewResourceReadResult>;
    listDiagnostics(): MaybePromise<readonly Record<string, unknown>[]>;
    dispatchAction(input: SimulatorPlatformPreviewDispatchInput): MaybePromise<SimulatorPreviewActionResultV1 | void>;
    createCaptureAdapter?(resource: SimulatorDeviceResourceV1): MachineLiveStreamCaptureAdapter;
    readAttachmentAccount?(streamId: string, sourceId: string): string | undefined;
    executeDeviceOperation?(operation: SimulatorDeviceOperationV1, context: ActionExecutorContext): Promise<SimulatorDeviceOperationResult>;
    retirementSignal?: AbortSignal;
    stop(): MaybePromise<void>;
}>;

export type SimulatorCaptureAdapterSelection = Readonly<{
    adapter: MachineLiveStreamCaptureAdapter;
    retirementSignal?: AbortSignal;
    hasActiveAttachment?: () => boolean;
}>;

type ComposedSimulatorPreviewAdapter = SimulatorPreviewDaemonAdapter & Readonly<{
    resolveCaptureAdapter(resource: SimulatorDeviceResourceV1): SimulatorCaptureAdapterSelection | null;
    executeDeviceOperation(operation: SimulatorDeviceOperationV1, context: ActionExecutorContext): Promise<SimulatorDeviceOperationResult>;
}>;

export type SimulatorPlatformHealthAdapter = Readonly<{
    platform: SimulatorPlatformV1;
    health(): Promise<IosSimulatorAdapterHealthV1 | AndroidSimulatorAdapterHealthV1>;
}>;

type SimulatorResourceProducer = Readonly<{
    adapter: SimulatorPlatformPreviewAdapter;
    resources: readonly SimulatorDeviceResourceV1[];
}>;

export type CreateSimulatorPreviewDaemonAdapterInput = Readonly<{
    resources?: readonly SimulatorDeviceResourceV1[];
    listResources?: () => Promise<readonly SimulatorDeviceResourceV1[]> | readonly SimulatorDeviceResourceV1[];
    listDiagnostics?: () => Promise<readonly Record<string, unknown>[]> | readonly Record<string, unknown>[];
    dispatchAction?: SimulatorPreviewDaemonAdapterDispatch | null;
    stop?: () => Promise<void> | void;
}>;

function actionEventType(event: SimulatorPreviewActionV1): SimulatorPreviewActionTypeV1 {
    return event.type;
}

function unavailableResult(
    event: SimulatorPreviewActionV1,
    reasonCode = 'simulator_runtime_action_unavailable',
): SimulatorPreviewActionResultV1 {
    return {
        v: 1,
        eventType: actionEventType(event),
        status: 'unavailable',
        reasonCode,
        diagnostics: [],
    };
}

function rejectedResult(
    event: SimulatorPreviewActionV1,
    reasonCode: string,
): SimulatorPreviewActionResultV1 {
    return {
        v: 1,
        eventType: actionEventType(event),
        status: 'rejected',
        reasonCode,
        diagnostics: [],
    };
}

function errorName(error: unknown): string {
    return error instanceof Error ? error.name : 'UnknownError';
}

function isResourceScopedEvent(
    event: SimulatorPreviewActionV1,
): event is Extract<SimulatorPreviewActionV1, { simulatorId: string }> {
    return 'simulatorId' in event;
}

function eventSourceId(event: SimulatorPreviewActionV1): string | null {
    if (event.type === 'simulator.control.send') return event.control.sourceId;
    if ('sourceId' in event && typeof event.sourceId === 'string') return event.sourceId;
    return null;
}

function findResourcesBySimulatorId(
    resources: readonly SimulatorDeviceResourceV1[],
    simulatorId: string,
): readonly SimulatorDeviceResourceV1[] {
    return resources.filter((resource) => resource.simulatorId === simulatorId);
}

function findResourcesBySourceId(
    resources: readonly SimulatorDeviceResourceV1[],
    sourceId: string,
): readonly SimulatorDeviceResourceV1[] {
    return resources.filter((resource) => resource.capture.sourceId === sourceId);
}

function resolveDispatchResource(input: Readonly<{
    event: SimulatorPreviewActionV1;
    resources: readonly SimulatorDeviceResourceV1[];
}>): Readonly<
    | { ok: true; resource: SimulatorDeviceResourceV1 | null }
    | { ok: false; result: SimulatorPreviewActionResultV1 }
> {
    if (input.event.type === 'simulator.devices.list') {
        return { ok: true, resource: null };
    }

    const matches = input.event.type === 'simulator.control.send'
        ? findResourcesBySourceId(input.resources, input.event.control.sourceId)
        : isResourceScopedEvent(input.event)
            ? findResourcesBySimulatorId(input.resources, input.event.simulatorId)
            : [];

    if (matches.length > 1) {
        return {
            ok: false,
            result: rejectedResult(
                input.event,
                input.event.type === 'simulator.control.send'
                    ? 'ambiguous_simulator_source'
                    : 'ambiguous_simulator',
            ),
        };
    }
    const resource = matches[0] ?? null;
    if (!resource) {
        return {
            ok: false,
            result: rejectedResult(
                input.event,
                input.event.type === 'simulator.control.send'
                    ? 'unknown_simulator_source'
                    : 'unknown_simulator',
            ),
        };
    }

    const sourceId = eventSourceId(input.event);
    if (sourceId && resource.capture.sourceId !== sourceId) {
        return {
            ok: false,
            result: rejectedResult(input.event, 'unknown_simulator_source'),
        };
    }
    if (input.event.type !== 'simulator.sideband.request' && resource.capture.status === 'unavailable') {
        return {
            ok: false,
            result: rejectedResult(input.event, resource.capture.reasonCode),
        };
    }
    return { ok: true, resource };
}

export function createSimulatorPreviewDaemonAdapter(
    input: CreateSimulatorPreviewDaemonAdapterInput = {},
): SimulatorPreviewDaemonAdapter {
    let stopPromise: Promise<void> | null = null;
    return Object.freeze({
        listResources: async () => ({
            refreshState: 'idle' as const,
            resources: await (input.listResources?.() ?? input.resources ?? []),
        }),
        listDiagnostics: input.listDiagnostics ?? (() => []),
        dispatchAction: input.dispatchAction ?? (() => undefined),
        stop: async () => {
            stopPromise ??= Promise.resolve(input.stop?.()).then(() => undefined);
            await stopPromise;
        },
    });
}

export function createComposedSimulatorPreviewAdapter(input: Readonly<{
    platforms: readonly SimulatorPlatformPreviewAdapter[];
    loadPools?: () => Promise<readonly SimulatorPlatformPreviewAdapter[]>;
    executeUnlistedLocalDeviceOperation?: SimulatorPlatformPreviewAdapter['executeDeviceOperation'];
}>): ComposedSimulatorPreviewAdapter {
    let stopPromise: Promise<void> | null = null;
    let lastResourceDiagnostics: readonly Record<string, unknown>[] = [];
    let producers = new Map<string, SimulatorResourceProducer>();
    let deviceProducers = new Map<string, SimulatorPlatformPreviewAdapter | null>();
    const attachments = new Map<string, Readonly<{
        resource: SimulatorDeviceResourceV1;
        producer: SimulatorResourceProducer;
    }>>();
    let activePools: readonly SimulatorPlatformPreviewAdapter[] = [];
    const readAttachment = (streamId: string, sourceId: string) => {
        const attachment = attachments.get(streamId);
        return attachment?.resource.capture.sourceId === sourceId ? attachment : undefined;
    };

    return Object.freeze({
        inventoryMode: 'requested',
        listResources: async () => {
            const resources: SimulatorDeviceResourceV1[] = [];
            const diagnostics: Record<string, unknown>[] = [];
            const nextProducers = new Map<string, SimulatorResourceProducer>();
            const nextDeviceProducers = new Map<string, SimulatorPlatformPreviewAdapter | null>();
            let refreshState: SimulatorPreviewResourceReadResult['refreshState'] = 'idle';
            const listAdapters = (adapters: readonly SimulatorPlatformPreviewAdapter[]) =>
                Promise.allSettled(adapters.map(async adapter => adapter.listResources()));
            const localResults = listAdapters(input.platforms);
            const pools = await input.loadPools?.().catch(() => {
                refreshState = 'error';
                diagnostics.push({ code: 'simulator_pool_adapters_unavailable' });
                return [];
            }) ?? [];
            const adapters = [...input.platforms, ...pools];
            activePools = pools;
            const [local, pooled] = await Promise.all([localResults, listAdapters(pools)]);
            const results = [...local, ...pooled];

            results.forEach((result, index) => {
                const adapter = adapters[index];
                if (!adapter) return;
                if (result.status === 'rejected') {
                    refreshState = 'error';
                    diagnostics.push({
                        platform: adapter.platform,
                        code: 'simulator_platform_resources_unavailable',
                        errorName: errorName(result.reason),
                    });
                    return;
                }
                if (result.value.refreshState === 'error') refreshState = 'error';
                const adapterResources = result.value.resources;
                for (const resource of adapterResources) {
                    resources.push(resource);
                    nextProducers.set(resource.simulatorId, { adapter, resources: adapterResources });
                    const deviceKey = `${resource.platform}:${resource.deviceId}`;
                    nextDeviceProducers.set(deviceKey, nextDeviceProducers.has(deviceKey) ? null : adapter);
                }
            });
            producers = nextProducers;
            deviceProducers = nextDeviceProducers;
            lastResourceDiagnostics = diagnostics;
            return { resources, refreshState };
        },
        listDiagnostics: async () => {
            const diagnostics: Record<string, unknown>[] = [...lastResourceDiagnostics];
            const adapters = [...input.platforms, ...activePools];
            const results = await Promise.allSettled(adapters.map(async (platform) => ({
                platform: platform.platform,
                diagnostics: await platform.listDiagnostics(),
            })));

            results.forEach((result, index) => {
                const platform = adapters[index]?.platform ?? 'unknown';
                if (result.status === 'rejected') {
                    diagnostics.push({
                        platform,
                        code: 'simulator_platform_diagnostics_unavailable',
                        errorName: errorName(result.reason),
                    });
                    return;
                }
                diagnostics.push(...result.value.diagnostics);
            });
            return diagnostics;
        },
        readAttachment: (streamId, sourceId) => {
            const attachment = readAttachment(streamId, sourceId);
            const accountId = attachment?.producer.adapter.readAttachmentAccount?.(streamId, sourceId);
            return attachment && accountId ? { resource: attachment.resource, accountId } : undefined;
        },
        resolveCaptureAdapter: (resource) => {
            const producer = producers.get(resource.simulatorId);
            const adapter = producer?.adapter.createCaptureAdapter?.(resource);
            if (!producer || !adapter) return null;
            const retirementSignal = producer.adapter.retirementSignal;
            if (!resource.pool) return { adapter, retirementSignal };
            const attachment = { resource, producer };
            const streamIds = new Set<string>();
            return {
                retirementSignal,
                hasActiveAttachment: () => streamIds.size > 0,
                adapter: {
                    async start(capture) {
                        if (producers.get(resource.simulatorId)?.adapter !== producer.adapter) {
                            return { ok: false, reasonCode: 'capture_source_unavailable' };
                        }
                        const started = await adapter.start(capture);
                        if (!started.ok) return started;
                        attachments.set(capture.streamId, attachment);
                        streamIds.add(capture.streamId);
                        return { ...started, session: {
                            ...started.session,
                            stop() {
                                attachments.delete(capture.streamId);
                                streamIds.delete(capture.streamId);
                                return started.session.stop();
                            },
                        } };
                    },
                },
            };
        },
        executeDeviceOperation: async (operation, context) => {
            const pooled = isPooledSimulatorResourceIdV1(operation.deviceId);
            const attachedProducer = pooled
                ? [...attachments.values()].find(({ resource }) => resource.deviceId === operation.deviceId
                    && resource.platform === operation.platform)?.producer.adapter
                : undefined;
            const owner = attachedProducer ?? deviceProducers.get(`${operation.platform}:${operation.deviceId}`);
            // Existing typed native operations can address a raw simctl UDID,
            // ADB serial or configured AVD before the picker has requested inventory.
            if (owner === undefined && !pooled
                && input.executeUnlistedLocalDeviceOperation) return await input.executeUnlistedLocalDeviceOperation(operation, context);
            return owner?.executeDeviceOperation?.(operation, context) ?? {
                ok: false, errorCode: 'simulator_device_operations_unavailable', step: operation.operation,
            };
        },
        dispatchAction: async ({ event, resources, context }) => {
            const attachment = event.type === 'simulator.control.send'
                ? readAttachment(event.control.streamId, event.control.sourceId) : undefined;
            const resolved = attachment ? { ok: true as const, resource: attachment.resource }
                : resolveDispatchResource({ event, resources });
            if (!resolved.ok) return resolved.result;

            const resource = resolved.resource;
            if (!resource) return unavailableResult(event);

            const producer = attachment?.producer ?? producers.get(resource.simulatorId);
            if (!producer) return unavailableResult(event, 'simulator_platform_adapter_unavailable');

            try {
                return await producer.adapter.dispatchAction({
                    event,
                    resources,
                    platformResources: producer.resources,
                    resource,
                    ...(context ? { context } : {}),
                });
            } catch (error) {
                return unavailableResult(event, 'simulator_platform_dispatch_failed');
            }
        },
        stop: async () => {
            stopPromise ??= Promise.allSettled(input.platforms.map(async (platform) => {
                await platform.stop();
            })).then(() => undefined);
            await stopPromise;
        },
    });
}

export function createHealthBackedSimulatorPlatformPreviewAdapter(
    adapter: SimulatorPlatformHealthAdapter,
): SimulatorPlatformPreviewAdapter {
    const listDiagnostics = createSimulatorPlatformDiagnosticsReader([adapter]);
    return Object.freeze({
        platform: adapter.platform,
        listResources: () => ({ resources: [], refreshState: 'idle' as const }),
        listDiagnostics,
        dispatchAction: async ({ event }) => {
            const health = await adapter.health();
            if (health.status === 'unavailable') {
                return unavailableResult(event, health.reasonCode);
            }
            return unavailableResult(event, 'simulator_platform_action_unimplemented');
        },
        stop: async () => {},
    });
}

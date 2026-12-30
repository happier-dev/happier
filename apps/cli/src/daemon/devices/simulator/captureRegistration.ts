import { isDeepStrictEqual } from 'node:util';
import { simulatorCaptureStreamFamilyV1 } from '@happier-dev/protocol/devices/simulator/v1';
import { BACKED_SIMULATOR_SIDEBAND_KINDS_V1 } from '@happier-dev/protocol/devices/simulator/actionBuilders';
import type { MachineLiveStreamCaptureSourceV1, SimulatorCaptureCapabilitiesV1, SimulatorDeviceResourceV1 } from '@happier-dev/protocol';

import type { MachineLiveStreamCaptureAdapter } from '../../peer/mediation/stream/captureAdapter';
import type { MachineLiveStreamCaptureRegistry } from '../../peer/mediation/stream/captureRegistry';
import type { SimulatorCaptureAdapterSelection, SimulatorPreviewResourceReadResult } from './adapter';
import type { SimulatorInputLeaseManager } from './lease';

export type SimulatorCaptureRegistrationDiagnostic = Readonly<{
    reasonCode: string;
    platform?: SimulatorDeviceResourceV1['platform'];
    simulatorId?: string;
    sourceId?: string;
    errorName?: string;
}>;

export type SimulatorCaptureRegistrationReconcileResult = Readonly<{
    registered: readonly string[];
    unregistered: readonly string[];
    diagnostics: readonly SimulatorCaptureRegistrationDiagnostic[];
}>;

export type SimulatorCaptureRegistryReconciler = Readonly<{
    reconcile(
        read: SimulatorPreviewResourceReadResult,
        retireInputLease?: SimulatorInputLeaseManager['retireAttachment'],
    ): SimulatorCaptureRegistrationReconcileResult;
    stop(): SimulatorCaptureRegistrationReconcileResult;
}>;

export type CreateSimulatorCaptureRegistryReconcilerInput = Readonly<{
    registry: MachineLiveStreamCaptureRegistry;
    createAdapter(resource: SimulatorDeviceResourceV1): MachineLiveStreamCaptureAdapter | SimulatorCaptureAdapterSelection | null;
    maxFramesPerSecond?: number;
}>;

function errorName(error: unknown): string {
    return error instanceof Error ? error.name : 'UnknownError';
}

function isCaptureAvailable(
    resource: SimulatorDeviceResourceV1,
): resource is SimulatorDeviceResourceV1 & {
    capture: SimulatorCaptureCapabilitiesV1;
} {
    return resource.capture.status !== 'unavailable' && !resource.unavailableReason;
}

function capabilitiesForResource(
    resource: SimulatorDeviceResourceV1 & { capture: SimulatorCaptureCapabilitiesV1 },
    maxFramesPerSecond: number,
): MachineLiveStreamCaptureSourceV1 {
    return {
        v: 1,
        sourceId: resource.capture.sourceId,
        sourceKind: 'simulator',
        displayName: resource.displayName,
        supportedCodecs: resource.capture.supportedCodecs,
        maxFramesPerSecond,
        inputMode: resource.capture.inputMode,
        sidebands: [...BACKED_SIMULATOR_SIDEBAND_KINDS_V1],
        health: { status: 'available' },
    };
}

export function createSimulatorCaptureRegistryReconciler(
    input: CreateSimulatorCaptureRegistryReconcilerInput,
): SimulatorCaptureRegistryReconciler {
    const managedResources = new Map<string, Readonly<{
        registration: Readonly<{
            platform: SimulatorDeviceResourceV1['platform'];
            simulatorId: string;
            deviceId: string;
            pooled: boolean;
            capabilities: MachineLiveStreamCaptureSourceV1;
        }>;
        retirementSignal?: AbortSignal;
        hasActiveAttachment?: () => boolean;
    }>>();
    const maxFramesPerSecond = input.maxFramesPerSecond ?? 30;

    const unregisterMissing = (nextSourceIds: ReadonlySet<string>, stopping = false): readonly string[] => {
        const unregistered: string[] = [];
        for (const [sourceId, managed] of managedResources) {
            if (nextSourceIds.has(sourceId) || (!stopping && managed.hasActiveAttachment?.())) continue;
            input.registry.unregister(sourceId);
            managedResources.delete(sourceId);
            unregistered.push(sourceId);
        }
        return unregistered;
    };

    return Object.freeze({
        reconcile: (read, retireInputLease) => {
            const registered: string[] = [];
            const diagnostics: SimulatorCaptureRegistrationDiagnostic[] = [];
            const nextSourceIds = new Set<string>();

            for (const resource of read.resources) {
                if (!isCaptureAvailable(resource)) continue;

                const sourceId = resource.capture.sourceId;
                const registration = {
                    platform: resource.platform,
                    simulatorId: resource.simulatorId,
                    deviceId: resource.deviceId,
                    pooled: resource.pool !== undefined,
                    capabilities: capabilitiesForResource(resource, maxFramesPerSecond),
                };
                // Re-registering retires the active capture. Compare the adapter's identity
                // and published capabilities so refreshed input discovery keeps that capture.
                const existing = managedResources.get(sourceId);
                if (existing && !existing.retirementSignal?.aborted
                    && (existing.hasActiveAttachment?.() || isDeepStrictEqual(existing.registration, registration))) {
                    nextSourceIds.add(sourceId);
                    registered.push(sourceId);
                    continue;
                }

                let selection: SimulatorCaptureAdapterSelection | null;
                try {
                    const selected = input.createAdapter(resource);
                    selection = selected && ('adapter' in selected ? selected : { adapter: selected });
                } catch (error) {
                    diagnostics.push({
                        reasonCode: 'simulator_capture_adapter_unavailable',
                        platform: resource.platform,
                        simulatorId: resource.simulatorId,
                        sourceId,
                        errorName: errorName(error),
                    });
                    continue;
                }
                if (!selection || selection.retirementSignal?.aborted) continue;

                const streamFamily = simulatorCaptureStreamFamilyV1(sourceId);
                if (!streamFamily) {
                    diagnostics.push({
                        reasonCode: 'simulator_capture_source_invalid',
                        platform: resource.platform,
                        simulatorId: resource.simulatorId,
                        sourceId,
                    });
                    continue;
                }

                const captureAdapter = selection.adapter;
                const adapter: MachineLiveStreamCaptureAdapter = retireInputLease ? {
                    async start(capture) {
                        const started = await captureAdapter.start(capture);
                        if (!started.ok) return started;
                        return {
                            ...started,
                            session: {
                                ...started.session,
                                stop() {
                                    retireInputLease({ streamId: capture.streamId, sourceId });
                                    return started.session.stop();
                                },
                            },
                        };
                    },
                } : captureAdapter;
                input.registry.register({
                    sourceId,
                    streamFamily,
                    ...selection,
                    adapter,
                    capabilities: registration.capabilities,
                });
                managedResources.set(sourceId, { registration, retirementSignal: selection.retirementSignal,
                    hasActiveAttachment: selection.hasActiveAttachment });
                nextSourceIds.add(sourceId);
                registered.push(sourceId);
            }

            return {
                registered,
                unregistered: read.refreshState === 'idle' ? unregisterMissing(nextSourceIds) : [],
                diagnostics,
            };
        },
        stop: () => ({
            registered: [],
            unregistered: unregisterMissing(new Set(), true),
            diagnostics: [],
        }),
    });
}

import type {
    ActionExecutorContext, SimulatorDeviceResourceV1, SimulatorPlatformV1, SimulatorPreviewActionResultV1,
} from '@happier-dev/protocol';
import { projectActionFailureCauseV1, readActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';
import { qualifyPooledSimulatorResourceIdV1, SimulatorDeviceResourceV1Schema } from '@happier-dev/protocol/devices/simulator/v1';
import { buildQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';
import { isPluginError } from '@happier-dev/protocol/plugins/errors';
import { projectPluginFailureMessage, projectPluginFailureText } from '@happier-dev/protocol/plugins/failureProjection';

import { logger } from '@/ui/logger';
import type {
    MachineLiveStreamCaptureAdapter, MachineLiveStreamCaptureSession, MachineLiveStreamControlApplyResult,
} from '../../peer/mediation/stream/captureAdapter';
import type { SimulatorPlatformPreviewAdapter } from './adapter';

type DevicePoolAllocation = Readonly<{
    capture: MachineLiveStreamCaptureAdapter;
    screenshot?: (signal?: AbortSignal) => Promise<Buffer>;
}>;

/** Daemon-private registration. A provider owns credentials and expiry of its remote allocation. */
export type DevicePoolRuntime = Readonly<{
    list(): Promise<readonly SimulatorDeviceResourceV1[]>;
    acquire(input: Readonly<{
        deviceId: string;
        requester: Readonly<{ accountId: string }>;
        expiresAtMs?: number;
        signal?: AbortSignal;
    }>): Promise<DevicePoolAllocation>;
    release(allocation: DevicePoolAllocation): Promise<void>;
}>;

export function isDevicePoolRuntime(value: unknown): value is DevicePoolRuntime {
    return !!value && typeof value === 'object'
        && 'list' in value && typeof value.list === 'function'
        && 'acquire' in value && typeof value.acquire === 'function'
        && 'release' in value && typeof value.release === 'function';
}

export function readDevicePoolRequesterAccount(context?: ActionExecutorContext): string | undefined {
    return context?.machineAdmission?.actorAccountId ?? context?.requesterWorkAttributionV1?.accountId
        ?? context?.externalActionExecutionAuthorization?.binding.accountId ?? context?.authenticatedLocalRootCustody?.accountId;
}

function providerFailure(error: unknown, phase: string) {
    const cause = projectActionFailureCauseV1(error, phase);
    const failureCause = isPluginError(error) && !('nativeErrorCode' in cause)
        ? readActionFailureCauseV1({ ...cause, nativeErrorCode: error.code }) : cause;
    const reasonCode = ('nativeErrorCode' in failureCause ? failureCause.nativeErrorCode : undefined)
        ?? ('nativeErrorReason' in failureCause ? failureCause.nativeErrorReason : undefined)
        ?? failureCause.errorCode ?? 'device_pool_provider_failed';
    return { ok: false as const, reasonCode, failureCause, nativeErrorText: projectPluginFailureText(error) };
}

function applyProviderControl<T>(
    session: MachineLiveStreamCaptureSession,
    apply: (control: T) => MachineLiveStreamControlApplyResult,
    control: T,
) {
    try {
        const applied = apply.call(session, control);
        return applied.ok ? applied : { ok: false as const,
            reasonCode: readActionErrorCodeV1({ code: applied.reasonCode }) ?? 'device_pool_provider_failed' };
    } catch (error) {
        return providerFailure(error, 'device_pool.control');
    }
}

export function createDevicePoolAdapter(input: Readonly<{
    installationId: string;
    contribution: PluginContributionIdentityV1;
    platform: SimulatorPlatformV1;
    displayName: string;
    retirementSignal: AbortSignal;
    runtime: DevicePoolRuntime;
}>): SimulatorPlatformPreviewAdapter {
    let deviceIds = new Map<string, string>();
    let listDiagnostics: Record<string, unknown>[] = [];
    const allocations = new Map<string, Readonly<{
        accountId: string;
        deviceId: string;
        sourceId: string;
        allocation: DevicePoolAllocation;
        session: MachineLiveStreamCaptureSession;
    }>>();
    const contributionKey = buildQualifiedPluginContributionKey(input.contribution);
    const qualify = (id: string) => qualifyPooledSimulatorResourceIdV1(JSON.stringify([
        input.installationId, contributionKey, id,
    ]));
    const release = async (allocation: DevicePoolAllocation) => {
        try {
            await input.runtime.release(allocation);
        } catch (error) {
            logger.debug('[devices] Pooled allocation release failed', providerFailure(error, 'device_pool.release'));
        }
    };

    return {
        platform: input.platform,
        retirementSignal: input.retirementSignal,
        listResources: async () => {
            listDiagnostics = [];
            try {
                const ids = new Map<string, string>();
                const resources = (await input.runtime.list()).map(raw => {
                    const device = SimulatorDeviceResourceV1Schema.parse(raw);
                    if (device.platform !== input.platform) throw new Error('Pool device platform differs from its manifest');
                    const deviceId = qualify(device.deviceId);
                    ids.set(deviceId, device.deviceId);
                    return {
                        ...device, deviceId, simulatorId: qualify(device.simulatorId),
                        pool: { displayName: input.displayName },
                        supportedDeviceOperations: device.supportedDeviceOperations?.filter(kind => kind === 'screenshot'),
                        capture: device.capture.sourceId ? { ...device.capture, sourceId: qualify(device.capture.sourceId) } : device.capture,
                    };
                });
                deviceIds = ids;
                return { refreshState: 'idle', resources };
            } catch (error) {
                deviceIds = new Map();
                listDiagnostics = [{ ...providerFailure(error, 'device_pool.list'), providerName: input.displayName }];
                return { refreshState: 'error', resources: [] };
            }
        },
        listDiagnostics: () => listDiagnostics,
        createCaptureAdapter: resource => ({
            async start(start) {
                const authorization = start.startRequest.authorization?.payload;
                // The relay verifies the signed requester, target and source occurrence before start.
                if (authorization?.v !== 2) return { ok: false, reasonCode: 'capture_source_denied' };
                const deviceId = deviceIds.get(resource.deviceId);
                if (!deviceId || input.retirementSignal.aborted) return { ok: false, reasonCode: 'capture_source_unavailable' };
                const accountId = authorization.viewerAccountId;
                const signal = start.signal
                    ? AbortSignal.any([start.signal, input.retirementSignal]) : input.retirementSignal;
                let allocation: DevicePoolAllocation;
                try {
                    // The signed grant may renew. Only the relay's absolute lifetime can
                    // shorten the provider's independently owned allocation lifetime.
                    const expiresAtMs = start.caps.maxDurationMs === undefined ? undefined
                        : start.startedAtMs + start.caps.maxDurationMs;
                    allocation = await input.runtime.acquire({ deviceId, requester: { accountId },
                        expiresAtMs, signal });
                } catch (error) {
                    return providerFailure(error, 'device_pool.acquire');
                }
                try {
                    signal.throwIfAborted();
                    const capture = await allocation.capture.start({ ...start, signal });
                    if (!capture.ok) {
                        await release(allocation);
                        return { ok: false, reasonCode: readActionErrorCodeV1({ code: capture.reasonCode }) ?? 'device_pool_provider_failed',
                            ...(capture.failureCause ? { failureCause: readActionFailureCauseV1(capture.failureCause) } : {}),
                            ...(capture.effectAttempted !== undefined ? { effectAttempted: capture.effectAttempted } : {}),
                            ...(capture.nativeErrorText ? { nativeErrorText: projectPluginFailureMessage(capture.nativeErrorText) } : {}),
                        };
                    }
                    let stopped: Promise<void> | undefined;
                    const session = capture.session;
                    const { applyControl, applySidebandControl } = session;
                    allocations.set(start.streamId, { accountId, deviceId: resource.deviceId, sourceId: authorization.personalSourceAdmission.sourceId,
                        allocation, session });
                    return { ...capture, session: {
                        stop: () => {
                            stopped ??= (async () => {
                                allocations.delete(start.streamId);
                                try { await session.stop(); }
                                finally { await release(allocation); }
                            })();
                            return stopped;
                        },
                        ...(applyControl ? { applyControl: control => applyProviderControl(session, applyControl, control) } : {}),
                        ...(applySidebandControl ? { applySidebandControl: control => applyProviderControl(session, applySidebandControl, control) } : {}),
                    } };
                } catch (error) {
                    await release(allocation);
                    return providerFailure(error, 'device_pool.capture');
                }
            },
        }),
        readAttachmentAccount: (streamId, sourceId) => {
            const active = allocations.get(streamId);
            return active?.sourceId === sourceId ? active.accountId : undefined;
        },
        dispatchAction: ({ event }) => {
            if (event.type !== 'simulator.control.send') return;
            const active = allocations.get(event.control.streamId);
            if (active?.sourceId !== event.control.sourceId) return;
            const apply = active.session.applySidebandControl;
            const applied = apply && applyProviderControl(active.session, apply, event.control);
            return (applied?.ok
                ? { v: 1, eventType: event.type, status: 'accepted', diagnostics: [] }
                : { v: 1, eventType: event.type, status: 'unavailable',
                    reasonCode: applied?.reasonCode ?? 'simulator_input_unavailable',
                    diagnostics: applied && 'failureCause' in applied ? [applied] : [] }
            ) satisfies SimulatorPreviewActionResultV1;
        },
        executeDeviceOperation: async (operation, context) => {
            const step = operation.operation;
            if (step !== 'screenshot') return { ok: false, step, errorCode: 'simulator_device_operations_unavailable' };
            const accountId = readDevicePoolRequesterAccount(context);
            const active = accountId ? [...allocations.values()].find(allocation => allocation.deviceId === operation.deviceId
                && allocation.accountId === accountId) : undefined;
            if (!active?.allocation.screenshot) return { ok: false, step, errorCode: 'simulator_screenshot_unavailable' };
            try {
                return { ok: true, png: await active.allocation.screenshot(context.signal) };
            } catch (error) {
                const failure = providerFailure(error, 'device_pool.screenshot');
                return { ok: false, step, errorCode: failure.reasonCode,
                    failureCause: failure.failureCause, nativeErrorText: failure.nativeErrorText };
            }
        },
        stop: () => {},
    };
}

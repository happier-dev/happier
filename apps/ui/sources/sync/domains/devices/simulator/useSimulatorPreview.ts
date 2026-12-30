import * as React from 'react';
import type {
    MachineLiveStreamControlSidebandV1} from '@happier-dev/protocol/machines/peer/mediation/stream/controlV1';
import type {
    SimulatorOrientationV1} from '@happier-dev/protocol/devices/simulator/inputV1';
import type {
    SimulatorSidebandKindV1,
} from '@happier-dev/protocol/devices/simulator/sidebandV1';
import { isBackedSimulatorSidebandKindV1 } from '@happier-dev/protocol/devices/simulator/actionBuilders';

import {
    buildSimulatorPreviewControl,
    simulatorPreviewControlActionRequiresLease,
    type SimulatorPreviewControlAction,
} from './control';
import type { SimulatorPreviewApi } from './api';
import { selectSimulatorPreviewViewModel } from './selectors';
import type { SimulatorDeviceOperationResultV1, SimulatorDeviceOperationV1 } from '@happier-dev/protocol/devices/simulator/operationsV1';
import type { SimulatorDeviceOperationRequest, SimulatorPreviewSelectionHookInput, SimulatorPreviewViewModel } from './types';

export type SimulatorPreviewActions = Readonly<{
    refreshDevices?: () => Promise<void>;
    selectDevice: (simulatorId: string) => void;
    openStream: () => Promise<void>;
    closeStream: () => Promise<void>;
    acquireLease: () => Promise<void>;
    releaseLease: () => Promise<void>;
    sendControl: (control: MachineLiveStreamControlSidebandV1) => Promise<void>;
    requestSideband: (kind: SimulatorSidebandKindV1) => Promise<void>;
    requestKeyframe: () => Promise<void>;
    lowerQuality: () => Promise<void>;
    setFps: () => Promise<void>;
    setScale: () => Promise<void>;
    rotateLeft: () => Promise<void>;
    /**
     * Run a device operation (boot, power off, screenshot, hardware button, app, link, setting,
     * accessibility) on one device through its canonical Action. Resolves null without sending when
     * that device does not advertise the operation; otherwise the Action's typed result.
     */
    runDeviceOperation: (
        simulatorId: string,
        request: SimulatorDeviceOperationRequest,
    ) => Promise<SimulatorDeviceOperationResultV1 | null>;
}>;

export type UseSimulatorPreviewResult = Readonly<{
    viewModel: SimulatorPreviewViewModel;
    actions: SimulatorPreviewActions;
}>;

function createEventId(kind: string): string {
    return `simulator:${kind}:${Date.now()}`;
}

function resolveSourceAndStream(viewModel: SimulatorPreviewViewModel): Readonly<{
    simulatorId: string;
    sourceId: string;
    streamId: string;
}> | null {
    if (!viewModel.resource || !viewModel.selectedSimulatorId) return null;
    const sourceId = viewModel.resource.capture.status === 'unavailable'
        ? viewModel.activeLease?.sourceId
        : viewModel.resource.capture.sourceId;
    const streamId = viewModel.stream.streamId ?? viewModel.activeLease?.streamId;
    if (!sourceId || !streamId) return null;
    return { simulatorId: viewModel.selectedSimulatorId, sourceId, streamId };
}

function resourceAllowsInput(viewModel: SimulatorPreviewViewModel): boolean {
    return !!viewModel.resource
        && viewModel.resource.capture.status !== 'unavailable'
        && viewModel.resource.capture.inputMode !== 'none';
}

function canAcquireInputLease(viewModel: SimulatorPreviewViewModel): boolean {
    return resourceAllowsInput(viewModel) && viewModel.lease.state === 'available';
}

function canSendAction(viewModel: SimulatorPreviewViewModel, action: SimulatorPreviewControlAction): boolean {
    if (!simulatorPreviewControlActionRequiresLease(action)) return viewModel.controls.canWatch;
    return resourceAllowsInput(viewModel)
        && viewModel.controls.canControl
        && viewModel.controls.supportedInputKinds.some(kind => kind === action.kind);
}

function buildActionControl(viewModel: SimulatorPreviewViewModel, action: SimulatorPreviewControlAction): MachineLiveStreamControlSidebandV1 | null {
    if (!canSendAction(viewModel, action)) return null;
    const sourceAndStream = resolveSourceAndStream(viewModel);
    if (!sourceAndStream) return null;
    const result = buildSimulatorPreviewControl({
        streamId: sourceAndStream.streamId,
        sourceId: sourceAndStream.sourceId,
        viewerId: viewModel.viewerId,
        eventId: createEventId(action.kind),
        activeLease: viewModel.activeLease,
        platform: viewModel.resource?.platform,
        action,
    });
    return result.ok ? result.control : null;
}

async function sendBuiltControl(input: Readonly<{
    api?: Partial<SimulatorPreviewApi>;
    viewModel: SimulatorPreviewViewModel;
    action: SimulatorPreviewControlAction;
}>): Promise<void> {
    const control = buildActionControl(input.viewModel, input.action);
    if (!control) return;
    await input.api?.sendControl?.({ control });
}

export function useSimulatorPreview(input: SimulatorPreviewSelectionHookInput & Readonly<{
    api?: Partial<SimulatorPreviewApi>;
    renewLeaseInBackground?: SimulatorPreviewApi['renewLease'];
    renewLeaseThresholdMs?: number;
}>): UseSimulatorPreviewResult {
    // Resolve the clock function once into a ref so the view-model memo + lease effect can read
    // the current time without taking `nowMs` as a render-churning dependency (L0-3).
    const nowMsFn = input.nowMs ?? Date.now;
    const nowMsRef = React.useRef(nowMsFn);
    nowMsRef.current = nowMsFn;
    const [selection, setSelection] = React.useState<Readonly<{ id: string | null; avdName?: string }>>(
        { id: input.selectedSimulatorId ?? null },
    );

    React.useEffect(() => {
        const id = input.selectedSimulatorId;
        if (id !== undefined) setSelection(current => current.id === id ? current : { id });
    }, [input.selectedSimulatorId]);

    const viewModel = React.useMemo(() => selectSimulatorPreviewViewModel({
        resources: input.resources,
        attachedResource: input.attachedResource,
        snapshotState: input.snapshotState,
        selectedSimulatorId: selection.id,
        selectedAndroidAvdName: selection.avdName,
        viewerId: input.viewerId,
        previewStatesBySimulatorId: input.previewStatesBySimulatorId,
        playerStatesBySimulatorId: input.playerStatesBySimulatorId,
        snapshotDiagnostics: input.snapshotDiagnostics,
        nowMs: nowMsRef.current(),
    }), [
        input.resources,
        input.attachedResource,
        input.snapshotState?.resources,
        input.snapshotState?.refreshState,
        input.snapshotState?.snapshotFailure,
        selection,
        input.viewerId,
        input.previewStatesBySimulatorId,
        input.playerStatesBySimulatorId,
        input.snapshotDiagnostics,
    ]);

    const resourceId = viewModel.resource?.simulatorId;
    const avdName = viewModel.resource?.platform === 'android' ? viewModel.resource.avdName : undefined;
    const viewingAndroid = !!avdName && viewModel.resource?.state === 'running';
    React.useEffect(() => {
        if (!resourceId || (!selection.id && !viewingAndroid)) return;
        if (resourceId === selection.id && avdName === selection.avdName) return;
        setSelection(current => current === selection ? { id: resourceId, avdName } : current);
    }, [avdName, resourceId, selection, viewingAndroid]);

    const sourceAndStream = resolveSourceAndStream(viewModel);
    const { simulatorId, sourceId, streamId } = sourceAndStream ?? {};
    const { viewerId } = viewModel;
    const { leaseId, expiresAtMs } = viewModel.lease;
    const leaseIsAttached = viewModel.lease.state === 'held-by-me';
    const renewLease = input.renewLeaseInBackground ?? input.api?.renewLease;
    const thresholdMs = input.renewLeaseThresholdMs ?? 15_000;
    const renewKeyRef = React.useRef<string | null>(null);
    React.useEffect(() => {
        if (!leaseIsAttached || !leaseId || expiresAtMs === undefined || !simulatorId || !sourceId || !streamId || !renewLease) return;
        const renewKey = `${leaseId}:${expiresAtMs}`;
        if (renewKeyRef.current === renewKey) return;
        const renew = () => {
            renewKeyRef.current = renewKey;
            void renewLease({ simulatorId, sourceId, streamId, leaseId, viewerId });
        };
        const delay = expiresAtMs - nowMsRef.current() - thresholdMs;
        if (delay <= 0) {
            renew();
            return;
        }
        const timer = setTimeout(renew, delay);
        return () => clearTimeout(timer);
    }, [expiresAtMs, leaseId, leaseIsAttached, renewLease, simulatorId, sourceId, streamId, thresholdMs, viewerId]);

    const setQuality = React.useCallback(async (
        quality: Omit<Extract<SimulatorPreviewControlAction, { kind: 'set_quality' }>, 'kind'>,
    ) => {
        const control = buildActionControl(viewModel, { kind: 'set_quality', ...quality });
        if (!sourceAndStream || control?.kind !== 'set_quality') return;
        await input.api?.setQuality?.({ ...sourceAndStream, control });
    }, [input.api, sourceAndStream, viewModel]);

    const actions = React.useMemo<SimulatorPreviewActions>(() => ({
        refreshDevices: input.api?.listDevices,
        selectDevice: (simulatorId) => {
            setSelection(current => current.id === simulatorId ? current : { id: simulatorId });
        },
        openStream: async () => {
            // Server-relayed live capture is opened by `useSimulatorRelayIngestion` via the
            // signed startRequest + machine-RPC path. The old simulator.stream.open RPC is retired.
        },
        closeStream: async () => {
            // Stream teardown is driven by relay stop controls on ingestion cleanup.
        },
        acquireLease: async () => {
            if (!sourceAndStream || !canAcquireInputLease(viewModel)) return;
            await input.api?.acquireLease?.({
                ...sourceAndStream,
                viewerId: viewModel.viewerId,
            });
        },
        releaseLease: async () => {
            if (!sourceAndStream || !viewModel.lease.leaseId) return;
            await input.api?.releaseLease?.({
                ...sourceAndStream,
                leaseId: viewModel.lease.leaseId,
            });
        },
        sendControl: async (control) => {
            await input.api?.sendControl?.({ control });
        },
        requestSideband: async (kind) => {
            if (!isBackedSimulatorSidebandKindV1(kind)) return;
            if (!viewModel.selectedSimulatorId) return;
            await input.api?.requestSideband?.({ simulatorId: viewModel.selectedSimulatorId, kind });
        },
        requestKeyframe: async () => {
            if (!viewModel.controls.canRequestKeyframe) return;
            const control = buildActionControl(viewModel, { kind: 'request_keyframe' });
            if (!control || !sourceAndStream) return;
            if (control.kind !== 'request_keyframe') return;
            await input.api?.requestKeyframe?.({ ...sourceAndStream, control });
        },
        lowerQuality: async () => {
            if (viewModel.controls.canSetQuality) await setQuality({ maxFramesPerSecond: 15, maxWidth: 720 });
        },
        setFps: async () => {
            if (viewModel.controls.canSetFps) await setQuality({ maxFramesPerSecond: 30 });
        },
        setScale: async () => {
            if (viewModel.controls.canSetScale) await setQuality({ maxWidth: 1080, maxHeight: 1080 });
        },
        rotateLeft: async () => {
            await sendBuiltControl({
                api: input.api,
                viewModel,
                action: { kind: 'orientation', orientation: 'landscapeLeft' satisfies SimulatorOrientationV1 },
            });
        },
        runDeviceOperation: async (simulatorId, request) => {
            const device = viewModel.resource?.simulatorId === simulatorId ? viewModel.resource
                : input.resources.find((resource) => resource.simulatorId === simulatorId);
            if (!device?.supportedDeviceOperations?.includes(request.operation)) return null;
            const execute = input.api?.executeDeviceOperation;
            if (!execute) return null;
            // The request's own fields plus the device's identity are exactly one canonical operation.
            return execute({ ...request, platform: device.platform, deviceId: device.deviceId } as SimulatorDeviceOperationV1);
        },
    }), [input.api, input.resources, setQuality, sourceAndStream, viewModel]);

    return { viewModel, actions };
}

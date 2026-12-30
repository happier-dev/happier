import type {
    MachineLiveStreamControlSidebandV1} from '@happier-dev/protocol/machines/peer/mediation/stream/controlV1';
import type {
    SimulatorPreviewActionV1} from '@happier-dev/protocol/devices/simulator/runtimeV1';
import { SIMULATOR_DEVICE_OPERATION_ACTION_IDS_V1, type SimulatorDeviceOperationRuntimeActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import type { SimulatorDeviceOperationV1, SimulatorDeviceOperationResultV1 } from '@happier-dev/protocol/devices/simulator/operationsV1';
import type {
    SimulatorSidebandKindV1,
} from '@happier-dev/protocol/devices/simulator/sidebandV1';
import {
    createSimulatorPreviewAcquireLeaseEventV1,
    createSimulatorPreviewListDevicesEventV1,
    createSimulatorPreviewReleaseLeaseEventV1,
    createSimulatorPreviewRenewLeaseEventV1,
    createSimulatorPreviewRequestKeyframeEventV1,
    createSimulatorPreviewSendControlEventV1,
    createSimulatorPreviewSetQualityEventV1,
    createSimulatorPreviewSidebandRequestEventV1,
} from '@happier-dev/protocol/devices/simulator/actionBuilders';

export type SimulatorPreviewApiEvent = SimulatorPreviewActionV1;
type SimulatorSetQualityControl = Extract<MachineLiveStreamControlSidebandV1, { kind: 'set_quality' }>;
type SimulatorRequestKeyframeControl = Extract<MachineLiveStreamControlSidebandV1, { kind: 'request_keyframe' }>;

export type SimulatorPreviewApiDispatch = (event: SimulatorPreviewApiEvent) => void | Promise<void>;
export type SimulatorDeviceOperationActionExecute = (
    actionId: SimulatorDeviceOperationRuntimeActionIdV1,
    operation: SimulatorDeviceOperationV1,
) => Promise<SimulatorDeviceOperationResultV1>;

export type SimulatorPreviewApi = Readonly<{
    executeDeviceOperation: (operation: SimulatorDeviceOperationV1) => Promise<SimulatorDeviceOperationResultV1>;
    listDevices: () => Promise<void>;
    acquireLease: (input: Readonly<{ simulatorId: string; streamId: string; sourceId: string; viewerId: string }>) => Promise<void>;
    releaseLease: (input: Readonly<{ simulatorId: string; streamId: string; sourceId: string; leaseId: string }>) => Promise<void>;
    renewLease: (input: Readonly<{ simulatorId: string; streamId: string; sourceId: string; leaseId: string; viewerId: string }>) => Promise<void>;
    sendControl: (input: Readonly<{ control: MachineLiveStreamControlSidebandV1 }>) => Promise<void>;
    requestSideband: (input: Readonly<{ simulatorId: string; kind: SimulatorSidebandKindV1 }>) => Promise<void>;
    setQuality: (input: Readonly<{ simulatorId: string; streamId: string; sourceId: string; control: SimulatorSetQualityControl }>) => Promise<void>;
    requestKeyframe: (input: Readonly<{ simulatorId: string; streamId: string; sourceId: string; control: SimulatorRequestKeyframeControl }>) => Promise<void>;
}>;

export function createSimulatorPreviewApi(input: Readonly<{
    dispatch: SimulatorPreviewApiDispatch;
    executeDeviceOperationAction: SimulatorDeviceOperationActionExecute;
}>): SimulatorPreviewApi {
    const dispatch = async (event: SimulatorPreviewApiEvent): Promise<void> => {
        await input.dispatch(event);
    };

    return {
        executeDeviceOperation: async (operation) => input.executeDeviceOperationAction(
            SIMULATOR_DEVICE_OPERATION_ACTION_IDS_V1[operation.operation], operation,
        ),
        listDevices: async () => dispatch(createSimulatorPreviewListDevicesEventV1()),
        acquireLease: async (event) => dispatch(createSimulatorPreviewAcquireLeaseEventV1(event)),
        releaseLease: async (event) => dispatch(createSimulatorPreviewReleaseLeaseEventV1(event)),
        renewLease: async (event) => dispatch(createSimulatorPreviewRenewLeaseEventV1(event)),
        sendControl: async (event) => dispatch(createSimulatorPreviewSendControlEventV1(event)),
        requestSideband: async (event) => dispatch(createSimulatorPreviewSidebandRequestEventV1(event)),
        setQuality: async (event) => dispatch(createSimulatorPreviewSetQualityEventV1(event)),
        requestKeyframe: async (event) => dispatch(createSimulatorPreviewRequestKeyframeEventV1(event)),
    };
}

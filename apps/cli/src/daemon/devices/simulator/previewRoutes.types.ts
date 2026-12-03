import type {
    SimulatorPreviewActionResultV1,
    SimulatorPreviewActionV1,
    SimulatorPreviewSnapshotV1,
    SimulatorDeviceResourceV1,
    SimulatorDeviceOperationV1,
    SimulatorDeviceOperationResultV1,
    RuntimeActionExecuteArgs,
} from '@happier-dev/protocol';

export type SimulatorPreviewRoutes = Readonly<{
    getSnapshot(): Promise<SimulatorPreviewSnapshotV1>;
    readListedSnapshot?(): SimulatorPreviewSnapshotV1 | null;
    readAttachmentResource?(streamId: string, sourceId: string): SimulatorDeviceResourceV1 | undefined;
    dispatchAction(event: SimulatorPreviewActionV1, context?: RuntimeActionExecuteArgs['context']): Promise<SimulatorPreviewActionResultV1>;
    dispatchDeviceOperation?(input: SimulatorDeviceOperationV1,
        context: RuntimeActionExecuteArgs['context']): Promise<SimulatorDeviceOperationResultV1>;
}>;

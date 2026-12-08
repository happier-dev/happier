import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import { DaemonSimulatorPreviewActionRequestV1Schema, DaemonSimulatorPreviewActionResponseV1Schema, DaemonSimulatorPreviewSnapshotRequestV1Schema, DaemonSimulatorPreviewSnapshotResponseV1Schema } from '@happier-dev/protocol/devices/simulator/runtimeV1';
import type { DaemonSimulatorPreviewActionResponseV1, DaemonSimulatorPreviewSnapshotResponseV1 } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import type { SimulatorPreviewRoutes } from '@/daemon/devices/simulator/previewRoutes.types';

import { buildActionExecutorContextForRpc } from './_actionDispatchAdapter';

export type DaemonSimulatorPreviewHandlerOptions = Readonly<{
    simulatorPreview?: SimulatorPreviewRoutes | null;
}>;

export function registerDaemonSimulatorPreviewHandlers(
    rpc: RpcHandlerRegistrar,
    options: DaemonSimulatorPreviewHandlerOptions = {},
): void {
    rpc.registerHandler(
        RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT,
        async (raw: unknown): Promise<DaemonSimulatorPreviewSnapshotResponseV1> => {
            DaemonSimulatorPreviewSnapshotRequestV1Schema.parse(raw);
            if (!options.simulatorPreview) {
                throw new Error('Simulator preview runtime is unavailable');
            }
            return DaemonSimulatorPreviewSnapshotResponseV1Schema.parse({
                protocolVersion: 1,
                snapshot: await options.simulatorPreview.getSnapshot(),
            });
        },
    );

    rpc.registerHandler(
        RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_ACTION,
        async (raw: unknown, context): Promise<DaemonSimulatorPreviewActionResponseV1> => {
            const request = DaemonSimulatorPreviewActionRequestV1Schema.parse(raw);
            if (!options.simulatorPreview) {
                throw new Error('Simulator preview runtime is unavailable');
            }
            return DaemonSimulatorPreviewActionResponseV1Schema.parse({
                protocolVersion: 1,
                result: await options.simulatorPreview.dispatchAction(request.event,
                    context ? buildActionExecutorContextForRpc(context) : undefined),
            });
        },
    );
}

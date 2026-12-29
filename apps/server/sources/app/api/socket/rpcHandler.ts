import { Server, Socket } from "socket.io";

import type { createSessionPublisherPresence } from "@/app/presence/sessionPublisherPresence";
import type { RestrictedSocketAdmission } from "./restrictedSocketAdmission";

import type { ExternalActionDaemonDispatcher } from "./externalActionDispatcher";
import { registerSocketRpcHandlers } from "./rpc/registerSocketRpcHandlers";

export function rpcHandler(
    userId: string,
    socket: Socket,
    ctx: {
        io: Server;
        forwardExternalActionToMachine?: ExternalActionDaemonDispatcher;
        sharedServiceWatchAccess?: Parameters<typeof registerSocketRpcHandlers>[0]['sharedServiceWatchAccess'];
        sessionPublisherPresence?: Pick<
            ReturnType<typeof createSessionPublisherPresence>,
            | "captureExplicitMachineStop"
            | "finalizeExplicitMachineStop"
            | "isCurrentPublisherProjection"
            | "resolveProjectedCurrentPublisher"
            | "runAsProjectedCurrentPublisher"
        >;
        observeHomeCloudTranscript?: Parameters<typeof registerSocketRpcHandlers>[0]['observeHomeCloudTranscript'];
        cancelHomeCloudTurn?: Parameters<typeof registerSocketRpcHandlers>[0]['cancelHomeCloudTurn'];
        ephemeralRunnerAdmission?: RestrictedSocketAdmission | null;
    },
) {
    registerSocketRpcHandlers({
        userId,
        socket,
        io: ctx.io,
        forwardExternalActionToMachine: ctx.forwardExternalActionToMachine,
        sharedServiceWatchAccess: ctx.sharedServiceWatchAccess,
        sessionPublisherPresence: ctx.sessionPublisherPresence,
        observeHomeCloudTranscript: ctx.observeHomeCloudTranscript,
        cancelHomeCloudTurn: ctx.cancelHomeCloudTurn,
        ...(ctx.ephemeralRunnerAdmission !== undefined
            ? { ephemeralRunnerAdmission: ctx.ephemeralRunnerAdmission }
            : {}),
    });
}

import { Socket } from "socket.io";
import { db } from "@/storage/db";
import { canApprovePermissions, canSendMessages } from "@/app/share/accessControl";
import { log } from "@/utils/logging/log";
import { resolveDelegatedSessionRpcAccess } from '@happier-dev/protocol/rpc';

export type RpcCallTargetResolution =
    | {
        type: "target";
        targetUserId: string;
        targetSocket: Socket | undefined;
      }
    | {
        type: "forbidden";
      };

export async function resolveRpcCallTarget(params: {
    callerUserId: string;
    method: string;
    allRpcListeners: Map<string, Map<string, Socket>>;
}): Promise<RpcCallTargetResolution> {
    const { callerUserId, method, allRpcListeners } = params;

    // The protocol registry defines which session RPCs can cross accounts and their required grants.
    let targetUserId = callerUserId;
    let targetSocket: Socket | undefined = undefined;

    const lastColon = method.lastIndexOf(':');
    const suffix = lastColon >= 0 ? method.slice(lastColon + 1) : '';
    const access = resolveDelegatedSessionRpcAccess(suffix);
    if (access) {
        const sessionId = lastColon >= 0 ? method.slice(0, lastColon) : '';
        if (sessionId) {
            const session = await db.session.findUnique({
                where: { id: sessionId },
                select: { accountId: true },
            });
            const ownerId = session?.accountId;
            if (ownerId && ownerId !== callerUserId) {
                const allowed = access === 'send_messages'
                    ? await canSendMessages(callerUserId, sessionId)
                    : await canApprovePermissions(callerUserId, sessionId);
                if (!allowed) {
                    return { type: "forbidden" };
                }
                targetUserId = ownerId;
                const ownerListeners = allRpcListeners.get(ownerId);
                targetSocket = ownerListeners?.get(method);
                if (targetSocket) {
                    log({ module: 'websocket-rpc' }, `Delegated session RPC: ${callerUserId} -> ${ownerId} (${sessionId})`);
                }
            }
        }
    }

    return {
        type: "target",
        targetUserId,
        targetSocket,
    };
}

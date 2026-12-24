import type { RpcHandlerContext } from '../rpc/types';

/**
 * Whether this call may carry the Machine Account's own private values back. Only that Account asks, and only over
 * encrypted Machine RPC or the verified loopback peer: a Plain Account's Home relay would read the reply.
 */
export function readConfidentialAccountRpcRefusal(
    context: RpcHandlerContext | undefined,
): 'access_removed' | 'confidential_path_unavailable' | null {
    const admission = context?.machineAdmission;
    if (!context || !admission || admission.actorAccountId !== admission.custodianAccountId) return 'access_removed';
    return context.contentMode === 'e2ee' || context.verifiedLocalPeer ? null : 'confidential_path_unavailable';
}

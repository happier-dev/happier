import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { refuseActionOnSessionWithoutRequesterSignInV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionStartToolServersRequestV1Schema, type SessionStartToolServersResponseV1 } from '@happier-dev/protocol/sessions/control/sessionStartToolServersV1';

import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { projectRpcRequesterWorkAttribution } from '@/daemon/lifecycle/requesterWorkAttribution';
import type { RequesterSessionAccountContextCustody } from '@/daemon/sessionEncryption/requesterSessionAccountContextCustody';
import type { TrackedSession } from '@/daemon/types';

export type ReadSessionStartToolServers = (sessionId: string, context: RpcHandlerContext | undefined) => Promise<SessionStartToolServersResponseV1>;

const UNAVAILABLE = { ok: false, errorCode: 'session_start_tool_servers_unavailable' } as const;

/**
 * Home admits only the Session's own person. Their Session runs here, and only names and codes leave it.
 * "None" is said only where the kept start is the whole truth. With Settings that were readable it brought no list.
 */
export function createSessionStartToolServersReader(params: Readonly<{
  readonly machineId: string;
  serverId: string;
  findTrackedSession: (sessionId: string) => TrackedSession | null;
  withSessionAccountContext: RequesterSessionAccountContextCustody['withSessionAccountContext'];
}>): ReadSessionStartToolServers {
  return async (sessionId, context) => {
    const tracked = params.findTrackedSession(sessionId);
    const scoped = tracked?.scopedSessionRequester;
    const caller = projectRpcRequesterWorkAttribution(context, params.serverId);
    if (!tracked || !scoped || !caller || caller.accountId !== scoped.attribution.accountId
      || caller.machineId !== params.machineId || scoped.attribution.machineId !== params.machineId) return UNAVAILABLE;
    if (!scoped.start) return UNAVAILABLE;
    const mcp = scoped.startValues?.mcp;
    const { readStartToolServerStates } = await import('@/daemon/agentRuntime/prepareAdmittedSessionMcp');
    const answer = (hasSignIn: boolean): SessionStartToolServersResponseV1 => mcp && 'unreadable' in mcp
      ? { ok: false, errorCode: 'mcp_catalog_unavailable' }
      : { ok: true, servers: readStartToolServerStates(mcp?.servers ?? [], { hasSignIn, keys: tracked.startToolKeys })
        .map(({ id, name, code }) => ({ id, name, ...(code ? { code } : {}) })) };
    if (scoped.start.binding.sealsRequesterSignIn !== true) return answer(false);
    try {
      return await params.withSessionAccountContext(sessionId, async requester =>
        requester?.bootstrap.settingsWithheld ? answer(true) : UNAVAILABLE, undefined, context?.signal);
    } catch (error) {
      if (!isPluginError(error) || error.code !== refuseActionOnSessionWithoutRequesterSignInV1().errorCode) throw error;
      // The sign-in that came with the start is gone: a list names what can't start, and a missing one says nothing.
      return mcp ? answer(false) : UNAVAILABLE;
    }
  };
}

export function registerMachineSessionStartToolServersRpcHandler(params: Readonly<{
  rpcHandlerManager: RpcHandlerRegistrar;
  read: ReadSessionStartToolServers;
}>): void {
  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SESSION_START_TOOL_SERVERS_READ, async (raw, context) =>
    await params.read(SessionStartToolServersRequestV1Schema.parse(raw).sessionId, context));
}

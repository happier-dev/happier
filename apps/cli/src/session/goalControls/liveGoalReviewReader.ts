import { readCliReviewRoundEvidence } from '@/agent/reviews/readReviewRoundEvidence';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { buildActionExecutorContextForRpc } from '@/rpc/handlers/_actionDispatchAdapter';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import { openGoalReviewHost, type ReadGoalReviewRound } from './goalReviewCompletion';

/** Reads a Goal's Review rounds for whoever calls the running Session, with the Session Account's own sign-in or not at all. */
export function createLiveGoalReviewReader(session: Readonly<{
  sessionId: string;
  accountId: string | undefined;
  serverId?: string;
  serverHttpBaseUrl: string;
  readServerIdentityId(): string | null | undefined;
  readAccountCredentials(): Promise<StoredCredentials | null>;
}>) {
  return async (address: Parameters<ReadGoalReviewRound>[0], rpcContext: RpcHandlerContext): ReturnType<ReadGoalReviewRound> => {
    const credentials = session.accountId ? await session.readAccountCredentials() : null;
    if (!credentials || readAccountIdFromToken(credentials.token) !== session.accountId) return { address, admitted: false, reason: 'not_authenticated' };
    const context = buildActionExecutorContextForRpc({ ...rpcContext, actionId: 'review.get',
      defaultSessionId: session.sessionId, serverId: session.serverId });
    const { sessionActionOrigin: origin, authorization } = rpcContext;
    // The Session's Account stands behind its own Agent and behind a caller Home admitted as its owner. Everybody
    // else is who Home says they are, or nobody. Whose turn it is travels with the context.
    const actsAsSession = origin?.caller.sessionId === session.sessionId
      || authorization?.kind === 'session.write' && authorization.authority === 'sessionOwner';
    const serverIdentityId = session.readServerIdentityId() ?? undefined;
    return await readCliReviewRoundEvidence(address, { ...await openGoalReviewHost({ ...session, credentials, serverIdentityId }), context: {
      serverIdentityId, ...context,
      runtimeAccountId: context.runtimeAccountId ?? (actsAsSession ? session.accountId : rpcContext.actingAccountId),
    } });
  };
}

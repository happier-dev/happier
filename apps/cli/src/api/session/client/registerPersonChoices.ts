import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionPersonChoicesV1Schema, type SessionPersonChoicesV1 } from '@happier-dev/protocol/sessions/control/sessionPersonChoicesV1';
import type { RpcHandlerRegistrar } from '@/api/rpc/types';

/** Only the Session's owner reaches this, by the Home's rule. An Agent, a program or a plugin of theirs doesn't count as the person. */
export function registerPersonChoices(params: Readonly<{
  rpcHandlerManager: RpcHandlerRegistrar;
  sessionId: string;
  follow: (choices: SessionPersonChoicesV1) => Promise<boolean>;
}>): void {
  params.rpcHandlerManager.registerHandler(SESSION_RPC_METHODS.SESSION_PERSON_CHOICES_FOLLOW_V1, async (raw: unknown, context) => {
    if (context?.callerAuthority !== 'present_user' || context.sessionActionOrigin) return { ok: false, errorCode: 'present_user_required' };
    const parsed = SessionPersonChoicesV1Schema.safeParse(raw);
    if (!parsed.success || parsed.data.sessionId !== params.sessionId) return { ok: false, errorCode: 'invalid_parameters' };
    return await params.follow(parsed.data) ? { ok: true } : { ok: false, errorCode: 'target_unavailable' };
  });
}

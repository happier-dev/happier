import { SESSION_MESSAGE_REACTION_MUTATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SessionMessageReactionActionResultV1Schema, type SessionMessageReactionChangeV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import type { SessionReactionTargetPositionV1 } from '@happier-dev/protocol/sessions/messages/sessionReactionWakeV1';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

const executeReaction = createFrontDoorActionExecute();

export async function executeSessionMessageReactionAction(input: Readonly<{
    serverId: string;
    accountId?: string;
    sessionId: string;
    messageId: string;
    change: SessionMessageReactionChangeV1;
    targetPosition?: SessionReactionTargetPositionV1;
    quote?: string;
}>) {
    const { serverId, accountId, sessionId, messageId, change, quote, targetPosition } = input;
    const result = await executeReaction(SESSION_MESSAGE_REACTION_MUTATE_ACTION_ID_V1,
        { sessionId, messageId, change, targetPosition, ...(quote ? { quote } : {}) },
        { authority: 'present_user', surface: 'ui', serverId, ...(accountId ? { expectedAccountId: accountId } : {}) });
    if (!result.ok) return {
        kind: 'failed' as const,
        errorCode: result.errorCode,
        ...(result.failureCause ? { failureCause: result.failureCause } : {}),
    };
    const opened = SessionMessageReactionActionResultV1Schema.safeParse(result.result);
    return opened.success ? opened.data : { kind: 'failed' as const, errorCode: 'invalid_action_output' };
}

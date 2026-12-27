import { SIDE_QUESTION_PROMOTE_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { isHomeAdmittedPresentUserHostInvocation, isPresentUserHostInvocation } from '@happier-dev/protocol/actions/invocationAuthority';

import { redactTranscriptSecrets } from '@/api/session/client/transport/transcriptSecretRedaction';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { ExecutionRunIntentProfile } from '../ExecutionRunIntentProfile';

export function isSideQuestionAsker(
  requesterAccountId: string | undefined,
  caller: (ActionExecutorContext & Readonly<{ requesterWorkAttributionV1?: { accountId: string } }>) | undefined,
  actionId: 'execution.run.start' | 'execution.run.action',
): boolean {
  return Boolean(caller && caller.surface !== 'voice' && requesterAccountId
    && caller.requesterWorkAttributionV1?.accountId === requesterAccountId
    && (isPresentUserHostInvocation(caller)
      || isHomeAdmittedPresentUserHostInvocation({ ...caller, rpcSessionAuthorization: undefined }, actionId)));
}

export const SideQuestionProfile: ExecutionRunIntentProfile = {
  intent: 'side_question',
  supportsDetached: true,
  listAvailableActionIds: ({ start }) => start.sessionId === null ? [] : [SIDE_QUESTION_PROMOTE_ACTION_ID],
  applyAction: ({ actionId, start, caller }) => {
    if (actionId !== SIDE_QUESTION_PROMOTE_ACTION_ID) return { ok: false, errorCode: 'execution_run_action_not_supported' };
    if (!isSideQuestionAsker(start.requesterWorkAttributionV1?.accountId, caller, 'execution.run.action')) {
      return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Only the person who asked can promote this side question' };
    }
    return { ok: true, promoteRun: true };
  },
  transcriptMaterialization: 'full',
  buildPrompt: ({ instructions, sideQuestionReplaySeed }) => [
    'Answer only the side question. Use the conversation for background and leave the main task untouched. Do not edit files or continue the main task.',
    sideQuestionReplaySeed,
    `Side question:\n${instructions.trim()}`,
  ].filter(Boolean).join('\n\n'),
  onBoundedComplete: ({ rawText }) => {
    const answer = redactTranscriptSecrets(rawText);
    return { status: 'succeeded', summary: answer, toolResultOutput: answer };
  },
};

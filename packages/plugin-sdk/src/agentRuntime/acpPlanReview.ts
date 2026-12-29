import { randomUUID } from 'node:crypto';

import type { AgentSessionRuntimeContext } from './context.js';

/** Ask for explicit approval of a plan already interpreted by the calling Agent. */
export async function requestAcpPlanReview(
  interactions: Pick<AgentSessionRuntimeContext['services']['interactions'], 'requestApproval'>,
  input: Readonly<{
    title: string;
    plan: string;
    toolCallId?: string;
    requestId?: string;
    source: string;
  }>,
  signal: AbortSignal,
): Promise<{ status: 'approved' } | { status: 'declined'; feedback?: string } | { status: 'cancelled' }> {
  if (signal.aborted) return { status: 'cancelled' };
  const result = await interactions.requestApproval({
    kind: 'approval',
    title: input.title,
    subject: {
      kind: 'tool',
      name: 'ExitPlanMode',
      input: { plan: input.plan },
      ...(input.toolCallId === undefined ? {} : { toolCallId: input.toolCallId }),
    },
    nativeChoices: {
      requirementId: input.toolCallId ?? input.requestId ?? randomUUID(),
      source: input.source,
      choices: [
        { id: 'approve', label: 'Approve plan', decision: 'approved', scope: 'once', response: { approved: true } },
        { id: 'reject', label: 'Reject plan', decision: 'denied', scope: 'once', allowsFeedback: true, response: { approved: false } },
      ],
    },
  }, { signal, requireExplicitApproval: true });
  if (result.status === 'approved') return { status: 'approved' };
  if (result.status === 'declined') {
    const feedback = result.nativeChoice?.feedback;
    return { status: 'declined', ...(feedback === undefined ? {} : { feedback }) };
  }
  return { status: 'cancelled' };
}

import { deriveExecutionRunIdFromActionRequestId } from '@happier-dev/protocol/execution/runs/runPrimitives';
import type { RunTeamConnectedAccountV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';

type PendingRunTeamAccount = Readonly<{ requesterAccountId: string; expiresAt: number; account: RunTeamConnectedAccountV1 }>;

/**
 * The Team account a guest's start brought for a Run in their Session. This daemon admits the start and also prepares the
 * Run's accounts, which begins only after the start has answered. So it stays in this process until then, never on disk.
 */
const pendingByRunId = new Map<string, PendingRunTeamAccount>();

/** Keeps the account for the Run this request starts. A start that fails, or one whose signed choice has expired, keeps nothing. */
export async function withPendingRunTeamAccount<T>(input: PendingRunTeamAccount & Readonly<{ requestId: string }>, run: () => Promise<T>): Promise<T> {
  for (const [id, { expiresAt }] of pendingByRunId) if (expiresAt <= Date.now()) pendingByRunId.delete(id);
  const runId = deriveExecutionRunIdFromActionRequestId(input.requestId);
  const { requesterAccountId, expiresAt, account } = input;
  pendingByRunId.set(runId, { requesterAccountId, expiresAt, account });
  let started = false;
  try {
    const result = await run();
    started = !(result && typeof result === 'object' && 'ok' in result && result.ok === false);
    return result;
  } finally {
    if (!started) pendingByRunId.delete(runId);
  }
}

/** Hands the account over once, to the Run it came for. */
export function takePendingRunTeamAccount(input: Readonly<{ runId: string; sessionId: string; requesterAccountId: string }>): RunTeamConnectedAccountV1 | undefined {
  const pending = pendingByRunId.get(input.runId);
  if (!pending) return undefined;
  pendingByRunId.delete(input.runId);
  const { account } = pending;
  return pending.expiresAt > Date.now() && pending.requesterAccountId === input.requesterAccountId
    && account.payload.recipientAccountId === input.requesterAccountId
    && account.selection.parentSessionId === input.sessionId ? account : undefined;
}

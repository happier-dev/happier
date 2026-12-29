import { deriveExecutionRunIdFromActionRequestId } from '@happier-dev/protocol/execution/runs/runPrimitives';
import type { SelectedProviderConnectionV1 } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import type { RunTeamConnectedAccountV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';

type PendingRunTeamAccount = Readonly<{ requesterAccountId: string; expiresAt: number; account: RunTeamConnectedAccountV1 }>;

/**
 * The Team account a guest's start brought for a Run in their Session. This daemon admits the start and also prepares the
 * Run's accounts, which begins only after the start has answered. So it stays in this process until then, never on disk.
 */
const pendingByRunId = new Map<string, PendingRunTeamAccount>();

type PendingRunProvider = Readonly<{
  sessionId: string;
  hostPid: number;
  requesterAccountId: string;
  agentTargetKey: string;
  modelId: string;
  provider: SelectedProviderConnectionV1;
}>;
const pendingProviders = new Map<string, PendingRunProvider>();

/** The daemon prepares the Provider after handing the admitted start to the Session host. */
export async function withPendingRunProvider<T>(input: PendingRunProvider & Readonly<{ requestId: string }>, start: () => Promise<T>): Promise<T> {
  const { requestId, ...pending } = input;
  const runId = deriveExecutionRunIdFromActionRequestId(requestId);
  pendingProviders.set(runId, pending);
  let started = false;
  try {
    const result = await start();
    started = !(result && typeof result === 'object' && 'ok' in result && result.ok === false);
    return result;
  } finally {
    if (!started && pendingProviders.get(runId) === pending) pendingProviders.delete(runId);
  }
}

export function takePendingRunProvider(input: Omit<PendingRunProvider, 'provider'> & Readonly<{
  runId: string;
  providerConnectionId: string;
}>): SelectedProviderConnectionV1 | undefined {
  const pending = pendingProviders.get(input.runId);
  if (!pending || pending.sessionId !== input.sessionId || pending.hostPid !== input.hostPid
    || pending.requesterAccountId !== input.requesterAccountId || pending.agentTargetKey !== input.agentTargetKey
    || pending.modelId !== input.modelId || pending.provider.catalog.connections[0]?.id !== input.providerConnectionId) return undefined;
  pendingProviders.delete(input.runId);
  return pending.provider;
}

export function retirePendingRunProvidersForHost(sessionId: string, hostPid: number): void {
  for (const [runId, pending] of pendingProviders) {
    if (pending.sessionId === sessionId && pending.hostPid === hostPid) pendingProviders.delete(runId);
  }
}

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

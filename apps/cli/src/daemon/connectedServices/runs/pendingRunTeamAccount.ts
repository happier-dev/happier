import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { deriveExecutionRunIdFromActionRequestId } from '@happier-dev/protocol/execution/runs/runPrimitives';
import type { SelectedProviderConnectionV1 } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import type { RunTeamConnectedAccountV1, WorkflowRunSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';

type PendingRunTeamAccount = Readonly<{ requesterAccountId: string; expiresAt: number; account: RunTeamConnectedAccountV1 }>;

type RunHost = Readonly<{ sessionId: string; hostPid: number; requesterAccountId: string }>;
type PendingRunProvider = RunHost & Readonly<{
  agentTargetKey: string;
  modelId: string;
  provider: SelectedProviderConnectionV1;
}>;
type ReviewSignIns = RunHost & Readonly<{ reviewId?: string; signIns: WorkflowRunSignInsV1 | undefined }>;
type RunHandover = { teamAccount?: PendingRunTeamAccount; provider?: PendingRunProvider; reviewSignIns?: ReviewSignIns };

/** The daemon admits starts and prepares their accounts across the Session host handoff. */
const pendingByRunId = new Map<string, RunHandover>();

function removeHandover<K extends keyof RunHandover>(runId: string, entry: RunHandover, key: K): void {
  delete entry[key];
  if (!entry.teamAccount && !entry.provider && !entry.reviewSignIns) pendingByRunId.delete(runId);
}

async function withHandover<K extends keyof RunHandover, T>(requestId: string, key: K, value: NonNullable<RunHandover[K]>, start: () => Promise<T>): Promise<T> {
  const runId = deriveExecutionRunIdFromActionRequestId(requestId);
  const entry = pendingByRunId.get(runId) ?? {};
  const previous = entry[key];
  entry[key] = value;
  pendingByRunId.set(runId, entry);
  let started = false;
  try {
    const result = await start();
    started = !(result && typeof result === 'object' && 'ok' in result && result.ok === false);
    return result;
  } finally {
    if (!started && pendingByRunId.get(runId) === entry && entry[key] === value) {
      if (previous) entry[key] = previous;
      else removeHandover(runId, entry, key);
    }
  }
}

function matchesRunHost(held: RunHost, expected: RunHost): boolean {
  return held.sessionId === expected.sessionId && held.hostPid === expected.hostPid
    && held.requesterAccountId === expected.requesterAccountId;
}

export async function withPendingRunProvider<T>({ requestId, ...pending }: PendingRunProvider & Readonly<{ requestId: string }>, start: () => Promise<T>): Promise<T> {
  return await withHandover(requestId, 'provider', pending, start);
}

/** Reading or preparing one Review's accounts leaves them available for that Run's next preparation and the Review's next round. */
export async function withPendingRunReviewSignIns<T>({ requestId, ...pending }: ReviewSignIns & Readonly<{ requestId: string }>, start: () => Promise<T>): Promise<T> {
  return await withHandover(requestId, 'reviewSignIns', pending, start);
}

// Unlike a first Review start, a continuing press lends only to one Run while
// the Session host opens its native runtime. It cannot supply any sibling Run.
export async function withPendingRunReviewTurn<T>(
  { runId, ...pending }: ReviewSignIns & Readonly<{ runId: string }>,
  open: () => Promise<T>,
): Promise<T> {
  const entry = pendingByRunId.get(runId) ?? {};
  const previous = entry.reviewSignIns;
  const loan = { ...pending, reviewId: undefined };
  if (previous && previous.reviewId === undefined) {
    throw createActionExecuteFailureError({ ok: false, errorCode: 'execution_run_busy',
      error: 'The reviewer is processing another input' });
  }
  entry.reviewSignIns = loan;
  pendingByRunId.set(runId, entry);
  try {
    return await open();
  } finally {
    if (pendingByRunId.get(runId) === entry && entry.reviewSignIns === loan) {
      if (previous) entry.reviewSignIns = previous;
      else removeHandover(runId, entry, 'reviewSignIns');
    }
  }
}

export function readPendingRunReviewSignIns(input: RunHost & Readonly<{ runId: string; reviewId: string | undefined }>): ReviewSignIns | undefined {
  const own = pendingByRunId.get(input.runId)?.reviewSignIns;
  if (own) return matchesRunHost(own, input) ? own : undefined;
  // Another round is a Run of its own. It opens what the first start of its Review lent.
  for (const { reviewSignIns } of input.reviewId === undefined ? [] : pendingByRunId.values()) {
    if (reviewSignIns && reviewSignIns.reviewId === input.reviewId && matchesRunHost(reviewSignIns, input)) return reviewSignIns;
  }
  return undefined;
}

export function takePendingRunProvider(input: Omit<PendingRunProvider, 'provider'> & Readonly<{
  runId: string;
  providerConnectionId: string;
}>): SelectedProviderConnectionV1 | undefined {
  const entry = pendingByRunId.get(input.runId);
  const pending = entry?.provider;
  if (!entry || !pending || !matchesRunHost(pending, input) || pending.agentTargetKey !== input.agentTargetKey
    || pending.modelId !== input.modelId || pending.provider.catalog.connections[0]?.id !== input.providerConnectionId) return undefined;
  if (!entry.reviewSignIns || !matchesRunHost(entry.reviewSignIns, input)) removeHandover(input.runId, entry, 'provider');
  return pending.provider;
}

export function retirePendingRunReviewSignIns(runId: string): void {
  const entry = pendingByRunId.get(runId);
  if (!entry?.reviewSignIns) return;
  removeHandover(runId, entry, 'provider');
  removeHandover(runId, entry, 'reviewSignIns');
}

export function retirePendingRunHandoversForHost(sessionId: string, hostPid: number): void {
  for (const [runId, entry] of pendingByRunId) {
    for (const key of ['provider', 'reviewSignIns'] as const) {
      const held = entry[key];
      if (held?.sessionId === sessionId && held.hostPid === hostPid) removeHandover(runId, entry, key);
    }
  }
}

/** Keeps the account for the Run this request starts. A start that fails, or one whose signed choice has expired, keeps nothing. */
export async function withPendingRunTeamAccount<T>({ requestId, ...pending }: PendingRunTeamAccount & Readonly<{ requestId: string }>, run: () => Promise<T>): Promise<T> {
  for (const [id, entry] of pendingByRunId) {
    if (entry.teamAccount && entry.teamAccount.expiresAt <= Date.now()) removeHandover(id, entry, 'teamAccount');
  }
  return await withHandover(requestId, 'teamAccount', pending, run);
}

/** Hands the account over once, to the Run it came for. */
export function takePendingRunTeamAccount(input: Readonly<{ runId: string; sessionId: string; requesterAccountId: string }>): RunTeamConnectedAccountV1 | undefined {
  const entry = pendingByRunId.get(input.runId);
  const pending = entry?.teamAccount;
  if (!entry || !pending) return undefined;
  removeHandover(input.runId, entry, 'teamAccount');
  const { account } = pending;
  return pending.expiresAt > Date.now() && pending.requesterAccountId === input.requesterAccountId
    && account.payload.recipientAccountId === input.requesterAccountId
    && account.selection.parentSessionId === input.sessionId ? account : undefined;
}

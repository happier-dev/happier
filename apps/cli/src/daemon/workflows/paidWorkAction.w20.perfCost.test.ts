import { describe, expect, it, vi } from 'vitest';
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createWorkflowPaidWorkSettlement } from './paidWorkAction';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('Wave-20 createWorkflowPaidWorkSettlement concurrency & single-flight context', () => {
  const OBSERVED_AT = 1_766_296_800_000;

  it('settles K direct retained paid-work observations concurrently instead of serially', async () => {
    const K = 4;
    let inFlight = 0;
    let maxInFlight = 0;
    const gates = Array.from({ length: K }, () => createDeferred<void>());
    const settledIds: string[] = [];

    const storage = {
      execute: vi.fn(async (op: { observation: { id: string } }) => {
        const idx = settledIds.length;
        settledIds.push(op.observation.id);
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        if (inFlight === K) {
          for (const g of gates) g.resolve();
        }
        await Promise.race([
          gates[idx]!.promise,
          new Promise<void>((resolve) => setTimeout(resolve, 40)),
        ]);
        inFlight -= 1;
        return { ok: true };
      }),
    };

    const settle = createWorkflowPaidWorkSettlement({
      runId: 'run-1',
      parentAttempt: 1,
      machineId: 'machine-1',
      storage: storage as never,
      resolveActionContext: vi.fn(),
    });

    const observations = Array.from({ length: K }, (_, i) => ({
      id: `obs-${i}`,
      observedAt: OBSERVED_AT + i,
      reportedCostUsd: 0.01 * (i + 1),
    }));

    await settle(
      {
        kind: 'action',
        localInputId: 'input-1',
        actionRequestId: 'request-1',
        actionId: REPORTS_BOARD_DIGEST_ACTION_ID_V1,
        input: { boardArtifactId: 'board-1' },
        output: { paidWorkSourceUsage: observations },
      },
      null,
    );

    expect(storage.execute).toHaveBeenCalledTimes(K);
    expect(settledIds.sort()).toEqual(['obs-0', 'obs-1', 'obs-2', 'obs-3']);
    // RED runs strictly serially (maxInFlight === 1); GREEN overlaps all K calls (maxInFlight === K).
    expect(maxInFlight).toBe(K);
  });

  it('coalesces concurrent resolveActionContext calls and overlaps K billing-pending lookups', async () => {
    const K = 4;
    let inFlightExec = 0;
    let maxInFlightExec = 0;
    const execGates = Array.from({ length: K }, () => createDeferred<void>());
    let execIndex = 0;
    const settledObservations: Array<{ id: string; reportedCostUsd: number }> = [];

    const resolveActionContext = vi.fn(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
      return { defaultSessionId: null } as never;
    });

    const actionExecutor = {
      execute: vi.fn(async (_actionId: string, payload: { input: { pricing: { cursor: string } } }) => {
        const idx = execIndex;
        execIndex += 1;
        inFlightExec += 1;
        if (inFlightExec > maxInFlightExec) maxInFlightExec = inFlightExec;
        if (inFlightExec === K) {
          for (const g of execGates) g.resolve();
        }
        await Promise.race([
          execGates[idx]!.promise,
          new Promise<void>((resolve) => setTimeout(resolve, 40)),
        ]);
        inFlightExec -= 1;
        const suffix = Number(payload.input.pricing.cursor.replace('cursor-', ''));
        return {
          ok: true as const,
          result: {
            ok: true,
            operation: 'statement.run',
            results: [],
            cost: {
              billingObservation: {
                id: `bill-${suffix}`,
                observedAt: OBSERVED_AT + suffix,
              },
              billedUsd: 0.25,
            },
          },
        };
      }),
    };

    const storage = {
      execute: vi.fn(async (op: { observation: { id: string; reportedCostUsd: number } }) => {
        settledObservations.push({ id: op.observation.id, reportedCostUsd: op.observation.reportedCostUsd });
        return { ok: true };
      }),
    };

    const settle = createWorkflowPaidWorkSettlement({
      runId: 'run-2',
      parentAttempt: 1,
      machineId: 'machine-1',
      storage: storage as never,
      actionExecutor: actionExecutor as never,
      resolveActionContext,
    });

    const pendingEntries = Array.from({ length: K }, (_, i) => ({
      id: `bill-${i}`,
      observedAt: OBSERVED_AT + i,
      cursor: `cursor-${i}`,
      statementInput: {
        operation: 'statement.run',
        mode: 'read',
        savedQuery: { ownerAccountId: 'acct-1', rowId: `query-${i}`, revision: 1 },
        parameters: [],
      },
    }));

    await settle(
      {
        kind: 'action',
        localInputId: 'input-2',
        actionRequestId: 'request-2',
        actionId: REPORTS_BOARD_DIGEST_ACTION_ID_V1,
        input: { boardArtifactId: 'board-2' },
        output: { paidWorkSourceUsage: pendingEntries },
      },
      null,
    );

    expect(settledObservations.map((o) => o.id).sort()).toEqual(['bill-0', 'bill-1', 'bill-2', 'bill-3']);
    // RED invokes resolveActionContext K times and runs billing lookups serially (maxInFlightExec === 1).
    // GREEN shares 1 in-flight resolveActionContext call across the wave and overlaps all K lookups.
    expect(resolveActionContext).toHaveBeenCalledTimes(1);
    expect(maxInFlightExec).toBe(K);
  });

  it('propagates typed refusal when any concurrent billing-pending lookup fails', async () => {
    const settle = createWorkflowPaidWorkSettlement({
      runId: 'run-3',
      parentAttempt: 1,
      machineId: 'machine-1',
      storage: { execute: vi.fn(async () => ({ ok: true })) } as never,
      actionExecutor: {
        execute: vi.fn(async () => ({
          ok: false as const,
          errorCode: 'action_failed',
          failureCause: { errorCode: 'database_billing_unavailable' },
        })),
      } as never,
      resolveActionContext: vi.fn(async () => ({} as never)),
    });

    await expect(
      settle(
        {
          kind: 'action',
          localInputId: 'input-3',
          actionRequestId: 'request-3',
          actionId: REPORTS_BOARD_DIGEST_ACTION_ID_V1,
          input: { boardArtifactId: 'board-3' },
          output: {
            paidWorkSourceUsage: [
              {
                id: 'bill-fail',
                observedAt: OBSERVED_AT,
                cursor: 'cursor-fail',
                statementInput: {
                  operation: 'statement.run',
                  mode: 'read',
                  savedQuery: { ownerAccountId: 'acct-1', rowId: 'query-fail', revision: 1 },
                  parameters: [],
                },
              },
            ],
          },
        },
        null,
      ),
    ).rejects.toThrow('database_billing_unavailable');
  });
});

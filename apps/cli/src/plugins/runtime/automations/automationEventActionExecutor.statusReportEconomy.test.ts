import { describe, expect, it, vi } from 'vitest';

import { createAutomationEventActionExecutor } from './automationEventActionExecutor';
import { admitNativeActionCompletion } from './automationActionCompletion';
import type { AutomationEventAdoptedDefinitionSetV1 } from './automationEventAdoptedDefinitionSet';

const credentials = { token: 'test-token', encryption: null };
const materialization = {
  pluginId: 'happier.machine.services',
  machineId: 'machine-1',
  materializationId: 'mat-1',
};
const sourceCustody = {
  kind: 'managed' as const,
  immutableGenerationId: 'gen-1',
  installSource: 'archive' as const,
};

function createAdoptedSet(revision: string): AutomationEventAdoptedDefinitionSetV1 {
  return {
    refresh: async () => ({ kind: 'unchanged', revision }),
    readPublicProjection: () => ({ kind: 'available', revision, definitions: [] }),
    listPublicProjection: async () => ({ kind: 'page', revision, definitions: [], nextCursor: null }),
    prepareAdmission: async () => null,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('createAutomationEventActionExecutor status report economy', () => {
  it('coalesces concurrent reconciling and deduplicates identical current catalogReconciliation reports across sibling services', async () => {
    const firstGate = deferred<Record<string, never>>();
    const execute = vi.fn()
      .mockImplementationOnce(() => firstGate.promise)
      .mockResolvedValue({});
    const executor = createAutomationEventActionExecutor({
      credentials,
      transport: { execute },
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
      resolveAdoptedDefinitionSet: () => createAdoptedSet('0'),
    });

    const serviceIds = [
      'mcp-update-observer',
      'managed-setup-observer',
      'machine-outcome-observer',
      'health-observer',
      'deployment-events-observer',
    ];

    // 5 sibling services concurrently report reconciling with the same nextRetryAt
    // (varying only in scanStartedAt).
    const reconcilingCalls = serviceIds.map((contributionLocalId, index) => executor({
      actionId: 'automation.event.source.status.report',
      caller: {
        kind: 'plugin',
        pluginId: materialization.pluginId,
        contributionLocalId,
        materialization,
        occurrenceId: 'occ-1',
        sourceCustody,
      },
      input: {
        kind: 'catalogReconciliation',
        scope: { kind: 'checkpointedPull' },
        observedRevision: '0',
        adoptedRevision: null,
        state: 'reconciling',
        scanStartedAt: 1_700_000_000_000 + index * 30,
        nextRetryAt: 1_700_000_060_000,
      },
    }));

    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));

    // A concurrent reconciling report with a different nextRetryAt must not join
    // the in-flight request with the earlier retry deadline.
    const differentRetryCall = executor({
      actionId: 'automation.event.source.status.report',
      caller: {
        kind: 'plugin',
        pluginId: materialization.pluginId,
        contributionLocalId: 'retry-observer',
        materialization,
        occurrenceId: 'occ-1',
        sourceCustody,
      },
      input: {
        kind: 'catalogReconciliation',
        scope: { kind: 'checkpointedPull' },
        observedRevision: '0',
        adoptedRevision: null,
        state: 'reconciling',
        scanStartedAt: 1_700_000_000_000,
        nextRetryAt: 1_700_000_120_000,
      },
    });
    await expect(differentRetryCall).resolves.toEqual({});
    expect(execute).toHaveBeenCalledTimes(2);

    firstGate.resolve({});
    const reconcilingResults = await Promise.all(reconcilingCalls);
    expect(reconcilingResults).toEqual([{}, {}, {}, {}, {}]);
    expect(execute).toHaveBeenCalledTimes(2);

    // 5 sibling services then report current (both concurrently and sequentially).
    const currentBatch = await Promise.all(serviceIds.slice(0, 3).map((contributionLocalId) => executor({
      actionId: 'automation.event.source.status.report',
      caller: {
        kind: 'plugin',
        pluginId: materialization.pluginId,
        contributionLocalId,
        materialization,
        occurrenceId: 'occ-1',
        sourceCustody,
      },
      input: {
        kind: 'catalogReconciliation',
        scope: { kind: 'checkpointedPull' },
        observedRevision: '0',
        adoptedRevision: '0',
        state: 'current',
        scanStartedAt: null,
        nextRetryAt: null,
      },
    })));
    expect(currentBatch).toEqual([{}, {}, {}]);
    expect(execute).toHaveBeenCalledTimes(3);

    // Sequential identical current reports from remaining sibling services skip redundant HTTP POSTs.
    for (const contributionLocalId of serviceIds.slice(3)) {
      await expect(executor({
        actionId: 'automation.event.source.status.report',
        caller: {
          kind: 'plugin',
          pluginId: materialization.pluginId,
          contributionLocalId,
          materialization,
          occurrenceId: 'occ-1',
          sourceCustody,
        },
        input: {
          kind: 'catalogReconciliation',
          scope: { kind: 'checkpointedPull' },
          observedRevision: '0',
          adoptedRevision: '0',
          state: 'current',
          scanStartedAt: null,
          nextRetryAt: null,
        },
      })).resolves.toEqual({});
    }
    expect(execute).toHaveBeenCalledTimes(3);
  });

  it('keeps real status transitions, error retries, new occurrences, and caller revocation 100% live', async () => {
    let revision = '1';
    let occurrenceCurrent = true;
    const execute = vi.fn()
      .mockRejectedValueOnce(new Error('transient_network_error'))
      .mockResolvedValue({});
    const executor = createAutomationEventActionExecutor({
      credentials,
      transport: { execute },
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => occurrenceCurrent,
      resolveAdoptedDefinitionSet: () => createAdoptedSet(revision),
    });

    const caller = (occurrenceId = 'occ-1') => ({
      kind: 'plugin' as const,
      pluginId: materialization.pluginId,
      contributionLocalId: 'health-observer',
      materialization,
      occurrenceId,
      sourceCustody,
    });

    const currentAt = (rev: string) => ({
      kind: 'catalogReconciliation' as const,
      scope: { kind: 'checkpointedPull' as const },
      observedRevision: rev,
      adoptedRevision: rev,
      state: 'current' as const,
      scanStartedAt: null,
      nextRetryAt: null,
    });

    // Failed report is never cached; retry sends immediately.
    await expect(executor({
      actionId: 'automation.event.source.status.report',
      caller: caller(),
      input: currentAt('1'),
    })).rejects.toThrow('transient_network_error');
    expect(execute).toHaveBeenCalledTimes(1);

    await expect(executor({
      actionId: 'automation.event.source.status.report',
      caller: caller(),
      input: currentAt('1'),
    })).resolves.toEqual({});
    expect(execute).toHaveBeenCalledTimes(2);

    // Identical repeat is deduplicated.
    await expect(executor({
      actionId: 'automation.event.source.status.report',
      caller: caller(),
      input: currentAt('1'),
    })).resolves.toEqual({});
    expect(execute).toHaveBeenCalledTimes(2);

    // Revoked caller still fails closed even when the payload matches an earlier acknowledged report.
    occurrenceCurrent = false;
    await expect(executor({
      actionId: 'automation.event.source.status.report',
      caller: caller(),
      input: currentAt('1'),
    })).resolves.toEqual({
      ok: false,
      errorCode: 'automation_event_caller_occurrence_unavailable',
      error: 'automation_event_caller_occurrence_unavailable',
    });
    expect(execute).toHaveBeenCalledTimes(2);

    // New occurrence always reports fresh status.
    occurrenceCurrent = true;
    await expect(executor({
      actionId: 'automation.event.source.status.report',
      caller: caller('occ-2'),
      input: currentAt('1'),
    })).resolves.toEqual({});
    expect(execute).toHaveBeenCalledTimes(3);

    // Revision advance always reports fresh status.
    revision = '2';
    await expect(executor({
      actionId: 'automation.event.source.status.report',
      caller: caller('occ-2'),
      input: currentAt('2'),
    })).resolves.toEqual({});
    expect(execute).toHaveBeenCalledTimes(4);
  });

  it('coalesces concurrent identical zero-delta source reports while preserving non-zero deltas and status transitions', async () => {
    const gate = deferred<Record<string, never>>();
    const execute = vi.fn()
      .mockImplementationOnce(() => gate.promise)
      .mockResolvedValue({});
    const executor = createAutomationEventActionExecutor({
      credentials,
      transport: { execute },
      revalidateCallerMaterialization: async () => true,
      revalidateCallerOccurrence: async () => true,
      resolveAdoptedDefinitionSet: () => createAdoptedSet('1'),
    });

    const caller = {
      kind: 'plugin' as const,
      pluginId: materialization.pluginId,
      contributionLocalId: 'health-observer',
      materialization,
      occurrenceId: 'occ-1',
      sourceCustody,
    };
    const baseSourceInput = {
      kind: 'source' as const,
      automationId: 'auto-1',
      triggerId: '11111111-1111-4111-8111-111111111111',
      triggerRevision: 1,
      eventRef: { pluginId: materialization.pluginId, localId: 'machine-offline' },
      sourceSelectorId: 'c79a9957-537c-4f21-a08d-289245801c05',
      state: 'observing' as const,
      code: 'none',
      nextRetryAt: null,
      observedDelta: 0,
      admittedDelta: 0,
      skippedDelta: 0,
    };

    const p1 = executor({ actionId: 'automation.event.source.status.report', caller, input: baseSourceInput });
    const p2 = executor({ actionId: 'automation.event.source.status.report', caller, input: baseSourceInput });
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
    gate.resolve({});
    await expect(Promise.all([p1, p2])).resolves.toEqual([{}, {}]);
    expect(execute).toHaveBeenCalledTimes(1);

    // Non-zero delta is never coalesced or suppressed.
    await Promise.all([
      executor({ actionId: 'automation.event.source.status.report', caller, input: { ...baseSourceInput, observedDelta: 1 } }),
      executor({ actionId: 'automation.event.source.status.report', caller, input: { ...baseSourceInput, observedDelta: 1 } }),
    ]);
    expect(execute).toHaveBeenCalledTimes(3);

    // Error -> ready transition is always sent.
    await executor({
      actionId: 'automation.event.source.status.report',
      caller,
      input: { ...baseSourceInput, state: 'backingOff', code: 'rate_limited', nextRetryAt: 1_700_000_005_000 },
    });
    await executor({
      actionId: 'automation.event.source.status.report',
      caller,
      input: baseSourceInput,
    });
    expect(execute).toHaveBeenCalledTimes(5);
  });

  it('selects unique completesActionIds concurrently in admitNativeActionCompletion while preserving declaration notice order', async () => {
    const actionIds = ['action.one', 'action.two', 'action.three', 'action.four', 'action.five'];
    let inFlight = 0;
    let maxInFlight = 0;
    const gates = new Map(actionIds.map((id) => [id, deferred<void>()]));
    const selectOrder: string[] = [];

    const pending = admitNativeActionCompletion({
      resolveDeclaration: (async () => ({
        completesActionIds: [...actionIds, 'action.one'],
        completionOutcome: 'succeeded',
      })) as unknown as Parameters<typeof admitNativeActionCompletion>[0]['resolveDeclaration'],
      port: {
        select: async (input: Readonly<{ actionId: string }>) => {
          selectOrder.push(input.actionId);
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          if (selectOrder.length === actionIds.length) {
            // Resolve in reverse order to prove output notices keep declaration order.
            for (const id of [...actionIds].reverse()) gates.get(id)!.resolve();
          }
          await gates.get(input.actionId)!.promise;
          inFlight -= 1;
          return {
            status: 'ready' as const,
            subjects: [],
            before: [],
            after: [],
            notices: [{ code: `notice:${input.actionId}`, kind: 'degraded' as const }],
          };
        },
        admitOccurrence: async () => ({ results: [] }),
      } as unknown as Parameters<typeof admitNativeActionCompletion>[0]['port'],
    }, {
      eventRef: { pluginId: 'happier.test', localId: 'done' },
      outcome: 'succeeded',
      occurredAt: 1_700_000_000_000,
    } as unknown as Parameters<typeof admitNativeActionCompletion>[1], {
      signal: undefined,
    } as unknown as Parameters<typeof admitNativeActionCompletion>[2]);

    const notices = await Promise.race([
      pending,
      new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('select ran serially and deadlocked on concurrent barrier')), 500)),
    ]);
    expect(maxInFlight).toBe(actionIds.length);
    expect(notices.map((notice) => notice.code)).toEqual(actionIds.map((id) => `notice:${id}`));
  });
});

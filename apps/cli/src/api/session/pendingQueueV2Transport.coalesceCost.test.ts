import axios from '@/api/client/credentialAxios';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  listPendingQueueV2DeliveryStatusesFromServer,
  listPendingQueueV2LocalIdsFromServer,
  listPendingQueueV2ProviderDeliveryLocalIdsFromServer,
  listPendingQueueV2ResetStartDemands,
} from './pendingQueueV2Transport';

describe('pendingQueueV2Transport concurrent GET /v2/sessions/:id/pending coalescing cost contract', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('coalesces concurrent standard pending reads for the same session into 1 HTTP GET and isolates per-caller abort', async () => {
    let release!: () => void;
    let entered!: () => void;
    let gate = new Promise<void>(resolve => { release = resolve; });
    let arrived = new Promise<void>(resolve => { entered = resolve; });
    let getCount = 0;

    vi.spyOn(axios, 'get').mockImplementation(async () => {
      getCount += 1;
      entered();
      await gate;
      return {
        status: 200,
        data: {
          pending: [
            {
              localId: 'local-1',
              status: 'delivering',
              deliveryStatus: { status: 'delivering', detail: 'awaiting_acceptance' },
              requestedAction: { v: 1, kind: 'enqueue' },
            },
          ],
        },
      };
    });

    const abortController = new AbortController();
    const p1 = listPendingQueueV2DeliveryStatusesFromServer({ token: 'tok-pend', sessionId: 'sess-pend-1' });
    const p2 = listPendingQueueV2ProviderDeliveryLocalIdsFromServer({ token: 'tok-pend', sessionId: 'sess-pend-1' });
    const p3 = listPendingQueueV2ResetStartDemands({ token: 'tok-pend', sessionId: 'sess-pend-1', signal: abortController.signal });

    await arrived;
    expect(getCount).toBe(1);

    // Aborting caller 3 must not abort callers 1 and 2.
    abortController.abort(new DOMException('aborted', 'AbortError'));
    await expect(p3).rejects.toThrow();

    release();
    const [statuses, deliveringIds] = await Promise.all([p1, p2]);
    expect(statuses.map(entry => entry.localId)).toEqual(['local-1']);
    expect(deliveringIds).toEqual(['local-1']);
    expect(getCount).toBe(1);

    // A sequential call after settlement issues a fresh GET (no TTL cache),
    // and concurrent localIds projection reads coalesce into 1 projected GET.
    gate = new Promise<void>(resolve => { release = resolve; });
    arrived = new Promise<void>(resolve => { entered = resolve; });
    const p4 = listPendingQueueV2LocalIdsFromServer({ token: 'tok-pend', sessionId: 'sess-pend-1' });
    const p5 = listPendingQueueV2LocalIdsFromServer({ token: 'tok-pend', sessionId: 'sess-pend-1' });
    await arrived;
    release();
    await expect(Promise.all([p4, p5])).resolves.toEqual([['local-1'], ['local-1']]);
    expect(getCount).toBe(2);
  });
});

import { describe, expect, it } from 'vitest';
import { createActionExecutor } from './actionExecutor.js';
import { createInMemoryReviewRecordPortV1 } from '../reviews/reviewArtifactV1.testkit.js';

describe('paid Review Start consent', () => {
  it.each([
    { mode: 'unlimited', explicit: undefined, expected: true },
    { mode: 'unlimited', explicit: false, expected: false },
    { mode: 'manual', explicit: true, expected: true },
    { mode: 'manual', explicit: undefined, expected: false },
  ] as const)('passes the paid Start choice to the native reviewer ($mode, $explicit)', async ({ mode, explicit, expected }) => {
    const engineId = 'agent:happier.review.deepsec/deepsec';
    const requests: unknown[] = [];
    const records = createInMemoryReviewRecordPortV1();
    const executor = createActionExecutor({
      reviewRecords: () => records,
      reviewEnginesList: async () => ({ items: [{ engineId, value: engineId, label: 'Paid reviewer', enabled: true,
        costConsent: { optionKey: 'acceptCharge', title: 'Accept charges' } }] }),
      executionRunStart: async (_sessionId, request) => {
        requests.push(request.intentInput);
        return { runId: 'paid-run', callId: 'call', sidechainId: 'call' };
      },
    });
    const context = { surface: 'ui' as const, paidAutomaticWorkV1: { mode } };
    const prepared = await executor.prepare('review.start', {
      sessionId: 'review-session', scope: 'repository', instructions: 'Review repository slices.',
      reviewers: [{ kind: 'engine', engineId,
        ...(explicit === undefined ? {} : { options: { acceptCharge: explicit } }) }],
    }, context);
    expect(prepared.kind).toBe('ready');
    if (prepared.kind !== 'ready') throw new Error('Review Start was not admitted');
    expect(await prepared.invocation.run()).toMatchObject({ ok: true });
    expect(requests).toEqual([expect.objectContaining({
      reviewers: [expect.objectContaining({ engineId, options: { acceptCharge: expected } })],
    })]);
  });
});

import { describe, expect, it } from 'vitest';
import { readReviewRoundStartSelectionV1, sealReviewRunnerChoiceV1 } from './runStartChoicesReceiptV1.js';
import { deriveExecutionRunIdFromActionRequestId } from './runPrimitives.js';

describe('Review round start selection', () => {
  const contentRoot = new Uint8Array(32).fill(7);
  const admission = { serverIdentityId: 'home', accountId: 'guest', machineId: 'machine', installationId: 'installation',
    requestId: 'request-first-round' } as unknown as Parameters<typeof sealReviewRunnerChoiceV1>[1];
  const scope = { ...admission, runId: deriveExecutionRunIdFromActionRequestId(admission.requestId) };
  const receipt = sealReviewRunnerChoiceV1(contentRoot, admission, { kind: 'engine', engineId: 'agent:codex' },
    length => new Uint8Array(length).fill(3), { cwd: '/first', promptStack: [] });

  it('keeps the earlier folder when the person changes nothing about it', () => {
    const next = readReviewRoundStartSelectionV1(contentRoot, scope, receipt, { kind: 'engine', engineId: 'agent:claude' });
    expect(next?.start).toEqual({ cwd: '/first', promptStack: [] });
    expect(next?.input).toMatchObject({ cwd: '/first' });
  });

  it('uses the folder a newly chosen reviewer brings', () => {
    const next = readReviewRoundStartSelectionV1(contentRoot, scope, receipt,
      { kind: 'engine', engineId: 'agent:claude', cwd: '/second' });
    expect(next?.start.cwd).toBe('/second');
    expect(next?.input).toMatchObject({ cwd: '/second' });
  });
});
